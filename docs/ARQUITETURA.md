# Arquitetura

## Visão geral

```
┌──────────────────────────────────────────────────────────────────┐
│  Navegador — SPA React (Vite, sem SSR)                            │
│  AuthContext / OrgContext / ThemeContext                          │
└───────────────────────────────┬────────────────────────────────────┘
                                 │ HTTPS + WS (Realtime)
┌────────────────────────────────▼───────────────────────────────────┐
│  Cloudflare (proxy, WAF, CDN)                                      │
└───────┬─────────────────────────────────────────────┬──────────────┘
        │ dizpara.com                                  │ api.dizpara.com
┌───────▼──────────┐                        ┌──────────▼───────────────┐
│  nginx (Docker)   │                        │  Kong (API Gateway)      │
│  serve o SPA      │                        │  roteia pra:             │
│  build estático   │                        │  - PostgREST (REST)      │
└───────────────────┘                        │  - GoTrue (Auth)         │
                                              │  - Realtime              │
                                              │  - Storage               │
                                              │  - Edge Functions (Deno) │
                                              └──────────┬───────────────┘
                                                          │
                                              ┌───────────▼───────────────┐
                                              │  PostgreSQL (RLS em       │
                                              │  toda tabela sensível)    │
                                              │  + pg_cron + pg_net       │
                                              └──────────┬─────────────────┘
                                                          │
                                    ┌─────────────────────┼─────────────────────┐
                                    ▼                     ▼                     ▼
                          Evolution API          Stripe API           Google Places API
                          (WhatsApp)             (cobrança)           (captura de leads)
```

Tudo roda **self-hosted** num único VPS, orquestrado por Easypanel/Docker — não é Supabase Cloud. Ver [docs/INSTALACAO.md](./INSTALACAO.md) pra como isso é montado do zero.

## Modelo multi-tenant

Isolamento por organização (`organizations`), aplicado via **Row Level Security** em toda tabela que guarda dado de tenant. Duas funções `SECURITY DEFINER` fazem o trabalho pesado, chamadas dentro de praticamente toda policy do banco:

- **`my_org_id()`** — devolve o `org_id` do usuário autenticado (via `profiles`). Acesso de `anon` revogado.
- **`my_org_role()`** — devolve o `role` (`owner` / `admin` / `member`) do usuário na própria org.

Uma policy típica: `USING (org_id = my_org_id())` pra SELECT, com variações mais restritas pra INSERT/UPDATE/DELETE conforme o `role` exigido pela ação. Convenção usada em centenas de policies ao longo das migrations.

**Invariantes de negócio relevantes:**
- Uma org tem **no máximo um `owner`** — reforçado em `create_org_member`/`update_user_profile` (Edge Function `admin-actions`), não só na UI.
- Toda métrica de cota (leads, campanhas de WhatsApp, créditos de IA, gatilhos, Fluxos PLUS, Smart Lists, e-mails, monitores do Radar, formulários) tem um limite por plano, aplicado por **trigger de banco** (`enforce_*_limit()`), nunca só no frontend — a UI é conveniência, o banco é quem barra de verdade. Exceção relevante: a cota de campanhas WhatsApp (1 unidade por campanha, não por mensagem) não usa esse padrão de trigger — é debitada por uma RPC dedicada (`try_count_whatsapp_campaign_dispatch`, chamada no início do disparo real) e depende também de GRANTs corretos nela e nas RPCs de estorno, e de proteção direta da coluna-marcador `campaigns.whatsapp_quota_counted_at` contra escrita via PostgREST — auditoria de 2026-09-04 achou 3 formas independentes de contornar essa cobrança (RPCs abertas pra `anon`/`authenticated`, PATCH direto na coluna, injeção de step de WhatsApp numa campanha de e-mail), todas corrigidas (migrations 474/475).
- Gatilhos semeados no onboarding (`seed_default_triggers`, 4 automações padrão por org nova) usam a coluna `is_seed_default` pra ficar de fora da contagem do limite de plano sem virar imutáveis (`is_system`) — ver `supabase/migrations/455_*.sql` pro incidente real que motivou essa distinção.

