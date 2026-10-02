import { useState, useEffect, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowCounterClockwise, FloppyDisk, X, ArrowUp, ArrowDown, Plus, Trash, Lock } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { CustomSelect } from '@/shared/ui/custom-select'
import { useOrg } from '@/app/providers/OrgContext'
import { supabase } from '@/shared/lib/supabase'
import type { PipelineStage } from './KanbanBoard'
import { DEFAULT_PIPELINE_STAGES } from './pipelineDefaults'
import { usePipelineStages } from '../hooks/usePipelineStages'
import { PipelineFollowupRuleForm } from './PipelineFollowupRuleForm'
import { DEFAULT_FOLLOWUP_RULE_INPUT } from './pipelineFollowupRules'
import {
  usePipelineFollowupRules,
  useSaveFollowupRule,
  useDeleteFollowupRule,
  useToggleFollowupRule,
} from '../hooks/usePipelineFollowupRules'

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

const DEFAULTS = DEFAULT_PIPELINE_STAGES
const VENDIDO_STAGE: PipelineStage = { status: 'vendido', label: 'Vendido', color: '#10b981', position: 99, is_system: true, kind: 'ganho' }

// Achado real do dono testando ao vivo (2026-10-02): cliques repetidos em
// "Adicionar estágio" sem renomear o anterior criavam várias colunas
// idênticas "Novo estágio" -- migration 556 adicionou um índice único
// (org_id, lower(trim(label))) parcial pra bloquear isso no banco. Sem
// este helper, a violação chegava como o texto cru do Postgres
// ("duplicate key value violates unique constraint...").
// Achado real do dono testando ao vivo (2026-10-02, segunda rodada): o
// índice único acima faz o trabalho de IMPEDIR a duplicata, mas o usuário só
// descobre a colisão depois de clicar "Salvar" (ou na 2ª criação, se
// createStageMutation também colidir) -- melhor nem deixar a colisão
// acontecer. Gera "Novo estágio", depois "Novo estágio_1", "_2", "_3"...
// comparando como o índice do banco compara (trim+lowercase).
function nextAvailableStageLabel(existingLabels: readonly string[]): string {
  const taken = new Set(existingLabels.map(l => l.trim().toLowerCase()))
  const base = 'Novo estágio'
  if (!taken.has(base.toLowerCase())) return base
  let n = 1
  while (taken.has(`${base}_${n}`.toLowerCase())) n++
  return `${base}_${n}`
}

function stageErrorMessage(err: Error): string | null {
  if (err.message?.includes('pipeline_stages_org_label_unique_active')) {
    return 'Já existe uma coluna com esse nome — renomeie antes de criar ou salvar outra.'
  }
  return err.message || null
}

// Colunas de pipeline dinâmicas (migration 546/547/548): o estágio de
// entrada ('novo') fica sempre travado na primeira posição; os estágios
// terminais (kind='ganho'/'perda' -- qualificado/descartado/vendido) ficam
// sempre travados no fim. Só o meio (em_contato + customizados, todos
// kind='em_andamento') é reordenável -- evita que um reorder acidental
// faça "Qualificado" deixar de ser a última etapa antes do fechamento.
function isLocked(stage: Pick<PipelineStage, 'kind'>): boolean {
  return stage.kind === 'entrada' || stage.kind === 'ganho' || stage.kind === 'perda'
}

function reindexPositions(stages: PipelineStage[]): PipelineStage[] {
  return stages.map((s, i) => ({ ...s, position: i }))
}

// Mesmo recorte de terminal do backend (ai_pipeline_stage_rules/AI_LOCKED_STAGES
// no Plano 2 já duplicam a mesma constante do lado frontend -- consistente).
const FOLLOWUP_LOCKED_STAGES = new Set(['descartado', 'vendido'])

