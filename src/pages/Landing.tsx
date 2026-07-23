import { Link } from 'react-router-dom'
import { useEffect, useState, useRef, lazy, Suspense, Component } from 'react'
import type { ReactNode } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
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
  Clock,
  ArrowUpRight,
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
} from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { Logo } from '@/components/ui/Logo'
import { useMeta } from '@/hooks/useMeta'
import { MouseGlow } from '@/components/fx/MouseGlow'
// Animações decorativas abaixo da dobra — lazy para tirar framer-motion e
// @dnd-kit do bundle de entrada. Sem isso, /auth (e o 1º paint da landing)
// baixavam ~184kb de @dnd-kit sem necessidade. Carregam sob demanda ao rolar.
const CampaignAnimation = lazy(() => import('@/components/landing/CampaignAnimation').then(m => ({ default: m.CampaignAnimation })))
const KanbanDemo = lazy(() => import('@/components/landing/KanbanDemo').then(m => ({ default: m.KanbanDemo })))
// IntegrationHub eh importado quando incluirmos o hub visual na landing

// Contato comercial pro plano Business — mesma constante usada no app autenticado.
const BUSINESS_CONTACT_WHATSAPP = '5581984451243' // comercial DizPara

// ─── Lottie animation files (bundled locally — evita dependência de CDN + CSP)
const LOTTIE_ROCKET = '/animations/rocket.json'
const LOTTIE_PHONE_CHAT = '/animations/phone-chat.json'
const LOTTIE_WORKFLOW = '/animations/workflow.json' // fallback

// ─── Static data ──────────────────────────────────────────────────────────────
const features = [
  // ── Hero (4 principais — exibidas com card completo) ──────────────
  {
    icon: Broadcast,
    title: 'Radar de Oportunidades',
    description: 'Pare de caçar leads manualmente. Crie um monitor do seu nicho e o DizPara varre o Google Maps toda semana, trazendo negócios novos até você — é só revisar e aceitar.',
    color: 'text-brand-cyan',
    bg: 'bg-brand-cyan/10',
  },
  {
    icon: MapPin,
    title: 'Captura via Google Maps',
    description: 'Encontre empresas por categoria e localização. Importamos nome, telefone, site e avaliações automaticamente.',
    color: 'text-brand-cyan',
    bg: 'bg-brand-cyan/10',
  },
  {
    icon: WhatsappLogo,
    title: 'WhatsApp nativo',
    description: 'Conecte seu número via QR code e dispare mensagens em massa com taxa de abertura de 98%.',
    color: 'text-green-500',
    bg: 'bg-green-500/10',
  },
  {
    icon: EnvelopeSimple,
    title: 'Disparos por E-mail',
    description: 'Use seu próprio SMTP ou Gmail. Crie campanhas personalizadas e acompanhe entrega em tempo real.',
    color: 'text-brand-blue',
    bg: 'bg-brand-blue/10',
  },
  {
    icon: Sparkle,
    title: 'Qualificação por IA',
    description: 'O DizPara analisa automaticamente as respostas do WhatsApp com GPT-4o e qualifica leads com interesse genuíno — sem você precisar ler cada conversa.',
    color: 'text-violet-500',
    bg: 'bg-violet-500/10',
  },
  // ── Secundárias (exibidas como chips compactos) ───────────────────
  {
    icon: ChartLineUp,
    title: 'Analytics em tempo real',
    description: 'Acompanhe taxa de entrega, abertura e conversão de cada campanha com gráficos detalhados.',
    color: 'text-amber-500',
    bg: 'bg-amber-500/10',
  },
  {
    icon: Lightning,
    title: 'Automação de campanhas',
    description: 'Agende disparos para o melhor horário e deixe o DizPara trabalhar enquanto você foca no negócio.',
    color: 'text-brand-lime',
    bg: 'bg-brand-lime/10',
  },
  {
    icon: Kanban,
    title: 'Pipeline Kanban',
    description: 'Visualize seus leads em um funil visual. Arraste cards entre colunas ou deixe as automações mover leads automaticamente.',
    color: 'text-brand-blue',
    bg: 'bg-brand-blue/10',
  },
  {
    icon: Funnel,
    title: 'Smart Lists',
    description: 'Crie segmentos dinâmicos com regras: leads quentes, sem contato há 30 dias, por cidade e muito mais.',
    color: 'text-teal-500',
    bg: 'bg-teal-500/10',
  },
  {
    icon: FileText,
    title: 'Formulários de Captura',
    description: 'Crie formulários públicos com link e QR Code. Capture leads inbound do seu site, Instagram ou WhatsApp Bio.',
    color: 'text-brand-blue',
    bg: 'bg-brand-blue/10',
  },
  {
    icon: Database,
    title: 'Dedup inteligente',
    description: 'Nunca importe o mesmo lead duas vezes. Detectamos duplicatas pelo ID do Google Maps automaticamente.',
    color: 'text-purple-500',
    bg: 'bg-purple-500/10',
  },
  {
    icon: ShieldCheck,
    title: 'Multi-empresa seguro',
    description: 'Isolamento total por empresa garantido por Row Level Security — nenhum dado vaza entre contas.',
    color: 'text-brand-navy',
    bg: 'bg-brand-navy/10',
  },
  {
    icon: Export,
    title: 'Export CSV',
    description: 'Exporte seus leads a qualquer momento no formato CSV para usar em outras ferramentas do seu stack.',
    color: 'text-rose-500',
    bg: 'bg-rose-500/10',
  },
  {
    icon: Buildings,
    title: 'Enriquecimento de empresas',
    description: 'Complete o cadastro do lead com dados oficiais do CNPJ: razão social, porte, CNAE e situação cadastral.',
    color: 'text-indigo-500',
    bg: 'bg-indigo-500/10',
  },
  {
    icon: ArrowsLeftRight,
    title: 'Sequências multicanal',
    description: 'Crie cadências automáticas que combinam E-mail e WhatsApp, com condições de avanço entre as etapas.',
    color: 'text-fuchsia-500',
    bg: 'bg-fuchsia-500/10',
  },
  {
    icon: ChatsCircle,
    title: 'Disparo para grupos de WhatsApp',
    description: 'Envie campanhas direto para grupos de WhatsApp, não só para contatos individuais — texto, imagem, vídeo ou documento.',
    color: 'text-green-500',
    bg: 'bg-green-500/10',
  },
  {
    icon: CalendarCheck,
    title: 'Agendamento de campanhas',
    description: 'Programe seus disparos para o melhor horário e deixe o DizPara enviar no momento certo, sem você acompanhar.',
    color: 'text-emerald-500',
    bg: 'bg-emerald-500/10',
  },
]

