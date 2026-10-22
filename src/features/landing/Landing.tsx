import { Link } from 'react-router-dom'
import { useEffect, useState, useRef, lazy, Suspense, Component } from 'react'
import type { ReactNode } from 'react'
import { useReducedMotionConfig, MotionConfig } from 'framer-motion'
import { PriceAnchorCta } from '@/shared/components/landing/PriceAnchorCta'
import { FloatOrb, ScrollReveal } from '@/shared/components/landing/motion'
import { useAccessibility } from '@/features/a11y/AccessibilityContext'
const Player = lazy(() => import('@lottiefiles/react-lottie-player').then(m => ({ default: m.Player })))

// Error boundary silencioso para as animações Lottie (conteúdo decorativo).
// PROBLEMA: o Player é lazy → vira um chunk dinâmico separado. Se esse chunk
// falhar (hash obsoleto após um deploy, rede instável, etc.), o <Suspense>
// NÃO captura rejeições — só estados pendentes. O erro propagava até o
// ChunkErrorBoundary raiz e derrubava a página inteira (tela branca + reload),
// justamente ao navegar /auth → / (quando a Landing monta e carrega o Lottie).
// Com este boundary local, a falha de uma animação decorativa renderiza nada
// em vez de quebrar a página — degradação graciosa, sem reload, sem tela branca.
class LottieErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { /* engole — animação é puramente decorativa */ }
  render() { return this.state.failed ? null : this.props.children }
}

// lottie-web pode lançar "this.elements[t].destroy is not a function" ao destruir
// certas animações no unmount. O Player chama instance.destroy() dentro do seu
// componentWillUnmount — e erros lançados em componentWillUnmount NÃO são capturados
// por error boundaries: vazam e derrubam a árvore React, deixando a página de DESTINO
// em branco (sintoma: tela branca ao clicar nos links do rodapé saindo da Landing).
// Aqui pegamos a instância via lottieRef e blindamos o destroy num try/catch.
function makeDestroySafe(instance: { destroy: (...a: unknown[]) => void; __safeDestroy?: boolean }) {
  if (!instance || instance.__safeDestroy) return
  const orig = instance.destroy.bind(instance)
  instance.destroy = (...args: unknown[]) => {
    try { return orig(...args) } catch { /* cleanup quebrado do lottie-web — ignora */ }
  }
  instance.__safeDestroy = true
}

function SafeLottie({ src, style }: { src: string; style?: React.CSSProperties }) {
  return (
    <LottieErrorBoundary>
      <Suspense fallback={null}>
        <Player src={src} loop autoplay background="transparent" style={style}
          lottieRef={(instance) => makeDestroySafe(instance as unknown as { destroy: (...a: unknown[]) => void })} />
      </Suspense>
    </LottieErrorBoundary>
  )
}
import {
  EnvelopeSimple,
  WhatsappLogo,
  MapPin,
  ChartLineUp,
  ShieldCheck,
  Check,
  X,
  ArrowRight,
  Lightning,
  MegaphoneSimple,
  Star,
  ArrowUp,
  InstagramLogo,
  LinkedinLogo,
  Envelope,
  Phone,
  Database,
  Export,
  Broadcast,
  Buildings,
  ArrowsLeftRight,
  CalendarCheck,
  Crown,
  FileText,
  Funnel,
  FunnelSimple,
  Kanban,
  Sparkle,
  ChatsCircle,
  CursorClick,
  Globe,
} from '@phosphor-icons/react'
import { isSiteEnrichOpen, siteEnrichOpensLabel, siteEnrichQuotaText } from '@/shared/lib/siteEnrichment'
import { Button } from '@/shared/ui/button'
import { Logo } from '@/shared/ui/Logo'
import { useMeta } from '@/shared/hooks/useMeta'
import { MouseGlow } from '@/shared/components/fx/MouseGlow'
import { PLAN_FEATURE_MATRIX } from '@/shared/lib/planFeatures'
// Animações decorativas abaixo da dobra — lazy para tirar framer-motion e
// @dnd-kit do bundle de entrada. Sem isso, /auth (e o 1º paint da landing)
// baixavam ~184kb de @dnd-kit sem necessidade. Carregam sob demanda ao rolar.
const CampaignAnimation = lazy(() => import('@/shared/components/landing/CampaignAnimation').then(m => ({ default: m.CampaignAnimation })))
const KanbanDemo = lazy(() => import('@/shared/components/landing/KanbanDemo').then(m => ({ default: m.KanbanDemo })))
// IntegrationHub eh importado quando incluirmos o hub visual na landing

// Contato comercial pro plano Business — mesma constante usada no app autenticado.
const BUSINESS_CONTACT_WHATSAPP = '5581984451243' // comercial DizPara

// ─── Lottie animation files (bundled locally — evita dependência de CDN + CSP)
const LOTTIE_ROCKET = '/animations/rocket.json'
const LOTTIE_PHONE_CHAT = '/animations/phone-chat.json'

// Mesmo ruído SVG da utilitária .grain (index.css), mas como imagem de fundo
// direta via `style` — usado onde um `::before` de pseudo-elemento seria
// arriscado: o card Pro de preços (badge "Mais popular" vaza pra fora do
// card via `-top-4`, então o card não pode ter overflow-hidden) e o header
// da tabela comparativa (<tr>, suporte frágil a position/overflow em alguns
// navegadores). backgroundBlendMode: 'soft-light' mistura com o gradiente
// navy já definido em cada style, sem precisar de nó extra no DOM.
const NOISE_BG = 'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'120\' height=\'120\'%3E%3Cfilter id=\'n\'%3E%3CfeTurbulence type=\'fractalNoise\' baseFrequency=\'0.9\' numOctaves=\'2\' stitchTiles=\'stitch\'/%3E%3C/filter%3E%3Crect width=\'100%25\' height=\'100%25\' filter=\'url(%23n)\'/%3E%3C/svg%3E")'

