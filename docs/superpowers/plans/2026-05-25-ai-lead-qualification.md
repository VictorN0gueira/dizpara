# AI Lead Qualification — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatically qualify leads when they reply with genuine interest on WhatsApp (GPT-4o-mini classification) or when their email engagement score reaches 75 (open + click tracking).

**Architecture:** The `whatsapp-webhook` edge function (already exists) fires `message_received` to `trigger-processor`. The new `ai_qualify_lead` action fetches the last 5 conversation messages, calls GPT-4o-mini to classify intent, and if classified as genuine interest (confidence ≥ 0.80) executes the full qualification package (status + tag + note + notification). The `track` edge function (already exists) already increments lead_score on click; we add a score threshold check after each increment to qualify via email without AI cost.

**Tech Stack:** Deno (Supabase Edge Functions), TypeScript, OpenAI API (gpt-4o-mini), Supabase (leads, whatsapp_messages, notifications, triggers tables), React + TanStack Query (Automations.tsx UI)

---

## File Map

| File | Action | What Changes |
|---|---|---|
| `src/types/database.ts` | Modify | Add `message_received` to TriggerEventType; add `ai_qualify_lead` to TriggerActionType |
| `supabase/functions/trigger-processor/index.ts` | Modify | Add `ai_qualify_lead` to local types + switch case; implement `actionAiQualifyLead` |
| `supabase/functions/track/index.ts` | Modify | After click +25 score: check threshold ≥ 75 + status=em_contato → qualification package |
| `src/pages/Automations.tsx` | Modify | Add `message_received` to EVENT_CONFIG; add `ai_qualify_lead` to ACTION_CONFIG with info-only UI |
| `supabase/migrations/065_ai_qualification_defaults.sql` | Create | Insert default automation for all existing orgs + update `insert_default_triggers()` for new orgs |

---

## Task 1: Add New Types to database.ts

**Files:**
- Modify: `src/types/database.ts:2-3`

- [ ] **Step 1: Update TriggerEventType and TriggerActionType**

Current lines 2-3:
```typescript
export type TriggerEventType = 'lead_created' | 'lead_status_changed' | 'scheduled' | 'form_submitted' | 'tag_added'
export type TriggerActionType = 'send_whatsapp' | 'send_email' | 'add_tag' | 'change_status' | 'remove_tag' | 'add_note' | 'send_webhook' | 'assign_to_group' | 'update_score'
```

Replace with:
```typescript
export type TriggerEventType = 'lead_created' | 'lead_status_changed' | 'scheduled' | 'form_submitted' | 'tag_added' | 'message_received'
export type TriggerActionType = 'send_whatsapp' | 'send_email' | 'add_tag' | 'change_status' | 'remove_tag' | 'add_note' | 'send_webhook' | 'assign_to_group' | 'update_score' | 'ai_qualify_lead'
```

- [ ] **Step 2: Verify TypeScript compiles without errors**

Run: `npx tsc --noEmit 2>&1 | head -30`
Expected: zero errors from these type changes. If Automations.tsx breaks with "Property X does not exist on type Record<TriggerEventType, ...>", that's expected — it will be fixed in Task 4.

- [ ] **Step 3: Commit**

```bash
git add src/types/database.ts
git commit -m "feat: add message_received event + ai_qualify_lead action to TriggerEventType/TriggerActionType"
```

---

## Task 2: Implement `ai_qualify_lead` in trigger-processor/index.ts

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts`

The action reads OPENAI_API_KEY from Deno.env, fetches last 5 WhatsApp messages for the lead, calls GPT-4o-mini, and on genuine interest executes the full qualification package directly via supabase client.

- [ ] **Step 1: Add OPENAI_API_KEY env read at the top of the file**

After line 12 (`const SUPABASE_SERVICE_ROLE_KEY = ...`), add:
```typescript
const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY') ?? ''
```

- [ ] **Step 2: Add `ai_qualify_lead` to the local TriggerActionType union**

Current lines 22-32 (local type inside edge function):
```typescript
type TriggerActionType =
  | 'send_whatsapp'
  | 'send_email'
  | 'add_tag'
  | 'change_status'
  | 'remove_tag'
  | 'add_note'
  | 'send_webhook'
  | 'assign_to_group'
  | 'update_score'