## Os motores de disparo

Quatro mecanismos independentes decidem "o que enviar, quando" — cada um resolve um formato de campanha diferente, todos convergindo pras mesmas Edge Functions de envio (`send-email`, `send-whatsapp`):

| Motor | Cron | Resolve |
|---|---|---|
| `dizpara-resume-next-batch` → **`auto-resume-campaigns`** | `* * * * *` (1 min) | Campanhas avulsas/recorrentes agendadas (`campaigns.status='agendada' AND scheduled_at<=now()`) — claim atômico, despacha em lote, respeita limite diário/horário de funcionamento/velocidade |
| `advance-sequence-steps` → **`advance-sequence`** | `*/30 * * * *` | Avança sequências multicanal pro próximo passo quando a condição de delay é satisfeita |
| **`trigger-processor`** | acionado por evento (não por cron) | Automações simples por gatilho: novo lead, mudança de status, agendado, qualificação por IA |
| **`flow-processor`** | `resume-delayed-flows`, `* * * * *` | Execução do editor visual de fluxos (Fluxos PLUS) — nós de condição, ação, IA, HTTP, MCP |

`dizpara-create-campaign-occurrences` (a cada 5 min) é quem *alimenta* o primeiro motor no caso de campanhas recorrentes: materializa a próxima ocorrência como uma linha comum de `campaigns` com `status='agendada'` — nenhum código de disparo novo, o `auto-resume-campaigns` já existente cuida do resto.

`send-whatsapp` também suporta **modo multi-instância**: uma campanha pode distribuir o envio entre vários números WhatsApp simultaneamente (`campaign_instance_configs`, 1 linha por chip com `split_pct`/`on_limit_action`). Pausa manual (`pause_campaign`) sempre para todos os chips juntos; pausa automática por teto diário de UM chip (`paused_limit`) só afeta aquele chip — os demais continuam enviando. Retomada manual (`resume_campaign`/`restart_campaign`) reativa chips presos nesse estado desde 2026-09-04 (antes só os crons diários/de rate-limit faziam isso).

Além desses, ~35 outros cron jobs cuidam de limpeza (dados antigos, cache, tokens expirados), watchdogs de saúde (reconciliação de conexão WhatsApp, campanhas travadas, health de cron), relatórios (resumo semanal, dígest do Radar) e cobrança (aviso de vencimento, suspensão por inadimplência). Lista completa e atualizada: `SELECT jobname, schedule FROM cron.job;` no banco — deliberadamente não replicada aqui, pra não virar mais uma tabela que desatualiza.

**Concorrência entre provedores Evolution e Meta oficial**: confirmado ao vivo em 2026-09-19 que rodar campanhas/automações dos dois provedores ao mesmo tempo na mesma org é seguro. A cota compartilhada de campanhas WhatsApp por org (`organizations.whatsapp_campaigns_used`, debitada por `try_count_whatsapp_campaign_dispatch`) já usa `FOR UPDATE OF c, o` (lock de linha da campanha E da organização), serializando débitos concorrentes independentemente do provedor — confirmado lendo `pg_get_functiondef` ao vivo em produção. Cada instância (Evolution ou Meta) aponta pra um host HTTP completamente diferente (Evolution self-hosted vs `graph.facebook.com`), sem lock ou rate-limit compartilhado entre as duas chamadas de rede. Qualquer contador novo por org que venha a ser compartilhado entre provedores no futuro deve seguir o mesmo padrão `FOR UPDATE` (nunca `FOR SHARE` — ver armadilha equivalente no CLAUDE.md).

