# WhatsApp Oficial Fase 3 — Bloco 1: Dados, Segurança e Espelhos — Plano de Implementação

> **Para quem for executar:** use `subagent-driven-development` (recomendado) ou `executing-plans` pra rodar este plano tarefa a tarefa. Passos usam checkbox (`- [ ]`) pra rastreio.

**Objetivo:** criar as colunas/tabelas/triggers/bucket que o resto da Fase 3 (Blocos 2-10) vai usar, sem repetir as armadilhas já documentadas no CLAUDE.md deste projeto (lógica perdida em `CREATE OR REPLACE`, `REVOKE` sem efeito, CHECK reescrito sem ler o estado vivo).

**Arquitetura:** 4 migrations SQL novas (530-533) + 1 rodada de espelhos de `error_kind` (backend `_shared/send-errors.ts`/`meta-errors.ts`/`retry-policy.ts` + frontend `database.ts`/`recipientErrorMeta.tsx`/`retryEligibility.ts`). Nenhuma mudança de UI ainda — isso é só a fundação de dados que os Blocos 2+ vão consumir.

**Tech Stack:** PostgreSQL 15 (self-hosted, via SSH+docker exec), TypeScript/Deno (Edge Functions), Vitest (frontend).

**Referência viva confirmada em 2026-09-25** (ver `docs/superpowers/specs/2026-09-23-meta-fase3-spikes.md` pros achados de API, e a query abaixo pro estado do banco — já rodada, resultado colado em cada task que depende dela):
- `campaigns_pause_reason_check` hoje tem **8 valores**: `'user', 'daily_limit', 'rate_limit', 'error', 'no_engagement', 'org_suspended', 'wa_disconnected', 'quality_degraded'`.
- `prevent_whatsapp_template_sensitive_update()` (migration 528) só tem trigger `BEFORE UPDATE` (nenhum `BEFORE INSERT` existe hoje em `whatsapp_templates` além do limite de plano).
- `whatsapp_instances` já tem `quality_rating`/`messaging_limit_tier` (colunas existem desde antes) mas **nenhum trigger protege elas**.
- Nenhuma das colunas novas deste bloco existe ainda (`media_assets`, `message_mode`, `template_bindings`, `message_variant`, `billing_status`, etc.) — todas as migrations abaixo são `ADD COLUMN` puro, sem conflito.
- Último número de migration no repo: `529`. Este bloco usa `530` a `533`.

---

## Task 1: Migration 530 — `whatsapp_templates` (colunas novas + trigger estendido pra INSERT)

**Arquivos:**
- Criar: `supabase/migrations/530_whatsapp_templates_rich_fields.sql`
- Teste manual: dry-run via SSH (comandos abaixo, não é teste automatizado — este projeto não roda migrations em CI)

- [ ] **Passo 1: Escrever a migration**