```

Replace with:
```typescript
type TriggerActionType =
  | 'send_whatsapp'
  | 'send_email'
  | 'add_tag'
  | 'change_status'
  | 'remove_tag'
  | 'add_note'
  | 'send_webhook'
  | 'assign_to_group'
  | 'update_score'
  | 'ai_qualify_lead'
```

- [ ] **Step 3: Add case to executeSingleAction switch**

In `executeSingleAction` function, after the `case 'update_score':` block (around line 308), add before the closing `}` of the switch:
```typescript
      case 'ai_qualify_lead':
        await actionAiQualifyLead(supabase, triggerWithAction, lead, message_body)
        break
```

- [ ] **Step 4: Add the full `actionAiQualifyLead` function**

Add this function after `actionUpdateScore` (around line 605, before the helpers section):

```typescript
async function actionAiQualifyLead(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
  message_body?: string,
) {
  // Filtro de status: só processa leads em estado intermediário
  if (lead.status === 'qualificado' || lead.status === 'descartado') return

  // Sem API key configurada: log silencioso, não quebra o fluxo
  if (!OPENAI_API_KEY) {
    console.warn('[ai_qualify_lead] OPENAI_API_KEY não configurada — pulando qualificação por IA')
    return
  }

  // Busca as últimas 5 mensagens da conversa (mais antiga → mais recente)
  const { data: messages } = await supabase
    .from('whatsapp_messages')
    .select('direction, body, sent_at')
    .eq('lead_id', lead.id)
    .eq('org_id', lead.org_id)
    .order('sent_at', { ascending: false })
    .limit(5)

  if (!messages?.length) return

  // Filtro de timing: se a mensagem inbound mais recente chegou < 3s após a última outbound,
  // é provavelmente um bot de atendimento automático
  const latestInbound = messages.find(m => m.direction === 'inbound')
  const latestOutbound = messages.find(m => m.direction === 'outbound')
  if (latestInbound && latestOutbound) {
    const responseMs = new Date(latestInbound.sent_at).getTime() - new Date(latestOutbound.sent_at).getTime()
    if (responseMs >= 0 && responseMs < 3000) {
      console.log(`[ai_qualify_lead] lead ${lead.id}: resposta em ${responseMs}ms — possível bot, ignorando`)
      return
    }
  }

  // Formata histórico da conversa para o prompt (mais antiga → mais recente)
  const history = [...messages].reverse().map(m => {
    const direction = m.direction === 'outbound' ? 'EMPRESA → LEAD' : 'LEAD → EMPRESA'
    const time = new Date(m.sent_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    return `[${direction}] ${time}: "${m.body}"`
  }).join('\n')

  const prompt = `Você analisa conversas de WhatsApp no contexto de prospecção comercial brasileira.

Uma empresa enviou uma mensagem de campanha para um lead. Abaixo está o histórico recente da conversa (da mais antiga para a mais recente). Analise o conjunto completo para determinar se o lead demonstrou interesse comercial genuíno.

INTERESSE GENUÍNO (classification: "interesse"):
- Perguntas sobre preço, produto ou serviço: "quanto custa?", "kd o valor?", "tem parcela?"
- Pedidos de contato: "pode me ligar", "manda mais info", "quero saber mais"
- Confirmações positivas: "tenho interesse", "quero sim", "me interessa"
- Variações informais brasileiras: "oi kd os preços", "vc atende bh?", "como funciona?"
- Perguntas de qualificação: "atende pessoa física?", "tem para empresa?", "qual o prazo?"

NÃO É INTERESSE — retorne "negativo", "bot" ou "suspeito":
- Respostas de bot/IVR: "Digite 1 para...", "Protocolo #123", "Fora do horário de atendimento"
- Respostas de ausência: "Estou de férias", "Retornarei no dia X", "Mensagem automática"
- Recusas: "não quero", "para de me mandar", "remove meu número", "não tenho interesse"
- Respostas neutras: "ok", "👍", "entendi", "certo", "recebi", "obrigado"
- Saudações isoladas sem pergunta: "oi", "olá", "bom dia" sem nada mais
- SUSPEITO — mensagem formal demais para WhatsApp, sem erros de digitação, pontuação perfeita, estilo corporativo → pode ser IA do lado do cliente → classification: "suspeito"

CONTEXTO DA CONVERSA (últimas mensagens, da mais antiga à mais recente):
${history}

Retorne APENAS este JSON (sem markdown, sem texto extra):
{"classification": "interesse|negativo|bot|neutro|suspeito", "confidence": 0.0-1.0, "reason": "1 frase em português explicando"}`

  let classification: string
  let confidence: number
  let reason: string

  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 120,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(15_000),
    })

    if (!res.ok) {
      console.error(`[ai_qualify_lead] OpenAI retornou ${res.status}`)
      return
    }

    const data = await res.json()
    const raw = data.choices?.[0]?.message?.content?.trim() ?? ''
    const parsed = JSON.parse(raw)
    classification = parsed.classification
    confidence = parsed.confidence
    reason = parsed.reason
  } catch (err) {
    console.error('[ai_qualify_lead] erro ao chamar OpenAI ou parsear resposta:', err)
    return
  }

  // Lead suspeito (IA corporativa no lado do cliente) — adiciona tag mas não qualifica
  if (classification === 'suspeito' && confidence >= 0.90) {
    const newTags = lead.tags.includes('lead-suspeito-ia') ? lead.tags : [...lead.tags, 'lead-suspeito-ia']
    await supabase.from('leads').update({ tags: newTags }).eq('id', lead.id).eq('org_id', lead.org_id)
    return
  }

  // Qualificação: apenas interesse com confiança alta
  if (classification !== 'interesse' || confidence < 0.80) return

  // Pacote completo de qualificação
  const now = new Date()
  const dateStr = now.toLocaleDateString('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
  const noteText = `✅ Qualificado automaticamente via WhatsApp em ${dateStr}.\n\nMensagem original: "${message_body ?? ''}"\nAnálise da IA: "${reason}" (confiança: ${Math.round(confidence * 100)}%)`
  const existingNotes = (lead.notes ?? '').trim()
  const updatedNotes = existingNotes ? `${existingNotes}\n${noteText}` : noteText

  // 1. Status → qualificado
  const oldStatus = lead.status
  await supabase.from('leads').update({ status: 'qualificado' }).eq('id', lead.id).eq('org_id', lead.org_id)

  // 2. Tag qualificado-ia
  const newTags = lead.tags.includes('qualificado-ia') ? lead.tags : [...lead.tags, 'qualificado-ia']
  await supabase.from('leads').update({ tags: newTags }).eq('id', lead.id).eq('org_id', lead.org_id)

  // 3. Nota com contexto da IA
  await supabase.from('leads').update({ notes: updatedNotes }).eq('id', lead.id).eq('org_id', lead.org_id)

  // 4. Notificação in-app
  await supabase.from('notifications').insert({
    org_id: lead.org_id,
    title: `🔥 ${lead.name} se qualificou via WhatsApp`,
    body: 'Resposta detectada como interesse genuíno. Acesse o pipeline.',
    type: 'success',
    link: '/pipeline',
  })

  // Cascateia lead_status_changed para outros gatilhos encadeados
  fireEventAsync({
    event: 'lead_status_changed',
    lead_id: lead.id,
    org_id: lead.org_id,
    old_status: oldStatus,
    new_status: 'qualificado',
  }, 0)

  console.log(`[ai_qualify_lead] lead ${lead.id} qualificado — ${reason} (${Math.round(confidence * 100)}%)`)
}
```

- [ ] **Step 5: Deploy trigger-processor**

```bash
npx supabase functions deploy trigger-processor --project-ref $(npx supabase status 2>/dev/null | grep "Project ref" | awk '{print $NF}')
```

Or if using local project reference directly:
```bash
npx supabase functions deploy trigger-processor
```

Expected: "Deployed trigger-processor" with no errors.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "feat: add ai_qualify_lead action to trigger-processor with GPT-4o-mini classification"
```

