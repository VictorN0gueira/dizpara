import React, { useState, useEffect, useRef } from 'react'
import { useSearchParams, useNavigate, Link } from 'react-router-dom'
import { toast } from 'sonner'
import { useQuery } from '@tanstack/react-query'
import { useOrg, STORAGE_CAP_LIMITS } from '@/app/providers/OrgContext'
import { supabase } from '@/shared/lib/supabase'
import { IntegrationHub } from '@/shared/components/fx/IntegrationHub'
import { PLAN_FEATURE_MATRIX } from '@/shared/lib/planFeatures'
import {
  Check,
  Crown,
  Lightning,
  Star,
  EnvelopeSimple,
  WhatsappLogo,
  Headset,
  ArrowUpRight,
  MapPin,
  Broadcast,
  DownloadSimple,
  CalendarBlank,
  ShieldCheck,
  SealCheck,
  MegaphoneSimple,
  CheckCircle,
  X,
  CaretDown,
  UsersThree,
  Sparkle,
  CreditCard,
  ArrowRight,
  Warning,
  Prohibit,
  FileText,
  FunnelSimple,
  Kanban,
  CircleNotch,
  Lock,
  ChatsCircle,
  Database,
  CursorClick,
  Globe,
  Plugs,
} from '@phosphor-icons/react'
import { SITE_ENRICH_OPENS_AT, siteEnrichDowngradeNote, siteEnrichQuotaText, stripSiteEnrichDate } from '@/shared/lib/siteEnrichment'
import { useSiteEnrichStatus } from '@/shared/hooks/useSiteEnrichStatus'
import type { Plan as PlanSlug } from '@/shared/types/database'

// ─── Tipos ────────────────────────────────────────────────────────────────────
interface Feature {
  icon: React.ElementType
  text: string
  disabled?: boolean
}

interface Plan {
  key: string
  name: string
  price: string
  monthly: number
  annualMonthly?: number  // preço mensal equivalente no plano anual
  annualTotal?: number    // total cobrado no plano anual
  period: string
  description: string
  icon: React.ElementType
  accentColor: string
  highlight: boolean
  priceId: string
  annualPriceId?: string  // Price ID Stripe para cobrança anual
  features: Feature[]
  cta: string
}

// Pacotes extras de leads (one-time). O saldo nao expira — acumula entre
// ciclos ate ser consumido (ver migration 034). Stripe Price IDs v2 2026.
export interface LeadTopup {
  key: string
  amount: number      // quantidade de leads
  price: string
  priceCents: number
  priceId: string     // Stripe Price ID (one-time payment, mode='payment')
  highlight?: boolean
}

export const leadTopups: LeadTopup[] = [
  { key: 'topup_150', amount: 150,  price: 'R$ 65',  priceCents: 6500,  priceId: 'price_1UCkVFDEIM6JilOt3KaDK3yJ' },
  { key: 'topup_350', amount: 350,  price: 'R$ 145', priceCents: 14500, priceId: 'price_1UCkVGDEIM6JilOtOLhhSl2M', highlight: true },
  { key: 'topup_700', amount: 700,  price: 'R$ 290', priceCents: 29000, priceId: 'price_1UCkVHDEIM6JilOtfu4Qp93n' },
]

// Pacotes extras de qualificações por IA (one-time). Saldo nunca expira (migration 162).
const aiTopups: { key: string; amount: number; price: string; priceCents: number; priceId: string; highlight?: boolean }[] = [
  { key: 'ai_100',  amount: 100,  price: 'R$ 35',  priceCents: 3500,  priceId: 'price_1UCkVIDEIM6JilOtPlmbiAfd' },
  { key: 'ai_500',  amount: 500,  price: 'R$ 119', priceCents: 11900, priceId: 'price_1UCkVIDEIM6JilOtgx8WPYKh', highlight: true },
  { key: 'ai_2k',  amount: 2000, price: 'R$ 329', priceCents: 32900, priceId: 'price_1UCkVJDEIM6JilOtPF1RtX0F' },
]

// Pacotes extras de disparo de campanha WhatsApp (one-time). Saldo nunca
// expira (migration 486). Disparo = campanha lançada, não volume de mensagem.
const whatsappCampaignTopups: { key: string; amount: number; price: string; priceCents: number; priceId: string; highlight?: boolean }[] = [
  { key: 'wa_10', amount: 10, price: 'R$ 18', priceCents: 1800, priceId: 'price_1UCLPxDEIM6JilOtgqFELRYY' },
  { key: 'wa_25', amount: 25, price: 'R$ 40', priceCents: 4000, priceId: 'price_1UCLPyDEIM6JilOtGsotVLuT', highlight: true },
  { key: 'wa_60', amount: 60, price: 'R$ 90', priceCents: 9000, priceId: 'price_1UCLPyDEIM6JilOtZdW5PXSu' },
]

// Contato comercial pra plano Business (sob consulta)
const BUSINESS_CONTACT_WHATSAPP = '5581984451243' // comercial DizPara

// ─── Dados dos planos ─────────────────────────────────────────────────────────
const plans: Plan[] = [
  {
    key: 'basico',
    name: 'Básico',
    price: 'R$87',
    monthly: 87,
    annualMonthly: 78,
    annualTotal: 936,
    period: '/mês',
    description: 'Para começar a prospectar com o essencial',
    icon: Star,
    accentColor: '#6B7280',
    highlight: false,
    priceId: 'price_1UCkVBDEIM6JilOthtlaQWvW',
    annualPriceId: 'price_1UCkVCDEIM6JilOtXkEUJ60m',
    cta: 'Começar agora',
    features: [
      { icon: MapPin, text: '200 leads/mês via Google Maps' },
      { icon: Database, text: 'Base de até 1.500 leads guardados' },
      { icon: Globe, text: `Enriquecimento de leads pelo site: ${siteEnrichQuotaText('basico')}` },
      { icon: Broadcast, text: 'Radar de Oportunidades: 1 monitor' },
      { icon: EnvelopeSimple, text: '1 conta de e-mail SMTP' },
      { icon: MegaphoneSimple, text: 'Campanhas de e-mail ilimitadas' },
      { icon: FileText, text: '1 formulário de captura' },
      { icon: UsersThree, text: '1 membro (só você)' },
      { icon: Kanban, text: 'Pipeline Kanban' },
      { icon: DownloadSimple, text: 'Export CSV de leads' },
      { icon: ShieldCheck, text: 'Dedup inteligente por Place ID' },
      { icon: Headset, text: 'Suporte por e-mail e WhatsApp (até 24h úteis)' },
      { icon: Lightning, text: '1 Fluxo PLUS (automação visual)' },
      { icon: WhatsappLogo, text: 'WhatsApp não incluído', disabled: true },
      { icon: SealCheck, text: 'WhatsApp API Oficial (Meta) não incluído', disabled: true },
      { icon: Sparkle, text: 'Qualificação automática por IA', disabled: true },
      { icon: ChatsCircle, text: 'Campanhas para grupos de WhatsApp', disabled: true },
      { icon: FunnelSimple, text: 'Smart Lists (segmentos dinâmicos)', disabled: true },
      { icon: Plugs, text: 'Conexão MCP (assistentes de IA)', disabled: true },
    ],
  },
  {
    key: 'inicial',
    name: 'Starter',
    price: 'R$187',
    monthly: 187,
    annualMonthly: 168,
    annualTotal: 2016,
    period: '/mês',
    description: 'Para quem está começando a prospectar',
    icon: Star,
    accentColor: '#008BFE',
    highlight: false,
    priceId: 'price_1UCkVDDEIM6JilOt2RaOn8EN',
    annualPriceId: 'price_1UCkVDDEIM6JilOtzPUtTmNr',
    cta: 'Começar agora',
    features: [
      { icon: MapPin, text: '450 leads/mês via Google Maps' },
      { icon: Database, text: 'Base de até 3.500 leads guardados' },
      { icon: Globe, text: `Enriquecimento de leads pelo site: ${siteEnrichQuotaText('inicial')}` },
      { icon: Broadcast, text: 'Radar de Oportunidades: 3 monitores' },
      { icon: WhatsappLogo, text: '2 conexões WhatsApp' },
      { icon: SealCheck, text: 'WhatsApp API Oficial (Meta) — até 10 templates aprovados' },
      { icon: MegaphoneSimple, text: '50 campanhas de WhatsApp/mês' },
      { icon: ChatsCircle, text: 'Campanhas para grupos de WhatsApp' },
      { icon: CursorClick, text: 'Mensagens com botões no WhatsApp (após aquecimento)' },
      { icon: EnvelopeSimple, text: '2 contas de e-mail SMTP' },
      { icon: Sparkle, text: '100 créditos de IA por semana (qualificação, gerar mensagem e transcrição compartilham a mesma cota)' },
      { icon: Sparkle, text: 'IA qualifica leads no WhatsApp automaticamente' },
      { icon: Sparkle, text: 'Transcrição de áudio do WhatsApp' },
      { icon: MegaphoneSimple, text: 'Campanhas de e-mail ilimitadas' },
      { icon: CalendarBlank, text: 'Agendamento de campanhas' },
      { icon: Sparkle, text: 'Gerar mensagens com IA' },
      { icon: FileText, text: '5 formulários de captura' },
      { icon: FunnelSimple, text: 'Smart Lists (segmentos dinâmicos)' },
      { icon: UsersThree, text: 'Até 3 membros da equipe' },
      { icon: Kanban, text: 'Pipeline Kanban' },
      { icon: DownloadSimple, text: 'Export CSV de leads' },
      { icon: ShieldCheck, text: 'Dedup inteligente por Place ID' },
      { icon: Lightning, text: '5 Fluxos PLUS (automações visuais)' },
      { icon: Plugs, text: '1 conexão MCP (assistentes de IA)' },
      { icon: Headset, text: 'Suporte por e-mail e WhatsApp (até 24h úteis)' },
    ],
  },
  {
    key: 'pro',
    name: 'Pro',
    price: 'R$547',
    monthly: 547,
    annualMonthly: 492,
    annualTotal: 5904,
    period: '/mês',
    description: 'Prospecte no piloto automático — sem anúncios',
    icon: Lightning,
    accentColor: '#09C0E0',
    highlight: true,
    priceId: 'price_1UCkVEDEIM6JilOtBYJqWgcM',
    annualPriceId: 'price_1UCkVFDEIM6JilOtAq5VhKmL',
    cta: 'Escolher Pro',
    features: [
      { icon: Sparkle, text: '500 créditos de IA por semana (qualificação, gerar mensagem e transcrição compartilham a mesma cota)' },
      { icon: Sparkle, text: 'IA qualifica leads no WhatsApp automaticamente' },
      { icon: Sparkle, text: 'Transcrição de áudio do WhatsApp' },
      { icon: MapPin, text: '1.300 leads/mês via Google Maps' },
      { icon: Database, text: 'Base de até 10.000 leads guardados' },
      { icon: Globe, text: `Enriquecimento de leads pelo site: ${siteEnrichQuotaText('pro')}` },
      { icon: Broadcast, text: 'Radar de Oportunidades: 10 monitores' },
      { icon: WhatsappLogo, text: '5 conexões WhatsApp' },
      { icon: SealCheck, text: 'WhatsApp API Oficial (Meta) — até 30 templates aprovados' },
      { icon: MegaphoneSimple, text: '150 campanhas de WhatsApp/mês' },
      { icon: ChatsCircle, text: 'Campanhas para grupos de WhatsApp' },
      { icon: CursorClick, text: 'Mensagens com botões no WhatsApp (após aquecimento)' },
      { icon: EnvelopeSimple, text: '5 contas de e-mail SMTP' },
      { icon: MegaphoneSimple, text: 'Campanhas de e-mail ilimitadas' },
      { icon: CalendarBlank, text: 'Agendamento de campanhas' },
      { icon: FileText, text: '25 formulários de captura' },
      { icon: FunnelSimple, text: 'Smart Lists (segmentos dinâmicos)' },
      { icon: UsersThree, text: 'Até 10 membros da equipe' },
      { icon: Kanban, text: 'Pipeline Kanban + automações' },
      { icon: Lightning, text: '10 Fluxos PLUS (automações visuais)' },
      { icon: Plugs, text: '3 conexões MCP (assistentes de IA)' },
      { icon: Headset, text: 'Suporte por e-mail e WhatsApp (até 24h úteis)' },
    ],
  },
  {
    key: 'business',
    name: 'Business',
    price: 'Sob consulta',
    monthly: 0, // preco real definido na negociacao
    period: '',
    description: 'Volume customizado para operações de alta escala',
    icon: Crown,
    accentColor: '#BCE34F',
    highlight: false,
    priceId: '', // sem priceId publico — admin atribui manualmente apos contato
    cta: 'Falar com vendas',
    features: [
      { icon: MapPin, text: 'Leads via Google Maps sob medida' },
      { icon: Database, text: 'Base de leads sob medida' },
      { icon: Globe, text: `Enriquecimento de leads pelo site: ${siteEnrichQuotaText('business')}` },
      { icon: Broadcast, text: 'Radar de Oportunidades ilimitado' },
      { icon: EnvelopeSimple, text: 'Contas de e-mail conforme demanda' },
      { icon: WhatsappLogo, text: 'Múltiplas instâncias WhatsApp' },
      { icon: MegaphoneSimple, text: 'Campanhas de WhatsApp sob medida' },
      { icon: ChatsCircle, text: 'Campanhas para grupos de WhatsApp' },
      { icon: CursorClick, text: 'Mensagens com botões no WhatsApp (após aquecimento)' },
      { icon: MegaphoneSimple, text: 'Campanhas de e-mail ilimitadas' },
      { icon: FileText, text: 'Formulários de captura ilimitados' },
      { icon: FunnelSimple, text: 'Smart Lists (segmentos dinâmicos)' },
      { icon: UsersThree, text: 'Membros de equipe ilimitados' },
      { icon: Kanban, text: 'Pipeline Kanban' },
      { icon: CalendarBlank, text: 'Agendamento de campanhas' },
      { icon: Sparkle, text: 'Gerar mensagens com IA' },
      { icon: Sparkle, text: 'Qualificação automática de leads por IA' },
      { icon: Lightning, text: 'Fluxos PLUS (automações visuais) sob medida' },
      { icon: Plugs, text: '10 conexões MCP (assistentes de IA)' },
      { icon: UsersThree, text: 'Onboarding dedicado' },
      { icon: Headset, text: 'Canal direto com a equipe' },
      { icon: ShieldCheck, text: 'Contrato comercial sob medida' },
    ],
  },
]