**Canal Meta oficial — templates ricos e 3 modos de mensagem (Fase 3, em produção desde 2026-09-26)**: o canal Meta deixou de ser "só texto" — templates suportam header de mídia, rodapé, até 10 botões (respostas rápidas, CTA de link/telefone, copiar cupom) e carrossel de mídia (`whatsapp_templates.components`, mesmo formato bruto da Graph API, parseado/validado por `_shared/whatsapp/template-*.ts` ↔ `src/shared/lib/whatsappTemplate/*.ts`, espelhos puros). Toda campanha/passo de sequência/automação/nó de Fluxo PLUS que usa a conexão Meta escolhe um `message_mode`: `template` (qualquer lead, sempre pago se categoria MARKETING), `free` (texto/interativa livre, grátis, só dentro da janela de atendimento de 24h) ou `combined` (tenta livre primeiro, cai pro template se a janela já fechou). Um único módulo, `_shared/whatsapp/meta-dispatch.ts` (`dispatchMetaMessage`), concentra essa decisão — os motores de disparo (`send-whatsapp`, `trigger-processor`, `flow-processor`) chamam essa mesma função, nunca a API da Meta direto. `campaign_recipients.message_variant` registra por qual caminho cada destinatário foi de fato atendido (útil pra reconciliar custo real). Cliques em botão (quick-reply de template ou interativa livre) gravam em `campaign_button_events`, com paridade completa entre os dois provedores.

**IA qualificadora por ferramentas (Plano 2/3, migrations 550/551)**: a qualificação reativa por IA (`trigger-processor`, `actionAiQualifyLead`) tem dois modos por org, controlados por `organizations.ai_pipeline_tools_enabled` (default `false`, escrito só via RPC `set_ai_pipeline_tools_enabled`). Desligado: modo clássico, inalterado (JSON de classificação + ação fixa no código). Ligado: a MESMA chamada `gpt-4o` passa a receber um array `tools` (function-calling, sem SDK) montado a partir da regra do estágio ATUAL do lead (`ai_pipeline_stage_rules`; estágio sem linha = 4 capacidades liberadas + instrução default equivalente ao modo clássico): `mover_estagio_pipeline`, `aplicar_tag`, `remover_tag`, `registrar_nota`, `editar_lead`. Uma chamada só, sem loop conversacional; até 5 `tool_calls` executadas por mensagem (no máximo 1 movimentação), cada uma um wrapper fino sobre RPC/padrão já existente (`trigger-processor/ai-tools-*.ts`). Capacidade desligada no estágio = tool nem entra no array (restrição estrutural). O modo é decidido ANTES de reservar cota (`prepareAiToolMode`, fail-closed). Falha de tool: lógica (validação nossa ou ERRCODE `22023`/`23514`/`42501`) não tem retry; transitória tem até 3 retries (300/800/1500ms); nunca vira nota visível no lead — só `platform_error_log`. `ai_usage_log.tools_called` registra as tools executadas (NULL = modo clássico, `{}` = modo ferramentas sem tool), agregado por `admin_ai_tools_usage()` no painel `/admin/sistema`. A IA nunca envia mensagem nesse modo — envio continua só nos motores de disparo.

**Follow-up configurável por estágio (Plano 3/3, migrations 552-554)**: cada estágio do pipeline (exceto `descartado`/`vendido`) pode ter regras de follow-up automático — `immediate` (dispara ao entrar no estágio, reusa o evento `lead_status_changed` já existente desde a migration 060) ou `inactivity` (dispara depois de N horas sem o lead responder, com recorrência opcional até um teto de tentativas). Um canal por regra (e-mail ou uma conexão WhatsApp específica, oficial ou não-oficial) — reusa `actionSendEmail`/`actionSendWhatsApp` já existentes, nunca duplica guard de SMTP/janela Meta/template. O caminho `inactivity` usa uma tabela de agendamento (`pipeline_followup_schedule`) processada por um cron novo (`dispatch_due_pipeline_followups`, mesmo molde dos crons de auto-descarte 089/096) que dispara um evento interno (`pipeline_followup_due`) pro `trigger-processor`, que revalida tudo de novo no momento do envio (lead ainda no mesmo estágio? sem resposta nova?) antes de mandar. Limite de plano com 2 dimensões: quantidade de regras ativas (trigger de banco) e volume de envios por mês (enforçado no momento do envio).

