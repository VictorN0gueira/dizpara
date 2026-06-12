import { useState, useEffect, useRef, useCallback } from 'react'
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
  { id: 'novo',        label: 'Novo',        dot: '#09C0E0', headerColor: '#09C0E0', bg: '#f0feff', border: '#09C0E020' },
  { id: 'em_contato',  label: 'Em Contato',  dot: '#008BFE', headerColor: '#008BFE', bg: '#eff6ff', border: '#008BFE20' },
  { id: 'qualificado', label: 'Qualificado', dot: '#22c55e', headerColor: '#22c55e', bg: '#f0fdf4', border: '#22c55e20' },
  { id: 'descartado',  label: 'Descartado',  dot: '#a1a1aa', headerColor: '#a1a1aa', bg: '#fafafa', border: '#a1a1aa20' },
]

const COL_COLORS: Record<ColumnId, string> = {
  novo: '#09C0E0',
  em_contato: '#008BFE',
  qualificado: '#22c55e',
  descartado: '#a1a1aa',
}

const INITIAL_CARDS: LeadCard[] = [
  { id: 'c1',  name: 'Clínica Saúde+',    score: 87, tags: ['saúde', 'SP'],   column: 'novo',        borderColor: '#09C0E0', scoreColor: '#09C0E0' },
  { id: 'c2',  name: 'Academia FitLife',   score: 72, tags: ['fitness', 'RJ'], column: 'novo',        borderColor: '#09C0E0', scoreColor: '#09C0E0' },
  { id: 'c3',  name: 'Pet Shop Amigo',     score: 65, tags: ['pet', 'BH'],     column: 'novo',        borderColor: '#09C0E0', scoreColor: '#09C0E0' },
  { id: 'c4',  name: 'Studio Hair Art',    score: 91, tags: ['beleza', 'RJ'],  column: 'em_contato',  borderColor: '#008BFE', scoreColor: '#008BFE' },
  { id: 'c5',  name: 'Dental Prime',       score: 78, tags: ['odonto', 'SP'],  column: 'em_contato',  borderColor: '#008BFE', scoreColor: '#008BFE' },
  { id: 'c6',  name: 'Tech Repair NOW',    score: 55, tags: ['tech', 'PE'],    column: 'em_contato',  borderColor: '#008BFE', scoreColor: '#008BFE' },
  { id: 'c7',  name: 'Loja Moda Viva',     score: 95, tags: ['moda', 'CE'],    column: 'qualificado', borderColor: '#22c55e', scoreColor: '#22c55e' },
  { id: 'c8',  name: 'Café Central',       score: 83, tags: ['food', 'MG'],    column: 'qualificado', borderColor: '#22c55e', scoreColor: '#22c55e' },
  { id: 'c9',  name: 'Auto Mecânica JN',   score: 34, tags: ['auto', 'RS'],    column: 'descartado',  borderColor: '#a1a1aa', scoreColor: '#a1a1aa' },
  { id: 'c10', name: 'Farmácia Popular',   score: 28, tags: ['farma', 'BA'],   column: 'descartado',  borderColor: '#a1a1aa', scoreColor: '#a1a1aa' },
]

