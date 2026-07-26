# Sinais e enriquecimento no Radar de Oportunidades — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trazer para o Radar de Oportunidades os mesmos sinais de qualidade (CNPJ, e-mail estimado, WhatsApp válido) e as 4 ações de enriquecimento (Buscar e-mails, Descobrir CNPJ, Enriquecer CNPJ, Validar WhatsApp) que hoje só existem em `Leads.tsx`, sem duplicar a lógica.

**Architecture:** As 4 ações são extraídas de `Leads.tsx` para um hook compartilhado (`useLeadEnrichmentActions`), e o modal de e-mail ambíguo vira um componente compartilhado (`AmbiguousEmailPickerDialog`). `Leads.tsx` é refatorado para consumir os dois (comportamento idêntico). `Radar.tsx` expande sua query pra buscar as colunas que faltam, renderiza o componente já existente `LeadQualitySignals` (nenhuma criação de badge nova) e usa o hook para os 4 botões. Nenhuma mudança de schema/RPC.

**Tech Stack:** React + TypeScript (Vite), TanStack Query, Supabase JS client.

**Global Constraints:**
- Comportamento observável de `Leads.tsx` deve ficar **idêntico** após a refatoração — mesmos textos de toast, mesmo rate limit (10/min CNPJ = 6.5s de delay, batch 100 WhatsApp), mesmo throttle RDAP (600ms).
- Nenhuma mudança em `radar_accept_opportunity`, `src/lib/rdap.ts`, `src/lib/invalidate.ts`, `src/lib/supabase.ts` ou qualquer migration.
- `LeadQualitySignals` (`src/components/features/leads/LeadQualitySignals.tsx`) não é modificado — só consumido pelo Radar.
- Enriquecimento no Radar só aparece quando há seleção ativa (`selected.size > 0`) — diferente de "Aceitar"/"Recusar", que já têm fallback pra "todos os filtrados". Rodar CNPJ/WhatsApp em até 200 itens sem confirmação explícita de seleção seria surpreendente (rate limit de CNPJ sozinho levaria 20+ minutos pra 200 itens).

---

### Task 1: Hook compartilhado `useLeadEnrichmentActions`

**Files:**
- Create: `src/hooks/useLeadEnrichmentActions.ts`

- [ ] **Step 1: Escrever o hook completo**