// ─── Static data ──────────────────────────────────────────────────────────────
const features = [
  // ── Hero (exibidas com card completo). Antes desta correção o array não
  // tinha um campo de tier — a tela usava `.slice(0,4)`/`.slice(4)`, mas
  // sempre existiram 5 entradas pensadas como "hero" (a 5ª, Qualificação por
  // IA, caía sem querer no grupo de chips secundários). `tier` deixa a
  // intenção explícita e a nova feature de mensagens interativas entra como
  // hero também, junto de WhatsApp nativo.
  {
    tier: 'hero' as const,
    icon: Broadcast,
    title: 'Radar de Oportunidades',
    description: 'Crie um monitor para o seu nicho. Toda semana o DizPara varre o Google Maps e traz os negócios novos para você revisar e aceitar.',
    color: 'text-brand-cyan',
    bg: 'bg-brand-cyan/10',
  },
  {
    tier: 'hero' as const,
    icon: MapPin,
    title: 'Captura via Google Maps',
    description: 'Busque empresas por categoria e localização. O DizPara importa nome, telefone, site e avaliações.',
    color: 'text-brand-cyan',
    bg: 'bg-brand-cyan/10',
  },
  {
    tier: 'hero' as const,
    icon: WhatsappLogo,
    title: 'WhatsApp nativo ou API oficial',
    description: 'Conecte seu número por QR code em 2 minutos. Nos primeiros 10 dias o DizPara aquece o chip sozinho, para proteger contra bloqueio. Se preferir, conecte também um número oficial verificado (Meta Cloud API), que não precisa de aquecimento. Serve para quem já tem número aprovado.',
    color: 'text-green-500',
    bg: 'bg-green-500/10',
  },
  {
    tier: 'hero' as const,
    icon: CursorClick,
    title: 'Mensagens com botões (após 10 dias de aquecimento do número)',
    description: 'Envie botões de resposta, listas, PIX e outros formatos direto no WhatsApp. O lead responde com 1 toque. Você pode definir a intenção de cada botão para classificar a resposta sem gastar cota de IA, ou deixar a IA classificar. O recurso libera depois do aquecimento, para proteger seu número de bloqueio.',
    color: 'text-brand-blue',
    bg: 'bg-brand-blue/10',
  },
  {
    tier: 'hero' as const,
    icon: EnvelopeSimple,
    title: 'Disparos por E-mail',
    description: 'Use seu próprio SMTP ou Gmail, crie a campanha e acompanhe as entregas em tempo real.',
    color: 'text-brand-blue',
    bg: 'bg-brand-blue/10',
  },
  {
    tier: 'hero' as const,
    icon: Sparkle,
    title: 'Qualificação por IA',
    description: 'Com a automação de IA ligada, o DizPara lê cada resposta do WhatsApp e qualifica o lead. Você não precisa ler cada conversa.',
    color: 'text-violet-500',
    bg: 'bg-violet-500/10',
  },
  // ── Secundárias (exibidas como chips compactos) ───────────────────
  {
    tier: 'chip' as const,
    icon: ChartLineUp,
    title: 'Analytics em tempo real',
    description: 'Acompanhe envios, falhas e respostas de cada campanha em gráficos. Em e-mail, veja também aberturas e cliques.',
    color: 'text-amber-500',
    bg: 'bg-amber-500/10',
  },
  {
    tier: 'chip' as const,
    icon: Kanban,
    title: 'Pipeline Kanban',
    description: 'Veja seus leads em um funil. Arraste os cards entre as colunas ou deixe as automações moverem os leads.',
    color: 'text-brand-blue',
    bg: 'bg-brand-blue/10',
  },
  {
    tier: 'chip' as const,
    icon: Funnel,
    title: 'Smart Lists',
    description: 'Crie segmentos dinâmicos por regra: leads quentes, leads sem contato há 30 dias, leads de uma cidade.',
    color: 'text-teal-500',
    bg: 'bg-teal-500/10',
  },
  {
    tier: 'chip' as const,
    icon: FileText,
    title: 'Formulários de Captura',
    description: 'Crie formulários públicos com link e QR Code. Capture leads inbound do seu site, Instagram ou WhatsApp Bio.',
    color: 'text-brand-blue',
    bg: 'bg-brand-blue/10',
  },
  {
    tier: 'chip' as const,
    icon: Database,
    title: 'Dedup inteligente',
    description: 'O DizPara detecta duplicatas pelo ID do Google Maps, então o mesmo lead não entra duas vezes.',
    color: 'text-purple-500',
    bg: 'bg-purple-500/10',
  },
  {
    tier: 'chip' as const,
    icon: ShieldCheck,
    title: 'Multi-empresa seguro',
    description: 'Cada empresa só acessa os próprios dados. O isolamento é feito no banco de dados, com Row Level Security.',
    color: 'text-brand-navy dark:text-white',
    bg: 'bg-brand-navy/10',
  },
  {
    tier: 'chip' as const,
    icon: Export,
    title: 'Export CSV',
    description: 'Exporte seus leads em CSV quando quiser e use em outras ferramentas.',
    color: 'text-rose-500',
    bg: 'bg-rose-500/10',
  },
  {
    tier: 'chip' as const,
    icon: Buildings,
    title: 'Enriquecimento de empresas',
    description: 'Complete o cadastro do lead com dados oficiais do CNPJ: razão social, porte, CNAE e situação cadastral.',
    color: 'text-indigo-500',
    bg: 'bg-indigo-500/10',
  },
  {
    tier: 'chip' as const,
    icon: Globe,
    // O recurso abre para os clientes em 12/11/2026 (vigência dos novos Termos): até lá a Landing diz a data em vez de prometer já, e depois
    // da data (relógio, sem deploy) ela some. O chip só mostra o título, então é o TÍTULO que leva a data; a descrição repete a regra.
    title: isSiteEnrichOpen() ? 'Contatos direto do site do lead' : `Contatos direto do site do lead (${siteEnrichOpensLabel()})`,
    description: `O DizPara lê o site público do negócio, respeitando o robots.txt, para achar e-mail, Instagram, Facebook, LinkedIn e WhatsApp, dentro de uma cota mensal do seu plano${isSiteEnrichOpen() ? '' : ` (${siteEnrichOpensLabel()})`}.`,
    color: 'text-sky-500',
    bg: 'bg-sky-500/10',
  },
  {
    tier: 'chip' as const,
    icon: ArrowsLeftRight,
    title: 'Sequências multicanal',
    description: 'Crie cadências automáticas que combinam E-mail e WhatsApp, com condições de avanço entre as etapas.',
    color: 'text-fuchsia-500',
    bg: 'bg-fuchsia-500/10',
  },
  {
    tier: 'chip' as const,
    icon: ChatsCircle,
    title: 'Disparo para grupos de WhatsApp',
    description: 'Envie campanhas para grupos de WhatsApp, além de contatos individuais. Funciona com texto, imagem, vídeo e documento.',
    color: 'text-green-500',
    bg: 'bg-green-500/10',
  },
  {
    tier: 'chip' as const,
    icon: CalendarCheck,
    title: 'Agendamento de campanhas',
    description: 'Programe os disparos para o horário que você escolher. O DizPara envia sem você precisar acompanhar.',
    color: 'text-emerald-500',
    bg: 'bg-emerald-500/10',
  },
]

// Cota de captura do plano de entrada. Usada na feature do plano e na faixa de
// âncora de preço — declarada uma vez pra não divergirem (ver CLAUDE.md sobre
// preço/cota duplicados em 6 lugares).
const BASICO_LEADS_MES = 200

const plans = [
  {
    name: 'Básico',
    price: 'R$87',
    monthly: 87,
    annualMonthly: 78,
    annualTotal: 936,
    period: '/mês',
    description: 'Para começar a prospectar por e-mail',
    highlight: false,
    badge: null,
    features: [
      { text: `${BASICO_LEADS_MES} leads capturados/mês via Google Maps`, included: true },
      { text: 'Base de até 1.500 leads guardados', included: true },
      { text: `Enriquecimento de leads pelo site: ${siteEnrichQuotaText('basico')}`, included: true },
      { text: 'Radar de Oportunidades: 1 monitor', included: true },
      { text: '1 conta de e-mail SMTP', included: true },
      { text: 'Campanhas de e-mail ilimitadas', included: true },
      { text: '1 formulário de captura', included: true },
      { text: 'Pipeline Kanban', included: true },
      { text: 'Export CSV de leads', included: true },
      { text: 'Dedup automático por Google Maps ID', included: true },
      { text: '1 usuário (somente admin)', included: true },
      { text: '1 Fluxo PLUS (automação visual)', included: true },
      { text: 'Pacotes extras de leads sob demanda', included: true },
      { text: 'Agendamento de campanhas', included: true },
      { text: 'WhatsApp não incluído', included: false },
      { text: 'WhatsApp API Oficial (Meta) não incluído', included: false },
      { text: 'Qualificação automática por IA', included: false },
      { text: 'Campanhas para grupos de WhatsApp', included: false },
      { text: 'Smart Lists (segmentos dinâmicos)', included: false },
      { text: 'Conexão MCP (assistentes de IA)', included: false },
    ],
    cta: 'Começar agora',
    ctaVariant: 'outline' as const,
  },
  {
    name: 'Starter',
    price: 'R$187',
    monthly: 187,
    annualMonthly: 168,
    annualTotal: 2016,
    period: '/mês',
    description: 'Para quem quer prospectar também por WhatsApp e IA',
    highlight: false,
    badge: null,
    features: [
      { text: '450 leads capturados/mês via Google Maps', included: true },
      { text: 'Base de até 3.500 leads guardados', included: true },
      { text: `Enriquecimento de leads pelo site: ${siteEnrichQuotaText('inicial')}`, included: true },
      { text: 'Radar de Oportunidades: 3 monitores', included: true },
      { text: '2 conexões WhatsApp', included: true },
      { text: 'WhatsApp API Oficial (Meta): até 10 templates aprovados', included: true },
      { text: '50 campanhas de WhatsApp/mês', included: true },
      { text: 'Campanhas para grupos de WhatsApp', included: true },
      { text: 'Mensagens com botões no WhatsApp (após aquecimento)', included: true },
      { text: '2 contas de e-mail SMTP', included: true },
      { text: '100 créditos de IA por semana (qualificação, gerar mensagem e transcrição compartilham a mesma cota)', included: true },
      { text: 'IA qualifica leads no WhatsApp automaticamente', included: true },
      { text: 'Transcrição de áudio do WhatsApp', included: true },
      { text: 'Campanhas de e-mail ilimitadas', included: true },
      { text: '5 formulários de captura', included: true },
      { text: 'Pipeline Kanban', included: true },
      { text: 'Export CSV de leads', included: true },
      { text: 'Dedup automático por Google Maps ID', included: true },
      { text: 'Até 3 usuários na equipe', included: true },
      { text: 'Pacotes extras de leads sob demanda', included: true },
      { text: '5 Fluxos PLUS (automações visuais)', included: true },
      { text: 'Agendamento de campanhas', included: true },
      { text: 'Gerar mensagens com IA', included: true },
      { text: '1 conexão MCP (assistentes de IA)', included: true },
    ],
    cta: 'Começar agora',
    ctaVariant: 'outline' as const,
  },
  {
    name: 'Pro',
    price: 'R$547',
    monthly: 547,
    annualMonthly: 492,
    annualTotal: 5904,
    period: '/mês',
    description: 'Para prospectar no automático, sem anúncios',
    highlight: true,
    badge: 'Mais popular',
    features: [
      { text: '500 créditos de IA por semana (qualificação, gerar mensagem e transcrição compartilham a mesma cota)', included: true },
      { text: 'IA qualifica leads no WhatsApp automaticamente', included: true },
      { text: 'Transcrição de áudio do WhatsApp', included: true },
      { text: '1.300 leads capturados/mês via Google Maps', included: true },
      { text: 'Base de até 10.000 leads guardados', included: true },
      { text: `Enriquecimento de leads pelo site: ${siteEnrichQuotaText('pro')}`, included: true },
      { text: 'Radar de Oportunidades: 10 monitores', included: true },
      { text: '5 conexões WhatsApp', included: true },
      { text: 'WhatsApp API Oficial (Meta): até 30 templates aprovados', included: true },
      { text: '150 campanhas de WhatsApp/mês', included: true },
      { text: 'Campanhas para grupos de WhatsApp', included: true },
      { text: 'Mensagens com botões no WhatsApp (após aquecimento)', included: true },
      { text: '5 contas de e-mail SMTP', included: true },
      { text: 'Campanhas de e-mail ilimitadas', included: true },
      { text: 'Agendamento de campanhas', included: true },
      { text: 'Gerar mensagens com IA', included: true },
      { text: '25 formulários de captura', included: true },
      { text: 'Pipeline Kanban + automações', included: true },
      { text: 'Dashboard e analytics', included: true },
      { text: 'Até 10 usuários na equipe', included: true },
      { text: '10 Fluxos PLUS (automações visuais)', included: true },
      { text: 'Pacotes extras de leads sob demanda', included: true },
      { text: '3 conexões MCP (assistentes de IA)', included: true },
    ],
    cta: 'Escolher Pro',
    ctaVariant: 'lime' as const,
  },
]

