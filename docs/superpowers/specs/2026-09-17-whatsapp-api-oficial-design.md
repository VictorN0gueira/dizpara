# WhatsApp API Oficial (Meta Cloud API) — Design

## Contexto

Hoje 100% do WhatsApp do DizPara passa pela Evolution API (WhatsApp Web automatizado, self-hosted). Vamos adicionar um segundo provedor: a API oficial da Meta, modelo **Tech Provider** — cada cliente conecta a própria WhatsApp Business Account (WABA) via OAuth (Embedded Signup) e paga a Meta diretamente com o próprio cartão. O DizPara nunca intermedia essa cobrança.

A configuração no painel da Meta já está 100% concluída (App Review aprovado, Business Verification ok, Embedded Signup Configuration criada com `config_id = 1088441526919816`, app publicado). Este documento cobre o desenho técnico do código, que ainda não existe.

Levantamento completo do código real (leitura direta, não suposição) confirmou:
- `whatsapp_instances` não tem coluna de provedor — schema 100% implícito "é Evolution".
- 3 estratégias de credencial diferentes coexistem entre os 3 motores de envio (`send-whatsapp`, `trigger-processor`, `flow-processor`).
- `_shared/evolution.ts` existe mas só cobre o caminho de mensagens interativas — os 3 motores reimplementam o fetch de envio cada um à sua forma.
- `classifyWhatsAppError` (`_shared/send-errors.ts`) casa strings do Baileys/Evolution — nenhuma bate com o formato de erro da Meta (`{"error":{"code":N}}`).
- O guard anti-ban (`_shared/whatsapp-send-guard.ts`) é 100% baseado em aquecimento de chip — não existe equivalente na API oficial, mas já há um caminho de bypass limpo (`isUnrestricted`).
- As variáveis de mensagem (`_shared/message-vars.ts`) usam chave nomeada (`{nome}`), a Meta usa posicional (`{{1}}`); o rodapé de opt-out é anexado em tempo de envio, incompatível com template pré-aprovado.
- A cota de campanhas de WhatsApp (`WHATSAPP_CAMPAIGN_LIMITS`) está triplicada em `_shared/plan-limits.ts`, `plan_resource_limit()` SQL e `OrgContext.tsx`, com teste garantindo sincronia.
- O gate de feature por plano (`canUseAiQualify`/`PLAN_FEATURE_MATRIX`) é o precedente a seguir para "esta org pode usar a API oficial?".

## Decisões de produto (usuário, 2026-09-17)

- Envio pela API oficial é tão livre quanto a Evolution — **sem gate de consentimento no código**.
- Diferenças permitidas entre provedores: grupos (Meta nunca suportou), templates (criação/preço), custo de campanha.
- Planos com direito: **Starter (`inicial`), Pro e Business**.
- Campanha oficial consome a **mesma cota** de campanhas de WhatsApp.
- Spintax e variantes A/B ficam **desabilitados** na conexão oficial (incompatíveis com template pré-aprovado).
- O cliente **não deve precisar abrir o painel da Meta** — templates são criados dentro do DizPara; o único passo inevitável lá (cadastrar cartão) vira fluxo guiado com detecção de erro.

## Decisão-espinha: o provedor vive na instância

`campaigns.channel` continua `'email' | 'whatsapp'`; a campanha continua apontando `campaigns.whatsapp_instance_id`. Adiciona-se `whatsapp_instances.provider`. Consequência: "escolher a API" vira "escolher a conexão" — nada muda em `campaigns`, `campaign_steps`, `campaign_instance_configs`, payload de automação ou de nó de flow. Mantém o raio de impacto pequeno.

## Escopo deste documento: Fase 0 (fundação de dados e credenciais)

Este spec cobre só a Fase 0 do roteiro maior (7 fases, ver plano completo aprovado em sessão de brainstorming). As fases seguintes (conexão/Embedded Signup, camada de envio, webhook, templates, planos/cobrança, frontend) têm specs e planos próprios, escritos quando a Fase 0 estiver em produção.

### Schema

**`whatsapp_instances` ganha colunas** (migration nova):
```
provider              text NOT NULL DEFAULT 'evolution' CHECK (provider IN ('evolution','meta_official'))
waba_id               text
phone_number_id       text
display_phone_number  text
meta_access_token     text            -- plaintext efêmero, trigger move pro Vault e zera (mesmo padrão de evolution_key)
meta_token_vault_id   uuid
meta_token_expires_at timestamptz
quality_rating        text            -- GREEN/YELLOW/RED, vem do webhook (Fase 3)
messaging_limit_tier  text            -- 250/1K/10K/100K, vem do webhook (Fase 3)
```
`evolution_url`/`evolution_key` perdem o `NOT NULL` (instância oficial não tem nenhum dos dois — herdado de `001_initial.sql`).