```ts
// src/hooks/useLeadEnrichmentActions.ts
import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { rdapLookup, pickAutoApply, isDotBrDomain, type FoundEmail } from '@/lib/rdap'
import { toast } from 'sonner'

// Extraído de Leads.tsx (Fase 4.1 do plano de melhorias) para ser reusado
// também pelo Radar de Oportunidades — mesma lógica, mesmo rate limit, sem
// duplicação (a duplicação de lógica já causou bugs reais neste projeto:
// filtro de export 3x, podeContatar, cota de IA).
export interface EnrichableLead {
  id: string
  name: string
  email: string | null
  cnpj: string | null
  phone: string | null
  website: string | null
}

export interface AmbiguousEmailItem {
  lead: EnrichableLead
  candidates: FoundEmail[]
  chosen: string | null
}

interface UseLeadEnrichmentActionsArgs {
  /** Leads/oportunidades atualmente carregados (a ação só opera sobre quem está aqui E selecionado). */
  leads: EnrichableLead[]
  selected: Set<string>
  /** Id da instância de WhatsApp conectada da org, ou null se nenhuma. */
  connectedWaInstanceId: string | null
  /** Chamado após buscar e-mails, descobrir CNPJ, validar WhatsApp, ou aplicar picks ambíguos. */
  onEnriched: () => void
  /** Chamado especificamente após "Enriquecer CNPJ" (além de onEnriched) — em Leads.tsx isso também invalida smart lists. */
  onCnpjEnriched: () => void
}

export function useLeadEnrichmentActions({
  leads, selected, connectedWaInstanceId, onEnriched, onCnpjEnriched,
}: UseLeadEnrichmentActionsArgs) {
  // "Buscar e-mails" — grátis (RDAP direto do navegador, sem custo de IA).
  // Reusa pickAutoApply — quando ambíguo (2+ candidatos), a ambiguidade vira
  // uma escolha manual (fila) em vez de descarte silencioso.
  const [findingEmails, setFindingEmails] = useState(false)
  const [ambiguousEmailQueue, setAmbiguousEmailQueue] = useState<AmbiguousEmailItem[]>([])

  async function bulkFindEmails() {
    const targets = leads.filter(l => selected.has(l.id) && !l.email && isDotBrDomain(l.website))
    if (targets.length === 0) {
      toast.info('Nenhum selecionado sem e-mail com site .br.')
      return
    }
    setFindingEmails(true)
    const ambiguous: AmbiguousEmailItem[] = []
    let applied = 0
    try {
      for (const lead of targets) {
        const result = await rdapLookup(lead.website ?? '')
        if (!result.supported || result.emails.length === 0) {
          await new Promise(r => setTimeout(r, 600))
          continue
        }
        const pick = pickAutoApply(result.emails)
        if (pick) {
          const { error } = await supabase.from('leads').update({ email: pick.address, email_source: 'rdap' }).eq('id', lead.id).is('email', null)
          if (!error) applied++
        } else {
          ambiguous.push({ lead, candidates: result.emails, chosen: null })
        }
        // Mesmo throttle de useAutoEnrichLeadData.ts — educado com o registro.br.
        await new Promise(r => setTimeout(r, 600))
      }
    } finally {
      setFindingEmails(false)
    }
    if (applied > 0) onEnriched()
    if (ambiguous.length > 0) setAmbiguousEmailQueue(ambiguous)
    toast.success(
      `${applied} e-mail${applied !== 1 ? 's' : ''} aplicado${applied !== 1 ? 's' : ''} automaticamente` +
      (ambiguous.length > 0 ? `, ${ambiguous.length} aguardando sua escolha.` : '.'),
    )
  }

  // "Descobrir CNPJ" — grátis via RDAP (mesma fonte do e-mail). Sem
  // ambiguidade — um domínio tem no máximo um titular — então aplica direto.
  const [findingCnpjRdap, setFindingCnpjRdap] = useState(false)

  async function bulkFindCnpj() {
    const targets = leads.filter(l => selected.has(l.id) && !l.cnpj && isDotBrDomain(l.website))
    if (targets.length === 0) {
      toast.info('Nenhum selecionado sem CNPJ com site .br.')
      return
    }
    setFindingCnpjRdap(true)
    let applied = 0
    try {
      for (const lead of targets) {
        const result = await rdapLookup(lead.website ?? '')
        if (result.supported && result.cnpj) {
          const { error } = await supabase.from('leads').update({ cnpj: result.cnpj }).eq('id', lead.id).is('cnpj', null)
          if (!error) applied++
        }
        await new Promise(r => setTimeout(r, 600))
      }
    } finally {
      setFindingCnpjRdap(false)
    }
    if (applied > 0) onEnriched()
    toast.success(`${applied} CNPJ${applied !== 1 ? 's' : ''} descoberto${applied !== 1 ? 's' : ''} via RDAP (grátis).`)
  }

  // "Enriquecer CNPJ" — API paga com rate limit real de 10/min POR ORG
  // (enrich-lead-cnpj/index.ts, RPC check_rate_limit) — ~6s por lead. Fila
  // sequencial com esse intervalo, não um loop sem espera.
  const CNPJ_RATE_LIMIT_DELAY_MS = 6_500
  const [cnpjProgress, setCnpjProgress] = useState<{ done: number; total: number } | null>(null)

  async function bulkEnrichCnpj() {
    const targets = leads.filter(l => selected.has(l.id) && !!l.cnpj)
    if (targets.length === 0) {
      toast.info('Nenhum selecionado tem CNPJ cadastrado.')
      return
    }
    setCnpjProgress({ done: 0, total: targets.length })
    const { data: { session } } = await supabase.auth.getSession()
    let okCount = 0
    for (let i = 0; i < targets.length; i++) {
      const lead = targets[i]
      try {
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/enrich-lead-cnpj`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session?.access_token ?? ''}`,
            'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({ lead_id: lead.id, cnpj: lead.cnpj }),
        })
        if (res.ok) okCount++
      } catch {
        // segue a fila — um erro de rede num lead não deve travar os demais
      }
      setCnpjProgress({ done: i + 1, total: targets.length })
      if (i < targets.length - 1) await new Promise(r => setTimeout(r, CNPJ_RATE_LIMIT_DELAY_MS))
    }
    setCnpjProgress(null)
    if (okCount > 0) onCnpjEnriched()
    toast.success(`${okCount} de ${targets.length} CNPJs enriquecidos.`)
  }

  // "Validar WhatsApp em massa" — mesmo endpoint usado dentro de campanhas
  // (CampaignContactHealth.tsx), mesmo BATCH=100.
  const [validatingWhatsApp, setValidatingWhatsApp] = useState(false)

  async function bulkValidateWhatsApp() {
    if (!connectedWaInstanceId) {
      toast.error('Nenhuma instância de WhatsApp conectada. Conecte em Conexões.')
      return
    }
    const targets = leads.filter(l => selected.has(l.id) && !!l.phone)
    if (targets.length === 0) {
      toast.info('Nenhum selecionado tem telefone.')
      return
    }
    setValidatingWhatsApp(true)
    const ids = targets.map(l => l.id)
    const BATCH = 100
    let checked = 0, valid = 0, invalid = 0
    try {
      const { data: { session } } = await supabase.auth.getSession()
      for (let i = 0; i < ids.length; i += BATCH) {
        const batch = ids.slice(i, i + BATCH)
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/validate-whatsapp-numbers`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session?.access_token ?? ''}`,
          },
          body: JSON.stringify({ instance_id: connectedWaInstanceId, lead_ids: batch }),
        })
        const json = await res.json().catch(() => ({}))
        if (json?.error === 'validation_unavailable') {
          toast.error('Validação de WhatsApp indisponível no momento.')
          break
        }
        checked += json?.checked ?? 0
        valid += json?.valid ?? 0
        invalid += json?.invalid ?? 0
      }
    } finally {
      setValidatingWhatsApp(false)
    }
    if (checked > 0) onEnriched()
    toast.success(`${checked} verificados — ${valid} válidos, ${invalid} inválidos.`)
  }

  async function applyAmbiguousEmailPicks() {
    const toApply = ambiguousEmailQueue.filter(item => item.chosen)
    if (toApply.length === 0) { setAmbiguousEmailQueue([]); return }
    let applied = 0
    for (const item of toApply) {
      const { error } = await supabase.from('leads').update({ email: item.chosen, email_source: 'rdap' }).eq('id', item.lead.id).is('email', null)
      if (!error) applied++
    }
    setAmbiguousEmailQueue([])
    if (applied > 0) onEnriched()
    toast.success(`${applied} e-mail${applied !== 1 ? 's' : ''} aplicado${applied !== 1 ? 's' : ''}.`)
  }

  return {
    findingEmails, bulkFindEmails,
    findingCnpjRdap, bulkFindCnpj,
    cnpjProgress, bulkEnrichCnpj,
    validatingWhatsApp, bulkValidateWhatsApp,
    ambiguousEmailQueue, setAmbiguousEmailQueue, applyAmbiguousEmailPicks,
  }
}
```

- [ ] **Step 2: Verificar que o TypeScript compila**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx tsc --noEmit -p tsconfig.app.json 2>&1 | grep -i "useLeadEnrichmentActions"`
Expected: sem saída (nenhum erro no arquivo novo — ele ainda não é importado por ninguém, então não afeta nada além de si mesmo).

- [ ] **Step 3: Commit**

```bash
git add src/hooks/useLeadEnrichmentActions.ts
git commit -m "feat(leads): extrai hook useLeadEnrichmentActions (buscar e-mail, CNPJ, WhatsApp)"
```

---

### Task 2: Componente compartilhado `AmbiguousEmailPickerDialog`

**Files:**
- Create: `src/components/features/leads/AmbiguousEmailPickerDialog.tsx`

- [ ] **Step 1: Escrever o componente completo**

```tsx
// src/components/features/leads/AmbiguousEmailPickerDialog.tsx
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import type { AmbiguousEmailItem } from '@/hooks/useLeadEnrichmentActions'

// Extraído de Leads.tsx (Fase 4.1) — modal "Escolher e-mail (N)" que aparece
// quando o RDAP encontra 2+ e-mails plausíveis pro mesmo domínio. Reusado
// pelo Radar de Oportunidades (mesmo hook useLeadEnrichmentActions alimenta
// a fila nas duas telas).
interface AmbiguousEmailPickerDialogProps {
  queue: AmbiguousEmailItem[]
  onChange: (queue: AmbiguousEmailItem[]) => void
  onApply: () => void
  onClose: () => void
}

