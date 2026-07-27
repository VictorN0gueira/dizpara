# Visibilidade do Cooldown Anti-ban Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tornar visível, em vários pontos da UI, quando um lead é/será pulado por já ter sido contatado hoje pela mesma instância de WhatsApp (regra anti-ban cross-campanha `lead_instance_contacted`) — sem mudar a regra em si.

**Architecture:** Uma RPC nova (`get_leads_contacted_today`) expõe a checagem, hoje bloqueada por RLS pro frontend. O composer usa essa RPC para avisar antes de disparar; `send-whatsapp` passa a devolver quantos recipients foram pulados na resposta; o toast de disparo e um novo card na tela da campanha consomem essa informação.

**Tech Stack:** PostgreSQL (SECURITY DEFINER function), Deno Edge Function (`send-whatsapp`), React + TanStack Query, Vitest.

---

## Contexto para quem for implementar

Ler a spec completa primeiro: [docs/superpowers/specs/2026-07-27-cooldown-visibility-design.md](../specs/2026-07-27-cooldown-visibility-design.md).

Resumo do que já existe e não muda:
- `lead_instance_contacted(lead_id, instance_id, contact_date)` — PK composta, RLS `authenticated_deny` (só `service_role` lê/escreve). Criada na migration [206_campaign_concurrency_fixes.sql](../../../supabase/migrations/206_campaign_concurrency_fixes.sql).
- `send-whatsapp/index.ts` já marca recipients como `status='pulado'`, `error_kind='deduped_today'` quando bloqueados — em DOIS lugares (modo multi-instância e modo legado), ambos vistos abaixo.
- `recipientErrorMeta.tsx` já tem uma entrada `deduped_today` completa (label, ícone `CalendarX`, tom `amber`, texto de ajuda) — não precisa criar nada ali.
- `campaign_error_breakdown` (RPC) **nunca** inclui `status='pulado'` — só conta `'falhou'`. Por isso o card de erros da campanha nunca mostra isso hoje.
- No composer (`CampaignCreateModal.tsx`), os 3 modos de seleção relevantes (`leads`, `smart_list`, `groups`) todos terminam escrevendo em `selectedLeads: Set<string>` — confirmado lendo o código (`resolveSmartList` e `toggleGroup` chamam `setSelectedLeads`). O modo `whatsapp_groups` fica de fora (grupo nunca é lead, essa regra não aplica).

## Global Constraints

- Nunca mostrar contagem regressiva de horas/minutos pro cooldown — a regra é por dia-calendário (`contact_date`), não 24h corridas. O texto certo é sempre "disponível a partir de amanhã" (ou a data, se aplicável).
- Não mudar a regra de dedup em si (nenhuma query/UPDATE em `lead_instance_contacted` muda de comportamento) — só visibilidade.
- Banner/toast/card precisam ser visualmente claros (o usuário pediu isso explicitamente) — usar os padrões de alerta `amber` já estabelecidos no arquivo (ex.: banner de aquecimento em `CampaignCreateModal.tsx`), não texto discreto.

---

### Task 1: Migration — RPC `get_leads_contacted_today`

**Files:**
- Create: `supabase/migrations/309_leads_contacted_today_rpc.sql`

- [ ] **Step 1: Escrever a migration**

```sql
-- =============================================================================
-- Migration 309: RPC get_leads_contacted_today
--
-- Suporte à feature "visibilidade do cooldown anti-ban" (ver spec em
-- docs/superpowers/specs/2026-07-27-cooldown-visibility-design.md).
-- lead_instance_contacted tem RLS authenticated_deny (migration 206) — o
-- frontend não pode ler direto. Esta RPC SECURITY DEFINER expõe só o
-- necessário: quais destes leads já foram contatados HOJE por esta
-- instância, escopada pela org do usuário via join em whatsapp_instances
-- (mesmo padrão de campaign_interactive_summary, migration 308).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.get_leads_contacted_today(
  p_lead_ids uuid[],
  p_instance_id uuid
)
RETURNS TABLE(lead_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT lic.lead_id
  FROM public.lead_instance_contacted lic
  JOIN public.whatsapp_instances wi ON wi.id = lic.instance_id
  WHERE lic.instance_id = p_instance_id
    AND lic.contact_date = CURRENT_DATE
    AND lic.lead_id = ANY(p_lead_ids)
    AND wi.org_id = public.my_org_id();
$$;

REVOKE ALL ON FUNCTION public.get_leads_contacted_today(uuid[], uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_leads_contacted_today(uuid[], uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
```