```sql
-- Migration 530 — Fase 3 (templates ricos): colunas novas em whatsapp_templates
-- e extensão do trigger de proteção (migration 528) pra cobrir também o INSERT.
--
-- Achado de segurança (plano de Fase 3, Bloco 1): a policy de INSERT de
-- whatsapp_templates (migration 516:62) aceita `status='approved'` e
-- `meta_template_id` arbitrários vindos de um usuário comum — squatting de
-- template que a migration 528 só fechou no UPDATE. Esta migration reescreve
-- prevent_whatsapp_template_sensitive_update() pra BEFORE INSERT OR UPDATE,
-- colando a lógica de UPDATE já viva (confirmada via pg_get_functiondef em
-- 2026-09-25, ver docs/superpowers/plans/2026-09-25-whatsapp-oficial-fase3-bloco1-dados-seguranca.md)
-- + bloqueio novo de rejection_reason/synced_at (existiam mas não eram
-- protegidos) + branch de INSERT.

ALTER TABLE public.whatsapp_templates
  ADD COLUMN IF NOT EXISTS media_assets jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS rejection_recommendation text,
  ADD COLUMN IF NOT EXISTS appeal_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_edited_at timestamptz,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'dizpara';

ALTER TABLE public.whatsapp_templates
  ADD CONSTRAINT whatsapp_templates_source_check CHECK (source IN ('dizpara', 'imported'));

-- Reescreve a função (cola a versão viva inteira da 528 + adiciona os
-- blocos novos). SECURITY DEFINER e search_path idênticos ao original.
CREATE OR REPLACE FUNCTION public.prevent_whatsapp_template_sensitive_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  -- service_role (manage-whatsapp-templates conecta direto assim) passa sem restrição.
  IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Fecha o squatting: usuário comum nunca insere um template já
    -- "aprovado" ou com meta_template_id/rejection/appeal/source herdados
    -- de fora. Todo INSERT de fora do service_role nasce rascunho puro.
    NEW.status := 'draft';
    NEW.meta_template_id := NULL;
    NEW.rejection_reason := NULL;
    NEW.rejection_recommendation := NULL;
    NEW.appeal_requested_at := NULL;
    NEW.source := 'dizpara';
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE' a partir daqui -- lógica já viva da migration 528,
  -- mais rejection_reason/synced_at (existiam antes mas nunca eram
  -- protegidos -- achado ao vivo nesta migration).
  IF NEW.meta_template_id IS DISTINCT FROM OLD.meta_template_id THEN
    RAISE EXCEPTION 'Alteração direta de meta_template_id não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Alteração direta de status não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'Alteração direta de org_id não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.instance_id IS DISTINCT FROM OLD.instance_id THEN
    RAISE EXCEPTION 'Alteração direta de instance_id não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason THEN
    RAISE EXCEPTION 'Alteração direta de rejection_reason não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.rejection_recommendation IS DISTINCT FROM OLD.rejection_recommendation THEN
    RAISE EXCEPTION 'Alteração direta de rejection_recommendation não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.synced_at IS DISTINCT FROM OLD.synced_at THEN
    RAISE EXCEPTION 'Alteração direta de synced_at não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.source IS DISTINCT FROM OLD.source THEN
    RAISE EXCEPTION 'Alteração direta de source não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_prevent_whatsapp_template_sensitive_update ON public.whatsapp_templates;
CREATE TRIGGER trg_prevent_whatsapp_template_sensitive_update
  BEFORE INSERT OR UPDATE ON public.whatsapp_templates
  FOR EACH ROW EXECUTE FUNCTION public.prevent_whatsapp_template_sensitive_update();

COMMENT ON COLUMN public.whatsapp_templates.media_assets IS 'Fase 3: referências de mídia (Storage path/mime) por componente do template, ex. {"header": {"path": "...", "mime": "image/jpeg"}}';
COMMENT ON COLUMN public.whatsapp_templates.source IS 'Fase 3: dizpara = criado no estúdio; imported = trazido do WhatsApp Manager via sync';
```

- [ ] **Passo 2: Dry-run via SSH**

Rodar (adaptando o padrão já usado nesta sessão — script Python com paramiko, `docker cp` do `.sql` pro container, depois `psql -f` dentro de uma transação manual):

```sql
BEGIN;
\i /tmp/530_whatsapp_templates_rich_fields.sql
-- Confirmar colunas:
SELECT column_name, data_type, column_default FROM information_schema.columns WHERE table_name = 'whatsapp_templates' AND column_name IN ('media_assets','rejection_recommendation','appeal_requested_at','last_edited_at','source');
-- Confirmar função nova:
SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname = 'prevent_whatsapp_template_sensitive_update';
-- Teste funcional: INSERT como authenticated tentando "squatting" deve virar draft.
SET LOCAL role authenticated;
SET LOCAL request.jwt.claims = '{"sub":"<um profile_id real da org de teste>"}';
INSERT INTO whatsapp_templates (org_id, instance_id, name, language, category, status, meta_template_id)
VALUES ('1ebf2337-4e4e-4180-839b-3da2a7218f77', '<instance_id de teste>', 'dry_run_squat_test', 'pt_BR', 'MARKETING', 'approved', '999999999999999')
RETURNING status, meta_template_id, source; -- esperado: status='draft', meta_template_id=NULL, source='dizpara'
RESET role;
ROLLBACK;
```
Esperado: `status`, `meta_template_id`, `source` voltam forçados mesmo o INSERT pedindo `approved`/um ID arbitrário. Se vier diferente, **não aplicar** — revisar a função.