---

## Task 3: Email Score Threshold Qualification in track/index.ts

**Files:**
- Modify: `supabase/functions/track/index.ts`

After the click tracking awards +25 points, we check if total score ≥ 75 AND lead status is `em_contato`. If yes, execute the qualification package (no AI cost).

- [ ] **Step 1: Add score threshold check inside the click handler**

In `track/index.ts`, the click handler (around line 100-116) currently ends with:
```typescript
          notifyOperator(sb, recipient.lead_id, recipient.campaign_id, 'click').catch(() => {})
```

After `notifyOperator(...)`, add:
```typescript
          // Qualificação por threshold de engajamento de e-mail (sem custo de IA)
          qualifyByEmailScore(sb, recipient.lead_id).catch(() => {})
```

- [ ] **Step 2: Implement the `qualifyByEmailScore` function**

Add this function at the bottom of `track/index.ts`, after the `notifyOperator` function:

```typescript
async function qualifyByEmailScore(
  sb: ReturnType<typeof createClient>,
  leadId: string,
) {
  const { data: lead } = await sb
    .from('leads')
    .select('id, org_id, name, status, tags, notes, lead_score')
    .eq('id', leadId)
    .maybeSingle()

  if (!lead) return
  if (lead.status !== 'em_contato') return
  if ((lead.lead_score ?? 0) < 75) return

  const now = new Date()
  const dateStr = now.toLocaleDateString('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
  const noteText = `✅ Qualificado automaticamente via E-mail em ${dateStr}.\n\nScore de engajamento atingiu ${lead.lead_score} pontos (abertura + cliques na campanha).`
  const existingNotes = (lead.notes ?? '').trim()
  const updatedNotes = existingNotes ? `${existingNotes}\n${noteText}` : noteText

  const newTags = (lead.tags ?? []).includes('qualificado-email')
    ? lead.tags
    : [...(lead.tags ?? []), 'qualificado-email']

  await Promise.all([
    sb.from('leads').update({
      status: 'qualificado',
      tags: newTags,
      notes: updatedNotes,
    }).eq('id', lead.id).eq('org_id', lead.org_id),
    sb.from('notifications').insert({
      org_id: lead.org_id,
      title: `🔥 ${lead.name} se qualificou via E-mail`,
      body: `Score de engajamento atingiu ${lead.lead_score} pontos. Acesse o pipeline.`,
      type: 'success',
      link: '/pipeline',
    }),
  ])
}
```

