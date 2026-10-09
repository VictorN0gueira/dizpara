import { useState, useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion'
import {
  WhatsappLogo,
  EnvelopeSimple,
  ArrowRight,
  Robot,
  CheckCircle,
  DeviceMobile,
  CursorClick,
} from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'

// ─── Types ────────────────────────────────────────────────────────────────────
type TabId = 'whatsapp' | 'email'

interface WaStep {
  id: number
  delayMs: number
  content: React.ReactNode
}

// ─── WhatsApp Simulation ──────────────────────────────────────────────────────
// 10s → 11,5s (Fase 14 da feature de mensagens interativas) — o passo 6 novo
// (clique em botão) precisa de espaço pra aparecer e ser lido antes do loop
// reiniciar.
const LOOP_DURATION_MS = 11_500

function WhatsAppMockup({ isPaused, prefersReduced }: { isPaused: boolean; prefersReduced: boolean }) {
  const [visibleSteps, setVisibleSteps] = useState<number[]>([])
  const [progress, setProgress] = useState(0)
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([])
  const rafRef = useRef<number | null>(null)
  const startRef = useRef<number | null>(null)
  const messagesRef = useRef<HTMLDivElement | null>(null)

  const steps: WaStep[] = [
    {
      id: 1,
      delayMs: 1000,
      content: (
        <div className="flex items-start gap-2">
          <div className="w-6 h-6 rounded-full bg-[#008BFE] flex items-center justify-center flex-shrink-0 mt-0.5">
            <Robot size={12} weight="fill" className="text-white" />
          </div>
          <div
            className="rounded-xl rounded-tl-sm px-3 py-2 max-w-[85%]"
            style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.1)' }}
          >
            <p className="text-[11px] text-[#4fc3f7] font-semibold mb-0.5">Sistema</p>
            <p className="text-[12px] text-white leading-relaxed">
              🚀 Campanha <span className="font-semibold text-[#BCE34F]">&apos;Promoção Maio&apos;</span> iniciada para 142 leads
            </p>
          </div>
        </div>
      ),
    },
    {
      id: 2,
      delayMs: 2000,
      content: (
        <div className="flex justify-end">
          <div
            className="rounded-xl rounded-tr-sm px-3 py-2 max-w-[85%]"
            style={{ background: 'rgba(37,211,102,0.18)', border: '1px solid rgba(37,211,102,0.3)' }}
          >
            {/* Imagem da campanha de exemplo (ilustração própria, public/campanha-promo.svg). width/height reservam o espaço e evitam
                salto de layout; a proporção 2:1 dá ~120px de altura dentro do balão. */}
            <img
              src="/campanha-promo.svg"
              alt="Imagem da campanha: paisagem ao entardecer com pins de mapa"
              width={640}
              height={320}
              loading="lazy"
              className="w-full h-auto rounded-lg mb-2"
            />
            <p className="text-[12px] text-white leading-relaxed">
              Olá, <span className="font-bold">*João!*</span> Temos uma promoção exclusiva para você esta semana. Confira agora 👇
            </p>
            {/* Botões de resposta rápida — mensagens interativas (Fase 14) */}
            <div className="flex flex-col gap-1 mt-2 pt-2" style={{ borderTop: '1px solid rgba(255,255,255,0.15)' }}>
              <span className="text-[11px] text-[#4fc3f7] text-center font-medium">✅ Tenho interesse</span>
              <span className="text-[11px] text-[#4fc3f7] text-center font-medium">🤔 Talvez depois</span>
            </div>
            <div className="flex items-center justify-end gap-1 mt-1">
              <CheckCircle size={10} weight="fill" className="text-white/50" />
            </div>
          </div>
        </div>
      ),
    },
    {
      id: 3,
      delayMs: 3500,
      content: (
        <div className="flex items-start gap-2">
          <div className="w-6 h-6 rounded-full bg-[#008BFE] flex items-center justify-center flex-shrink-0 mt-0.5">
            <Robot size={12} weight="fill" className="text-white" />
          </div>
          <div
            className="rounded-xl rounded-tl-sm px-3 py-2 max-w-[90%]"
            style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.1)' }}
          >
            <p className="text-[11px] text-white/70 leading-relaxed">
              ✓ Enviado para <span className="text-white font-semibold">47 leads</span> · 💬 <span className="text-[#4fc3f7] font-semibold">5</span> responderam
            </p>
          </div>
        </div>
      ),
    },
    {
      id: 4,
      delayMs: 5000,
      content: (
        <div className="flex items-start gap-2">
          <div className="w-6 h-6 rounded-full bg-[#25d366] flex items-center justify-center flex-shrink-0 mt-0.5">
            <DeviceMobile size={12} weight="fill" className="text-white" />
          </div>
          <div
            className="rounded-xl rounded-tl-sm px-3 py-2 max-w-[85%]"
            style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.1)' }}
          >
            <p className="text-[12px] text-white/80">📱 <span className="font-semibold text-white">Fernanda S.</span> respondeu</p>
          </div>
        </div>
      ),
    },
    {
      id: 5,
      delayMs: 6500,
      content: (
        <div className="flex items-start gap-2">
          <div className="w-6 h-6 rounded-full bg-[#25d366] flex items-center justify-center flex-shrink-0 mt-0.5">
            <DeviceMobile size={12} weight="fill" className="text-white" />
          </div>
          <div
            className="rounded-xl rounded-tl-sm px-3 py-2 max-w-[85%]"
            style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.1)' }}
          >
            <p className="text-[12px] text-white/80">📱 <span className="font-semibold text-white">Carlos M.</span> respondeu ✉️</p>
          </div>
        </div>
      ),
    },
    {
      id: 6,
      delayMs: 8000,
      content: (
        <div className="flex items-start gap-2">
          <div className="w-6 h-6 rounded-full bg-[#008BFE] flex items-center justify-center flex-shrink-0 mt-0.5">
            <CursorClick size={12} weight="fill" className="text-white" />
          </div>
          <div
            className="rounded-xl rounded-tl-sm px-3 py-2 max-w-[90%]"
            style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.1)' }}
          >
            <p className="text-[12px] text-white leading-relaxed">
              <span className="font-semibold text-white">Roberta P.</span> clicou em <span className="text-[#BCE34F] font-semibold">✅ Tenho interesse</span>
            </p>
            <p className="text-[11px] text-white/70 mt-0.5">Lead qualificado automaticamente, sem gastar cota de IA</p>
          </div>
        </div>
      ),
    },
  ]

  const startAnimation = () => {
    setVisibleSteps([])
    setProgress(0)
    startRef.current = performance.now()

    // Clear previous timers
    timersRef.current.forEach(clearTimeout)
    timersRef.current = []
    if (rafRef.current) cancelAnimationFrame(rafRef.current)

    // Schedule each step
    steps.forEach((step) => {
      const t = setTimeout(() => {
        setVisibleSteps((prev) => [...prev, step.id])
      }, step.delayMs)
      timersRef.current.push(t)
    })

    // Animate progress bar — preenche até o passo 6 (clique em botão) aparecer,
    // deixando ~2s de leitura antes do loop reiniciar (LOOP_DURATION_MS).
    const animateProgress = (now: number) => {
      const elapsed = now - (startRef.current ?? now)
      const pct = Math.min((elapsed / 9500) * 100, 100)
      setProgress(pct)
      if (pct < 100) {
        rafRef.current = requestAnimationFrame(animateProgress)
      }
    }
    rafRef.current = requestAnimationFrame(animateProgress)
  }

  useEffect(() => {
    // Quem pediu menos movimento no sistema vê a conversa inteira montada,
    // sem loop e sem barra de progresso correndo.
    if (prefersReduced) {
      setVisibleSteps(steps.map((s) => s.id))
      setProgress(100)
      return
    }
    // Pausado = seção fora da tela. A Landing tem ~20.000px de altura, então
    // sem isso os timers rodariam o tempo todo, gastando bateria no celular.
    if (isPaused) {
      timersRef.current.forEach(clearTimeout)
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      return
    }
    startAnimation()
    const loopTimer = setInterval(startAnimation, LOOP_DURATION_MS)
    return () => {
      clearInterval(loopTimer)
      timersRef.current.forEach(clearTimeout)
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    }
  // steps e startAnimation são recriados a cada render; incluí-los no array
  // reiniciaria o ciclo a cada render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPaused, prefersReduced])

  // Rola a lista até o fim a cada mensagem nova. A área tem altura FIXA
  // (ver abaixo), então isso rola por dentro do celular, sem mexer na altura
  // da página — era essa altura variável que fazia a Landing inteira subir e
  // descer ~540px a cada ciclo (medido em 2026-09-15, viewport 390x844).
  useEffect(() => {
    const el = messagesRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: prefersReduced ? 'auto' : 'smooth' })
  }, [visibleSteps, prefersReduced])

  return (
    <div
      className="w-full max-w-[320px] mx-auto rounded-[28px] overflow-hidden shadow-2xl"
      style={{
        background: '#0b141a',
        border: '1px solid rgba(255,255,255,0.08)',
        boxShadow: '0 24px 64px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.05)',
      }}
    >
      {/* Progress bar */}
      <div className="h-0.5 bg-white/10 relative overflow-hidden">
        <div
          className="h-full transition-none"
          style={{
            width: `${progress}%`,
            background: 'linear-gradient(90deg, #008BFE, #09C0E0)',
          }}
        />
      </div>

      {/* Header */}
      <div
        className="flex items-center gap-3 px-4 py-3"
        style={{ background: '#1f2c33', borderBottom: '1px solid rgba(255,255,255,0.06)' }}
      >
        <div className="relative">
          <div className="w-9 h-9 rounded-full flex items-center justify-center" style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}>
            <WhatsappLogo size={18} weight="fill" className="text-white" />
          </div>
          {/* Green pulsing dot */}
          <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-[#25d366] border-2 border-[#1f2c33] animate-pulse" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-white text-[13px] font-semibold leading-none mb-0.5">DizPara · Campanha ativa</p>
          <p className="text-[#25d366] text-[10px] font-medium">● online</p>
        </div>
      </div>

      {/* Messages — altura FIXA + rolagem interna (ver comentário do efeito acima) */}
      <div
        ref={messagesRef}
        className="px-3 py-4 space-y-3 h-[360px] overflow-y-auto [&::-webkit-scrollbar]:hidden"
        style={{ scrollbarWidth: 'none' }}
      >
        <AnimatePresence initial={false}>
          {steps
            .filter((s) => visibleSteps.includes(s.id))
            .map((step) => (
              <motion.div
                key={step.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3, ease: 'easeOut' }}
              >
                {step.content}
              </motion.div>
            ))}
        </AnimatePresence>
      </div>
    </div>
  )
}

