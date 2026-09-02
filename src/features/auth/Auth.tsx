import { useState, useRef, useEffect, forwardRef } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { motion, AnimatePresence } from 'framer-motion'
import {
  EnvelopeSimple,
  Lock,
  User,
  ArrowRight,
  Eye,
  EyeSlash,
  Buildings,
  ArrowLeft,
  CheckCircle,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { TERMS_VERSION } from '@/shared/lib/termsVersion'
import { Logo } from '@/shared/ui/Logo'

// ── Schemas ──────────────────────────────────────────────────────────────────
const loginSchema = z.object({
  email: z.string().email('E-mail inválido'),
  password: z.string().min(8, 'Mínimo 8 caracteres'),
})
const signupSchema = z.object({
  name: z.string().trim().min(2, 'Mínimo 2 caracteres'),
  company: z.string().trim().min(2, 'Mínimo 2 caracteres'),
  email: z.string().email('E-mail inválido'),
  password: z
    .string()
    .min(8, 'Mínimo 8 caracteres')
    .regex(/[A-Z]/, 'Deve conter pelo menos 1 letra maiúscula')
    .regex(/[0-9]/, 'Deve conter pelo menos 1 número')
    .regex(/[^A-Za-z0-9]/, 'Deve conter pelo menos 1 símbolo (ex: @, #, !)'),
})
const forgotSchema = z.object({
  email: z.string().email('E-mail inválido'),
})

type LoginForm = z.infer<typeof loginSchema>
type SignupForm = z.infer<typeof signupSchema>
type ForgotForm = z.infer<typeof forgotSchema>

// ── DotMap Canvas ─────────────────────────────────────────────────────────────
type DotRoute = { start: { x: number; y: number }; end: { x: number; y: number }; delay: number; channel: 'email' | 'whatsapp' }

// Vários "arranjos" de rotas — a cada carregamento da página um é escolhido
// ao acaso, pra constelação não formar sempre o mesmo desenho. Cada arranjo
// tem sempre 3 rotas de e-mail e 3 de WhatsApp.
const ROUTE_SETS: DotRoute[][] = [
  // Zigue-zague conectado (arranjo original, mantido como uma das opções)
  [
    { start: { x: 0.12, y: 0.30 }, end: { x: 0.38, y: 0.22 }, delay: 0,   channel: 'email' },
    { start: { x: 0.38, y: 0.22 }, end: { x: 0.55, y: 0.28 }, delay: 0.6, channel: 'whatsapp' },
    { start: { x: 0.08, y: 0.15 }, end: { x: 0.25, y: 0.55 }, delay: 1.2, channel: 'whatsapp' },
    { start: { x: 0.65, y: 0.18 }, end: { x: 0.45, y: 0.50 }, delay: 1.8, channel: 'email' },
    { start: { x: 0.55, y: 0.28 }, end: { x: 0.72, y: 0.42 }, delay: 2.6, channel: 'whatsapp' },
    { start: { x: 0.20, y: 0.14 }, end: { x: 0.42, y: 0.36 }, delay: 3.3, channel: 'email' },
  ],
  // Leque irradiando de um ponto central + par isolado embaixo
  [
    { start: { x: 0.40, y: 0.25 }, end: { x: 0.15, y: 0.18 }, delay: 0,   channel: 'whatsapp' },
    { start: { x: 0.40, y: 0.25 }, end: { x: 0.65, y: 0.15 }, delay: 0.5, channel: 'email' },
    { start: { x: 0.40, y: 0.25 }, end: { x: 0.72, y: 0.42 }, delay: 1.0, channel: 'whatsapp' },
    { start: { x: 0.10, y: 0.45 }, end: { x: 0.30, y: 0.60 }, delay: 1.8, channel: 'email' },
    { start: { x: 0.50, y: 0.50 }, end: { x: 0.30, y: 0.60 }, delay: 2.5, channel: 'whatsapp' },
    { start: { x: 0.55, y: 0.14 }, end: { x: 0.45, y: 0.32 }, delay: 3.2, channel: 'email' },
  ],
  // Espalhado em pares independentes, sem cadeia entre rotas
  [
    { start: { x: 0.06, y: 0.20 }, end: { x: 0.22, y: 0.42 }, delay: 0,   channel: 'email' },
    { start: { x: 0.30, y: 0.12 }, end: { x: 0.50, y: 0.20 }, delay: 0.5, channel: 'whatsapp' },
    { start: { x: 0.62, y: 0.18 }, end: { x: 0.75, y: 0.38 }, delay: 1.1, channel: 'email' },
    { start: { x: 0.18, y: 0.50 }, end: { x: 0.38, y: 0.58 }, delay: 1.9, channel: 'whatsapp' },
    { start: { x: 0.45, y: 0.42 }, end: { x: 0.60, y: 0.55 }, delay: 2.7, channel: 'email' },
    { start: { x: 0.10, y: 0.30 }, end: { x: 0.30, y: 0.15 }, delay: 3.4, channel: 'whatsapp' },
  ],
]

// Pequeno balão de chat (corpo arredondado + biquinho apontando pra baixo),
// desenhado sempre "de pé" (sem rotação — balão de chat não gira) — usado
// como a "mensagem" que viaja entre os pontos do DotMap. Contorno claro para
// destacar do fundo escuro/linha por onde passa.
function drawMessageBubble(
  ctx: CanvasRenderingContext2D,
  x: number, y: number,
  color: string,
) {
  const w = 12, h = 8, r = 3
  ctx.save()
  ctx.translate(x, y - 2)
  ctx.beginPath()
  ctx.moveTo(-w / 2 + r, -h / 2)
  ctx.lineTo(w / 2 - r, -h / 2)
  ctx.arcTo(w / 2, -h / 2, w / 2, -h / 2 + r, r)
  ctx.lineTo(w / 2, h / 2 - r)
  ctx.arcTo(w / 2, h / 2, w / 2 - r, h / 2, r)
  ctx.lineTo(-w * 0.05, h / 2)
  ctx.lineTo(-w * 0.15, h / 2 + 3.5)
  ctx.lineTo(-w * 0.25, h / 2)
  ctx.lineTo(-w / 2 + r, h / 2)
  ctx.arcTo(-w / 2, h / 2, -w / 2, h / 2 - r, r)
  ctx.lineTo(-w / 2, -h / 2 + r)
  ctx.arcTo(-w / 2, -h / 2, -w / 2 + r, -h / 2, r)
  ctx.closePath()
  ctx.fillStyle = color
  ctx.fill()
  ctx.lineWidth = 0.8
  ctx.strokeStyle = 'rgba(255,255,255,0.55)'
  ctx.stroke()
  ctx.restore()
}

function DotMap() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const sizeRef = useRef({ width: 0, height: 0 })

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const parent = canvas.parentElement!
    const resize = () => {
      const { offsetWidth: w, offsetHeight: h } = parent
      canvas.width = w; canvas.height = h
      sizeRef.current = { width: w, height: h }
    }
    const ro = new ResizeObserver(resize)
    ro.observe(parent)
    resize()
    const ctx = canvas.getContext('2d')!
    let raf: number
    const startTime = Date.now()
    const routes = ROUTE_SETS[Math.floor(Math.random() * ROUTE_SETS.length)]

    function buildDots(w: number, h: number) {
      const dots: { x: number; y: number; o: number }[] = []
      const gap = 14
      for (let x = 0; x < w; x += gap) {
        for (let y = 0; y < h; y += gap) {
          const nx = x / w, ny = y / h
          const inMap =
            (nx > 0.04 && nx < 0.22 && ny > 0.10 && ny < 0.42) ||
            (nx > 0.12 && nx < 0.22 && ny > 0.42 && ny < 0.78) ||
            (nx > 0.28 && nx < 0.48 && ny > 0.12 && ny < 0.36) ||
            (nx > 0.34 && nx < 0.50 && ny > 0.36 && ny < 0.68) ||
            (nx > 0.45 && nx < 0.74 && ny > 0.10 && ny < 0.52) ||
            (nx > 0.64 && nx < 0.82 && ny > 0.58 && ny < 0.80)
          if (inMap && Math.random() > 0.28)
            dots.push({ x, y, o: Math.random() * 0.45 + 0.08 })
        }
      }
      return dots
    }

    let dots: ReturnType<typeof buildDots> = []

    function draw() {
      const { width: w, height: h } = sizeRef.current
      if (!w || !h) { raf = requestAnimationFrame(draw); return }
      if (dots.length === 0) dots = buildDots(w, h)
      ctx.clearRect(0, 0, w, h)
      dots.forEach(d => {
        ctx.beginPath(); ctx.arc(d.x, d.y, 1, 0, Math.PI * 2)
        ctx.fillStyle = `rgba(188,227,79,${d.o})`; ctx.fill()
      })
      const t = ((Date.now() - startTime) / 1000) % 12
      // Duas passadas: 1) linhas + pontos estáticos de todas as rotas; depois
      // 2) halos + balões de mensagem por cima de tudo. Sem isso, quando uma
      // rota termina exatamente onde a próxima começa, o pontinho de partida
      // da rota seguinte era desenhado por cima do balão ainda chegando na
      // rota anterior (o balão "ficava por baixo" do pontinho azul).
      const active = routes.map(r => {
        const elapsed = t - r.delay
        if (elapsed <= 0) return null
        const prog = Math.min(elapsed / 3.5, 1)
        const sx = r.start.x * w, sy = r.start.y * h
        const ex = r.end.x * w, ey = r.end.y * h
        const cx2 = sx + (ex - sx) * prog, cy2 = sy + (ey - sy) * prog
        return { r, prog, sx, sy, ex, ey, cx2, cy2 }
      }).filter((a): a is NonNullable<typeof a> => a !== null)

      active.forEach(({ sx, sy, ex, ey, cx2, cy2, prog }) => {
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(cx2, cy2)
        ctx.strokeStyle = 'rgba(9,192,224,0.6)'; ctx.lineWidth = 1.5; ctx.stroke()
        ctx.beginPath(); ctx.arc(sx, sy, 3, 0, Math.PI * 2)
        ctx.fillStyle = '#008BFE'; ctx.fill()
        if (prog === 1) {
          ctx.beginPath(); ctx.arc(ex, ey, 3, 0, Math.PI * 2)
          ctx.fillStyle = '#008BFE'; ctx.fill()
        }
      })

      active.forEach(({ r, cx2, cy2 }) => {
        ctx.beginPath(); ctx.arc(cx2, cy2, 10, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(9,192,224,0.18)'; ctx.fill()
        drawMessageBubble(ctx, cx2, cy2, r.channel === 'whatsapp' ? '#BCE34F' : '#008BFE')
      })
      raf = requestAnimationFrame(draw)
    }
    draw()
    return () => { cancelAnimationFrame(raf); ro.disconnect() }
  }, [])

  return (
    <div className="relative w-full h-full">
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />
    </div>
  )
}