- [ ] **Step 3: Deploy track edge function**

```bash
npx supabase functions deploy track
```

Expected: "Deployed track" with no errors.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/track/index.ts
git commit -m "feat: qualify lead automatically when email engagement score reaches 75"
```

---

## Task 4: Update Automations.tsx UI

**Files:**
- Modify: `src/pages/Automations.tsx`

Add `message_received` to EVENT_CONFIG so users can see it. Add `ai_qualify_lead` to ACTION_CONFIG as an info-only entry (no user-configurable params — the action is autonomous).

- [ ] **Step 1: Add Sparkle icon import**

In `Automations.tsx`, the phosphor-icons import (lines 5-29) already imports many icons. Add `Sparkle` to the list:
```typescript
  Sparkle,
```
(Add it anywhere in the existing import block, e.g. after `Robot`)

- [ ] **Step 2: Add `message_received` to EVENT_CONFIG**

Current EVENT_CONFIG (lines 41-47):
```typescript
const EVENT_CONFIG: Record<TriggerEventType, { label: string; desc: string; icon: React.ElementType; color: string }> = {
  lead_created:        { label: 'Novo lead',              desc: 'Quando um lead é capturado',                       icon: UserCirclePlus, color: 'text-brand-blue' },
  lead_status_changed: { label: 'Status mudou',           desc: 'Quando o status de um lead muda',                  icon: ArrowsClockwise, color: 'text-amber-500' },
  scheduled:           { label: 'Agendado',               desc: 'Em um horário fixo (requer cron)',                 icon: Clock, color: 'text-purple-500' },
  form_submitted:      { label: 'Formulário enviado',     desc: 'Quando alguém preenche um formulário de captura',  icon: ClipboardText, color: 'text-teal-500' },
  tag_added:           { label: 'Tag adicionada',         desc: 'Quando uma tag específica é adicionada ao lead',   icon: TagChevron, color: 'text-cyan-500' },
}
```

Replace with:
```typescript
const EVENT_CONFIG: Record<TriggerEventType, { label: string; desc: string; icon: React.ElementType; color: string }> = {
  lead_created:        { label: 'Novo lead',              desc: 'Quando um lead é capturado',                       icon: UserCirclePlus, color: 'text-brand-blue' },
  lead_status_changed: { label: 'Status mudou',           desc: 'Quando o status de um lead muda',                  icon: ArrowsClockwise, color: 'text-amber-500' },
  scheduled:           { label: 'Agendado',               desc: 'Em um horário fixo (requer cron)',                 icon: Clock, color: 'text-purple-500' },
  form_submitted:      { label: 'Formulário enviado',     desc: 'Quando alguém preenche um formulário de captura',  icon: ClipboardText, color: 'text-teal-500' },
  tag_added:           { label: 'Tag adicionada',         desc: 'Quando uma tag específica é adicionada ao lead',   icon: TagChevron, color: 'text-cyan-500' },
  message_received:    { label: 'Mensagem recebida',      desc: 'Quando o lead responde uma mensagem de WhatsApp',  icon: WhatsappLogo, color: 'text-green-500' },
}
```

- [ ] **Step 3: Add `ai_qualify_lead` to ACTION_CONFIG**

Current ACTION_CONFIG ends with `update_score` entry (around line 59). Add the new entry:
```typescript
  ai_qualify_lead: { label: 'Qualificar por IA',   desc: 'Analisa a resposta do WhatsApp com IA e qualifica o lead automaticamente', icon: Sparkle, color: 'text-violet-500' },
