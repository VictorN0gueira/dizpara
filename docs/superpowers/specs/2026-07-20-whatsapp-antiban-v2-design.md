# Anti-Ban WhatsApp v2 + Isenção de Banimento nos Termos — Design

## Contexto

O DizPara já tem uma base anti-ban sólida: warm-up gradual 15→1000/dia por chip, 4 velocidades de envio (3–30min entre mensagens), jitter aleatório no intervalo, simulação de "digitando…" proporcional ao texto, janela de horário de trabalho, limite diário por chip, circuit breaker (5 falhas seguidas), dedup por chip/dia, opt-out automático ("SAIR" etc.), variantes A/B/C de mensagem. O usuário quer reduzir ainda mais o risco de banimento — **sem proxy (explicitamente descartado)** — e formalizar a isenção de responsabilidade por banimentos nos Termos de Uso com re-aceite forçado, mais um aviso de risco visível no modal de campanha.

Decisões validadas com o usuário via AskUserQuestion: as 7 melhorias abaixo (A1–A9, exceto A6 que é consequência), Termos com bump de versão + re-aceite via TermsGate existente, aviso in-app no modal. O "aquecedor de chip" (conversas automáticas entre números da mesma org) foi adiado como projeto futuro separado.

## Fatos verificados no código (base do design)

- Sender real: `supabase/functions/send-whatsapp/index.ts` (~1833 linhas) com **2 loops quase duplicados**: multi-instância (~530–1104) e legado (~1108–1823). Todo hook por-mensagem precisa entrar nos DOIS.
- `batchSize=1` sempre; delays >90s agendam via `campaigns.next_batch_at` + cron `auto-resume-campaigns`; ≤90s dormem in-process.
- **Cap diário difere por modo**: legado usa `min(daily_limit, warmup.maxPerDay)` (~383–392); multi usa quota atômica por chip via `claim_campaign_recipients`/`instance_daily_quotas` (~584 e ~617).
- **Não existe rastreamento de resposta por campanha**: replies vão pra `whatsapp_messages`; o webhook (`whatsapp-webhook/index.ts` ~278–321) já calcula a atribuição de campanha (`lastRecipient`) mas só emite evento transiente — nada persistido.
- `pause_reason` tem CHECK constraint (migration 041): `('user','daily_limit','rate_limit','error')` — adicionar valor exige migration.
- `lead_instance_contacted` (PK lead_id, instance_id, contact_date) não tem org_id, mas lead_id é UUID de lead org-scoped — query global por lead é segura entre orgs.
- Versão dos termos `'2026-05-accept'` hardcoded em 2 lugares: `Auth.tsx` e `OrgContext.tsx`. TermsGate (modal bloqueante) já força re-aceite quando a versão do profile não bate.
- Infra de health de instância já existe em parte: migrations `177_instance_health_rpc.sql` / `179_health_rpc_v2.sql` + `CampaignContactHealth.tsx`.
- Próxima migration livre: 261.

## Parte A — Melhorias anti-ban

### A1. Spintax `{a|b|c}`
- NEW `supabase/functions/_shared/spintax.ts`: `resolveSpintax(text, rand = Math.random)` — parser recursivo de chaves balanceadas, split só em `|` de nível superior; grupos sem `|` (ex: `{nome}`) ficam intactos; chaves desbalanceadas passam intactas (nunca lança).
- Resolvido **ANTES** da substituição de variáveis de template: evita injeção via dados do lead contendo `|`, e suporta `{Oi {nome}|Olá {nome}}` (variável aninhada em opção).
- NEW `_shared/spintax.test.ts`: passthrough, distribuição, aninhamento com var, desbalanceado, `{nome}` intacto, determinismo com rand injetado.
- Hooks de 1 linha nos 2 loops do sender (legado ~1436, multi ~801, após seleção de variante A/B/C). Sequências cobertas automaticamente (mesmo caminho de código).
- NEW espelho `src/lib/spintax.ts` para preview no frontend (padrão "manter em sincronia" já usado por warmup.ts).

### A2. Jitter no cap diário
- NEW `_shared/cap-jitter.ts` + teste: `jitterDailyCap(cap, instanceId, dateBRT)` — hash FNV-1a de `${instanceId}:${dateBRT}` → fração em [-0.10, +0.10], `Math.max(1, round(cap*(1+frac)))`. Determinístico por (chip, dia): invocações repetidas do cron concordam sem estado em DB.
- Aplicado nos ~5 pontos de consumo de cap (legado ~383–392 e re-check ~1704; multi ~584 e ~617). Nunca dentro de SQL.

### A3. Cooldown global por lead/dia
- As 2 queries de dedup deixam de filtrar por `instance_id` — um lead contatado hoje por QUALQUER chip da org é pulado (`error_kind='deduped_today'` inalterado). Sempre-on, sem toggle.
- Exceção: follow-up de sequência (`step_id` presente) mantém o filtro por instância — preserva a semântica atual das sequências.

### A4. Pausas de descanso (migration 261)
- `campaigns.sends_since_rest int NOT NULL DEFAULT 0` + `campaigns.rest_threshold int DEFAULT NULL`; RPC `atomic_increment_sent_today` estendida (mesma assinatura) para incrementar também `sends_since_rest`; `random_interval` ganha DEFAULT true no DB.
- A cada 20–30 envios (25 ±20%, rolado e persistido por ciclo), o sender agenda um descanso de 15–30min aleatório via `next_batch_at` (mecanismo existente — status continua `enviando`, cron retoma sem mudanças), zera contador e re-rola o threshold.

