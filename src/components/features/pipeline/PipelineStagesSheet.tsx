import { useState, useEffect, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowCounterClockwise, FloppyDisk, X, ArrowUp, ArrowDown } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { supabase } from '@/lib/supabase'
import type { LeadStatus } from '@/types/database'
import type { PipelineStage } from './KanbanBoard'

const PALETTE = [
  { color: '#09C0E0', label: 'Cyan' },
  { color: '#008BFE', label: 'Azul' },
  { color: '#22c55e', label: 'Verde' },
  { color: '#f59e0b', label: 'Âmbar' },
  { color: '#ef4444', label: 'Vermelho' },
  { color: '#a855f7', label: 'Roxo' },
  { color: '#0A0A93', label: 'Navy' },
  { color: '#a1a1aa', label: 'Zinc' },
]

const DEFAULTS: PipelineStage[] = [
  { status: 'novo',       label: 'Novo',       color: '#09C0E0', position: 0 },
  { status: 'em_contato', label: 'Em Contato', color: '#008BFE', position: 1 },
  { status: 'qualificado', label: 'Qualificado', color: '#22c55e', position: 2 },
  { status: 'descartado', label: 'Descartado', color: '#a1a1aa', position: 3 },
]

interface PipelineStagesSheetProps {
  open: boolean
  onClose: () => void
  orgId: string
}

export function PipelineStagesSheet({ open, onClose, orgId }: PipelineStagesSheetProps) {
  const qc = useQueryClient()
  const [draft, setDraft] = useState<PipelineStage[]>(DEFAULTS)
  const draftInitialized = useRef(false)

  // Fecha no Escape
  useEffect(() => {
    if (!open) return
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [open, onClose])

  // Quando o painel fecha, reseta a flag para que na próxima abertura o draft seja recarregado
  useEffect(() => {
    if (!open) draftInitialized.current = false
  }, [open])

  const { data: stagesData } = useQuery({
    queryKey: ['pipeline-stages', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('pipeline_stages')
        .select('*')
        .eq('org_id', orgId)
        .order('position')
      if (error) throw error
      const rows = (data ?? []) as PipelineStage[]
      return DEFAULTS.map(d => rows.find(r => r.status === d.status) ?? d)
    },
    enabled: open,
  })

  // Inicializa o draft apenas uma vez por abertura do painel — evita resetar edições em andamento
  // Ordenado por position: reflete a ordem real das colunas, não a ordem fixa de DEFAULTS.
  useEffect(() => {
    if (stagesData && !draftInitialized.current) {
      setDraft([...stagesData].sort((a, b) => a.position - b.position))
      draftInitialized.current = true
    }
  }, [stagesData])

  const saveMutation = useMutation({
    mutationFn: async (stages: PipelineStage[]) => {
      const rows = stages.map(s => ({
        org_id: orgId,
        status: s.status,
        label: s.label.trim() || (DEFAULTS.find(d => d.status === s.status)?.label ?? s.status),
        color: s.color,
        position: s.position,
      }))
      const { error } = await supabase.from('pipeline_stages').upsert(rows, { onConflict: 'org_id,status' })
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['pipeline-stages', orgId] })
      toast.success('Colunas atualizadas!')
      onClose()
    },
    onError: () => toast.error('Erro ao salvar colunas'),
  })

  function setLabel(status: LeadStatus, label: string) {
    setDraft(prev => prev.map(s => s.status === status ? { ...s, label } : s))
  }

  function setColor(status: LeadStatus, color: string) {
    setDraft(prev => prev.map(s => s.status === status ? { ...s, color } : s))
  }

  // Move a etapa no array e renumera position pra refletir a nova ordem visual —
  // nunca toca no campo status (só label/color/position são reordenáveis).
  function moveStage(index: number, direction: -1 | 1) {
    setDraft(prev => {
      const target = index + direction
      if (target < 0 || target >= prev.length) return prev
      const next = [...prev]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next.map((s, i) => ({ ...s, position: i }))
    })
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-end" onClick={onClose}>
      {/* Overlay */}
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" />

      {/* Painel lateral */}
      <div
        className="relative z-10 h-full w-80 sm:w-96 bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right duration-300"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border shrink-0">
          <h2 className="font-semibold text-base">Configurar colunas</h2>
          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onClose} aria-label="Fechar">
            <X size={16} />
          </Button>
        </div>

        {/* Conteúdo */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {draft.map((stage, index) => {
            const def = DEFAULTS.find(d => d.status === stage.status)!
            return (
              <div key={stage.status} className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <Label className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest">
                    {def.label}
                  </Label>
                  <div className="flex items-center gap-0.5">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-5 w-5"
                      disabled={index === 0}
                      onClick={() => moveStage(index, -1)}
                      aria-label={`Mover ${stage.label || def.label} pra cima`}
                    >
                      <ArrowUp size={11} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-5 w-5"
                      disabled={index === draft.length - 1}
                      onClick={() => moveStage(index, 1)}
                      aria-label={`Mover ${stage.label || def.label} pra baixo`}
                    >
                      <ArrowDown size={11} />
                    </Button>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <div
                    className="w-3 h-3 rounded-full shrink-0"
                    style={{ background: stage.color }}
                  />
                  <Input
                    value={stage.label}
                    onChange={e => setLabel(stage.status, e.target.value)}
                    className="h-8 text-sm flex-1"
                    maxLength={30}
                    placeholder={def.label}
                  />
                </div>
                <div className="flex gap-2 flex-wrap">
                  {PALETTE.map(p => (
                    <button
                      key={p.color}
                      title={p.label}
                      onClick={() => setColor(stage.status, p.color)}
                      className={[
                        'w-6 h-6 rounded-full border-2 transition-all duration-150',
                        stage.color === p.color
                          ? 'border-foreground scale-110 shadow-md'
                          : 'border-transparent hover:scale-105',
                      ].join(' ')}
                      style={{ background: p.color }}
                    />
                  ))}
                </div>
              </div>
            )
          })}
        </div>

        {/* Footer */}
        <div className="flex items-center gap-2 px-6 py-4 border-t border-border shrink-0">
          <Button
            variant="ghost"
            size="sm"
            className="gap-1.5 text-muted-foreground"
            onClick={() => setDraft(DEFAULTS)}
          >
            <ArrowCounterClockwise size={14} />
            Padrões
          </Button>
          <Button
            size="sm"
            className="gap-1.5 flex-1"
            onClick={() => saveMutation.mutate(draft)}
            disabled={saveMutation.isPending}
          >
            <FloppyDisk size={14} />
            {saveMutation.isPending ? 'Salvando…' : 'Salvar'}
          </Button>
        </div>
      </div>
    </div>
  )
}