- [ ] **Passo 3: Pedir confirmação explícita ao usuário antes de aplicar de verdade** (regra do projeto pra toda migration em produção)

- [ ] **Passo 4: Aplicar de verdade** (mesmo script, sem `ROLLBACK` — `COMMIT`)

- [ ] **Passo 5: Confirmar grants ao vivo** (as 3 roles, nunca confiar no texto)

```sql
SELECT has_function_privilege('anon', 'public.prevent_whatsapp_template_sensitive_update()', 'EXECUTE'),
       has_function_privilege('authenticated', 'public.prevent_whatsapp_template_sensitive_update()', 'EXECUTE'),
       has_function_privilege('public', 'public.prevent_whatsapp_template_sensitive_update()', 'EXECUTE');
```
(Funções de trigger não são expostas via PostgREST mesmo com EXECUTE aberto — CLAUDE.md já documenta isso; é só confirmação de rotina, não um bloqueio esperado.)

- [ ] **Passo 6: Commit**

```bash
git add supabase/migrations/530_whatsapp_templates_rich_fields.sql
git commit -m "feat(whatsapp-oficial): colunas de template rico + fecha squatting de INSERT (migration 530)"
```

---

## Task 2: Migration 531 — `campaigns`/`campaign_steps`/`campaign_recipients` (modo de mensagem + bindings)

**Arquivos:**
- Criar: `supabase/migrations/531_campaign_message_mode_bindings.sql`

- [ ] **Passo 1: Escrever a migration**

```sql
-- Migration 531 — Fase 3: message_mode + template_bindings em campanha/passo
-- de sequência, message_variant no destinatário, e 3 pause_reason novos.
--
-- pause_reason vivo confirmado em 2026-09-25 (pg_get_constraintdef): 8
-- valores -- 'user','daily_limit','rate_limit','error','no_engagement',
-- 'org_suspended','wa_disconnected','quality_degraded'. Esta migration
-- cola os 8 + adiciona 3, nunca reescreve com uma lista antiga (armadilha
-- já documentada no CLAUDE.md).

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS message_mode text,
  ADD COLUMN IF NOT EXISTS template_bindings jsonb;
ALTER TABLE public.campaigns
  ADD CONSTRAINT campaigns_message_mode_check CHECK (message_mode IS NULL OR message_mode IN ('template', 'free', 'combined')),
  ADD CONSTRAINT campaigns_template_bindings_check CHECK (template_bindings IS NULL OR jsonb_typeof(template_bindings) = 'object');

ALTER TABLE public.campaign_steps
  ADD COLUMN IF NOT EXISTS message_mode text,
  ADD COLUMN IF NOT EXISTS template_bindings jsonb;
ALTER TABLE public.campaign_steps
  ADD CONSTRAINT campaign_steps_message_mode_check CHECK (message_mode IS NULL OR message_mode IN ('template', 'free', 'combined')),
  ADD CONSTRAINT campaign_steps_template_bindings_check CHECK (template_bindings IS NULL OR jsonb_typeof(template_bindings) = 'object');

ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS message_variant text;
ALTER TABLE public.campaign_recipients
  ADD CONSTRAINT campaign_recipients_message_variant_check CHECK (message_variant IS NULL OR message_variant IN ('template', 'free'));

ALTER TABLE public.campaigns DROP CONSTRAINT campaigns_pause_reason_check;
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_pause_reason_check CHECK (
  pause_reason IS NULL OR pause_reason = ANY (ARRAY[
    'user', 'daily_limit', 'rate_limit', 'error', 'no_engagement', 'org_suspended',
    'wa_disconnected', 'quality_degraded',
    'template_pending', 'template_unavailable', 'meta_billing'
  ])
);

COMMENT ON COLUMN public.campaigns.message_mode IS 'Fase 3: NULL = legado (inferido: tem template -> template, senão free). template=sempre paga; free=só dentro da janela 24h; combined=livre dentro/template fora.';
COMMENT ON COLUMN public.campaigns.template_bindings IS 'Fase 3: TemplateBindings v1 -- ver _shared/whatsapp/template-bindings.ts (Bloco 2)';
COMMENT ON COLUMN public.campaign_recipients.message_variant IS 'Fase 3: qual variante foi de fato usada no envio deste destinatário (combined pode variar por lead)';
```