**Vault do token da Meta**: réplica exata do padrão de `evolution_key` (migration 085) — trigger `BEFORE INSERT OR UPDATE OF meta_access_token` move o valor pra `vault.secrets` e zera a coluna; RPC `get_meta_token(p_instance_id)` lê `vault.decrypted_secrets`. Diferença deliberada do `get_evolution_key`/`get_smtp_password` originais: o `REVOKE` nomeia `PUBLIC, anon, authenticated` explicitamente (não só `PUBLIC`) — é a convenção corrigida que o CLAUDE.md deste projeto documenta como necessária (`REVOKE FROM PUBLIC` sozinho já foi no-op real neste projeto).

**3 tabelas novas:**

`whatsapp_templates` — estúdio de templates (corpo cheio na Fase 4, schema criado agora): `org_id`, `instance_id`, `meta_template_id`, `name`, `language` (default `pt_BR`), `category` (`MARKETING`/`UTILITY`/`AUTHENTICATION`), `status` (`draft`/`pending`/`approved`/`rejected`/`paused`/`disabled`), `rejection_reason`, `components jsonb`, `variable_map jsonb`.

`whatsapp_official_usage_log` — metering de custo real, espelha `ai_usage_log` (migration 464): `org_id`, `instance_id`, `conversation_id`, `category`, `country`, `cost_usd`, `billable`, `created_at`. **Diferença deliberada de `ai_usage_log`**: RLS permite leitura tanto por `is_platform_admin()` quanto pela própria org (`org_id = my_org_id()`) — `ai_usage_log` é ferramenta interna só-admin, mas aqui o cliente precisa ver quanto está gastando (decisão de produto da Fase 5).

`whatsapp_conversation_prices` — tabela de preço importada à mão (Meta não expõe API de cotação): `country`, `category`, `price_usd`, `effective_from`. Só-admin (mesmo padrão de tabela de configuração global).

### Segredos

Global (plataforma, não por-org) — seguem o padrão **já usado por `EVOLUTION_API_URL`/`EVOLUTION_API_KEY`/`OPENAI_API_KEY`**: variável de ambiente do runtime Deno (Docker/Easypanel), lida via `Deno.env.get`, documentada em `docs/ENV.md`. **Não é Vault** — Vault neste projeto é reservado para segredo dinâmico por-linha (senha SMTP por config, chave Evolution por instância), não para segredo estático da plataforma.

| Variável | Sensível | Onde |
|---|---|---|
| `META_APP_ID` | não (vai pro browser via SDK) | env pública `VITE_META_APP_ID` (frontend) |
| `META_EMBEDDED_SIGNUP_CONFIG_ID` = `1088441526919816` | não | env pública `VITE_META_EMBEDDED_SIGNUP_CONFIG_ID` (frontend) |
| `META_APP_SECRET` | **sim** | env Edge Function (Docker/Easypanel), nunca no frontend |
| `META_WEBHOOK_VERIFY_TOKEN` | sim | env Edge Function |
| `META_GRAPH_VERSION` (ex. `v21.0`) | não | env Edge Function |

Por-instância (dinâmico, criado em runtime pelo OAuth do cliente): `meta_access_token` → Vault, exatamente como `evolution_key`.

## Fora de escopo deste spec

Callback do Embedded Signup, cron de renovação de token, camada de provedor (`_shared/whatsapp/`), webhook de entrada, templates (corpo funcional), gate de plano, frontend — cada um ganha spec e plano próprios quando a Fase 0 estiver em produção.

## Verificação

1. `pnpm build` limpo; `deno check` sem erro novo (baseline via `git stash`).
2. Dry-run `BEGIN;`/`ROLLBACK;` da migration antes de aplicar.
3. `has_function_privilege('anon'/'authenticated'/'public', 'get_meta_token(uuid)', 'execute')` → `false` nas três; confirmar `service_role` consegue chamar.
4. Confirmar que uma instância Evolution existente continua com `provider='evolution'` e todos os campos antigos intactos (sem backfill necessário, `DEFAULT` cobre).
5. Teste funcional do trigger: inserir uma linha de teste com `meta_access_token` preenchido (org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`, nunca org real) e confirmar que a coluna zera e `meta_token_vault_id` é preenchido; chamar `get_meta_token` e confirmar que devolve o valor original; deletar a linha de teste depois.