// ─── Email Simulation ─────────────────────────────────────────────────────────
function EmailMockup() {
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    setExpanded(false)
    const t = setTimeout(() => setExpanded(true), 3000)
    return () => clearTimeout(t)
  }, [])

  return (
    <div
      className="w-full max-w-[320px] mx-auto rounded-2xl overflow-hidden shadow-xl"
      style={{ background: '#ffffff', border: '1px solid #e5e7eb' }}
    >
      {/* Email client header */}
      <div
        className="flex items-center gap-2 px-4 py-3"
        style={{ background: '#f8fafc', borderBottom: '1px solid #e5e7eb' }}
      >
        <EnvelopeSimple size={16} weight="fill" style={{ color: '#008BFE' }} />
        <span className="text-sm font-semibold text-gray-700">Caixa de Entrada</span>
        <span
          className="ml-auto text-[10px] font-bold px-1.5 py-0.5 rounded-full text-white"
          style={{ background: '#008BFE' }}
        >
          1
        </span>
      </div>

      {/* Email list item */}
      <div className="px-3 py-2" style={{ background: expanded ? '#EFF6FF' : 'white', transition: 'background 0.3s' }}>
        <div className="flex items-start gap-2 py-2">
          <div
            className="w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 text-white text-[11px] font-bold"
            style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
          >
            DP
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between mb-0.5">
              <span className="text-[11px] font-bold text-gray-800 truncate">DizPara</span>
              <span className="text-[10px] text-gray-400 flex-shrink-0 ml-2">agora</span>
            </div>
            <p className="text-[11px] font-semibold text-gray-700 truncate">Promoção Exclusiva da Clínica Saúde+</p>
            <p className="text-[10px] text-gray-400 truncate">Olá Maria, sua consulta de retorno está agendada...</p>
          </div>
        </div>
      </div>

      {/* Expanded email body */}
      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.4, ease: 'easeOut' }}
            style={{ borderTop: '1px solid #e5e7eb' }}
          >
            <div className="px-4 py-4">
              {/* Company logo placeholder */}
              <div
                className="w-full h-8 rounded-lg flex items-center justify-center mb-4"
                style={{ background: 'linear-gradient(90deg, #0A0A93, #008BFE)' }}
              >
                <span className="text-white text-[11px] font-bold tracking-widest">CLÍNICA SAÚDE+</span>
              </div>

              <h3 className="text-sm font-bold text-gray-800 mb-1">Olá Maria! 👋</h3>
              <p className="text-[11px] text-gray-600 leading-relaxed mb-3">
                Sua consulta de retorno com Dr. Silva está confirmada para esta semana. Aproveite também nossa promoção exclusiva de pacote de exames preventivos com <strong>30% de desconto</strong>.
              </p>

              {/* CTA button */}
              <a
                href="#"
                onClick={(e) => e.preventDefault()}
                className="inline-flex items-center justify-center w-full py-2 rounded-lg text-[11px] font-bold text-white mb-3"
                style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
              >
                Aproveitar agora →
              </a>

              {/* Footer */}
              <p className="text-[9px] text-gray-400 text-center">
                campanha@suaempresa.com · <span className="underline cursor-pointer">Descadastrar</span>
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