- [ ] **Passo 2: Dry-run** — mesmo padrão do Task 1. Confirmar especificamente:
```sql
SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'campaigns_pause_reason_check';
-- esperado: os 8 antigos + os 3 novos, 11 no total.
```
- [ ] **Passo 3: Confirmação explícita do usuário**
- [ ] **Passo 4: Aplicar de verdade**
- [ ] **Passo 5: Commit**

---

## Task 3: Migration 532 — `whatsapp_instances` (saúde/pagamento + trigger de proteção novo)

**Arquivos:**
- Criar: `supabase/migrations/532_whatsapp_instance_billing_health.sql`

**Contexto do S5 (spike confirmado 2026-09-24/25, ver spec):** `primary_funding_id`/`currency` não são legíveis por Tech Provider. O sinal real é `health_status` (entidade `WABA` com erro `141006`) — mas ele **não reflete billing em tempo real** (ficou reportando erro por quase 24h depois de um envio pago já ter funcionado). `billing_status` é, portanto, um **cache do último GET**, não uma garantia — o Bloco 5 (frontend) precisa tratar como aviso, nunca bloqueio duro.

- [ ] **Passo 1: Escrever a migration**

```sql
-- Migration 532 — Fase 3: saúde/pagamento da WABA em whatsapp_instances +
-- trigger novo protegendo essas colunas E quality_rating/messaging_limit_tier
-- (que já existiam sem proteção nenhuma -- achado de segurança do plano).
--
-- Não reescreve prevent_whatsapp_instance_sensitive_update (migration 527) --
-- função NOVA, dedicada, pra não arriscar perder os bypasses de GUC que
-- aquela função já acumula (mesma lição do prevent_profile_sensitive_update
-- documentada no CLAUDE.md).

ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS billing_status text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS billing_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS waba_currency text,
  ADD COLUMN IF NOT EXISTS waba_health jsonb;
ALTER TABLE public.whatsapp_instances
  ADD CONSTRAINT whatsapp_instances_billing_status_check CHECK (billing_status IN ('unknown', 'ok', 'missing', 'limited', 'blocked'));

CREATE OR REPLACE FUNCTION public.prevent_whatsapp_instance_meta_state_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Alteração direta de dados de saúde/qualidade da Meta não permitida' USING ERRCODE = 'insufficient_privilege';
END;
$function$;

-- Trigger por LISTA DE COLUNAS -- só dispara quando alguma dessas colunas
-- está no SET da UPDATE (semântica nativa do Postgres pra "BEFORE UPDATE OF"),
-- então não precisa comparar NEW/OLD: nenhum caller fora do service_role
-- deveria sequer tentar tocar essas colunas.
CREATE TRIGGER trg_prevent_whatsapp_instance_meta_state_update
  BEFORE UPDATE OF quality_rating, messaging_limit_tier, billing_status, billing_checked_at, waba_currency, waba_health
  ON public.whatsapp_instances
  FOR EACH ROW EXECUTE FUNCTION public.prevent_whatsapp_instance_meta_state_update();

COMMENT ON COLUMN public.whatsapp_instances.billing_status IS 'Fase 3: derivado de health_status da Graph API (Bloco 5) -- NÃO é tempo real, pode ficar horas desatualizado (achado ao vivo 2026-09-24/25)';
```