- [ ] **Step 2: Commit**

```bash
git add supabase/migrations/309_leads_contacted_today_rpc.sql
git commit -m "feat(db): RPC get_leads_contacted_today para visibilidade do cooldown anti-ban"
```

Esta migration só é aplicada em produção no deploy final (mesmo padrão das anteriores nesta sessão — via `psql` por SSH, não há CLI/pipeline neste projeto self-hosted).

---

### Task 2: Tipagem da RPC no frontend

**Files:**
- Modify: `src/types/database.ts:1023` (logo depois de `campaign_button_breakdown`)

- [ ] **Step 1: Adicionar a entrada no map `Functions`**

Localizar este trecho (dentro do bloco `Functions: { ... }`):

```typescript
      campaign_button_breakdown: FnDef<{ p_campaign_id: string }, { button_label: string; declared_intent: string | null; count: number }[]>
```

E adicionar imediatamente depois:

```typescript
      campaign_button_breakdown: FnDef<{ p_campaign_id: string }, { button_label: string; declared_intent: string | null; count: number }[]>
      get_leads_contacted_today: FnDef<{ p_lead_ids: string[]; p_instance_id: string }, { lead_id: string }[]>
```

- [ ] **Step 2: Verificar que compila**

Run: `npx tsc -b --noEmit`
Expected: sem erros novos.

- [ ] **Step 3: Commit**

```bash
git add src/types/database.ts
git commit -m "feat(types): tipagem da RPC get_leads_contacted_today"
```

---

### Task 3: Helper `fetchLeadsContactedToday` + teste

**Files:**
- Create: `src/lib/leadsContactedToday.ts`
- Create: `src/lib/__tests__/leadsContactedToday.test.ts`

- [ ] **Step 1: Escrever o teste (falha primeiro)**

```typescript
// src/lib/__tests__/leadsContactedToday.test.ts
import { describe, it, expect, vi } from 'vitest'
import { fetchLeadsContactedToday } from '../leadsContactedToday'

describe('fetchLeadsContactedToday', () => {
  it('retorna um Set com os lead_ids encontrados', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [{ lead_id: 'lead-1' }, { lead_id: 'lead-2' }],
      error: null,
    })
    const fakeClient = { rpc } as unknown as Parameters<typeof fetchLeadsContactedToday>[0]

    const result = await fetchLeadsContactedToday(fakeClient, ['lead-1', 'lead-2', 'lead-3'], 'inst-1')

    expect(result).toEqual(new Set(['lead-1', 'lead-2']))
    expect(rpc).toHaveBeenCalledWith('get_leads_contacted_today', {
      p_lead_ids: ['lead-1', 'lead-2', 'lead-3'],
      p_instance_id: 'inst-1',
    })
  })

  it('retorna Set vazio sem chamar a RPC quando leadIds está vazio', async () => {
    const rpc = vi.fn()
    const fakeClient = { rpc } as unknown as Parameters<typeof fetchLeadsContactedToday>[0]

    const result = await fetchLeadsContactedToday(fakeClient, [], 'inst-1')

    expect(result).toEqual(new Set())
    expect(rpc).not.toHaveBeenCalled()
  })

  it('propaga o erro da RPC', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: new Error('falhou') })
    const fakeClient = { rpc } as unknown as Parameters<typeof fetchLeadsContactedToday>[0]

    await expect(fetchLeadsContactedToday(fakeClient, ['lead-1'], 'inst-1')).rejects.toThrow('falhou')
  })
})
```