const plans = [
  {
    name: 'Básico',
    price: 'R$67',
    monthly: 67,
    annualMonthly: 60,
    annualTotal: 724,
    period: '/mês',
    description: 'Para quem quer testar a prospecção',
    highlight: false,
    badge: null,
    features: [
      { text: '200 leads capturados/mês via Google Maps', included: true },
      { text: 'Radar de Oportunidades: 1 monitor', included: true },
      { text: '1 conta de e-mail SMTP', included: true },
      { text: 'Campanhas de e-mail ilimitadas', included: true },
      { text: '1 formulário de captura', included: true },
      { text: 'Pipeline Kanban', included: true },
      { text: 'Export CSV de leads', included: true },
      { text: 'Dedup automático por Google Maps ID', included: true },
      { text: '1 usuário (somente admin)', included: true },
      { text: '1 Fluxo PLUS (automação visual)', included: true },
      { text: 'WhatsApp não incluído', included: false },
      { text: 'Qualificação automática por IA', included: false },
      { text: 'Agendamento de campanhas', included: false },
      { text: 'Campanhas para grupos de WhatsApp', included: false },
    ],
    cta: 'Começar agora',
    ctaVariant: 'outline' as const,
  },
  {
    name: 'Starter',
    price: 'R$147',
    monthly: 147,
    annualMonthly: 132,
    annualTotal: 1588,
    period: '/mês',
    description: 'Para quem está começando a prospectar',
    highlight: false,
    badge: null,
    features: [
      { text: '450 leads capturados/mês via Google Maps', included: true },
      { text: 'Radar de Oportunidades: 3 monitores', included: true },
      { text: '1 conexão WhatsApp', included: true },
      { text: '50 campanhas de WhatsApp/mês', included: true },
      { text: 'Campanhas para grupos de WhatsApp', included: true },
      { text: '2 contas de e-mail SMTP', included: true },
      { text: '100 qualificações automáticas por semana', included: true },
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
      { text: 'Suporte prioritário', included: false },
    ],
    cta: 'Começar agora',
    ctaVariant: 'outline' as const,
  },
  {
    name: 'Pro',
    price: 'R$347',
    monthly: 347,
    annualMonthly: 312,
    annualTotal: 3748,
    period: '/mês',
    description: 'Prospecte no piloto automático — sem anúncios',
    highlight: true,
    badge: 'Mais popular',
    features: [
      { text: '500 qualificações automáticas por semana', included: true },
      { text: 'IA qualifica leads no WhatsApp automaticamente', included: true },
      { text: 'Transcrição de áudio do WhatsApp', included: true },
      { text: '1.300 leads capturados/mês via Google Maps', included: true },
      { text: 'Radar de Oportunidades: 10 monitores', included: true },
      { text: '3 conexões WhatsApp', included: true },
      { text: '150 campanhas de WhatsApp/mês', included: true },
      { text: 'Campanhas para grupos de WhatsApp', included: true },
      { text: '5 contas de e-mail SMTP', included: true },
      { text: 'Campanhas de e-mail ilimitadas', included: true },
      { text: 'Agendamento de campanhas', included: true },
      { text: 'Gerar mensagens com IA', included: true },
      { text: '25 formulários de captura', included: true },
      { text: 'Pipeline Kanban + automações', included: true },
      { text: 'Dashboard e analytics avançados', included: true },
      { text: 'Até 10 usuários na equipe', included: true },
      { text: '10 Fluxos PLUS (automações visuais)', included: true },
      { text: 'Pacotes extras de leads sob demanda', included: true },
      { text: 'Suporte prioritário', included: true },
    ],
    cta: 'Escolher Pro',
    ctaVariant: 'lime' as const,
  },
]

