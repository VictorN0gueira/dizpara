# Formulários de Captura — Fase 1: Métricas de Conversão + Fix de Robustez — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development para implementar tarefa a tarefa. Steps usam checkbox (`- [ ]`) para tracking.

**Goal:** Instrumentar visitas/passos/envios dos Formulários de Captura em uma tabela `form_events`, expor taxa de conversão e funil por passo na tela de gestão (`Forms.tsx`), e corrigir dois bugs de robustez no `submit-capture-form`: `submit_count` incrementando mesmo quando o insert do lead falha, e o honeypot devolvendo um formato de resposta diferente do sucesso normal.

**Architecture:** Nova tabela `form_events` (append-only, sem policy de INSERT — só `service_role` grava) recebe eventos `view`/`step`/`submit` via nova Edge Function pública `track-form-event` (chamada pelo formulário público, fire-and-forget) e via inserção direta dentro do `submit-capture-form` (que já roda com `service_role`). A tela de gestão (`Forms.tsx`) agrega esses eventos com React Query e renderiza um funil com o padrão de gráfico já usado em `LazyCampaignCharts.tsx` (lazy-loaded via `React.lazy`).

**Tech Stack:** Postgres/RLS (self-hosted Supabase), Deno Edge Functions, React + TanStack Query, recharts (via `LazyCampaignCharts.tsx`).