```

- [ ] **Step 4: Add info-only UI for ai_qualify_lead in the accordion**

In the Step 2 configuration accordion (around line 719, after the `update_score` block and before the closing `</div>`), add:
```tsx
                        {/* Qualificar por IA */}
                        {at === 'ai_qualify_lead' && (
                          <div className="flex items-start gap-2 p-3 bg-violet-50 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-800 rounded-xl text-xs text-violet-700 dark:text-violet-400">
                            <Info size={13} className="flex-shrink-0 mt-0.5" weight="fill" />
                            <span>
                              A IA analisa o histórico da conversa e qualifica automaticamente leads com interesse genuíno (confiança ≥ 80%). Bots e respostas automáticas são filtrados. Nenhuma configuração adicional necessária.
                            </span>
                          </div>
                        )}
```

- [ ] **Step 5: Verify the app compiles**

```bash
npx tsc --noEmit 2>&1 | head -30
```

Expected: zero errors. If `handleSave` validation complains about `ai_qualify_lead` having no required fields, that's fine — the action has no required fields so it will pass validation as-is.

- [ ] **Step 6: Commit**

```bash
git add src/pages/Automations.tsx
git commit -m "feat: expose message_received event and ai_qualify_lead action in Automations UI"
```

---

## Task 5: Migration 065 — Default Automation

**Files:**
- Create: `supabase/migrations/065_ai_qualification_defaults.sql`

This migration inserts the default "🤖 Qualificação automática por IA (WhatsApp)" automation for all existing orgs, and updates the `insert_default_triggers()` function so new orgs also get it automatically.

- [ ] **Step 1: Find current insert_default_triggers function**

Run this to see the current trigger function name and body:
```bash
npx supabase db dump --schema public 2>/dev/null | grep -A 30 "insert_default_triggers"
```

The function likely already exists. If it doesn't exist, we only need the bulk INSERT for existing orgs.

- [ ] **Step 2: Create the migration file**

Create `supabase/migrations/065_ai_qualification_defaults.sql` with:
```sql
-- Migration 065: Automação padrão de qualificação por IA para todas as orgs
--
-- O gatilho padrão escuta 'message_received' e executa 'ai_qualify_lead'.
-- Inserido para orgs existentes aqui e para novas orgs via trigger on_org_created.

-- 1. Insere automação padrão para todas as orgs que ainda não a têm
INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
SELECT
  o.id,
  '🤖 Qualificação automática por IA (WhatsApp)',
  'message_received',
  '{}'::jsonb,
  'ai_qualify_lead',
  '{}'::jsonb,
  '[{"action_type": "ai_qualify_lead", "action_payload": {}}]'::jsonb,
  true
FROM public.organizations o
WHERE NOT EXISTS (
  SELECT 1 FROM public.triggers t
   WHERE t.org_id = o.id
     AND t.action_type = 'ai_qualify_lead'
);