// Sequência de movimentos automáticos (delay em ms desde o início do ciclo)
const MOVES: Array<{ delay: number; cardId: string; to: ColumnId; msg: string }> = [
  { delay:  3000, cardId: 'c2', to: 'em_contato',  msg: 'Academia FitLife movida para Em Contato' },
  { delay:  6500, cardId: 'c1', to: 'em_contato',  msg: 'Clínica Saúde+ respondeu à campanha' },
  { delay: 10500, cardId: 'c4', to: 'qualificado', msg: 'Studio Hair Art qualificada pela IA' },
  { delay: 14000, cardId: 'c3', to: 'em_contato',  msg: 'Pet Shop Amigo entrou em contato' },
  { delay: 17500, cardId: 'c2', to: 'qualificado', msg: 'Academia FitLife — lead qualificado ✓' },
  { delay: 21000, cardId: 'c5', to: 'qualificado', msg: 'Dental Prime qualificado pela IA' },
  { delay: 24500, cardId: 'c1', to: 'qualificado', msg: 'Clínica Saúde+ pronto para fechar' },
]
const CYCLE_MS = 29000 // reset e reinicia após 29s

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

      <div className="flex flex-col gap-2 p-2 flex-1">
        <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
          <AnimatePresence>
            {cards.map((card) => (
              <motion.div
                key={card.id}
                layout
                initial={{ opacity: 0, y: -8, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                transition={{ duration: 0.28, ease: 'easeOut' }}
              >
                <DraggableCard card={card} />
              </motion.div>
            ))}
          </AnimatePresence>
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
  const [cards, setCards]           = useState<LeadCard[]>(INITIAL_CARDS)
  const [activeCard, setActiveCard] = useState<LeadCard | null>(null)
  const [overId, setOverId]         = useState<string | null>(null)
  const [toast, setToast]           = useState<string | null>(null)

  const isDraggingRef = useRef(false)
  const timersRef     = useRef<ReturnType<typeof setTimeout>[]>([])
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(null), 2800)
  }, [])

  const moveCard = useCallback((cardId: string, to: ColumnId, msg: string) => {
    if (isDraggingRef.current) return
    setCards(prev =>
      prev.map(c =>
        c.id === cardId
          ? { ...c, column: to, borderColor: COL_COLORS[to], scoreColor: COL_COLORS[to] }
          : c
      )
    )
    showToast(msg)
  }, [showToast])

  const startCycle = useCallback(() => {
    // Cancela timers anteriores
    timersRef.current.forEach(clearTimeout)
    timersRef.current = []

    // Reseta para estado inicial
    setCards(INITIAL_CARDS)

    // Agenda cada movimento do ciclo
    MOVES.forEach(({ delay, cardId, to, msg }) => {
      const t = setTimeout(() => moveCard(cardId, to, msg), delay)
      timersRef.current.push(t)
    })

    // Agenda próximo ciclo
    const loop = setTimeout(() => startCycle(), CYCLE_MS)
    timersRef.current.push(loop)
  }, [moveCard])

  // Inicia o loop na montagem
  useEffect(() => {
    const t = setTimeout(() => startCycle(), 500)
    return () => {
      clearTimeout(t)
      timersRef.current.forEach(clearTimeout)
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    }
  }, [startCycle])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } })
  )

  const handleDragStart = (event: DragStartEvent) => {
    isDraggingRef.current = true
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
    isDraggingRef.current = false

    if (!over) return

    const overIdStr  = String(over.id)
    const activeIdStr = String(active.id)

    const targetColumn = COLUMNS.find((col) => col.id === overIdStr)
    if (targetColumn) {
      setCards((prev) =>
        prev.map((c) => {
          if (c.id !== activeIdStr) return c
          return { ...c, column: targetColumn.id, borderColor: targetColumn.dot, scoreColor: targetColumn.dot }
        })
      )
      return
    }

    const overCard   = cards.find((c) => c.id === overIdStr)
    const activeCardObj = cards.find((c) => c.id === activeIdStr)
    if (!overCard || !activeCardObj) return

    if (activeCardObj.column !== overCard.column) {
      const col = COLUMNS.find((c) => c.id === overCard.column)
      const newBorder = col?.dot ?? activeCardObj.borderColor
      setCards((prev) =>
        prev.map((c) =>
          c.id === activeIdStr
            ? { ...c, column: overCard.column, borderColor: newBorder, scoreColor: newBorder }
            : c
        )
      )
    } else {
      const colCards = cards.filter((c) => c.column === activeCardObj.column)
      const oldIdx   = colCards.findIndex((c) => c.id === activeIdStr)
      const newIdx   = colCards.findIndex((c) => c.id === overIdStr)
      const reordered = arrayMove(colCards, oldIdx, newIdx)
      setCards((prev) => {
        const others = prev.filter((c) => c.column !== activeCardObj.column)
        return [...others, ...reordered]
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
            Arraste os cards abaixo para explorar. Na prática, a IA move os leads
            automaticamente conforme você dispara campanhas.
          </p>
        </div>

        {/* Kanban board */}
        <div className="relative">
          {/* Toast de automação */}
          <AnimatePresence>
            {toast && (
              <motion.div
                key={toast}
                initial={{ opacity: 0, y: -10, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -10, scale: 0.95 }}
                transition={{ duration: 0.22 }}
                className="absolute top-2 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-4 py-2 rounded-full shadow-lg text-white text-xs font-bold pointer-events-none whitespace-nowrap"
                style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)', boxShadow: '0 8px 24px rgba(10,10,147,0.3)' }}
              >
                <Robot size={14} weight="fill" />
                ⚡ {toast}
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