// Este projeto não tem um hook compartilhado pra email_configs/
// whatsapp_instances -- Automations.tsx:302-303 busca direto via
// supabase.from(...) inline, sem abstração. Segue o mesmo padrão aqui,
// mas via useQuery (convenção já usada pelos hooks da Task 11, mais
// idiomático que Promise.allSettled cru pra uma feature nova).
// Achado real da review da Task 13: sem o filtro de verificação, uma regra
// podia ser salva apontando pra um e-mail não verificado, que nunca entrega
// de verdade -- mesmo filtro já usado no seletor equivalente de
// CampaignCreateModal.tsx:626.
function useEmailConfigOptions(orgId: string | undefined) {
  return useQuery({
    queryKey: ['email-configs-options', orgId],
    queryFn: async () => {
      const { data, error } = await supabase.from('email_configs').select('id, name, from_email').eq('org_id', orgId as string).eq('is_verified', true)
      if (error) throw error
      return (data ?? []).map(c => ({ id: c.id, label: c.name || c.from_email }))
    },
    enabled: !!orgId,
  })
}

// Achado real da review da Task 13: sem o filtro de status, uma regra podia
// ficar apontando pra uma instância desconectada/com erro, falhando o envio
// silenciosamente -- mesmo filtro já usado no seletor equivalente de
// CampaignCreateModal.tsx:641.
//
// Instâncias Meta (provider='meta_official') voltaram a aparecer na lista
// (o Fix 6 da review final as excluía temporariamente) -- agora que o
// formulário tem um seletor de template aprovado + validação exigindo
// template pra API oficial (achado real do dono testando ao vivo), não há
// mais motivo pra escondê-las.
function useWhatsappInstanceOptions(orgId: string | undefined) {
  return useQuery({
    queryKey: ['whatsapp-instances-options', orgId],
    queryFn: async () => {
      const { data, error } = await supabase.from('whatsapp_instances').select('id, instance_name, phone_number, provider').eq('org_id', orgId as string).eq('status', 'connected')
      if (error) throw error
      return (data ?? []).map(i => ({ id: i.id, label: i.instance_name || i.phone_number || i.id, provider: i.provider }))
    },
    enabled: !!orgId,
  })
}

// Templates aprovados/em análise da org inteira (mesmo padrão de
// Automations.tsx:260 e CampaignCreateModal.tsx:836 -- 'pending' incluído
// porque o usuário pode vincular um template ainda em análise, o backend
// pausa o envio até aprovar). Filtrado por instância no próprio formulário
// (templatesForInstance), não na query -- a instância escolhida muda
// dentro do form, sem round-trip novo ao banco a cada troca.
function useApprovedWhatsappTemplates(orgId: string | undefined) {
  return useQuery({
    queryKey: ['whatsapp-templates-options', orgId],
    queryFn: async () => {
      const { data, error } = await supabase.from('whatsapp_templates').select('id, name, instance_id, status').eq('org_id', orgId as string).in('status', ['approved', 'pending'])
      if (error) throw error
      return (data ?? []).map(t => ({ id: t.id, label: t.name, instance_id: t.instance_id, status: t.status }))
    },
    enabled: !!orgId,
  })
}