- [ ] **Step 2: Rodar e confirmar que falha**

Run: `npx vitest run src/lib/__tests__/leadsContactedToday.test.ts`
Expected: FAIL — `Cannot find module '../leadsContactedToday'`

- [ ] **Step 3: Implementar**

```typescript
// src/lib/leadsContactedToday.ts
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'

/**
 * Consulta quais destes leads já foram contatados HOJE pela instância
 * informada (cooldown anti-ban cross-campanha, lead_instance_contacted).
 * A tabela tem RLS authenticated_deny — a checagem passa pela RPC
 * get_leads_contacted_today (SECURITY DEFINER, escopada pela org).
 */
export async function fetchLeadsContactedToday(
  supabase: SupabaseClient<Database>,
  leadIds: string[],
  instanceId: string,
): Promise<Set<string>> {
  if (leadIds.length === 0) return new Set()

  const { data, error } = await supabase.rpc('get_leads_contacted_today', {
    p_lead_ids: leadIds,
    p_instance_id: instanceId,
  })
  if (error) throw error

  return new Set((data ?? []).map(row => row.lead_id))
}
```

- [ ] **Step 4: Rodar e confirmar que passa**

Run: `npx vitest run src/lib/__tests__/leadsContactedToday.test.ts`
Expected: PASS — 3/3 testes.

- [ ] **Step 5: Commit**

```bash
git add src/lib/leadsContactedToday.ts src/lib/__tests__/leadsContactedToday.test.ts
git commit -m "feat(campaigns): helper fetchLeadsContactedToday para checar cooldown anti-ban"
```

---

### Task 4: `send-whatsapp` — devolver contagem de pulados (modo multi-instância)

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts:800` (declaração) e `:966-987` (incremento) e `:1500` (retorno)

- [ ] **Step 1: Declarar o contador junto de `totalSentMulti`**

Localizar (linha 800):

```typescript
    let totalSentMulti = 0
```

Substituir por:

```typescript
    let totalSentMulti = 0
    let totalDedupedMulti = 0