**Contexto de deploy (self-hosted, sem CLI/pipeline):** Migrations aplicadas via SSH (`docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres < arquivo.sql`, dentro de transação); Edge Functions via SFTP pro volume + `docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions`; frontend via git push + clique manual "Implantar" no `dizpara-front` (autoDeploy desligado). **Nunca clicar "Implantar" no serviço `supabase`.** Não existe Postgres local isolado nem runner de teste para os handlers `Deno.serve` desta função — a verificação de cada task usa `deno check`/`tsc`/`build` (estático) + a task final usa deploy real + Playwright + SQL direto contra a org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`. Deploy em produção só após confirmação explícita do usuário antes de cada etapa (migration, Edge Functions, frontend).

---

### Task 1: Migration — tabela `form_events`

**Files:**
- Create: `supabase/migrations/287_form_events.sql`

- [ ] **Step 1: Escrever a migration**

```sql
-- Migration 287: form_events — rastreamento de conversão dos Formulários de
-- Captura (Fase 1 do plano de melhoria de formulários: visitas, passos, envios).
-- Append-only: sem policy de INSERT/UPDATE/DELETE — com RLS ativa e nenhuma
-- policy para esses comandos, o Postgres nega para todo mundo exceto quem faz
-- bypass de RLS (service_role, usado pela Edge Function). O cliente nunca
-- grava direto na tabela.
CREATE TABLE public.form_events (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id    UUID        NOT NULL REFERENCES public.capture_forms(id) ON DELETE CASCADE,
  org_id     UUID        NOT NULL,
  event_type TEXT        NOT NULL CHECK (event_type IN ('view', 'step', 'submit')),
  step_index INTEGER,
  session_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_form_events_form_created ON public.form_events(form_id, created_at);
CREATE INDEX idx_form_events_form_type    ON public.form_events(form_id, event_type);

ALTER TABLE public.form_events ENABLE ROW LEVEL SECURITY;

-- Só a org dona do formulário lê os próprios eventos (analytics em Forms.tsx).
-- Mesmo padrão de policy usado em capture_forms_org_write (migration 051).
CREATE POLICY "form_events_org_read" ON public.form_events
  FOR SELECT
  USING (org_id IN (SELECT org_id FROM public.profiles WHERE id = auth.uid()));
```

- [ ] **Step 2: Verificar sintaxe SQL localmente (sem servidor — só parse visual + checklist)**

Não há Postgres local neste projeto (self-hosted, "local" e "produção" são o mesmo servidor — ver runbook em `Acessos/Servidor VPS.md`). Verificar manualmente:
- Nomes de coluna batem com o que as Tasks 2-5 vão usar (`form_id`, `org_id`, `event_type`, `step_index`, `session_id`, `created_at`).
- `event_type` tem exatamente os 3 valores usados no resto do plano: `'view'`, `'step'`, `'submit'`.
- Referência `capture_forms(id)` existe (confirmada em `supabase/migrations/048_capture_forms.sql`).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/287_form_events.sql
git commit -m "feat(forms): adiciona tabela form_events para métricas de conversão"
```

**Não aplicar a migration em produção ainda** — isso acontece na Task 7 (deploy), depois que todas as tasks de código estiverem prontas e revisadas.

---

### Task 2: Nova Edge Function `track-form-event`

**Files:**
- Create: `supabase/functions/track-form-event/index.ts`
- Modify: `supabase/config.toml`

**Contexto:** Espelha o padrão de `submit-capture-form/index.ts` (já lido nesta sessão): CORS wildcard, `isValidSlug`, `check_rate_limit` (RPC já existe, assinatura `p_key, p_max, p_window_seconds`), client `service_role`. Só grava em `form_events`; nunca expõe dados do formulário.

- [ ] **Step 1: Escrever a Edge Function**

```typescript
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

const MAX_SLUG_LENGTH = 80
const VALID_EVENT_TYPES = new Set(['view', 'step'])

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

function isValidSlug(slug: string): boolean {
  return /^[a-z0-9-]{1,80}$/.test(slug)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json({ error: 'JSON inválido' }, 400)
  }
  if (!body || typeof body !== 'object') return json({ error: 'Payload inválido' }, 400)

  const { slug, event_type, step_index, session_id } = body as Record<string, unknown>

  if (typeof slug !== 'string' || !slug || !isValidSlug(slug) || slug.length > MAX_SLUG_LENGTH) {
    return json({ error: 'slug inválido' }, 400)
  }
  if (typeof event_type !== 'string' || !VALID_EVENT_TYPES.has(event_type)) {
    return json({ error: 'event_type inválido' }, 400)
  }
  const stepIndex = typeof step_index === 'number' && Number.isInteger(step_index) ? step_index : null
  const sessionId = typeof session_id === 'string' ? session_id.slice(0, 100) : null

  const sb = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Rate limit por IP — mesma camada usada em submit-capture-form, evita flood
  // de eventos de tracking inflando o funil ou sobrecarregando a tabela.
  const clientIp = req.headers.get('cf-connecting-ip')
    ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown'
  const { data: rateOk } = await sb.rpc('check_rate_limit', {
    p_key: `form-event:ip:${clientIp}`, p_max: 60, p_window_seconds: 60,
  })
  if (rateOk === false) return json({ error: 'Muitas solicitações' }, 429)

  const { data: form, error: formErr } = await sb
    .from('capture_forms')
    .select('id, org_id, active')
    .eq('slug', slug)
    .single()

  if (formErr || !form || !form.active) return json({ ok: true }) // silencioso — não vaza existência do form

  // Dedup de 'view' por session_id: evita inflar visitas em re-render/StrictMode
  // ou double-fire do efeito de mount. Janela de 5 min é suficiente para cobrir
  // qualquer remount client-side sem esconder uma nova visita real depois.
  if (event_type === 'view' && sessionId) {
    const { data: recentView } = await sb
      .from('form_events')
      .select('id')
      .eq('form_id', form.id)
      .eq('event_type', 'view')
      .eq('session_id', sessionId)
      .gte('created_at', new Date(Date.now() - 5 * 60 * 1000).toISOString())
      .maybeSingle()
    if (recentView) return json({ ok: true })
  }

  await sb.from('form_events').insert({
    form_id: form.id,
    org_id: form.org_id,
    event_type,
    step_index: stepIndex,
    session_id: sessionId,
  })

  return json({ ok: true })
})
```

- [ ] **Step 2: Declarar `verify_jwt = false` no `config.toml`**

O formulário público chama esta função sem `Authorization` de usuário (só a anon key), igual `subscribe-blog` e `submit-capture-form` (que ganha o mesmo tratamento na Task 3). Adicionar ao final do arquivo `supabase/config.toml`, seguindo o mesmo formato de comentário das entradas já existentes:

```toml

# Tracking de conversão dos Formulários de Captura (view/step): chamado pelo
# formulário público sem Authorization de usuário. Com verify_jwt=true o
# gateway bloqueia com 401 e o tracking nunca funciona. Segurança: rate limit
# por IP + validação de slug/event_type internamente.
[functions.track-form-event]
verify_jwt = false

# Formulário público de captura: chamado sem Authorization de usuário (só a
# anon key). Sem esta entrada o comportamento depende do default do gateway —
# tornando explícito para alinhar com o padrão dos demais endpoints públicos.
# Segurança: check_rate_limit por IP/slug + validação estrita de payload.
[functions.submit-capture-form]
verify_jwt = false
```

- [ ] **Step 3: Checar sintaxe/tipos com `deno check`**

Run: `deno check --no-lock supabase/functions/track-form-event/index.ts`
Expected: sem erros (mesmo baseline de 0 erros das demais funções simples do projeto, ex. `subscribe-blog`).

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/track-form-event/index.ts supabase/config.toml
git commit -m "feat(forms): nova Edge Function track-form-event para registrar visitas e passos"
```

**Não fazer deploy (SFTP + restart) ainda** — acontece na Task 7.

---

### Task 3: Corrigir `submit-capture-form` — fix de `submit_count`, honeypot unificado, log de `submit`

**Files:**
- Modify: `supabase/functions/submit-capture-form/index.ts:98-104` (honeypot), `:280-350` (lead + submit_count)

**Contexto:** Lido nesta sessão. Três mudanças pontuais:
1. O honeypot (linhas 101-104) retorna `{ success: true }` — o sucesso normal (linha 352-356) retorna `{ ok: true, confirmation_message, redirect_url }`. Unificar para `{ ok: true }` (o cliente não usa esses campos no caminho do honeypot).
2. `increment_form_submit` (linha 350) roda incondicionalmente, mesmo quando `leadErr` acontece (insert falhou) — supercontando `submit_count` sem lead correspondente. Mover para dentro do bloco de sucesso.
3. Registrar o evento `submit` em `form_events` (fonte única do funil, junto com `view`/`step` que a Task 2 grava) — só quando o envio realmente foi aceito (não no caminho do honeypot).

- [ ] **Step 1: Unificar a resposta do honeypot**

Em `supabase/functions/submit-capture-form/index.ts`, localizar (linha 98-104):

```typescript
  // Honeypot anti-bot: campo oculto no frontend (_hp) que humanos ignoram.
  // Bots preenchem todos os campos — se _hp vier preenchido, é bot.
  // Retornamos 200 silencioso para não alertar o bot que foi detectado.
  const rawBody = body as Record<string, unknown>
  if (rawBody._hp !== undefined && rawBody._hp !== '') {
    return json({ success: true })
  }
```

Substituir por:

```typescript
  // Honeypot anti-bot: campo oculto no frontend (_hp) que humanos ignoram.
  // Bots preenchem todos os campos — se _hp vier preenchido, é bot.
  // Retornamos 200 silencioso para não alertar o bot que foi detectado.
  // Formato igual ao de sucesso normal ({ok:true}) — resposta unificada.
  const rawBody = body as Record<string, unknown>
  if (rawBody._hp !== undefined && rawBody._hp !== '') {
    return json({ ok: true })
  }
```

- [ ] **Step 2: Mover `increment_form_submit` para dentro do bloco de sucesso e logar o evento `submit`**

Localizar o bloco de criação do lead (linha 268-309):

```typescript
  if (!existing) {
    const custom_fields: Record<string, string> = {}

    // Gravar todos os campos extras (não mapeados como nome/email/telefone)
    const standardKeys = new Set(['name', 'email', 'phone'])
    for (const [key, value] of Object.entries(sanitizedFields)) {
      if (!standardKeys.has(key) && value.trim()) {
        custom_fields[key] = value.trim()
      }
    }
    if (message) custom_fields['mensagem_formulario'] = message

    const { data: insertedLead, error: leadErr } = await sb.from('leads').insert({
      org_id: form.org_id,
      name,
      email,
      phone,
      source: 'form',
      source_id: sourceId,
      tags: [],
      status: 'novo',
      custom_fields,
      consent_given: consent_given === true,
      consent_at: typeof consent_at === 'string' ? consent_at : null,
    }).select('id').single()

    if (leadErr) {
      console.error('[submit-capture-form] Erro ao criar lead:', leadErr.message)
    } else {
      createdLeadId = insertedLead?.id ?? null
      const { error: logErr } = await sb.rpc('log_org_event', {
        p_org_id:      form.org_id,
        p_actor_id:    null,
        p_event_type:  'form_submitted',
        p_entity_name: form.title ?? 'Formulário',
        p_metadata:    { lead_name: name ?? '', form_id: form.id },
      })
      if (logErr) console.warn('[submit-capture-form] log_org_event falhou:', logErr.message)
    }
  } else {
    createdLeadId = existing.id
  }
```

Substituir por (mesma lógica + `submitCounted` para controlar o incremento e o registro do evento `submit`):

```typescript
  let submitCounted = false

  if (!existing) {
    const custom_fields: Record<string, string> = {}

    // Gravar todos os campos extras (não mapeados como nome/email/telefone)
    const standardKeys = new Set(['name', 'email', 'phone'])
    for (const [key, value] of Object.entries(sanitizedFields)) {
      if (!standardKeys.has(key) && value.trim()) {
        custom_fields[key] = value.trim()
      }
    }
    if (message) custom_fields['mensagem_formulario'] = message

    const { data: insertedLead, error: leadErr } = await sb.from('leads').insert({
      org_id: form.org_id,
      name,
      email,
      phone,
      source: 'form',
      source_id: sourceId,
      tags: [],
      status: 'novo',
      custom_fields,
      consent_given: consent_given === true,
      consent_at: typeof consent_at === 'string' ? consent_at : null,
    }).select('id').single()

    if (leadErr) {
      console.error('[submit-capture-form] Erro ao criar lead:', leadErr.message)
    } else {
      createdLeadId = insertedLead?.id ?? null
      submitCounted = true
      const { error: logErr } = await sb.rpc('log_org_event', {
        p_org_id:      form.org_id,
        p_actor_id:    null,
        p_event_type:  'form_submitted',
        p_entity_name: form.title ?? 'Formulário',
        p_metadata:    { lead_name: name ?? '', form_id: form.id },
      })
      if (logErr) console.warn('[submit-capture-form] log_org_event falhou:', logErr.message)
    }
  } else {
    createdLeadId = existing.id
    submitCounted = true // resubmissão de lead existente também conta como envio bem-sucedido
  }
```

- [ ] **Step 3: Substituir o incremento incondicional pelo incremento condicional + insert em `form_events`**

Localizar (linha 349-350):

```typescript
  // ── Incrementar contador de envios atomicamente ────────────────────────────
  await sb.rpc('increment_form_submit', { p_form_id: form.id })
```

Substituir por:

```typescript
  // ── Incrementar contador de envios e logar o evento apenas em envio bem-sucedido ──
  // Antes, este RPC rodava incondicionalmente — mesmo quando o insert do lead
  // falhava (leadErr acima), supercontando submit_count sem lead correspondente.
  if (submitCounted) {
    await sb.rpc('increment_form_submit', { p_form_id: form.id })
    await sb.from('form_events').insert({
      form_id: form.id,
      org_id: form.org_id,
      event_type: 'submit',
    })
  }
```

- [ ] **Step 4: Checar sintaxe/tipos com `deno check`**

Run: `deno check --no-lock supabase/functions/submit-capture-form/index.ts`
Expected: sem erros novos (baseline pré-existente = 0 erros; comparar contagem antes/depois da edição).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/submit-capture-form/index.ts
git commit -m "fix(forms): submit_count só incrementa em envio bem-sucedido; unifica resposta do honeypot; loga evento submit"
```

**Não fazer deploy ainda** — acontece na Task 7.

---

### Task 4: Frontend público — enviar eventos `view` e `step`

**Files:**
- Modify: `src/pages/CaptureFormPublic.tsx`

**Contexto:** Lido nesta sessão. Adicionar um `session_id` gerado uma vez por carregamento de página (`crypto.randomUUID()`), disparar `view` no mount (depois que o form carrega) e `step` a cada avanço no modo passo-a-passo. Tudo fire-and-forget — nunca bloqueia o preenchimento se a rede falhar.

- [ ] **Step 1: Adicionar a função de tracking e o `session_id`**

Em `src/pages/CaptureFormPublic.tsx`, logo após a função `getEdgeFnUrl` (linha 10-12), adicionar:

```typescript
function getTrackEventUrl() {
  return `${SUPABASE_URL}/functions/v1/track-form-event`
}

function trackEvent(payload: { slug: string; event_type: 'view' | 'step'; step_index?: number; session_id: string }) {
  fetch(getTrackEventUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SUPABASE_ANON}` },
    body: JSON.stringify(payload),
  }).catch(() => { /* fire-and-forget — nunca bloqueia o preenchimento do formulário */ })
}
```

- [ ] **Step 2: Gerar `session_id` estável e disparar `view` quando o form carrega**

Dentro do componente `CaptureFormPublic`, logo após a declaração dos estados (linha 304, após `const [submitError, setSubmitError] = useState<string | null>(null)`), adicionar:

```typescript
  const [sessionId] = useState(() => crypto.randomUUID())
