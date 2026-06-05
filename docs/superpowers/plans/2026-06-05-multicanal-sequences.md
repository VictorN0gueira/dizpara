# Campanhas Multicanal (Sequências Email → WhatsApp) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implementar campanhas do tipo "sequência" onde múltiplos passos são encadeados: Email → se não abriu em X dias → WhatsApp. Cada passo tem canal, mensagem, delay e condição de envio independentes.

**Architecture:** Nova tabela `campaign_steps` armazena os passos da sequência. Novo campo `campaign_type = 'sequence'` em campaigns. A lógica de execução: o passo 1 é enviado normalmente pelo `send-email/send-whatsapp` existente. Ao concluir um passo, uma nova Edge Function `advance-sequence` é invocada (ou chamada pelo pg_cron a cada 30min) — verifica se o delay+condição do próximo passo foi satisfeito, cria os `campaign_recipients` para o passo seguinte e dispara o envio. UI: novo tipo "Sequência" no CampaignCreateModal com um builder de passos.

**Tech Stack:** PostgreSQL (nova tabela, RPC), pg_cron, nova Edge Function `advance-sequence`, modificação do CampaignCreateModal.

---

## Arquivos

- **Criar:** `supabase/migrations/121_campaign_sequences.sql` — nova tabela campaign_steps
- **Criar:** `supabase/functions/advance-sequence/index.ts` — lógica de avanço de sequência
- **Modificar:** `supabase/functions/send-email/index.ts` — chamar advance-sequence ao concluir
- **Modificar:** `supabase/functions/send-whatsapp/index.ts` — chamar advance-sequence ao concluir
- **Modificar:** `src/components/features/campaigns/CampaignCreateModal.tsx` — builder de sequência
- **Modificar:** `src/pages/CampaignDetail.tsx` — visualização de passos da sequência
- **Modificar:** `src/types/database.ts` — novos tipos DbCampaignStep

---

## Task 1: Migração — tabela campaign_steps

**Files:** `supabase/migrations/121_campaign_sequences.sql`

- [ ] **Step 1: Criar a migração**

Conteúdo de `supabase/migrations/121_campaign_sequences.sql`:

```sql
-- Tipo de campanha sequência
ALTER TYPE campaign_type_enum ADD VALUE IF NOT EXISTS 'sequence';

-- Passos de uma sequência de campanha
CREATE TABLE IF NOT EXISTS campaign_steps (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id     uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  org_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  step_order      integer NOT NULL CHECK (step_order >= 1),
  channel         text NOT NULL CHECK (channel IN ('email', 'whatsapp')),

  -- Mensagem do passo
  subject         text,
  body_html       text,
  body_text       text,
  media_url       text,
  media_type      text,

  -- Configuração de envio
  email_config_id         uuid REFERENCES email_configs(id),
  whatsapp_instance_id    uuid REFERENCES whatsapp_instances(id),

  -- Delay e condição para este passo ser executado
  delay_hours             integer NOT NULL DEFAULT 0,
  delay_condition         text NOT NULL DEFAULT 'always'
                          CHECK (delay_condition IN ('always', 'if_not_opened', 'if_not_clicked', 'if_not_replied')),

  -- Status de execução do passo
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'running', 'completed', 'skipped')),
  started_at      timestamptz,
  completed_at    timestamptz,
  total_sent      integer NOT NULL DEFAULT 0,
  total_failed    integer NOT NULL DEFAULT 0,

  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),

  UNIQUE (campaign_id, step_order)
);

-- RLS
ALTER TABLE campaign_steps ENABLE ROW LEVEL SECURITY;

CREATE POLICY "org members can manage their campaign steps"
ON campaign_steps FOR ALL
USING (
  org_id IN (
    SELECT org_id FROM profiles WHERE id = auth.uid()
  )
);

-- Índices
CREATE INDEX campaign_steps_campaign_idx ON campaign_steps (campaign_id, step_order);
CREATE INDEX campaign_steps_status_idx   ON campaign_steps (status, delay_condition)
  WHERE status = 'pending';

-- Adicionar step_id nos recipients para saber qual passo gerou o envio
ALTER TABLE campaign_recipients
  ADD COLUMN IF NOT EXISTS step_id uuid REFERENCES campaign_steps(id);

CREATE INDEX campaign_recipients_step_idx ON campaign_recipients (step_id)
  WHERE step_id IS NOT NULL;

-- Trigger para updated_at
CREATE OR REPLACE FUNCTION update_campaign_steps_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$;

CREATE TRIGGER campaign_steps_updated_at
  BEFORE UPDATE ON campaign_steps
  FOR EACH ROW EXECUTE FUNCTION update_campaign_steps_updated_at();

-- Cron: verificar passos prontos para avançar a cada 30 minutos
SELECT cron.schedule(
  'advance-sequence-steps',
  '*/30 * * * *',
  $$
    SELECT net.http_post(
      url := current_setting('app.supabase_url') || '/functions/v1/advance-sequence',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || current_setting('app.service_role_key')
      ),
      body := '{}'::jsonb
    );
  $$
)
ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule;
```