-- 2. Atualiza a função de triggers padrão para novas orgs
-- (Encontre o nome exato com: SELECT routine_name FROM information_schema.routines WHERE routine_name ILIKE '%default_trigger%')
CREATE OR REPLACE FUNCTION public.insert_default_triggers()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES
    (NEW.id, '🚀 Bem-vindo ao lead novo', 'lead_created', '{}', 'add_tag', '{"tag": "novo"}', '[{"action_type": "add_tag", "action_payload": {"tag": "novo"}}]', false),
    (NEW.id, '✅ Qualificado — fechar negócio', 'lead_status_changed', '{"to_status": "qualificado"}', 'add_tag', '{"tag": "hot"}', '[{"action_type": "add_tag", "action_payload": {"tag": "hot"}}]', false),
    (NEW.id, '🤖 Qualificação automática por IA (WhatsApp)', 'message_received', '{}', 'ai_qualify_lead', '{}', '[{"action_type": "ai_qualify_lead", "action_payload": {}}]', true)
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
```

> **Note:** If `insert_default_triggers()` doesn't exist in your project yet, skip the `CREATE OR REPLACE` block. If it has different default triggers, preserve them — only add the new ai_qualify_lead row.

- [ ] **Step 3: Verify the trigger function exists before overwriting**

```bash
npx supabase db dump --schema public 2>/dev/null | grep -c "insert_default_triggers" || echo "0"
```

If output is `0`, the function doesn't exist — remove the `CREATE OR REPLACE` block from the migration (Step 2) since there's nothing to replace. The bulk INSERT in step 1 is enough for existing orgs; new orgs get the trigger from the `on_org_created` trigger if it exists.

- [ ] **Step 4: Apply the migration locally**

```bash
npx supabase db push
```

Or via psql if supabase CLI is not linked:
```bash
npx supabase migration up
```

Expected: "Applying migration 065_ai_qualification_defaults.sql" with no errors. Verify by checking the triggers table: there should be one `ai_qualify_lead` trigger per org.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/065_ai_qualification_defaults.sql
git commit -m "feat: migration 065 — insert ai_qualify_lead default automation for all orgs"
```

---

## Task 6: Configure OPENAI_API_KEY Secret

**This is a one-time manual step — never committed to code.**

- [ ] **Step 1: Set the secret**

```bash
npx supabase secrets set OPENAI_API_KEY=sk-...
```

Replace `sk-...` with the actual key. This stores it encrypted in Supabase — only edge functions can read it via `Deno.env.get('OPENAI_API_KEY')`.

- [ ] **Step 2: Verify the secret is set**

```bash
npx supabase secrets list
```

Expected: `OPENAI_API_KEY` appears in the list (value is masked).

- [ ] **Step 3: Redeploy both functions to pick up the new secret**

```bash
npx supabase functions deploy trigger-processor
npx supabase functions deploy track
```

---

## Acceptance Criteria Checklist

Manual verification after all tasks are complete:

- [ ] Lead que responde "quanto custa?" → move para Qualificado automaticamente (status + tag + nota + notificação)
- [ ] Bot respondendo "Digite 1 para atendimento" → não qualifica (classificado como "bot")
- [ ] Bot que responde em < 3 segundos → filtrado antes de chamar a OpenAI (log confirma "possível bot, ignorando")
- [ ] Resposta de IA corporativa formal demais → classificada como "suspeito", tag `lead-suspeito-ia` adicionada, não qualifica
- [ ] Conversa com contexto negativo → IA entende pelo histórico e não qualifica
- [ ] Lead que clica link de e-mail e score ≥ 75 + status=em_contato → qualifica via e-mail (sem chamar OpenAI)
- [ ] Nota criada contém mensagem original + motivo da IA + % confiança
- [ ] Notificação aparece no sino com link para /pipeline
- [ ] Usuário consegue ver evento "Mensagem recebida" e ação "Qualificar por IA" na tela de Automações
- [ ] Usuário pode desativar a automação padrão com toggle enabled=false
- [ ] OPENAI_API_KEY ausente → log silencioso "[ai_qualify_lead] OPENAI_API_KEY não configurada", sistema não quebra
- [ ] Lead com status "qualificado" ou "descartado" → não re-processado
