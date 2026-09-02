import { useState, useEffect, useRef } from 'react'
import { X, MagnifyingGlass, Play, CheckCircle, XCircle } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/shared/lib/supabase'
import { buildOrIlikeTerm } from '@/shared/lib/postgrestEscape'
import { CustomSelect } from '@/shared/ui/custom-select'
import { ACTION_CONFIG, STATUS_OPTIONS } from '@/features/automations/Automations'
import type { DbTrigger, TriggerAction } from '@/shared/types/database'

// Fase 26.13 (Ultimate Code Review): não existia jeito de verificar se um
// gatilho dispararia pra um lead específico sem esperar um evento real —
// mesmo padrão do TestNodeModal (flow-editor), mas SEMPRE simulado: nenhuma
// ação é executada de verdade (sem envio de WhatsApp/e-mail, sem escrita em
// leads), só avalia as condições e lista o que rodaria.

type Lead = { id: string; name: string; email: string | null; phone: string | null }

type Props = {
  trigger: DbTrigger
  orgId: string
  onClose: () => void
}

type TestResult = {
  matched: boolean
  would_run_actions: TriggerAction[]
}

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string

export function TestTriggerModal({ trigger, orgId, onClose }: Props) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Lead[]>([])
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null)
  const [isTesting, setIsTesting] = useState(false)
  const [result, setResult] = useState<TestResult | null>(null)
  const [oldStatus, setOldStatus] = useState('')
  const [newStatus, setNewStatus] = useState('')
  const [addedTag, setAddedTag] = useState('')
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (query.trim().length < 2) {
      setResults([])
      return
    }
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(async () => {
      const q = buildOrIlikeTerm(query.trim())
      const { data, error } = await supabase
        .from('leads')
        .select('id, name, email, phone')
        .or(`name.ilike.${q},email.ilike.${q},phone.ilike.${q}`)
        .eq('org_id', orgId)
        .limit(8)
      if (!error && data) setResults(data as Lead[])
    }, 300)
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [query, orgId])

  async function handleTest() {
    if (!selectedLead) return
    setIsTesting(true)
    setResult(null)
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        toast.error('Sessão expirada. Faça login novamente.')
        return
      }

      const res = await fetch(`${SUPABASE_URL}/functions/v1/trigger-processor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          test_trigger: true,
          trigger_id: trigger.id,
          test_lead_id: selectedLead.id,
          old_status: trigger.event_type === 'lead_status_changed' ? (oldStatus || undefined) : undefined,
          new_status: trigger.event_type === 'lead_status_changed' ? (newStatus || undefined) : undefined,
          added_tag: trigger.event_type === 'tag_added' ? (addedTag.trim() || undefined) : undefined,
        }),
      })

      const json = await res.json()
      if (!res.ok) {
        toast.error(json.error ?? 'Erro ao testar gatilho')
        return
      }

      setResult({ matched: Boolean(json.matched), would_run_actions: (json.would_run_actions ?? []) as TriggerAction[] })
    } catch {
      toast.error('Erro de conexão ao testar o gatilho')
    } finally {
      setIsTesting(false)
    }
  }

  const needsStatusInputs = trigger.event_type === 'lead_status_changed'
  const needsTagInput = trigger.event_type === 'tag_added'

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="bg-card rounded-2xl shadow-2xl w-full max-w-md max-h-[85vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <div>
            <h3 className="text-sm font-semibold">Testar gatilho</h3>
            <p className="text-xs text-muted-foreground mt-0.5">{trigger.name}</p>
          </div>
          <button
            className="w-7 h-7 rounded-full bg-muted hover:bg-muted/80 flex items-center justify-center text-muted-foreground"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="p-4 flex flex-col gap-3">
          <p className="text-[11px] text-muted-foreground bg-muted/40 rounded-lg px-2.5 py-2">
            Sempre simulado — nenhuma ação real é executada (sem envio de WhatsApp/e-mail, sem gravação no lead).
          </p>

          {!selectedLead ? (
            <>
              <div className="relative">
                <MagnifyingGlass size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  autoFocus
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Buscar lead por nome, email ou telefone…"
                  className="w-full pl-7 pr-2 py-1.5 text-[12px] rounded-lg border border-input bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
                />
              </div>
              <div className="flex flex-col gap-1 max-h-[240px] overflow-y-auto">
                {results.map((lead) => (
                  <button
                    key={lead.id}
                    className="text-left px-2.5 py-1.5 rounded-lg hover:bg-muted border border-transparent hover:border-border"
                    onClick={() => setSelectedLead(lead)}
                  >
                    <p className="text-[12px] font-medium">{lead.name}</p>
                    <p className="text-[10px] text-muted-foreground">{lead.email ?? lead.phone ?? '—'}</p>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-muted/40 border">
                <div>
                  <p className="text-[12px] font-medium">{selectedLead.name}</p>
                  <p className="text-[10px] text-muted-foreground">{selectedLead.email ?? selectedLead.phone ?? '—'}</p>
                </div>
                <button
                  className="text-[10px] text-brand-blue hover:underline"
                  onClick={() => { setSelectedLead(null); setResult(null) }}
                >
                  Trocar
                </button>
              </div>

              {needsStatusInputs && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] text-muted-foreground">De (status anterior)</label>
                    <CustomSelect
                      value={oldStatus || '__none__'}
                      onValueChange={v => setOldStatus(v === '__none__' ? '' : v)}
                      size="sm"
                      options={[{ value: '__none__', label: '—' }, ...STATUS_OPTIONS]}
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-muted-foreground">Para (novo status)</label>
                    <CustomSelect
                      value={newStatus || '__none__'}
                      onValueChange={v => setNewStatus(v === '__none__' ? '' : v)}
                      size="sm"
                      options={[{ value: '__none__', label: '—' }, ...STATUS_OPTIONS]}
                    />
                  </div>
                </div>
              )}

              {needsTagInput && (
                <div>
                  <label className="text-[10px] text-muted-foreground">Tag adicionada (simulada)</label>
                  <input
                    type="text"
                    value={addedTag}
                    onChange={e => setAddedTag(e.target.value)}
                    placeholder="ex.: vip"
                    className="w-full px-2.5 py-1.5 text-[12px] rounded-lg border border-input bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
                  />
                </div>
              )}

              <button
                type="button"
                disabled={isTesting}
                onClick={handleTest}
                className="flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-brand-blue hover:bg-brand-blue/90 disabled:opacity-50 text-white text-[12px] font-medium"
              >
                <Play size={13} weight="fill" />
                {isTesting ? 'Testando…' : 'Executar teste'}
              </button>

              {result && (
                <div className="flex flex-col gap-2 rounded-xl border p-3">
                  <div className={`flex items-center gap-1.5 text-xs font-semibold ${result.matched ? 'text-green-600' : 'text-muted-foreground'}`}>
                    {result.matched ? <CheckCircle size={14} weight="fill" /> : <XCircle size={14} weight="fill" />}
                    {result.matched ? 'As condições casariam — o gatilho dispararia' : 'As condições NÃO casariam — o gatilho não dispararia'}
                  </div>
                  {result.matched && result.would_run_actions.length > 0 && (
                    <div className="flex flex-col gap-1">
                      <p className="text-[10px] text-muted-foreground uppercase tracking-wide font-semibold">Ações que rodariam</p>
                      {result.would_run_actions.map((a, i) => {
                        const cfg = ACTION_CONFIG[a.action_type]
                        const Icon = cfg?.icon
                        return (
                          <div key={i} className="flex items-center gap-2 text-[12px] px-2 py-1 rounded-lg bg-muted/40">
                            {Icon && <Icon size={13} className={cfg.color} />}
                            {cfg?.label ?? a.action_type}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