const tableFeatures = [
  { label: 'Leads capturados/mês', basico: '200', inicial: '450', pro: '1.300', business: 'Customizado' },
  { label: 'Radar de Oportunidades (monitores)', basico: '1', inicial: '3', pro: '10', business: 'Ilimitados' },
  { label: 'Fluxos PLUS (automações visuais)', basico: '1', inicial: '5', pro: '10', business: '25' },
  { label: 'Conexões WhatsApp', basico: '—', inicial: '1', pro: '3', business: '5+' },
  { label: 'Campanhas de WhatsApp/mês', basico: '—', inicial: '50', pro: '150', business: '250' },
  { label: 'Campanhas para grupos de WhatsApp', basico: false, inicial: true, pro: true, business: true },
  { label: 'Contas de e-mail SMTP', basico: '1', inicial: '2', pro: '5', business: 'Sob demanda' },
  { label: 'Qualificações IA por semana', basico: '—', inicial: '100', pro: '500', business: 'Customizado' },
  { label: 'Qualificação automática por IA', basico: false, inicial: true, pro: true, business: true },
  { label: 'Transcrição de áudio (WhatsApp)', basico: false, inicial: true, pro: true, business: true },
  { label: 'Campanhas de e-mail', basico: 'Ilimitadas', inicial: 'Ilimitadas', pro: 'Ilimitadas', business: 'Ilimitadas' },
  { label: 'Formulários de captura', basico: '1', inicial: '5', pro: '25', business: 'Ilimitados' },
  { label: 'Smart Lists (segmentos)', basico: false, inicial: true, pro: true, business: true },
  { label: 'Pipeline Kanban', basico: true, inicial: true, pro: true, business: true },
  { label: 'Export CSV de leads', basico: true, inicial: true, pro: true, business: true },
  { label: 'Agendamento de campanhas', basico: false, inicial: true, pro: true, business: true },
  { label: 'Gerar mensagens com IA', basico: false, inicial: true, pro: true, business: true },
  { label: 'Dedup inteligente', basico: true, inicial: true, pro: true, business: true },
  { label: 'Analytics avançados', basico: false, inicial: false, pro: true, business: true },
  { label: 'Membros da equipe', basico: '1', inicial: '3', pro: '10', business: 'Ilimitados' },
  { label: 'Suporte', basico: 'E-mail', inicial: 'WhatsApp', pro: 'Prioritário', business: 'Dedicado' },
]

const testimonials = [
  {
    name: 'Daniel Francisco',
    role: 'CEO',
    company: 'Visto Studio',
    segment: 'Audiovisual & Fotografia',
    quote: 'Usamos o DizPara para capturar empresas no Google Maps e disparar propostas de fotografia corporativa. Em poucas semanas a agenda já estava cheia de reuniões — resultado que e-mail frio jamais conseguiu.',
    stars: 5,
    logo: '/logos/logo-vistostudio.svg',
    logoBg: '#000000',
  },
  {
    name: 'Wellington Leite',
    role: 'CEO',
    company: 'Criativa Marketing',
    segment: 'Agência de Marketing',
    quote: 'O DizPara virou a base da nossa prospecção. Capturamos leads segmentados do Google Maps e disparamos por WhatsApp com uma taxa de resposta absurda. É a ferramenta que faltava na nossa operação.',
    stars: 5,
    logo: '/logos/logo-criativamarketing.svg',
    logoBg: '#ffffff',
  },
  {
    name: 'Julia Gabrielly',
    role: 'Fisioterapeuta',
    company: '',
    segment: 'Saúde & Bem-estar',
    quote: 'Uso o DizPara para enviar novidades e dicas de saúde para os meus pacientes por WhatsApp. É simples, rápido e a taxa de leitura é muito maior do que qualquer e-mail. Meus pacientes adoram e o engajamento melhorou muito.',
    stars: 5,
    logo: '',
    logoBg: '#e8f5f0',
  },
]

const steps = [
  {
    step: '01',
    icon: MapPin,
    title: 'Capture leads',
    desc: 'Busque "clínicas médicas em Belo Horizonte" e o DizPara importa centenas de leads com nome, telefone e site — sem nenhuma planilha.',
    color: 'text-brand-cyan',
    bg: 'bg-brand-cyan/10',
    border: 'border-brand-cyan/20',
  },
  {
    step: '02',
    icon: MegaphoneSimple,
    title: 'Crie sua campanha',
    desc: 'Monte um e-mail ou mensagem de WhatsApp com variáveis dinâmicas, selecione os leads e defina o horário ideal de envio.',
    color: 'text-brand-blue',
    bg: 'bg-brand-blue/10',
    border: 'border-brand-blue/20',
  },
  {
    step: '03',
    icon: ChartLineUp,
    title: 'Acompanhe resultados',
    desc: 'Veja em tempo real quem recebeu, abriu e clicou. Use os dados para otimizar suas próximas campanhas e escalar o que funciona.',
    color: 'text-brand-lime',
    bg: 'bg-brand-lime/10',
    border: 'border-brand-lime/20',
  },
]

const stats = [
  { value: '10M+', label: 'Empresas indexadas no Google Maps' },
  { value: '98%', label: 'Taxa de entrega de e-mail' },
  { value: '<2min', label: 'Para conectar o WhatsApp' },
  { value: '30 dias', label: 'Ciclo de renovação de leads' },
]

// ─── News types ───────────────────────────────────────────────────────────────
interface NewsArticle {
  title: string
  description: string
  link: string
  pubDate: string
  source: string
}

const FALLBACK_NEWS: NewsArticle[] = [
  {
    title: 'WhatsApp Business cresce 38% e se consolida como principal canal de vendas B2B no Brasil',
    description: 'Com mais de 150 milhões de usuários no país, o WhatsApp Business está redefinindo como empresas prospectam e convertem clientes em 2026. Taxas de resposta chegam a 40% contra 6% do e-mail.',
    link: 'https://rockcontent.com/br/blog/whatsapp-business/',
    pubDate: '2026-05-14',
    source: 'ROCK CONTENT',
  },
  {
    title: 'Email marketing supera redes sociais em ROI pelo terceiro ano consecutivo, mostra pesquisa da HubSpot',
    description: 'Para cada R$1 investido em e-mail marketing, empresas brasileiras retornam em média R$42. O estudo analisou mais de 1.200 campanhas de PMEs em 2025.',
    link: 'https://blog.hubspot.com/marketing/email-marketing',
    pubDate: '2026-05-10',
    source: 'HUBSPOT',
  },
  {
    title: 'Google Maps como ferramenta de prospecção: o novo eldorado do marketing B2B para pequenas empresas',
    description: 'Empresas que utilizam dados do Google Maps para prospecção reportam redução de 60% no custo de aquisição de clientes. A estratégia combina geolocalização, segmentação por categoria e automação de disparos.',
    link: 'https://resultadosdigitais.com.br/marketing/prospecao-de-clientes/',
    pubDate: '2026-05-07',
    source: 'RESULTADOS DIGITAIS',
  },
]