- [ ] **Passo 2: Dry-run**, incluindo teste funcional do novo trigger:
```sql
SET LOCAL role authenticated;
SET LOCAL request.jwt.claims = '{"sub":"<profile_id>"}';
UPDATE whatsapp_instances SET quality_rating = 'GREEN' WHERE id = '<instance de teste>';
-- esperado: ERROR insufficient_privilege
RESET role;
```
- [ ] **Passo 3: Confirmação explícita do usuário**
- [ ] **Passo 4: Aplicar de verdade**
- [ ] **Passo 5: Commit**

---

## Task 4: Migration 533 — Bucket de Storage `whatsapp-template-media`

**Arquivos:**
- Criar: `supabase/migrations/533_whatsapp_template_media_bucket.sql`

**Referência de padrão:** `supabase/migrations/003_campaign_media.sql` (criação do bucket) + `017_security_fixes.sql` (policies por `my_org_id()`, path `{org_id}/{arquivo}`) — mesmo esquema, bucket **privado** desde o início (diferente do 003 original, que nasceu público e só foi corrigido depois — não repetir).

- [ ] **Passo 1: Escrever a migration**

```sql
-- Migration 533 — Fase 3: bucket de mídia de templates ricos (header
-- imagem/vídeo/PDF, cards de carrossel). Privado desde o início -- CLAUDE.md
-- já documenta que "bucket privado" != "policy correta", então as 3
-- policies abaixo são obrigatórias, não redundância.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'whatsapp-template-media',
  'whatsapp-template-media',
  false,
  20971520, -- 20 MB (teto do maior caso, PDF -- v1 do plano: 5MB img / 16MB vídeo / 20MB PDF)
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'application/pdf']
)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "whatsapp-template-media-select"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'whatsapp-template-media' AND (storage.foldername(name))[1] = (public.my_org_id())::text);

CREATE POLICY "whatsapp-template-media-insert"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'whatsapp-template-media' AND (storage.foldername(name))[1] = (public.my_org_id())::text);

CREATE POLICY "whatsapp-template-media-delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'whatsapp-template-media' AND (storage.foldername(name))[1] = (public.my_org_id())::text);
```

- [ ] **Passo 2: Dry-run**, confirmar `SELECT * FROM storage.buckets WHERE id = 'whatsapp-template-media'` (`public = false`) e as 3 policies existem em `pg_policies`.
- [ ] **Passo 3: Confirmação explícita do usuário**
- [ ] **Passo 4: Aplicar de verdade**
- [ ] **Passo 5: Commit**

**Nota pro Bloco 4/10:** este bucket fica **fora** do cron `enqueue_orphan_campaign_media` (que só varre `campaign-media`) — nenhuma ação necessária aqui, só confirmar no Bloco 10 que o cron não foi generalizado por engano pra varrer todo bucket.

---

## Task 5: Espelhos de `error_kind` — códigos novos + 3 espelhos + tipagem `Set<RecipientErrorKind>`

**Arquivos:**
- Modificar: `supabase/functions/_shared/whatsapp/meta-errors.ts`
- Modificar: `supabase/functions/_shared/send-errors.ts`
- Modificar: `supabase/functions/_shared/retry-policy.ts`
- Modificar: `src/shared/types/database.ts`
- Modificar: `src/shared/lib/recipientErrorMeta.tsx`
- Modificar: `src/shared/lib/retryEligibility.ts`

**Estado vivo confirmado (2026-09-25):** `classifyMetaError` já mapeia `132000/132001/132005/132012 → 'template_invalid'`. `WhatsAppErrorKind` já tem `'billing_not_configured'` mas ele **não está** em `PERMANENT_ERROR_KINDS`/`NOT_SAFE_FOR_BULK_RETRY_KINDS` (`src/shared/lib/retryEligibility.ts`) — gap real confirmado, fecha nesta task. `PERMANENT_ERROR_KINDS`/`NOT_SAFE_FOR_BULK_RETRY_KINDS` hoje são `Set<string>` inferido (sem anotação de tipo).