```

No `useEffect` que busca o formulário (linha 311-322), disparar o `view` após carregar com sucesso:

```typescript
  useEffect(() => {
    if (!slug) { setNotFound(true); setLoading(false); return }
    supabase
      .from('capture_forms_public' as 'capture_forms')
      .select('*')
      .eq('slug', slug)
      .single()
      .then(({ data, error }) => {
        if (error || !data) {
          setNotFound(true)
        } else {
          setForm(data as DbCaptureForm)
          trackEvent({ slug, event_type: 'view', session_id: sessionId })
        }
        setLoading(false)
      })
  }, [slug, sessionId])
```

- [ ] **Step 3: Disparar `step` a cada avanço no modo passo-a-passo**

Na função `changeStep` (linha 331-335), disparar o evento apenas quando avançando para um campo real (não a tela de boas-vindas em `step===0`, e não em `goBack`, que usa `dir: 'back'`):

```typescript
  function changeStep(next: number, dir: 'forward' | 'back') {
    setAnimDir(dir)
    setAnimKey(k => k + 1)
    setStep(next)
    if (dir === 'forward' && next > 0 && slug) {
      trackEvent({ slug, event_type: 'step', step_index: next, session_id: sessionId })
    }
  }
```

- [ ] **Step 4: Checar tipos**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros novos relacionados a `CaptureFormPublic.tsx`.

- [ ] **Step 5: Commit**

```bash
git add src/pages/CaptureFormPublic.tsx
git commit -m "feat(forms): formulário público envia eventos view/step pro track-form-event"
```

---

### Task 5: Componente de gráfico do funil — `FormFunnelChart`

**Files:**
- Modify: `src/components/charts/LazyCampaignCharts.tsx`

**Contexto:** Lido nesta sessão (linhas 1-80). Mirror exato do padrão de `EmailFunnelChart` (barra horizontal, mesma paleta/eixos), com um nome próprio para não confundir com o funil de campanhas de e-mail.

- [ ] **Step 1: Adicionar o componente ao final do arquivo**

Em `src/components/charts/LazyCampaignCharts.tsx`, adicionar (mesmo padrão de imports já usados no topo do arquivo — `BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell` já estão importados):

```typescript
interface FormFunnelChartProps {
  data: { stage: string; count: number }[]
}