// Fase 5.4 do plano original: fonte única compartilhada com Landing.tsx —
// era duplicado como `tableRows` aqui e `tableFeatures` lá, e já tinham
// divergido de verdade (faltava a linha "Mensagens com botões" aqui).
const tableRows = PLAN_FEATURE_MATRIX

// ─── Helpers ──────────────────────────────────────────────────────────────────
// redirectToCheckout: usado APENAS para novos assinantes (sem assinatura ativa).
// Para trocar de plano com assinatura já ativa, use changePlan().
async function redirectToCheckout(
  priceId: string,
  mode: 'subscription' | 'payment' = 'subscription',
  purpose?: string,
  setLoading?: (v: boolean) => void,
) {
  if (!priceId || priceId.includes('PLACEHOLDER')) {
    toast.warning('Checkout ainda não configurado — preço Stripe pendente.')
    return
  }

  // Achado 2026-09-04 (auditoria de Billing/Stripe): setLoading precisa ser
  // síncrono, ANTES de qualquer await -- se ficar depois do getSession(), há
  // uma janela real (o estado React ainda não recommitou) em que um duplo
  // clique/toque passa pelo guard `if (checkoutLoading) return` do onClick e
  // dispara uma segunda requisição concorrente. Mesmo padrão já correto em
  // handleCancelSubscription/handleReactivateSubscription.
  setLoading?.(true)

  const { data: { session } } = await (await import('@/shared/lib/supabase')).supabase.auth.getSession()
  if (!session) {
    setLoading?.(false)
    toast.error('Sessão expirada. Faça login novamente.')
    return
  }

  const toastId = toast.loading('Redirecionando para o pagamento...')

  try {
    const res = await fetch(
      `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/create-checkout-session`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ priceId, mode, ...(purpose ? { purpose } : {}) }),
      },
    )
    const json = await res.json()
    if (!res.ok || !json.url) throw new Error(json.error ?? 'Erro ao criar sessão de pagamento')
    toast.dismiss(toastId)
    window.location.href = json.url
  } catch (err) {
    toast.dismiss(toastId)
    setLoading?.(false)
    toast.error('Erro ao redirecionar', {
      description: err instanceof Error ? err.message : 'Tente novamente.',
    })
  }
}

// changePlan: usado para trocar de plano quando já existe uma assinatura Stripe ativa.
// Atualiza a subscription via subscriptions.update() — não cria nova assinatura.
async function changePlan(priceId: string, setLoading?: (v: boolean) => void) {
  if (!priceId || priceId.includes('PLACEHOLDER')) {
    toast.warning('Plano ainda não configurado — preço Stripe pendente.')
    return
  }

  // Mesmo achado/fix de redirectToCheckout acima: setLoading síncrono antes
  // de qualquer await, fecha a janela de duplo clique/duas abas.
  setLoading?.(true)

  const { data: { session } } = await (await import('@/shared/lib/supabase')).supabase.auth.getSession()
  if (!session) {
    setLoading?.(false)
    toast.error('Sessão expirada. Faça login novamente.')
    return
  }

  const toastId = toast.loading('Alterando plano...')

  try {
    const res = await fetch(
      `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/change-plan`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ priceId }),
      },
    )
    const json = await res.json()
    if (!res.ok) throw new Error(json.error ?? 'Erro ao alterar plano')
    toast.dismiss(toastId)
    toast.success('Plano atualizado com sucesso!', {
      description: 'As mudanças entrarão em vigor em instantes.',
    })
  } catch (err) {
    toast.dismiss(toastId)
    toast.error('Erro ao alterar plano', {
      description: err instanceof Error ? err.message : 'Tente novamente.',
    })
  } finally {
    setLoading?.(false)
  }
}

// retryInvoicePayment ("Pagar agora"): cobra AGORA a fatura em aberto de uma assinatura em
// atraso, sem esperar a próxima tentativa do Stripe. Quem decide tudo é o servidor
// (retry-invoice-payment: papel, assinatura da org, fatura aberta); aqui só se dispara e se
// mostra o resultado. Quem libera o acesso é o webhook (invoice.payment_succeeded), então depois
// do sucesso a org é relida algumas vezes até o webhook chegar.
// O refetch da org faz o app remontar esta tela (OrgContext volta a loading), e um estado de
// componente se perderia junto: o prazo do travamento fica no módulo e a tela o relê ao montar.
let payNowLockedUntil = 0
const PAY_NOW_LOCK_MS = 12000

async function retryInvoicePayment(setLoading: (v: boolean) => void, onPaid: () => void) {
  // setLoading síncrono antes de qualquer await: fecha a janela de duplo clique.
  setLoading(true)
  let toastId: string | number | undefined
  // Depois de um pagamento aprovado o botão fica travado até o webhook liberar o acesso (alguns
  // segundos): destravar logo cairia num 2º clique que só devolveria "não há fatura em aberto".
  let keepLocked = false
  try {
    const { data: { session } } = await (await import('@/shared/lib/supabase')).supabase.auth.getSession()
    if (!session) {
      toast.error('Sessão expirada. Faça login novamente.')
      return
    }
    toastId = toast.loading('Cobrando o pagamento pendente...')
    const res = await fetch(
      `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/retry-invoice-payment`,
      { method: 'POST', headers: { Authorization: `Bearer ${session.access_token}` } },
    )
    const json = await res.json().catch(() => ({} as { error?: string; action_url?: string; ok?: boolean }))
    toast.dismiss(toastId)
    if (res.ok && json.ok) {
      toast.success('Pagamento aprovado!', { description: 'Estamos liberando o seu acesso.' })
      keepLocked = true
      payNowLockedUntil = Date.now() + PAY_NOW_LOCK_MS
      setTimeout(() => setLoading(false), PAY_NOW_LOCK_MS)
      onPaid()
      return
    }
    const actionUrl: string | undefined = typeof json.action_url === 'string' ? json.action_url : undefined
    toast.error(json.error ?? 'Não foi possível cobrar agora.', actionUrl
      ? { action: { label: 'Confirmar com o banco', onClick: () => { window.open(actionUrl, '_blank', 'noopener,noreferrer') } } }
      : undefined)
  } catch {
    if (toastId !== undefined) toast.dismiss(toastId)
    toast.error('Não foi possível cobrar agora.', { description: 'Tente novamente em instantes.' })
  } finally {
    if (!keepLocked) setLoading(false)
  }
}

// Abre canal de contato pra plano Business (sob consulta). Prioriza WhatsApp
// (atendimento mais rapido), fallback pra email se o user nao tiver WhatsApp.
function openSalesContact() {
  const message = encodeURIComponent(
    'Olá! Tenho interesse no plano Business do DizPara e gostaria de discutir volume e preços customizados.'
  )
  window.open(`https://wa.me/${BUSINESS_CONTACT_WHATSAPP}?text=${message}`, '_blank', 'noopener,noreferrer')
}

// ─── Componentes internos ─────────────────────────────────────────────────────
function FeatureLine({
  feature,
  dark,
}: {
  feature: Feature
  dark?: boolean
}) {
  const Icon = feature.icon
  const included = !feature.disabled
  return (
    <li
      className={`flex items-center gap-2.5 text-sm transition-opacity ${
        !included ? 'opacity-30' : ''
      }`}
    >
      {included ? (
        <CheckCircle
          size={15}
          weight="fill"
          className="flex-shrink-0"
          style={{ color: dark ? '#BCE34F' : '#22c55e' }}
        />
      ) : (
        <X size={15} weight="bold" className="flex-shrink-0 text-muted-foreground" />
      )}
      <Icon
        size={13}
        weight={included ? 'fill' : 'regular'}
        className={`flex-shrink-0 ${dark ? 'text-white/40' : 'text-muted-foreground'}`}
      />
      <span
        className={`${!included ? 'line-through' : ''} ${
          dark ? 'text-white/80' : 'text-foreground'
        }`}
      >
        {feature.text}
      </span>
    </li>
  )
}

function TableCell({ value }: { value: boolean | string }) {
  if (value === true) return <CheckCircle size={18} weight="fill" className="mx-auto text-green-500" />
  if (value === false) return <X size={16} weight="bold" className="mx-auto text-muted-foreground/30" />
  return <span className="text-sm font-medium text-foreground">{value as string}</span>
}

