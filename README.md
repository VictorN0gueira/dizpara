# DizPara — SaaS de Prospecção e Disparo de Leads

> Capture leads via Google Maps e dispare campanhas de Email e WhatsApp com controle anti-ban, agendamento, automações e analytics — tudo em uma plataforma multi-tenant.

---

## Sumário

- [Visão Geral](#visão-geral)
- [Stack Tecnológica](#stack-tecnológica)
- [Arquitetura](#arquitetura)
- [Pré-requisitos](#pré-requisitos)
- [Rodando Localmente](#rodando-localmente)
- [Variáveis de Ambiente](#variáveis-de-ambiente)
- [Banco de Dados](#banco-de-dados)
- [Migrações](#migrações)
- [Edge Functions](#edge-functions)
- [Integrações](#integrações)
- [Planos e Faturamento](#planos-e-faturamento)
- [Segurança e Multi-Tenant](#segurança-e-multi-tenant)
- [Deploy em Produção](#deploy-em-produção)

---

## Visão Geral

O **DizPara** é um SaaS B2B de prospecção e disparo de mensagens. O usuário cadastra sua empresa, captura leads via Google Maps Places API, organiza em grupos e dispara campanhas de Email (SMTP) ou WhatsApp (Evolution API) com:

- Deduplicação automática por `place_id` do Google
- Controle anti-ban: velocidade de envio, intervalo aleatório, limite diário e horário de funcionamento
- Agendamento de campanhas e múltiplas variantes de mensagem (A/B)
- Automações por gatilho (novo lead, mudança de status, data agendada)
- Campos personalizados por lead
- Analytics: leads por dia, leads por estado, taxa de entrega
- Notificações em tempo real via Supabase Realtime
- Isolamento total entre orgs via Row Level Security (RLS)

**URL de produção:** `https://diz-para.vnone.com.br`

---

## Stack Tecnológica

| Camada | Tecnologia |
|--------|-----------|
| Frontend | React 18 + TypeScript + Vite |
| Estilização | Tailwind CSS + shadcn/ui (Radix UI) |
| Ícones | Phosphor Icons |
| Roteamento | React Router v6 (lazy + Suspense) |
| Estado / Cache | TanStack React Query + Context API |
| Formulários | React Hook Form + Zod |
| Gráficos | Recharts |
| Animações | Framer Motion |
| Backend | Supabase (PostgreSQL + Edge Functions + RLS + Realtime) |
| Autenticação | Supabase Auth |
| Pagamentos | Stripe (subscriptions) |
| Email | SMTP via Nodemailer (configuração do usuário) |
| WhatsApp | Evolution API (instância do usuário) |
| Leads | Google Maps Places API |
| IA | Anthropic Claude API (geração de mensagem) |

---

## Arquitetura

```
┌─────────────────────────────────────────────────────────────┐
│                        FRONTEND (Vite)                       │
│                                                             │
│  React Router ──► AppLayout                                 │
│                    ├── Sidebar (nav colapsável)             │
│                    ├── Header (breadcrumb, notificações)    │
│                    └── <Outlet> (páginas lazy-loaded)       │
│                                                             │
│  Contextos:                                                 │
│    AuthContext ──► sessão Supabase Auth                     │
│    OrgContext  ──► org, plano, quotas, subscription state   │
└────────────────────────┬────────────────────────────────────┘
                         │ HTTPS / WS (Realtime)
┌────────────────────────▼────────────────────────────────────┐
│                     SUPABASE                                 │
│                                                             │
│  PostgreSQL (RLS)          Edge Functions (Deno)            │
│  ├── organizations         ├── collect-leads                │
│  ├── profiles              ├── send-email                   │
│  ├── subscriptions         ├── send-whatsapp                │
│  ├── leads                 ├── create-checkout-session      │
│  ├── campaigns             ├── stripe-webhook               │
│  ├── campaign_recipients   ├── cancel-subscription          │
│  ├── email_configs         ├── connect-whatsapp             │
│  ├── whatsapp_instances    ├── manage-whatsapp-instance     │
│  ├── lead_groups           ├── check-whatsapp-status        │
│  ├── triggers              ├── whatsapp-webhook             │
│  ├── notifications         ├── trigger-processor            │
│  ├── lead_search_cache     ├── test-smtp                    │
│  └── ...                   └── generate-message             │
└─────────────────────────────────────────────────────────────┘
         │                    │                    │
         ▼                    ▼                    ▼
   Google Maps API       Evolution API        Stripe API
   (Places Search)     (WhatsApp Gateway)  (Subscriptions)
```

### Fluxo de dados principal

```
1. Usuário cadastra → Trigger cria org + profile (role=owner)
2. Seleciona plano → Stripe Checkout → Webhook atualiza subscription
3. Captura leads → collect-leads → Google Maps → INSERT em leads (dedup)
4. Cria campanha → campaign_recipients para cada lead
5. Dispara → send-email / send-whatsapp → atualiza recipients
6. Notificações Realtime → toast no frontend
```

---

## Pré-requisitos

- **Node.js** 18+ e **pnpm** 9+
- **Supabase CLI** instalado globalmente
- Conta no **Supabase** (projeto criado)
- Conta no **Stripe** (modo test)
- Chave da **Google Maps Places API**
- Instância **Evolution API** acessível

```bash
npm install -g supabase
npm install -g pnpm
```

---

## Rodando Localmente

### 1. Clone e instale dependências

```bash
git clone <repo-url>
cd diz-para
pnpm install
```

### 2. Configure o arquivo `.env`

Crie `.env` na raiz (nunca commitar):

```env
VITE_SUPABASE_URL=https://ekexwfgkvimblauzuybn.supabase.co
VITE_SUPABASE_ANON_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...
VITE_STRIPE_PUBLISHABLE_KEY=pk_test_51Sj...
```

### 3. Configure os secrets das Edge Functions

No Supabase Dashboard → **Settings → Edge Functions → Secrets** ou via CLI:

```bash
npx supabase secrets set \
  GOOGLE_MAPS_API_KEY=AIzaSy... \
  STRIPE_SECRET_KEY=sk_test_51Sj... \
  STRIPE_WEBHOOK_SECRET=whsec_... \
  SUPABASE_SERVICE_ROLE_KEY=eyJhbG... \
  APP_ENCRYPTION_KEY=$(openssl rand -hex 32) \
  EVOLUTION_API_URL=https://evo.vnone.com.br \
  EVOLUTION_API_KEY=429683C4... \
  ANTHROPIC_API_KEY=sk-ant-... \
  APP_URL=https://diz-para.vnone.com.br \
  --project-ref ekexwfgkvimblauzuybn
```

> `APP_ENCRYPTION_KEY` é usado para `pgp_sym_encrypt` das senhas SMTP no banco.

### 4. Execute as migrações

```bash
# Aplique cada migration no Supabase Dashboard → SQL Editor
# ou via CLI (requer link ao projeto):
npx supabase db push
```

### 5. Inicie o servidor de desenvolvimento

```bash
pnpm dev
```

Acesse: `http://localhost:5173`

---

## Variáveis de Ambiente

### Frontend (`.env`)

| Variável | Descrição |
|----------|-----------|
| `VITE_SUPABASE_URL` | URL do projeto Supabase |
| `VITE_SUPABASE_ANON_KEY` | Chave anon pública do Supabase |
| `VITE_STRIPE_PUBLISHABLE_KEY` | Chave pública do Stripe |

### Edge Functions (Supabase Secrets)

| Secret | Descrição |
|--------|-----------|
| `SUPABASE_SERVICE_ROLE_KEY` | Chave service role (acesso total ao banco) |
| `GOOGLE_MAPS_API_KEY` | Chave da Google Maps Places API |
| `STRIPE_SECRET_KEY` | Chave secreta do Stripe |
| `STRIPE_WEBHOOK_SECRET` | Segredo do webhook do Stripe |
| `APP_ENCRYPTION_KEY` | Chave hex 32 bytes para criptografar senhas SMTP |
| `EVOLUTION_API_URL` | URL base da instância Evolution API |
| `EVOLUTION_API_KEY` | Chave global da Evolution API |
| `ANTHROPIC_API_KEY` | Chave da API do Claude (geração de mensagem com IA) |
| `APP_URL` | URL pública da aplicação (redirect do Stripe) |

> **Nunca** coloque secrets de servidor no `.env` com prefixo `VITE_` — eles ficam expostos no bundle do frontend.

---

## Banco de Dados

### Schema completo

#### `organizations` — raiz do tenant

| Coluna | Tipo | Descrição |
|--------|------|-----------|
| `id` | uuid PK | Identificador da org |
| `name` | text | Nome da empresa |
| `slug` | text unique | Slug URL-friendly |
| `plan` | text | `inicial` \| `pro` \| `business` |
| `leads_used` | int | Leads capturados no ciclo atual |
| `leads_limit` | int | Limite do plano |
| `leads_cycle_start` | timestamptz | Início do ciclo de 30 dias |

#### `profiles` — 1:1 com `auth.users`

| Coluna | Tipo | Descrição |
|--------|------|-----------|
| `id` | uuid PK | = `auth.uid()` |
| `org_id` | uuid FK | Organização do usuário |
| `name` | text | Nome completo |
| `role` | text | `owner` \| `admin` \| `member` |
| `avatar_url` | text | URL do avatar (storage) |

#### `subscriptions` — dados Stripe

| Coluna | Tipo | Descrição |
|--------|------|-----------|
| `org_id` | uuid | Organização |
| `stripe_customer_id` | text | ID do customer no Stripe |
| `stripe_subscription_id` | text | ID da subscription |
| `status` | text | `trialing` \| `active` \| `past_due` \| `canceled` \| `unpaid` |
| `plan` | text | Plano atual |
| `current_period_end` | timestamptz | Fim do período atual |
| `grace_period_end` | timestamptz | Fim do grace period (3 dias após `past_due`) |

#### `leads`

| Coluna | Tipo | Descrição |
|--------|------|-----------|
| `org_id` | uuid | Organização |
| `name` | text | Nome do estabelecimento |
| `email` | text | Email |
| `phone` | text | Telefone |
| `category` | text | Categoria (ex: restaurante) |
| `city` / `state` | text | Localização |
| `website` | text | Website |
| `rating` | numeric | Avaliação Google (0–5) |
| `source` | text | `google_maps` \| `csv` \| `manual` |
| `source_id` | text | Place ID do Google (dedup key) |
| `tags` | text[] | Tags livres |
| `status` | text | `novo` \| `em_contato` \| `convertido` \| `descartado` |
| `custom_fields` | jsonb | Campos personalizados da org |
| `photo_url` | text | URL permanente da foto (Google CDN) — preenchida na captura via Maps |

**Índice único:** `(org_id, source, source_id)` — evita leads duplicados do Google Maps.

#### `campaigns`

| Coluna | Tipo | Descrição |
|--------|------|-----------|
| `channel` | text | `email` \| `whatsapp` |
| `status` | text | `rascunho` \| `agendada` \| `enviando` \| `concluida` \| `pausada` \| `erro` |
| `body_text` | text | Corpo da mensagem |
| `body_html` | text | Corpo HTML (email) |
| `body_variants` | jsonb | Array de `{body}` para A/B |
| `send_speed` | text | `lento` \| `medio` \| `rapido` |
| `daily_limit` | int | Limite diário de envios |
| `random_interval` | bool | Intervalo aleatório entre envios |
| `work_hours_start/end` | text | Horário de funcionamento (HH:MM) |
| `scheduled_at` | timestamptz | Agendamento |
| `end_at` | timestamptz | Encerramento automático |
| `sent_count` / `failed_count` | int | Contadores atualizados por trigger |

#### `campaign_recipients`

| Coluna | Tipo | Descrição |
|--------|------|-----------|
| `status` | text | `pendente` \| `enviado` \| `falhou` \| `abriu` \| `clicou` |
| `sent_at` | timestamptz | Horário do envio |
| `error_msg` | text | Mensagem de erro |

#### `email_configs`

| Coluna | Tipo | Descrição |
|--------|------|-----------|
| `smtp_host/port` | text/int | Servidor SMTP |
| `smtp_user/password` | text | Credenciais |
| `from_name/email` | text | Remetente |
| `is_verified` | bool | Testado com sucesso |

#### `whatsapp_instances`

| Coluna | Tipo | Descrição |
|--------|------|-----------|
| `instance_name` | text | Nome na Evolution API |
| `status` | text | `disconnected` \| `qr_pending` \| `connected` \| `error` |
| `evolution_url` | text | URL da instância |
| `evolution_key` | text | Chave da instância |
| `qr_code` | text | QR code base64 para escaneio |
| `webhook_registered` | bool | Webhook de recebimento configurado |

#### `triggers` — automações

| Coluna | Tipo | Descrição |
|--------|------|-----------|
| `event_type` | text | `lead_created` \| `lead_status_changed` \| `scheduled` \| `message_received` |
| `conditions` | jsonb | Ex: `{ "to_status": "convertido" }` |
| `action_type` | text | `send_whatsapp` \| `send_email` \| `add_tag` \| `change_status` |
| `action_payload` | jsonb | Parâmetros da ação |
| `enabled` | bool | Ativo ou não |

#### Outras tabelas

| Tabela | Descrição |
|--------|-----------|
| `lead_groups` | Grupos de leads com ícone e cor |
| `lead_group_members` | Relação N:N leads ↔ grupos |
| `notifications` | Notificações por org (Realtime) |
| `lead_search_cache` | Cache de buscas Google Maps (30 dias TTL) |
| `lead_custom_field_definitions` | Campos extras configurados pela org |

### Função helper RLS

```sql
create or replace function public.my_org_id()
returns uuid language sql stable security definer as $$
  select org_id from public.profiles where id = auth.uid()
$$;
```

Todas as tabelas com `org_id` usam:

```sql
create policy "isolamento_org" on public.<tabela>
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());
```

---

## Migrações

As migrações estão em `supabase/migrations/` e devem ser aplicadas **em ordem** no SQL Editor do Supabase Dashboard ou via `npx supabase db push`.

| Arquivo | Descrição |
|---------|-----------|
| `001_initial.sql` | Schema base: orgs, profiles, subscriptions, leads, campaigns, recipients, RLS, triggers automáticos |
| `003_campaign_media.sql` | Suporte a mídia em campanhas (`media_url`, `media_type`) |
| `004_leads_cycle.sql` | Ciclo de renovação de leads (`leads_cycle_start`) |
| `005_notifications.sql` | Tabela de notificações por org |
| `006_lead_groups.sql` | Grupos de leads + tabela de membros |
| `007_search_cache.sql` | Cache de buscas Google Maps |
| `008_update_plans.sql` | Atualiza planos: `basico→inicial`, `profissional→pro`, `elite→business`; novos limites |
| `009_add_grace_period.sql` | Coluna `grace_period_end` em `subscriptions` (3 dias após `past_due`) |
| `010_campaign_antiban.sql` | Configurações anti-ban: `send_speed`, `daily_limit`, `random_interval`, `work_hours_*`, `end_at` |
| `011_campaign_variants.sql` | Variantes de mensagem A/B (`body_variants jsonb[]`) |
| `012_triggers.sql` | Tabela de automações (`triggers`) |
| `013_custom_fields.sql` | Campos personalizados por lead |
| `014_whatsapp_messages.sql` | Histórico de mensagens WhatsApp |
| `015_triggers_message_received.sql` | Suporte ao evento `message_received` em triggers |
| `016_webhook_registered.sql` | Flag `webhook_registered` em `whatsapp_instances` |
| `017_security_fixes.sql` | Ajustes adicionais de RLS policies |
| `018_avatar_support.sql` | Coluna `avatar_url` em `profiles` |
| `019_lead_photo_url.sql` | Coluna `photo_url` em `leads` — armazena URL permanente da foto do Google CDN |
| `020_fix_handle_new_user_plan.sql` | Corrige trigger `handle_new_user` que inseria `plan='basico'` (inválido pós-migration 008) — signup falhava |
| `021_scheduled_searches.sql` | Tabela `scheduled_searches` + RLS + Realtime para a feature de buscas agendadas (requer `pg_cron` habilitado + cron job apontando para `run-scheduled-searches`) |
| `022_tag_crud_rpcs.sql` | RPCs `rename_tag` e `delete_tag` — propagam em `leads.tags` e em `triggers` (action_payload e conditions) |
| `023_bulk_tag_rpcs.sql` | RPCs `bulk_add_tags(uuid[], text[])` e `bulk_remove_tags(uuid[], text[])` — operações em massa para a bulk-actions bar da página de Leads |
| `024_tags_registry.sql` | Tabela `public.tags` (registry) — permite criar tags standalone em Settings sem precisar aplicar a um lead; RPCs `rename_tag`/`delete_tag` propagam no registry também |
| `025_superadmin.sql` | Painel SuperAdmin — tabela `platform_admins`, função `is_platform_admin()` SECURITY DEFINER, `admin_audit_log` imutável, colunas `suspended_*` em organizations, policies cross-org de SELECT pra platform admins |
| `026_superadmin_hardening.sql` | Hardening: FKs `admin_audit_log.admin_id` e `platform_admins.granted_by` viram `ON DELETE SET NULL` (não bloqueia delete de user com histórico); RPC `revoke_platform_admin(uuid)` atômica com advisory lock (evita race do "último admin") |
| `027_lead_email_source.sql` | Coluna `email_source` em leads (`google_maps` \| `manual` \| `csv` \| `rdap`) — rastreia a origem do email pra auditoria e UX |
| `028_campaign_control.sql` | RPCs `pause_campaign`, `resume_campaign`, `restart_campaign` — controle de campanha (pausar/retomar/reiniciar) com validação de transição de status e isolamento por org |
| `029_recipient_error_kind.sql` | Coluna `error_kind` em campaign_recipients — categoriza erros de envio (WhatsApp/SMTP) pra UI mostrar com ícone + dica de ação |
| `030_lead_scoring.sql` | Lead Scoring — colunas `lead_score`/`score_factors` em leads, tabela `lead_scoring_config` (keywords + sensibilidade por org), RPCs `calculate_lead_score` e `recalculate_all_lead_scores`, trigger que recalcula automaticamente quando dados do lead mudam |
| `031_resource_limits.sql` | Enforcement server-side dos limites por plano — função `plan_resource_limit(plan, resource)` + triggers `BEFORE INSERT` em `email_configs` e `whatsapp_instances`. Fecha bypass via DevTools/curl: antes o limite era checado só no front (`disabled={atLimit}`). Limites mantidos em sync com `src/contexts/OrgContext.tsx` |
| `032_grace_warning_cron.sql` | Email transacional de aviso 24h antes de suspensão por inadimplência — coluna `grace_warning_sent_at` em subscriptions + função `trigger_grace_warnings()` + pg_cron horário. Lê secrets do Vault (`transactional_url`, `internal_function_token`). Idempotente (trigger reseta flag quando `grace_period_end` muda) |

> **Importante:** A migration `001_initial.sql` inclui o trigger `handle_new_user` que cria automaticamente `organizations` e `profiles` quando um usuário se cadastra via Supabase Auth.

### Edge Function `send-transactional-email`

Envia os 4 emails transacionais (compra, renovação, cancelamento, aviso de 24h pré-suspensão) via SMTP Hostinger. Autenticação **server-to-server only** via header `X-Internal-Token` (token custom guardado em vault + Edge Function secret `INTERNAL_FUNCTION_TOKEN`).

**Disparadores:**
- `stripe-webhook` chama em `checkout.session.completed` (purchase), `invoice.payment_succeeded` (renewal), `customer.subscription.deleted` (cancellation)
- `pg_cron` chama via `trigger_grace_warnings()` 1x/hora (grace_warning quando `grace_period_end` ≤ 24h)

**Secrets necessários (Edge Function):**
- `TRANSACTIONAL_SMTP_HOST`, `TRANSACTIONAL_SMTP_PORT`, `TRANSACTIONAL_SMTP_USER`, `TRANSACTIONAL_SMTP_PASSWORD`, `TRANSACTIONAL_SMTP_FROM_NAME`, `TRANSACTIONAL_SMTP_FROM_EMAIL`
- `INTERNAL_FUNCTION_TOKEN` (token custom; também guardado no Vault como `internal_function_token` pro cron acessar)

**Vault secrets necessários:**
- `transactional_url` — URL completa da Edge Function
- `internal_function_token` — mesmo token do Edge Function secret

---

## Edge Functions

Todas as funções ficam em `supabase/functions/<nome>/index.ts` e rodam em Deno.

### `collect-leads`
Captura leads via Google Maps Places API.

**Entrada:** `{ query, location, maxResults, orgId }`

**Fluxo:**
1. Verifica quota da org (`leads_limit - leads_used`)
2. Checa cache (`lead_search_cache`) — 30 dias de TTL por hash SHA-256
3. Busca no Google Maps Text Search + fetchDetails (telefone, site, foto)
4. Resolve `photo_reference` → URL permanente do Google CDN via redirect manual (sem expor API key)
5. Geocoding para cidade/estado
6. Smart expansion: micro-região, zonas de SP/RJ/BH, fallback por estado
7. Upsert em `leads` com `onConflict: (org_id, source, source_id)` — dedup por `place_id`
8. Decrementa `leads_used` na org
9. Retorna `{ inserted, skipped, quota_remaining }`

> **Foto dos leads:** a URL armazenada aponta para `lh3.googleusercontent.com` (CDN do Google). Não contém a API key. Leads sem foto cadastrada exibem a inicial do nome no avatar da lista.

---

### `send-email`
Processa envio de campanhas de email em lotes de 50.

**Entrada:** `{ campaign_id }`

**Fluxo:**
1. Busca campanha + config SMTP + recipients `pendente`
2. Busca mídia (se houver) para attachment
3. Renderiza template com variáveis `{nome}`, `{email}`, `{telefone}`, `{cidade}`, `{empresa}`, `{data}`, `{hora}`
4. Envia via Nodemailer com a config SMTP da org
5. Atualiza recipient: `enviado` + `sent_at` ou `falhou` + `error_msg`
6. Self-invoke para o próximo lote (`scheduleNextBatch`)
7. Ao concluir: `campaigns.status = 'concluida'` + notificação

---

### `send-whatsapp`
Processa envio de campanhas WhatsApp com controle anti-ban.

**Entrada:** `{ campaign_id }`

**Configurações de velocidade:**

| Speed | Delay/msg | Batch |
|-------|-----------|-------|
| `lento` | ~110s | 1 |
| `medio` | ~25s | 4 |
| `rapido` | ~8s | 10 |

**Anti-ban:**
- `random_interval`: adiciona 0–30s extras entre mensagens
- `work_hours_start/end`: só envia dentro do horário configurado (fuso BRT)
- `daily_limit`: pausa a campanha se atingir o limite diário
- `end_at`: encerra automaticamente na data/hora programada
- A/B variants: sorteia aleatoriamente entre `body_variants` para cada recipient

**Fluxo:**
1. Valida horário e `end_at`
2. Busca lote de recipients `pendente`
3. Chama Evolution API: `POST /message/sendText/{instance}`
4. Atualiza recipient + `sent_count`/`failed_count` na campanha
5. Insere notificação ao concluir

---

### `create-checkout-session`
Cria sessão de pagamento no Stripe.

**Entrada:** `{ priceId }` (via JWT de usuário)

**Fluxo:**
1. Valida JWT → busca org
2. Cria ou recupera `stripe_customer_id`
3. Cria `checkout.Session` com:
   - `success_url`: `APP_URL/billing?success=true`
   - `cancel_url`: `APP_URL/billing`
   - `metadata.org_id` para o webhook

---

### `stripe-webhook`
Processa eventos do Stripe e sincroniza `subscriptions`.

**Eventos tratados:**

| Evento | Ação |
|--------|------|
| `checkout.session.completed` | Cria subscription + ativa plano |
| `customer.subscription.updated` | Atualiza status e plano |
| `customer.subscription.deleted` | Status `canceled` |
| `invoice.payment_failed` | Status `past_due` + define `grace_period_end` (+3 dias) |
| `invoice.payment_succeeded` | Status `active`, remove grace period |

---

### `trigger-processor`
Executa automações. Aceita apenas chamadas com `SERVICE_ROLE_KEY` (uso interno / cron).

**Modo evento:** recebe `{ event, lead_id, org_id, old_status, new_status }` e executa triggers matching.

**Modo cron:** processa todos os triggers `scheduled` vencidos em todas as orgs.

**Ações disponíveis:** `send_whatsapp`, `send_email`, `add_tag`, `change_status`

---

### `generate-message`
Gera texto de mensagem usando Claude API.

**Entrada:** `{ prompt, channel, tone }`

Retorna sugestão de mensagem adequada ao canal (WhatsApp informal / Email formal) e tom solicitado.

---

### `connect-whatsapp` / `manage-whatsapp-instance` / `check-whatsapp-status`
Gerenciam o ciclo de vida de instâncias WhatsApp via Evolution API:
- Criar instância e obter QR Code
- Verificar status de conexão (polling)
- Desconectar / deletar instância

---

### `whatsapp-webhook`
Recebe notificações da Evolution API (mensagens recebidas, status de entrega).

- Atualiza `whatsapp_instances.status` quando conecta/desconecta
- Dispara `trigger-processor` para o evento `message_received`

---

### `test-smtp`
Testa uma config SMTP enviando email para o próprio remetente.

**Entrada:** `{ config_id }`

Atualiza `email_configs.is_verified = true` em caso de sucesso.

---

### `cancel-subscription`
Cancela a subscription no Stripe imediatamente ou ao fim do período.

**Entrada:** `{ immediately: boolean }`

---

## Integrações

### Google Maps Places API

1. Acesse [console.cloud.google.com](https://console.cloud.google.com)
2. Crie ou selecione um projeto
3. Ative a **Places API** (versão clássica)
4. Gere uma API Key e restrinja à Places API
5. Adicione como secret: `npx supabase secrets set GOOGLE_MAPS_API_KEY=AIza...`

> O crédito gratuito de $200/mês cobre aproximadamente 10.000 buscas.

---

### Stripe

1. Crie uma conta em [stripe.com](https://stripe.com) e ative o modo **Test**
2. Crie 3 produtos com preços recorrentes mensais:

| Produto | Price ID | Valor |
|---------|----------|-------|
| Inicial DizPara | `price_1TY6WlDEIM6JilOtABykzgoK` | R$75/mês |
| Pro DizPara | `price_1TY6XFDEIM6JilOtv1CQgbJy` | R$237/mês |
| Business DizPara | `price_1TY6XHDEIM6JilOtpAQy6e0S` | R$447/mês |

3. Configure o webhook em **Developers → Webhooks**:
   - URL: `https://ekexwfgkvimblauzuybn.supabase.co/functions/v1/stripe-webhook`
   - Eventos: `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.payment_failed`, `invoice.payment_succeeded`
4. Copie o **Signing Secret** e adicione: `npx supabase secrets set STRIPE_WEBHOOK_SECRET=whsec_...`

---

### Evolution API (WhatsApp)

O sistema usa a Evolution API como gateway WhatsApp. Cada organização conecta sua própria instância.

- **URL global:** `https://evo.vnone.com.br`
- Cada instância tem sua própria `evolution_key` armazenada no banco
- O frontend **nunca acessa a Evolution API diretamente** — todas as chamadas passam pelas Edge Functions
- O webhook de recebimento é registrado automaticamente ao conectar uma instância

---

### Anthropic Claude API

Usado pela Edge Function `generate-message` para sugestões de texto de campanha.

```bash
npx supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
```

Modelo padrão: `claude-haiku-4-5` (rápido e econômico para geração de texto curto).

---

## Planos e Faturamento

| Plano | Preço | Leads/mês | Email | WhatsApp |
|-------|-------|-----------|-------|----------|
| **Inicial** | R$75/mês | 2.500 | 1 config SMTP | — |
| **Pro** | R$237/mês | 6.000 | 3 configs SMTP | 1 instância |
| **Business** | R$447/mês | 15.000 | 5 configs SMTP | 3 instâncias |

### Ciclo de leads

- O ciclo dura **30 dias** a partir da primeira captura (`leads_cycle_start`)
- `leads_used` é decrementado a cada lead capturado
- Ao fim do ciclo, a org precisa de nova subscription ativa para renovar

### Grace period

- Após falha de pagamento: `status = past_due` + `grace_period_end = now() + 3 days`
- Durante o grace: banner de aviso amarelo, acesso mantido
- Após o grace: acesso bloqueado, redireciona para `/billing?overdue=true`

### Gate de onboarding

- Contas novas recebem `status = trialing` sem `stripe_subscription_id`
- `AppLayout` detecta `needsPlan` e redireciona para `/billing?welcome=true`
- Apenas `/billing` é acessível até a ativação

---

## Segurança e Multi-Tenant

### Row Level Security (RLS)

Todas as tabelas com `org_id` têm RLS habilitado. A função `my_org_id()` retorna o `org_id` do usuário autenticado via `auth.uid()`.

```sql
-- Nenhum usuário vê dados de outra org
create policy "isolamento_org" on public.leads
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());
```

### Edge Functions

- Toda Edge Function valida o JWT via `supabase.auth.getUser()`
- O `org_id` é **sempre** derivado do `profile` do usuário autenticado — nunca do request body
- A `trigger-processor` só aceita chamadas com `SERVICE_ROLE_KEY` (uso interno)
- Chaves da Evolution API ficam **apenas** no banco (coluna `evolution_key`) e são lidas server-side nas Edge Functions

### Segredos e variáveis

- Nenhuma chave secreta usa prefixo `VITE_` — apenas chaves públicas (anon key, Stripe publishable)
- Senhas SMTP são armazenadas criptografadas com `pgp_sym_encrypt` + `APP_ENCRYPTION_KEY`
- O arquivo `.env` está no `.gitignore`

---

## Deploy em Produção

### 1. Build do frontend

```bash
pnpm build
# Saída em dist/
```

### 2. Deploy das Edge Functions

```bash
npx supabase functions deploy --project-ref ekexwfgkvimblauzuybn
```

Para deploar uma função específica:

```bash
npx supabase functions deploy send-email --project-ref ekexwfgkvimblauzuybn
```

### 3. Aplicar migrações pendentes

```bash
npx supabase db push --project-ref ekexwfgkvimblauzuybn
```

### 4. Configurar domínio

Aponte seu domínio (`diz-para.vnone.com.br`) para o servidor de hospedagem do frontend (Vercel, Netlify, Cloudflare Pages, VPS, etc.) com os arquivos da pasta `dist/`.

Configure rewrite para SPA:
```
/* → /index.html (status 200)
```

### 5. Atualizar Supabase Auth

No Supabase Dashboard → **Authentication → URL Configuration**:

```
Site URL: https://diz-para.vnone.com.br
Redirect URLs: https://diz-para.vnone.com.br/**
```

### 6. Verificar secrets de produção

```bash
npx supabase secrets list --project-ref ekexwfgkvimblauzuybn
```

Confirme que `APP_URL=https://diz-para.vnone.com.br` está configurado.

---

## Estrutura de Pastas

```
diz-para/
├── public/                    # Assets estáticos
├── src/
│   ├── components/
│   │   ├── features/
│   │   │   ├── campaigns/     # CampaignCreateModal, AiMessageGenerator, MessageTemplates
│   │   │   └── leads/         # LeadSearchModal, LeadFormModal
│   │   ├── layout/            # AppLayout, Sidebar, Header
│   │   └── ui/                # shadcn/ui components
│   ├── contexts/
│   │   ├── AuthContext.tsx    # Sessão Supabase Auth
│   │   └── OrgContext.tsx     # Org, plano, quotas, subscription state
│   ├── lib/
│   │   ├── supabase.ts        # Cliente Supabase (lazy proxy)
│   │   └── utils.ts           # Helpers (getInitials, formatNumber, cn)
│   ├── pages/
│   │   ├── Landing.tsx        # Landing page pública
│   │   ├── Auth.tsx           # Login / Signup / Forgot password
│   │   ├── Dashboard.tsx      # KPIs + gráficos
│   │   ├── Leads.tsx          # Tabela de leads + filtros + CSV
│   │   ├── LeadGroups.tsx     # Grupos de leads
│   │   ├── LeadGroupDetail.tsx
│   │   ├── Campaigns.tsx      # Lista de campanhas
│   │   ├── CampaignDetail.tsx # Detalhes + recipients
│   │   ├── CalendarPage.tsx   # Calendário de campanhas
│   │   ├── Automations.tsx    # Gatilhos e automações
│   │   ├── Connections.tsx    # Email SMTP + WhatsApp
│   │   ├── Billing.tsx        # Planos + Stripe
│   │   ├── Settings.tsx       # Perfil + campos personalizados
│   │   └── legal/             # Termos, Privacidade, LGPD, etc.
│   ├── types/
│   │   └── database.ts        # Tipos TypeScript das tabelas
│   └── App.tsx                # Rotas + Providers
├── supabase/
│   ├── functions/             # Edge Functions (Deno)
│   └── migrations/            # SQL migrations em ordem
├── .env                       # Variáveis locais (não commitar)
├── .gitignore
├── package.json
├── tailwind.config.ts
├── tsconfig.json
└── vite.config.ts
```

---

## Licença

Proprietário — © DizPara. Todos os direitos reservados.
