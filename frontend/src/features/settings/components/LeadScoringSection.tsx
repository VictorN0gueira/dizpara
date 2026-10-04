import { useState, useEffect, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  Target, X, Plus, CircleNotch, ArrowsClockwise, Sparkle,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { invalidateLeads } from '@/shared/lib/invalidate'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import type { DbLeadScoringConfig, ScoringSensitivity } from '@/shared/types/database'

const SENSITIVITY_OPTIONS: { value: ScoringSensitivity; label: string; desc: string }[] = [
  { value: 'conservador', label: 'Conservador', desc: 'Scores mais próximos do meio — poucos leads chegam a "quente"' },
  { value: 'equilibrado', label: 'Equilibrado', desc: 'Distribuição padrão (recomendado)' },
  { value: 'agressivo',   label: 'Agressivo',   desc: 'Amplia os extremos — separa bem quentes de frios' },
]

export function LeadScoringSection() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()

  const [keywords, setKeywords] = useState<string[]>([])
  const [priorityTags, setPriorityTags] = useState<string[]>([])
  const [sensitivity, setSensitivity] = useState<ScoringSensitivity>('equilibrado')
  const [kwInput, setKwInput] = useState('')
  const [tagInput, setTagInput] = useState('')
  const hydratedRef = useRef(false)

  // Carrega config existente da org
  const { data: config, isLoading } = useQuery<DbLeadScoringConfig | null>({
    queryKey: ['lead-scoring-config', org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('lead_scoring_config')
        .select('*')
        .eq('org_id', org!.id)
        .maybeSingle()
      return data as DbLeadScoringConfig | null
    },
    enabled: !!org?.id,
  })

  // Hidrata o form apenas na primeira carga — evita sobrescrever edições do usuário em refetches
  useEffect(() => {
    if (config && !hydratedRef.current) {
      setKeywords(config.category_keywords ?? [])
      setPriorityTags(config.priority_tags ?? ['vip'])
      setSensitivity(config.sensitivity ?? 'equilibrado')
      hydratedRef.current = true
    }
  }, [config])

  const saveMutation = useMutation({
    mutationFn: async () => {
      // upsert — cria se não existe, atualiza se existe
      const { error } = await supabase.from('lead_scoring_config').upsert({
        org_id: org!.id,
        category_keywords: keywords,
        priority_tags: priorityTags,
        sensitivity,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'org_id' })
      if (error) throw new Error(error.message)
    },
    onSuccess: () => {
      toast.success('Configuração salva. Recalcule os scores para aplicar.')
      qc.invalidateQueries({ queryKey: ['lead-scoring-config'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const recalcMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('recalculate_all_lead_scores')
      if (error) throw new Error(error.message)
      return (data ?? 0) as number
    },
    onSuccess: (count) => {
      toast.success(`${count} lead${count !== 1 ? 's' : ''} recalculado${count !== 1 ? 's' : ''}`)
      invalidateLeads(qc)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  function addKeyword() {
    const v = kwInput.trim().toLowerCase()
    if (!v) return
    if (v.length > 50) { toast.error('Máximo 50 caracteres por palavra-chave'); return }
    if (keywords.length >= 50) { toast.error('Máximo 50 palavras-chave'); return }
    if (!keywords.includes(v)) setKeywords([...keywords, v])
    setKwInput('')
  }
  function addPriorityTag() {
    const v = tagInput.trim().toLowerCase()
    if (!v) return
    if (v.length > 50) { toast.error('Máximo 50 caracteres por tag de prioridade'); return }
    if (priorityTags.length >= 20) { toast.error('Máximo 20 tags de prioridade'); return }
    if (!priorityTags.includes(v)) setPriorityTags([...priorityTags, v])
    setTagInput('')
  }

  const dirty = config
    ? JSON.stringify({ keywords, priorityTags, sensitivity }) !==
      JSON.stringify({
        keywords: config.category_keywords ?? [],
        priorityTags: config.priority_tags ?? ['vip'],
        sensitivity: config.sensitivity ?? 'equilibrado',
      })
    : keywords.length > 0 || priorityTags.length > 0 || sensitivity !== 'equilibrado'

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      {dialog}
      <div className="px-6 py-4 border-b flex items-center gap-3">
        <div className="w-9 h-9 rounded-xl bg-brand-cyan/10 border border-brand-cyan/30 flex items-center justify-center flex-shrink-0">
          <Target size={17} weight="fill" className="text-brand-cyan" />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold">Lead Scoring</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Cada lead recebe um score 0–100 automático. Ajuste o que importa pro seu negócio.
          </p>
        </div>
      </div>

      {isLoading ? (
        <div className="py-10 flex justify-center">
          <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
        </div>
      ) : (
        <div className="divide-y">
          {/* Keywords da categoria */}
          <div className="px-6 py-5">
            <p className="text-sm font-semibold">Palavras-chave da sua categoria</p>
            <p className="text-xs text-muted-foreground mt-0.5 mb-3">
              Leads cuja categoria ou nome contém uma dessas palavras ganham até <strong>+20 pontos</strong>.
              Ex: se você vende pra restaurantes, adicione <em>restaurante</em>, <em>pizzaria</em>, <em>lanchonete</em>.
            </p>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {keywords.map(kw => (
                <span key={kw} className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-brand-cyan/10 text-brand-cyan text-xs font-medium border border-brand-cyan/20">
                  {kw}
                  <button onClick={() => setKeywords(keywords.filter(k => k !== kw))} className="hover:text-destructive">
                    <X size={10} weight="bold" />
                  </button>
                </span>
              ))}
              {keywords.length === 0 && (
                <span className="text-xs text-muted-foreground/60 italic">Nenhuma palavra-chave</span>
              )}
            </div>
            <div className="flex gap-2">
              <Input
                value={kwInput}
                onChange={e => setKwInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addKeyword() } }}
                placeholder="Digite e aperte Enter (ex: restaurante)"
                className="h-9 text-sm flex-1"
              />
              <Button size="sm" variant="outline" onClick={addKeyword} disabled={!kwInput.trim()}>
                <Plus size={13} /> Adicionar
              </Button>
            </div>
          </div>

          {/* Tags de prioridade */}
          <div className="px-6 py-5">
            <p className="text-sm font-semibold">Tags de prioridade</p>
            <p className="text-xs text-muted-foreground mt-0.5 mb-3">
              Leads com qualquer uma dessas tags ganham <strong>+20 pontos</strong>. Use pra marcar manualmente leads VIP.
            </p>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {priorityTags.map(tag => (
                <span key={tag} className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-brand-lime/15 text-brand-navy dark:text-brand-lime text-xs font-medium border border-brand-lime/30">
                  ⚡ {tag}
                  <button onClick={() => setPriorityTags(priorityTags.filter(t => t !== tag))} className="hover:text-destructive">
                    <X size={10} weight="bold" />
                  </button>
                </span>
              ))}
              {priorityTags.length === 0 && (
                <span className="text-xs text-muted-foreground/60 italic">Nenhuma tag de prioridade</span>
              )}
            </div>
            <div className="flex gap-2">
              <Input
                value={tagInput}
                onChange={e => setTagInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addPriorityTag() } }}
                placeholder="Digite e aperte Enter (ex: vip)"
                className="h-9 text-sm flex-1"
              />
              <Button size="sm" variant="outline" onClick={addPriorityTag} disabled={!tagInput.trim()}>
                <Plus size={13} /> Adicionar
              </Button>
            </div>
          </div>

          {/* Sensibilidade */}
          <div className="px-6 py-5">
            <p className="text-sm font-semibold mb-3">Sensibilidade do score</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {SENSITIVITY_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  onClick={() => setSensitivity(opt.value)}
                  className={`text-left p-3 rounded-xl border transition-colors ${
                    sensitivity === opt.value
                      ? 'border-brand-cyan bg-brand-cyan/5 ring-1 ring-brand-cyan/30'
                      : 'border-border hover:border-brand-cyan/40'
                  }`}
                >
                  <p className="text-sm font-semibold">{opt.label}</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">{opt.desc}</p>
                </button>
              ))}
            </div>
          </div>

          {/* Ações */}
          <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-3 bg-muted/20">
            <Button
              variant="outline"
              size="sm"
              onClick={() => confirm({
                title: 'Recalcular o score de todos os leads?',
                description: dirty
                  ? 'Atenção: você tem alterações não salvas. O recálculo usará a configuração salva anteriormente, não as mudanças atuais. Salve primeiro se quiser aplicar as novas configurações.'
                  : 'Aplica a configuração atual a toda a base. Pode levar alguns segundos se você tiver muitos leads.',
                confirmLabel: 'Recalcular agora',
                onConfirm: () => recalcMutation.mutate(),
              })}
              disabled={recalcMutation.isPending}
            >
              {recalcMutation.isPending
                ? <CircleNotch size={13} className="animate-spin" />
                : <ArrowsClockwise size={13} />}
              Recalcular todos os leads
            </Button>
            <Button
              size="sm"
              onClick={() => saveMutation.mutate()}
              disabled={!dirty || saveMutation.isPending}
            >
              {saveMutation.isPending
                ? <CircleNotch size={13} className="animate-spin" />
                : <Sparkle size={13} weight="fill" />}
              Salvar configuração
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