- [ ] **Step 2: Commit**

```bash
git add supabase/migrations/121_campaign_sequences.sql
git commit -m "db: tabela campaign_steps para campanhas multicanal em sequência"
```

---

## Task 2: Edge Function advance-sequence

**Files:** `supabase/functions/advance-sequence/index.ts`

- [ ] **Step 1: Criar a edge function**

```bash
mkdir -p supabase/functions/advance-sequence
```

Conteúdo de `supabase/functions/advance-sequence/index.ts`:

```typescript
// Avança os passos de campanhas do tipo 'sequence' quando delay+condição são satisfeitos.
// Chamada pelo pg_cron a cada 30min ou pelo send-email/send-whatsapp ao concluir um passo.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  try {
    // Buscar passos prontos para avançar
    // Um passo está pronto quando:
    // 1. O passo anterior (step_order - 1) está 'completed'
    // 2. completed_at do passo anterior + delay_hours <= now()
    // 3. A condição de envio é satisfeita (ou 'always')
    const { data: readySteps, error: stepsError } = await supabase.rpc(
      'get_ready_sequence_steps',
    )

    if (stepsError) throw stepsError

    let advanced = 0
    for (const step of (readySteps ?? []) as Array<{
      id: string
      campaign_id: string
      org_id: string
      step_order: number
      channel: string
      delay_condition: string
    }>) {
      await processStep(supabase, step)
      advanced++
    }

    return new Response(
      JSON.stringify({ advanced }),
      { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } },
    )
  } catch (err) {
    console.error('[advance-sequence]', err)
    return new Response(
      JSON.stringify({ error: 'Erro ao avançar sequência' }),
      { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } },
    )
  }
})

async function processStep(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  step: { id: string; campaign_id: string; org_id: string; step_order: number; channel: string; delay_condition: string },
) {
  // Marcar passo como 'running'
  await supabase
    .from('campaign_steps')
    .update({ status: 'running', started_at: new Date().toISOString() })
    .eq('id', step.id)

  // Buscar todos os leads da campanha
  const { data: allRecipients } = await supabase
    .from('campaign_recipients')
    .select('lead_id, status')
    .eq('campaign_id', step.campaign_id)
    .is('step_id', null) // Recipients do passo 1 (sem step_id) ou do passo anterior

  if (!allRecipients?.length) {
    await supabase.from('campaign_steps').update({ status: 'skipped' }).eq('id', step.id)
    return
  }

  // Filtrar leads baseado na condição do passo
  let eligibleLeadIds: string[] = []

  if (step.delay_condition === 'always') {
    eligibleLeadIds = allRecipients.map((r: { lead_id: string }) => r.lead_id)
  } else if (step.delay_condition === 'if_not_opened') {
    eligibleLeadIds = allRecipients
      .filter((r: { status: string }) => !['abriu', 'clicou'].includes(r.status))
      .map((r: { lead_id: string }) => r.lead_id)
  } else if (step.delay_condition === 'if_not_clicked') {
    eligibleLeadIds = allRecipients
      .filter((r: { status: string }) => r.status !== 'clicou')
      .map((r: { lead_id: string }) => r.lead_id)
  } else if (step.delay_condition === 'if_not_replied') {
    // Para WhatsApp: verificar whatsapp_messages.direction='inbound'
    const { data: replies } = await supabase
      .from('whatsapp_messages')
      .select('lead_id')
      .eq('org_id', step.org_id)
      .eq('direction', 'inbound')
      .in('lead_id', allRecipients.map((r: { lead_id: string }) => r.lead_id))
    const repliedIds = new Set((replies ?? []).map((r: { lead_id: string }) => r.lead_id))
    eligibleLeadIds = allRecipients
      .filter((r: { lead_id: string }) => !repliedIds.has(r.lead_id))
      .map((r: { lead_id: string }) => r.lead_id)
  }

  if (!eligibleLeadIds.length) {
    await supabase.from('campaign_steps').update({ status: 'skipped', completed_at: new Date().toISOString() }).eq('id', step.id)
    return
  }

  // Criar campaign_recipients para este passo
  const newRecipients = eligibleLeadIds.map((leadId: string) => ({
    campaign_id: step.campaign_id,
    lead_id: leadId,
    step_id: step.id,
    status: 'pendente',
  }))

  const { error: insertError } = await supabase
    .from('campaign_recipients')
    .insert(newRecipients)

  if (insertError) {
    console.error('[advance-sequence] erro ao inserir recipients:', insertError)
    await supabase.from('campaign_steps').update({ status: 'pending' }).eq('id', step.id)
    return
  }

  // Disparar o envio via self-invoke (mesmo padrão do send-email/send-whatsapp)
  const fnName = step.channel === 'email' ? 'send-email' : 'send-whatsapp'
  await supabase.functions.invoke(fnName, {
    body: { campaign_id: step.campaign_id, step_id: step.id },
  })
}
```