export function FormFunnelChart({ data }: FormFunnelChartProps) {
  return (
    <ResponsiveContainer width="100%" height={Math.max(160, data.length * 32)}>
      <BarChart data={data} layout="vertical" margin={{ top: 5, right: 20, bottom: 0, left: 70 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
        <XAxis type="number" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} allowDecimals={false} />
        <YAxis type="category" dataKey="stage" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} width={65} />
        <Tooltip contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12 }} />
        <Bar dataKey="count" radius={[0, 4, 4, 0]}>
          {data.map((entry, index) => (
            <Cell key={entry.stage} fill={`hsl(${210 - index * 15}, 70%, ${55 + index * 4}%)`} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}
```

- [ ] **Step 2: Checar tipos**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros novos.

- [ ] **Step 3: Commit**

```bash
git add src/components/charts/LazyCampaignCharts.tsx
git commit -m "feat(forms): adiciona FormFunnelChart para o funil de conversão dos formulários"
```

---

### Task 6: Painel de analytics em `Forms.tsx` — visitas, envios, conversão %, funil

**Files:**
- Modify: `src/pages/Forms.tsx`

**Contexto:** Lido nesta sessão (arquivo completo). O melhor lugar é dentro do `FormResponsesModal` já existente (linha 448-640, aberto pelo botão de stats no `FormCard`) — ele já busca dados escopados por `org_id` e já tem uma "Stats bar". Vou adicionar uma nova seção de analytics logo abaixo da stats bar existente, com lazy-load do `FormFunnelChart` (só quando `form.layout === 'step'`, que é quando o funil por passo faz sentido).

- [ ] **Step 1: Importar o lazy chart e `lazy`/`Suspense`**

Em `src/pages/Forms.tsx`, no topo do arquivo (linha 1), trocar:

```typescript
import { useState, useRef, useEffect } from 'react'
```

por:

```typescript
import { useState, useRef, useEffect, lazy, Suspense } from 'react'
```

Após a linha 24 (`import type { DbCaptureForm, DbOrgMember, CaptureFormField } from '@/types/database'`), adicionar:

```typescript
const FormFunnelChart = lazy(() => import('@/components/charts/LazyCampaignCharts').then(m => ({ default: m.FormFunnelChart })))
```

- [ ] **Step 2: Buscar os eventos agregados dentro do `FormResponsesModal`**

Dentro de `FormResponsesModal` (linha 448-466), logo após a query `leads` existente, adicionar uma nova query para os eventos e o cálculo de conversão/funil:

```typescript
  interface FormEventRow { event_type: 'view' | 'step' | 'submit'; step_index: number | null }

  const { data: events = [] } = useQuery<FormEventRow[]>({
    queryKey: ['form-events', form.id, org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('form_events')
        .select('event_type, step_index')
        .eq('form_id', form.id)
        .eq('org_id', org!.id)
      return (data ?? []) as FormEventRow[]
    },
    enabled: !!org?.id,
  })

  const viewCount = events.filter(e => e.event_type === 'view').length
  const submitCount = events.filter(e => e.event_type === 'submit').length
  const conversionRate = viewCount > 0 ? Math.round((submitCount / viewCount) * 1000) / 10 : null

  // Funil por passo (só faz sentido pra forms em modo "step"): conta quantas
  // sessões alcançaram cada passo (step_index), decrescente por natureza.
  const funnelData = form.layout === 'step' && form.fields.length > 0
    ? [
        { stage: 'Início', count: viewCount },
        ...form.fields.map((f, i) => ({
          stage: f.label.length > 12 ? f.label.slice(0, 12) + '…' : f.label,
          count: events.filter(e => e.event_type === 'step' && e.step_index === i + 1).length,
        })),
      ]
    : []
```

- [ ] **Step 3: Renderizar o painel de analytics logo abaixo da "Stats bar" existente**

Localizar o bloco "Stats bar" (linha 512-531):

```typescript
        {/* Stats bar */}
        {!isLoading && leads.length > 0 && (
          <div className="flex items-center gap-4 px-6 py-3 bg-muted/30 border-b flex-shrink-0 text-xs">
            <div>
              <span className="font-bold text-base leading-none" style={{ color: form.theme_color }}>{leads.length}</span>
              <span className="text-muted-foreground ml-1">envios totais</span>
            </div>
            <div className="w-px h-4 bg-border" />
            <div className="text-muted-foreground">
              Último: {new Date(leads[0].created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })}
            </div>
            {leads.length > 1 && (
              <>
                <div className="w-px h-4 bg-border" />
                <div className="text-muted-foreground">
                  Primeiro: {new Date(leads[leads.length - 1].created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })}
                </div>
              </>
            )}
          </div>
        )}
