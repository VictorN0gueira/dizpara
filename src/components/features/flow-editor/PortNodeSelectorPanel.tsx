import { X, Globe, Brain } from '@phosphor-icons/react'
import { ProviderIcon } from './ProviderIcon'
import { AI_PROVIDERS } from './ai-providers'
import type { PortType } from './FlowEditorContext'

interface Props {
  portType: PortType
  onSelect: (provider: string) => void
  onClose: () => void
}

const TOOLS_AVAILABLE: Array<{ id: string; label: string; description: string }> = [
  { id: 'http', label: 'HTTP Request', description: 'Requisição HTTP externa' },
]

const MEMORY_AVAILABLE: Array<{ id: string; label: string; description: string }> = [
  { id: 'simple_memory', label: 'Memória Simples', description: 'Histórico das últimas N mensagens do lead' },
]

const COMING_SOON: Record<string, Array<{ id: string; label: string; description: string }>> = {
  memory: [
    { id: 'postgres', label: 'Supabase / Postgres', description: 'Histórico persistente no banco Postgres' },
    { id: 'redis', label: 'Redis', description: 'Histórico em memória Redis' },
  ],
  tools: [
    { id: 'code', label: 'Código', description: 'Executar código JavaScript' },
  ],
}

export function PortNodeSelectorPanel({ portType, onSelect, onClose }: Props) {
  const title =
    portType === 'model' ? 'Selecionar Modelo de IA' :
    portType === 'memory' ? 'Selecionar Memória' : 'Selecionar Ferramenta'

  const comingSoonItems = COMING_SOON[portType] ?? []

  return (
    <div
      className="absolute inset-0 z-[100] flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="bg-[#1a1a2e] border border-slate-700 rounded-2xl shadow-2xl w-[480px] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-700/60">
          <h3 className="text-sm font-semibold text-white">{title}</h3>
          <button
            className="w-7 h-7 rounded-full bg-slate-800 hover:bg-slate-700 flex items-center justify-center text-slate-400 hover:text-white transition-colors"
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
                  className="flex items-center gap-3 p-3 rounded-xl bg-slate-800/60 border border-slate-700/50 hover:border-slate-500 hover:bg-slate-800 transition-all text-left"
                  onClick={() => onSelect(provider.key)}
                >
                  <div className="w-10 h-10 rounded-full shrink-0 flex items-center justify-center bg-slate-900 border border-slate-700">
                    <ProviderIcon provider={provider.key} size={22} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-white truncate">{provider.label}</p>
                    <p className="text-[10px] text-slate-400 truncate">
                      {provider.models[0]?.id ?? ''}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}

          {portType === 'tools' && (
            <div className="space-y-2">
              {TOOLS_AVAILABLE.map((tool) => (
                <button
                  key={tool.id}
                  className="w-full flex items-center gap-3 p-3 rounded-xl bg-slate-800/60 border border-cyan-700/40 hover:border-cyan-500/60 hover:bg-slate-800 transition-all text-left"
                  onClick={() => onSelect(tool.id)}
                >
                  <div className="w-10 h-10 rounded-full shrink-0 flex items-center justify-center bg-slate-900 border border-cyan-700/40">
                    <Globe size={20} color="#06b6d4" weight="bold" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-white truncate">{tool.label}</p>
                    <p className="text-[10px] text-slate-400 truncate">{tool.description}</p>
                  </div>
                </button>
              ))}
              {comingSoonItems.map((opt) => (
                <div
                  key={opt.id}
                  className="flex items-center gap-3 p-3 rounded-xl bg-slate-800/30 border border-slate-700/30 opacity-40"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-white">{opt.label}</p>
                    <p className="text-[10px] text-slate-400">{opt.description}</p>
                  </div>
                  <span className="ml-auto text-[9px] text-slate-500 uppercase tracking-wider shrink-0 border border-slate-600 rounded px-1.5 py-0.5">
                    Em breve
                  </span>
                </div>
              ))}
            </div>
          )}

          {portType === 'memory' && (
            <div className="space-y-2">
              {MEMORY_AVAILABLE.map((opt) => (
                <button
                  key={opt.id}
                  className="w-full flex items-center gap-3 p-3 rounded-xl bg-slate-800/60 border border-violet-700/40 hover:border-violet-500/60 hover:bg-slate-800 transition-all text-left"
                  onClick={() => onSelect(opt.id)}
                >
                  <div className="w-10 h-10 rounded-full shrink-0 flex items-center justify-center bg-slate-900 border border-violet-700/40">
                    <Brain size={20} color="#8b5cf6" weight="bold" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-white truncate">{opt.label}</p>
                    <p className="text-[10px] text-slate-400 truncate">{opt.description}</p>
                  </div>
                </button>
              ))}
              {comingSoonItems.map((opt) => (
                <div
                  key={opt.id}
                  className="flex items-center gap-3 p-3 rounded-xl bg-slate-800/30 border border-slate-700/30 opacity-40"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-white">{opt.label}</p>
                    <p className="text-[10px] text-slate-400">{opt.description}</p>
                  </div>
                  <span className="ml-auto text-[9px] text-slate-500 uppercase tracking-wider shrink-0 border border-slate-600 rounded px-1.5 py-0.5">
                    Em breve
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