// ─── News section ─────────────────────────────────────────────────────────────
function formatDate(d: string) {
  if (!d) return ''
  try {
    return new Date(d).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })
  } catch { return d }
}

function NewsSection() {
  const [news, setNews] = useState<NewsArticle[]>(FALLBACK_NEWS)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const controller = new AbortController()
    const RSS = 'https://blog.hubspot.com/marketing/rss.xml'
    fetch(`https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(RSS)}&count=3`, { signal: controller.signal })
      .then(r => r.json())
      .then(data => {
        if (data.status === 'ok' && data.items?.length) {
          setNews(data.items.slice(0, 3).map((item: Record<string, string>) => ({
            title: item.title,
            description: (item.description?.replace(/<[^>]*>/g, '').slice(0, 180) ?? '') + '...',
            link: item.link,
            pubDate: item.pubDate?.slice(0, 10) || '',
            source: 'HUBSPOT BLOG',
          })))
        }
      })
      .catch((err) => { if (err.name !== 'AbortError') { /* keep fallback */ } })
      .finally(() => setLoading(false))
    return () => controller.abort()
  }, [])

  return (
    <section id="noticias" className="py-24" style={{ background: 'linear-gradient(180deg, #f8fafc 0%, #ffffff 100%)' }}>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Section header (Trocô-style: title left, image right) */}
        <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between mb-16 gap-8">
          <ScrollReveal variant="fadeLeft" className="max-w-xl">
            <h2 className="text-3xl sm:text-4xl font-extrabold text-foreground mb-3 leading-tight">
              Fique por dentro do que move o{' '}
              <span style={{ color: '#0A0A93' }}>marketing digital.</span>
            </h2>
            <p className="text-muted-foreground mb-4">
              Notícias e tendências sobre campanhas, prospecção e automação — atualizadas para sua tomada de decisão.
            </p>
            <a
              href="/blog"
              className="inline-flex items-center gap-1 font-semibold text-brand-cyan hover:text-brand-blue transition-colors text-sm"
            >
              Ver todos os insights <ArrowRight size={14} weight="bold" />
            </a>
          </ScrollReveal>
          {/* Decorative lottie / illustration */}
          <ScrollReveal variant="fadeRight" className="w-48 h-48 flex-shrink-0 hidden lg:block">
            <SafeLottie src={LOTTIE_WORKFLOW} style={{ width: '100%', height: '100%' }} />
          </ScrollReveal>
        </div>

        {/* News cards (Trocô-style grid) */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {(loading ? FALLBACK_NEWS : news).map((article, ni) => (
            <ScrollReveal key={article.link} variant="fadeUp" delay={ni * 0.1}>
            <article
              className="group flex flex-col bg-white border border-border/60 rounded-2xl p-6 hover:shadow-xl hover:-translate-y-1 transition-all duration-300 overflow-hidden relative h-full"
            >
              {/* Top border accent */}
              <div
                className="absolute top-0 left-0 right-0 h-0.5"
                style={{ background: 'linear-gradient(90deg, #09C0E0, #008BFE)' }}
              />

              {/* Source + time */}
              <div className="flex items-center justify-between mb-4">
                <span
                  className="text-[10px] font-black tracking-widest px-2.5 py-1 rounded-full text-white"
                  style={{ background: 'linear-gradient(90deg, #0A0A93, #008BFE)' }}
                >
                  {article.source}
                </span>
                <div className="flex items-center gap-1 text-muted-foreground">
                  <Clock size={11} />
                  <span className="text-[10px]">{formatDate(article.pubDate)}</span>
                </div>
              </div>

              {/* Title */}
              <h3 className="font-bold text-base text-foreground mb-3 leading-snug group-hover:text-brand-blue transition-colors line-clamp-3">
                {article.title}
              </h3>

              {/* Excerpt */}
              <p className="text-sm text-muted-foreground leading-relaxed flex-1 line-clamp-4">
                {article.description}
              </p>

              {/* CTA */}
              <a
                href={/^https?:\/\//.test(article.link) ? article.link : '#'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 mt-5 text-sm font-semibold text-brand-cyan hover:text-brand-blue transition-colors"
              >
                Ler na íntegra <ArrowUpRight size={14} weight="bold" />
              </a>
            </article>
            </ScrollReveal>
          ))}
        </div>
      </div>
    </section>
  )
}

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

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const parsed = parseCounterValue(value)

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting || observed.current) return
        observed.current = true
        observer.disconnect()

        if (!parsed) {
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
  }, [value])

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
function TestimonialAvatar({ logo, logoBg, name, company }: { logo: string; logoBg: string; name: string; company: string }) {
  const [failed, setFailed] = useState(false)
  const showFallback = !logo || failed
  return (
    <div
      className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 overflow-hidden border border-border/40"
      style={{ background: showFallback ? 'linear-gradient(135deg, #0A0A93, #09C0E0)' : logoBg }}
    >
      {showFallback ? (
        <span style={{ color: 'white', fontWeight: 'bold', fontSize: 16 }}>{name.charAt(0)}</span>
      ) : (
        <img
          src={logo}
          alt={company || name}
          className="w-full h-full object-contain p-1"
          onError={() => setFailed(true)}
        />
      )}
    </div>
  )
}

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