// ── Input estilizado (dark theme) — forwardRef para react-hook-form + autofill ─
interface DarkInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  icon: React.ElementType
  error?: string
  rightSlot?: React.ReactNode
}

const DarkInput = forwardRef<HTMLInputElement, DarkInputProps>(
  ({ icon: Icon, type = 'text', placeholder, error, rightSlot, onFocus, onBlur, ...rest }, ref) => {
    const [focused, setFocused] = useState(false)

    return (
      <div>
        <div
          className="relative flex items-center rounded-xl transition-all duration-200"
          style={{
            background: focused ? 'rgba(255,255,255,0.11)' : 'rgba(255,255,255,0.07)',
            border: `1px solid ${focused ? 'rgba(9,192,224,0.7)' : 'rgba(255,255,255,0.2)'}`,
            boxShadow: focused ? '0 0 0 3px rgba(9,192,224,0.08)' : 'none',
          }}
        >
          <Icon
            size={15}
            className="absolute left-3.5 flex-shrink-0 pointer-events-none"
            style={{ color: focused ? '#09C0E0' : 'rgba(255,255,255,0.4)' }}
          />
          <input
            ref={ref}
            type={type}
            placeholder={placeholder}
            autoComplete={rest.autoComplete ?? (type === 'email' ? 'email' : type === 'password' ? 'current-password' : undefined)}
            className="w-full h-11 pl-10 pr-10 text-sm bg-transparent outline-none text-white placeholder-white/45"
            onFocus={(e) => { setFocused(true); onFocus?.(e) }}
            onBlur={(e) => { setFocused(false); onBlur?.(e) }}
            {...rest}
          />
          {rightSlot && <div className="absolute right-3">{rightSlot}</div>}
        </div>
        {error && <p className="text-xs mt-1.5" style={{ color: '#f87171' }}>{error}</p>}
      </div>
    )
  }
)
DarkInput.displayName = 'DarkInput'

