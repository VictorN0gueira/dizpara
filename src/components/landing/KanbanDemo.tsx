import { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  DndContext,
  DragEndEvent,
  DragOverEvent,
  DragOverlay,
  DragStartEvent,
  PointerSensor,
  useSensor,
  useSensors,
  useDroppable,
  closestCenter,
} from '@dnd-kit/core'
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
  arrayMove,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  Lightning,
  Target,
  Bell,
  Robot,
} from '@phosphor-icons/react'

// ─── Types ────────────────────────────────────────────────────────────────────
type ColumnId = 'novo' | 'em_contato' | 'qualificado' | 'descartado'

interface LeadCard {
  id: string
  name: string
  score: number
  tags: string[]
  column: ColumnId
  borderColor: string
  scoreColor: string
}

interface Column {
  id: ColumnId
  label: string
  dot: string
  headerColor: string
  bg: string
  border: string
}

// ─── Static data ──────────────────────────────────────────────────────────────
const COLUMNS: Column[] = [
  { id: 'novo', label: 'Novo', dot: '#09C0E0', headerColor: '#09C0E0', bg: '#f0feff', border: '#09C0E020' },
  { id: 'em_contato', label: 'Em Contato', dot: '#008BFE', headerColor: '#008BFE', bg: '#eff6ff', border: '#008BFE20' },
  { id: 'qualificado', label: 'Qualificado', dot: '#22c55e', headerColor: '#22c55e', bg: '#f0fdf4', border: '#22c55e20' },
  { id: 'descartado', label: 'Descartado', dot: '#a1a1aa', headerColor: '#a1a1aa', bg: '#fafafa', border: '#a1a1aa20' },
]

const INITIAL_CARDS: LeadCard[] = [
  { id: 'c1', name: 'Clínica Saúde+', score: 87, tags: ['saúde', 'SP'], column: 'novo', borderColor: '#09C0E0', scoreColor: '#09C0E0' },
  { id: 'c2', name: 'Academia FitLife', score: 72, tags: ['fitness', 'RJ'], column: 'novo', borderColor: '#09C0E0', scoreColor: '#09C0E0' },
  { id: 'c3', name: 'Pet Shop Amigo', score: 65, tags: ['pet', 'BH'], column: 'novo', borderColor: '#09C0E0', scoreColor: '#09C0E0' },
  { id: 'c4', name: 'Studio Hair Art', score: 91, tags: ['beleza', 'RJ'], column: 'em_contato', borderColor: '#008BFE', scoreColor: '#008BFE' },
  { id: 'c5', name: 'Dental Prime', score: 78, tags: ['odonto', 'SP'], column: 'em_contato', borderColor: '#008BFE', scoreColor: '#008BFE' },
  { id: 'c6', name: 'Tech Repair NOW', score: 55, tags: ['tech', 'PE'], column: 'em_contato', borderColor: '#008BFE', scoreColor: '#008BFE' },
  { id: 'c7', name: 'Loja Moda Viva', score: 95, tags: ['moda', 'CE'], column: 'qualificado', borderColor: '#22c55e', scoreColor: '#22c55e' },
  { id: 'c8', name: 'Café Central', score: 83, tags: ['food', 'MG'], column: 'qualificado', borderColor: '#22c55e', scoreColor: '#22c55e' },
  { id: 'c9', name: 'Auto Mecânica JN', score: 34, tags: ['auto', 'RS'], column: 'descartado', borderColor: '#a1a1aa', scoreColor: '#a1a1aa' },
  { id: 'c10', name: 'Farmácia Popular', score: 28, tags: ['farma', 'BA'], column: 'descartado', borderColor: '#a1a1aa', scoreColor: '#a1a1aa' },
]

const FEATURE_CALLOUTS = [
  {
    icon: Lightning,
    color: '#008BFE',
    bg: 'rgba(0,139,254,0.1)',
    title: 'Automação inteligente',
    desc: 'Leads mudam de coluna automaticamente quando você dispara campanhas.',
  },
  {
    icon: Target,
    color: '#09C0E0',
    bg: 'rgba(9,192,224,0.1)',
    title: 'Arraste e solte',
    desc: 'Mova leads manualmente quando quiser. O pipeline se adapta ao seu ritmo.',
  },
  {
    icon: Bell,
    color: '#BCE34F',
    bg: 'rgba(188,227,79,0.15)',
    title: 'Gatilhos em tempo real',
    desc: 'Configure regras e o DizPara age na hora certa.',
  },
]