export function AmbiguousEmailPickerDialog({ queue, onChange, onApply, onClose }: AmbiguousEmailPickerDialogProps) {
  if (queue.length === 0) return null

  return (
    <Dialog open onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Escolher e-mail ({queue.length})</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground -mt-2">
          O RDAP encontrou mais de um e-mail plausível pra estes domínios — escolha o
          certo pra cada lead, ou deixe em branco pra pular.
        </p>
        <div className="max-h-96 overflow-y-auto space-y-3 pr-1">
          {queue.map((item, idx) => (
            <div key={item.lead.id} className="border rounded-xl p-3 space-y-1.5">
              <p className="text-sm font-semibold">{item.lead.name}</p>
              <p className="text-[11px] text-muted-foreground">{item.lead.website}</p>
              <div className="space-y-1">
                {item.candidates.map(c => (
                  <label key={c.address} className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="radio"
                      name={`email-pick-${item.lead.id}`}
                      checked={item.chosen === c.address}
                      onChange={() => onChange(queue.map((x, i) => i === idx ? { ...x, chosen: c.address } : x))}
                    />
                    <span className="font-mono">{c.address}</span>
                    <span className="text-muted-foreground/60">({c.role})</span>
                  </label>
                ))}
                <label className="flex items-center gap-2 text-xs cursor-pointer text-muted-foreground">
                  <input
                    type="radio"
                    name={`email-pick-${item.lead.id}`}
                    checked={item.chosen === null}
                    onChange={() => onChange(queue.map((x, i) => i === idx ? { ...x, chosen: null } : x))}
                  />
                  Pular este lead
                </label>
              </div>
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Fechar sem aplicar</Button>
          <Button onClick={onApply}>
            Aplicar {queue.filter(i => i.chosen).length} escolhido{queue.filter(i => i.chosen).length !== 1 ? 's' : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
```

- [ ] **Step 2: Verificar que o TypeScript compila**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx tsc --noEmit -p tsconfig.app.json 2>&1 | grep -i "AmbiguousEmailPickerDialog"`
Expected: sem saída.

- [ ] **Step 3: Commit**

```bash
git add src/components/features/leads/AmbiguousEmailPickerDialog.tsx
git commit -m "feat(leads): extrai componente AmbiguousEmailPickerDialog"
```

---

### Task 3: Refatorar `Leads.tsx` para consumir o hook e o componente

**Files:**
- Modify: `src/pages/Leads.tsx:1051-1230` (remove funções inline), `:1365-1375` (remove `applyAmbiguousEmailPicks`), `:2197-2256` (wire dos botões), `:2648-2694` (troca o modal pelo componente)

- [ ] **Step 1: Adicionar os imports novos, junto dos demais (perto da linha 41)**

Localizar:

```tsx
import { rdapLookup, pickAutoApply, isDotBrDomain, type FoundEmail } from '@/lib/rdap'
```

Adicionar logo depois:

```tsx
import { rdapLookup, pickAutoApply, isDotBrDomain, type FoundEmail } from '@/lib/rdap'
import { useLeadEnrichmentActions } from '@/hooks/useLeadEnrichmentActions'
import { AmbiguousEmailPickerDialog } from '@/components/features/leads/AmbiguousEmailPickerDialog'
```

- [ ] **Step 2: Remover as 4 funções + estados inline (linhas 1051-1168), mantendo a query `connectedWaInstance`**

Localizar o bloco completo (do comentário "Fase 4.1 — Buscar e-mails" até o fim de `bulkEnrichCnpj`):

```tsx
  // Fase 4.1 — "Buscar e-mails dos selecionados", grátis (RDAP direto do
  // navegador, sem custo de IA). Reusa pickAutoApply — quando ambíguo (2+
  // candidatos), antes o lead ficava sem email pra sempre (useAutoEnrichLeadData
  // já roda isso passivamente pros leads visíveis, mas descarta ambíguos em
  // silêncio). Aqui a ambiguidade vira uma escolha manual em vez de descarte.
  const [findingEmails, setFindingEmails] = useState(false)
  const [ambiguousEmailQueue, setAmbiguousEmailQueue] = useState<
    { lead: DbLead; candidates: FoundEmail[]; chosen: string | null }[]
  >([])

  async function bulkFindEmails() {
    const targets = leads.filter(l => selected.has(l.id) && !l.email && isDotBrDomain(l.website))
    if (targets.length === 0) {
      toast.info('Nenhum lead selecionado sem e-mail com site .br.')
      return
    }
    setFindingEmails(true)
    const ambiguous: { lead: DbLead; candidates: FoundEmail[]; chosen: string | null }[] = []
    let applied = 0
    try {
      for (const lead of targets) {
        const result = await rdapLookup(lead.website ?? '')
        if (!result.supported || result.emails.length === 0) {
          await new Promise(r => setTimeout(r, 600))
          continue
        }
        const pick = pickAutoApply(result.emails)
        if (pick) {
          const { error } = await supabase.from('leads').update({ email: pick.address, email_source: 'rdap' }).eq('id', lead.id).is('email', null)
          if (!error) applied++
        } else {
          ambiguous.push({ lead, candidates: result.emails, chosen: null })
        }
        // Mesmo throttle de useAutoEnrichLeadData.ts — educado com o registro.br.
        await new Promise(r => setTimeout(r, 600))
      }
    } finally {
      setFindingEmails(false)
    }
    if (applied > 0) invalidateLeads(qc)
    if (ambiguous.length > 0) setAmbiguousEmailQueue(ambiguous)
    toast.success(
      `${applied} e-mail${applied !== 1 ? 's' : ''} aplicado${applied !== 1 ? 's' : ''} automaticamente` +
      (ambiguous.length > 0 ? `, ${ambiguous.length} aguardando sua escolha.` : '.'),
    )
  }

  // "Descobrir CNPJ" — grátis via RDAP (mesma fonte do e-mail), pra dar
  // sentido ao "Enriquecer CNPJ" abaixo: leads do Google Maps nunca vêm com
  // CNPJ, mas o titular de um domínio .br frequentemente é a própria empresa
  // (o RDAP expõe o CNPJ em texto pleno pra titulares PJ). Sem ambiguidade
  // — um domínio tem no máximo um titular — então aplica direto, sem picker.
  const [findingCnpjRdap, setFindingCnpjRdap] = useState(false)

  async function bulkFindCnpj() {
    const targets = leads.filter(l => selected.has(l.id) && !l.cnpj && isDotBrDomain(l.website))
    if (targets.length === 0) {
      toast.info('Nenhum lead selecionado sem CNPJ com site .br.')
      return
    }
    setFindingCnpjRdap(true)
    let applied = 0
    try {
      for (const lead of targets) {
        const result = await rdapLookup(lead.website ?? '')
        if (result.supported && result.cnpj) {
          const { error } = await supabase.from('leads').update({ cnpj: result.cnpj }).eq('id', lead.id).is('cnpj', null)
          if (!error) applied++
        }
        // Mesmo throttle de useAutoEnrichLeadData.ts — educado com o registro.br.
        await new Promise(r => setTimeout(r, 600))
      }
    } finally {
      setFindingCnpjRdap(false)
    }
    if (applied > 0) invalidateLeads(qc)
    toast.success(`${applied} CNPJ${applied !== 1 ? 's' : ''} descoberto${applied !== 1 ? 's' : ''} via RDAP (grátis).`)
  }

  // Fase 4.1 — "CNPJ em massa". enrich-lead-cnpj tem rate limit real de
  // 10/min POR ORG (enrich-lead-cnpj/index.ts, RPC check_rate_limit) — ou
  // seja, ~6s por lead. Uma fila sequencial com esse intervalo, não um loop
  // sem espera, senão os leads depois do 10º todos voltam 429.
  const CNPJ_RATE_LIMIT_DELAY_MS = 6_500
  const [cnpjProgress, setCnpjProgress] = useState<{ done: number; total: number } | null>(null)

  async function bulkEnrichCnpj() {
    const targets = leads.filter(l => selected.has(l.id) && !!l.cnpj)
    if (targets.length === 0) {
      toast.info('Nenhum lead selecionado tem CNPJ cadastrado.')
      return
    }
    setCnpjProgress({ done: 0, total: targets.length })
    const { data: { session } } = await supabase.auth.getSession()
    let okCount = 0
    for (let i = 0; i < targets.length; i++) {
      const lead = targets[i]
      try {
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/enrich-lead-cnpj`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session?.access_token ?? ''}`,
            'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({ lead_id: lead.id, cnpj: lead.cnpj }),
        })
        if (res.ok) okCount++
      } catch {
        // segue a fila — um erro de rede num lead não deve travar os demais
      }
      setCnpjProgress({ done: i + 1, total: targets.length })
      if (i < targets.length - 1) await new Promise(r => setTimeout(r, CNPJ_RATE_LIMIT_DELAY_MS))
    }
    setCnpjProgress(null)
    if (okCount > 0) { invalidateLeads(qc); invalidateSmartLists(qc) }
    toast.success(`${okCount} de ${targets.length} CNPJs enriquecidos.`)
  }

  // Fase 4.1 — "validar WhatsApp em massa". Hoje só rodava de dentro de uma
  // campanha (CampaignContactHealth.tsx) — o usuário só descobria número
  // inválido depois de montar o disparo. Mesmo endpoint, mesmo BATCH=100.
  const { data: connectedWaInstance } = useQuery<{ id: string; instance_name: string } | null>({
    queryKey: ['leads-connected-wa-instance', org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('whatsapp_instances')
        .select('id, instance_name')
        .eq('org_id', org!.id)
        .eq('status', 'connected')
        .limit(1)
        .maybeSingle()
      return data as { id: string; instance_name: string } | null
    },
    enabled: !!org?.id,
    staleTime: 30_000,
  })
  const [validatingWhatsApp, setValidatingWhatsApp] = useState(false)

  async function bulkValidateWhatsApp() {
    if (!connectedWaInstance) {
      toast.error('Nenhuma instância de WhatsApp conectada. Conecte em Conexões.')
      return
    }
    const targets = leads.filter(l => selected.has(l.id) && !!l.phone)
    if (targets.length === 0) {
      toast.info('Nenhum lead selecionado tem telefone.')
      return
    }
    setValidatingWhatsApp(true)
    const ids = targets.map(l => l.id)
    const BATCH = 100
    let checked = 0, valid = 0, invalid = 0
    try {
      const { data: { session } } = await supabase.auth.getSession()
      for (let i = 0; i < ids.length; i += BATCH) {
        const batch = ids.slice(i, i + BATCH)
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/validate-whatsapp-numbers`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session?.access_token ?? ''}`,
          },
          body: JSON.stringify({ instance_id: connectedWaInstance.id, lead_ids: batch }),
        })
        const json = await res.json().catch(() => ({}))
        if (json?.error === 'validation_unavailable') {
          toast.error('Validação de WhatsApp indisponível no momento.')
          break
        }
        checked += json?.checked ?? 0
        valid += json?.valid ?? 0
        invalid += json?.invalid ?? 0
      }
    } finally {
      setValidatingWhatsApp(false)
    }
    if (checked > 0) invalidateLeads(qc)
    toast.success(`${checked} verificados — ${valid} válidos, ${invalid} inválidos.`)
  }
```

Substituir por (mantém só a query `connectedWaInstance`, delega o resto pro hook):

```tsx
  // Fase 4.1 — "validar WhatsApp em massa". Hoje só rodava de dentro de uma
  // campanha (CampaignContactHealth.tsx) — o usuário só descobria número
  // inválido depois de montar o disparo. Mesmo endpoint, mesmo BATCH=100.
  const { data: connectedWaInstance } = useQuery<{ id: string; instance_name: string } | null>({
    queryKey: ['leads-connected-wa-instance', org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('whatsapp_instances')
        .select('id, instance_name')
        .eq('org_id', org!.id)
        .eq('status', 'connected')
        .limit(1)
        .maybeSingle()
      return data as { id: string; instance_name: string } | null
    },
    enabled: !!org?.id,
    staleTime: 30_000,
  })

  // Fase 4.1 — ações de enriquecimento (buscar e-mail, CNPJ, WhatsApp),
  // extraídas para o hook compartilhado com o Radar de Oportunidades.
  const {
    findingEmails, bulkFindEmails,
    findingCnpjRdap, bulkFindCnpj,
    cnpjProgress, bulkEnrichCnpj,
    validatingWhatsApp, bulkValidateWhatsApp,
    ambiguousEmailQueue, setAmbiguousEmailQueue, applyAmbiguousEmailPicks,
  } = useLeadEnrichmentActions({
    leads,
    selected,
    connectedWaInstanceId: connectedWaInstance?.id ?? null,
    onEnriched: () => invalidateLeads(qc),
    onCnpjEnriched: () => { invalidateLeads(qc); invalidateSmartLists(qc) },
  })
```

- [ ] **Step 3: Remover a função `applyAmbiguousEmailPicks` antiga (agora vem do hook)**

Localizar:

```tsx
  async function applyAmbiguousEmailPicks() {
    const toApply = ambiguousEmailQueue.filter(item => item.chosen)
    if (toApply.length === 0) { setAmbiguousEmailQueue([]); return }
    let applied = 0
    for (const item of toApply) {
      const { error } = await supabase.from('leads').update({ email: item.chosen, email_source: 'rdap' }).eq('id', item.lead.id).is('email', null)
      if (!error) applied++
    }
    setAmbiguousEmailQueue([])
    if (applied > 0) invalidateLeads(qc)
    toast.success(`${applied} e-mail${applied !== 1 ? 's' : ''} aplicado${applied !== 1 ? 's' : ''}.`)
  }
```

Remover o bloco inteiro (sem substituto — a função agora vem do hook chamado no Step 2).

- [ ] **Step 4: Trocar o modal inline pelo componente compartilhado**

Localizar (bloco completo do modal, dentro do JSX de retorno):

```tsx
      {/* Fase 4.1 — picker de e-mail ambíguo. Antes esses leads ficavam sem
          e-mail pra sempre (pickAutoApply recusa quando há 2+ candidatos
          plausíveis) — aqui o usuário decide, sem custo de IA nenhum. */}
      {ambiguousEmailQueue.length > 0 && (
        <Dialog open onOpenChange={v => !v && setAmbiguousEmailQueue([])}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Escolher e-mail ({ambiguousEmailQueue.length})</DialogTitle>
            </DialogHeader>
            <p className="text-xs text-muted-foreground -mt-2">
              O RDAP encontrou mais de um e-mail plausível pra estes domínios — escolha o
              certo pra cada lead, ou deixe em branco pra pular.
            </p>
            <div className="max-h-96 overflow-y-auto space-y-3 pr-1">
              {ambiguousEmailQueue.map((item, idx) => (
                <div key={item.lead.id} className="border rounded-xl p-3 space-y-1.5">
                  <p className="text-sm font-semibold">{item.lead.name}</p>
                  <p className="text-[11px] text-muted-foreground">{item.lead.website}</p>
                  <div className="space-y-1">
                    {item.candidates.map(c => (
                      <label key={c.address} className="flex items-center gap-2 text-xs cursor-pointer">
                        <input
                          type="radio"
                          name={`email-pick-${item.lead.id}`}
                          checked={item.chosen === c.address}
                          onChange={() => setAmbiguousEmailQueue(q => q.map((x, i) => i === idx ? { ...x, chosen: c.address } : x))}
                        />
                        <span className="font-mono">{c.address}</span>
                        <span className="text-muted-foreground/60">({c.role})</span>
                      </label>
                    ))}
                    <label className="flex items-center gap-2 text-xs cursor-pointer text-muted-foreground">
                      <input
                        type="radio"
                        name={`email-pick-${item.lead.id}`}
                        checked={item.chosen === null}
                        onChange={() => setAmbiguousEmailQueue(q => q.map((x, i) => i === idx ? { ...x, chosen: null } : x))}
                      />
                      Pular este lead
                    </label>
                  </div>
                </div>
              ))}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setAmbiguousEmailQueue([])}>Fechar sem aplicar</Button>
              <Button onClick={applyAmbiguousEmailPicks}>
                Aplicar {ambiguousEmailQueue.filter(i => i.chosen).length} escolhido{ambiguousEmailQueue.filter(i => i.chosen).length !== 1 ? 's' : ''}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
```

Substituir por:

```tsx
      {/* Fase 4.1 — picker de e-mail ambíguo, componente compartilhado com o
          Radar de Oportunidades (useLeadEnrichmentActions alimenta os dois). */}
      <AmbiguousEmailPickerDialog
        queue={ambiguousEmailQueue}
        onChange={setAmbiguousEmailQueue}
        onApply={applyAmbiguousEmailPicks}
        onClose={() => setAmbiguousEmailQueue([])}
      />
```

- [ ] **Step 5: Verificar que o TypeScript compila**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx tsc --noEmit -p tsconfig.app.json 2>&1 | grep -i "Leads.tsx"`
Expected: sem erro novo. Se `FoundEmail` ficar sem uso direto em `Leads.tsx` após a remoção, o import na linha 41 (`import { rdapLookup, pickAutoApply, isDotBrDomain, type FoundEmail } from '@/lib/rdap'`) pode acusar `FoundEmail` não utilizado — nesse caso, remover só `type FoundEmail` desse import (mantendo `rdapLookup, pickAutoApply, isDotBrDomain`, que continuam usados em `useAutoEnrichLeadData` — confirme se `Leads.tsx` ainda usa algum desses 3 diretamente antes de remover; se não usar nenhum dos 3 mais, o import inteiro sai).

- [ ] **Step 6: Testar manualmente (regressão zero)**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npm run dev`

Em `/leads`: selecionar 1+ leads, testar "Buscar e-mails", "Descobrir CNPJ", "Enriquecer CNPJ" e "Validar WhatsApp" — confirmar que os 4 continuam funcionando exatamente como antes (mesmos toasts, mesmo comportamento). Se o RDAP encontrar e-mail ambíguo, confirmar que o modal "Escolher e-mail" abre e aplica corretamente.

- [ ] **Step 7: Commit**

```bash
git add src/pages/Leads.tsx
git commit -m "refactor(leads): consome useLeadEnrichmentActions e AmbiguousEmailPickerDialog"
```

---

### Task 4: Radar — expandir a query e mostrar os sinais (`LeadQualitySignals`)

**Files:**
- Modify: `src/pages/Radar.tsx:1-18` (imports), `:64-77` (interface `Opportunity`), `:281` (select), `:1234-1264` (card)

- [ ] **Step 1: Adicionar os imports novos**

Localizar:

```tsx
import { NicheSuggestions } from '@/components/features/leads/NicheSuggestions'
import { toast } from 'sonner'
```

Substituir por:

```tsx
import { NicheSuggestions } from '@/components/features/leads/NicheSuggestions'
import { LeadQualitySignals } from '@/components/features/leads/LeadQualitySignals'
import { toast } from 'sonner'
```

- [ ] **Step 2: Expandir a interface `Opportunity`**

Localizar:

```tsx
interface Opportunity {
  id: string
  name: string
  phone: string | null
  website: string | null
  rating: number | null
  review_count: number | null
  business_status: string | null
  category: string | null
  city: string | null
  state: string | null
  radar_monitor_id: string | null
  created_at: string
}
```

Substituir por:

```tsx
interface Opportunity {
  id: string
  name: string
  phone: string | null
  website: string | null
  rating: number | null
  review_count: number | null
  business_status: string | null
  category: string | null
  city: string | null
  state: string | null
  radar_monitor_id: string | null
  created_at: string
  email: string | null
  email_source: string | null
  cnpj: string | null
  company_name: string | null
  whatsapp_valid: boolean | null
  notes: string | null
  unsubscribed_email: boolean
  unsubscribed_whatsapp: boolean
}
```

- [ ] **Step 3: Expandir o `.select(...)` da query**

Localizar:

```tsx
        .select('id, name, phone, website, rating, review_count, business_status, category, city, state, radar_monitor_id, created_at')
```

Substituir por:

```tsx
        .select('id, name, phone, website, rating, review_count, business_status, category, city, state, radar_monitor_id, created_at, email, email_source, cnpj, company_name, whatsapp_valid, notes, unsubscribed_email, unsubscribed_whatsapp')
```

- [ ] **Step 4: Renderizar `LeadQualitySignals` e o link de e-mail no card**

Localizar (o bloco do nome/badges e o bloco de categoria/cidade/telefone/site logo abaixo):

```tsx
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-semibold text-sm text-foreground truncate max-w-full sm:max-w-[240px]" title={o.name}>{o.name}</p>
                      {/* Badge de temperatura */}
                      <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold border ${temp.chip}`}>
                        <span aria-hidden="true">{temp.emoji}</span>{temp.label}
                      </span>
                      <button
                        type="button"
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold border cursor-help ${o.score >= 70 ? 'bg-emerald-50 text-emerald-600 border-emerald-200' : o.score >= 40 ? 'bg-violet-50 text-violet-600 border-violet-200' : 'bg-zinc-100 text-zinc-500 border-zinc-200'}`}
                        title={`Oportunidade: ${o.score}/100 — ${scoreReasons.join('; ')}`}
                        aria-label={`Oportunidade ${o.score} de 100 — ${scoreReasons.join('; ')}`}
                      >
                        🎯 {o.score}
                      </button>
                      {o.rating != null && (
                        <span className="text-[11px] text-amber-600 flex items-center gap-0.5 flex-shrink-0 font-medium">
                          <Star size={11} weight="fill" />{o.rating}{o.review_count != null && <span className="text-amber-600/70">({o.review_count})</span>}
                        </span>
                      )}
                      {isClosed(o.business_status) && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-zinc-100 text-zinc-500 border border-zinc-200">Fechado</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2.5 text-[11px] text-muted-foreground mt-1 flex-wrap">
                      {cat && <span className="truncate max-w-[120px]" title={cat}>{cat}</span>}
                      {(o.city || o.state) && <span className="flex items-center gap-0.5 truncate max-w-[160px]" title={[o.city, o.state].filter(Boolean).join(' - ')}><MapPin size={10} className="flex-shrink-0" />{[o.city, o.state].filter(Boolean).join(' - ')}</span>}
                      {o.phone && <span className="flex items-center gap-0.5" title={o.phone}><Phone size={10} className="flex-shrink-0" />{o.phone}</span>}
                      {o.website && <a href={o.website.startsWith('http') ? o.website : `https://${o.website}`} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="flex items-center gap-0.5 text-brand-blue hover:underline"><Globe size={10} />site</a>}
                      <span className="opacity-60">{timeAgo(o.created_at)}</span>
                    </div>
```

Substituir por (adiciona a linha de sinais entre o nome e a linha de categoria/cidade, e o e-mail na linha de contato):

```tsx
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-semibold text-sm text-foreground truncate max-w-full sm:max-w-[240px]" title={o.name}>{o.name}</p>
                      {/* Badge de temperatura */}
                      <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold border ${temp.chip}`}>
                        <span aria-hidden="true">{temp.emoji}</span>{temp.label}
                      </span>
                      <button
                        type="button"
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold border cursor-help ${o.score >= 70 ? 'bg-emerald-50 text-emerald-600 border-emerald-200' : o.score >= 40 ? 'bg-violet-50 text-violet-600 border-violet-200' : 'bg-zinc-100 text-zinc-500 border-zinc-200'}`}
                        title={`Oportunidade: ${o.score}/100 — ${scoreReasons.join('; ')}`}
                        aria-label={`Oportunidade ${o.score} de 100 — ${scoreReasons.join('; ')}`}
                      >
                        🎯 {o.score}
                      </button>
                      {o.rating != null && (
                        <span className="text-[11px] text-amber-600 flex items-center gap-0.5 flex-shrink-0 font-medium">
                          <Star size={11} weight="fill" />{o.rating}{o.review_count != null && <span className="text-amber-600/70">({o.review_count})</span>}
                        </span>
                      )}
                      {isClosed(o.business_status) && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-zinc-100 text-zinc-500 border border-zinc-200">Fechado</span>
                      )}
                    </div>
                    {/* Sinais compartilhados (Fase 2.0 do plano de melhorias) —
                        CNPJ, e-mail estimado, WhatsApp válido/inválido, opt-out.
                        radar_status é sempre 'pendente' aqui, então o badge
                        "Radar" (só aparece pra 'aceito') nunca renderiza nesta
                        tela — correto, não é um bug. */}
                    <LeadQualitySignals lead={{ ...o, radar_status: 'pendente' }} />
                    <div className="flex items-center gap-2.5 text-[11px] text-muted-foreground mt-1 flex-wrap">
                      {cat && <span className="truncate max-w-[120px]" title={cat}>{cat}</span>}
                      {(o.city || o.state) && <span className="flex items-center gap-0.5 truncate max-w-[160px]" title={[o.city, o.state].filter(Boolean).join(' - ')}><MapPin size={10} className="flex-shrink-0" />{[o.city, o.state].filter(Boolean).join(' - ')}</span>}
                      {o.phone && <span className="flex items-center gap-0.5" title={o.phone}><Phone size={10} className="flex-shrink-0" />{o.phone}</span>}
                      {o.email && <a href={`mailto:${o.email}`} onClick={e => e.stopPropagation()} className="flex items-center gap-0.5 truncate max-w-[160px] hover:text-foreground" title={o.email}><EnvelopeSimple size={10} className="flex-shrink-0" />{o.email}</a>}
                      {o.website && <a href={o.website.startsWith('http') ? o.website : `https://${o.website}`} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="flex items-center gap-0.5 text-brand-blue hover:underline"><Globe size={10} />site</a>}
                      <span className="opacity-60">{timeAgo(o.created_at)}</span>
                    </div>
```

- [ ] **Step 5: Adicionar `EnvelopeSimple` ao import de ícones**

Localizar:

```tsx
import {
  MagnifyingGlass, MapPin, Plus, Trash, CircleNotch, X, Check, CheckCircle,
  Pause, Play, Storefront, Star, Clock, Warning, Phone, Globe, Broadcast,
  CaretLeft, CaretRight, PencilSimple,
} from '@phosphor-icons/react'
```

Substituir por:

```tsx
import {
  MagnifyingGlass, MapPin, Plus, Trash, CircleNotch, X, Check, CheckCircle,
  Pause, Play, Storefront, Star, Clock, Warning, Phone, Globe, Broadcast,
  CaretLeft, CaretRight, PencilSimple, EnvelopeSimple,
} from '@phosphor-icons/react'
```

- [ ] **Step 6: Verificar que o TypeScript compila**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx tsc --noEmit -p tsconfig.app.json 2>&1 | grep -i "Radar.tsx"`
Expected: sem erro novo.

- [ ] **Step 7: Testar manualmente**

Run: `npm run dev`, abrir `/radar`. Confirmar visualmente que oportunidades com CNPJ/e-mail/WhatsApp já enriquecidos (se houver algum na base de teste) mostram os badges corretos, e que o layout do card não quebra pra oportunidades sem nenhum desses dados (o `LeadQualitySignals` retorna `null` quando não há nenhum sinal — `hasAny` na linha 37-39 do componente).

- [ ] **Step 8: Commit**

```bash
git add src/pages/Radar.tsx
git commit -m "feat(radar): mostra CNPJ/e-mail/WhatsApp via LeadQualitySignals nos cards"
```

---

### Task 5: Radar — os 4 botões de enriquecimento na barra de seleção

**Files:**
- Modify: `src/pages/Radar.tsx` (nova query `connectedWaInstance`, chamada ao hook, novos botões na barra, `AmbiguousEmailPickerDialog` no JSX)

- [ ] **Step 1: Adicionar os imports do hook e do componente**

Localizar (mesmo ponto do Step 1 da Task 4, já modificado — usar o resultado dela como base):

```tsx
import { LeadQualitySignals } from '@/components/features/leads/LeadQualitySignals'
import { toast } from 'sonner'
```

Substituir por:

```tsx
import { LeadQualitySignals } from '@/components/features/leads/LeadQualitySignals'
import { AmbiguousEmailPickerDialog } from '@/components/features/leads/AmbiguousEmailPickerDialog'
import { useLeadEnrichmentActions } from '@/hooks/useLeadEnrichmentActions'
import { toast } from 'sonner'
```

- [ ] **Step 2: Adicionar `IdentificationCard` e `WhatsappLogo` aos ícones**

Localizar (já com `EnvelopeSimple` da Task 4):

```tsx
import {
  MagnifyingGlass, MapPin, Plus, Trash, CircleNotch, X, Check, CheckCircle,
  Pause, Play, Storefront, Star, Clock, Warning, Phone, Globe, Broadcast,
  CaretLeft, CaretRight, PencilSimple, EnvelopeSimple,
} from '@phosphor-icons/react'
```

Substituir por:

```tsx
import {
  MagnifyingGlass, MapPin, Plus, Trash, CircleNotch, X, Check, CheckCircle,
  Pause, Play, Storefront, Star, Clock, Warning, Phone, Globe, Broadcast,
  CaretLeft, CaretRight, PencilSimple, EnvelopeSimple, IdentificationCard, WhatsappLogo,
} from '@phosphor-icons/react'
```

- [ ] **Step 3: Adicionar a query de instância de WhatsApp conectada e a chamada ao hook, logo após a declaração de `opportunities`**

Localizar (a `useQuery` de `radar-opportunities`, já existente):

```tsx
  const { data: opportunities, isLoading: loadingOpps, isError: errorOpps, refetch: refetchOpps } = useQuery({
    queryKey: ['radar-opportunities', orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<Opportunity[]> => {
      const { data, error } = await supabase.from('leads')
        .select('id, name, phone, website, rating, review_count, business_status, category, city, state, radar_monitor_id, created_at, email, email_source, cnpj, company_name, whatsapp_valid, notes, unsubscribed_email, unsubscribed_whatsapp')
        .eq('org_id', orgId!)
        .eq('radar_status', 'pendente')
        .order('created_at', { ascending: false })
        .limit(200)
      if (error) throw error
      return (data ?? []) as unknown as Opportunity[]
    },
  })
```

Adicionar logo depois:

```tsx
  const { data: opportunities, isLoading: loadingOpps, isError: errorOpps, refetch: refetchOpps } = useQuery({
    queryKey: ['radar-opportunities', orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<Opportunity[]> => {
      const { data, error } = await supabase.from('leads')
        .select('id, name, phone, website, rating, review_count, business_status, category, city, state, radar_monitor_id, created_at, email, email_source, cnpj, company_name, whatsapp_valid, notes, unsubscribed_email, unsubscribed_whatsapp')
        .eq('org_id', orgId!)
        .eq('radar_status', 'pendente')
        .order('created_at', { ascending: false })
        .limit(200)
      if (error) throw error
      return (data ?? []) as unknown as Opportunity[]
    },
  })

  // Mesma query de Leads.tsx (instância de WhatsApp conectada), com chave
  // própria — cada tela busca sua própria vez, custo baixo e cacheado.
  const { data: connectedWaInstance } = useQuery<{ id: string; instance_name: string } | null>({
    queryKey: ['radar-connected-wa-instance', orgId],
    queryFn: async () => {
      const { data } = await supabase
        .from('whatsapp_instances')
        .select('id, instance_name')
        .eq('org_id', orgId!)
        .eq('status', 'connected')
        .limit(1)
        .maybeSingle()
      return data as { id: string; instance_name: string } | null
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  const {
    findingEmails, bulkFindEmails,
    findingCnpjRdap, bulkFindCnpj,
    cnpjProgress, bulkEnrichCnpj,
    validatingWhatsApp, bulkValidateWhatsApp,
    ambiguousEmailQueue, setAmbiguousEmailQueue, applyAmbiguousEmailPicks,
  } = useLeadEnrichmentActions({
    leads: opportunities ?? [],
    selected,
    connectedWaInstanceId: connectedWaInstance?.id ?? null,
    onEnriched: () => qc.invalidateQueries({ queryKey: ['radar-opportunities', orgId] }),
    onCnpjEnriched: () => qc.invalidateQueries({ queryKey: ['radar-opportunities', orgId] }),
  })
```

- [ ] **Step 4: Adicionar os 4 botões na barra de seleção**

Localizar (dentro do bloco `{filteredOpps.length > 0 && (...)}`, logo depois do botão "Aceitar e enviar" e antes do fechamento desse `<div>`):

```tsx
                  <Button
                    size="sm" variant="outline"
                    disabled={!enrollCampaignId || acceptAndEnrollOpps.isPending || archiveOpps.isPending || acceptOpps.isPending}
                    onClick={() => acceptAndEnrollOpps.mutate({
                      ids: selected.size > 0 ? [...selected] : filteredOpps.map(o => o.id),
                      campaignId: enrollCampaignId,
                    })}
                  >
                    {acceptAndEnrollOpps.isPending ? <CircleNotch size={14} className="animate-spin" /> : <Broadcast size={14} weight="fill" />}
                    Aceitar e enviar
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
```

Substituir por:

```tsx
                  <Button
                    size="sm" variant="outline"
                    disabled={!enrollCampaignId || acceptAndEnrollOpps.isPending || archiveOpps.isPending || acceptOpps.isPending}
                    onClick={() => acceptAndEnrollOpps.mutate({
                      ids: selected.size > 0 ? [...selected] : filteredOpps.map(o => o.id),
                      campaignId: enrollCampaignId,
                    })}
                  >
                    {acceptAndEnrollOpps.isPending ? <CircleNotch size={14} className="animate-spin" /> : <Broadcast size={14} weight="fill" />}
                    Aceitar e enviar
                  </Button>
                </>
              )}
              {/* Enriquecimento — só com seleção explícita (nunca "todos os
                  filtrados" por padrão, diferente de Aceitar/Recusar): rodar
                  CNPJ/WhatsApp em até 200 itens sem confirmação seria
                  surpreendente, e o rate limit de CNPJ levaria 20+ minutos. */}
              {selected.size > 0 && (
                <>
                  <Button
                    variant="outline" size="sm" className="h-8 text-xs"
                    disabled={findingEmails}
                    onClick={bulkFindEmails}
                    title="Busca e-mail via RDAP nos selecionados sem e-mail (grátis, sem IA)"
                  >
                    {findingEmails ? <CircleNotch size={13} className="animate-spin" /> : <EnvelopeSimple size={13} />}
                    {findingEmails ? 'Buscando…' : 'Buscar e-mails'}
                  </Button>
                  <Button
                    variant="outline" size="sm" className="h-8 text-xs"
                    disabled={findingCnpjRdap}
                    onClick={bulkFindCnpj}
                    title="Descobre o CNPJ via RDAP do domínio .br (grátis, sem custo de IA)"
                  >
                    {findingCnpjRdap ? <CircleNotch size={13} className="animate-spin" /> : <IdentificationCard size={13} />}
                    {findingCnpjRdap ? 'Buscando…' : 'Descobrir CNPJ'}
                  </Button>
                  {(() => {
                    const cnpjEligibleCount = (opportunities ?? []).filter(o => selected.has(o.id) && !!o.cnpj).length
                    return (
                      <Button
                        variant="outline" size="sm" className="h-8 text-xs"
                        disabled={!!cnpjProgress || cnpjEligibleCount === 0}
                        onClick={bulkEnrichCnpj}
                        title={cnpjEligibleCount > 0
                          ? 'Enriquece dados da empresa a partir do CNPJ já cadastrado (limite de 10/min da API pública)'
                          : 'Nenhum selecionado tem CNPJ cadastrado — descubra primeiro via "Descobrir CNPJ"'}
                      >
                        {cnpjProgress
                          ? <><CircleNotch size={13} className="animate-spin" /> CNPJ {cnpjProgress.done}/{cnpjProgress.total}</>
                          : <><IdentificationCard size={13} /> Enriquecer CNPJ{cnpjEligibleCount > 0 ? ` (${cnpjEligibleCount})` : ''}</>
                        }
                      </Button>
                    )
                  })()}
                  <Button
                    variant="outline" size="sm" className="h-8 text-xs"
                    disabled={validatingWhatsApp || !connectedWaInstance}
                    onClick={bulkValidateWhatsApp}
                    title={connectedWaInstance ? 'Verifica se o número tem WhatsApp ativo' : 'Nenhuma instância de WhatsApp conectada'}
                  >
                    {validatingWhatsApp ? <CircleNotch size={13} className="animate-spin" /> : <WhatsappLogo size={13} weight="fill" />}
                    {validatingWhatsApp ? 'Validando…' : 'Validar WhatsApp'}
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
```

- [ ] **Step 5: Renderizar o picker de e-mail ambíguo**

Localizar o final do JSX do componente `Radar.tsx` (procure o último `</div>` de fechamento antes do `)` final da função `Radar`, ou qualquer outro modal já renderizado no nível raiz do componente, como referência de onde outros diálogos deste arquivo já ficam). Adicionar, ao lado dos demais diálogos de nível raiz já existentes no componente:

```tsx
      <AmbiguousEmailPickerDialog
        queue={ambiguousEmailQueue}
        onChange={setAmbiguousEmailQueue}
        onApply={applyAmbiguousEmailPicks}
        onClose={() => setAmbiguousEmailQueue([])}
      />
```

- [ ] **Step 6: Verificar que o TypeScript compila**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx tsc --noEmit -p tsconfig.app.json 2>&1 | grep -i "Radar.tsx"`
Expected: sem erro novo.

- [ ] **Step 7: Commit**

```bash
git add src/pages/Radar.tsx
git commit -m "feat(radar): adiciona botoes de enriquecimento (email, CNPJ, WhatsApp) na selecao"
```

---

### Task 6: Verificação ao vivo completa (dev server + navegador)

**Files:** nenhum novo — só verificação manual das Tasks 1-5.

- [ ] **Step 1: Subir o dev server**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npm run dev`

- [ ] **Step 2: `/leads` — confirmar zero regressão**

Selecionar 1+ leads. Testar os 4 botões (Buscar e-mails, Descobrir CNPJ, Enriquecer CNPJ, Validar WhatsApp) e confirmar que continuam idênticos a antes da refatoração (mesmos toasts, mesmo comportamento, mesmo rate limit percebido). Se aparecer o picker de e-mail ambíguo, confirmar que abre e aplica corretamente.

- [ ] **Step 3: `/radar` — badges**

Abrir a Caixa de Oportunidades. Confirmar que oportunidades sem nenhum dado extra (a maioria, recém-capturadas) não mostram nenhum badge estranho/vazio — o card deve ficar visualmente igual a antes.

- [ ] **Step 4: `/radar` — enriquecer e conferir badge aparecendo**

Selecionar uma oportunidade com site `.br`. Clicar "Descobrir CNPJ" e/ou "Buscar e-mails". Confirmar que os badges (CNPJ, e-mail estimado) aparecem no card imediatamente após a operação, sem precisar recarregar a página.

- [ ] **Step 5: `/radar` — exclusividade da seleção**

Confirmar que os 4 botões de enriquecimento só aparecem quando `selected.size > 0` (nenhuma oportunidade marcada) — sem seleção, só "Recusar todas"/"Aceitar todos" devem aparecer.

- [ ] **Step 6: Aceitar e conferir persistência**

Com uma oportunidade já enriquecida (CNPJ e/ou e-mail descobertos no Radar), clicar "Aceitar". Abrir `/leads`, localizar o lead e confirmar que o CNPJ/e-mail continuam lá, sem precisar re-enriquecer.

- [ ] **Step 7: Console do navegador**

Abrir o DevTools (F12) durante os passos 2-6. Esperado: nenhum erro novo relacionado a `useLeadEnrichmentActions`, `AmbiguousEmailPickerDialog`, `LeadQualitySignals` ou às queries de Radar/Leads.