// ── Tela de e-mail enviado ────────────────────────────────────────────────────
function EmailSentScreen({ onBack, title, description }: { onBack: () => void; title: string; description: string }) {
  return (
    <div className="min-h-screen w-full flex items-center justify-center p-4"
      style={{ background: 'linear-gradient(135deg, #060818 0%, #0d1023 100%)' }}>
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        className="rounded-2xl p-10 text-center max-w-sm w-full text-white"
        style={{ background: '#0f1120', border: '1px solid rgba(255,255,255,0.08)' }}
      >
        <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-5"
          style={{ background: 'linear-gradient(135deg, rgba(9,192,224,0.2), rgba(0,139,254,0.2))', border: '1px solid rgba(9,192,224,0.3)' }}>
          <CheckCircle size={32} weight="fill" style={{ color: '#09C0E0' }} />
        </div>
        <h2 className="text-xl font-bold mb-2 text-white">{title}</h2>
        <p className="text-sm mb-6 leading-relaxed" style={{ color: 'rgba(255,255,255,0.78)' }}>{description}</p>
        <button
          onClick={onBack}
          className="w-full py-2.5 rounded-xl text-sm font-medium transition-all hover:opacity-90"
          style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)', color: 'rgba(255,255,255,0.8)' }}
        >
          ← Voltar para login
        </button>
      </motion.div>
    </div>
  )
}