// ─── Floating orb (respeita prefers-reduced-motion) ──────────────────────────
function FloatOrb({ className, style, yRange = 20, duration = 8, delay = 0 }: {
  className?: string
  style?: React.CSSProperties
  yRange?: number
  duration?: number
  delay?: number
}) {
  const prefersReduced = useReducedMotion()
  if (prefersReduced) return <div className={className} style={style} />
  return (
    <motion.div
      animate={{ y: [0, -yRange, 0] }}
      transition={{ duration, repeat: Infinity, ease: 'easeInOut', delay }}
      className={className}
      style={style}
    />
  )
}

// ─── Scroll reveal ───────────────────────────────────────────────────────────
const revealVariants = {
  fadeUp:    { hidden: { opacity: 0, y: 48 },   visible: { opacity: 1, y: 0 } },
  fadeDown:  { hidden: { opacity: 0, y: -48 },  visible: { opacity: 1, y: 0 } },
  fadeLeft:  { hidden: { opacity: 0, x: -64 },  visible: { opacity: 1, x: 0 } },
  fadeRight: { hidden: { opacity: 0, x: 64 },   visible: { opacity: 1, x: 0 } },
  scaleIn:   { hidden: { opacity: 0, scale: 0.82 }, visible: { opacity: 1, scale: 1 } },
  rotateIn:  { hidden: { opacity: 0, scale: 0.9, rotate: -6 }, visible: { opacity: 1, scale: 1, rotate: 0 } },
}
type RevealVariant = keyof typeof revealVariants

function ScrollReveal({
  children,
  variant = 'fadeUp',
  delay = 0,
  className,
}: {
  children: ReactNode
  variant?: RevealVariant
  delay?: number
  className?: string
}) {
  const prefersReduced = useReducedMotion()
  const v = revealVariants[variant]
  if (prefersReduced) return <div className={className}>{children}</div>
  return (
    <motion.div
      initial={v.hidden}
      whileInView={v.visible}
      viewport={{ once: false, margin: '-40px' }}
      transition={{ duration: 0.6, delay, ease: [0.16, 1, 0.3, 1] }}
      className={className}
    >
      {children}
    </motion.div>
  )
}