**Identidade do contato no WhatsApp oficial — BSUID (implementado em 2026-10-07, ATRÁS de `BSUID_SUPPORT`, desligado por padrão no código — **ligado em produção desde 2026-10-07, junto com `BSUID_CAPTURE_STATUSES`**; migrations 602/603)**: a Meta passou a poder ocultar o telefone de quem adota um *nome de usuário* e, nesse caso, identifica a pessoa por um código próprio (BSUID). **Regra de ouro: o caminho por telefone fica exatamente como era** — o BSUID só entra onde a mensagem seria descartada (webhook sem `from`) ou o envio falharia (lead sem telefone válido), e **telefone válido sempre vence** (nunca se manda `to` e `recipient` juntos). O par BSUID ↔ lead mora na tabela lateral `lead_whatsapp_identities` (não em `leads`; só o `service_role` escreve; `authenticated` lê só por coluna e **nunca** `bsuid`/`parent_bsuid`; trigger recusa identidade de outra org ou de lead anonimizado) e `whatsapp_messages.phone` passou a aceitar `NULL` com `contact_bsuid` (CHECK: telefone OU BSUID). Quem cuida de quê: `_shared/whatsapp/lead-identity.ts` (achar/ligar/substituir; best-effort, nunca lança, orçamento de tempo), `bsuid-rotation.ts` (troca de número: mensagem `system` e campo `user_id_update`), `recipient-resolve.ts` (telefone × BSUID no envio), `capture-status-pairs.ts` (aprende pares pelos status `delivered`/`read`, interruptor próprio `BSUID_CAPTURE_STATUSES`, ligado por último), `log-redact.ts` (BSUID e username nunca em log), `lgpd-export.ts` (export LGPD inclui as identidades). **Nunca cria lead** a partir de mensagem de desconhecido; um "PARAR" de contato só-BSUID não identificado vira notificação para a org (sem dado pessoal). Erro `131062` (tipo de mensagem não aceito para destinatário só-BSUID, ex.: template de autenticação) → `error_kind` permanente `bsuid_unsupported`. A exclusão LGPD (`erase_lead_data`) apaga identidades e mensagens por BSUID; o formulário público de titulares **não** busca por username (só o e-mail tem posse confirmada). Plano, spec, rulings e achados das 3 revisões independentes: `docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md`.

**Enriquecimento de leads pelo site do próprio lead (migrations 605–608; abre para os clientes em 12/11/2026, a vigência do texto legal `2026-10e-accept`)**: fila + worker no mesmo molde do `process-google-api-queue`. Entram só por dois caminhos — `collect-leads` (toda captura que passa por ele — busca manual, agendada ou `POST /leads/search` —, exceto Radar, sem conferir a permissão) e o botão "Enriquecer pelo site" (RPC `request_lead_enrichment`, permissão `can_enrich_leads`) — e ambos passam por `site_enrich_enabled_for(org)`, o **interruptor no banco** (`site_enrich_config`: `enabled`, `effective_at`, `early_org_ids`; só `site_enrich_set_config` o altera, sem variável de ambiente). A fila `lead_enrichment_queue` (só `service_role`, sem FK para `leads`) é consumida pela Edge Function `enrich-lead-website` (cron de 1 min só quando há trabalho devido): `claim` justo entre organizações → lê o `robots.txt`, a home e, só se a home não trouxer um e-mail utilizável, até 2 páginas de contato ou "sobre" (corpo ≤ 400 KB, prazo de 20 s por lead, 1 pedido/s por site, `User-Agent: DizParaBot/1.0 (+https://dizpara.com/bot)`; `classifyWebhookHost` valida o host a cada salto) → `settle_lead_enrichment`, que aplica o resultado, fecha a fila, ajusta a cota e grava o log na MESMA transação, sem sobrescrever dado existente. **Cota mensal por plano** (`lead_enrichment_monthly`: 400 / 900 / 2.600 / 30.000, cobrada ao enfileirar; a vaga só volta se nenhum pedido chegou ao site de terceiro) com espelhos manuais no frontend (`SITE_ENRICH_LIMITS`) e nas Edge Functions (`LEAD_ENRICHMENT_LIMITS`), guardados por testes que leem a migration. A data de abertura existe em três camadas que precisam coincidir (frontend, `plan-limits.ts` e `site_enrich_config.effective_at`); até lá a Landing, a tela de planos, o upgrade/downgrade e os e-mails dizem "a partir de 12/11/2026". Lista de domínios que pediram para não ser lidos: migration 606. Operação, provas, pré-condições e armadilhas: [docs/runbooks/enriquecimento-site-lead.md](./runbooks/enriquecimento-site-lead.md).