// ─── Seção de pacotes extras de leads ─────────────────────────────────────────
function TopUpSection({
  leadsUsed, effectiveLimit, isAwaitingFirstSubscription,
}: {
  leadsUsed: number
  effectiveLimit: number
  isAwaitingFirstSubscription: boolean
}) {
  const [loadingTopup, setLoadingTopup] = useState<string | null>(null)
  const percent = effectiveLimit > 0 ? (leadsUsed / effectiveLimit) * 100 : 0
  const isNear = percent >= 80 && percent < 100
  const isOver = percent >= 100 && effectiveLimit > 0

  // Top-ups so fazem sentido pra usuarios com assinatura ativa. Se ainda nao
  // assinou nada, nao mostra a secao (priorizar a venda do plano).
  if (isAwaitingFirstSubscription) return null

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between flex-wrap gap-2">
        <div>
          <h3 className="text-lg font-bold text-foreground">Pacotes extras de leads</h3>
          <p className="text-sm text-muted-foreground">
            Acabou os leads do mês? Compre um pacote avulso — o saldo extra não expira e acumula entre ciclos.
          </p>
        </div>
        {(isNear || isOver) && (
          <div className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold border ${
            isOver
              ? 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400'
              : 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-400'
          }`}>
            <Warning size={12} weight="fill" />
            {isOver
              ? `Limite atingido — capture mais comprando um pacote`
              : `Você está em ${Math.round(percent)}% do seu limite`}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {leadTopups.map(tp => (
          <div
            key={tp.key}
            className={`relative bg-card border rounded-2xl p-5 transition-all hover:shadow-md ${
              tp.highlight ? 'border-brand-cyan/40 ring-1 ring-brand-cyan/20' : ''
            }`}
          >
            {tp.highlight && (
              <div className="absolute -top-2.5 right-4">
                <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full" style={{ background: '#BCE34F', color: '#0A0A93' }}>
                  Melhor custo
                </span>
              </div>
            )}
            <div className="flex items-center gap-2 mb-3">
              <MapPin size={16} weight="fill" className="text-brand-blue" />
              <p className="text-sm font-bold text-foreground">
                {tp.amount.toLocaleString('pt-BR')} leads extras
              </p>
            </div>
            <div className="flex items-baseline gap-1 mb-1">
              <span className="text-3xl font-extrabold text-foreground tracking-tight">{tp.price}</span>
              <span className="text-xs text-muted-foreground">à vista</span>
            </div>
            <p className="text-[11px] text-muted-foreground mb-4">
              R$ {(tp.priceCents / 100 / tp.amount).toFixed(3).replace('.', ',')} por lead
            </p>
            <button
              onClick={() => {
                if (loadingTopup) return
                redirectToCheckout(tp.priceId, 'payment', undefined, (v) => setLoadingTopup(v ? tp.key : null))
              }}
              disabled={tp.priceId.includes('PLACEHOLDER') || loadingTopup === tp.key}
              className="w-full h-10 rounded-xl flex items-center justify-center gap-2 text-sm font-bold transition-all hover:opacity-90 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
              style={{
                background: tp.priceId.includes('PLACEHOLDER') ? '#e5e7eb' : 'linear-gradient(135deg, #0A0A93, #008BFE)',
                color: tp.priceId.includes('PLACEHOLDER') ? '#9ca3af' : 'white',
              }}
            >
              {tp.priceId.includes('PLACEHOLDER') ? 'Em breve' : loadingTopup === tp.key ? (
                <CircleNotch size={14} className="animate-spin" />
              ) : (
                <>
                  Comprar agora <ArrowRight size={14} weight="bold" />
                </>
              )}
            </button>
          </div>
        ))}
      </div>

      <p className="text-[11px] text-muted-foreground text-center">
        Pacotes extras são cobrados uma única vez. O saldo não expira — acumula entre ciclos até você usar.
      </p>
    </div>
  )
}

// ─── Seção de pacotes extras de qualificações IA ──────────────────────────────
function AiTopUpSection({
  extraAiQualifications, aiQuota, plan, isAwaitingFirstSubscription, sectionRef,
}: {
  extraAiQualifications: number
  aiQuota: { count: number; limit: number } | null
  plan: string
  isAwaitingFirstSubscription: boolean
  sectionRef?: React.RefObject<HTMLDivElement>
}) {
  const [loadingAiTopup, setLoadingAiTopup] = useState<string | null>(null)
  if (isAwaitingFirstSubscription) return null
  if (plan === 'basico') return null

  const count = aiQuota?.count ?? 0
  const limit = aiQuota?.limit ?? 0
  const percent = limit > 0 ? (count / limit) * 100 : 0
  const isNear = percent >= 80 && percent < 100
  const isOver = percent >= 100 && limit > 0

  return (
    <div ref={sectionRef} className="space-y-4 scroll-mt-8">
      <div className="flex items-end justify-between flex-wrap gap-2">
        <div>
          <h3 className="text-lg font-bold text-foreground">Pacotes extras de qualificações IA</h3>
          <p className="text-sm text-muted-foreground">
            Cota semanal esgotou? Compre qualificações avulsas — o saldo nunca expira e acumula automaticamente.
          </p>
          {extraAiQualifications > 0 && (
            <p className="text-sm font-semibold mt-1" style={{ color: '#7C3AED' }}>
              {extraAiQualifications.toLocaleString('pt-BR')} qualificações extras disponíveis
            </p>
          )}
        </div>
        {(isNear || isOver) && (
          <div className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold border ${
            isOver
              ? 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400'
              : 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-400'
          }`}>
            <Warning size={12} weight="fill" />
            {isOver
              ? `Cota semanal esgotada${extraAiQualifications > 0 ? ' — usando pacotes extras' : ''}`
              : `${Math.round(percent)}% da cota semanal usada`}
          </div>
        )}
      </div>

      {limit > 0 && (
        <p className="text-xs text-muted-foreground -mt-2">
          Esta semana: {count}/{limit} qualificações do plano usadas
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {aiTopups.map(tp => (
          <div
            key={tp.key}
            className={`relative bg-card border rounded-2xl p-5 transition-all hover:shadow-md ${
              tp.highlight ? 'border-violet-500/40 ring-1 ring-violet-500/20' : ''
            }`}
          >
            {tp.highlight && (
              <div className="absolute -top-2.5 right-4">
                <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full" style={{ background: '#7C3AED', color: 'white' }}>
                  Melhor custo
                </span>
              </div>
            )}
            <div className="flex items-center gap-2 mb-3">
              <Sparkle size={16} weight="fill" className="text-violet-500" />
              <p className="text-sm font-bold text-foreground">
                {tp.amount.toLocaleString('pt-BR')} qualificações IA
              </p>
            </div>
            <div className="flex items-baseline gap-1 mb-1">
              <span className="text-3xl font-extrabold text-foreground tracking-tight">{tp.price}</span>
              <span className="text-xs text-muted-foreground">à vista</span>
            </div>
            <p className="text-[11px] text-muted-foreground mb-4">
              R$ {(tp.priceCents / 100 / tp.amount).toFixed(3).replace('.', ',')} por qualificação
            </p>
            <button
              onClick={() => {
                if (loadingAiTopup) return
                redirectToCheckout(tp.priceId, 'payment', 'ai_topup', (v) => setLoadingAiTopup(v ? tp.key : null))
              }}
              disabled={loadingAiTopup === tp.key}
              className="w-full h-10 rounded-xl flex items-center justify-center gap-2 text-sm font-bold transition-all hover:opacity-90 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ background: 'linear-gradient(135deg, #7C3AED, #A855F7)', color: 'white' }}
            >
              {loadingAiTopup === tp.key ? (
                <CircleNotch size={14} className="animate-spin" />
              ) : (
                <>Comprar agora <ArrowRight size={14} weight="bold" /></>
              )}
            </button>
          </div>
        ))}
      </div>

      <p className="text-[11px] text-muted-foreground text-center">
        Qualificações extras são cobradas uma única vez. O saldo não expira — acumula até você usar.
      </p>
    </div>
  )
}