- [ ] **Step 2: Criar RPC auxiliar get_ready_sequence_steps**

Adicionar ao final da migração anterior (ou criar nova migração `122_sequence_rpc.sql`):

```sql
-- Busca passos prontos para avançar
CREATE OR REPLACE FUNCTION get_ready_sequence_steps()
RETURNS TABLE (
  id uuid,
  campaign_id uuid,
  org_id uuid,
  step_order integer,
  channel text,
  delay_condition text
)
LANGUAGE sql SECURITY DEFINER AS $$
  SELECT
    cs.id,
    cs.campaign_id,
    cs.org_id,
    cs.step_order,
    cs.channel,
    cs.delay_condition
  FROM campaign_steps cs
  JOIN campaign_steps prev_cs ON (
    prev_cs.campaign_id = cs.campaign_id
    AND prev_cs.step_order = cs.step_order - 1
  )
  WHERE
    cs.status = 'pending'
    AND prev_cs.status = 'completed'
    AND prev_cs.completed_at + (cs.delay_hours || ' hours')::interval <= now()
    AND EXISTS (
      SELECT 1 FROM campaigns c
      WHERE c.id = cs.campaign_id
        AND c.campaign_type = 'sequence'
        AND c.status IN ('enviando', 'concluida')
    );
$$;
```

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/advance-sequence/ supabase/migrations/
git commit -m "feat(sequence): edge function advance-sequence + RPC get_ready_sequence_steps"
```

---

## Task 3: Builder de sequência no CampaignCreateModal

**Files:** `src/components/features/campaigns/CampaignCreateModal.tsx`

- [ ] **Step 1: Adicionar tipo "Sequência" como opção de canal no step 0**

Localizar o step Canal no modal e adicionar:

```tsx
{/* Opção: Sequência Multicanal */}
<button
  onClick={() => { setChannel('sequence'); setStep(1) }}
  className={`relative flex flex-col items-start gap-2 p-4 rounded-xl border-2 transition-all text-left ${
    channel === 'sequence'
      ? 'border-purple-500 bg-purple-500/5'
      : 'border-border hover:border-purple-500/40'
  }`}
>
  <div className="flex items-center gap-2">
    <span className="text-lg">⚡</span>
    <span className="font-semibold text-sm text-foreground">Sequência Multicanal</span>
    <span className="text-[10px] bg-purple-500/15 text-purple-600 font-bold px-1.5 py-0.5 rounded-full">NOVO</span>
  </div>
  <p className="text-xs text-muted-foreground">
    Email + WhatsApp em sequência. Ex: email → se não abriu em 3 dias → WhatsApp.
  </p>
</button>
```

- [ ] **Step 2: Adicionar estado para os passos da sequência**

```typescript
interface SequenceStep {
  channel: 'email' | 'whatsapp'
  subject?: string
  body: string
  delayHours: number
  delayCondition: 'always' | 'if_not_opened' | 'if_not_clicked' | 'if_not_replied'
  emailConfigId?: string
  whatsappInstanceId?: string
}