- [ ] **Passo 1: Ampliar `classifyMetaError` com os códigos que faltam** (`supabase/functions/_shared/whatsapp/meta-errors.ts`)

```ts
  switch (code) {
    case 131047: return 'outside_24h_window'
    case 131026: return 'invalid_number'
    case 133010: return 'instance_disconnected'
    case 130429:
    case 131048: return 'rate_limited'
    case 190: return 'instance_unauthorized'
    case 132000:
    case 132001:
    case 132005:
    case 132007:  // "Parameter format mismatch" -- Bloco 1 (Fase 3): teto de payload/formato de parâmetro de template
    case 132012:
    case 132015:  // "Template parameter count mismatch"
    case 132016: return 'template_invalid'  // "Media component id/link inválido no template"
    case 131008: return 'media_unavailable'  // "Required parameter is missing" em componente de mídia
    case 131009: return 'media_unavailable'  // "Parameter value is not valid" em componente de mídia
    case 131049: return 'meta_marketing_limited'  // "This message was not delivered... marketing message limit"
    case 131050: return 'marketing_opted_out'      // destinatário optou por não receber marketing
    case 131042: return 'billing_not_configured'
    default: return 'unknown'
  }
```

- [ ] **Passo 2: Adicionar os 3 kinds novos ao union** (`supabase/functions/_shared/send-errors.ts`, logo após `'meta_plan_ineligible'` ou onde a lista Meta termina)

```ts
  | 'media_unavailable'       // Fase 3: mídia de header/carrossel inválida ou expirada na Meta (132007/131008/131009)
  | 'meta_marketing_limited'  // Fase 3: limite de mensagens de marketing da conta atingido (131049)
  | 'marketing_opted_out'     // Fase 3: destinatário optou por não receber mensagens de marketing (131050)
```

- [ ] **Passo 3: Espelho 1 — `RecipientErrorKind`** (`src/shared/types/database.ts`, mesmo bloco onde `'meta_plan_ineligible'` está)

```ts
  | 'media_unavailable'
  | 'meta_marketing_limited'
  | 'marketing_opted_out'
```

- [ ] **Passo 4: Espelho 2 — `META` (label/ícone/tom)** (`src/shared/lib/recipientErrorMeta.tsx`) — ler o objeto `META` primeiro pra copiar o shape exato de uma entrada existente (ex. `template_invalid`) antes de adicionar as 3 novas, mantendo o mesmo padrão de `{ label, icon, tone, hint }` (ou o shape real do arquivo).

- [ ] **Passo 5: Espelho 3 + tipagem — `retryEligibility.ts`**

```ts
// Antes:
export const PERMANENT_ERROR_KINDS = new Set([
// Depois (tipar como Set<RecipientErrorKind> -- pega drift automático no futuro):
export const PERMANENT_ERROR_KINDS: Set<RecipientErrorKind> = new Set([
  'invalid_number',
  'invalid_format',
  'missing_phone',
  'missing_email',
  'recipient_invalid',
  'recipient_inexistent',
  'recipient_blocked',
  'instance_unauthorized',
  'auth_failure',
  'lead_deleted',
  'lead_discarded',
  'invalid_phone',
  'group_unavailable',
  'unsupported_by_provider',
  // ... (colar os 5 já existentes do Bloco F sem alterar)
  'billing_not_configured',     // Fase 3 (Bloco 1): estava faltando -- bulk-retry reintentava à toa
  'media_unavailable',
  'meta_marketing_limited',
  'marketing_opted_out',
])
export const NOT_SAFE_FOR_BULK_RETRY_KINDS: Set<RecipientErrorKind> = new Set([...PERMANENT_ERROR_KINDS, 'send_timeout'])
```
(Ler o arquivo real antes de editar pra copiar a lista completa dos "5 já existentes do Bloco F" sem perder nenhum — não assumir de memória.)