// Container (dados + toasts) da seção de follow-up automático dentro do
// editor de UM estágio específico. Só visível pra estágios não-terminais
// (FOLLOWUP_LOCKED_STAGES) -- não faz sentido agendar follow-up pra um lead
// que já saiu do funil (descartado/vendido).
//
// Nota de revisão (Task 12 -> Task 13): PipelineFollowupRuleForm usa
// `useState<FollowupRuleInput>(initial)` que só semeia o estado no mount.
// Aqui isso não é um problema real porque o form só é renderizado quando
// `editingRuleId === 'new'` -- não existe fluxo de "editar regra existente"
// nesta seção (as linhas da lista só têm Ativar/Pausar/Excluir). O ternário
// alterna entre <PipelineFollowupRuleForm> e <button>, tipos de elemento
// diferentes na mesma posição -- toda vez que a seção fecha (onSave/onCancel
// chamam setEditingRuleId(null)) o form é desmontado de verdade, e reabrir
// monta uma instância NOVA. Mesmo sem isso, `initial` é sempre o mesmo
// `DEFAULT_FOLLOWUP_RULE_INPUT` estático -- nunca há estado "antigo" de uma
// regra diferente pra vazar. Por isso nenhum `key` adicional é necessário
// aqui (diferente de AiStageRuleForm em AiPipelineToolsSection.tsx:172, que
// precisa de `key={editingStage.status}` porque reusa o MESMO Dialog pra
// estágios diferentes).
function PipelineFollowupSection({ status, kind }: { status: string; kind: string | null }) {
  const { org } = useOrg()
  const orgId = org?.id
  // Fix 9 (IMPORTANT, review final): antes só `data: rules = []` era
  // desestruturado -- se a query falhasse, a seção parecia "sem regras" (fácil
  // de confundir com "nenhuma configurada ainda"), e o usuário podia criar
  // uma regra duplicada pensando que não existia nenhuma.
  const { data: rules = [], isError, error } = usePipelineFollowupRules(orgId, status)
  const { data: emailConfigs = [] } = useEmailConfigOptions(orgId)
  const { data: whatsappInstances = [] } = useWhatsappInstanceOptions(orgId)
  const { data: templates = [] } = useApprovedWhatsappTemplates(orgId)
  const saveRule = useSaveFollowupRule(orgId, status)
  const deleteRule = useDeleteFollowupRule(orgId, status)
  const toggleRule = useToggleFollowupRule(orgId, status)
  const [editingRuleId, setEditingRuleId] = useState<string | null | 'new'>(null)
  // Achado real da review da Task 13: excluir ESTÁGIO já pede confirmação
  // inline (isDeleting/deletingStatus, acima) -- excluir uma REGRA de
  // follow-up não pedia nada, clique único e irreversível. Granularidade
  // própria (uma regra por vez), independente de `deletingStatus`.
  const [deletingRuleId, setDeletingRuleId] = useState<string | null>(null)

  // Achado HIGH da auditoria 2026-10-02: além dos 2 slugs de sistema, um
  // estágio CUSTOMIZADO terminal (kind='ganho'/'perda') também nunca recebe
  // follow-up -- mesmo recorte agora aplicado no backend (isStageEligibleForFollowup).
  if (FOLLOWUP_LOCKED_STAGES.has(status) || kind === 'ganho' || kind === 'perda') return null

  return (
    <div className="space-y-2 border-t pt-3 mt-3">
      <p className="text-xs font-medium text-muted-foreground">Follow-up automático</p>
      {isError && (
        <p className="text-xs text-destructive">
          Erro ao carregar regras de follow-up{error instanceof Error && error.message ? `: ${error.message}` : ''} — tente recarregar a página
        </p>
      )}
      {rules.map(rule => (
        <div key={rule.id} className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs rounded-lg border px-2 py-1.5">
            <span className="flex-1 truncate">{rule.channel_type === 'email' ? 'E-mail' : 'WhatsApp'} — {rule.trigger_type === 'immediate' ? 'imediato' : `${rule.delay_hours}h`}</span>
            <button
              type="button"
              onClick={() => toggleRule.mutate({ ruleId: rule.id, isActive: !rule.is_active }, {
                onError: (e: Error) => toast.error(e.message),
              })}
              className="underline"
            >
              {rule.is_active ? 'Pausar' : 'Ativar'}
            </button>
            <button type="button" onClick={() => setDeletingRuleId(rule.id)} className="underline text-destructive">Excluir</button>
          </div>
          {deletingRuleId === rule.id && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-2 space-y-1.5">
              <p className="text-xs text-muted-foreground">Excluir esta regra de follow-up?</p>
              <div className="flex gap-2 justify-end">
                <Button variant="ghost" size="sm" onClick={() => setDeletingRuleId(null)}>Cancelar</Button>
                <Button
                  size="sm" variant="destructive"
                  disabled={deleteRule.isPending}
                  onClick={() => deleteRule.mutate(rule.id, {
                    onSuccess: () => setDeletingRuleId(null),
                    onError: (e: Error) => toast.error(e.message),
                  })}
                >
                  {deleteRule.isPending ? 'Excluindo…' : 'Confirmar exclusão'}
                </Button>
              </div>
            </div>
          )}
        </div>
      ))}
      {editingRuleId === 'new' ? (
        <PipelineFollowupRuleForm
          initial={{ ...DEFAULT_FOLLOWUP_RULE_INPUT }}
          isSaving={saveRule.isPending}
          emailConfigs={emailConfigs}
          whatsappInstances={whatsappInstances}
          templates={templates}
          onSave={(input) => saveRule.mutate({ input }, {
            onSuccess: () => { toast.success('Regra de follow-up salva.'); setEditingRuleId(null) },
            onError: (e: Error) => toast.error(e.message),
          })}
          onCancel={() => setEditingRuleId(null)}
        />
      ) : (
        <button type="button" className="text-xs underline" onClick={() => setEditingRuleId('new')}>+ Adicionar follow-up</button>
      )}
    </div>
  )
}

