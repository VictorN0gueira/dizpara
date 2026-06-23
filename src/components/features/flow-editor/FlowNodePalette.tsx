import {
  UserPlus, ArrowsLeftRight, Tag, ChatCircle, ClipboardText,
  UsersThree, MegaphoneSimple, ArrowBendUpLeft, Clock, Play,
  User, Envelope, Globe, WhatsappLogo,
  GitBranch, ArrowsSplit, Timer, Robot, Cpu,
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
        transition-all hover:shadow-sm select-none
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
      <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1 mb-2">
        {title}
      </p>
      <div className="space-y-1.5">
        {children}
      </div>
    </div>
  )
}

export function FlowNodePalette() {
  return (
    <aside className="w-52 flex-shrink-0 bg-white border-r border-slate-200 overflow-y-auto">
      <div className="p-3">
        <p className="text-[11px] text-slate-400 mb-3">
          Arraste para o canvas
        </p>

        <Section title="Gatilhos">
          {TRIGGER_NODES.map(node => (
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

        <Section title="Ações">
          {ACTION_RESOURCES.map(r => (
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

        <Section title="Lógica">
          {LOGIC_NODES.map(node => (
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

        <Section title="Agente de IA">
          <PaletteItem
            type="ai_agent"
            label="Agente de IA"
            description="Orquestrador"
            icon="Robot"
            color="text-violet-600"
            bgColor="bg-violet-50"
            borderColor="border-violet-200"
          />
          <PaletteItem
            type="llm_model"
            label="Modelo de IA"
            description="LLM Provider"
            icon="Cpu"
            color="text-blue-600"
            bgColor="bg-blue-50"
            borderColor="border-blue-200"
          />
        </Section>
      </div>
    </aside>
  )
}