Precisa também importar o tipo: `import type { RecipientErrorKind } from '../types/database'` (confirmar path relativo real do arquivo).

- [ ] **Passo 6: Verificação — backend**

```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/meta-errors.ts supabase/functions/_shared/send-errors.ts supabase/functions/_shared/retry-policy.ts
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/
```
Se existir `meta-errors.test.ts`, adicionar casos pros 5 códigos novos (132007/132015/132016/131008/131009/131049/131050) confirmando o kind retornado.

- [ ] **Passo 7: Verificação — frontend**

```bash
pnpm build
```
Deve compilar limpo — se `Set<RecipientErrorKind>` acusar algum valor que não existe no union (typo em algum dos 3 espelhos), o `pnpm build` vai falhar aqui, exatamente o efeito pretendido pela tipagem.

- [ ] **Passo 8: Commit**

```bash
git add supabase/functions/_shared/whatsapp/meta-errors.ts supabase/functions/_shared/send-errors.ts supabase/functions/_shared/retry-policy.ts src/shared/types/database.ts src/shared/lib/recipientErrorMeta.tsx src/shared/lib/retryEligibility.ts
git commit -m "feat(whatsapp-oficial): novos error_kind da Meta (template/mídia/marketing) + Set<RecipientErrorKind> tipado"
```

---

## Task 6: `database.ts` — tipos das colunas novas

**Arquivos:**
- Modificar: `src/shared/types/database.ts`

- [ ] **Passo 1:** Adicionar aos tipos de `campaigns`, `campaign_steps`, `campaign_recipients`, `whatsapp_instances`, `whatsapp_templates` os campos novos das migrations 530-532 (`message_mode: 'template' | 'free' | 'combined' | null`, `template_bindings: Record<string, unknown> | null`, `message_variant: 'template' | 'free' | null`, `billing_status: 'unknown' | 'ok' | 'missing' | 'limited' | 'blocked'`, `billing_checked_at: string | null`, `waba_currency: string | null`, `waba_health: Record<string, unknown> | null`, `media_assets: Record<string, unknown>`, `rejection_recommendation: string | null`, `appeal_requested_at: string | null`, `last_edited_at: string | null`, `source: 'dizpara' | 'imported'`) — seguir exatamente o padrão de tipagem já usado nas linhas vizinhas de cada interface (ler o arquivo antes de editar).
- [ ] **Passo 2:** `pnpm build` — confirmar zero erro novo.
- [ ] **Passo 3: Commit**

---

## Verificação final do bloco

- [ ] As 4 migrations (530-533) aplicadas em produção, cada uma com dry-run + confirmação do usuário + `has_*_privilege`/teste funcional ao vivo conferido.
- [ ] `pg_get_constraintdef` de `campaigns_pause_reason_check` mostra 11 valores.
- [ ] Teste funcional ao vivo (org DizPara Admin): INSERT direto em `whatsapp_templates` como `authenticated` força `status='draft'`; UPDATE de `quality_rating` em `whatsapp_instances` como `authenticated` falha com `insufficient_privilege`.
- [ ] `deno check` sem erro novo comparado ao baseline; `pnpm build` limpo.
- [ ] Nenhuma Edge Function precisa de deploy ainda neste bloco (só `_shared/` puro, sem `index.ts` novo consumindo — o consumo real começa no Bloco 2). **Não subir nada pro servidor ainda** — essas mudanças de `_shared/` só importam quando o Bloco 2 as usar; subir agora sem consumidor é trabalho perdido (e risco de drift, CLAUDE.md).
- [ ] Atualizar o checkbox do Bloco 1 no plano macro (`~/.claude/plans/eventual-toasting-diffie.md`) pra `✅ CONCLUÍDO` e seguir pro Bloco 2.
