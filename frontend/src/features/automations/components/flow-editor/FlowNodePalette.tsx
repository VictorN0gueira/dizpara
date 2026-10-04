import { useState } from 'react'
import {
  UserPlus, ArrowsLeftRight, Tag, ChatCircle, ClipboardText,
  UsersThree, MegaphoneSimple, ArrowBendUpLeft, Clock, Play,
  User, Envelope, Globe, WhatsappLogo,
  GitBranch, ArrowsSplit, Timer, Robot, Cpu,
  MagnifyingGlass,
} from '@phosphor-icons/react'
import { TRIGGER_NODES, LOGIC_NODES, ACTION_RESOURCES } from './types'

const PHOSPHOR_ICONS: Record<string, React.ElementType> = {
  UserPlus, ArrowsLeftRight, Tag, ChatCircle, ClipboardText,
  UsersThree, MegaphoneSimple, ArrowBendUpLeft, Clock, Play,
  User, Envelope, Globe, WhatsappLogo,
  GitBranch, ArrowsSplit, Timer, Robot, Cpu,
}

function PaletteItem({
  type,
  resource,
  label,
  icon,
  color,
  bgColor,
  borderColor,
}: {
  type: string
  resource?: string
  label: string
  description?: string
  icon: string
  color: string
  bgColor: string
  borderColor: string
}) {
  const Icon = PHOSPHOR_ICONS[icon] ?? Play

  const onDragStart = (event: React.DragEvent) => {
    event.dataTransfer.setData('application/reactflow-type', type)
    if (resource) event.dataTransfer.setData('application/reactflow-resource', resource)
    event.dataTransfer.effectAllowed = 'move'
  }

  return (
    <div
      draggable
      onDragStart={onDragStart}
      className={`
        flex items-center gap-2 px-2.5 py-2 rounded-lg border cursor-grab active:cursor-grabbing
        transition-all hover:shadow-sm hover:brightness-95 select-none
        ${bgColor} ${borderColor}
      `}
    >
      <Icon size={14} className={color} weight="bold" />
      <span className={`text-[11px] font-medium truncate ${color}`}>{label}</span>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-4">
      <p className="text-[10px] font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-widest px-1 mb-2">
        {title}
      </p>
      <div className="space-y-1.5">
        {children}
      </div>
    </div>
  )
}

export function FlowNodePalette() {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()

  const triggers = TRIGGER_NODES.filter(n => !q || n.label.toLowerCase().includes(q))
  const actions = ACTION_RESOURCES.filter(r => !q || r.label.toLowerCase().includes(q))
  const logic = LOGIC_NODES.filter(n => !q || n.label.toLowerCase().includes(q))
  const showAiAgent = !q || 'agente de ia'.includes(q) || 'ia'.includes(q)
  const nothingFound = q.length > 0 && triggers.length === 0 && actions.length === 0 && logic.length === 0 && !showAiAgent

  return (
    <aside className="w-52 flex-shrink-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-700 overflow-y-auto">
      <div className="p-3">
        <div className="relative mb-3">
          <MagnifyingGlass size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Buscar node…"
            className="w-full pl-7 pr-2 py-1.5 text-[11px] rounded-lg border border-slate-200 dark:border-slate-700
              bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200
              placeholder:text-slate-400 dark:placeholder:text-slate-500
              focus:outline-none focus:ring-2 focus:ring-blue-400/40"
          />
        </div>

        {nothingFound && (
          <p className="text-[11px] text-slate-400 dark:text-slate-500 text-center py-4">
            Nenhum node encontrado
          </p>
        )}

        {triggers.length > 0 && (
          <Section title="Gatilhos">
            {triggers.map(node => (
              <PaletteItem
                key={node.type}
                type={node.type}
                label={node.label}
                icon={node.icon}
                color={node.color}
                bgColor={node.bgColor}
                borderColor={node.borderColor}
              />
            ))}
          </Section>
        )}

        {actions.length > 0 && (
          <Section title="Ações">
            {actions.map(r => (
              <PaletteItem
                key={r.resource}
                type="action"
                resource={r.resource}
                label={r.label}
                icon={r.icon}
                color={r.color}
                bgColor={r.bgColor}
                borderColor={r.borderColor}
              />
            ))}
          </Section>
        )}

        {logic.length > 0 && (
          <Section title="Lógica">
            {logic.map(node => (
              <PaletteItem
                key={node.type}
                type={node.type}
                label={node.label}
                icon={node.icon}
                color={node.color}
                bgColor={node.bgColor}
                borderColor={node.borderColor}
              />
            ))}
          </Section>
        )}

        {showAiAgent && (
          <Section title="Agente de IA">
            <PaletteItem
              type="ai_agent"
              label="Agente de IA"
              description="Orquestrador"
              icon="Robot"
              color="text-violet-600 dark:text-violet-300"
              bgColor="bg-violet-50 dark:bg-violet-950/30"
              borderColor="border-violet-200 dark:border-violet-800"
            />
          </Section>
        )}
      </div>
    </aside>
  )
}
