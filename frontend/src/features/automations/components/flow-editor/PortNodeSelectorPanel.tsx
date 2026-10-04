import { X, Globe, Brain, Calculator, Books, Plugs } from '@phosphor-icons/react'
import { ProviderIcon } from './ProviderIcon'
import { AI_PROVIDERS } from './ai-providers'
import type { PortType } from './FlowEditorContext'
import { NODE_ACCENT } from './theme'

interface Props {
  portType: PortType
  onSelect: (provider: string) => void
  onClose: () => void
}

const TOOLS_AVAILABLE: Array<{ id: string; label: string; description: string }> = [
  { id: 'http', label: 'HTTP Request', description: 'Requisição HTTP externa' },
  { id: 'calculator', label: 'Calculadora', description: 'Avalia expressões matemáticas (+ − × ÷)' },
  { id: 'knowledge_base', label: 'Base de Conhecimento', description: 'Busca em documentos da empresa (RAG)' },
  { id: 'mcp', label: 'MCP', description: 'Conecta a um servidor MCP externo' },
]

const TOOL_ICON: Record<string, React.ElementType> = { http: Globe, calculator: Calculator, knowledge_base: Books, mcp: Plugs }
const TOOL_ACCENT: Record<string, string> = { http: NODE_ACCENT.http, calculator: '#eab308', knowledge_base: '#22c55e', mcp: '#8b5cf6' }

const MEMORY_AVAILABLE: Array<{ id: string; label: string; description: string }> = [
  { id: 'simple_memory', label: 'Memória Simples', description: 'Histórico das últimas N mensagens do lead' },
]

export function PortNodeSelectorPanel({ portType, onSelect, onClose }: Props) {
  const title =
    portType === 'model' ? 'Selecionar Modelo de IA' :
    portType === 'memory' ? 'Selecionar Memória' : 'Selecionar Ferramenta'

  return (
    <div
      className="absolute inset-0 z-[100] flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="bg-card dark:bg-[#1a1a2e] border border-border dark:border-slate-700 rounded-2xl shadow-2xl w-[480px] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-border dark:border-slate-700/60">
          <h3 className="text-sm font-semibold text-foreground dark:text-white">{title}</h3>
          <button
            className="w-7 h-7 rounded-full bg-muted hover:bg-muted/70 dark:bg-slate-800 dark:hover:bg-slate-700 flex items-center justify-center text-muted-foreground hover:text-foreground dark:text-slate-400 dark:hover:text-white transition-colors"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="p-4 max-h-[400px] overflow-y-auto">
          {portType === 'model' && (
            <div className="grid grid-cols-2 gap-2">
              {AI_PROVIDERS.map((provider) => (
                <button
                  key={provider.key}
                  className="flex items-center gap-3 p-3 rounded-xl bg-muted dark:bg-slate-800/60 border border-border dark:border-slate-700/50 hover:border-muted-foreground/40 dark:hover:border-slate-500 hover:bg-muted dark:hover:bg-slate-800 transition-all text-left"
                  onClick={() => onSelect(provider.key)}
                >
                  <div className="w-10 h-10 rounded-full shrink-0 flex items-center justify-center bg-background dark:bg-slate-900 border border-border dark:border-slate-700">
                    <ProviderIcon provider={provider.key} size={22} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground dark:text-white truncate">{provider.label}</p>
                    <p className="text-[10px] text-muted-foreground dark:text-slate-400 truncate">
                      {provider.models[0]?.id ?? ''}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}

          {portType === 'tools' && (
            <div className="space-y-2">
              {TOOLS_AVAILABLE.map((tool) => {
                const Icon = TOOL_ICON[tool.id] ?? Globe
                const accent = TOOL_ACCENT[tool.id] ?? NODE_ACCENT.http
                return (
                  <button
                    key={tool.id}
                    className="w-full flex items-center gap-3 p-3 rounded-xl bg-muted dark:bg-slate-800/60 border border-cyan-300 dark:border-cyan-700/40 hover:border-cyan-400 dark:hover:border-cyan-500/60 hover:bg-muted dark:hover:bg-slate-800 transition-all text-left"
                    onClick={() => onSelect(tool.id)}
                  >
                    <div className="w-10 h-10 rounded-full shrink-0 flex items-center justify-center bg-background dark:bg-slate-900 border border-cyan-200 dark:border-cyan-700/40">
                      <Icon size={20} color={accent} weight="bold" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground dark:text-white truncate">{tool.label}</p>
                      <p className="text-[10px] text-muted-foreground dark:text-slate-400 truncate">{tool.description}</p>
                    </div>
                  </button>
                )
              })}
            </div>
          )}

          {portType === 'memory' && (
            <div className="space-y-2">
              {MEMORY_AVAILABLE.map((opt) => (
                <button
                  key={opt.id}
                  className="w-full flex items-center gap-3 p-3 rounded-xl bg-muted dark:bg-slate-800/60 border border-violet-300 dark:border-violet-700/40 hover:border-violet-400 dark:hover:border-violet-500/60 hover:bg-muted dark:hover:bg-slate-800 transition-all text-left"
                  onClick={() => onSelect(opt.id)}
                >
                  <div className="w-10 h-10 rounded-full shrink-0 flex items-center justify-center bg-background dark:bg-slate-900 border border-violet-200 dark:border-violet-700/40">
                    <Brain size={20} color="#8b5cf6" weight="bold" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground dark:text-white truncate">{opt.label}</p>
                    <p className="text-[10px] text-muted-foreground dark:text-slate-400 truncate">{opt.description}</p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