interface PipelineStagesSheetProps {
  open: boolean
  onClose: () => void
  orgId: string
}

export function PipelineStagesSheet({ open, onClose, orgId }: PipelineStagesSheetProps) {
  const qc = useQueryClient()
  const [draft, setDraft] = useState<PipelineStage[]>(DEFAULTS)
  const draftInitialized = useRef(false)
  const [deletingStatus, setDeletingStatus] = useState<string | null>(null)
  const [reassignTo, setReassignTo] = useState('')

  useEffect(() => {
    if (!open) return
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [open, onClose])

  useEffect(() => {
    if (!open) { draftInitialized.current = false; setDeletingStatus(null) }
  }, [open])

  // Achado CRITICAL dos reviews (2026-10-01): esta query tinha a MESMA chave
  // de Pipeline.tsx mas um shape diferente -- as duas contaminavam o cache
  // uma da outra. Fonte única agora em usePipelineStages.
  const { data: stagesData } = usePipelineStages(orgId, { enabled: open })

  useEffect(() => {
    if (stagesData && !draftInitialized.current) {
      setDraft([...stagesData].sort((a, b) => a.position - b.position))
      draftInitialized.current = true
    }
  }, [stagesData])

  const hasVendido = draft.some(s => s.status === 'vendido')

  const saveMutation = useMutation({
    mutationFn: async (stages: PipelineStage[]) => {
      // Só label/cor/posição -- criação de estágio novo é uma mutation
      // própria (createStageMutation, abaixo), não passa por aqui. Todas as
      // linhas em `draft` já têm status real (atribuído pelo banco no
      // momento da criação), então upsert por (org_id,status) nunca cria
      // linha nova aqui -- só atualiza as 3 colunas editáveis, sem tocar em
      // is_system/kind/deleted_at (o upsert do supabase-js só escreve as
      // colunas enviadas).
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
    // Achado MEDIUM dos reviews: mensagem genérica descartava o err.message
    // real -- relevante porque o teto de 15 estágios (migration 549) lança
    // uma mensagem informativa ("limite de 15 estágios... atingido") que
    // ficava invisível, o usuário só via "Erro ao salvar colunas".
    onError: (err: Error) => toast.error(stageErrorMessage(err) ?? 'Erro ao salvar colunas'),
  })

  // Estágio novo: INSERT sem `status` -- o trigger generate_pipeline_stage_slug
  // (migration 546) gera o slug opaco no banco. Mutation própria (não entra
  // no draft como linha "pendente de status") pra nunca ter 2 linhas sem
  // identificador único coexistindo no draft local.
  //
  // Achado CRITICAL dos reviews: calcular a posição "final" aqui olhando só
  // os estágios não-travados colidia com a posição de um terminal já
  // existente (ex.: com só os 4 defaults, o novo estágio nascia em
  // position=2, igual à de "Qualificado") -- e essa duplicata ia direto pro
  // banco, persistida, mesmo sem o usuário clicar "Salvar". Fix: insere numa
  // posição temporária que nunca colide (sempre maior que qualquer position
  // real, que são pequenas e contíguas), e corrige de verdade no onSuccess.
  const TEMP_STAGE_POSITION = 1000
  const createStageMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase
        .from('pipeline_stages')
        .insert({ org_id: orgId, label: nextAvailableStageLabel(draft.map(s => s.label)), color: PALETTE[0].color, position: TEMP_STAGE_POSITION })
        .select('status, label, color, position, is_system, kind, deleted_at')
        .single()
      if (error) throw error
      return data as PipelineStage
    },
    onSuccess: async (created) => {
      const reindexed = reindexInMiddle([...draft, created])
      setDraft(reindexed)
      // Persiste a posição corrigida de verdade -- sem isso, a linha ficava
      // com a position temporária no banco até o próximo "Salvar" manual.
      await persistStagePositions(reindexed)
      qc.invalidateQueries({ queryKey: ['pipeline-stages', orgId] })
    },
    onError: (err: Error) => toast.error(stageErrorMessage(err) ?? 'Erro ao criar estágio'),
  })

  const activateVendidoMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase
        .from('pipeline_stages')
        .insert({ org_id: orgId, status: 'vendido', label: VENDIDO_STAGE.label, color: VENDIDO_STAGE.color, position: draft.length, is_system: true, kind: 'ganho' })
        .select('status, label, color, position, is_system, kind, deleted_at')
        .single()
      if (error) throw error
      return data as PipelineStage
    },
    onSuccess: (created) => {
      setDraft(prev => [...prev, created])
      qc.invalidateQueries({ queryKey: ['pipeline-stages', orgId] })
      toast.success('Coluna "Vendido" ativada!')
    },
    onError: (err: Error) => toast.error(stageErrorMessage(err) ?? 'Erro ao ativar coluna Vendido'),
  })

  const deleteStageMutation = useMutation({
    mutationFn: async ({ status, reassignTo }: { status: string; reassignTo: string }) => {
      const { error } = await supabase.rpc('delete_pipeline_stage', {
        p_org_id: orgId,
        p_status: status,
        p_reassign_to: reassignTo,
      })
      if (error) throw error
    },
    onSuccess: async (_data, { status }) => {
      // Mesma correção do create: persiste a reindexação de verdade, não só
      // no estado local -- senão a exclusão deixava lacunas de position no
      // banco até o próximo "Salvar" manual.
      const reindexed = reindexPositions(draft.filter(s => s.status !== status))
      setDraft(reindexed)
      await persistStagePositions(reindexed)
      qc.invalidateQueries({ queryKey: ['pipeline-stages', orgId] })
      qc.invalidateQueries({ queryKey: ['pipeline', orgId] })
      // Fix 4 (review final): delete_pipeline_stage (migration 555) agora
      // desativa no banco qualquer regra de follow-up órfã do estágio
      // excluído -- invalida por prefixo (a chave completa inclui orgId/
      // status variáveis, ver followupRulesQueryKey) pra UI refletir isso se
      // o usuário reabrir a lista de regras de outro estágio.
      qc.invalidateQueries({ queryKey: ['pipeline-followup-rules'] })
      setDeletingStatus(null)
      toast.success('Estágio excluído — leads realocados')
    },
    onError: (err: Error) => {
      // Achado HIGH dos reviews: sem isso, uma tentativa de excluir um
      // estágio que nunca vai funcionar (ex. de sistema) deixava o diálogo
      // de confirmação aberto pra sempre, convidando a clicar "Confirmar" em
      // loop sem nenhuma pista de que é permanente.
      setDeletingStatus(null)
      toast.error(err.message || 'Erro ao excluir estágio')
    },
  })

  // Persistência best-effort da reindexação (create/delete) -- se falhar,
  // loga e avisa, mas não desfaz a operação principal que já teve sucesso;
  // o próximo "Salvar" manual corrige qualquer position desatualizada.
  async function persistStagePositions(stages: PipelineStage[]) {
    const rows = stages.map(s => ({ org_id: orgId, status: s.status, label: s.label, color: s.color, position: s.position }))
    const { error } = await supabase.from('pipeline_stages').upsert(rows, { onConflict: 'org_id,status' })
    if (error) {
      console.error('[PipelineStagesSheet] falha ao persistir reindexação de position:', error.message)
      toast.error('A ordem das colunas pode estar incorreta — clique em Salvar para corrigir')
    }
  }

  // Reinsere o estágio recém-criado mantendo as travas de posição (entrada
  // sempre 0, terminais sempre no fim) -- reindexa tudo em sequência.
  function reindexInMiddle(stages: PipelineStage[]): PipelineStage[] {
    const start = stages.filter(s => s.kind === 'entrada')
    const end = stages.filter(s => s.kind === 'ganho' || s.kind === 'perda')
    const middle = stages.filter(s => !isLocked(s))
    return reindexPositions([...start, ...middle, ...end])
  }

  function setLabel(status: string, label: string) {
    setDraft(prev => prev.map(s => s.status === status ? { ...s, label } : s))
  }

  function setColor(status: string, color: string) {
    setDraft(prev => prev.map(s => s.status === status ? { ...s, color } : s))
  }

  // Só reordena dentro da faixa do meio (não-travados) -- novo sempre 0º,
  // terminais sempre últimos.
  function moveStage(status: string, direction: -1 | 1) {
    setDraft(prev => {
      const middleStatuses = prev.filter(s => !isLocked(s)).map(s => s.status)
      const idx = middleStatuses.indexOf(status)
      const targetIdx = idx + direction
      if (idx === -1 || targetIdx < 0 || targetIdx >= middleStatuses.length) return prev
      const reordered = [...middleStatuses]
      ;[reordered[idx], reordered[targetIdx]] = [reordered[targetIdx], reordered[idx]]
      const middleMap = new Map(prev.filter(s => !isLocked(s)).map(s => [s.status, s]))
      const start = prev.filter(s => s.kind === 'entrada')
      const end = prev.filter(s => s.kind === 'ganho' || s.kind === 'perda')
      const middle = reordered.map(st => middleMap.get(st)!)
      return reindexPositions([...start, ...middle, ...end])
    })
  }

  function startDelete(status: string) {
    const firstValidTarget = draft.find(s => s.status !== status && !isLocked(s))
      ?? draft.find(s => s.status === 'novo')
    setReassignTo(firstValidTarget?.status ?? 'novo')
    setDeletingStatus(status)
  }

  if (!open) return null

  const reassignOptions = draft
    .filter(s => s.status !== deletingStatus && !isLocked(s))
    .map(s => ({ value: s.status, label: s.label }))

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" />

      <div
        className="relative z-10 h-full w-80 sm:w-96 bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right duration-300"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-border shrink-0">
          <h2 className="font-semibold text-base">Configurar colunas</h2>
          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onClose} aria-label="Fechar">
            <X size={16} />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {draft.map((stage) => {
            const locked = isLocked(stage)
            const isDeleting = deletingStatus === stage.status
            const middleStatuses = draft.filter(s => !isLocked(s)).map(s => s.status)
            const middleIdx = middleStatuses.indexOf(stage.status)
            return (
              <div key={stage.status} className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <Label className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest flex items-center gap-1.5">
                    {stage.label}
                    {stage.is_system && (
                      <span title="Estágio de sistema — não pode ser excluído" className="inline-flex items-center gap-0.5 text-muted-foreground/70">
                        <Lock size={10} />
                      </span>
                    )}
                  </Label>
                  <div className="flex items-center gap-0.5">
                    {!locked && (
                      <>
                        <Button
                          variant="ghost" size="icon" className="h-5 w-5"
                          disabled={middleIdx <= 0}
                          onClick={() => moveStage(stage.status, -1)}
                          aria-label={`Mover ${stage.label} pra cima`}
                        >
                          <ArrowUp size={11} />
                        </Button>
                        <Button
                          variant="ghost" size="icon" className="h-5 w-5"
                          disabled={middleIdx === -1 || middleIdx >= middleStatuses.length - 1}
                          onClick={() => moveStage(stage.status, 1)}
                          aria-label={`Mover ${stage.label} pra baixo`}
                        >
                          <ArrowDown size={11} />
                        </Button>
                      </>
                    )}
                    {/* Achado HIGH dos reviews: o botão de excluir era gated
                        por `!locked` (baseado em `kind`), mas a trava real de
                        exclusão no banco é `is_system` -- "Em Contato" tem
                        kind='em_andamento' (não-locked, reordenável), mas é
                        is_system=true, então o botão aparecia ativo e
                        qualquer clique falhava sempre no servidor. */}
                    {!stage.is_system && (
                      <Button
                        variant="ghost" size="icon" className="h-5 w-5 text-destructive hover:text-destructive"
                        onClick={() => startDelete(stage.status)}
                        aria-label={`Excluir ${stage.label}`}
                      >
                        <Trash size={11} />
                      </Button>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded-full shrink-0" style={{ background: stage.color }} />
                  <Input
                    value={stage.label}
                    onChange={e => setLabel(stage.status, e.target.value)}
                    className="h-8 text-sm flex-1"
                    maxLength={30}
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
                        stage.color === p.color ? 'border-foreground scale-110 shadow-md' : 'border-transparent hover:scale-105',
                      ].join(' ')}
                      style={{ background: p.color }}
                    />
                  ))}
                </div>

                <PipelineFollowupSection status={stage.status} kind={stage.kind ?? null} />

                {isDeleting && (
                  <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 space-y-2">
                    <p className="text-xs text-muted-foreground">
                      Leads neste estágio serão movidos para:
                    </p>
                    <CustomSelect value={reassignTo} onValueChange={setReassignTo} options={reassignOptions} />
                    <div className="flex gap-2 justify-end">
                      <Button variant="ghost" size="sm" onClick={() => setDeletingStatus(null)}>Cancelar</Button>
                      <Button
                        size="sm" variant="destructive"
                        disabled={deleteStageMutation.isPending}
                        onClick={() => deleteStageMutation.mutate({ status: stage.status, reassignTo })}
                      >
                        {deleteStageMutation.isPending ? 'Excluindo…' : 'Confirmar exclusão'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}

          <Button
            variant="outline" size="sm" className="w-full gap-1.5"
            onClick={() => createStageMutation.mutate()}
            disabled={createStageMutation.isPending || draft.filter(s => !isLocked(s)).length >= 10}
          >
            <Plus size={14} />
            {createStageMutation.isPending ? 'Criando…' : 'Adicionar estágio'}
          </Button>

          {!hasVendido && (
            <Button
              variant="ghost" size="sm" className="w-full gap-1.5 text-muted-foreground"
              onClick={() => activateVendidoMutation.mutate()}
              disabled={activateVendidoMutation.isPending}
            >
              <Plus size={14} />
              {activateVendidoMutation.isPending ? 'Ativando…' : 'Ativar coluna Vendido'}
            </Button>
          )}
        </div>

        <div className="flex items-center gap-2 px-6 py-4 border-t border-border shrink-0">
          <Button
            variant="ghost" size="sm" className="gap-1.5 text-muted-foreground"
            title="Restaura label e cor dos estágios de sistema (não mexe em position nem em estágios customizados)"
            onClick={() => {
              setDraft(prev => prev.map(s => {
                // Achado HIGH dos reviews: espalhar o objeto DEFAULTS inteiro
                // (incluindo `position: 0/1/2/3` fixo) por cima do estágio de
                // sistema corrompia a ordem sempre que `em_contato` tivesse
                // sido reordenado pra conviver entre estágios customizados --
                // aqui só label/cor são tocados, nunca position.
                if (!s.is_system) return s
                const def = DEFAULTS.find(d => d.status === s.status)
                return def ? { ...s, label: def.label, color: def.color } : s
              }))
              // Achado real do dono (2026-10-02): quando os estágios de
              // sistema já estão nos padrões (caso comum -- ninguém mexeu
              // ainda), este botão é um no-op visual -- sem nenhum toast,
              // parecia quebrado ("clico e nada acontece"). Confirma sempre,
              // independente de ter mudado algo de verdade. Lembra também
              // que ainda falta "Salvar" (botão continua sem persistir
              // sozinho, por design -- mesmo padrão do resto do form).
              toast.success('Cores e nomes padrão restaurados — clique em "Salvar" pra confirmar.')
            }}
          >
            <ArrowCounterClockwise size={14} />
            Padrões
          </Button>
          <Button
            size="sm" className="gap-1.5 flex-1"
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