// Fase 5.4 do plano original: fonte única compartilhada com Billing.tsx —
// era duplicado como `tableFeatures` aqui e `tableRows` lá, e já tinham
// divergido de verdade (Billing não mencionava "Mensagens com botões").
const tableFeatures = PLAN_FEATURE_MATRIX

const testimonials = [
  {
    name: 'Daniel Francisco',
    role: 'CEO',
    company: 'Visto Studio',
    segment: 'Audiovisual & Fotografia',
    quote: 'A gente usa o DizPara pra pegar empresas no Google Maps e mandar proposta de fotografia corporativa. Em poucas semanas a agenda já estava cheia de reunião. Com e-mail frio isso nunca aconteceu.',
    stars: 5,
  },
  {
    name: 'Wellington Leite',
    role: 'CEO',
    company: 'Criativa Marketing',
    segment: 'Agência de Marketing',
    quote: 'O DizPara virou a base da nossa prospecção. A gente captura lead segmentado no Google Maps e dispara por WhatsApp, e a taxa de resposta é absurda. Faltava isso aqui na agência.',
    stars: 5,
  },
  {
    name: 'Julia Gabrielly',
    role: 'Fisioterapeuta',
    company: '',
    segment: 'Saúde & Bem-estar',
    quote: 'Uso o DizPara pra mandar novidade e dica de saúde pros meus pacientes no WhatsApp. É simples e rápido, e a leitura é muito maior do que em qualquer e-mail. Meus pacientes adoram e participam muito mais.',
    stars: 5,
  },
]

const steps = [
  {
    step: '01',
    icon: MapPin,
    title: 'Capture leads',
    desc: 'Busque "clínicas médicas em Belo Horizonte" e o DizPara importa até 60 empresas por busca, com nome, telefone, site e avaliações, sem passar por planilha.',
    color: 'text-brand-cyan',
    bg: 'bg-brand-cyan/10',
    border: 'border-brand-cyan/20',
  },
  {
    step: '02',
    icon: MegaphoneSimple,
    title: 'Crie sua campanha',
    desc: 'Monte um e-mail ou uma mensagem de WhatsApp com variáveis dinâmicas, escolha os leads e defina o horário de envio.',
    color: 'text-brand-blue',
    bg: 'bg-brand-blue/10',
    border: 'border-brand-blue/20',
  },
  {
    step: '03',
    icon: ChartLineUp,
    title: 'Acompanhe resultados',
    desc: 'Veja em tempo real quem recebeu e quem respondeu. Nos e-mails, veja também quem abriu e quem clicou. Use esses dados para ajustar as próximas campanhas.',
    color: 'text-brand-lime',
    bg: 'bg-brand-lime/10',
    border: 'border-brand-lime/20',
  },
]

const stats = [
  { value: 'até 60', label: 'Empresas por busca no Google Maps' },
  { value: '10 dias', label: 'Aquecimento automático do WhatsApp' },
  { value: '<2min', label: 'Para conectar o WhatsApp' },
  { value: '30 dias', label: 'Ciclo de renovação de leads' },
]

// ─── Animated counter ─────────────────────────────────────────────────────────
function parseCounterValue(value: string): { prefix: string; num: number; suffix: string } | null {
  // '<2min' style — no numeric animation
  if (value.startsWith('<')) return null
  const match = value.match(/^(\D*)([\d.]+)(\D*)$/)
  if (!match) return null
  return { prefix: match[1], num: parseFloat(match[2]), suffix: match[3] }
}

function Counter({ value }: { value: string }) {
  const [display, setDisplay] = useState('0')
  const ref = useRef<HTMLSpanElement>(null)
  const observed = useRef(false)
  const prefersReduced = useReducedMotionConfig()

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const parsed = parseCounterValue(value)

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting || observed.current) return
        observed.current = true
        observer.disconnect()

        if (!parsed || prefersReduced) {
          setTimeout(() => setDisplay(value), 300)
          return
        }

        const { prefix, num, suffix } = parsed
        const duration = 1200
        const start = performance.now()
        let raf: number

        function tick(now: number) {
          const progress = Math.min((now - start) / duration, 1)
          const eased = 1 - Math.pow(1 - progress, 3)
          const current = Math.round(eased * num)
          setDisplay(`${prefix}${current}${suffix}`)
          if (progress < 1) raf = requestAnimationFrame(tick)
        }

        raf = requestAnimationFrame(tick)
        return () => cancelAnimationFrame(raf)
      },
      { threshold: 0.5 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [value, prefersReduced])

  return <span ref={ref} aria-live="polite" aria-atomic="true">{display}</span>
}

// ─── Scroll-to-top ───────────────────────────────────────────────────────────
function ScrollTopButton() {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > 400)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  return (
    <button
      onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
      aria-label="Voltar ao topo"
      tabIndex={visible ? 0 : -1}
      className="fixed z-50 transition-all duration-300"
      style={{
        bottom: 74,
        right: 20,
        width: 44, height: 44,
        borderRadius: '50%',
        background: 'rgba(10,10,147,0.90)',
        border: '1.5px solid rgba(9,192,224,0.35)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        boxShadow: '0 4px 16px rgba(0,0,0,0.30)',
        cursor: 'pointer', color: '#fff',
        opacity: visible ? 1 : 0,
        transform: visible ? 'translateY(0) scale(1)' : 'translateY(12px) scale(0.85)',
        pointerEvents: visible ? 'auto' : 'none',
      }}
    >
      <ArrowUp size={18} weight="bold" />
    </button>
  )
}

