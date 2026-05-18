import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  EnvelopeSimple, CircleNotch, ShieldWarning, CheckCircle, Globe, X,
  Crown, Wrench, IdentificationCard, Question,
} from '@phosphor-icons/react'
import { supabase, db } from '@/lib/supabase'
import { invalidateLeads } from '@/lib/invalidate'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { DbLead } from '@/types/database'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string

interface FoundEmail {
  address: string
  role: 'administrative' | 'technical' | 'registrant' | 'abuse' | 'billing' | 'unknown'
  kind: 'owner' | 'hosting' | 'unknown'
  rank: number
}

interface EnrichResponse {
  supported: boolean
  domain: string
  emails?: FoundEmail[]
  reason?: string
  notice?: string
}

const ROLE_META: Record<FoundEmail['role'], { label: string; icon: React.ElementType }> = {
  registrant:     { label: 'Registrante',          icon: IdentificationCard },
  administrative: { label: 'Contato administrativo', icon: Crown },
  billing:        { label: 'Contato financeiro',   icon: IdentificationCard },
  abuse:          { label: 'Contato abuse',        icon: ShieldWarning },
  technical:      { label: 'Contato técnico',      icon: Wrench },
  unknown:        { label: 'Indefinido',           icon: Question },
}

export function LeadEmailEnrichmentDialog({
  lead, open, onClose,
}: {
  lead: DbLead
  open: boolean
  onClose: () => void
}) {
  const qc = useQueryClient()
  const [result, setResult] = useState<EnrichResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [applying, setApplying] = useState<string | null>(null)

  async function fetchEnrichment() {
    setError(null)
    setResult(null)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('Sessão inválida')
      const res = await fetch(`${SUPABASE_URL}/functions/v1/enrich-lead-email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ lead_id: lead.id }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
      setResult(data as EnrichResponse)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro desconhecido')
    }
  }

  const lookupMutation = useMutation({
    mutationFn: fetchEnrichment,
  })

  async function applyEmail(emailAddr: string) {
    setApplying(emailAddr)
    try {
      const { error: upErr } = await db
        .from('leads')
        .update({ email: emailAddr, email_source: 'rdap' })
        .eq('id', lead.id)
      if (upErr) throw upErr
      toast.success(`Email aplicado: ${emailAddr}`)
      invalidateLeads(qc)
      qc.invalidateQueries({ queryKey: ['lead-detail', lead.id] })
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao salvar')
    } finally {
      setApplying(null)
    }
  }

  function handleOpenChange(v: boolean) {
    if (!v) {
      setResult(null)
      setError(null)
      onClose()
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Globe size={18} className="text-brand-blue" weight="fill" />
            Buscar email do domínio
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Domain */}
          <div className="bg-muted/40 rounded-lg p-3 text-xs space-y-1">
            <p className="text-muted-foreground">Domínio do lead</p>
            <p className="font-mono font-semibold text-foreground">
              {lead.website ?? '—'}
            </p>
          </div>

          {!result && !lookupMutation.isPending && !error && (
            <>
              <p className="text-sm text-muted-foreground">
                Consulta o <strong>RDAP do Registro.br</strong> pra encontrar o email
                do dono do domínio. Funciona apenas pra <strong>.br</strong>.
              </p>
              <Button onClick={() => lookupMutation.mutate()} className="w-full">
                <EnvelopeSimple size={14} className="mr-1" />
                Buscar email no Registro.br
              </Button>
            </>
          )}

          {lookupMutation.isPending && (
            <div className="py-8 flex flex-col items-center gap-3">
              <CircleNotch size={28} className="animate-spin text-brand-blue" />
              <p className="text-sm text-muted-foreground">Consultando Registro.br...</p>
            </div>
          )}

          {error && (
            <div className="bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-lg p-3 space-y-2">
              <p className="text-sm font-semibold text-red-700 dark:text-red-400 flex items-center gap-1">
                <X size={14} weight="bold" /> Erro
              </p>
              <p className="text-xs text-red-700 dark:text-red-300">{error}</p>
              <Button size="sm" variant="outline" onClick={() => lookupMutation.mutate()}>
                Tentar novamente
              </Button>
            </div>
          )}

          {result && !result.supported && (
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg p-4">
              <p className="text-sm font-semibold text-amber-900 dark:text-amber-300 mb-1">
                Domínio não suportado
              </p>
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {result.reason ?? 'O Registro.br só tem dados de domínios .br'}
              </p>
            </div>
          )}

          {result?.supported && (!result.emails || result.emails.length === 0) && (
            <div className="bg-muted/40 rounded-lg p-4 text-center">
              <p className="text-sm font-semibold mb-1">Nenhum email encontrado</p>
              <p className="text-xs text-muted-foreground">
                {result.reason ?? 'O domínio existe mas não tem emails públicos.'}
              </p>
            </div>
          )}

          {result?.supported && result.emails && result.emails.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {result.emails.length} email{result.emails.length !== 1 ? 's' : ''} encontrado{result.emails.length !== 1 ? 's' : ''}
              </p>
              <div className="space-y-2 max-h-72 overflow-y-auto scrollbar-thin pr-1">
                {result.emails.map((em, i) => {
                  const meta = ROLE_META[em.role]
                  const isHosting = em.kind === 'hosting'
                  const isApplying = applying === em.address
                  return (
                    <div
                      key={`${em.address}-${i}`}
                      className={`flex items-start gap-3 p-3 rounded-xl border transition-colors ${
                        isHosting
                          ? 'bg-zinc-50 dark:bg-zinc-900/50 border-zinc-200 dark:border-zinc-800 opacity-70'
                          : 'bg-card border-brand-blue/30 hover:border-brand-blue/60'
                      }`}
                    >
                      <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
                        isHosting ? 'bg-zinc-200 dark:bg-zinc-800 text-muted-foreground' : 'bg-brand-blue/10 text-brand-blue'
                      }`}>
                        <meta.icon size={15} weight="fill" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-mono text-sm font-medium truncate">{em.address}</p>
                        <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                          <span className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                            {meta.label}
                          </span>
                          {isHosting && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 font-semibold">
                              Hospedagem — ignorar
                            </span>
                          )}
                          {!isHosting && em.rank <= 2 && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 font-semibold flex items-center gap-0.5">
                              <CheckCircle size={9} weight="fill" /> Provavelmente o dono
                            </span>
                          )}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant={isHosting ? 'ghost' : 'default'}
                        onClick={() => applyEmail(em.address)}
                        disabled={!!applying}
                        className="flex-shrink-0"
                      >
                        {isApplying ? <CircleNotch size={12} className="animate-spin" /> : 'Usar'}
                      </Button>
                    </div>
                  )
                })}
              </div>
              {result.notice && (
                <p className="text-[10px] text-muted-foreground/70 italic leading-relaxed">
                  {result.notice}
                </p>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