```

Adicionar logo depois (ainda antes do bloco "Search", linha 534):

```typescript
        {/* Analytics de conversão */}
        {viewCount > 0 && (
          <div className="px-6 py-3 border-b flex-shrink-0 space-y-3">
            <div className="flex items-center gap-4 text-xs">
              <div>
                <span className="font-bold text-base leading-none">{viewCount.toLocaleString('pt-BR')}</span>
                <span className="text-muted-foreground ml-1">visitas</span>
              </div>
              <div className="w-px h-4 bg-border" />
              <div>
                <span className="font-bold text-base leading-none">{submitCount.toLocaleString('pt-BR')}</span>
                <span className="text-muted-foreground ml-1">envios</span>
              </div>
              <div className="w-px h-4 bg-border" />
              <div>
                <span className="font-bold text-base leading-none" style={{ color: form.theme_color }}>
                  {conversionRate !== null ? `${conversionRate}%` : '—'}
                </span>
                <span className="text-muted-foreground ml-1">conversão</span>
              </div>
            </div>
            {funnelData.length > 0 && (
              <Suspense fallback={<div className="h-40 flex items-center justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/40" /></div>}>
                <FormFunnelChart data={funnelData} />
              </Suspense>
            )}
          </div>
        )}
```

- [ ] **Step 4: Checar tipos**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros novos relacionados a `Forms.tsx`.

- [ ] **Step 5: Rodar o build de produção**

Run: `npm run build`
Expected: build conclui sem erros (o `lazy()` do `FormFunnelChart` não deve quebrar o code-splitting existente do `LazyCampaignCharts.tsx`).

- [ ] **Step 6: Commit**

```bash
git add src/pages/Forms.tsx
git commit -m "feat(forms): painel de analytics (visitas, envios, conversão, funil) no modal de respostas"
```

---

### Task 7: Deploy e verificação end-to-end (produção, org de teste)

**Files:** nenhum (só execução via SSH + Playwright + SQL).

**Pré-requisito:** Tasks 1-6 revisadas e commitadas. **Pedir confirmação explícita ao usuário antes de cada sub-etapa de deploy** (migration, Edge Functions, frontend) — não prosseguir sem ela.

- [ ] **Step 1: Aplicar a migration 287 em produção**

Via SSH (runbook em `Acessos/Servidor VPS.md`): enviar `supabase/migrations/287_form_events.sql` por SFTP e rodar:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres < /root/287_form_events.sql
```

