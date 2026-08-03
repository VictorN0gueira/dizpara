import { useState } from 'react'
import {
  X, MagnifyingGlass, User, Envelope, Globe, WhatsappLogo,
  Tag, UsersThree, MegaphoneSimple, GitBranch, ArrowsSplit, Timer, Robot,
} from '@phosphor-icons/react'
import { ACTION_RESOURCES, LOGIC_NODES } from './types'
import type { FlowNode } from './types'
import { NODE_ACCENT } from './theme'

const ICONS: Record<string, React.ElementType> = {
  User, Envelope, Globe, WhatsappLogo, Tag, UsersThree, MegaphoneSimple, GitBranch, ArrowsSplit, Timer, Robot,
}

interface Props {
  onSelect: (type: FlowNode['type'], resource?: string) => void
  onClose: () => void
}

export function EdgeInsertPanel({ onSelect, onClose }: Props) {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()

  const actions = ACTION_RESOURCES.filter(r => !q || r.label.toLowerCase().includes(q))
  const logic = LOGIC_NODES.filter(n => !q || n.label.toLowerCase().includes(q))
  const showAiAgent = !q || 'agente de ia'.includes(q) || 'ia'.includes(q)
  const nothingFound = q.length > 0 && actions.length === 0 && logic.length === 0 && !showAiAgent

  return (
    <div
      className="absolute inset-0 z-[100] flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="bg-card dark:bg-[#1a1a2e] border border-border dark:border-slate-700 rounded-2xl shadow-2xl w-[420px] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-border dark:border-slate-700/60">
          <h3 className="text-sm font-semibold text-foreground dark:text-white">Inserir nó na conexão</h3>
          <button
            className="w-7 h-7 rounded-full bg-muted hover:bg-muted/70 dark:bg-slate-800 dark:hover:bg-slate-700 flex items-center justify-center text-muted-foreground hover:text-foreground dark:text-slate-400 dark:hover:text-white transition-colors"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="p-4">
          <div className="relative mb-3">
            <MagnifyingGlass size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground dark:text-slate-500" />
            <input
              autoFocus
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Buscar node…"
              className="w-full pl-7 pr-2 py-1.5 text-[11px] rounded-lg border border-input dark:border-slate-700 bg-background dark:bg-slate-800 text-foreground dark:text-slate-200
                placeholder:text-muted-foreground dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/40"
            />
          </div>

          {nothingFound && (
            <p className="text-[11px] text-muted-foreground dark:text-slate-500 text-center py-4">Nenhum node encontrado</p>
          )}

          <div className="max-h-[360px] overflow-y-auto space-y-1.5">
            {actions.map(r => {
              const Icon = ICONS[r.icon] ?? Globe
              const accent = NODE_ACCENT[r.resource]
              return (
                <button
                  key={r.resource}
                  className="w-full flex items-center gap-3 p-2.5 rounded-xl bg-muted/60 dark:bg-slate-800/60 border border-border dark:border-slate-700/50
                    hover:border-muted-foreground/40 dark:hover:border-slate-500 hover:bg-muted dark:hover:bg-slate-800 transition-all text-left"
                  onClick={() => onSelect('action', r.resource)}
                >
                  <div
                    className="w-8 h-8 rounded-lg shrink-0 flex items-center justify-center bg-background dark:bg-slate-900"
                    style={{ border: `1px solid ${accent}55` }}
                  >
                    <Icon size={15} color={accent} weight="bold" />
                  </div>
                  <p className="text-[12px] font-medium text-foreground dark:text-white truncate">{r.label}</p>
                </button>
              )
            })}

            {logic.map(n => {
              const Icon = ICONS[n.icon] ?? GitBranch
              const accent = NODE_ACCENT[n.type as 'logic_if' | 'logic_switch' | 'logic_delay']
              return (
                <button
                  key={n.type}
                  className="w-full flex items-center gap-3 p-2.5 rounded-xl bg-muted/60 dark:bg-slate-800/60 border border-border dark:border-slate-700/50
                    hover:border-muted-foreground/40 dark:hover:border-slate-500 hover:bg-muted dark:hover:bg-slate-800 transition-all text-left"
                  onClick={() => onSelect(n.type as FlowNode['type'])}
                >
                  <div
                    className="w-8 h-8 rounded-lg shrink-0 flex items-center justify-center bg-background dark:bg-slate-900"
                    style={{ border: `1px solid ${accent}55` }}
                  >
                    <Icon size={15} color={accent} weight="bold" />
                  </div>
                  <p className="text-[12px] font-medium text-foreground dark:text-white truncate">{n.label}</p>
                </button>
              )
            })}

            {showAiAgent && (
              <button
                className="w-full flex items-center gap-3 p-2.5 rounded-xl bg-muted/60 dark:bg-slate-800/60 border border-violet-300 dark:border-violet-700/40
                  hover:border-violet-400 dark:hover:border-violet-500/60 hover:bg-muted dark:hover:bg-slate-800 transition-all text-left"
                onClick={() => onSelect('ai_agent')}
              >
                <div
                  className="w-8 h-8 rounded-lg shrink-0 flex items-center justify-center bg-background dark:bg-slate-900"
                  style={{ border: `1px solid ${NODE_ACCENT.ai_agent}55` }}
                >
                  <Robot size={15} color={NODE_ACCENT.ai_agent} weight="bold" />
                </div>
                <p className="text-[12px] font-medium text-foreground dark:text-white truncate">Agente de IA</p>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