// ─── Seção de pacotes extras de disparo de campanha WhatsApp ──────────────────
function WhatsappCampaignTopUpSection({
  extraWhatsappCampaigns, whatsappCampaignsUsed, whatsappCampaignLimit, plan, isAwaitingFirstSubscription,
}: {
  extraWhatsappCampaigns: number
  whatsappCampaignsUsed: number
  whatsappCampaignLimit: number
  plan: string
  isAwaitingFirstSubscription: boolean
}) {
  const [loadingWaTopup, setLoadingWaTopup] = useState<string | null>(null)
  if (isAwaitingFirstSubscription) return null
  if (plan === 'basico') return null

  const percent = whatsappCampaignLimit > 0 ? (whatsappCampaignsUsed / whatsappCampaignLimit) * 100 : 0
  const isNear = percent >= 80 && percent < 100
  const isOver = percent >= 100 && whatsappCampaignLimit > 0

  return (
    <div className="space-y-4 scroll-mt-8">
      <div className="flex items-end justify-between flex-wrap gap-2">
        <div>
          <h3 className="text-lg font-bold text-foreground">Pacotes extras de disparo de campanha WhatsApp</h3>
          <p className="text-sm text-muted-foreground">
            Cota mensal de disparos esgotou? Compre disparos avulsos — o saldo nunca expira e acumula automaticamente.
          </p>
          {extraWhatsappCampaigns > 0 && (
            <p className="text-sm font-semibold mt-1" style={{ color: '#16a34a' }}>
              {extraWhatsappCampaigns.toLocaleString('pt-BR')} disparos extras disponíveis
            </p>
          )}
        </div>
        {(isNear || isOver) && (
          <div className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold border ${
            isOver
              ? 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400'
              : 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-400'
          }`}>
            <Warning size={12} weight="fill" />
            {isOver
              ? `Cota mensal esgotada${extraWhatsappCampaigns > 0 ? ' — usando pacotes extras' : ''}`
              : `${Math.round(percent)}% da cota mensal usada`}
          </div>
        )}
      </div>

      {whatsappCampaignLimit > 0 && (
        <p className="text-xs text-muted-foreground -mt-2">
          Este mês: {whatsappCampaignsUsed}/{whatsappCampaignLimit} disparos do plano usados
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {whatsappCampaignTopups.map(tp => (
          <div
            key={tp.key}
            className={`relative bg-card border rounded-2xl p-5 transition-all hover:shadow-md ${
              tp.highlight ? 'border-green-500/40 ring-1 ring-green-500/20' : ''
            }`}
          >
            {tp.highlight && (
              <div className="absolute -top-2.5 right-4">
                <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full" style={{ background: '#16a34a', color: 'white' }}>
                  Melhor custo
                </span>
              </div>
            )}
            <div className="flex items-center gap-2 mb-3">
              <WhatsappLogo size={16} weight="fill" className="text-green-500" />
              <p className="text-sm font-bold text-foreground">
                {tp.amount.toLocaleString('pt-BR')} disparos
              </p>
            </div>
            <div className="flex items-baseline gap-1 mb-1">
              <span className="text-3xl font-extrabold text-foreground tracking-tight">{tp.price}</span>
              <span className="text-xs text-muted-foreground">à vista</span>
            </div>
            <p className="text-[11px] text-muted-foreground mb-4">
              R$ {(tp.priceCents / 100 / tp.amount).toFixed(2).replace('.', ',')} por disparo
            </p>
            <button
              onClick={() => {
                if (loadingWaTopup) return
                redirectToCheckout(tp.priceId, 'payment', 'whatsapp_campaign_topup', (v) => setLoadingWaTopup(v ? tp.key : null))
              }}
              disabled={loadingWaTopup === tp.key}
              className="w-full h-10 rounded-xl flex items-center justify-center gap-2 text-sm font-bold transition-all hover:opacity-90 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ background: 'linear-gradient(135deg, #16a34a, #22c55e)', color: 'white' }}
            >
              {loadingWaTopup === tp.key ? (
                <CircleNotch size={14} className="animate-spin" />
              ) : (
                <>Comprar agora <ArrowRight size={14} weight="bold" /></>
              )}
            </button>
          </div>
        ))}
      </div>

      <p className="text-[11px] text-muted-foreground text-center">
        Disparos extras são cobrados uma única vez. O saldo não expira — acumula até você usar.
      </p>
    </div>
  )
}

// ─── Página principal ─────────────────────────────────────────────────────────
export default function BillingPage() {
  const {
    org, subscription, leadsUsed, leadsLimit, extraLeads, effectiveLeadsLimit,
    leadsPercent, plan, graceDaysLeft, refetch, extraAiQualifications,
    whatsappCampaignsUsed, whatsappCampaignLimit, extraWhatsappCampaigns,
    leadsStored, leadsStorageCap, storagePercent, isOverStorageCap,
  } = useOrg()
  // Organização que JÁ tem o enriquecimento pelo site liberado (interruptor do banco, antes da vigência de 12/11/2026): para ela os textos de plano
  // não levam a data — o relógio diz "ainda não abriu", mas o botão dela já funciona.
  const { data: enrichStatus } = useSiteEnrichStatus()
  const enrichLive = enrichStatus?.enabled === true
  const showEnrich = (text: string) => (enrichLive ? stripSiteEnrichDate(text) : text)
  const [showTable, setShowTable] = useState(false)
  const [showCancelModal, setShowCancelModal] = useState(false)
  const [canceling, setCanceling] = useState(false)
  const [downgradeConfirm, setDowngradeConfirm] = useState<{ pid: string; planKey: string } | null>(null)
  const [reactivating, setReactivating] = useState(false)
  const [billingPeriod, setBillingPeriod] = useState<'monthly' | 'annual'>('monthly')
  const [portalLoading, setPortalLoading] = useState(false)
  const [checkoutLoading, setCheckoutLoading] = useState(false)
  const [payNowLoading, setPayNowLoading] = useState(() => Date.now() < payNowLockedUntil)
  // Tela remontada logo depois de um pagamento aprovado: mantém o botão travado só pelo tempo que falta.
  useEffect(() => {
    const remaining = payNowLockedUntil - Date.now()
    if (remaining <= 0) return
    const t = setTimeout(() => setPayNowLoading(false), remaining)
    return () => clearTimeout(t)
  }, [])
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const aiQuotaRef = useRef<HTMLDivElement>(null)
  const isWelcome = searchParams.get('welcome') === 'true'
  const isOverdue = searchParams.get('overdue') === 'true'
  const isTopupSuccess = searchParams.get('topup_success') === 'true'
  const isAiTopupSuccess = searchParams.get('ai_topup_success') === 'true'
  const isWaTopupSuccess = searchParams.get('whatsapp_topup_success') === 'true'
  const scrollToAiQuota = searchParams.get('section') === 'ai-quota'

  const { data: aiQuota, refetch: refetchAiQuota } = useQuery({
    queryKey: ['ai-quota', org?.id],
    queryFn: async () => {
      const { data } = await supabase.rpc('get_my_ai_quota')
      return (data as { count: number; limit: number; plan: string; pct: number; extra_ai_qualifications: number } | null) ?? null
    },
    enabled: !!org?.id && plan !== 'basico',
  })

  // Quando retorna de um topup de leads bem-sucedido, refetch da org.
  useEffect(() => {
    if (!isTopupSuccess) return
    toast.success('Pacote extra ativado! Os leads já estão disponíveis na sua conta.')
    const t = setTimeout(() => refetch(), 5000)
    navigate('/billing', { replace: true })
    return () => clearTimeout(t)
  }, [isTopupSuccess])

  // Quando retorna de um topup de IA bem-sucedido, refetch da org e da cota.
  useEffect(() => {
    if (!isAiTopupSuccess) return
    toast.success('Pacote de qualificações IA ativado! O saldo já está disponível.')
    const t = setTimeout(() => { refetch(); refetchAiQuota() }, 5000)
    navigate('/billing', { replace: true })
    return () => clearTimeout(t)
  }, [isAiTopupSuccess])

  // Quando retorna de um topup de disparo WhatsApp bem-sucedido, refetch da org.
  useEffect(() => {
    if (!isWaTopupSuccess) return
    toast.success('Pacote de disparos WhatsApp ativado! O saldo já está disponível.')
    const t = setTimeout(() => refetch(), 5000)
    navigate('/billing', { replace: true })
    return () => clearTimeout(t)
  }, [isWaTopupSuccess])

  // Scroll para a seção de IA quando o email CTA redireciona com ?section=ai-quota
  useEffect(() => {
    if (!scrollToAiQuota) return
    navigate('/billing', { replace: true })
    aiQuotaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [scrollToAiQuota, navigate])

  // Voltar (botão do navegador) do portal/checkout do Stripe pode restaurar esta
  // página do bfcache com o botão ainda travado em "Abrindo…" — o redirect é na
  // mesma aba e o state do React sobrevive no cache. Destrava ao reexibir.
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return
      setPortalLoading(false)
      setCheckoutLoading(false)
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [])

  // Calcula reembolso proporcional estimado (client-side, para exibição no modal)
  // Precos mensais e anuais 2026 — SÓ fallback de venda. O valor que a assinatura
  // realmente paga vem de subscription.price_amount_cents (migration 588); quem
  // assinou num price legado (ex.: Starter a R$147) paga menos que estes mapas.
  const monthlyPriceMap: Record<string, number> = { basico: 87, inicial: 187, pro: 547, business: 0 }
  const annualPriceMap: Record<string, number> = { basico: 936, inicial: 2016, pro: 5904, business: 0 }
  // Só vale pra assinatura Stripe REAL e viva: depois de cancelar, ou numa
  // concessão/trial do admin, a linha pode guardar o preço de uma assinatura antiga
  // (nada limpa as colunas price_*) e o banner mostraria "Básico · R$147/mês".
  const hasLiveStripeSub =
    !!subscription?.stripe_subscription_id &&
    !subscription.stripe_subscription_id.startsWith('admin_trial_') &&
    !subscription.stripe_subscription_id.startsWith('admin_grant_') &&
    ['active', 'past_due', 'trialing'].includes(subscription.status ?? '')
  // Preço real recorrente (em reais) e se é anual; null = ainda não gravado pelo
  // webhook, com cupom de desconto, ou sem assinatura viva (usa o mapa de venda acima).
  const realPrice = hasLiveStripeSub && subscription?.price_amount_cents != null && subscription.price_amount_cents > 0
    && (!subscription.price_currency || subscription.price_currency.toLowerCase() === 'brl')
    ? subscription.price_amount_cents / 100
    : null
  const realIsAnnual = subscription?.price_interval === 'year'
  // current_period_start NÃO existe na tabela (nenhuma migration a cria e o webhook
  // não a grava): sem este derivado, o ramo da carência de 2 dias abaixo nunca
  // executava e o modal estimava reembolso nos 2 primeiros dias do ciclo, em que o
  // backend devolve R$0. Com o intervalo real (price_interval) dá pra derivar o
  // início: fim do período − 1 mês/ano (aproximado em fim de mês; o backend decide).
  const periodStartRaw = (() => {
    if (subscription?.current_period_start) return subscription.current_period_start
    if (!subscription?.current_period_end || !hasLiveStripeSub) return null
    const start = new Date(subscription.current_period_end)
    if (subscription.price_interval === 'month') start.setMonth(start.getMonth() - 1)
    else if (subscription.price_interval === 'year') start.setFullYear(start.getFullYear() - 1)
    else return null
    return start.toISOString()
  })()
  // Deve ficar em sync com MIN_WINDOW_DAYS em supabase/functions/cancel-subscription/index.ts —
  // achado 6.5 (Ultimate Code Review): sem essa checagem, o modal prometia reembolso proporcional
  // mesmo dentro da carência de 2 dias, em que o backend nunca reembolsa.
  const MIN_WINDOW_DAYS_FRONTEND = 2
  const estimatedRefund = (() => {
    if (!subscription?.current_period_end) return 0
    const periodEnd = new Date(subscription.current_period_end).getTime()
    const now = Date.now()
    const remainingMs = Math.max(0, periodEnd - now)
    let timeFraction = 0
    let price = 0
    if (periodStartRaw) {
      const periodStart = new Date(periodStartRaw).getTime()
      const daysSinceCycleStart = (now - periodStart) / (1000 * 60 * 60 * 24)
      if (daysSinceCycleStart < MIN_WINDOW_DAYS_FRONTEND) return 0
      const totalMs = periodEnd - periodStart
      timeFraction = totalMs > 0 ? remainingMs / totalMs : 0
      const isAnnual = totalMs > 32 * 24 * 60 * 60 * 1000
      price = realPrice ?? ((isAnnual ? annualPriceMap[plan] : monthlyPriceMap[plan]) ?? 0)
    } else {
      // Sem period_start: com o preço real gravado, o intervalo (month/year) diz
      // se é anual; sem ele, heurística — >32 dias restantes indica plano anual
      const daysRemaining = remainingMs / (1000 * 60 * 60 * 24)
      const isAnnual = realPrice != null ? realIsAnnual : daysRemaining > 32
      timeFraction = isAnnual ? daysRemaining / 365 : daysRemaining / 30
      price = realPrice ?? ((isAnnual ? annualPriceMap[plan] : monthlyPriceMap[plan]) ?? 0)
    }
    // Mesma fórmula do backend (cancel-subscription): MIN(tempo restante, cota
    // não usada) — o valor real de fato debitado/reembolsado só é confirmado
    // no momento do cancelamento (depende também do histórico de reembolsos e
    // de reincidência: a partir da 2ª solicitação de cancelamento da mesma
    // organização, o reembolso é sempre R$0 e o cancelamento vira agendado).
    const leadsFraction = leadsLimit > 0 ? leadsUsed / leadsLimit : 0
    const waFraction = whatsappCampaignLimit > 0 ? whatsappCampaignsUsed / whatsappCampaignLimit : 0
    const usageFraction = Math.max(leadsFraction, waFraction)
    const quotaAvailFraction = Math.max(0, 1 - usageFraction)
    const finalFraction = Math.min(timeFraction, quotaAvailFraction)
    return Math.round(price * finalFraction * 100) / 100
  })()

  const daysRemainingInPeriod = subscription?.current_period_end
    ? Math.max(0, Math.ceil((new Date(subscription.current_period_end).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
    : 0

  async function handleCancelSubscription() {
    setCanceling(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) {
        toast.error('Sessão expirada. Faça login novamente.')
        setCanceling(false)
        return
      }
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/cancel-subscription`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
          },
        },
      )
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Erro ao cancelar')

      if (json.scheduled) {
        const cancelDate = json.cancel_at ? new Date(json.cancel_at).toLocaleDateString('pt-BR') : 'o fim do ciclo atual'
        toast.success('Cancelamento agendado', {
          description: `Sua assinatura continua ativa até ${cancelDate}, sem reembolso proporcional (já utilizado anteriormente nesta conta).`,
        })
      } else if (json.refund_amount_brl > 0) {
        toast.success('Assinatura cancelada', {
          description: `Reembolso de R$${json.refund_amount_brl.toFixed(2)} processado no seu cartão em até 5 dias úteis.`,
        })
      } else if (json.reason === 'refund_failed') {
        toast.warning('Assinatura cancelada', {
          description: 'Houve um problema ao processar o reembolso. Nossa equipe já foi notificada e vai entrar em contato.',
        })
      } else {
        const reasonText = json.reason === 'minimum_window'
          ? 'sem reembolso — cancelamento dentro dos primeiros dias do ciclo.'
          : json.reason === 'reincident'
            ? 'sem reembolso — reembolso proporcional já utilizado anteriormente nesta conta.'
            : 'sem reembolso proporcional neste ciclo.'
        toast.success('Assinatura cancelada', { description: `Sua assinatura foi cancelada, ${reasonText}` })
      }

      refetch()
      setShowCancelModal(false)
      navigate('/billing', { replace: true })
    } catch (err) {
      toast.error('Erro ao cancelar', {
        description: err instanceof Error ? err.message : 'Tente novamente ou contate o suporte.',
      })
    } finally {
      setCanceling(false)
    }
  }

  async function handleReactivateSubscription() {
    setReactivating(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) {
        toast.error('Sessão expirada. Faça login novamente.')
        setReactivating(false)
        return
      }
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/cancel-subscription`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ action: 'reactivate' }),
        },
      )
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Erro ao reativar')
      toast.success('Assinatura reativada — o cancelamento agendado foi desfeito.')
      refetch()
    } catch (err) {
      toast.error('Erro ao reativar', {
        description: err instanceof Error ? err.message : 'Tente novamente ou contate o suporte.',
      })
    } finally {
      setReactivating(false)
    }
  }

  const planLabels: Record<string, string> = {
    basico: 'Básico',
    inicial: 'Starter',
    pro: 'Pro',
    business: 'Business',
  }
  const planPrices: Record<string, string> = {
    basico: 'R$87',
    inicial: 'R$187',
    pro: 'R$547',
    business: 'Sob consulta',
  }
  // Valor que ESTA assinatura realmente paga ("R$147/mês"), do preço gravado pelo
  // webhook. Sem ele (null), o banner cai no preço de venda do plano acima.
  const realPriceLabel = realPrice != null
    ? `R$${realPrice.toLocaleString('pt-BR', { minimumFractionDigits: Number.isInteger(realPrice) ? 0 : 2, maximumFractionDigits: 2 })}`
      + (realIsAnnual ? '/ano' : subscription?.price_interval === 'month' ? '/mês' : '')
    : null

  const subStatusConfig: Record<string, { label: string; dot: string; text: string }> = {
    active:     { label: 'Ativo',               dot: '#22c55e', text: 'text-green-400' },
    trialing:   { label: 'Trial gratuito',       dot: '#09C0E0', text: 'text-cyan-400' },
    past_due:   { label: 'Pagamento pendente',   dot: '#f59e0b', text: 'text-amber-400' },
    canceled:   { label: 'Cancelado',            dot: '#ef4444', text: 'text-red-400' },
    canceling:  { label: 'Cancelando…',          dot: '#f59e0b', text: 'text-amber-400' },
    unpaid:     { label: 'Inadimplente',         dot: '#ef4444', text: 'text-red-400' },
    incomplete: { label: 'Incompleto',           dot: '#f59e0b', text: 'text-amber-400' },
    incomplete_expired: { label: 'Pagamento expirado', dot: '#ef4444', text: 'text-red-400' },
    paused:     { label: 'Pausado',              dot: '#a1a1aa', text: 'text-zinc-400' },
  }
  // Quando status='trialing' SEM stripe_subscription_id = user nunca assinou,
  // foi criado pelo trigger e ta bloqueado de usar a plataforma (needsPlan=true).
  // NAO existe trial gratuito real — eh "aguardando primeira assinatura".
  // Quando status='trialing' COM stripe_subscription_id = trial Stripe real
  // (nao implementado hoje, mas preserva semantica caso habilitemos).
  const isAwaitingFirstSubscription =
    subscription?.status === 'trialing' && !subscription?.stripe_subscription_id

  // Assinatura Stripe real e ativa — troca de plano via change-plan (subscriptions.update),
  // NÃO via novo checkout. Criar novo checkout com assinatura ativa gera cobrança dupla.
  // Ultimate Code Review 5.1: 'incomplete' faltava aqui — uma assinatura
  // Stripe real existe (aguardando 3DS/SCA), mas caía no caminho de
  // "sem assinatura" e o botão de assinar chamava redirectToCheckout,
  // criando uma SEGUNDA assinatura pro mesmo customer em vez de reaproveitar
  // a pendente (o guard server-side em create-checkout-session tem a mesma
  // correção).
  // 'past_due' ficou de fora (2026-10-04): quem está em atraso NÃO troca de plano por change-plan
  // (o servidor recusa depois da carência, e o cartão que falhou faria a troca falhar também).
  // Escolher um plano cai em redirectToCheckout: cartão novo, cobrança na hora, e o webhook
  // substitui a assinatura em atraso pela nova. Espelha blocksNewSubscription no servidor.
  const hasActiveSub =
    !!subscription?.stripe_subscription_id &&
    !subscription.stripe_subscription_id.startsWith('admin_trial_') &&
    !subscription.stripe_subscription_id.startsWith('admin_grant_') &&
    ['active', 'incomplete'].includes(subscription.status ?? '')
  // Assinatura real em atraso: mostra o "Pagar agora". Sem sentinelas admin (não existem no Stripe).
  const isPastDue =
    subscription?.status === 'past_due' &&
    !!subscription.stripe_subscription_id?.startsWith('sub_')
  const currentStatus = subscription?.status
    ? (isAwaitingFirstSubscription
        ? { label: 'Aguardando assinatura', dot: '#f59e0b', text: 'text-amber-400' }
        : subStatusConfig[subscription.status])
    : null

  const daysLeft = subscription?.current_period_end
    ? Math.max(
        0,
        Math.ceil(
          (new Date(subscription.current_period_end).getTime() - Date.now()) /
            (1000 * 60 * 60 * 24)
        )
      )
    : null

  const ringColor =
    leadsPercent > 90 ? '#ef4444' : leadsPercent > 70 ? '#f59e0b' : '#09C0E0'

  return (
    <div className="space-y-8">
      {/* ── Banner de boas-vindas (onboarding gate) ── */}
      {isWelcome && (
        <div
          className="rounded-2xl p-5 flex items-start gap-4"
          style={{ background: 'linear-gradient(135deg, #0A0A93 0%, #050550 100%)', border: '1px solid rgba(9,192,224,0.25)' }}
        >
          <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(188,227,79,0.2)' }}>
            <Sparkle size={20} weight="fill" style={{ color: '#BCE34F' }} />
          </div>
          <div>
            <p className="font-bold text-white text-base">Bem-vindo ao DizPara!</p>
            <p className="text-sm mt-0.5" style={{ color: 'rgba(255,255,255,0.65)' }}>
              Sua conta foi criada com sucesso. Escolha um plano abaixo para ativar sua conta e começar a capturar leads.
            </p>
          </div>
        </div>
      )}

      {/* ── Banner de inadimplência (grace period expirado) ── */}
      {isOverdue && (
        <div className="rounded-2xl p-5 flex items-start gap-4 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 bg-red-100 dark:bg-red-900/50">
            <X size={20} weight="bold" className="text-red-600 dark:text-red-400" />
          </div>
          <div>
            <p className="font-bold text-red-800 dark:text-red-300 text-base">Acesso suspenso por inadimplência</p>
            <p className="text-sm text-red-700 dark:text-red-400 mt-0.5">
              O período de carência de {graceDaysLeft === 0 ? 3 : graceDaysLeft} dias expirou sem pagamento.
              Renove seu plano abaixo para restaurar o acesso imediatamente.
            </p>
          </div>
        </div>
      )}

      {/* ── Pagamento pendente (assinatura em atraso): pagar agora ou trocar o cartão ── */}
      {isPastDue && (
        <div className="rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center gap-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
          <div className="flex-1">
            <p className="font-bold text-amber-900 dark:text-amber-200 text-base">Pagamento pendente</p>
            <p className="text-sm text-amber-800 dark:text-amber-300 mt-0.5">
              Não conseguimos cobrar a renovação da sua assinatura. Até o pagamento ser confirmado, os limites de
              leads e de campanhas de WhatsApp não são renovados e ficam como estão. Se o cartão mudou, atualize-o
              no portal de cobrança (mais abaixo) antes de pagar. Você também pode escolher outro plano abaixo.
            </p>
            <p className="text-sm text-amber-800 dark:text-amber-300 mt-1.5">
              Se o pagamento não for regularizado, o acesso é bloqueado e os formulários públicos e a API ficam
              indisponíveis até a confirmação.
            </p>
          </div>
          <button
            disabled={payNowLoading}
            onClick={() => {
              if (payNowLoading) return
              retryInvoicePayment(setPayNowLoading, () => {
                // O acesso é liberado pelo webhook (invoice.payment_succeeded): relê a org até ele chegar.
                refetch()
                setTimeout(() => refetch(), 4000)
                setTimeout(() => refetch(), 10000)
              })
            }}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold transition-all hover:opacity-90 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
            style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)', color: 'white' }}
          >
            {payNowLoading ? <><CircleNotch size={14} className="animate-spin" /> Cobrando...</> : <>Pagar agora</>}
          </button>
        </div>
      )}

      {/* ── Título ── */}
      <div>
        <h2 className="text-2xl font-bold text-foreground">Planos & Faturamento</h2>
        <p className="text-sm text-muted-foreground mt-1">
          Gerencie sua assinatura e acompanhe o consumo de recursos
        </p>
      </div>

      {/* ── Banner do plano atual ── */}
      <div className="bg-card border rounded-2xl p-6">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Info */}
          <div className="lg:col-span-2">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">Plano atual</p>
            <div className="flex flex-wrap items-center gap-3 mb-1">
              <h3 className="text-3xl font-extrabold text-foreground">
                {isAwaitingFirstSubscription ? 'Sem plano ativo' : (planLabels[plan] ?? plan)}
              </h3>
              {currentStatus && (
                <span
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border"
                  style={{ color: currentStatus.dot, background: `${currentStatus.dot}12`, borderColor: `${currentStatus.dot}30` }}
                >
                  <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: currentStatus.dot }} />
                  {currentStatus.label}
                </span>
              )}
            </div>
            <p className="text-sm text-muted-foreground mb-5">
              {isAwaitingFirstSubscription ? (
                <span className="text-amber-600 dark:text-amber-400 font-medium">
                  Selecione e assine um plano abaixo pra ativar sua conta — nenhum recurso esta disponivel ate la.
                </span>
              ) : plan === 'business' ? (
                <>
                  Plano <strong className="text-foreground font-semibold">Business</strong> — condições customizadas
                  {daysLeft !== null && !isPastDue && (
                    <> · Renova em <strong className="text-foreground font-semibold">{daysLeft} dias</strong></>
                  )}
                </>
              ) : (
                <>
                  {realPriceLabel ?? `${planPrices[plan]}/mês`}
                  {extraLeads > 0 && (
                    <> · <strong className="text-brand-blue font-semibold">+{extraLeads.toLocaleString('pt-BR')} leads extras</strong> acumulados</>
                  )}
                  {daysLeft !== null && !isPastDue && (
                    // Com cancelamento agendado a assinatura NÃO renova: "Renova em N dias"
                    // contradiria o card "Cancelamento agendado" logo abaixo. Em atraso
                    // (past_due) a renovação NÃO aconteceu: current_period_end já avançou no
                    // Stripe, mas dizer "renova em 31 dias" esconderia que falta pagar.
                    <> · {subscription?.cancel_at_period_end ? 'Encerra' : 'Renova'} em <strong className="text-foreground font-semibold">{daysLeft} dias</strong></>
                  )}
                </>
              )}
            </p>

            {plan !== 'business' && !isAwaitingFirstSubscription && (
              <button
                onClick={() => {
                  if (checkoutLoading) return
                  if (plan === 'pro') {
                    // Pro → Business: não tem checkout público, abre contato comercial
                    openSalesContact()
                    return
                  }
                  // Ordem explícita de upgrade para garantir plano correto
                  const upgradeOrder: Record<string, string> = { basico: 'inicial', inicial: 'pro', pro: 'business' }
                  const nextKey = upgradeOrder[plan]
                  const next = plans.find(p => p.key === nextKey)
                  if (next) {
                    const pid = billingPeriod === 'annual' && next.annualPriceId ? next.annualPriceId : next.priceId
                    if (hasActiveSub) changePlan(pid, setCheckoutLoading)
                    else redirectToCheckout(pid, 'subscription', undefined, setCheckoutLoading)
                  }
                }}
                disabled={checkoutLoading}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold transition-all hover:opacity-90 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)', color: 'white' }}
              >
                {checkoutLoading ? <CircleNotch size={14} className="animate-spin" /> : <Sparkle size={14} weight="fill" />}
                {plan === 'pro' ? 'Falar com vendas' : 'Fazer upgrade'}
                <ArrowRight size={13} weight="bold" />
              </button>
            )}
          </div>

          {/* Quota stat — bloqueado antes da primeira assinatura */}
          <div className="flex flex-col justify-center gap-3 lg:border-l lg:pl-6">
            {isAwaitingFirstSubscription ? (
              <div className="flex flex-col items-center justify-center gap-2 py-2 text-center">
                <div className="flex items-center justify-center w-14 h-14 rounded-full bg-muted/60">
                  <Lock size={22} className="text-muted-foreground" weight="bold" />
                </div>
                <p className="text-xs font-semibold text-muted-foreground leading-snug max-w-[120px]">
                  Disponível após assinar um plano
                </p>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground font-medium">Leads este mês</span>
                  <span className="text-xs font-bold tabular-nums">
                    {leadsPercent}%
                  </span>
                </div>

                {/* Ring SVG compacto */}
                <div className="flex items-center gap-4">
                  <svg width="72" height="72" viewBox="0 0 72 72" className="flex-shrink-0">
                    <circle cx="36" cy="36" r="28" fill="none" stroke="hsl(var(--muted))" strokeWidth="7" />
                    <circle
                      cx="36" cy="36" r="28"
                      fill="none"
                      stroke={ringColor}
                      strokeWidth="7"
                      strokeLinecap="round"
                      strokeDasharray={`${(leadsPercent / 100) * 2 * Math.PI * 28} ${2 * Math.PI * 28}`}
                      transform="rotate(-90 36 36)"
                      style={{ transition: 'stroke-dasharray 0.8s ease' }}
                    />
                    <text x="36" y="40" textAnchor="middle" fill="currentColor" fontSize="13" fontWeight="800" fontFamily="Montserrat, sans-serif">
                      {leadsPercent}%
                    </text>
                  </svg>
                  <div className="min-w-0">
                    <p className="text-xl font-extrabold tabular-nums leading-tight">
                      {leadsUsed.toLocaleString('pt-BR')}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      de {leadsLimit.toLocaleString('pt-BR')} leads
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      {leadsLimit - leadsUsed > 0
                        ? `${(leadsLimit - leadsUsed).toLocaleString('pt-BR')} disponíveis`
                        : 'Cota atingida'}
                    </p>
                  </div>
                </div>

                <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-700"
                    style={{ width: `${leadsPercent}%`, background: ringColor }}
                  />
                </div>

                {leadsStorageCap != null && (
                  <div className="pt-1 mt-1 border-t border-border/60">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-muted-foreground font-medium flex items-center gap-1">
                        <Database size={11} /> Base de leads
                      </span>
                      <span className={`text-xs font-bold tabular-nums ${isOverStorageCap ? 'text-red-600 dark:text-red-400' : ''}`}>
                        {leadsStored.toLocaleString('pt-BR')} / {leadsStorageCap.toLocaleString('pt-BR')}
                      </span>
                    </div>
                    <div className="h-1.5 bg-muted rounded-full overflow-hidden mt-1.5">
                      <div
                        className="h-full rounded-full transition-all duration-700"
                        style={{ width: `${storagePercent}%`, background: isOverStorageCap ? '#ef4444' : storagePercent > 80 ? '#f59e0b' : '#09C0E0' }}
                      />
                    </div>
                    {isOverStorageCap && (
                      <p className="text-[11px] text-red-600 dark:text-red-400 mt-1">
                        Base no limite — capturas novas pausadas até liberar espaço ou upgrade.
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* ── Hub visual de integracoes (so mostra pra users que ainda nao assinaram —
          serve de explicacao do produto antes da decisao de compra) ── */}
      {isAwaitingFirstSubscription && <IntegrationHub />}

      {/* ── Cards de planos ── */}
      <div>
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2 mb-6">
          <div>
            <h3 className="text-xl font-bold text-foreground">Escolha seu plano</h3>
            <p className="text-sm text-muted-foreground mt-0.5">
              Mude de plano a qualquer momento. Upgrade cobra a diferença proporcional; downgrade gera crédito na próxima fatura.
            </p>
          </div>
          {/* Toggle mensal / anual */}
          <div className="flex items-center gap-1 self-start sm:self-auto p-1 rounded-xl bg-muted border border-border">
            <button
              onClick={() => setBillingPeriod('monthly')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                billingPeriod === 'monthly'
                  ? 'bg-white dark:bg-white/10 text-brand-navy dark:text-white shadow-sm'
                  : 'text-gray-500 dark:text-white/50'
              }`}
            >
              Mensal
            </button>
            <button
              onClick={() => setBillingPeriod('annual')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 ${
                billingPeriod === 'annual'
                  ? 'bg-white dark:bg-white/10 text-brand-navy dark:text-white shadow-sm'
                  : 'text-gray-500 dark:text-white/50'
              }`}
            >
              Anual
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black"
                style={{ background: 'rgba(188,227,79,0.2)', color: '#5a7a00' }}>
                -10%
              </span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-stretch">
          {plans.filter(p => p.key !== 'business').map(p => {
            const isCurrent = !isAwaitingFirstSubscription && plan === p.key
            const Icon = p.icon
            const isDark = p.highlight
            const planOrder: Record<string, number> = { basico: 0, inicial: 1, pro: 2, business: 3 }
            const isUpgradeTo = planOrder[p.key] > planOrder[plan]
            // !hasActiveSub cobre tanto quem nunca assinou quanto orgs com plano
            // concedido pelo superadmin (admin_grant_*/admin_trial_*) — nesses
            // casos o clique cai em redirectToCheckout (assinatura nova de
            // verdade), então o rótulo não pode dizer "upgrade/downgrade".
            const ctaLabel = !hasActiveSub ? 'Assinar' : (isUpgradeTo ? 'Fazer upgrade' : 'Fazer downgrade')

            return (
              <div
                key={p.key}
                className={
                  isDark
                    ? 'relative flex flex-col rounded-3xl overflow-hidden transition-colors duration-200'
                    : `relative flex flex-col rounded-3xl overflow-hidden transition-colors duration-200 bg-white dark:bg-card border ${isCurrent ? 'border-brand-lime' : 'border-gray-200 dark:border-border'}`
                }
                style={
                  isDark
                    ? {
                        background: 'linear-gradient(160deg, #0A0A93 0%, #050550 100%)',
                        border: '1px solid rgba(9,192,224,0.35)',
                      }
                    : undefined
                }
              >
                {/* Popular badge */}
                {p.highlight && (
                  <div className="absolute top-4 right-4">
                    <span
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-black uppercase tracking-wider"
                      style={{ background: '#BCE34F', color: '#0A0A93' }}
                    >
                      <Sparkle size={9} weight="fill" />
                      Mais popular
                    </span>
                  </div>
                )}

                {/* Current plan badge */}
                {isCurrent && !isDark && (
                  <div className="absolute top-4 right-4">
                    <span
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-bold"
                      style={{ background: 'rgba(188,227,79,0.15)', color: '#5a7a00', border: '1px solid rgba(188,227,79,0.3)' }}
                    >
                      <Check size={9} weight="bold" />
                      Plano atual
                    </span>
                  </div>
                )}

                <div className="p-6 pb-0">
                  {/* Icon */}
                  <div
                    className="w-12 h-12 rounded-2xl flex items-center justify-center mb-5"
                    style={{
                      background: isDark ? 'rgba(9,192,224,0.15)' : `${p.accentColor}15`,
                      border: `1px solid ${isDark ? 'rgba(9,192,224,0.3)' : p.accentColor + '30'}`,
                    }}
                  >
                    <Icon size={22} weight="fill" style={{ color: isDark ? '#09C0E0' : p.accentColor }} />
                  </div>

                  {/* Name + price */}
                  <h4 className={`text-lg font-bold mb-1 ${isDark ? 'text-white' : 'text-foreground'}`}>
                    {p.name}
                  </h4>
                  {billingPeriod === 'annual' && p.annualMonthly ? (
                    <>
                      <div className="flex items-baseline gap-1 mb-0.5">
                        <span className={`text-sm line-through ${isDark ? 'text-white/30' : 'text-muted-foreground/50'}`}>
                          {p.price}
                        </span>
                      </div>
                      <div className="flex items-baseline gap-1 mb-0.5">
                        <span className={`text-4xl font-extrabold tracking-tight ${isDark ? 'text-white' : 'text-foreground'}`}>
                          R${p.annualMonthly}
                        </span>
                        <span className={`text-sm ${isDark ? 'text-white/50' : 'text-muted-foreground'}`}>/mês</span>
                      </div>
                      <p className={`text-[11px] mb-1 ${isDark ? 'text-white/40' : 'text-muted-foreground'}`}>
                        Cobrado R${p.annualTotal?.toLocaleString('pt-BR')}/ano
                      </p>
                    </>
                  ) : (
                    <div className="flex items-baseline gap-1 mb-1">
                      <span className={`text-4xl font-extrabold tracking-tight ${isDark ? 'text-white' : 'text-foreground'}`}>
                        {p.price}
                      </span>
                      <span className={`text-sm ${isDark ? 'text-white/50' : 'text-muted-foreground'}`}>
                        {p.period}
                      </span>
                    </div>
                  )}
                  <p className={`text-xs mb-6 ${isDark ? 'text-white/50' : 'text-muted-foreground'}`}>
                    {p.description}
                  </p>

                  {/* Divider */}
                  <div
                    className={isDark ? 'h-px mb-5' : 'h-px mb-5 bg-gray-100 dark:bg-border'}
                    style={isDark ? { background: 'rgba(255,255,255,0.08)' } : undefined}
                  />

                  {/* Features */}
                  <ul className="space-y-3 mb-6">
                    {p.features.map((f, i) => (
                      <FeatureLine key={i} feature={enrichLive ? { ...f, text: stripSiteEnrichDate(f.text) } : f} dark={isDark} />
                    ))}
                  </ul>
                </div>

                {/* CTA */}
                <div className="mt-auto p-6 pt-0">
                  {isCurrent ? (
                    <div
                      className={
                        isDark
                          ? 'w-full h-11 rounded-xl flex items-center justify-center gap-2 text-sm font-bold'
                          : 'w-full h-11 rounded-xl flex items-center justify-center gap-2 text-sm font-bold bg-gray-50 dark:bg-white/[0.08] text-gray-400 dark:text-white/50 border border-gray-200 dark:border-white/10'
                      }
                      style={
                        isDark
                          ? { background: 'rgba(255,255,255,0.08)', color: 'rgba(255,255,255,0.5)', border: '1px solid rgba(255,255,255,0.1)' }
                          : undefined
                      }
                    >
                      <Check size={14} weight="bold" />
                      Plano atual
                    </div>
                  ) : p.key === 'business' ? (
                    <button
                      onClick={openSalesContact}
                      className="w-full h-11 rounded-xl flex items-center justify-center gap-2 text-sm font-bold transition-all group hover:opacity-90 active:scale-[0.98]"
                      style={{
                        background: isDark ? '#BCE34F' : '#0A0A93',
                        color: isDark ? '#0A0A93' : '#ffffff',
                      }}
                    >
                      <WhatsappLogo size={14} weight="fill" />
                      {p.cta}
                    </button>
                  ) : (
                    <button
                      onClick={() => {
                        if (checkoutLoading) return
                        const pid = billingPeriod === 'annual' && p.annualPriceId ? p.annualPriceId : p.priceId
                        if (hasActiveSub && !isUpgradeTo) {
                          setDowngradeConfirm({ pid, planKey: p.key })
                          return
                        }
                        if (hasActiveSub) changePlan(pid, setCheckoutLoading)
                        else redirectToCheckout(pid, 'subscription', undefined, setCheckoutLoading)
                      }}
                      disabled={checkoutLoading}
                      className="w-full h-11 rounded-xl flex items-center justify-center gap-2 text-sm font-bold transition-all group disabled:opacity-50 disabled:cursor-not-allowed"
                      style={
                        isDark
                          ? {
                              background: 'linear-gradient(135deg, #BCE34F, #a8cc44)',
                              color: '#0A0A93',
                              boxShadow: '0 4px 20px rgba(188,227,79,0.3)',
                            }
                          : p.key === 'business'
                          ? {
                              background: 'linear-gradient(135deg, #0A0A93, #008BFE)',
                              color: 'white',
                            }
                          : {
                              background: 'white',
                              color: '#0A0A93',
                              border: '2px solid #0A0A93',
                            }
                      }
                    >
                      {checkoutLoading
                        ? <CircleNotch size={14} className="animate-spin" />
                        : <>{ctaLabel}<ArrowUpRight size={14} className="group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" /></>
                      }
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* ── Business / Enterprise — banner compacto ── */}
      <a
        href={`https://wa.me/${BUSINESS_CONTACT_WHATSAPP}?text=${encodeURIComponent('Olá! Tenho interesse no plano Business do DizPara e gostaria de discutir volume e preços customizados.')}`}
        target="_blank"
        rel="noopener noreferrer"
        className={`flex flex-col sm:flex-row items-center justify-between gap-4 px-6 py-4 rounded-2xl border transition-all group ${
          plan === 'business'
            ? 'border-brand-lime bg-brand-lime/5'
            : 'border-dashed border-muted-foreground/25 hover:border-brand-blue/40 hover:bg-brand-blue/3'
        }`}
      >
        <div className="flex items-center gap-3">
          <div className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${plan === 'business' ? 'bg-brand-lime/20' : 'bg-muted/60'}`}>
            <Crown size={16} weight="fill" className={plan === 'business' ? 'text-brand-navy' : 'text-muted-foreground group-hover:text-brand-blue transition-colors'} />
          </div>
          <div>
            <p className="text-sm font-semibold text-foreground flex items-center gap-2">
              Business
              {plan === 'business' && <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-brand-lime text-brand-navy">Plano atual</span>}
            </p>
            <p className="text-xs text-muted-foreground">+10.000 leads · múltiplas instâncias WhatsApp (até 100 templates) · onboarding e contrato comercial sob medida · preço sob consulta</p>
          </div>
        </div>
        <span className="flex items-center gap-1.5 text-xs font-semibold text-brand-blue whitespace-nowrap group-hover:gap-2.5 transition-all">
          Falar com especialista <ArrowUpRight size={12} />
        </span>
      </a>

      {/* ── Pacotes extras de leads (top-up) ── */}
      <TopUpSection
        leadsUsed={leadsUsed}
        effectiveLimit={effectiveLeadsLimit}
        isAwaitingFirstSubscription={isAwaitingFirstSubscription}
      />

      {/* ── Pacotes extras de qualificações IA ── */}
      <AiTopUpSection
        extraAiQualifications={extraAiQualifications}
        aiQuota={aiQuota ?? null}
        plan={plan}
        isAwaitingFirstSubscription={isAwaitingFirstSubscription}
        sectionRef={aiQuotaRef}
      />

      {/* ── Pacotes extras de disparo de campanha WhatsApp ── */}
      <WhatsappCampaignTopUpSection
        extraWhatsappCampaigns={extraWhatsappCampaigns}
        whatsappCampaignsUsed={whatsappCampaignsUsed}
        whatsappCampaignLimit={whatsappCampaignLimit}
        plan={plan}
        isAwaitingFirstSubscription={isAwaitingFirstSubscription}
      />

      {/* ── Tabela comparativa (expansível) ── */}
      <div>
        <button
          onClick={() => setShowTable(t => !t)}
          className="w-full py-3 rounded-2xl border border-dashed flex items-center justify-center gap-2 text-sm text-muted-foreground hover:text-foreground hover:border-muted-foreground/50 transition-all"
        >
          <CaretDown
            size={14}
            weight="bold"
            style={{ transform: showTable ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.2s' }}
          />
          {showTable ? 'Ocultar' : 'Ver'} comparação completa dos planos
        </button>

        {showTable && (
          <div className="mt-4 border border-border/60 rounded-2xl overflow-hidden overflow-x-auto">
            <table className="w-full min-w-[520px]">
              <thead>
                <tr className="border-b border-border/60">
                  <th className="text-left px-5 py-4 text-xs font-black uppercase tracking-widest text-muted-foreground w-2/5">
                    Recurso
                  </th>
                  {plans.map(p => (
                    <th
                      key={p.key}
                      className="px-4 py-4 text-center text-xs font-black uppercase tracking-widest"
                      style={{ color: p.key === 'pro' ? '#0A0A93' : undefined }}
                    >
                      {p.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tableRows.map((row, i) => (
                  <tr
                    key={row.label}
                    className={`border-b border-border/40 last:border-0 ${i % 2 === 0 ? 'bg-muted/20' : 'bg-white dark:bg-card'}`}
                  >
                    <td className="px-5 py-3.5 text-sm text-foreground font-medium">{showEnrich(row.label)}</td>
                    <td className="px-4 py-3.5 text-center"><TableCell value={row.basico} /></td>
                    <td className="px-4 py-3.5 text-center"><TableCell value={row.inicial} /></td>
                    <td className="px-4 py-3.5 text-center"><TableCell value={row.pro} /></td>
                    <td className="px-4 py-3.5 text-center"><TableCell value={row.business} /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-border bg-muted/30">
                  <td className="px-5 py-4 text-sm font-bold text-foreground">Preço mensal</td>
                  {plans.map(p => (
                    <td key={p.key} className="px-4 py-4 text-center text-sm font-extrabold" style={{ color: '#0A0A93' }}>
                      {p.key === 'business' ? 'Sob consulta' : p.price}
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* ── Gestão de faturamento ── */}
      <div className="grid sm:grid-cols-2 gap-4">
        {/* Portal Stripe */}
        {subscription?.stripe_customer_id ? (
          <div className="rounded-2xl border border-border/60 bg-white dark:bg-card p-6 flex flex-col gap-3">
            <div className="w-10 h-10 rounded-xl flex items-center justify-center" style={{ background: '#0A0A9310' }}>
              <CreditCard size={18} weight="fill" style={{ color: '#0A0A93' }} />
            </div>
            <div>
              <p className="font-bold text-foreground">Portal de cobrança</p>
              <p className="text-sm text-muted-foreground mt-0.5">
                Atualize método de pagamento, baixe faturas ou cancele a assinatura.
              </p>
            </div>
            <button
              disabled={portalLoading}
              onClick={async () => {
                // Mesma aba, igual ao Checkout (redirectToCheckout): o portal do
                // Stripe devolve o cliente pra /billing sozinho (return_url em
                // create-portal-session). A versão anterior abria uma aba vazia
                // com window.open('', '_blank', 'noopener,noreferrer') ANTES do
                // fetch, mas com 'noopener' o window.open devolve SEMPRE null
                // (spec do HTML) — então o botão caía em "Pop-up bloqueado" mesmo
                // sem bloqueio nenhum e deixava uma aba em branco. Sem window.open
                // não há pop-up pra bloquear.
                if (portalLoading) return
                // setPortalLoading ANTES de qualquer await: fecha a janela de
                // duplo-clique (mesma razão dos comentários em redirectToCheckout).
                setPortalLoading(true)
                let toastId: string | number | undefined
                try {
                  // getSession dentro do try: se rejeitar, o catch destrava o botão
                  // (antes ele ficava preso em "Abrindo portal..." até recarregar).
                  const { data: { session } } = await supabase.auth.getSession()
                  if (!session) {
                    setPortalLoading(false)
                    toast.error('Sessão expirada. Faça login novamente.')
                    return
                  }
                  toastId = toast.loading('Abrindo portal de cobrança...')
                  const res = await fetch(
                    `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/create-portal-session`,
                    { method: 'POST', headers: { Authorization: `Bearer ${session.access_token}` } },
                  )
                  const json = await res.json()
                  if (!res.ok || !json.url) throw new Error(json.error ?? 'Erro ao abrir portal')
                  toast.dismiss(toastId)
                  // Sem setPortalLoading(false) no sucesso: a página navega embora
                  // (igual ao Checkout) e o botão fica travado até lá.
                  window.location.href = json.url
                } catch (err) {
                  if (toastId !== undefined) toast.dismiss(toastId)
                  setPortalLoading(false)
                  toast.error('Erro ao abrir portal', { description: err instanceof Error ? err.message : 'Tente novamente.' })
                }
              }}
              className="mt-auto inline-flex items-center gap-2 text-sm font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              style={{ color: '#0A0A93' }}
            >
              {portalLoading
                ? <><CircleNotch size={14} className="animate-spin" /> Abrindo portal...</>
                : <>Acessar portal <ArrowUpRight size={14} /></>
              }
            </button>
          </div>
        ) : (
          <div className="rounded-2xl border border-border/60 bg-muted/20 p-6 flex flex-col gap-3">
            <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-muted">
              <CreditCard size={18} weight="fill" className="text-muted-foreground" />
            </div>
            <div>
              <p className="font-bold text-foreground">Faturamento via Stripe</p>
              <p className="text-sm text-muted-foreground mt-0.5">
                O portal de faturas e gerenciamento de cartão estará disponível após assinar um plano.
              </p>
            </div>
          </div>
        )}

        {/* Suporte */}
        <div className="rounded-2xl border border-border/60 bg-muted/20 p-6 flex flex-col gap-3">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center"
            style={{ background: 'rgba(9,192,224,0.1)' }}
          >
            <Headset size={18} weight="fill" style={{ color: '#09C0E0' }} />
          </div>
          <div>
            <p className="font-bold text-foreground">Precisa de ajuda?</p>
            <p className="text-sm text-muted-foreground mt-0.5">
              Nossa equipe responde em até 24 horas úteis. Clientes Business têm um canal direto com a equipe.
            </p>
          </div>
          <a
            href="https://wa.me/5581984451243?text=Ol%C3%A1%21+Preciso+de+ajuda+com+minha+conta+no+DizPara."
            target="_blank"
            rel="noopener noreferrer"
            className="mt-auto inline-flex items-center gap-2 text-sm font-bold transition-colors"
            style={{ color: '#09C0E0' }}
          >
            Falar com suporte
            <ArrowUpRight size={14} />
          </a>
        </div>
      </div>

      {/* ── Cancelamento agendado (reincidente) — oferece reativar ── */}
      {subscription?.cancel_at_period_end && (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/20 p-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-amber-100 dark:bg-amber-900/50 flex-shrink-0 mt-0.5">
                <Warning size={17} weight="fill" className="text-amber-500" />
              </div>
              <div>
                <p className="font-bold text-amber-800 dark:text-amber-300">Cancelamento agendado</p>
                <p className="text-sm text-amber-600 dark:text-amber-400 mt-0.5 max-w-md">
                  Sua assinatura será cancelada em {subscription.current_period_end ? new Date(subscription.current_period_end).toLocaleDateString('pt-BR') : 'breve'}, sem reembolso proporcional.
                  Você continua com acesso normal até essa data.
                </p>
              </div>
            </div>
            <button
              onClick={handleReactivateSubscription}
              disabled={reactivating}
              className="flex-shrink-0 px-4 py-2 rounded-xl text-sm font-bold border border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-400 hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors disabled:opacity-50"
            >
              {reactivating ? 'Reativando...' : 'Reativar assinatura'}
            </button>
          </div>
        </div>
      )}

      {/* ── Zona de cancelamento ── */}
      {subscription?.stripe_subscription_id &&
        !subscription.stripe_subscription_id.startsWith('admin_trial_') &&
        !subscription.stripe_subscription_id.startsWith('admin_grant_') &&
        !subscription.cancel_at_period_end &&
        ['active', 'past_due'].includes(subscription.status ?? '') && (
        <div className="rounded-2xl border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/20 p-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-red-100 dark:bg-red-900/50 flex-shrink-0 mt-0.5">
                <Prohibit size={17} weight="fill" className="text-red-500" />
              </div>
              <div>
                <p className="font-bold text-red-800 dark:text-red-300">Cancelar assinatura</p>
                <p className="text-sm text-red-600 dark:text-red-400 mt-0.5 max-w-md">
                  Você pode receber um <strong>reembolso proporcional</strong> pelos dias não utilizados, dependendo do uso do ciclo e do seu histórico.
                  O acesso é suspenso imediatamente após o cancelamento.
                </p>
              </div>
            </div>
            <button
              onClick={() => setShowCancelModal(true)}
              className="flex-shrink-0 px-4 py-2 rounded-xl text-sm font-bold border border-red-300 dark:border-red-700 text-red-700 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/40 transition-colors"
            >
              Cancelar plano
            </button>
          </div>
        </div>
      )}

      {/* ── Modal de confirmação de cancelamento ── */}
      {showCancelModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* Overlay */}
          <div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={() => !canceling && setShowCancelModal(false)}
          />

          {/* Modal */}
          <div className="relative bg-white dark:bg-zinc-900 rounded-2xl shadow-2xl max-w-md w-full p-6 animate-fade-in">
            {/* Header */}
            <div className="flex items-start justify-between mb-5">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-red-100 dark:bg-red-900/50">
                  <Warning size={20} weight="fill" className="text-red-500" />
                </div>
                <h3 className="font-bold text-foreground text-lg">Cancelar assinatura</h3>
              </div>
              <button
                onClick={() => !canceling && setShowCancelModal(false)}
                className="text-muted-foreground hover:text-foreground transition-colors p-1 rounded-lg hover:bg-muted"
              >
                <X size={18} />
              </button>
            </div>

            {/* Reembolso */}
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-4 mb-5">
              <p className="text-sm font-semibold text-amber-800 dark:text-amber-300 mb-1">
                Reembolso proporcional estimado
              </p>
              <p className="text-3xl font-extrabold text-amber-900 dark:text-amber-200">
                R${estimatedRefund.toFixed(2)}
              </p>
              <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                Referente a {daysRemainingInPeriod} dias restantes no ciclo atual.
                Creditado no cartão em até 5 dias úteis.
              </p>
              <p className="text-[11px] text-amber-600 dark:text-amber-500 mt-2">
                Valor final confirmado no momento do cancelamento — pode ser menor dependendo do uso da cota neste ciclo e do seu histórico de cancelamentos.
              </p>
            </div>

            {/* O que acontece */}
            <div className="space-y-2.5 mb-6">
              <p className="text-sm font-semibold text-foreground">O que acontece ao cancelar:</p>
              {[
                'Acesso suspenso imediatamente (ou mantido até o fim do ciclo, em caso de reincidência)',
                `Reembolso de até R$${estimatedRefund.toFixed(2)}, se aplicável, processado automaticamente`,
                'Seus dados ficam preservados (sem prazo de expiração) até você excluir a conta',
                'Para retomar, basta assinar um novo plano',
              ].map((item, i) => (
                <div key={i} className="flex items-start gap-2.5">
                  <div className={`w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5 ${i === 0 ? 'bg-red-100 dark:bg-red-900/50' : 'bg-green-100 dark:bg-green-900/50'}`}>
                    {i === 0
                      ? <X size={8} weight="bold" className="text-red-500" />
                      : <Check size={8} weight="bold" className="text-green-500" />
                    }
                  </div>
                  <p className="text-sm text-muted-foreground">{item}</p>
                </div>
              ))}
            </div>

            {/* Botões */}
            <div className="flex gap-3">
              <button
                onClick={() => setShowCancelModal(false)}
                disabled={canceling}
                className="flex-1 h-11 rounded-xl border border-border text-sm font-bold text-foreground hover:bg-muted transition-colors disabled:opacity-50"
              >
                Manter plano
              </button>
              <button
                onClick={handleCancelSubscription}
                disabled={canceling}
                className="flex-1 h-11 rounded-xl text-sm font-bold text-white transition-all disabled:opacity-60"
                style={{ background: canceling ? '#9ca3af' : 'linear-gradient(135deg, #dc2626, #b91c1c)' }}
              >
                {canceling ? 'Cancelando...' : 'Confirmar cancelamento'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal de confirmação de downgrade ── */}
      {downgradeConfirm && (() => {
        const targetPlan = plans.find(pl => pl.key === downgradeConfirm.planKey)
        const targetStorageCap = STORAGE_CAP_LIMITS[downgradeConfirm.planKey as keyof typeof STORAGE_CAP_LIMITS]
        const willExceedStorage = leadsStored > targetStorageCap
        // Cota de enriquecimento pelo site do plano de destino (null quando não diminui): ver siteEnrichDowngradeNote.
        const enrichNote = siteEnrichDowngradeNote(plan, downgradeConfirm.planKey as PlanSlug, enrichLive ? Date.parse(SITE_ENRICH_OPENS_AT) : undefined)
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div
              className="absolute inset-0 bg-black/50 backdrop-blur-sm"
              onClick={() => !checkoutLoading && setDowngradeConfirm(null)}
            />
            <div className="relative bg-white dark:bg-zinc-900 rounded-2xl shadow-2xl max-w-md w-full p-6 animate-fade-in">
              <div className="flex items-start justify-between mb-5">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-amber-100 dark:bg-amber-900/50">
                    <Warning size={20} weight="fill" className="text-amber-500" />
                  </div>
                  <h3 className="font-bold text-foreground text-lg">Confirmar downgrade</h3>
                </div>
                <button
                  onClick={() => !checkoutLoading && setDowngradeConfirm(null)}
                  className="text-muted-foreground hover:text-foreground transition-colors p-1 rounded-lg hover:bg-muted"
                >
                  <X size={18} />
                </button>
              </div>

              <p className="text-sm text-muted-foreground mb-4">
                Você está mudando para o plano <strong className="text-foreground">{targetPlan?.name}</strong>.
                Nenhum dado é apagado — seus leads continuam visíveis, editáveis e exportáveis.
              </p>

              <div className="space-y-2.5 mb-5">
                <div className="flex items-start gap-2.5">
                  <div className="w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5 bg-amber-100 dark:bg-amber-900/50">
                    <Warning size={8} weight="bold" className="text-amber-500" />
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Base de leads passa a ter capacidade de <strong className="text-foreground">{targetStorageCap.toLocaleString('pt-BR')}</strong>
                    {willExceedStorage && (
                      <> — você tem <strong className="text-foreground">{leadsStored.toLocaleString('pt-BR')}</strong> guardados hoje, acima do novo teto. Nenhum lead será apagado: só a captura de leads novos fica pausada até você apagar o suficiente ou voltar de plano.</>
                    )}
                  </p>
                </div>
                {enrichNote && (
                  <div className="flex items-start gap-2.5" data-testid="downgrade-site-enrich-note">
                    <div className="w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5 bg-amber-100 dark:bg-amber-900/50">
                      <Warning size={8} weight="bold" className="text-amber-500" />
                    </div>
                    <p className="text-sm text-muted-foreground">{enrichNote}</p>
                  </div>
                )}
                <div className="flex items-start gap-2.5">
                  <div className="w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5 bg-green-100 dark:bg-green-900/50">
                    <Check size={8} weight="bold" className="text-green-500" />
                  </div>
                  <p className="text-sm text-muted-foreground">Cobrança ajustada — downgrade gera crédito proporcional na próxima fatura.</p>
                </div>
                <div className="flex items-start gap-2.5">
                  <div className="w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5 bg-green-100 dark:bg-green-900/50">
                    <Check size={8} weight="bold" className="text-green-500" />
                  </div>
                  <p className="text-sm text-muted-foreground">Recursos exclusivos do plano atual (se houver) ficam indisponíveis até fazer upgrade novamente.</p>
                </div>
              </div>

              <div className="flex gap-3">
                <button
                  onClick={() => setDowngradeConfirm(null)}
                  disabled={checkoutLoading}
                  className="flex-1 h-11 rounded-xl border border-border text-sm font-bold text-foreground hover:bg-muted transition-colors disabled:opacity-50"
                >
                  Manter plano atual
                </button>
                <button
                  onClick={async () => {
                    await changePlan(downgradeConfirm.pid, setCheckoutLoading)
                    setDowngradeConfirm(null)
                  }}
                  disabled={checkoutLoading}
                  className="flex-1 h-11 rounded-xl text-sm font-bold text-white transition-all disabled:opacity-60"
                  style={{ background: checkoutLoading ? '#9ca3af' : 'linear-gradient(135deg, #f59e0b, #d97706)' }}
                >
                  {checkoutLoading ? 'Alterando...' : 'Confirmar downgrade'}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* LGPD: exportar/apagar os próprios dados continua possível com pagamento pendente, sem plano ou conta
          suspensa (rota /conta, isenta dos gates em paymentGate.resolveGate). */}
      <p className="text-xs text-muted-foreground text-center pt-2">
        <Link to="/conta" className="underline underline-offset-2 hover:text-foreground transition-colors">
          Exportar ou apagar meus dados
        </Link>
      </p>
    </div>
  )
}