// ── Página principal ──────────────────────────────────────────────────────────
export default function AuthPage() {
  const [searchParams] = useSearchParams()
  const initialTab = searchParams.get('tab') === 'signup' ? 'signup' : 'login'
  const [tab, setTab] = useState<'login' | 'signup' | 'forgot'>(initialTab)
  const [loading, setLoading] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [emailSent, setEmailSent] = useState<'signup' | 'forgot' | null>(null)
  const [termsAccepted, setTermsAccepted] = useState(false)

  useEffect(() => {
    if (searchParams.get('removed') === '1') {
      toast.error('Sua conta foi removida desta organização. Você pode criar sua própria conta abaixo.', { duration: 8000 })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const loginForm = useForm<LoginForm>({ resolver: zodResolver(loginSchema) })
  const signupForm = useForm<SignupForm>({ resolver: zodResolver(signupSchema) })
  const forgotForm = useForm<ForgotForm>({ resolver: zodResolver(forgotSchema) })

  const FUNCTIONS_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`
  const ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY

  async function handleLogin(data: LoginForm) {
    setLoading(true)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/auth-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': ANON_KEY, 'x-app-key': import.meta.env.VITE_APP_AUTH_SECRET ?? '' },
        body: JSON.stringify({ email: data.email, password: data.password }),
      })
      const body = await res.json()
      if (!res.ok) {
        toast.error(body.error ?? 'Erro ao fazer login')
        return
      }
      await supabase.auth.setSession({
        access_token: body.access_token,
        refresh_token: body.refresh_token,
      })
    } catch {
      toast.error('Erro de conexão. Tente novamente.')
    } finally {
      setLoading(false)
    }
  }

  async function handleSignup(data: SignupForm) {
    // Guarda real, não só o `disabled` do botão: pressionar Enter num input do
    // formulário dispara o submit nativo (signupForm.handleSubmit) mesmo com o
    // botão desabilitado — o `disabled` não bloqueia o form, só o clique nele.
    // Fase 1 da auditoria de veracidade/LGPD (2026-07-30).
    if (!termsAccepted) {
      toast.error('Você precisa aceitar os Termos de Uso e a Política de Privacidade para criar sua conta.')
      return
    }
    setLoading(true)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/auth-signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': ANON_KEY, 'x-app-key': import.meta.env.VITE_APP_AUTH_SECRET ?? '' },
        body: JSON.stringify({
          email: data.email,
          password: data.password,
          name: data.name,
          company: data.company,
        }),
      })
      const body = await res.json()
      if (!res.ok) {
        toast.error(body.error ?? 'Erro ao criar conta')
        return
      }
      // Confirmação de e-mail está desabilitada (enable_confirmations=false): o
      // signup já retorna a sessão. Fazemos login imediato — setar a sessão dispara
      // o redirect automático para o dashboard (mesmo fluxo do handleLogin). NÃO
      // mostramos a tela "Confirme seu e-mail" pois nenhum e-mail de confirmação é
      // enviado — ela só faria sentido se confirmations fosse reativado no futuro.
      if (body.access_token) {
        await supabase.auth.setSession({
          access_token: body.access_token,
          refresh_token: body.refresh_token,
        })
        // Registrar aceite dos termos — precisa vir DEPOIS do setSession (antes
        // dela o client não tinha `auth.uid()` e o write era negado em
        // silêncio, Fase 1 da auditoria). Fase 2 substituiu o UPDATE direto em
        // profiles (agora bloqueado por trigger, migration 339 — repudiável e
        // sem histórico) pela mesma Edge Function usada pelo TermsGate: grava
        // com IP real + histórico append-only em terms_acceptances.
        if (body.user?.id) {
          try {
            const acceptRes = await fetch(`${FUNCTIONS_URL}/record-terms-acceptance`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'apikey': ANON_KEY,
                'Authorization': `Bearer ${body.access_token}`,
              },
              body: JSON.stringify({ version: TERMS_VERSION, context: 'signup' }),
            })
            if (!acceptRes.ok) {
              // Não bloqueia o login (a conta já existe) — mas não deixa passar
              // em silêncio: o TermsGate vai cobrar o aceite de novo no próximo load.
              console.error('Falha ao registrar aceite dos termos:', await acceptRes.text())
            }
          } catch (acceptErr) {
            console.error('Falha ao registrar aceite dos termos:', acceptErr)
          }
        }
        return
      }
      // Fallback: sem token = confirmação de e-mail exigida (fluxo futuro).
      setEmailSent('signup')
    } catch {
      toast.error('Erro de conexão. Tente novamente.')
    } finally {
      setLoading(false)
    }
  }

  async function handleForgot(data: ForgotForm) {
    setLoading(true)
    try {
      await fetch(`${FUNCTIONS_URL}/auth-forgot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': ANON_KEY },
        body: JSON.stringify({
          email: data.email,
          redirectTo: `${window.location.origin}/auth/reset-password`,
        }),
      })
      // Sempre mostrar sucesso — não revela se email existe ou está bloqueado
      setEmailSent('forgot')
    } catch {
      toast.error('Erro de conexão. Tente novamente.')
    } finally {
      setLoading(false)
    }
  }

  if (emailSent === 'signup') {
    return (
      <EmailSentScreen
        onBack={() => { setEmailSent(null); setTab('login') }}
        title="Confirme seu e-mail"
        description="Enviamos um link de confirmação. Clique nele para ativar sua conta e começar a capturar leads."
      />
    )
  }
  if (emailSent === 'forgot') {
    return (
      <EmailSentScreen
        onBack={() => { setEmailSent(null); setTab('login') }}
        title="Link enviado!"
        description="Verifique sua caixa de entrada e clique no link para redefinir sua senha."
      />
    )
  }

  const slideVariants = {
    enter: (dir: number) => ({ x: dir * 24, opacity: 0 }),
    center: { x: 0, opacity: 1 },
    exit: (dir: number) => ({ x: dir * -24, opacity: 0 }),
  }

  return (
    <div className="min-h-screen w-full flex items-center justify-center p-4"
      style={{ background: 'radial-gradient(ellipse at 20% 50%, #0a0a2e 0%, #060818 50%, #000008 100%)' }}>

      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.45 }}
        className="w-full max-w-4xl overflow-hidden rounded-2xl flex shadow-2xl"
        style={{ background: '#090b13', border: '1px solid rgba(255,255,255,0.06)' }}
      >
        {/* ── Painel esquerdo ── */}
        <div className="hidden md:flex md:w-[46%] relative overflow-hidden"
          style={{ borderRight: '1px solid rgba(255,255,255,0.06)', minHeight: 640 }}>
          <div className="absolute inset-0"
            style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 60%, #020220 100%)' }}>
            <DotMap />
          </div>
          {/* Glow overlay */}
          <div className="absolute inset-0 pointer-events-none"
            style={{ background: 'radial-gradient(ellipse at 50% 30%, rgba(0,139,254,0.15) 0%, transparent 70%)' }} />

          <div className="relative z-10 flex flex-col items-center justify-center p-10 w-full gap-6">
            <motion.div
              initial={{ opacity: 0, y: -16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.5, duration: 0.5 }}
              className="flex flex-col items-center gap-3"
            >
              <div style={{ boxShadow: '0 0 32px rgba(9,192,224,0.4)' }} className="rounded-2xl shadow-lg">
                <Logo variant="badge" size={64} />
              </div>
              <h2 className="text-3xl font-extrabold"
                style={{
                  background: 'linear-gradient(90deg, #fff 30%, #09C0E0)',
                  WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent',
                }}>
                DizPara
              </h2>
            </motion.div>

            <motion.p
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.65, duration: 0.5 }}
              className="text-sm text-center max-w-[220px] leading-relaxed"
              style={{ color: 'rgba(255,255,255,0.88)' }}
            >
              Capture leads do Google Maps e dispare campanhas por e-mail e WhatsApp em minutos.
            </motion.p>

            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.8, duration: 0.5 }}
              className="grid grid-cols-2 gap-2.5 w-full"
            >
              {[
                { v: 'Ao vivo', l: 'busca no Google Maps' },
                { v: '10 dias', l: 'de aquecimento automático do número' },
                { v: '2min', l: 'para começar' },
                { v: 'R$0', l: 'sem taxa de setup' },
              ].map(s => (
                <div key={s.l} className="rounded-xl p-3 text-center"
                  style={{
                    background: 'rgba(255,255,255,0.11)',
                    border: '1px solid rgba(255,255,255,0.2)',
                    backdropFilter: 'blur(10px)',
                  }}>
                  <p className="text-base font-extrabold" style={{ color: '#09C0E0' }}>{s.v}</p>
                  <p className="text-[10px] mt-0.5 leading-tight" style={{ color: 'rgba(255,255,255,0.82)' }}>{s.l}</p>
                </div>
              ))}
            </motion.div>
          </div>
        </div>

        {/* ── Painel direito ── */}
        <div className="w-full md:w-[54%] flex flex-col justify-center p-8 md:p-10 text-white relative">
          {/* Glow sutil no painel direito */}
          <div className="absolute top-0 right-0 w-64 h-64 rounded-full pointer-events-none"
            style={{ background: 'radial-gradient(circle, rgba(0,139,254,0.05) 0%, transparent 70%)', transform: 'translate(30%, -30%)' }} />

          <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45 }}>

            {/* Mobile logo */}
            <div className="flex items-center gap-2 mb-6 md:hidden">
              <Logo variant="badge" size={32} />
              <span className="font-extrabold text-lg text-white">DizPara</span>
            </div>

            <AnimatePresence mode="wait" custom={tab === 'forgot' ? 1 : -1}>
              <motion.div
                key={tab}
                custom={tab === 'forgot' ? 1 : -1}
                variants={slideVariants}
                initial="enter"
                animate="center"
                exit="exit"
                transition={{ duration: 0.22 }}
              >
                {/* ── TELA: Esqueci a senha ── */}
                {tab === 'forgot' && (
                  <div>
                    <button
                      onClick={() => setTab('login')}
                      className="flex items-center gap-1.5 text-sm mb-5 transition-opacity hover:opacity-70"
                      style={{ color: 'rgba(255,255,255,0.6)' }}
                    >
                      <ArrowLeft size={14} /> Voltar ao login
                    </button>
                    <h1 className="text-2xl font-bold mb-1 text-white">Esqueceu a senha?</h1>
                    <p className="text-sm mb-6" style={{ color: 'rgba(255,255,255,0.78)' }}>
                      Informe seu e-mail e enviaremos um link para redefinir sua senha.
                    </p>
                    <form onSubmit={forgotForm.handleSubmit(handleForgot)} className="space-y-4">
                      <div>
                        <label className="block text-xs font-semibold mb-1.5 text-white/80">E-mail</label>
                        <DarkInput
                          icon={EnvelopeSimple}
                          type="email"
                          placeholder="seu@email.com"
                          error={forgotForm.formState.errors.email?.message}
                          {...forgotForm.register('email')}
                        />
                      </div>
                      <motion.button
                        whileHover={{ scale: 1.01 }}
                        whileTap={{ scale: 0.98 }}
                        type="submit"
                        disabled={loading}
                        className="w-full h-11 rounded-xl text-sm font-bold text-white transition-all disabled:opacity-60"
                        style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
                      >
                        {loading ? 'Enviando...' : 'Enviar link de recuperação'}
                      </motion.button>
                    </form>
                  </div>
                )}

                {/* ── TELAS: Login / Signup ── */}
                {tab !== 'forgot' && (
                  <div>
                    <h1 className="text-2xl md:text-3xl font-bold mb-1 text-white">
                      {tab === 'login' ? 'Bem-vindo de volta' : 'Criar sua conta'}
                    </h1>
                    <p className="text-sm mb-6" style={{ color: 'rgba(255,255,255,0.78)' }}>
                      {tab === 'login'
                        ? 'Entre na sua conta DizPara'
                        : 'Comece a prospectar em menos de 2 minutos'}
                    </p>

                    {/* Tab switcher */}
                    <div className="flex mb-6 rounded-xl p-1" style={{ background: 'rgba(255,255,255,0.06)' }}>
                      {(['login', 'signup'] as const).map(t => (
                        <button
                          key={t}
                          onClick={() => setTab(t)}
                          className="flex-1 py-2 text-sm font-semibold rounded-lg transition-all duration-200"
                          style={tab === t
                            ? { background: 'linear-gradient(135deg, #0A0A93, #008BFE)', color: 'white', boxShadow: '0 2px 12px rgba(0,139,254,0.35)' }
                            : { color: 'rgba(255,255,255,0.68)' }}
                        >
                          {t === 'login' ? 'Entrar' : 'Criar conta'}
                        </button>
                      ))}
                    </div>

                    {/* ── Formulário de login ── */}
                    {tab === 'login' && (
                      <form onSubmit={loginForm.handleSubmit(handleLogin)} className="space-y-4">
                        <div>
                          <label className="block text-xs font-semibold mb-1.5 text-white/80">
                            E-mail <span style={{ color: '#09C0E0' }}>*</span>
                          </label>
                          <DarkInput
                            icon={EnvelopeSimple}
                            type="email"
                            placeholder="seu@email.com"
                            error={loginForm.formState.errors.email?.message}
                            {...loginForm.register('email')}
                          />
                        </div>

                        <div>
                          <div className="flex items-center justify-between mb-1.5">
                            <label className="text-xs font-semibold text-white/80">
                              Senha <span style={{ color: '#09C0E0' }}>*</span>
                            </label>
                            <button
                              type="button"
                              onClick={() => setTab('forgot')}
                              className="text-xs transition-colors hover:text-white"
                              style={{ color: '#09C0E0' }}
                            >
                              Esqueci minha senha
                            </button>
                          </div>
                          <DarkInput
                            icon={Lock}
                            type={showPassword ? 'text' : 'password'}
                            placeholder="••••••••"
                            error={loginForm.formState.errors.password?.message}
                            rightSlot={
                              <button
                                type="button"
                                aria-label={showPassword ? 'Esconder senha' : 'Mostrar senha'}
                                onClick={() => setShowPassword(!showPassword)}
                                className="transition-colors"
                                style={{ color: 'rgba(255,255,255,0.55)' }}
                              >
                                {showPassword ? <EyeSlash size={16} /> : <Eye size={16} />}
                              </button>
                            }
                            {...loginForm.register('password')}
                          />
                        </div>

                        <motion.button
                          whileHover={{ scale: 1.01 }}
                          whileTap={{ scale: 0.98 }}
                          type="submit"
                          disabled={loading}
                          className="relative w-full h-11 rounded-xl text-sm font-bold text-white overflow-hidden transition-all disabled:opacity-60 mt-2"
                          style={{
                            background: 'linear-gradient(135deg, #0A0A93 0%, #008BFE 100%)',
                            boxShadow: '0 4px 20px rgba(0,139,254,0.3)',
                          }}
                        >
                          <span className="flex items-center justify-center gap-2">
                            {loading ? 'Entrando...' : <><span>Entrar</span><ArrowRight size={16} weight="bold" /></>}
                          </span>
                        </motion.button>
                      </form>
                    )}

                    {/* ── Formulário de cadastro ── */}
                    {tab === 'signup' && (
                      <form onSubmit={signupForm.handleSubmit(handleSignup)} className="space-y-3.5">
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-semibold mb-1.5 text-white/80">
                              Nome <span style={{ color: '#09C0E0' }}>*</span>
                            </label>
                            <DarkInput
                              icon={User}
                              placeholder="João Silva"
                              autoComplete="name"
                              error={signupForm.formState.errors.name?.message}
                              {...signupForm.register('name')}
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-semibold mb-1.5 text-white/80">
                              Empresa <span style={{ color: '#09C0E0' }}>*</span>
                            </label>
                            <DarkInput
                              icon={Buildings}
                              placeholder="Minha Empresa"
                              autoComplete="organization"
                              error={signupForm.formState.errors.company?.message}
                              {...signupForm.register('company')}
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold mb-1.5 text-white/80">
                            E-mail <span style={{ color: '#09C0E0' }}>*</span>
                          </label>
                          <DarkInput
                            icon={EnvelopeSimple}
                            type="email"
                            placeholder="seu@empresa.com"
                            error={signupForm.formState.errors.email?.message}
                            {...signupForm.register('email')}
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-semibold mb-1.5 text-white/80">
                            Senha <span style={{ color: '#09C0E0' }}>*</span>
                          </label>
                          <DarkInput
                            icon={Lock}
                            type={showPassword ? 'text' : 'password'}
                            placeholder="Mín. 8 car., 1 maiúsc., 1 número, 1 símbolo"
                            autoComplete="new-password"
                            error={signupForm.formState.errors.password?.message}
                            rightSlot={
                              <button
                                type="button"
                                aria-label={showPassword ? 'Esconder senha' : 'Mostrar senha'}
                                onClick={() => setShowPassword(!showPassword)}
                                style={{ color: 'rgba(255,255,255,0.4)' }}
                              >
                                {showPassword ? <EyeSlash size={16} /> : <Eye size={16} />}
                              </button>
                            }
                            {...signupForm.register('password')}
                          />
                        </div>

                        <div className="flex items-start gap-2.5">
                          <input
                            type="checkbox"
                            id="lgpd-accept"
                            checked={termsAccepted}
                            onChange={e => setTermsAccepted(e.target.checked)}
                            className="mt-0.5 h-4 w-4 flex-shrink-0 cursor-pointer rounded"
                            style={{ accentColor: '#09C0E0' }}
                          />
                          <label htmlFor="lgpd-accept" className="text-[11px] leading-relaxed cursor-pointer" style={{ color: 'rgba(255,255,255,0.60)' }}>
                            Li e concordo com os{' '}
                            <Link to="/termos" target="_blank" rel="noopener noreferrer" className="underline hover:text-white transition-colors" style={{ color: 'rgba(255,255,255,0.8)' }}>
                              Termos de Uso
                            </Link>
                            {' '}e a{' '}
                            <Link to="/privacidade" target="_blank" rel="noopener noreferrer" className="underline hover:text-white transition-colors" style={{ color: 'rgba(255,255,255,0.8)' }}>
                              Política de Privacidade
                            </Link>
                            , incluindo o tratamento dos meus dados conforme a LGPD (Lei 13.709/2018).
                          </label>
                        </div>

                        <motion.button
                          whileHover={{ scale: 1.01 }}
                          whileTap={{ scale: 0.98 }}
                          type="submit"
                          disabled={loading || !termsAccepted}
                          className="w-full h-11 rounded-xl text-sm font-bold text-white transition-all disabled:opacity-60"
                          style={{
                            background: 'linear-gradient(135deg, #008BFE 0%, #09C0E0 100%)',
                            boxShadow: '0 4px 20px rgba(9,192,224,0.3)',
                          }}
                        >
                          {loading ? 'Criando conta...' : (
                            <span className="flex items-center justify-center gap-2">
                              Criar sua conta <ArrowRight size={16} weight="bold" />
                            </span>
                          )}
                        </motion.button>
                      </form>
                    )}
                  </div>
                )}
              </motion.div>
            </AnimatePresence>

            {/* Footer */}
            <div className="mt-6 text-center">
              <Link to="/" className="text-xs transition-colors hover:text-white/60" style={{ color: 'rgba(255,255,255,0.55)' }}>
                ← Voltar para a página inicial
              </Link>
            </div>
          </motion.div>
        </div>
      </motion.div>
    </div>
  )
}