Expected: `CREATE TABLE`, `CREATE INDEX` x2, `ALTER TABLE`, `CREATE POLICY` — sem erro.

- [ ] **Step 2: Deploy das Edge Functions**

Enviar `supabase/functions/track-form-event/index.ts` (novo) e `supabase/functions/submit-capture-form/index.ts` (alterado) por SFTP para `/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/<nome>/index.ts`, e o `config.toml` atualizado (se o runtime ler `verify_jwt` de lá — confirmar no runbook; caso o gateway leia `config.toml` só no build inicial, validar se é necessário redeploy do serviço `functions` via docker compose, que já é o próximo passo):

```bash
cd /etc/easypanel/projects/dizpara/supabase/code/supabase/code
docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions
```

Expected: `docker inspect dizpara_supabase-functions-1 --format "{{.State.Status}}"` retorna `running`.

- [ ] **Step 3: Deploy do frontend**

Push do branch para `main` (ou branch de trabalho + merge, conforme fluxo já usado nesta sessão) e clicar manualmente "Implantar" no serviço `dizpara-front` no Easypanel (autoDeploy está desligado).

- [ ] **Step 4: Verificação funcional — visitas e conversão**

Via Playwright, na org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`:
1. Abrir um formulário público em modo `step` (`/f/<slug-de-teste>`) — confirmar que 1 linha `event_type='view'` aparece em `form_events` (checar via SQL: `SELECT event_type, count(*) FROM form_events WHERE form_id = '<id>' GROUP BY event_type;`).
2. Avançar por 2-3 passos — confirmar `event_type='step'` com `step_index` crescente.
3. Enviar o formulário — confirmar `event_type='submit'` e que `capture_forms.submit_count` incrementou em exatamente 1.
4. Na tela de gestão (`Forms.tsx`), abrir o modal de respostas do formulário testado — confirmar que "visitas", "envios" e "conversão %" batem com os números acima, e que o funil por passo aparece com as barras decrescentes esperadas.

- [ ] **Step 5: Verificação do fix de robustez — `submit_count` não superconta em erro**

Revisar por inspeção de código (o caminho de erro de insert não é trivial de forçar via SQL puro sem tocar em produção): confirmar que `submitCounted` só vira `true` nos dois ramos de sucesso (insert OK ou dedup em lead existente) — nunca no ramo `if (leadErr)`. Complementar com o teste natural do Step 4, que já exercita o caminho de sucesso e confirma o incremento correto (+1 exato).

- [ ] **Step 6: Verificação estática final (baseline vs. depois)**

Run: `npx tsc -p tsconfig.app.json --noEmit && npm run build`
Run: `deno check --no-lock supabase/functions/track-form-event/index.ts supabase/functions/submit-capture-form/index.ts`
Expected: ambos sem erros.

---

## Riscos / atenção

- **`config.toml` pode não ser lido em runtime pelo gateway self-hosted** (ao contrário do Supabase Cloud, onde `supabase functions deploy` sincroniza o `verify_jwt` automaticamente). Se após o restart do container `functions` a chamada pública ao `submit-capture-form`/`track-form-event` continuar recebendo 401, o `verify_jwt` provavelmente precisa ser configurado via variável de ambiente/Kong direto no servidor — investigar no momento do deploy (Task 7, Step 2) e ajustar o runbook em `Acessos/Servidor VPS.md` se for o caso.
- **Dedup de `view` por `session_id`** na Edge Function usa uma janela de 5 min — se o usuário atualizar a página manualmente dentro desse tempo, a segunda visita real não conta. Aceitável para Fase 1 (evita inflar por remount/StrictMode, que é o problema mais comum); revisar se virar uma reclamação real.
- **`form_events` sem policy de INSERT** depende de `service_role` ter `BYPASSRLS` no Postgres do projeto (padrão em todo o restante do schema, ex. `increment_form_submit`) — confirmar que nenhuma mudança de infra alterou esse comportamento.
- **Honeypot no frontend nunca envia `_hp` ao backend** (`CaptureFormPublic.tsx` intercepta client-side em `doSubmit`, antes do fetch) — a unificação de resposta na Task 3 é uma correção de consistência de API (útil se outro cliente futuro chamar a função direto), mas não muda o comportamento visível hoje. Não expandir esse ponto nesta fase.

## Verificação (resumo)

Testar sempre na org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`, nunca disparar automação real pra terceiros. Por task: `deno check`/`tsc --noEmit`/`npm run build` conforme aplicável. Ao final (Task 7): deploy real + Playwright + SQL direto, comparando os números do funil na UI com as linhas em `form_events`.