## API pública (v1) e webhooks de saída

Integradores (Postman, N8N, Make, automações próprias) acessam a conta por `https://api.dizpara.com/v1/...` com um **token Bearer por usuário** (`dzp_live_…`, mostrado uma única vez; no banco só ficam o prefixo e o hash SHA-256). Referência completa, exemplos e passo a passo de autenticação: **[docs/api/README.md](./api/README.md)**; webhooks: [docs/api/webhooks.md](./api/webhooks.md); publicação no Cloudflare: [docs/api/cloudflare-setup.md](./api/cloudflare-setup.md).

```
Cliente → Cloudflare (Transform Rule: /v1/* → /functions/v1/api-v1/*, injeta apikey + x-app-key)
        → Kong → Edge Function `api-v1` (gateway único, service_role)
```

Pipeline de cada requisição no gateway (`supabase/functions/_shared/api/gateway.ts`): OPTIONS → `x-app-key` de borda → rota 404/405 (sem tocar no banco) → Bearer → `validate_api_token` (hash; revalida que o dono ainda está na org, ainda tem `can_manage_api_tokens` e que os escopos do token ∩ permissões atuais do dono) → assinatura ativa → rate limit (por token e teto agregado por org, limites por plano) → escopo da rota → `Idempotency-Key` (só 2xx ficam guardados, 24h) → handler → auditoria (`log_org_event`, ator = dono do token, `via:'api'`) → envelope `{data, error, meta}`.

**Princípio inegociável: toda ação via API consome a mesma cota/limite da ação equivalente na UI.** Nenhum handler escreve num caminho paralelo: buscar lead passa por `reserve_leads`, disparar campanha por `try_count_whatsapp_campaign_dispatch` + `send-whatsapp`, formulário por `submit-capture-form` (modo interno), criar token/webhook/formulário por triggers `enforce_*_limit` com `FOR UPDATE`. A API existe em todos os planos; o que diferencia é o limite que o plano já tinha + req/min (read/write/send) + nº de tokens (Básico 1 / Starter 2 / Pro 5 / Business 20).

Como o gateway roda com `service_role` (RLS não vale), **todo handler filtra por `org_id`** explicitamente, e RPCs que dependem de `my_org_id()`/`auth.uid()` (NULL em `service_role`) ganharam variantes `api_*` com org/ator explícitos. O runtime do Edge Functions mata a requisição em **60 s** (`workerTimeoutMs`): a busca de leads passa a responder `202 processing` antes disso.

**Webhooks de saída** (`api_webhook_endpoints` / `api_webhook_deliveries`): eventos `lead.created`, `lead.updated`, `lead.status_changed`, `message.received`, `campaign.completed` nascem de **triggers de banco** (migration 572) — nunca de código de aplicação, para pegarem todos os caminhos de escrita; `form.submitted` sai de `submit-capture-form`. Um cron de 30 s aciona `api-webhook-dispatcher` (claim `FOR UPDATE SKIP LOCKED`, assina `HMAC-SHA256(secret, "${t}.${body}")` no header `X-DizPara-Signature`, backoff exponencial até 6 h, desativação automática após falhas consecutivas). O segredo fica no Vault.

## Servidor MCP — IA conectando direto, mesmo motor da API

[Servidor MCP](./mcp/README.md) (Model Context Protocol): um assistente de IA (Claude Code, Cursor, Claude.ai, ChatGPT, n8n) opera a conta via **tools**, cada uma a mesma rota da API pública acima chamada pelo mesmo handler — **não é um motor paralelo**. `tools/call` monta um `ApiContext` sintético e chama `def.handler(ctx)`, então cota, limite de plano, auditoria e isolamento por `org_id` saem idênticos à API REST.

```
Cliente MCP → Cloudflare (mcp.dizpara.com, Fase 8 pendente — hoje só acessível via o app)
            → Kong → Edge Function `mcp-v1` → _shared/mcp/gateway.ts (reusa _shared/api/*)
```