### A5. Sentinela de engajamento (migration 262)
- `campaign_recipients.replied_at timestamptz` + índice parcial; `campaigns.sentinel_baseline_sent int NOT NULL DEFAULT 0`; CHECK de `pause_reason` recriado com `'no_engagement'`; `resume_campaign` recriado (base migration 239) — ao retomar de `no_engagement`, `sentinel_baseline_sent = sent_count` (re-arma a janela só nesse caso).
- Webhook persiste `replied_at` no recipient correspondente quando o lead responde (a atribuição já é calculada hoje, só não era gravada).
- Sender: 1 check por invocação — se `sent_count - sentinel_baseline_sent >= 30` e zero recipients com `replied_at`, pausa com `pause_reason='no_engagement'` + notificação explicando o risco (taxa de resposta zero é sinal forte pro algoritmo do Meta) e como retomar.
- Frontend: `'no_engagement'` no union de types + banner em `CampaignDetail.tsx` espelhando o banner de `daily_limit`.

### A6. Defaults mais seguros
- `CampaignCreateModal.tsx`: `randomInterval` default true; `dailyLimitEnabled` default true em campanha nova (sem prefill).

### A7. Marcar mensagens recebidas como lidas
- Webhook: ao receber mensagem inbound de lead, chamar o endpoint da Evolution API de marcar como lida com delay aleatório de 2–8s (confirmar path exato da API na integração existente durante o plano). Best-effort: try/catch isolado, falha nunca quebra o webhook.

### A8. Jitter na janela de trabalho + aviso de link
- Offset determinístico por (campanha, dia) de 0–20min no início da janela de trabalho (mesmo padrão FNV-1a, chave `campaignId:date`) — não começar todo dia exatamente às 08:00.
- Aviso amarelo não bloqueante no modal quando a 1ª mensagem contém URL ou mídia: links/mídia em mensagem fria pesam muito no spam score; recomendar enviar link só após a primeira resposta.

### A9. Score de saúde do chip
- Score 0–100 por instância a partir de dados existentes: estágio de warm-up, volume vs cap, taxa de falha recente, taxa de resposta (via `replied_at` da A5), status de conexão. Rótulos Excelente/Bom/Atenção/Risco + dica de ação.
- Reusar RPCs de health existentes (177/179) — ler o que já retornam antes de criar algo; se faltar agregado, 1 RPC novo consolidado (migration), não N queries no cliente.
- UI: badge/card na página Conexões e no seletor de instância do modal de campanha.

## Parte B — Termos de Uso + aviso in-app

### B1. Termos (`src/pages/legal/Termos.tsx`)
- Nova seção após "4. Uso Aceitável": **"5. Riscos do WhatsApp e Isenção de Responsabilidade por Banimentos"** — envio em massa sujeito às políticas do Meta; banimentos podem ocorrer mesmo seguindo as boas práticas; o DizPara fornece mitigação (velocidade, aquecimento, limites, descansos) mas **não garante** e **não se responsabiliza** por banimentos/suspensões/restrições impostas pelo WhatsApp/Meta nem por perdas decorrentes; o usuário é o único responsável pelo uso do seu número.
- Renumerar seções seguintes (5→6 … 10→11); referência cruzada na antiga seção de limitação de responsabilidade; atualizar callout "Resumo rápido" e "Última atualização" (2 ocorrências).

### B2. Bump de versão + re-aceite forçado
- Extrair a constante para `src/lib/termsVersion.ts` (`TERMS_VERSION = '2026-07-accept'`), usada em `Auth.tsx` e `OrgContext.tsx` (hoje duplicada). O TermsGate existente força todo usuário a re-aceitar no próximo login.

### B3. Aviso in-app
- Texto permanente na seção anti-ban do modal de campanha WhatsApp: risco de banimento existe mesmo com proteções ativas; o DizPara não se responsabiliza; link para `/termos`.
- Atualizar artigo de campanha em `Ajuda.tsx` mencionando as novas proteções (descanso automático, sentinela, spintax).

## Segurança

- Nenhum segredo novo. As mudanças no sender são cirúrgicas (funções puras + hooks pequenos); org-scoping preservado em todas as queries (dedup global é por lead_id, que já é org-scoped).

## Testes

- Unidade Deno: spintax (6 casos), cap-jitter (determinismo, faixa, mínimo 1). `deno check` sem categoria nova de erro (baseline `never` tolerada).
- Frontend: tsc/test/build verdes.
- Pós-deploy: smoke 401 nos endpoints; teste funcional real via Playwright (conta admin de teste) — defaults novos + avisos visíveis no modal, nova seção em /termos, TermsGate pedindo re-aceite após logout/login, score de saúde renderizando em Conexões.
- NÃO disparar campanha real de WhatsApp para leads reais — mecânica de envio validada por unidade + review; disparo real fica para verificação supervisionada do usuário.

## Deploy

Manual via SSH (migrations 261/262 + eventual RPC do score, `send-whatsapp`, `whatsapp-webhook`, `_shared/{spintax,cap-jitter}.ts`) + frontend via git push + Easypanel "Implantar".

## Explicitamente fora deste projeto

- Proxy — descartado pelo usuário.
- Aquecedor de chip (conversas automáticas entre números da org) — projeto futuro separado.
- Re-aquecimento automático pós-desconexão, blocklist global de telefones, priorização de leads conhecidos — não escopados.
