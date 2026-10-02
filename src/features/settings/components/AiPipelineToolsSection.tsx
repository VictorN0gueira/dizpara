import { useState } from 'react'
import { toast } from 'sonner'
import { CircleNotch, GearSix, Robot } from '@phosphor-icons/react'
import { useOrg } from '@/app/providers/OrgContext'
import { usePipelineStages } from '@/features/pipeline/hooks/usePipelineStages'
import { DEFAULT_PIPELINE_STAGES } from '@/features/pipeline/components/pipelineDefaults'
import { canUseAiQualify } from '@/shared/lib/planFeatures'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { cn } from '@/shared/lib/utils'
import { AiStageRuleForm } from './AiStageRuleForm'
import { editableStagesForAi, ruleInputFor, summarizeRule, type AiStageRuleInput } from './aiStageRules'
import {
  useAiStageRules,
  useResetAiStageRule,
  useSaveAiStageRule,
  useSetAiPipelineToolsEnabled,
} from '../hooks/useAiPipelineTools'

export function AiPipelineToolsSection() {
  const { org, plan, refetch } = useOrg()
  const orgId = org?.id
  const enabled = org?.ai_pipeline_tools_enabled === true
  const planAllowsAi = canUseAiQualify(plan)

  // Fonte única de estágios ativos (usePipelineStages) -- nunca duplicar
  // essa query com outro shape sob a mesma chave (achado do Plano 1).
  const { data: stages = DEFAULT_PIPELINE_STAGES } = usePipelineStages(orgId)
  const { data: rules = [], isLoading: rulesLoading, isError: rulesError } = useAiStageRules(orgId)
  const toggleMutation = useSetAiPipelineToolsEnabled(refetch)
  const saveRule = useSaveAiStageRule(orgId)
  const resetRule = useResetAiStageRule(orgId)
  const [editingStatus, setEditingStatus] = useState<string | null>(null)

  const editableStages = editableStagesForAi(stages)
  const editingStage = editableStages.find(s => s.status === editingStatus) ?? null
  const editingRule = editingStage ? ruleInputFor(editingStage.status, rules) : null

  function handleToggle() {
    toggleMutation.mutate(!enabled, {
      onSuccess: (next) => toast.success(next
        ? 'IA liberada para organizar o funil.'
        : 'IA voltou ao modo clássico de qualificação.'),
      onError: (e: Error) => toast.error(`Não foi possível alterar: ${e.message}`),
    })
  }

  function handleSave(input: AiStageRuleInput) {
    if (!editingStage) return
    const label = editingStage.label
    saveRule.mutate({ status: editingStage.status, input }, {
      onSuccess: () => {
        toast.success(`Regra de "${label}" salva.`)
        setEditingStatus(null)
      },
      onError: (e: Error) => toast.error(`Erro ao salvar a regra: ${e.message}`),
    })
  }

  function handleReset() {
    if (!editingStage) return
    const label = editingStage.label
    resetRule.mutate(editingStage.status, {
      onSuccess: () => {
        toast.success(`"${label}" voltou à regra padrão.`)
        setEditingStatus(null)
      },
      onError: (e: Error) => toast.error(`Erro ao restaurar: ${e.message}`),
    })
  }

  // Achado real do dono (2026-10-02): a seção aparecia pro plano Básico
  // (desabilitada, com mensagem de upsell) -- pedido explícito pra NÃO
  // aparecer nesse plano, só em Starter/Pro/Business. Depois de todos os
  // hooks (Rules of Hooks) -- planAllowsAi pode mudar entre renders (ex.
  // org fazendo upgrade com a tela aberta), então o early return precisa
  // vir depois de toda chamada de hook, nunca antes.
  if (!planAllowsAi) return null

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b flex items-center gap-3">
        <div className="w-9 h-9 rounded-xl bg-violet-500/10 border border-violet-500/30 flex items-center justify-center flex-shrink-0">
          <Robot size={17} weight="fill" className="text-violet-600 dark:text-violet-400" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">IA organiza o funil</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Ligado, a IA qualificadora decide sozinha mover o lead de estágio, aplicar tag, anotar e corrigir dados
            — sempre dentro das regras de cada estágio. Ela nunca envia mensagens.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Permitir que a IA organize o funil"
          onClick={handleToggle}
          disabled={toggleMutation.isPending || !org}
          className={cn(
            'relative inline-flex h-5 w-9 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2',
            'disabled:cursor-not-allowed disabled:opacity-50',
            enabled ? 'bg-brand-blue' : 'bg-input',
          )}
        >
          <span
            aria-hidden
            className={cn(
              'pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm ring-0 transition-transform duration-200',
              enabled ? 'translate-x-4' : 'translate-x-0',
            )}
          />
        </button>
      </div>

      <div className="px-6 py-4 space-y-2">
        {/* planAllowsAi sempre true aqui -- early return acima já barrou o
            plano Básico antes de chegar neste JSX. */}
        {!enabled && (
          <p className="text-xs text-muted-foreground">
            Desligado: a IA continua qualificando do jeito clássico (só “Qualificado”/“Descartado” e tags fixas).
            As regras abaixo só valem com a chave ligada.
          </p>
        )}

        {rulesLoading ? (
          <div className="py-6 flex justify-center">
            <CircleNotch size={18} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : rulesError ? (
          <p className="text-xs text-destructive">Não foi possível carregar as regras por estágio.</p>
        ) : (
          editableStages.map(stage => {
            const { input, isDefault } = ruleInputFor(stage.status, rules)
            return (
              <div key={stage.status} className="flex items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5">
                <span aria-hidden className="h-2.5 w-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: stage.color }} />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{stage.label}</p>
                  <p className="text-xs text-muted-foreground truncate">{summarizeRule(input, isDefault)}</p>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={() => setEditingStatus(stage.status)}>
                  <GearSix size={13} />
                  Configurar
                </Button>
              </div>
            )
          })
        )}

        <p className="text-[11px] text-muted-foreground pt-1">
          Leads em “Descartado” ou “Vendido” nunca são alterados pela IA — só por uma pessoa.
        </p>
      </div>

      <Dialog
        open={editingStage !== null}
        onOpenChange={(open) => {
          // Achado MEDIUM da review (Task 22, react-reviewer): fechar via X/Esc/
          // clique fora enquanto salvar/restaurar está em voo não bloqueava --
          // o toast de resultado aparecia depois que a tela já "parecia" fechada.
          // A confirmação de descartar texto não salvo (dirty-check) fica pra
          // depois, fora de escopo desta rodada.
          if (open || saveRule.isPending || resetRule.isPending) return
          setEditingStatus(null)
        }}
      >
        <DialogContent>
          {editingStage && editingRule && (
            <>
              <DialogHeader>
                <DialogTitle>Regras da IA — {editingStage.label}</DialogTitle>
                <DialogDescription>O que a IA pode fazer enquanto o lead está neste estágio.</DialogDescription>
              </DialogHeader>
              <AiStageRuleForm
                key={editingStage.status}
                stageLabel={editingStage.label}
                initial={editingRule.input}
                isDefault={editingRule.isDefault}
                isSaving={saveRule.isPending || resetRule.isPending}
                onSave={handleSave}
                onReset={handleReset}
                onCancel={() => setEditingStatus(null)}
              />
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