// ─── Main Component ───────────────────────────────────────────────────────────
export function CampaignAnimation() {
  const [activeTab, setActiveTab] = useState<TabId>('whatsapp')
  const [isPaused, setIsPaused] = useState(true)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const sectionRef = useRef<HTMLElement | null>(null)
  const prefersReduced = useReducedMotion() ?? false

  const startAutoSwitch = () => {
    if (intervalRef.current) clearInterval(intervalRef.current)
    // Clique manual na aba também não pode rearmar o ciclo para quem pediu
    // menos movimento no sistema, nem com a seção fora da tela.
    if (prefersReduced || isPaused) return
    // 9,5s (era 8s) — o passo 6 novo (clique em botão) só aparece em 8s;
    // com o intervalo antigo a aba trocava pra e-mail antes de dar tempo
    // de ler o passo.
    intervalRef.current = setInterval(() => {
      setActiveTab((prev) => (prev === 'whatsapp' ? 'email' : 'whatsapp'))
    }, 9500)
  }

  // Só anima enquanto a seção está na tela.
  useEffect(() => {
    const el = sectionRef.current
    if (!el) return
    const obs = new IntersectionObserver(
      ([entry]) => setIsPaused(!entry.isIntersecting),
      { threshold: 0.15 },
    )
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    if (isPaused || prefersReduced) {
      if (intervalRef.current) clearInterval(intervalRef.current)
      return
    }
    startAutoSwitch()
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
    }
  // startAutoSwitch é recriado a cada render; incluí-lo no array reiniciaria
  // o intervalo a cada render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPaused, prefersReduced])

  const handleTabClick = (tab: TabId) => {
    setActiveTab(tab)
    startAutoSwitch()
  }

  const bullets = [
    {
      icon: WhatsappLogo,
      color: '#25d366',
      bg: 'rgba(37,211,102,0.1)',
      text: 'O WhatsApp chega direto ao celular do lead, um dos canais com maior taxa de leitura do Brasil',
    },
    {
      icon: EnvelopeSimple,
      color: '#008BFE',
      bg: 'rgba(0,139,254,0.1)',
      text: 'E-mail profissional com templates personalizados e rastreamento',
    },
    {
      icon: Robot,
      color: '#09C0E0',
      bg: 'rgba(9,192,224,0.1)',
      text: 'IA escreve a mensagem para você; variáveis dinâmicas inserem nome, cidade e dados de cada lead',
    },
  ]

  return (
    <section
      id="campanhas"
      ref={sectionRef}
      className="py-24 overflow-hidden"
      style={{ background: 'linear-gradient(180deg, #ffffff 0%, #f0f4ff 100%)' }}
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col lg:flex-row items-center gap-16">

          {/* ── LEFT: copy ── */}
          <div className="flex-1 max-w-xl">
            <span
              className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-widest px-3 py-1.5 rounded-full mb-6"
              style={{ background: 'rgba(9,192,224,0.1)', color: '#09C0E0' }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full bg-[#09C0E0] animate-pulse inline-block"
              />
              IA em ação
            </span>

            <h2
              className="text-3xl sm:text-4xl font-extrabold mb-5 leading-snug"
              style={{ color: '#0A0A93' }}
            >
              Dispare para centenas de leads{' '}
              <span
                style={{
                  background: 'linear-gradient(90deg, #008BFE, #09C0E0)',
                  WebkitBackgroundClip: 'text',
                  WebkitTextFillColor: 'transparent',
                }}
              >
                com um clique.
              </span>
            </h2>

            <p className="text-muted-foreground text-lg mb-8 leading-relaxed">
              A IA cria a mensagem certa para cada canal. Você só aprova e dispara.
            </p>

            <ul className="space-y-4 mb-10">
              {bullets.map(({ icon: Icon, color, bg, text }) => (
                <li key={text} className="flex items-start gap-3">
                  <div
                    className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5"
                    style={{ background: bg }}
                  >
                    <Icon size={16} weight="fill" style={{ color }} />
                  </div>
                  <span className="text-sm text-muted-foreground leading-relaxed">{text}</span>
                </li>
              ))}
            </ul>

            <Link to="/auth?tab=signup">
              <Button
                size="lg"
                className="font-bold"
                style={{
                  background: 'linear-gradient(135deg, #0A0A93, #008BFE)',
                  color: 'white',
                  boxShadow: '0 4px 20px rgba(10,10,147,0.3)',
                }}
              >
                Começar agora
                <ArrowRight size={16} weight="bold" />
              </Button>
            </Link>
          </div>

          {/* ── RIGHT: animated mockups ── */}
          <div className="flex-1 flex flex-col items-center max-w-sm w-full">
            {/* Tab switcher */}
            <div
              className="flex gap-1 p-1 rounded-full mb-6"
              style={{ background: 'rgba(0,0,0,0.06)', border: '1px solid rgba(0,0,0,0.08)' }}
            >
              <button
                onClick={() => handleTabClick('whatsapp')}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-bold transition-all duration-200"
                style={
                  activeTab === 'whatsapp'
                    ? { background: '#25d366', color: 'white', boxShadow: '0 2px 8px rgba(37,211,102,0.4)' }
                    : { color: '#6b7280' }
                }
              >
                <WhatsappLogo size={14} weight="fill" />
                WhatsApp
              </button>
              <button
                onClick={() => handleTabClick('email')}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-bold transition-all duration-200"
                style={
                  activeTab === 'email'
                    ? { background: '#008BFE', color: 'white', boxShadow: '0 2px 8px rgba(0,139,254,0.4)' }
                    : { color: '#6b7280' }
                }
              >
                <EnvelopeSimple size={14} weight="fill" />
                E-mail
              </button>
            </div>

            {/* Mockup area — altura FIXA: os dois mockups têm alturas naturais
                diferentes e o e-mail ainda expande sozinho; com os dois
                posicionados absolutamente dentro de uma caixa de altura fixa,
                nenhuma dessas mudanças empurra o restante da página. */}
            <div className="w-full relative h-[470px] sm:h-[500px]">
              <AnimatePresence mode="wait">
                {activeTab === 'whatsapp' ? (
                  <motion.div
                    key="whatsapp"
                    className="absolute inset-0"
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 20 }}
                    transition={{ duration: 0.3, ease: 'easeInOut' }}
                  >
                    <WhatsAppMockup isPaused={isPaused} prefersReduced={prefersReduced} />
                  </motion.div>
                ) : (
                  <motion.div
                    key="email"
                    className="absolute inset-0"
                    initial={{ opacity: 0, x: 20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -20 }}
                    transition={{ duration: 0.3, ease: 'easeInOut' }}
                  >
                    <EmailMockup />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

        </div>
      </div>
    </section>
  )
}
