import { useState } from 'react'
import { ArrowLeft, ClockCounterClockwise, FloppyDisk, Play, Power } from '@phosphor-icons/react'
import { toast } from 'sonner'

type Props = {
  flowName: string
  enabled: boolean
  isSaving: boolean
  validationIssueCount: number
  onBack: () => void
  onSave: () => Promise<void>
  onToggleEnable: (enabled: boolean) => Promise<void>
  onRun?: () => void
  onOpenHistory: () => void
}

export function FlowEditorToolbar({ flowName, enabled, isSaving, validationIssueCount, onBack, onSave, onToggleEnable, onRun, onOpenHistory }: Props) {
  const [isToggling, setIsToggling] = useState(false)

  async function handleToggle() {
    if (isToggling) return
    if (!enabled && validationIssueCount > 0) {
      toast.error(
        validationIssueCount === 1
          ? 'O fluxo tem 1 pendência de configuração — corrija antes de ativar.'
          : `O fluxo tem ${validationIssueCount} pendências de configuração — corrija antes de ativar.`,
      )
      return
    }
    setIsToggling(true)
    try {
      await onToggleEnable(!enabled)
    } finally {
      setIsToggling(false)
    }
  }

  return (
    <div className="flex items-center gap-3 px-4 py-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-700 shadow-sm z-10">
      {/* Voltar */}
      <button
        onClick={onBack}
        className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors text-sm font-medium"
      >
        <ArrowLeft size={16} />
        <span className="hidden sm:inline">Fluxos</span>
      </button>

      <span className="text-slate-300 dark:text-slate-700">|</span>

      {/* Nome do fluxo */}
      <h1 className="text-slate-800 dark:text-slate-100 font-semibold text-sm flex-1 truncate">
        {flowName}
      </h1>

      {/* Status */}
      <div className={`flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full
        ${enabled ? 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-400' : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'}`}
      >
        <span className={`w-1.5 h-1.5 rounded-full ${enabled ? 'bg-green-500 animate-pulse' : 'bg-slate-400'}`} />
        {enabled ? 'Ativo' : 'Inativo'}
      </div>

      {/* Ativar/Desativar */}
      <button
        onClick={handleToggle}
        disabled={isToggling}
        title={!enabled && validationIssueCount > 0 ? 'Corrija as pendências de configuração antes de ativar' : undefined}
        className={`flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border transition-all disabled:opacity-50
          ${enabled
            ? 'border-red-200 text-red-600 hover:bg-red-50'
            : !enabled && validationIssueCount > 0
              ? 'border-slate-200 dark:border-slate-700 text-slate-400 dark:text-slate-500 cursor-not-allowed hover:bg-transparent'
              : 'border-green-200 text-green-600 hover:bg-green-50'
          }`}
      >
        <Power size={14} />
        {isToggling ? '…' : enabled ? 'Desativar' : 'Ativar'}
      </button>

      {/* Executar */}
      {onRun && (
        <button
          onClick={onRun}
          className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg
            bg-violet-600 hover:bg-violet-700 text-white transition-colors"
        >
          <Play size={14} weight="fill" />
          Executar
        </button>
      )}

      {/* Histórico */}
      <button
        onClick={onOpenHistory}
        className="flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg
          border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300
          hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
      >
        <ClockCounterClockwise size={14} />
        Histórico
      </button>

      {/* Salvar */}
      <button
        onClick={onSave}
        disabled={isSaving}
        className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg
          bg-blue-600 hover:bg-blue-700 text-white transition-colors disabled:opacity-50"
      >
        <FloppyDisk size={14} />
        {isSaving ? 'Salvando…' : 'Salvar'}
      </button>
    </div>
  )
}