const [sequenceSteps, setSequenceSteps] = useState<SequenceStep[]>([
  { channel: 'email', body: '', delayHours: 0, delayCondition: 'always' },
  { channel: 'whatsapp', body: '', delayHours: 72, delayCondition: 'if_not_opened' },
])
```

- [ ] **Step 3: Renderizar builder de sequência no step Mensagem quando channel = 'sequence'**

```tsx
{channel === 'sequence' && (
  <div className="space-y-4">
    <div className="flex items-center justify-between">
      <span className="text-sm font-semibold text-foreground">Passos da sequência</span>
      <button
        onClick={() => setSequenceSteps(prev => [
          ...prev,
          { channel: 'email', body: '', delayHours: 24, delayCondition: 'always' }
        ])}
        className="text-xs text-brand-blue hover:underline flex items-center gap-1"
      >
        + Adicionar passo
      </button>
    </div>

    {sequenceSteps.map((step, i) => (
      <div key={i} className="relative border border-border rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <span className="w-6 h-6 rounded-full bg-brand-blue text-white text-xs font-bold flex items-center justify-center">
              {i + 1}
            </span>
            <span className="text-sm font-semibold text-foreground">
              Passo {i + 1}
            </span>
          </div>
          {i > 0 && (
            <button
              onClick={() => setSequenceSteps(prev => prev.filter((_, idx) => idx !== i))}
              className="text-xs text-destructive hover:underline"
            >
              Remover
            </button>
          )}
        </div>

        {/* Canal do passo */}
        <div className="flex gap-2">
          {(['email', 'whatsapp'] as const).map(ch => (
            <button
              key={ch}
              onClick={() => setSequenceSteps(prev => prev.map((s, idx) =>
                idx === i ? { ...s, channel: ch } : s
              ))}
              className={`flex-1 py-2 rounded-lg text-xs font-semibold border transition-all ${
                step.channel === ch
                  ? 'border-brand-blue bg-brand-blue/10 text-brand-blue'
                  : 'border-border text-muted-foreground hover:border-brand-blue/40'
              }`}
            >
              {ch === 'email' ? '📧 Email' : '💬 WhatsApp'}
            </button>
          ))}
        </div>

        {/* Delay e condição (só a partir do passo 2) */}
        {i > 0 && (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Aguardar (horas)</label>
              <input
                type="number"
                min={1}
                max={720}
                value={step.delayHours}
                onChange={e => setSequenceSteps(prev => prev.map((s, idx) =>
                  idx === i ? { ...s, delayHours: Number(e.target.value) } : s
                ))}
                className="w-full px-3 py-1.5 text-sm border border-border rounded-lg bg-background"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Enviar se</label>
              <select
                value={step.delayCondition}
                onChange={e => setSequenceSteps(prev => prev.map((s, idx) =>
                  idx === i ? { ...s, delayCondition: e.target.value as SequenceStep['delayCondition'] } : s
                ))}
                className="w-full px-3 py-1.5 text-sm border border-border rounded-lg bg-background"
              >
                <option value="always">Sempre</option>
                <option value="if_not_opened">Não abriu o email</option>
                <option value="if_not_clicked">Não clicou no email</option>
                <option value="if_not_replied">Não respondeu no WhatsApp</option>
              </select>
            </div>
          </div>
        )}

        {/* Editor de mensagem do passo */}
        <textarea
          placeholder={step.channel === 'email' ? 'Corpo do email...' : 'Mensagem do WhatsApp...'}
          value={step.body}
          onChange={e => setSequenceSteps(prev => prev.map((s, idx) =>
            idx === i ? { ...s, body: e.target.value } : s
          ))}
          rows={4}
          className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background resize-none"
        />
      </div>
    ))}
  </div>
)}
```

- [ ] **Step 4: Incluir campaign_steps no submit da campanha**

Ao criar a campanha do tipo 'sequence', após o INSERT em `campaigns`, inserir os passos em `campaign_steps`:

```typescript
if (channel === 'sequence' && newCampaign.id) {
  const stepsToInsert = sequenceSteps.map((step, i) => ({
    campaign_id: newCampaign.id,
    org_id: org.id,
    step_order: i + 1,
    channel: step.channel,
    body_text: step.body,
    body_html: step.channel === 'email' ? `<p>${step.body}</p>` : null,
    subject: step.subject ?? null,
    delay_hours: step.delayHours,
    delay_condition: step.delayCondition,
    email_config_id: step.emailConfigId ?? emailConfigId ?? null,
    whatsapp_instance_id: step.whatsappInstanceId ?? whatsappInstanceId ?? null,
    status: i === 0 ? 'running' : 'pending',
  }))
  await supabase.from('campaign_steps').insert(stepsToInsert)
}
```

- [ ] **Step 5: Commit**

```bash
git add src/components/features/campaigns/CampaignCreateModal.tsx
git commit -m "feat(sequence): builder de sequência multicanal no modal de campanha"
```

---

## Task 4: Visualização de sequência no CampaignDetail

**Files:** `src/pages/CampaignDetail.tsx`

- [ ] **Step 1: Buscar os passos da sequência junto com a campanha**

Adicionar query de passos no CampaignDetail:

```typescript
const { data: sequenceSteps } = useQuery<DbCampaignStep[]>({
  queryKey: ['campaign-steps', campaignId],
  queryFn: async () => {
    const { data } = await supabase
      .from('campaign_steps')
      .select('*')
      .eq('campaign_id', campaignId)
      .order('step_order')
    return (data ?? []) as DbCampaignStep[]
  },
  enabled: !!campaignId && campaign?.campaign_type === 'sequence',
})
```

- [ ] **Step 2: Renderizar a timeline de passos**

```tsx
{campaign?.campaign_type === 'sequence' && sequenceSteps?.length && (
  <div className="space-y-2">
    <p className="text-sm font-bold text-foreground">Sequência de envio</p>
    {sequenceSteps.map((step, i) => (
      <div key={step.id} className="flex items-start gap-3">
        <div className="flex flex-col items-center">
          <div className={`w-8 h-8 rounded-full border-2 flex items-center justify-center text-xs font-bold ${
            step.status === 'completed' ? 'border-green-500 bg-green-500/10 text-green-600' :
            step.status === 'running'   ? 'border-brand-blue bg-brand-blue/10 text-brand-blue' :
            step.status === 'skipped'   ? 'border-zinc-300 bg-zinc-100 text-zinc-400' :
            'border-border bg-muted text-muted-foreground'
          }`}>
            {i + 1}
          </div>
          {i < sequenceSteps.length - 1 && (
            <div className="w-px h-6 bg-border mt-1" />
          )}
        </div>
        <div className="flex-1 pb-2">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-foreground">
              {step.channel === 'email' ? '📧 Email' : '💬 WhatsApp'}
            </span>
            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
              step.status === 'completed' ? 'bg-green-500/15 text-green-600' :
              step.status === 'running'   ? 'bg-brand-blue/15 text-brand-blue' :
              step.status === 'skipped'   ? 'bg-zinc-100 text-zinc-400' :
              'bg-muted text-muted-foreground'
            }`}>
              {step.status === 'completed' ? 'Concluído' :
               step.status === 'running'   ? 'Enviando' :
               step.status === 'skipped'   ? 'Pulado' : 'Aguardando'}
            </span>
          </div>
          {i > 0 && (
            <p className="text-xs text-muted-foreground mt-0.5">
              {step.delay_hours}h após passo anterior
              {step.delay_condition !== 'always' && ` · apenas se ${
                step.delay_condition === 'if_not_opened' ? 'não abriu' :
                step.delay_condition === 'if_not_clicked' ? 'não clicou' : 'não respondeu'
              }`}
            </p>
          )}
          {step.status === 'completed' && (
            <p className="text-xs text-muted-foreground">
              {step.total_sent} enviados · {step.total_failed} falhas
            </p>
          )}
        </div>
      </div>
    ))}
  </div>
)}
```

- [ ] **Step 3: Adicionar tipo DbCampaignStep em database.ts**

```typescript
export interface DbCampaignStep {
  id: string
  campaign_id: string
  org_id: string
  step_order: number
  channel: 'email' | 'whatsapp'
  subject: string | null
  body_html: string | null
  body_text: string | null
  delay_hours: number
  delay_condition: 'always' | 'if_not_opened' | 'if_not_clicked' | 'if_not_replied'
  status: 'pending' | 'running' | 'completed' | 'skipped'
  started_at: string | null
  completed_at: string | null
  total_sent: number
  total_failed: number
  created_at: string
  updated_at: string
}
```

- [ ] **Step 4: Build e verificar**

```bash
pnpm build 2>&1 | grep "error TS" | head -10
```

- [ ] **Step 5: Commit final**

```bash
git add src/pages/CampaignDetail.tsx src/types/database.ts
git commit -m "feat(sequence): visualização da sequência de passos no CampaignDetail"
```