- **Transporte:** Streamable HTTP, JSON-RPC 2.0 (`initialize`/`tools/list`/`tools/call`). Manifesto das 56 tools gerado do mesmo contrato tipado que gera `docs/api/openapi.json` (`src/features/api/lib/mcpTools.ts` → `_shared/mcp/tools.generated.ts`) — uma rota nova da API vira tool automaticamente, sem drift.
- **Autenticação:** Bearer direto (`dzp_mcp_...`, mesma tabela `api_tokens` com `kind='mcp'`) **ou** OAuth 2.1 completo (DCR RFC 7591, PKCE S256 obrigatório, `.well-known` RFC 9728/8414) — detalhe em [docs/mcp/oauth.md](./mcp/oauth.md).
- **Conexões MCP** são um recurso de plano próprio (Starter 1 / Pro 3 / Business 10, Básico sem MCP), com interruptor global da plataforma (rollout controlado) **e** por organização.
- Migrations: 613 (base), 620–622 (OAuth), 623 (visão do superadmin). Referência completa: [docs/mcp/README.md](./mcp/README.md).

## Fluxo de dados de uma campanha (ponta a ponta)

1. **Criação** — `CampaignCreateModal.tsx` monta a campanha (avulsa, agendada, recorrente ou sequência) e persiste em `campaigns` + `campaign_steps` + `campaign_recipients` (o público é resolvido e congelado em linhas nessa tabela no momento da criação — exceto pra Smart Lists/grupos dinâmicos, reavaliados a cada disparo).
2. **Agendamento** — se não for "enviar agora", vira `status='agendada'` com `scheduled_at`. Recorrência gera uma linha de `campaign_schedules`, que o motor de ocorrências materializa periodicamente.
3. **Disparo** — o motor correspondente faz *claim* atômico dos destinatários pendentes (`campaign_recipients`, `FOR UPDATE SKIP LOCKED`) e chama `send-email`/`send-whatsapp`.
4. **Envio** — cada Edge Function de envio aplica as regras anti-ban do canal (velocidade, horário, aquecimento pro WhatsApp), registra `campaign_events`, e atualiza contadores agregados.
5. **Conclusão** — quando não sobra destinatário pendente ou `end_at` é atingido, a campanha vira `status='concluida'`, dispara notificação, e (se recorrente) o schedule já avançou `next_run_at` pra próxima ocorrência independentemente de sucesso ou skip.

## Storage — buckets

| Bucket | Público? | Limite | Uso |
|---|---|---|---|
| `avatars` | Sim | 10 MB | Foto de perfil do usuário |
| `campaign-media` | **Não** (signed URL) | 50 MB | Mídia anexada em campanha/passo de sequência |
| `lead-photos` | **Não** (RLS por org) | 5 MB | Foto do estabelecimento, resolvida do Google Places |
| `platform-campaign-media` | **Não** | 50 MB | Anexos dos templates de campanha da própria plataforma (superadmin) |
| `knowledge-base-files` | **Não** | 5 MB | Arquivos da base de conhecimento do agente de IA |

`avatars` é o único público de propósito. Os outros quatro já foram, em algum momento, expostos incorretamente (ver histórico nas migrations 344/355 — bucket marcado privado mas com policy de `SELECT` ainda pública, ou nunca marcado privado) — corrigidos e verificados. Criar um bucket novo sem escopar a policy de `storage.objects` por `my_org_id()` repete esse erro.

## Onde ir a partir daqui

- **Subir isso do zero:** [docs/INSTALACAO.md](./INSTALACAO.md)
- **Variável de ambiente específica:** [docs/ENV.md](./ENV.md)
- **API pública, tokens e webhooks:** [docs/api/README.md](./api/README.md)
- **Servidor MCP (IA conectando via tools):** [docs/mcp/README.md](./mcp/README.md)
- **Operar em produção (deploy, backup, incidente):** [docs/runbooks/](./runbooks/)
- **Por que uma decisão foi tomada assim:** [docs/adr/](./adr/)