// ─── Testimonial avatar with React-controlled fallback (avoids DOM mutation) ──
// ─── WhatsApp floating button (owns its own hover state) ──────────────────────
function WhatsAppButton({ whatsapp }: { whatsapp: string }) {
  const [hovered, setHovered] = useState(false)
  const href = `https://wa.me/${whatsapp}?text=${encodeURIComponent('Olá! Quero saber mais sobre o DizPara.')}`
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Falar no WhatsApp"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{ position: 'fixed', bottom: 36, left: 28, zIndex: 50, display: 'flex', alignItems: 'center', gap: 10 }}
    >
      <span style={{ position: 'relative', width: 56, height: 56, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <span
          className="animate-ping"
          style={{ position: 'absolute', inset: -4, borderRadius: '50%', background: 'rgba(37,211,102,0.28)' }}
        />
        <span style={{ position: 'relative', zIndex: 10, width: 56, height: 56, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 6px 24px rgba(37,211,102,0.40)' }}>
          <img src="/whatsapp.png" alt="" width={56} height={56} style={{ borderRadius: '50%' }} />
        </span>
      </span>
      <span style={{
        background: '#fff', color: '#111', fontSize: 13, fontWeight: 600,
        padding: '6px 14px', borderRadius: 999, whiteSpace: 'nowrap',
        border: '1px solid rgba(0,0,0,0.10)', position: 'relative', zIndex: 10,
        boxShadow: '0 2px 12px rgba(0,0,0,0.18)',
        opacity: hovered ? 1 : 0,
        transform: hovered ? 'translateX(0)' : 'translateX(-8px)',
        transition: 'opacity 0.2s ease, transform 0.2s ease',
        pointerEvents: 'none',
      }}>
        Fale conosco
      </span>
    </a>
  )
}

// ─── Main Landing Page ────────────────────────────────────────────────────────
export default function LandingPage() {
  // "Pausar animações" do widget de acessibilidade (achado real de revisão,
  // 2 rodadas): a classe .a11y-no-animations (index.css) só zera
  // animation/transition CSS -- sem efeito sobre FloatOrb/ScrollReveal/
  // Counter/KanbanDemo, movidos por framer-motion/rAF, não CSS. 1ª tentativa
  // (envolver a árvore em <MotionConfig reducedMotion="always"> sozinho) NÃO
  // funcionava -- confirmado ao vivo, os orbs continuavam se movendo --
  // porque esses componentes chamavam useReducedMotion(), que só lê a media
  // query do SO e NUNCA consulta o MotionConfigContext. O fix real foi nos
  // PRÓPRIOS componentes (motion.tsx, Counter abaixo, KanbanDemo.tsx):
  // trocar pra useReducedMotionConfig(), que aí sim respeita o "always" daqui
  // -- este MotionConfig continua sendo o único lugar que liga o toggle
  // manual a esses componentes, agora de verdade. KanbanDemo é lazy mas
  // herda o contexto normalmente (Suspense não quebra Context); já a
  // CampaignAnimation (pré-existente, fora desta rodada) ainda só olha o SO.
  const { state: a11yState } = useAccessibility()
  useMeta({
    title: 'Captura de Leads do Google Maps + WhatsApp e E-mail',
    description: 'Capture leads de empresas direto do Google Maps, dispare campanhas por WhatsApp e e-mail e qualifique prospects com IA. Prospecção B2B automatizada para PMEs brasileiras. Comece hoje.',
    canonical: 'https://dizpara.com/',
    ogImage: 'https://dizpara.com/og-image.png',
  })
  const [billingPeriod, setBillingPeriod] = useState<'monthly' | 'annual'>('monthly')
  const [scrolled, setScrolled] = useState(false)
  const [leadEmail, setLeadEmail] = useState('')
  const [leadHp, setLeadHp] = useState('') // honeypot — nunca preenchido por humano
  const [leadState, setLeadState] = useState<'idle' | 'loading' | 'success' | 'error'>('idle')
  const [leadError, setLeadError] = useState('')

  useEffect(() => {
    const handler = () => setScrolled(window.scrollY > 24)
    window.addEventListener('scroll', handler, { passive: true })
    return () => window.removeEventListener('scroll', handler)
  }, [])

  async function handleLeadCapture(e: React.FormEvent) {
    e.preventDefault()
    if (!leadEmail.trim()) return
    setLeadState('loading')
    setLeadError('')
    try {
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/capture-landing-lead`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({ email: leadEmail.trim(), hp: leadHp }),
        }
      )
      const json = await res.json()
      if (!res.ok || json.error) throw new Error(json.error ?? 'Erro ao enviar')
      setLeadState('success')
      setLeadEmail('')
    } catch (err) {
      setLeadError(err instanceof Error ? err.message : 'Tente novamente.')
      setLeadState('error')
    }
  }

  return (
    <MotionConfig reducedMotion={a11yState.noAnimations ? 'always' : 'user'}>
    <div className="min-h-screen bg-background overflow-x-hidden relative">
      {/* Mouse-tracking glow global (desliga em mobile + reduced-motion) */}
      <MouseGlow color="rgba(0, 139, 254, 0.08)" size={720} intensity={1} />

      {/* ─── NAVBAR ─── */}
      <header
        className={`sticky top-0 z-50 transition-all duration-300 ${
          scrolled
            ? 'bg-background/92 backdrop-blur-md border-b border-border/40 shadow-sm'
            : 'bg-transparent border-b border-transparent'
        }`}
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          {/* Logo — clica e sobe ao topo */}
          <button
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className="flex items-center gap-2 cursor-pointer"
            aria-label="Ir ao topo"
          >
            <div style={{ boxShadow: '0 0 14px rgba(9,192,224,0.4)' }} className="rounded-lg">
              <Logo variant="badge" size={32} />
            </div>
            <span className="font-extrabold text-lg text-brand-navy dark:text-white">DizPara</span>
          </button>

          {/* Nav */}
          <nav className="hidden md:flex items-center gap-7 text-sm text-muted-foreground font-medium">
            <a href="#recursos" className="hover:text-foreground transition-colors">Recursos</a>
            <a href="#campanhas" className="hover:text-foreground transition-colors">Campanhas</a>
            <a href="#pipeline" className="hover:text-foreground transition-colors">Pipeline</a>
            <a href="#como-funciona" className="hover:text-foreground transition-colors">Como funciona</a>
            <a href="#pricing" className="hover:text-foreground transition-colors">Preços</a>
          </nav>

          {/* CTAs */}
          <div className="flex items-center gap-3">
            <Link to="/auth">
              <Button variant="ghost" size="sm" className="font-medium">Entrar</Button>
            </Link>
            <Link to="/auth?tab=signup">
              <Button
                size="sm"
                className="font-bold shadow-md"
                style={{
                  background: 'linear-gradient(135deg, #BCE34F, #a8cc44)',
                  color: '#0A0A93',
                  boxShadow: '0 4px 14px rgba(188,227,79,0.35)',
                }}
              >
                Criar conta
                <ArrowRight size={14} weight="bold" />
              </Button>
            </Link>
          </div>
        </div>
      </header>

      {/* ─── HERO ─── */}
      <section className="relative overflow-hidden pt-20 pb-0 lg:pt-24" style={{ background: 'linear-gradient(180deg, #f0f4ff 0%, #ffffff 100%)' }}>
        {/* Grid background */}
        <div
          className="absolute inset-0 pointer-events-none opacity-40"
          style={{
            backgroundImage: 'linear-gradient(rgba(10,10,147,0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(10,10,147,0.06) 1px, transparent 1px)',
            backgroundSize: '40px 40px',
          }}
        />

        {/* Gradient orbs — float continuously */}
        <FloatOrb
          yRange={24} duration={8}
          className="absolute top-0 right-0 w-[600px] h-[600px] pointer-events-none"
          style={{ background: 'radial-gradient(circle at 80% 20%, rgba(9,192,224,0.12) 0%, transparent 60%)' }}
        />
        <FloatOrb
          yRange={20} duration={10} delay={1.5}
          className="absolute bottom-0 left-0 w-[400px] h-[400px] pointer-events-none"
          style={{ background: 'radial-gradient(circle at 20% 80%, rgba(0,139,254,0.08) 0%, transparent 60%)' }}
        />

        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
          <div className="flex flex-col lg:flex-row items-center gap-12 pb-0">

            {/* LEFT: text */}
            <div className="flex-1 text-center lg:text-left max-w-2xl">
              {/* Badge pill */}
              <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-brand-cyan/30 bg-brand-cyan/8 text-brand-cyan text-sm font-semibold mb-6 animate-fade-in">
                <Lightning size={14} weight="fill" />
                Novo: disparos por WhatsApp e ciclo de leads de 30 dias
              </div>

              <h1
                className="text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight text-foreground mb-6 animate-fade-in [animation-delay:100ms]"
                style={{ lineHeight: '1.1', color: '#0A0A93' }}
              >
                Encontre empresas no Google Maps e{' '}
                <span style={{ background: 'linear-gradient(90deg, #008BFE, #09C0E0)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>
                  fale com elas
                </span>
                {' '}por WhatsApp e e-mail.
              </h1>

              <p className="text-lg text-muted-foreground mb-10 max-w-xl animate-fade-in [animation-delay:200ms]">
                O DizPara busca empresas no Google Maps e envia suas campanhas por <strong>e-mail</strong> e <strong>WhatsApp</strong>, tudo na mesma plataforma. Você não precisa de planilha.
              </p>

              <div className="flex flex-col sm:flex-row gap-3 mb-8 animate-fade-in [animation-delay:300ms] justify-center lg:justify-start">
                <Link to="/auth?tab=signup">
                  <button
                    className="inline-flex items-center justify-center gap-2 h-14 px-8 rounded-xl font-extrabold text-base group transition-all duration-200"
                    style={{
                      background: 'linear-gradient(135deg, #BCE34F, #a8cc44)',
                      color: '#0A0A93',
                      boxShadow: '0 8px 30px rgba(188,227,79,0.4)',
                    }}
                  >
                    Criar conta
                    <ArrowRight size={18} weight="bold" className="group-hover:translate-x-1 transition-transform" />
                  </button>
                </Link>
                <a href="#como-funciona">
                  <button
                    className="inline-flex items-center justify-center gap-2 h-14 px-8 rounded-xl font-bold text-base border-2 transition-all duration-200 hover:bg-brand-navy/5"
                    style={{ borderColor: '#0A0A93', color: '#0A0A93' }}
                  >
                    Ver como funciona
                  </button>
                </a>
              </div>

            </div>

            {/* RIGHT: Lottie animation */}
            <div className="flex-1 flex items-center justify-center max-w-lg w-full">
              <div className="relative w-full max-w-md">
                {/* Glow behind animation */}
                <div
                  className="absolute inset-0 rounded-full pointer-events-none"
                  style={{ background: 'radial-gradient(circle, rgba(9,192,224,0.15) 0%, transparent 70%)', transform: 'scale(1.3)' }}
                />
                <SafeLottie src={LOTTIE_ROCKET} style={{ width: '100%', height: '420px' }} />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ─── STATS BAR ─── */}
      <section
        className="relative overflow-hidden py-16 grain mesh-grid"
        style={{
          background: 'linear-gradient(90deg, #0A0A93 0%, #050550 100%)',
          borderTop: '1px solid rgba(188,227,79,0.15)',
          borderBottom: '1px solid rgba(188,227,79,0.15)',
        }}
      >
        <FloatOrb
          className="absolute -top-20 left-[8%] w-56 h-56 rounded-full pointer-events-none"
          style={{ background: 'radial-gradient(circle, rgba(9,192,224,0.18), transparent 70%)', filter: 'blur(40px)' }}
          yRange={16}
          duration={10}
        />
        <FloatOrb
          className="absolute -bottom-24 right-[6%] w-64 h-64 rounded-full pointer-events-none"
          style={{ background: 'radial-gradient(circle, rgba(188,227,79,0.12), transparent 70%)', filter: 'blur(48px)' }}
          yRange={14}
          duration={12}
          delay={1.4}
        />
        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-8">
            {stats.map((s, i) => (
              <ScrollReveal key={s.label} variant="scaleIn" delay={i * 0.1} className="text-center">
                <p className="text-3xl sm:text-4xl font-extrabold text-white mb-1">
                  <Counter value={s.value} />
                </p>
                <p className="text-sm text-white/50">{s.label}</p>
              </ScrollReveal>
            ))}
          </div>
        </div>
      </section>

      {/* ─── FEATURES ─── */}
      <section id="recursos" className="py-24 bg-background">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <ScrollReveal className="text-center mb-16">
            <span
              className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-widest px-3 py-1.5 rounded-full mb-4 text-brand-navy dark:text-white"
              style={{ background: 'rgba(10,10,147,0.08)' }}
            >
              Recursos
            </span>
            <h2 className="text-3xl sm:text-4xl font-bold text-foreground mb-4">
              O que o DizPara faz por você
            </h2>
            <p className="text-muted-foreground max-w-xl mx-auto">
              Da busca no Google Maps até a resposta do cliente, o trabalho acontece dentro do DizPara, sem ferramenta extra.
            </p>
          </ScrollReveal>

          {/* Hero features */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 mb-4">
            {features.filter(f => f.tier === 'hero').map((f, i) => (
              <ScrollReveal key={f.title} variant="fadeUp" delay={i * 0.09}>
              <div
                className="group p-6 rounded-2xl bg-card border border-border/60 hover:shadow-xl hover:-translate-y-1 transition-all duration-300 cursor-default h-full"
              >
                <div className={`w-12 h-12 rounded-xl flex items-center justify-center mb-4 ${f.bg} group-hover:scale-110 transition-transform duration-300`}>
                  <f.icon size={24} weight="fill" className={f.color} />
                </div>
                <h3 className="font-bold text-sm mb-2 text-foreground">{f.title}</h3>
                <p className="text-xs text-muted-foreground leading-relaxed">{f.description}</p>
              </div>
              </ScrollReveal>
            ))}
          </div>

          {/* Features secundárias — compactas */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {features.filter(f => f.tier === 'chip').map((f, i) => (
              <ScrollReveal key={f.title} variant="fadeUp" delay={i * 0.05}>
              <div
                className="group flex items-center gap-3 px-4 py-3.5 rounded-xl bg-card border border-border/50 hover:border-border hover:shadow-sm transition-all duration-200 cursor-default h-full"
              >
                <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${f.bg} group-hover:scale-110 transition-transform duration-200`}>
                  <f.icon size={16} weight="fill" className={f.color} />
                </div>
                <span className="text-xs font-semibold text-foreground leading-tight">{f.title}</span>
              </div>
              </ScrollReveal>
            ))}
          </div>
        </div>
      </section>

      {/* ─── FEATURE HIGHLIGHT (Trocô-style "Funcionalidade Exclusiva") ─── */}
      <section className="py-24 overflow-hidden" style={{ background: 'linear-gradient(180deg, hsl(var(--muted)) 0%, hsl(var(--background)) 100%)' }}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col lg:flex-row items-center gap-16">

            {/* LEFT: text */}
            <ScrollReveal variant="fadeLeft" className="flex-1 max-w-xl">
              <span
                className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-widest px-3 py-1.5 rounded-full mb-6"
                style={{ background: 'rgba(9,192,224,0.1)', color: '#09C0E0' }}
              >
                WhatsApp
              </span>
              <h2 className="text-3xl sm:text-4xl font-extrabold text-foreground mb-6 leading-snug">
                Do QR code ao primeiro disparo em minutos.
              </h2>
              <p className="text-muted-foreground text-lg mb-8 leading-relaxed">
                Você conecta seu WhatsApp por QR code, importa leads do Google Maps e dispara as campanhas na mesma plataforma, sem pagar por integrações à parte.
              </p>
              <ul className="space-y-3 mb-8">
                {[
                  { icon: WhatsappLogo, text: 'Conecte seu WhatsApp em menos de 2 minutos via QR code' },
                  { icon: MapPin, text: 'Capture até 60 empresas por busca no Google Maps, por categoria e cidade' },
                  { icon: MegaphoneSimple, text: 'Dispare mensagens personalizadas com variáveis dinâmicas' },
                  { icon: ChartLineUp, text: 'Acompanhe envios, falhas e respostas em tempo real' },
                ].map(({ icon: Icon, text }) => (
                  <li key={text} className="flex items-start gap-3">
                    <div className="w-7 h-7 rounded-lg bg-brand-cyan/10 flex items-center justify-center flex-shrink-0 mt-0.5">
                      <Icon size={14} weight="fill" className="text-brand-cyan" />
                    </div>
                    <span className="text-sm text-muted-foreground">{text}</span>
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
            </ScrollReveal>

            {/* RIGHT: Lottie */}
            <ScrollReveal variant="fadeRight" className="flex-1 flex justify-center max-w-lg w-full">
              <div className="relative w-full">
                <div
                  className="absolute inset-0 pointer-events-none"
                  style={{ background: 'radial-gradient(circle at 50% 50%, rgba(9,192,224,0.1) 0%, transparent 70%)' }}
                />
                <SafeLottie src={LOTTIE_PHONE_CHAT} style={{ width: '100%', height: '420px' }} />
              </div>
            </ScrollReveal>
          </div>
        </div>
      </section>

      {/* ─── CAMPAIGN ANIMATION ─── */}
      <Suspense fallback={<div style={{ minHeight: 420 }} />}>
        <CampaignAnimation />
      </Suspense>

      {/* ─── CAMPAIGN TYPES ─── */}
      <section className="py-24 bg-background">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-14">
            <span
              className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-widest px-3 py-1.5 rounded-full mb-4 text-brand-navy dark:text-white"
              style={{ background: 'rgba(10,10,147,0.08)' }}
            >
              Tipos de campanha
            </span>
            <h2 className="text-3xl sm:text-4xl font-extrabold mb-4 text-brand-navy dark:text-white">
              Dois tipos de campanha,{' '}
              <span style={{ background: 'linear-gradient(90deg, #008BFE, #09C0E0)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>
                cada um com suas regras.
              </span>
            </h2>
            <p className="text-muted-foreground max-w-xl mx-auto">
              Abordar um cliente novo e avisar quem já está na sua base são trabalhos diferentes. O DizPara trata cada um com regras próprias.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-4xl mx-auto">

            {/* ── Prospecção ── */}
            <ScrollReveal variant="fadeLeft">
            <div className="relative rounded-3xl border-2 p-8 overflow-hidden transition-all duration-300 hover:shadow-xl hover:-translate-y-1 h-full" style={{ borderColor: 'rgba(9,192,224,0.3)', background: 'linear-gradient(135deg, rgba(9,192,224,0.04) 0%, transparent 60%)' }}>
              <div className="absolute top-0 left-0 right-0 h-1 rounded-t-3xl" style={{ background: '#09C0E0' }} />
              <div className="w-12 h-12 rounded-2xl flex items-center justify-center mb-5" style={{ background: 'rgba(9,192,224,0.1)' }}>
                <FunnelSimple size={24} weight="fill" style={{ color: '#09C0E0' }} />
              </div>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest mb-3" style={{ background: 'rgba(9,192,224,0.1)', color: '#09C0E0' }}>
                Prospecção
              </div>
              <h3 className="text-xl font-extrabold text-foreground mb-3">Dispara e qualifica as respostas.</h3>
              <p className="text-sm text-muted-foreground mb-6 leading-relaxed">
                Com a automação de IA ligada, cada resposta é analisada e o lead é qualificado sem você intervir.
              </p>
              <ul className="space-y-3 mb-6">
                {[
                  'Qualificação por IA ao receber resposta (você ativa em 1 clique)',
                  'Move o lead pelo Pipeline Kanban sem intervenção',
                  'Dispara automações ao mudar de status',
                  'Serve para a primeira abordagem e para buscar clientes ativamente',
                ].map(t => (
                  <li key={t} className="flex items-start gap-2.5">
                    <Check size={14} weight="bold" className="mt-0.5 flex-shrink-0" style={{ color: '#09C0E0' }} />
                    <span className="text-sm text-muted-foreground">{t}</span>
                  </li>
                ))}
              </ul>
              <div className="pt-5 border-t" style={{ borderColor: 'rgba(9,192,224,0.15)' }}>
                <p className="text-xs italic leading-relaxed text-muted-foreground/70">
                  Exemplo: você busca "clínicas estéticas em SP" e dispara no WhatsApp. O lead responde, a IA qualifica e ele aparece como Qualificado no seu Kanban.
                </p>
              </div>
            </div>
            </ScrollReveal>

            {/* ── Marketing ── */}
            <ScrollReveal variant="fadeRight">
            <div className="relative rounded-3xl border-2 p-8 overflow-hidden transition-all duration-300 hover:shadow-xl hover:-translate-y-1 h-full" style={{ borderColor: 'rgba(0,139,254,0.3)', background: 'linear-gradient(135deg, rgba(0,139,254,0.04) 0%, transparent 60%)' }}>
              <div className="absolute top-0 left-0 right-0 h-1 rounded-t-3xl" style={{ background: '#008BFE' }} />
              <div className="w-12 h-12 rounded-2xl flex items-center justify-center mb-5" style={{ background: 'rgba(0,139,254,0.1)' }}>
                <MegaphoneSimple size={24} weight="fill" style={{ color: '#008BFE' }} />
              </div>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest mb-3" style={{ background: 'rgba(0,139,254,0.1)', color: '#008BFE' }}>
                Marketing / Broadcast
              </div>
              <h3 className="text-xl font-extrabold text-foreground mb-3">Anuncia para toda a base.</h3>
              <p className="text-sm text-muted-foreground mb-6 leading-relaxed">
                Disparo em massa para sua lista sem acionar automações. Para promoções, datas especiais e novidades de produto.
              </p>
              <ul className="space-y-3 mb-6">
                {[
                  'Envia para toda a sua base em ritmo seguro, sem ativar o pipeline nem a qualificação por IA',
                  'Acompanha envios, falhas e respostas de cada disparo, em tempo real',
                  'Reduz o risco de bloqueio com intervalos entre mensagens, 10 dias de aquecimento automático do número e limites diários',
                  'Serve para Black Friday, Natal, lançamentos e novidades',
                ].map(t => (
                  <li key={t} className="flex items-start gap-2.5">
                    <Check size={14} weight="bold" className="mt-0.5 flex-shrink-0" style={{ color: '#008BFE' }} />
                    <span className="text-sm text-muted-foreground">{t}</span>
                  </li>
                ))}
              </ul>
              <div className="pt-5 border-t" style={{ borderColor: 'rgba(0,139,254,0.15)' }}>
                <p className="text-xs italic leading-relaxed text-muted-foreground/70">
                  Exemplo: "Feliz Natal! ❄️ Aproveite 20% OFF esta semana." vai para 350 clientes ao longo da semana, sem interferir no CRM.
                </p>
              </div>
            </div>
            </ScrollReveal>

          </div>
        </div>
      </section>

      {/* ─── COMO FUNCIONA ─── */}
      <section id="como-funciona" className="py-24 bg-background">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <ScrollReveal className="text-center mb-16">
            <span
              className="inline-flex text-xs font-black uppercase tracking-widest px-3 py-1.5 rounded-full mb-4 text-[#5a7a00] dark:text-brand-lime"
              style={{ background: 'rgba(188,227,79,0.15)' }}
            >
              Como funciona
            </span>
            <h2 className="text-3xl sm:text-4xl font-bold text-foreground mb-4">
              Em 3 passos
            </h2>
            <p className="text-muted-foreground max-w-xl mx-auto">
              Você configura uma vez e o DizPara captura e dispara no automático.
            </p>
          </ScrollReveal>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-10 relative">
            {/* Connecting lines — from center of icon col1→col2 and col2→col3 */}
            <div className="hidden md:block absolute h-px" style={{ top: '48px', left: 'calc(16.67% + 48px)', width: 'calc(33.33% - 96px)', background: 'linear-gradient(90deg, #09C0E0 0%, #008BFE 100%)' }} />
            <div className="hidden md:block absolute h-px" style={{ top: '48px', left: 'calc(50% + 48px)', width: 'calc(33.33% - 96px)', background: 'linear-gradient(90deg, #008BFE 0%, #BCE34F 100%)' }} />

            {steps.map((item, idx) => (
              <ScrollReveal key={item.step} variant="fadeUp" delay={idx * 0.15}>
              <div className="flex flex-col items-center text-center">
                <div className="relative inline-flex mb-6">
                  <div className={`w-24 h-24 rounded-3xl flex items-center justify-center border-2 ${item.bg} ${item.border} shadow-lg`}>
                    <item.icon size={36} weight="fill" className={item.color} />
                  </div>
                  <span
                    className="absolute -top-3 -right-3 w-8 h-8 rounded-full text-xs font-extrabold flex items-center justify-center shadow-md text-white"
                    style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
                  >
                    {item.step.slice(1)}
                  </span>
                </div>
                <h3 className="text-lg font-bold mb-3 text-foreground">{item.title}</h3>
                <p className="text-muted-foreground text-sm leading-relaxed max-w-xs">{item.desc}</p>
              </div>
              </ScrollReveal>
            ))}
          </div>
        </div>
      </section>

      {/* ─── KANBAN DEMO ─── */}
      <Suspense fallback={<div style={{ minHeight: 420 }} />}>
        <KanbanDemo />
      </Suspense>

      {/* ─── ÂNCORA DE PREÇO (antes dos planos) ─── */}
      <PriceAnchorCta monthly={plans[0].monthly} leadsPerMonth={BASICO_LEADS_MES} />

      {/* ─── PRICING ─── */}
      <section id="pricing" className="py-24 bg-background">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <ScrollReveal className="text-center mb-16">
            <span
              className="inline-flex text-xs font-black uppercase tracking-widest px-3 py-1.5 rounded-full mb-4 text-[#5a7a00] dark:text-brand-lime"
              style={{ background: 'rgba(188,227,79,0.15)' }}
            >
              Planos
            </span>
            <h2 className="text-3xl sm:text-4xl font-bold text-foreground mb-4">
              Quanto custa
            </h2>
            <p className="text-muted-foreground max-w-xl mx-auto">
              Escolha o plano pelo volume de leads que você precisa. Não há taxa de setup.
            </p>

            {/* Toggle mensal / anual */}
            <div role="group" aria-label="Período de cobrança" className="flex items-center justify-center gap-1 mt-8 p-1 rounded-full bg-muted/60 border border-border/50 w-fit mx-auto">
              <button
                onClick={() => setBillingPeriod('monthly')}
                aria-pressed={billingPeriod === 'monthly'}
                className={`px-5 py-2 rounded-full text-sm font-semibold transition-all ${
                  billingPeriod === 'monthly'
                    ? 'bg-[#0A0A93] text-white shadow-md'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                Mensal
              </button>
              <button
                onClick={() => setBillingPeriod('annual')}
                aria-pressed={billingPeriod === 'annual'}
                className={`flex items-center gap-2 px-5 py-2 rounded-full text-sm font-semibold transition-all ${
                  billingPeriod === 'annual'
                    ? 'bg-[#0A0A93] text-white shadow-md'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                Anual
                <span
                  className="text-[10px] font-black px-1.5 py-0.5 rounded-full"
                  style={{
                    background: billingPeriod === 'annual' ? '#BCE34F' : 'rgba(188,227,79,0.25)',
                    color: '#3a5200',
                  }}
                >
                  -10%
                </span>
              </button>
            </div>
          </ScrollReveal>

          {/* Plan cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto items-stretch mb-10">
            {plans.map((plan, planIdx) => {
              return (
              <ScrollReveal key={plan.name} variant="scaleIn" delay={planIdx * 0.1} className="relative">
                {/* Halo pulsante atras do Pro (Mais popular) */}
                {plan.highlight && (
                  <div
                    aria-hidden="true"
                    className="absolute -inset-1 rounded-[28px] opacity-60 blur-xl -z-10 animate-pulse"
                    style={{
                      background: 'linear-gradient(135deg, #008BFE 0%, #09C0E0 50%, #BCE34F 100%)',
                      animationDuration: '3s',
                    }}
                  />
                )}
              <div
                className={`relative flex flex-col rounded-3xl border p-8 transition-all duration-300 h-full ${
                  plan.highlight
                    ? 'shadow-2xl scale-105'
                    : 'border-border/60 bg-card hover:shadow-lg hover:scale-[1.01]'
                }`}
                style={plan.highlight ? {
                  backgroundImage: `${NOISE_BG}, linear-gradient(160deg, #0A0A93 0%, #050550 100%)`,
                  // soft-light (não overlay): achado de revisão -- overlay
                  // sem atenuação de opacidade (ao contrário da .grain::before,
                  // que passa por opacity:0.05 antes de misturar) deixava o
                  // ruído visível demais justamente no card mais importante
                  // da seção. soft-light produz o mesmo efeito de textura com
                  // contraste muito mais baixo, sem precisar de nó extra no DOM.
                  backgroundBlendMode: 'soft-light',
                  border: 'none',
                  boxShadow: '0 25px 60px rgba(10,10,147,0.5), 0 0 0 1px rgba(9,192,224,0.3), inset 0 1px 0 rgba(255,255,255,0.1)',
                } : undefined}
              >
                {/* Popular badge */}
                {plan.badge && (
                  <div className="absolute -top-4 left-1/2 -translate-x-1/2">
                    <span
                      className="text-[10px] font-black uppercase tracking-widest px-4 py-1.5 rounded-full shadow-lg flex items-center gap-1 text-[#0A0A93]"
                      style={{ background: 'linear-gradient(135deg, #BCE34F, #a8cc44)', boxShadow: '0 4px 14px rgba(188,227,79,0.4)' }}
                    >
                      <Star size={10} weight="fill" />
                      {plan.badge}
                    </span>
                  </div>
                )}

                <div className="mb-8">
                  <h3 className={`text-lg font-bold mb-1 ${plan.highlight ? 'text-white' : 'text-foreground'}`}>{plan.name}</h3>
                  <p className={`text-sm mb-4 ${plan.highlight ? 'text-white/50' : 'text-muted-foreground'}`}>{plan.description}</p>

                  {billingPeriod === 'annual' && plan.annualMonthly > 0 ? (
                    <>
                      <div className="flex items-baseline gap-1 mb-0.5">
                        <span className={`text-sm line-through ${plan.highlight ? 'text-white/30' : 'text-muted-foreground/50'}`}>
                          {plan.price}
                        </span>
                      </div>
                      <div className="flex items-baseline gap-1 mb-0.5">
                        <span className={`text-4xl font-extrabold ${plan.highlight ? 'text-white' : 'text-foreground'}`}>
                          R${plan.annualMonthly}
                        </span>
                        <span className={`text-sm ${plan.highlight ? 'text-white/50' : 'text-muted-foreground'}`}>/mês</span>
                      </div>
                      <p className={`text-[11px] ${plan.highlight ? 'text-white/40' : 'text-muted-foreground'}`}>
                        Cobrado R${plan.annualTotal.toLocaleString('pt-BR')}/ano
                      </p>
                    </>
                  ) : (
                    <div className="flex items-baseline gap-1">
                      <span className={`text-4xl font-extrabold ${plan.highlight ? 'text-white' : 'text-foreground'}`}>
                        {plan.price}
                      </span>
                      {plan.period && (
                        <span className={`text-sm ${plan.highlight ? 'text-white/50' : 'text-muted-foreground'}`}>{plan.period}</span>
                      )}
                    </div>
                  )}
                </div>

                <ul className="space-y-3 flex-1 mb-8">
                  {plan.features.map((feat) => (
                    <li key={feat.text} className="flex items-start gap-2.5 text-sm">
                      {feat.included ? (
                        <Check size={16} weight="bold" className={plan.highlight ? 'text-brand-lime mt-0.5 flex-shrink-0' : 'text-brand-cyan mt-0.5 flex-shrink-0'} />
                      ) : (
                        <X size={16} weight="bold" className="text-muted-foreground/30 mt-0.5 flex-shrink-0" />
                      )}
                      <span className={`${feat.included ? (plan.highlight ? 'text-white/90' : 'text-foreground/80') : 'text-muted-foreground/40'}`}>
                        {feat.text}
                      </span>
                    </li>
                  ))}
                </ul>

                <Link
                  to="/auth?tab=signup"
                  className="w-full py-3 px-6 rounded-xl font-bold text-sm transition-all duration-200 flex items-center justify-center gap-2 hover:opacity-90 active:scale-[0.98]"
                  style={
                    plan.highlight
                      ? { background: 'linear-gradient(135deg, #BCE34F, #a8cc44)', color: '#0A0A93', boxShadow: '0 4px 20px rgba(188,227,79,0.4)' }
                      : { background: '#0A0A93', color: 'white' }
                  }
                >
                  {plan.cta}
                  <ArrowRight size={14} weight="bold" />
                </Link>
              </div>
              </ScrollReveal>
              )
            })}
          </div>

          {/* Business / Enterprise — banner compacto */}
          <div className="max-w-5xl mx-auto mb-8">
            <a
              href={`https://wa.me/${BUSINESS_CONTACT_WHATSAPP}?text=${encodeURIComponent('Olá! Tenho interesse no plano Business do DizPara e gostaria de discutir volume e preços customizados.')}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex flex-col sm:flex-row items-center justify-between gap-4 px-6 py-4 rounded-2xl border border-dashed border-muted-foreground/25 hover:border-brand-blue/40 hover:bg-brand-blue/3 transition-all group"
            >
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-muted/60 flex items-center justify-center flex-shrink-0">
                  <Crown size={16} weight="fill" className="text-muted-foreground group-hover:text-brand-blue transition-colors" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-foreground">Plano Business sob medida</p>
                  <p className="text-xs text-muted-foreground">Limites de leads, conexões de WhatsApp e templates definidos para o seu caso, com onboarding e contrato comercial</p>
                </div>
              </div>
              <span className="flex items-center gap-1.5 text-xs font-semibold text-brand-blue whitespace-nowrap group-hover:gap-2.5 transition-all">
                Falar com especialista <ArrowRight size={12} weight="bold" />
              </span>
            </a>
          </div>

          {/* Pacotes extras de leads — destaque sutil */}
          <div className="max-w-5xl mx-auto mb-16 p-6 rounded-2xl border border-brand-blue/20 bg-gradient-to-br from-brand-blue/5 to-brand-cyan/5">
            <div className="flex flex-col sm:flex-row items-center gap-4">
              <div className="w-12 h-12 rounded-xl bg-brand-blue/10 flex items-center justify-center flex-shrink-0">
                <Lightning size={22} weight="fill" className="text-brand-blue" />
              </div>
              <div className="flex-1 text-center sm:text-left">
                <p className="text-sm font-bold text-foreground mb-0.5">Pacotes extras de leads</p>
                <p className="text-xs text-muted-foreground">
                  Se os leads acabarem antes do fim do mês, compre um pacote avulso a partir de <strong className="text-foreground">R$ 65</strong>. Vale para os planos Básico, Starter e Pro.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 justify-center">
                <span className="text-[11px] font-semibold px-3 py-1.5 rounded-full bg-card border border-border">150 leads · R$ 65</span>
                <span className="text-[11px] font-semibold px-3 py-1.5 rounded-full bg-card border border-brand-cyan/40">350 leads · R$ 145</span>
                <span className="text-[11px] font-semibold px-3 py-1.5 rounded-full bg-card border border-border">700 leads · R$ 290</span>
              </div>
            </div>
          </div>

          {/* Comparison table (Trocô-style) */}
          <div className="max-w-4xl mx-auto">
            <h3 className="text-lg font-bold text-center mb-6 text-foreground">Comparativo detalhado de planos</h3>
            <div className="rounded-2xl border border-border/60 overflow-x-auto">
              <table className="w-full text-sm min-w-[640px]">
                <thead>
                  <tr style={{ backgroundImage: `${NOISE_BG}, linear-gradient(90deg, #0A0A93, #050550)`, backgroundBlendMode: 'soft-light' }}>
                    <th className="text-left px-6 py-4 text-white/75 font-medium text-xs uppercase tracking-wide w-2/5">Funcionalidade</th>
                    <th className="text-center px-4 py-4 text-white font-bold text-xs uppercase tracking-wide">Básico</th>
                    <th className="text-center px-4 py-4 text-white font-bold text-xs uppercase tracking-wide">Starter</th>
                    <th className="text-center px-4 py-4 font-bold text-xs uppercase tracking-wide" style={{ color: '#BCE34F' }}>Pro</th>
                    <th className="text-center px-4 py-4 text-white font-bold text-xs uppercase tracking-wide">Business</th>
                  </tr>
                </thead>
                <tbody>
                  {tableFeatures.map((row, i) => (
                    <tr key={row.label} className={i % 2 === 0 ? 'bg-card' : 'bg-muted/20'}>
                      <td className="px-6 py-3.5 text-foreground/80 font-medium text-sm">{row.label}</td>
                      {(['basico', 'inicial', 'pro', 'business'] as const).map((plan) => (
                        <td key={plan} className="px-4 py-3.5 text-center">
                          {typeof row[plan] === 'boolean' ? (
                            row[plan] ? (
                              <Check size={16} weight="bold" className="text-brand-cyan mx-auto" />
                            ) : (
                              <span className="text-muted-foreground/30 font-bold text-base mx-auto block">—</span>
                            )
                          ) : (
                            <span className={`text-sm font-semibold ${plan === 'pro' ? 'text-brand-blue' : 'text-foreground'}`}>
                              {row[plan] as string}
                            </span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground/70 text-center mt-4">
              Quando a base chega ao limite, novas capturas ficam bloqueadas até você liberar espaço ou mudar de plano. Nenhum lead é apagado.
            </p>
          </div>
        </div>
      </section>

      {/* ─── DEPOIMENTOS ─── */}
      <section className="py-24" style={{ background: 'linear-gradient(180deg, hsl(var(--muted)) 0%, hsl(var(--background)) 100%)' }}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <ScrollReveal className="text-center mb-16">
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-amber-50 border border-amber-200 mb-4">
              <Star size={14} weight="fill" className="text-amber-400" />
              <span className="text-xs font-black uppercase tracking-widest text-amber-700">Quem já usa o DizPara</span>
            </div>
            <h2 className="text-3xl sm:text-4xl font-bold text-foreground">
              O que dizem os clientes
            </h2>
          </ScrollReveal>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {testimonials.map((t, ti) => (
              <ScrollReveal key={t.name} variant="fadeUp" delay={ti * 0.1}>
              <div
                className="bg-card border border-border/60 rounded-2xl p-7 hover:shadow-xl hover:-translate-y-1 transition-all duration-300 flex flex-col h-full"
              >
                {/* Stars */}
                <div className="flex gap-1 mb-4" aria-label={`${t.stars} de 5 estrelas`}>
                  {Array.from({ length: t.stars }).map((_, j) => (
                    <Star key={j} size={14} weight="fill" className="text-amber-400" aria-hidden="true" />
                  ))}
                </div>

                {/* Quote */}
                <p className="text-muted-foreground text-sm leading-relaxed mb-6 italic flex-1">
                  "{t.quote}"
                </p>

                {/* Author */}
                <div>
                  <p className="font-semibold text-sm text-foreground">{t.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {t.role}{t.company ? ` · ${t.company}` : ''}{t.segment ? ` · ${t.segment}` : ''}
                  </p>
                </div>
              </div>
              </ScrollReveal>
            ))}
          </div>
          <p className="text-center text-xs text-muted-foreground/70 mt-8">
            Depoimentos de clientes reais. Resultados variam conforme nicho, oferta e volume de prospecção.
          </p>
        </div>
      </section>

      {/* ─── CTA FINAL ─── */}
      <section className="py-28 relative overflow-hidden grain" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        {/* Grid overlay */}
        <div
          className="absolute inset-0 opacity-10 pointer-events-none"
          style={{
            backgroundImage: 'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
            backgroundSize: '50px 50px',
          }}
        />
        <FloatOrb
          yRange={18} duration={7}
          className="absolute top-0 left-1/2 -translate-x-1/2 w-[700px] h-[400px] pointer-events-none"
          style={{ background: 'radial-gradient(ellipse, rgba(9,192,224,0.15) 0%, transparent 70%)' }}
        />
        <FloatOrb
          yRange={14} duration={11} delay={0.8}
          className="absolute -bottom-10 -left-10 w-72 h-72 rounded-full pointer-events-none"
          style={{ background: 'radial-gradient(circle, rgba(188,227,79,0.10), transparent 70%)', filter: 'blur(40px)' }}
        />

        <div className="max-w-3xl mx-auto px-4 sm:px-6 text-center relative z-10">
          <ScrollReveal>
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white/10 border border-white/20 text-white/70 text-sm mb-8">
              <div className="w-2 h-2 rounded-full bg-brand-lime" />
              Feito no Brasil · Suporte em português
            </div>
          </ScrollReveal>
          <ScrollReveal delay={0.08}>
            <h2 className="text-3xl sm:text-5xl font-extrabold text-white mb-4 leading-tight">
              Faça sua primeira busca hoje.
            </h2>
          </ScrollReveal>
          <ScrollReveal delay={0.16}>
            <p className="text-white/60 mb-10 text-lg max-w-xl mx-auto">
              Os leads vêm do Google Maps, os disparos saem por e-mail e WhatsApp, e você acompanha tudo em um só lugar.
            </p>
          </ScrollReveal>
          <ScrollReveal delay={0.24} variant="scaleIn">
            <Link to="/auth?tab=signup">
              <button
                className="btn-shimmer inline-flex items-center gap-3 px-8 py-4 rounded-2xl font-extrabold text-base transition-all duration-200 group"
                style={{
                  background: 'linear-gradient(135deg, #BCE34F, #a8cc44)',
                  color: '#0A0A93',
                  boxShadow: '0 8px 40px rgba(188,227,79,0.35)',
                }}
              >
                Criar conta
                <ArrowRight size={18} weight="bold" className="group-hover:translate-x-1 transition-transform" />
              </button>
            </Link>
          </ScrollReveal>
          <ScrollReveal delay={0.3}>
            <p className="text-white/30 text-sm mt-6">Cancele quando quiser · Sem taxa de setup · Sem fidelidade</p>
          </ScrollReveal>
        </div>
      </section>

      {/* ─── CONTATO / NEWSLETTER ─── */}
      <section className="py-16 bg-background border-t border-border/40">
        <div className="max-w-lg mx-auto px-4 sm:px-6 text-center">
          {leadState === 'success' ? (
            <div className="flex flex-col items-center gap-2">
              <div className="w-12 h-12 rounded-full flex items-center justify-center mb-2" style={{ background: 'rgba(9,192,224,0.12)' }}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4L19 7" stroke="#09C0E0" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
              </div>
              <p className="font-bold text-foreground">Recebemos seu contato!</p>
              <p className="text-sm text-muted-foreground">Se tudo der certo, chega um e-mail nosso na sua caixa de entrada em instantes.</p>
            </div>
          ) : (
            <>
              <h2 className="font-extrabold text-lg text-foreground mb-2">Quer saber mais antes de começar?</h2>
              <p className="text-muted-foreground text-sm mb-5">Deixe seu e-mail e a gente te conta como o DizPara funciona.</p>
              <form onSubmit={handleLeadCapture} className="flex flex-col sm:flex-row gap-2">
                <label htmlFor="landing-lead-email" className="sr-only">E-mail</label>
                {/* Honeypot anti-bot: escondido visualmente, nunca display:none (bots ignoram display:none às vezes, mas preenchem tudo visível ao DOM). */}
                <input
                  type="text"
                  name="empresa_website"
                  value={leadHp}
                  onChange={e => setLeadHp(e.target.value)}
                  tabIndex={-1}
                  autoComplete="off"
                  style={{ position: 'absolute', left: '-9999px', width: '1px', height: '1px', opacity: 0 }}
                  aria-hidden="true"
                />
                <input
                  id="landing-lead-email"
                  type="email"
                  value={leadEmail}
                  onChange={e => setLeadEmail(e.target.value)}
                  placeholder="seu@email.com"
                  required
                  disabled={leadState === 'loading'}
                  className="flex-1 h-11 px-4 rounded-xl border border-border text-sm outline-none focus:border-cyan-400 transition-colors disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={leadState === 'loading'}
                  className="h-11 px-5 rounded-xl font-bold text-sm text-white flex-shrink-0 disabled:opacity-60"
                  style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
                >
                  {leadState === 'loading' ? '...' : 'Quero saber mais'}
                </button>
              </form>
              {leadState === 'error' && (
                <p className="text-xs text-red-500 mt-2">{leadError}</p>
              )}
            </>
          )}
        </div>
      </section>

      {/* ─── FOOTER ─── */}
      <footer className="border-t border-border bg-background">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-14 pb-8">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-12 mb-12">

            {/* Brand column */}
            <div className="md:col-span-1">
              <div className="flex items-center gap-2 mb-4">
                <div style={{ boxShadow: '0 0 14px rgba(9,192,224,0.3)' }} className="rounded-xl">
                  <Logo variant="badge" size={36} />
                </div>
                <span className="font-extrabold text-xl text-brand-navy dark:text-white">DizPara</span>
              </div>
              <p className="text-sm text-muted-foreground mb-4 leading-relaxed">
                Plataforma de captura de leads e disparo de campanhas por e-mail e WhatsApp.
              </p>
              <div className="space-y-1 text-xs text-muted-foreground mb-4">
                <a href="https://vnone.com.br" target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 hover:opacity-70 transition-opacity">
                  <img src="/vn-one-logo.png" alt="VN One" className="h-4 w-auto object-contain" style={{ filter: 'invert(1)' }} />
                  <span className="font-semibold">VN One</span>
                </a>
                <p>CNPJ 62.924.262/0001-08</p>
              </div>
              <div className="space-y-1 text-xs text-muted-foreground">
                <div className="flex items-center gap-1.5">
                  <Envelope size={11} />
                  <span>contato@vnone.com.br</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Phone size={11} />
                  <span>(81) 98445-1243</span>
                </div>
              </div>
            </div>

            {/* Produto */}
            <div>
              <p className="font-black text-xs uppercase tracking-widest text-foreground mb-4">Produto</p>
              <ul className="space-y-2.5">
                {[
                  { label: 'Recursos', href: '#recursos' },
                  { label: 'Como funciona', href: '#como-funciona' },
                  { label: 'Preços', href: '#pricing' },
                  { label: 'Changelog', href: '/changelog' },
                ].map(item => (
                  <li key={item.label}>
                    {item.href.startsWith('/') ? (
                      <Link to={item.href} className="text-sm text-muted-foreground hover:text-foreground transition-colors">{item.label}</Link>
                    ) : (
                      <a href={item.href} className="text-sm text-muted-foreground hover:text-foreground transition-colors">{item.label}</a>
                    )}
                  </li>
                ))}
              </ul>
            </div>

            {/* Suporte */}
            <div>
              <p className="font-black text-xs uppercase tracking-widest text-foreground mb-4">Suporte</p>
              <ul className="space-y-2.5">
                {[
                  { label: 'Central de ajuda', href: '/ajuda' },
                  { label: 'Termos de Uso', href: '/termos' },
                  { label: 'Política de Privacidade', href: '/privacidade' },
                  { label: 'LGPD', href: '/lgpd' },
                ].map(item => (
                  <li key={item.label}>
                    <Link to={item.href} className="text-sm text-muted-foreground hover:text-foreground transition-colors">{item.label}</Link>
                  </li>
                ))}
              </ul>
            </div>

            {/* Empresa */}
            <div>
              <p className="font-black text-xs uppercase tracking-widest text-foreground mb-4">Empresa</p>
              <ul className="space-y-2.5">
                {[
                  { label: 'Sobre nós', href: '/sobre' },
                  { label: 'Blog', href: '/blog' },
                ].map(item => (
                  <li key={item.label}>
                    <Link to={item.href} className="text-sm text-muted-foreground hover:text-foreground transition-colors">{item.label}</Link>
                  </li>
                ))}
              </ul>
              {/* Social links */}
              <div className="flex items-center gap-3 mt-6">
                {[
                  { icon: InstagramLogo, label: 'Instagram', href: 'https://www.instagram.com/vn.one_/' },
                  { icon: LinkedinLogo, label: 'LinkedIn', href: 'https://www.linkedin.com/in/victornogueira-vn/' },
                ].map(({ icon: Icon, label, href }) => (
                  <a
                    key={label}
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={label}
                    className="w-8 h-8 rounded-lg border border-border/60 flex items-center justify-center text-muted-foreground hover:text-foreground hover:border-brand-cyan/30 transition-all"
                  >
                    <Icon size={14} />
                  </a>
                ))}
              </div>
            </div>
          </div>

          {/* Bottom bar */}
          <div className="border-t border-border/40 pt-6 flex flex-col sm:flex-row items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              © {new Date().getFullYear()} DizPara ·{' '}
              <a href="https://vnone.com.br" target="_blank" rel="noopener noreferrer" className="hover:underline">VN One</a>. Todos os direitos reservados.
            </p>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Envelope size={11} />
              contato@vnone.com.br
            </div>
          </div>
        </div>
      </footer>

      {/* ── Botão WhatsApp flutuante ─────────────────────────────── */}
      <WhatsAppButton whatsapp={BUSINESS_CONTACT_WHATSAPP} />

      {/* ── Scroll-to-top (aparece após 400px de scroll) ─────────── */}
      <ScrollTopButton />

    </div>
    </MotionConfig>
  )
}