// ─── Draggable Card ───────────────────────────────────────────────────────────
function DraggableCard({ card, isDragging = false }: { card: LeadCard; isDragging?: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging: isSortableDragging } = useSortable({ id: card.id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isSortableDragging ? 0.4 : 1,
  }

  return (
    <div ref={setNodeRef} style={style} {...attributes} {...listeners}>
      <CardContent card={card} isDragging={isDragging} />
    </div>
  )
}

function CardContent({ card, isDragging = false }: { card: LeadCard; isDragging?: boolean }) {
  return (
    <div
      className="bg-white rounded-xl p-3 cursor-grab active:cursor-grabbing select-none"
      style={{
        border: '1px solid #e5e7eb',
        borderLeft: `3px solid ${card.borderColor}`,
        boxShadow: isDragging
          ? '0 12px 32px rgba(0,0,0,0.2)'
          : '0 1px 4px rgba(0,0,0,0.06)',
        transition: isDragging ? 'none' : 'box-shadow 0.2s',
      }}
    >
      <div className="flex items-center justify-between mb-2">
        <span className="text-[12px] font-bold text-gray-800 truncate pr-2">{card.name}</span>
        <span
          className="w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-extrabold text-white flex-shrink-0"
          style={{ background: card.scoreColor }}
        >
          {card.score}
        </span>
      </div>
      <div className="flex flex-wrap gap-1">
        {card.tags.map((tag) => (
          <span
            key={tag}
            className="text-[9px] font-semibold px-1.5 py-0.5 rounded-full"
            style={{ background: `${card.borderColor}18`, color: card.borderColor }}
          >
            {tag}
          </span>
        ))}
      </div>
    </div>
  )
}

// ─── Droppable Column ─────────────────────────────────────────────────────────
function DroppableColumn({
  column,
  cards,
  isOver,
}: {
  column: Column
  cards: LeadCard[]
  isOver: boolean
}) {
  const { setNodeRef } = useDroppable({ id: column.id })

  return (
    <div
      ref={setNodeRef}
      className="flex flex-col rounded-xl flex-1 min-w-0"
      style={{
        background: column.bg,
        border: `1px solid ${isOver ? column.dot : column.border}`,
        borderStyle: isOver ? 'dashed' : 'solid',
        minHeight: '320px',
        transition: 'border 0.2s',
      }}
    >
      {/* Column header */}
      <div className="flex items-center gap-2 px-3 py-2.5 border-b" style={{ borderColor: column.border }}>
        <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: column.dot }} />
        <span className="text-[11px] font-bold text-gray-700 flex-1">{column.label}</span>
        <span
          className="text-[10px] font-black px-1.5 py-0.5 rounded-full text-white"
          style={{ background: column.dot }}
        >
          {cards.length}
        </span>
      </div>

      {/* Cards */}
      <div className="flex flex-col gap-2 p-2 flex-1">
        <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
          {cards.map((card) => (
            <DraggableCard key={card.id} card={card} />
          ))}
        </SortableContext>
        {cards.length === 0 && (
          <div className="flex-1 flex items-center justify-center">
            <p className="text-[10px] text-gray-400 text-center leading-relaxed">
              Arraste um lead aqui
            </p>
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Main Component ───────────────────────────────────────────────────────────
export function KanbanDemo() {
  const [cards, setCards] = useState<LeadCard[]>(INITIAL_CARDS)
  const [activeCard, setActiveCard] = useState<LeadCard | null>(null)
  const [overId, setOverId] = useState<string | null>(null)
  const [showToast, setShowToast] = useState(false)
  const [autoMoved, setAutoMoved] = useState(false)

  // Auto-move demo: after 5s move "Academia FitLife" from Novo → Em Contato
  useEffect(() => {
    if (autoMoved) return
    const t = setTimeout(() => {
      setCards((prev) =>
        prev.map((c) =>
          c.id === 'c2'
            ? { ...c, column: 'em_contato', borderColor: '#008BFE', scoreColor: '#008BFE' }
            : c
        )
      )
      setShowToast(true)
      setAutoMoved(true)
      setTimeout(() => setShowToast(false), 3000)
    }, 5000)
    return () => clearTimeout(t)
  }, [autoMoved])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } })
  )

  const handleDragStart = (event: DragStartEvent) => {
    const card = cards.find((c) => c.id === event.active.id)
    setActiveCard(card ?? null)
  }

  const handleDragOver = (event: DragOverEvent) => {
    setOverId(event.over ? String(event.over.id) : null)
  }

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    setActiveCard(null)
    setOverId(null)

    if (!over) return

    const overId = String(over.id)
    const activeId = String(active.id)

    // Check if dropped over a column
    const targetColumn = COLUMNS.find((col) => col.id === overId)
    if (targetColumn) {
      setCards((prev) =>
        prev.map((c) => {
          if (c.id !== activeId) return c
          const col = targetColumn
          const newBorder = col.dot
          return { ...c, column: col.id, borderColor: newBorder, scoreColor: newBorder }
        })
      )
      return
    }

    // Dropped over another card — find its column and reorder
    const overCard = cards.find((c) => c.id === overId)
    const activeCard = cards.find((c) => c.id === activeId)
    if (!overCard || !activeCard) return

    if (activeCard.column !== overCard.column) {
      // Move to new column
      const col = COLUMNS.find((c) => c.id === overCard.column)
      const newBorder = col?.dot ?? activeCard.borderColor
      setCards((prev) => {
        const updated = prev.map((c) =>
          c.id === activeId ? { ...c, column: overCard.column, borderColor: newBorder, scoreColor: newBorder } : c
        )
        return updated
      })
    } else {
      // Reorder within same column
      const colCards = cards.filter((c) => c.column === activeCard.column)
      const oldIdx = colCards.findIndex((c) => c.id === activeId)
      const newIdx = colCards.findIndex((c) => c.id === overId)
      const reordered = arrayMove(colCards, oldIdx, newIdx)
      setCards((prev) => {
        const otherCards = prev.filter((c) => c.column !== activeCard.column)
        return [...otherCards, ...reordered]
      })
    }
  }

  return (
    <section
      id="pipeline"
      className="py-24 overflow-hidden"
      style={{ background: 'linear-gradient(180deg, #f0f4ff 0%, #ffffff 100%)' }}
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">

        {/* Header */}
        <div className="text-center mb-12">
          <span
            className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-widest px-3 py-1.5 rounded-full mb-4"
            style={{ background: 'rgba(10,10,147,0.08)', color: '#0A0A93' }}
          >
            Pipeline Automatizado
          </span>
          <h2 className="text-3xl sm:text-4xl font-bold text-foreground mb-4">
            Seu funil de vendas{' '}
            <span
              style={{
                background: 'linear-gradient(90deg, #008BFE, #09C0E0)',
                WebkitBackgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
              }}
            >
              se organiza sozinho.
            </span>
          </h2>
          <p className="text-muted-foreground max-w-xl mx-auto">
            Arraste os cards abaixo para explorar. Na prática, a IA move os leads automaticamente conforme você dispara campanhas.
          </p>
        </div>

        {/* Kanban board */}
        <div className="relative">
          {/* Auto-move toast */}
          <AnimatePresence>
            {showToast && (
              <motion.div
                initial={{ opacity: 0, y: -12, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -12, scale: 0.95 }}
                transition={{ duration: 0.25 }}
                className="absolute top-2 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-4 py-2 rounded-full shadow-lg text-white text-xs font-bold pointer-events-none"
                style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)', boxShadow: '0 8px 24px rgba(10,10,147,0.3)' }}
              >
                <Robot size={14} weight="fill" />
                ⚡ Automação disparada — Academia FitLife movida para Em Contato
              </motion.div>
            )}
          </AnimatePresence>

          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragEnd={handleDragEnd}
          >
            <div className="flex gap-3 overflow-x-auto pb-4" style={{ scrollbarWidth: 'thin' }}>
              {COLUMNS.map((col) => {
                const colCards = cards.filter((c) => c.column === col.id)
                const isOver = overId === col.id || colCards.some((c) => c.id === overId)
                return (
                  <div key={col.id} className="flex-1 min-w-[200px] max-w-[280px]">
                    <DroppableColumn column={col} cards={colCards} isOver={isOver} />
                  </div>
                )
              })}
            </div>

            <DragOverlay>
              {activeCard ? <CardContent card={activeCard} isDragging /> : null}
            </DragOverlay>
          </DndContext>
        </div>

        {/* Feature callouts */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mt-10">
          {FEATURE_CALLOUTS.map(({ icon: Icon, color, bg, title, desc }) => (
            <div
              key={title}
              className="flex items-start gap-4 p-5 rounded-2xl"
              style={{ background: bg, border: `1px solid ${color}20` }}
            >
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0"
                style={{ background: `${color}20` }}
              >
                <Icon size={20} weight="fill" style={{ color }} />
              </div>
              <div>
                <h4 className="text-sm font-bold text-foreground mb-1">{title}</h4>
                <p className="text-xs text-muted-foreground leading-relaxed">{desc}</p>
              </div>
            </div>
          ))}
        </div>

      </div>
    </section>
  )
}