```

- [ ] **Step 2: Incrementar quando recipients são pulados por cooldown**

Localizar este bloco (linhas 966-981):

```typescript
        if (contactedSet.size > 0) {
          const skipIds = claimedWithLeads
            .filter(r => r.lead_id !== null && contactedSet.has(r.lead_id))
            .map(r => r.id)

          if (skipIds.length > 0) {
            await supabase.from('campaign_recipients')
              .update({
                status: 'pulado',
                error_msg: step_id
                  ? 'Lead já contatado hoje nesta instância (deduplicação cross-campanha).'
                  : 'Lead já contatado hoje por outra instância da empresa (cooldown global anti-ban).',
                error_kind: 'deduped_today',
              })
              .in('id', skipIds)
          }
```

Substituir por (adiciona só a linha do contador dentro do `if (skipIds.length > 0)`):

```typescript
        if (contactedSet.size > 0) {
          const skipIds = claimedWithLeads
            .filter(r => r.lead_id !== null && contactedSet.has(r.lead_id))
            .map(r => r.id)

          if (skipIds.length > 0) {
            await supabase.from('campaign_recipients')
              .update({
                status: 'pulado',
                error_msg: step_id
                  ? 'Lead já contatado hoje nesta instância (deduplicação cross-campanha).'
                  : 'Lead já contatado hoje por outra instância da empresa (cooldown global anti-ban).',
                error_kind: 'deduped_today',
              })
              .in('id', skipIds)
            totalDedupedMulti += skipIds.length
          }
```

- [ ] **Step 3: Incluir no retorno final do modo multi-instância**

Localizar (linha 1500):

```typescript
    return new Response(JSON.stringify({ sent: totalSentMulti, multi_instance: true }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
```

Substituir por:

```typescript
    return new Response(JSON.stringify({ sent: totalSentMulti, deduped: totalDedupedMulti, multi_instance: true }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
```

- [ ] **Step 4: Verificar que o Deno type-checker não regride**

Run: `deno check supabase/functions/send-whatsapp/index.ts 2>&1 | tail -20`
Expected: mesma contagem de erros pré-existentes de antes da mudança (nenhum erro novo). Se quiser confirmar o baseline exato, `git stash` o arquivo, rodar `deno check` antes, `git stash pop`, comparar.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(whatsapp): send-whatsapp devolve contagem de pulados por cooldown (modo multi-instância)"
```

---

### Task 5: `send-whatsapp` — devolver contagem de pulados (modo legado)

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts:1537` (declaração antes do bloco) e `:1561-1571` (incremento) e `:2347` (retorno)

- [ ] **Step 1: Declarar o contador antes do bloco de dedup legado**

Localizar (linha 1537):

```typescript
  if (legacyInstanceId && legacyClaimedWithLeads.length > 0) {
```

Substituir por (adiciona a declaração imediatamente antes, mesma indentação de `let sent = 0` mais abaixo no arquivo):

```typescript
  let totalDedupedLegacy = 0
  if (legacyInstanceId && legacyClaimedWithLeads.length > 0) {
```

- [ ] **Step 2: Incrementar quando recipients são pulados por cooldown**

Localizar este bloco (linhas 1561-1571):

```typescript
      if (skipIdsLegacy.length > 0) {
        await supabase.from('campaign_recipients')
          .update({
            status: 'pulado',
            error_msg: step_id
              ? 'Lead já contatado hoje nesta instância (deduplicação cross-campanha).'
              : 'Lead já contatado hoje por outra instância da empresa (cooldown global anti-ban).',
            error_kind: 'deduped_today',
          })
          .in('id', skipIdsLegacy)
```

Substituir por:

```typescript
      if (skipIdsLegacy.length > 0) {
        await supabase.from('campaign_recipients')
          .update({
            status: 'pulado',
            error_msg: step_id
              ? 'Lead já contatado hoje nesta instância (deduplicação cross-campanha).'
              : 'Lead já contatado hoje por outra instância da empresa (cooldown global anti-ban).',
            error_kind: 'deduped_today',
          })
          .in('id', skipIdsLegacy)
        totalDedupedLegacy += skipIdsLegacy.length
```

- [ ] **Step 3: Incluir no retorno final do modo legado**

Localizar (linha 2347):

```typescript
  return new Response(JSON.stringify({ sent, failed, remaining: pendingCount ?? 0 }), {
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
```

Substituir por:

```typescript
  return new Response(JSON.stringify({ sent, failed, deduped: totalDedupedLegacy, remaining: pendingCount ?? 0 }), {
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
```

- [ ] **Step 4: Verificar que o Deno type-checker não regride**

Run: `deno check supabase/functions/send-whatsapp/index.ts 2>&1 | tail -20`
Expected: mesma contagem de erros pré-existentes (nenhum erro novo).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(whatsapp): send-whatsapp devolve contagem de pulados por cooldown (modo legado)"
```

---

### Task 6: Composer — aviso antes de disparar

**Files:**
- Modify: `src/components/features/campaigns/CampaignCreateModal.tsx`

- [ ] **Step 1: Importar o helper**

Localizar o bloco de imports que já tem (linha 69):

```typescript
import { evaluateInteractiveGate, campaignTypeAllowsInteractive } from '@/lib/interactiveGate'
```

Adicionar imediatamente depois:

```typescript
import { fetchLeadsContactedToday } from '@/lib/leadsContactedToday'
```

- [ ] **Step 2: Adicionar o debounce + a query, perto de onde `selectedInstance` é resolvido**

Localizar (linha ~400):

```typescript
  const selectedInstance = whatsappInstances?.find(i => i.id === _selectedInstanceId) ?? null
```

Adicionar imediatamente depois:

```typescript
  const selectedInstance = whatsappInstances?.find(i => i.id === _selectedInstanceId) ?? null

  // Visibilidade do cooldown anti-ban (lead_instance_contacted) — os 3 modos
  // de seleção relevantes (leads/smart_list/groups) convergem pro mesmo
  // estado `selectedLeads`; whatsapp_groups fica de fora (grupo não é lead,
  // essa regra não se aplica). Debounce de 400ms pra não disparar uma RPC a
  // cada clique enquanto o usuário monta a seleção.
  const [debouncedLeadIds, setDebouncedLeadIds] = useState<string[]>([])
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedLeadIds(recipientMode === 'whatsapp_groups' ? [] : Array.from(selectedLeads))
    }, 400)
    return () => clearTimeout(timer)
  }, [selectedLeads, recipientMode])

  const { data: contactedTodaySet } = useQuery({
    queryKey: ['leads-contacted-today', selectedInstance?.id, debouncedLeadIds],
    queryFn: () => fetchLeadsContactedToday(supabase, debouncedLeadIds, selectedInstance!.id),
    enabled: channel === 'whatsapp' && !!selectedInstance?.id && debouncedLeadIds.length > 0,
  })
  const contactedTodayCount = contactedTodaySet?.size ?? 0
```

`useEffect` já está importado no topo do arquivo (`import { useRef, useState, useEffect, useMemo } from 'react'`, linha 1) — nenhuma mudança de import necessária para isso.

- [ ] **Step 3: Renderizar o banner**

Localizar o fim do bloco "Fase 8.6" (fecha em `})()}` — grep por `Remover da seleção` acha o local exato) e o início do bloco seguinte:

```typescript
                  {/* Contador de grupos de WhatsApp selecionados */}
                  {recipientMode === 'whatsapp_groups' && selectedWaGroups.size > 0 && (
```

Adicionar um novo bloco IMEDIATAMENTE ANTES de `{/* Contador de grupos de WhatsApp selecionados */}`:

```typescript
                  {/* Visibilidade do cooldown anti-ban — avisa ANTES de disparar
                      quando leads selecionados já foram contatados hoje pela
                      mesma instância (qualquer campanha). Nunca mostra
                      contagem de horas — a regra é por dia-calendário. */}
                  {contactedTodayCount > 0 && (
                    <div className="flex items-start gap-2 px-3 py-2 bg-amber-50 dark:bg-amber-950/20 border border-amber-300/70 dark:border-amber-800/50 rounded-xl text-xs text-amber-700 dark:text-amber-400">
                      <Warning size={14} className="mt-0.5 shrink-0" />
                      <span>
                        <strong>{contactedTodayCount}</strong> de {selectedLeads.size} leads selecionados já {contactedTodayCount > 1 ? 'foram' : 'foi'} contatado{contactedTodayCount > 1 ? 's' : ''} hoje via "{selectedInstance?.instance_name}" —
                        {contactedTodayCount > 1 ? ' serão pulados' : ' será pulado'} automaticamente se você disparar agora. Fica{contactedTodayCount > 1 ? 'm' : ''} disponíve{contactedTodayCount > 1 ? 'is' : 'l'} novamente a partir de amanhã.
                      </span>
                    </div>
                  )}

                  {/* Contador de grupos de WhatsApp selecionados */}
                  {recipientMode === 'whatsapp_groups' && selectedWaGroups.size > 0 && (
```

`Warning` já está importado no arquivo (usado nas linhas 2554 e 2586, antes desta mudança).

- [ ] **Step 4: Verificar tipos e lint**

Run: `npx tsc -b --noEmit && npm run lint`
Expected: sem erros novos.

- [ ] **Step 5: Commit**

```bash
git add src/components/features/campaigns/CampaignCreateModal.tsx
git commit -m "feat(campaigns): avisa no composer quando leads selecionados já foram contatados hoje"
```

---

### Task 7: Toast diferenciado no resultado do disparo

**Files:**
- Modify: `src/pages/CampaignDetail.tsx` (dentro de `dispatchMutation`, bloco `.then(async res => {...})`)

**Importante:** `onSuccess` da mutation dispara ANTES da resposta do `fetch` chegar (é fire-and-forget de propósito — ver comentário já existente no arquivo). A contagem de `deduped` só está disponível dentro do `.then(async res => {...})`, não em `onSuccess`.

- [ ] **Step 1: Ler o corpo da resposta também no caminho de sucesso**

Localizar este bloco (dentro de `mutationFn`):

```typescript
      fetch(`${supabaseUrl}/functions/v1/${fn}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ campaign_id: id }),
      }).then(async res => {
        if (!res.ok) {
          console.error(`[CampaignDetail] disparo falhou (${res.status})`)
          const body = await res.json().catch(() => null) as { error?: string; limit?: number } | null
          const msg = body?.error === 'whatsapp_campaign_quota_exceeded'
            ? `Você atingiu o limite de ${body.limit} campanhas de WhatsApp deste ciclo. Faça upgrade de plano em Configurações → Cobrança para disparar mais.`
            : `Falha ao disparar a campanha (erro ${res.status}). Verifique a conexão de envio.`
          toast.error(msg)
          qc.invalidateQueries({ queryKey: ['campaign', id] })
        }
      }).catch(() => {
        toast.error('Não foi possível iniciar o disparo — verifique sua conexão.')
        qc.invalidateQueries({ queryKey: ['campaign', id] })
      })
```

Substituir por (adiciona o `else` com a leitura de `deduped`):

```typescript
      fetch(`${supabaseUrl}/functions/v1/${fn}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ campaign_id: id }),
      }).then(async res => {
        if (!res.ok) {
          console.error(`[CampaignDetail] disparo falhou (${res.status})`)
          const body = await res.json().catch(() => null) as { error?: string; limit?: number } | null
          const msg = body?.error === 'whatsapp_campaign_quota_exceeded'
            ? `Você atingiu o limite de ${body.limit} campanhas de WhatsApp deste ciclo. Faça upgrade de plano em Configurações → Cobrança para disparar mais.`
            : `Falha ao disparar a campanha (erro ${res.status}). Verifique a conexão de envio.`
          toast.error(msg)
          qc.invalidateQueries({ queryKey: ['campaign', id] })
        } else {
          // Visibilidade do cooldown anti-ban: `deduped` reflete só o que
          // ESTE disparo processou agora — campanhas grandes rodam em
          // lotes, então este número pode não ser o total final. O card de
          // "pulados por cooldown" na tela da campanha é a fonte completa.
          const body = await res.json().catch(() => null) as { deduped?: number } | null
          if (body?.deduped && body.deduped > 0) {
            toast.warning(
              `Campanha disparada — mas ${body.deduped} lead${body.deduped > 1 ? 's' : ''} já ${body.deduped > 1 ? 'tinham' : 'tinha'} sido contatado${body.deduped > 1 ? 's' : ''} hoje e ${body.deduped > 1 ? 'foram pulados' : 'foi pulado'}. Veja detalhes na campanha.`,
              { duration: 6000 },
            )
          }
          qc.invalidateQueries({ queryKey: ['campaign-recipients', id] })
        }
      }).catch(() => {
        toast.error('Não foi possível iniciar o disparo — verifique sua conexão.')
        qc.invalidateQueries({ queryKey: ['campaign', id] })
      })
```

- [ ] **Step 2: Não duplicar o toast de sucesso**

Confirmar que `onSuccess: () => { toast.success('Campanha disparada!') ... }` continua exatamente como está — ele já dispara o toast verde padrão de forma otimista. O novo toast de warning (quando há `deduped > 0`) aparece DEPOIS, como um segundo toast complementar (não substitui o primeiro) — é aceitável mostrar os dois, já que chegam em momentos diferentes (otimista vs. resposta real).

- [ ] **Step 3: Verificar tipos**

Run: `npx tsc -b --noEmit`
Expected: sem erros novos.

- [ ] **Step 4: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(campaigns): toast avisa quando leads foram pulados por cooldown no disparo"
```

---

### Task 8: Card "pulados por cooldown" na tela da campanha

**Files:**
- Modify: `src/pages/CampaignDetail.tsx`

- [ ] **Step 1: Importar o ícone `CalendarX`**

Localizar o bloco de import de ícones (linhas 4-38, termina em `} from '@phosphor-icons/react'`). Adicionar `CalendarX` à lista — por exemplo, depois de `ChatsCircle,` (linha 37):

```typescript
  ChatsCircle,
  CalendarX,
} from '@phosphor-icons/react'
```

- [ ] **Step 2: Calcular a lista de recipients pulados**

Localizar (perto de `hasGroupRecipients`, linha ~179):

```typescript
  const hasGroupRecipients = (recipients ?? []).some(r => r.recipient_type === 'wa_group')
```

Adicionar depois:

```typescript
  const hasGroupRecipients = (recipients ?? []).some(r => r.recipient_type === 'wa_group')
  // Visibilidade do cooldown anti-ban — 'pulado' nunca aparece em
  // campaign_error_breakdown (que só conta 'falhou'), por isso precisa de
  // um card próprio pra não ficar invisível.
  const puladosPorCooldown = (recipients ?? []).filter(r => r.status === 'pulado' && r.error_kind === 'deduped_today')
  const [showPuladosDetail, setShowPuladosDetail] = useState(false)
```

- [ ] **Step 3: Renderizar o card**

Localizar (linhas ~1125-1149, o card de "Cliques por botão"):

```typescript
      {buttonBreakdown && buttonBreakdown.length > 0 && (
        <div className="bg-card border rounded-xl p-4 space-y-2">
          <div className="flex items-center gap-2">
            <CursorClick size={14} className="text-purple-500" />
            <h3 className="text-sm font-semibold">Cliques por botão</h3>
          </div>
          <div className="flex flex-wrap gap-2">
            {buttonBreakdown.map(row => (
              <span
                key={`${row.button_label}-${row.declared_intent ?? 'none'}`}
                className="inline-flex items-center gap-1.5 text-xs bg-muted rounded-full px-3 py-1"
              >
                <span className="font-medium">{row.button_label}</span>
                <span className="text-muted-foreground">{row.count}</span>
                {row.declared_intent && (
                  <span className="text-[10px] text-purple-600 dark:text-purple-400">· {row.declared_intent}</span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}

      <CampaignSummaryCard
```

Adicionar o novo card IMEDIATAMENTE ANTES de `<CampaignSummaryCard`:

```typescript
      {buttonBreakdown && buttonBreakdown.length > 0 && (
        <div className="bg-card border rounded-xl p-4 space-y-2">
          <div className="flex items-center gap-2">
            <CursorClick size={14} className="text-purple-500" />
            <h3 className="text-sm font-semibold">Cliques por botão</h3>
          </div>
          <div className="flex flex-wrap gap-2">
            {buttonBreakdown.map(row => (
              <span
                key={`${row.button_label}-${row.declared_intent ?? 'none'}`}
                className="inline-flex items-center gap-1.5 text-xs bg-muted rounded-full px-3 py-1"
              >
                <span className="font-medium">{row.button_label}</span>
                <span className="text-muted-foreground">{row.count}</span>
                {row.declared_intent && (
                  <span className="text-[10px] text-purple-600 dark:text-purple-400">· {row.declared_intent}</span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Visibilidade do cooldown anti-ban — nunca some silenciosamente: se
          houve pulado por já-contatado-hoje, o card aparece sempre, mesmo
          fora do card de erros (que não conta isso). */}
      {puladosPorCooldown.length > 0 && (
        <div className="bg-card border rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CalendarX size={14} className="text-amber-500" />
              <h3 className="text-sm font-semibold">
                {puladosPorCooldown.length} pulado{puladosPorCooldown.length > 1 ? 's' : ''} por cooldown
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setShowPuladosDetail(v => !v)}
              className="text-[11px] font-medium text-brand-blue hover:underline"
            >
              {showPuladosDetail ? 'Esconder' : 'Ver quem'}
            </button>
          </div>
          <p className="text-xs text-muted-foreground">
            Já {puladosPorCooldown.length > 1 ? 'foram' : 'foi'} contatado{puladosPorCooldown.length > 1 ? 's' : ''} hoje por outra campanha via a mesma instância de WhatsApp — regra anti-ban, não é falha de envio.
          </p>
          {showPuladosDetail && (
            <div className="divide-y divide-border/60 pt-1">
              {puladosPorCooldown.map(r => (
                <div key={r.id} className="flex items-center justify-between py-1.5 text-xs">
                  <span className="font-medium truncate">{r.leads?.name ?? 'Lead removido'}</span>
                  <span className="text-muted-foreground flex-shrink-0 ml-2">Disponível a partir de amanhã</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <CampaignSummaryCard
```

- [ ] **Step 4: Verificar tipos e lint**

Run: `npx tsc -b --noEmit && npm run lint`
Expected: sem erros novos.

- [ ] **Step 5: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(campaigns): card visível de recipients pulados por cooldown anti-ban"
```

---

### Task 9: Verificação final e deploy

- [ ] **Step 1: Suite completa**

Run: `npx tsc -b --noEmit && npm run lint && npm run test`
Expected: 0 erros de tipo, lint limpo (mesma contagem de warnings pré-existente), todos os testes passando (incluindo os 3 novos de `leadsContactedToday.test.ts`).

- [ ] **Step 2: `deno check` no arquivo tocado**

Run: `deno check supabase/functions/send-whatsapp/index.ts 2>&1 | tail -20`
Expected: mesma contagem de erros pré-existentes do baseline (nenhum novo).

- [ ] **Step 3: Deploy da migration 309**

Aplicar via `psql` por SSH no container do Postgres, mesmo runbook usado nesta sessão (ver `Acessos/Servidor VPS.md`, gitignored). Confirmar com uma chamada real: `SELECT * FROM get_leads_contacted_today(ARRAY['<algum-lead-id>']::uuid[], '<instance-id>'::uuid);`.

- [ ] **Step 4: Deploy do `send-whatsapp`**

SFTP + `cp` pro volume real + `docker compose restart functions`, mesmo padrão usado nesta sessão pros fixes de `interactive-build.ts`/`interactive-fallback.ts`.

- [ ] **Step 5: Deploy do frontend**

Push pro `main`, disparar via `deploymentUrl` do serviço `dizpara-front` no Easypanel (mesmo mecanismo usado nesta sessão — a mutation tRPC `deployService` não funciona, a `deploymentUrl` sim).

- [ ] **Step 6: Smoke test manual**

Contra um lead de teste real (ex.: o mesmo "Victor Nogueira" já usado nesta sessão):
1. Disparar uma campanha pra ele.
2. No mesmo dia, montar uma 2ª campanha selecionando o mesmo lead e a mesma instância — confirmar que o banner amber aparece no composer ANTES de disparar.
3. Disparar essa 2ª campanha mesmo assim — confirmar o toast de warning mencionando quantos foram pulados.
4. Abrir a tela da campanha — confirmar que o card "N pulados por cooldown" aparece, com "Ver quem" mostrando o lead e "Disponível a partir de amanhã".