// ─── Main Landing Page ────────────────────────────────────────────────────────
export default function LandingPage() {
  useMeta({
    title: 'Captura de Leads do Google Maps + WhatsApp e E-mail',
    description: 'Capture leads de empresas direto do Google Maps, dispare campanhas por WhatsApp e e-mail e qualifique prospects com IA. Prospecção B2B automatizada para PMEs brasileiras. Comece hoje.',
    canonical: 'https://dizpara.com/',
    ogImage: 'https://dizpara.com/og-image.png',
  })
  const [billingPeriod, setBillingPeriod] = useState<'monthly' | 'annual'>('monthly')
  const [scrolled, setScrolled] = useState(false)

  useEffect(() => {
    const handler = () => setScrolled(window.scrollY > 24)
    window.addEventListener('scroll', handler, { passive: true })
    return () => window.removeEventListener('scroll', handler)
  }, [])

  return (
    <div className="min-h-screen bg-background overflow-x-hidden relative">
      {/* Mouse-tracking glow global (desliga em mobile + reduced-motion) */}
      <MouseGlow color="rgba(0, 139, 254, 0.08)" size={720} intensity={1} />

      {/* ─── NAVBAR ─── */}
      <header
        className={`sticky top-0 z-50 transition-all duration-300 ${
          scrolled
            ? 'bg-white/92 backdrop-blur-md border-b border-border/40 shadow-sm'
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
            <span className="font-extrabold text-lg" style={{ color: '#0A0A93' }}>DizPara</span>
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
                NOVO: Disparos por WhatsApp + ciclo de leads de 30 dias
              </div>

              <h1
                className="text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight text-foreground mb-6 animate-fade-in [animation-delay:100ms]"
                style={{ lineHeight: '1.1', color: '#0A0A93' }}
              >
                Capture leads,{' '}
                <span style={{ background: 'linear-gradient(90deg, #008BFE, #09C0E0)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>
                  dispare campanhas
                </span>
                ,{' '}
                feche negócios.
              </h1>

              <p className="text-lg text-muted-foreground mb-10 max-w-xl animate-fade-in [animation-delay:200ms]">
                O DizPara captura empresas diretamente do Google Maps e dispara campanhas personalizadas por <strong>e-mail</strong> e <strong>WhatsApp</strong> com poucos cliques. Sem planilhas, sem complicação.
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
      <section className="py-16 border-y border-border/40" style={{ background: 'linear-gradient(90deg, #0A0A93 0%, #050550 100%)' }}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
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
      <section id="recursos" className="py-24 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <ScrollReveal className="text-center mb-16">
            <span
              className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-widest px-3 py-1.5 rounded-full mb-4"
              style={{ background: 'rgba(10,10,147,0.08)', color: '#0A0A93' }}
            >
              Poderoso e Intuitivo
            </span>
            <h2 className="text-3xl sm:text-4xl font-bold text-foreground mb-4">
              Tudo que você precisa para gerar e disparar leads
            </h2>
            <p className="text-muted-foreground max-w-xl mx-auto">
              Do Google Maps à caixa de entrada do cliente — o DizPara automatiza todo o ciclo de prospecção com zero configuração complexa.
            </p>
          </ScrollReveal>

          {/* Hero features — 4 principais */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 mb-4">
            {features.slice(0, 4).map((f, i) => (
              <ScrollReveal key={f.title} variant="fadeUp" delay={i * 0.09}>
              <div
                className="group p-6 rounded-2xl bg-white border border-border/60 hover:shadow-xl hover:-translate-y-1 transition-all duration-300 cursor-default h-full"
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
            {features.slice(4).map((f, i) => (
              <ScrollReveal key={f.title} variant="fadeUp" delay={i * 0.05}>
              <div
                className="group flex items-center gap-3 px-4 py-3.5 rounded-xl bg-white border border-border/50 hover:border-border hover:shadow-sm transition-all duration-200 cursor-default h-full"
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
      <section className="py-24 overflow-hidden" style={{ background: 'linear-gradient(180deg, #f8f9ff 0%, #ffffff 100%)' }}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col lg:flex-row items-center gap-16">

            {/* LEFT: text */}
            <ScrollReveal variant="fadeLeft" className="flex-1 max-w-xl">
              <span
                className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-widest px-3 py-1.5 rounded-full mb-6"
                style={{ background: 'rgba(9,192,224,0.1)', color: '#09C0E0' }}
              >
                Funcionalidade Exclusiva
              </span>
              <h2 className="text-3xl sm:text-4xl font-extrabold text-foreground mb-6 leading-snug" style={{ color: '#0A0A93' }}>
                Disparo na palma da sua mão, literalmente.
              </h2>
              <p className="text-muted-foreground text-lg mb-8 leading-relaxed">
                Esqueça ferramentas complicadas e integrações que custam fortunas. Com o DizPara, você conecta seu WhatsApp via QR code, importa leads do Google Maps e dispara campanhas personalizadas — tudo em uma mesma plataforma, em minutos.
              </p>
              <ul className="space-y-3 mb-8">
                {[
                  { icon: WhatsappLogo, text: 'Conecte seu WhatsApp em menos de 2 minutos via QR code' },
                  { icon: MapPin, text: 'Capture centenas de leads do Google Maps por categoria e cidade' },
                  { icon: MegaphoneSimple, text: 'Dispare mensagens personalizadas com variáveis dinâmicas' },
                  { icon: ChartLineUp, text: 'Acompanhe entrega e taxa de abertura em tempo real' },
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
      <section className="py-24 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-14">
            <span
              className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-widest px-3 py-1.5 rounded-full mb-4"
              style={{ background: 'rgba(10,10,147,0.08)', color: '#0A0A93' }}
            >
              Flexível por design
            </span>
            <h2 className="text-3xl sm:text-4xl font-extrabold mb-4" style={{ color: '#0A0A93' }}>
              Duas campanhas,{' '}
              <span style={{ background: 'linear-gradient(90deg, #008BFE, #09C0E0)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>
                dois propósitos distintos.
              </span>
            </h2>
            <p className="text-muted-foreground max-w-xl mx-auto">
              Nem toda campanha tem o mesmo objetivo. O DizPara entende isso e separa as regras de cada uma.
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
              <h3 className="text-xl font-extrabold text-foreground mb-3">Dispara, ouve e converte.</h3>
              <p className="text-sm text-muted-foreground mb-6 leading-relaxed">
                A IA analisa cada resposta, qualifica o lead automaticamente e move ele pelo funil — sem você precisar tocar em nada.
              </p>
              <ul className="space-y-3 mb-6">
                {[
                  'Qualificação automática por IA ao receber resposta',
                  'Move o lead pelo Pipeline Kanban sem intervenção',
                  'Dispara automações ao mudar de status',
                  'Ideal para cold outreach e captação ativa de clientes',
                ].map(t => (
                  <li key={t} className="flex items-start gap-2.5">
                    <Check size={14} weight="bold" className="mt-0.5 flex-shrink-0" style={{ color: '#09C0E0' }} />
                    <span className="text-sm text-muted-foreground">{t}</span>
                  </li>
                ))}
              </ul>
              <div className="pt-5 border-t" style={{ borderColor: 'rgba(9,192,224,0.15)' }}>
                <p className="text-xs italic leading-relaxed" style={{ color: 'rgba(0,0,0,0.4)' }}>
                  "Clínicas estéticas em SP" → WhatsApp → Lead responde → IA qualifica → Reunião marcada automaticamente.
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
                  'Envia para milhares sem ativar o pipeline nem a qualificação IA',
                  'Rastreia entrega, abertura e cliques em tempo real',
                  'Anti-ban com intervalos aleatórios e limites diários',
                  'Ideal para Black Friday, Natal, lançamentos e novidades',
                ].map(t => (
                  <li key={t} className="flex items-start gap-2.5">
                    <Check size={14} weight="bold" className="mt-0.5 flex-shrink-0" style={{ color: '#008BFE' }} />
                    <span className="text-sm text-muted-foreground">{t}</span>
                  </li>
                ))}
              </ul>
              <div className="pt-5 border-t" style={{ borderColor: 'rgba(0,139,254,0.15)' }}>
                <p className="text-xs italic leading-relaxed" style={{ color: 'rgba(0,0,0,0.4)' }}>
                  "Feliz Natal! ❄️ Aproveite 20% OFF esta semana." → 3.500 clientes → sem interferir no CRM.
                </p>
              </div>
            </div>
            </ScrollReveal>

          </div>
        </div>
      </section>

      {/* ─── COMO FUNCIONA ─── */}
      <section id="como-funciona" className="py-24 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <ScrollReveal className="text-center mb-16">
            <span
              className="inline-flex text-xs font-black uppercase tracking-widest px-3 py-1.5 rounded-full mb-4"
              style={{ background: 'rgba(188,227,79,0.15)', color: '#5a7a00' }}
            >
              Como funciona
            </span>
            <h2 className="text-3xl sm:text-4xl font-bold text-foreground mb-4">
              Em 3 passos simples
            </h2>
            <p className="text-muted-foreground max-w-xl mx-auto">
              Configure uma vez e deixe o DizPara capturar e disparar no piloto automático.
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

      {/* ─── PRICING ─── */}
      <section id="pricing" className="py-24 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <ScrollReveal className="text-center mb-16">
            <span
              className="inline-flex text-xs font-black uppercase tracking-widest px-3 py-1.5 rounded-full mb-4"
              style={{ background: 'rgba(188,227,79,0.15)', color: '#5a7a00' }}
            >
              Planos
            </span>
            <h2 className="text-3xl sm:text-4xl font-bold text-foreground mb-4">
              Preços simples e transparentes
            </h2>
            <p className="text-muted-foreground max-w-xl mx-auto">
              Escolha o plano certo para o seu momento. Sem taxa de setup, sem surpresas na fatura.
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
                  -25%
                </span>
              </button>
            </div>
          </ScrollReveal>

          {/* Plan cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto items-stretch mb-10">
            {plans.map((plan, planIdx) => {
              const isBusiness = plan.name === 'Business'
              const ctaHref = isBusiness
                ? `https://wa.me/${BUSINESS_CONTACT_WHATSAPP}?text=${encodeURIComponent('Olá! Tenho interesse no plano Business do DizPara e gostaria de discutir volume e preços customizados.')}`
                : '/auth?tab=signup'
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
                    : 'border-border/60 bg-white hover:shadow-lg hover:scale-[1.01]'
                }`}
                style={plan.highlight ? {
                  background: 'linear-gradient(160deg, #0A0A93 0%, #050550 100%)',
                  border: 'none',
                  boxShadow: '0 25px 60px rgba(10,10,147,0.5), 0 0 0 1px rgba(9,192,224,0.3), inset 0 1px 0 rgba(255,255,255,0.1)',
                } : undefined}
              >
                {/* Popular badge */}
                {plan.badge && (
                  <div className="absolute -top-4 left-1/2 -translate-x-1/2">
                    <span
                      className={`text-[10px] font-black uppercase tracking-widest px-4 py-1.5 rounded-full shadow-lg flex items-center gap-1 ${
                        isBusiness ? 'text-white' : 'text-[#0A0A93]'
                      }`}
                      style={
                        isBusiness
                          ? { background: 'linear-gradient(135deg, #635BFF, #4F46E5)', boxShadow: '0 4px 14px rgba(99,91,255,0.4)' }
                          : { background: 'linear-gradient(135deg, #BCE34F, #a8cc44)', boxShadow: '0 4px 14px rgba(188,227,79,0.4)' }
                      }
                    >
                      {isBusiness ? <Crown size={10} weight="fill" /> : <Star size={10} weight="fill" />}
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
                      <span className={`text-4xl font-extrabold ${plan.highlight ? 'text-white' : 'text-foreground'} ${isBusiness ? '!text-2xl' : ''}`}>
                        {plan.price}
                      </span>
                      {plan.period && (
                        <span className={`text-sm ${plan.highlight ? 'text-white/50' : 'text-muted-foreground'}`}>{plan.period}</span>
                      )}
                    </div>
                  )}

                  {isBusiness && (
                    <p className="text-[11px] text-muted-foreground mt-2">Preço calculado conforme volume e necessidades específicas</p>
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

                <a
                  href={ctaHref}
                  target={isBusiness ? '_blank' : undefined}
                  rel={isBusiness ? 'noopener noreferrer' : undefined}
                  className="w-full py-3 px-6 rounded-xl font-bold text-sm transition-all duration-200 flex items-center justify-center gap-2 hover:opacity-90 active:scale-[0.98]"
                  style={
                    plan.highlight
                      ? { background: 'linear-gradient(135deg, #BCE34F, #a8cc44)', color: '#0A0A93', boxShadow: '0 4px 20px rgba(188,227,79,0.4)' }
                      : isBusiness
                        ? { background: 'linear-gradient(135deg, #635BFF, #4F46E5)', color: 'white', boxShadow: '0 4px 20px rgba(99,91,255,0.3)' }
                        : { background: '#0A0A93', color: 'white' }
                  }
                >
                  {isBusiness && <WhatsappLogo size={14} weight="fill" />}
                  {plan.cta}
                  {!isBusiness && <ArrowRight size={14} weight="bold" />}
                </a>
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
                  <p className="text-sm font-semibold text-foreground">Precisa de mais? Plano Business personalizado</p>
                  <p className="text-xs text-muted-foreground">+10.000 leads · múltiplas instâncias WhatsApp · SLA e onboarding dedicado</p>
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
                <p className="text-sm font-bold text-foreground mb-0.5">Acabou seus leads no meio do mês?</p>
                <p className="text-xs text-muted-foreground">
                  Compre pacotes extras avulsos a partir de <strong className="text-foreground">R$ 69 por 1.000 leads</strong>. Disponível em todos os planos.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 justify-center">
                <span className="text-[11px] font-semibold px-3 py-1.5 rounded-full bg-white border border-border">1k · R$ 69</span>
                <span className="text-[11px] font-semibold px-3 py-1.5 rounded-full bg-white border border-brand-cyan/40">5k · R$ 249</span>
                <span className="text-[11px] font-semibold px-3 py-1.5 rounded-full bg-white border border-border">10k · R$ 429</span>
              </div>
            </div>
          </div>

          {/* Comparison table (Trocô-style) */}
          <div className="max-w-4xl mx-auto">
            <h3 className="text-lg font-bold text-center mb-6 text-foreground">Comparativo detalhado de planos</h3>
            <div className="rounded-2xl border border-border/60 overflow-x-auto">
              <table className="w-full text-sm min-w-[640px]">
                <thead>
                  <tr style={{ background: 'linear-gradient(90deg, #0A0A93, #050550)' }}>
                    <th className="text-left px-6 py-4 text-white/75 font-medium text-xs uppercase tracking-wide w-2/5">Funcionalidade</th>
                    <th className="text-center px-4 py-4 text-white font-bold text-xs uppercase tracking-wide">Básico</th>
                    <th className="text-center px-4 py-4 text-white font-bold text-xs uppercase tracking-wide">Starter</th>
                    <th className="text-center px-4 py-4 font-bold text-xs uppercase tracking-wide" style={{ color: '#BCE34F' }}>Pro</th>
                    <th className="text-center px-4 py-4 text-white font-bold text-xs uppercase tracking-wide">Business</th>
                  </tr>
                </thead>
                <tbody>
                  {tableFeatures.map((row, i) => (
                    <tr key={row.label} className={i % 2 === 0 ? 'bg-white' : 'bg-muted/20'}>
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
          </div>
        </div>
      </section>

      {/* ─── DEPOIMENTOS ─── */}
      <section className="py-24" style={{ background: 'linear-gradient(180deg, #f8f9ff 0%, #ffffff 100%)' }}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <ScrollReveal className="text-center mb-16">
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-amber-50 border border-amber-200 mb-4">
              <Star size={14} weight="fill" className="text-amber-400" />
              <span className="text-xs font-black uppercase tracking-widest text-amber-700">+100 empresas</span>
            </div>
            <h2 className="text-3xl sm:text-4xl font-bold text-foreground">
              O que nossos clientes dizem sobre o DizPara.
            </h2>
          </ScrollReveal>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {testimonials.map((t, ti) => (
              <ScrollReveal key={t.name} variant="fadeUp" delay={ti * 0.1}>
              <div
                className="bg-white border border-border/60 rounded-2xl p-7 hover:shadow-xl hover:-translate-y-1 transition-all duration-300 flex flex-col h-full"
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
                <div className="flex items-center gap-3">
                  <TestimonialAvatar logo={t.logo} logoBg={t.logoBg} name={t.name} company={t.company} />
                  <div>
                    <p className="font-semibold text-sm text-foreground">{t.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {t.role}{t.company ? ` · ${t.company}` : ''}{t.segment ? ` — ${t.segment}` : ''}
                    </p>
                  </div>
                </div>
              </div>
              </ScrollReveal>
            ))}
          </div>
        </div>
      </section>

      {/* ─── CTA FINAL ─── */}
      <section className="py-28 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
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

        <ScrollReveal className="max-w-3xl mx-auto px-4 sm:px-6 text-center relative z-10">
          <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white/10 border border-white/20 text-white/70 text-sm mb-8">
            <div className="w-2 h-2 rounded-full bg-brand-lime animate-pulse" />
            Plataforma 100% operacional
          </div>
          <h2 className="text-3xl sm:text-5xl font-extrabold text-white mb-4 leading-tight">
            Comece a transformar sua prospecção hoje.
          </h2>
          <p className="text-white/60 mb-10 text-lg max-w-xl mx-auto">
            Tenha acesso ao Google Maps como fonte de leads, dispare por e-mail e WhatsApp e acompanhe tudo em um só lugar.
          </p>
          <Link to="/auth?tab=signup">
            <button
              className="inline-flex items-center gap-3 px-8 py-4 rounded-2xl font-extrabold text-base transition-all duration-200 group"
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
          <p className="text-white/30 text-sm mt-6">Sem cartão de crédito · Cancele quando quiser</p>
        </ScrollReveal>
      </section>

      {/* ─── NOTÍCIAS ─── */}
      <NewsSection />

      {/* ─── FOOTER ─── */}
      <footer className="border-t border-border bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-14 pb-8">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-12 mb-12">

            {/* Brand column */}
            <div className="md:col-span-1">
              <div className="flex items-center gap-2 mb-4">
                <div style={{ boxShadow: '0 0 14px rgba(9,192,224,0.3)' }} className="rounded-xl">
                  <Logo variant="badge" size={36} />
                </div>
                <span className="font-extrabold text-xl" style={{ color: '#0A0A93' }}>DizPara</span>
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
                  { label: 'Notícias', href: '#noticias' },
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
              © {new Date().getFullYear()} DizPara —{' '}
              <a href="https://vnone.com.br" target="_blank" rel="noopener noreferrer" className="hover:underline">VN One</a>. Todos os direitos reservados.
            </p>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
              Todos os sistemas operacionais
            </div>
          </div>
        </div>
      </footer>

      {/* ── Botão WhatsApp flutuante ─────────────────────────────── */}
      <WhatsAppButton whatsapp={BUSINESS_CONTACT_WHATSAPP} />

      {/* ── Scroll-to-top (aparece após 400px de scroll) ─────────── */}
      <ScrollTopButton />

    </div>
  )
}
