import {
  XCircle, PhoneSlash, WifiSlash, Lock, Clock, EnvelopeOpen,
  ShieldWarning, Warning, CloudSlash, Question, UserMinus,
  Prohibit, Database, CalendarX, CreditCard,
} from '@phosphor-icons/react'
import type { RecipientErrorKind } from '@/shared/types/database'

export interface ErrorMeta {
  label: string                       // Tag curta pra badge
  fullLabel: string                   // Descrição longa
  Icon: React.ElementType
  tone: 'red' | 'orange' | 'amber' | 'zinc'
  actionHint?: string                 // Sugestão de ação pro user
}

const RED = 'red' as const
const ORANGE = 'orange' as const
const AMBER = 'amber' as const
const ZINC = 'zinc' as const

const META: Record<RecipientErrorKind, ErrorMeta> = {
  // ─ WhatsApp ────────────────────────────────────────────────────────────
  invalid_number: {
    label: 'Sem WhatsApp',
    fullLabel: 'Número sem conta no WhatsApp',
    Icon: PhoneSlash,
    tone: ZINC,
    actionHint: 'Confirme se o lead usa WhatsApp ou remova o número.',
  },
  invalid_format: {
    label: 'Formato inválido',
    fullLabel: 'Telefone com formato inválido',
    Icon: Warning,
    tone: ORANGE,
    actionHint: 'Confira DDD/DDI no cadastro do lead.',
  },
  instance_disconnected: {
    label: 'WhatsApp offline',
    fullLabel: 'Instância do WhatsApp desconectada',
    Icon: WifiSlash,
    tone: RED,
    actionHint: 'Reconecte em Conexões → WhatsApp e use "Reenviar falhas".',
  },
  instance_unauthorized: {
    label: 'Credencial inválida',
    fullLabel: 'API do WhatsApp recusou a credencial',
    Icon: Lock,
    tone: RED,
    actionHint: 'Verifique a configuração da instância em Conexões.',
  },
  missing_phone: {
    label: 'Sem telefone',
    fullLabel: 'Lead sem telefone cadastrado',
    Icon: UserMinus,
    tone: ZINC,
    actionHint: 'Edite o lead e adicione um telefone.',
  },
  unsupported_by_provider: {
    label: 'Não suportado pelo provedor',
    fullLabel: 'Recurso não suportado por este provedor de WhatsApp',
    Icon: Prohibit,
    tone: ZINC,
    // Achado da revisão de qualidade da Task 1b: o texto anterior sugeria
    // "remover o destinatário", ação que não existe na UI de campanhas
    // (não há botão de remover destinatário individual) — e o caso de uso
    // citado (grupo via API oficial da Meta) nem tem lead_id associado pro
    // botão "Marcar para revisão" aparecer. Reescrito pra não prometer uma
    // ação inexistente.
    actionHint: 'Este destinatário não pode ser enviado por este provedor (ex.: grupo via API oficial da Meta). Use uma instância Evolution para esse tipo de envio.',
  },
  send_timeout: {
    label: 'Tempo esgotado',
    fullLabel: 'Não recebemos confirmação de entrega a tempo',
    Icon: Clock,
    tone: AMBER,
    actionHint: 'Não sabemos se chegou — use "Reenviar falhas" para garantir.',
  },
  interactive_degraded: {
    label: 'Enviado como texto',
    fullLabel: 'Mensagem interativa não pôde ser enviada — caiu para texto equivalente',
    Icon: Warning,
    tone: ZINC,
    actionHint: 'Não é uma falha de entrega — o lead recebeu o conteúdo em formato de texto.',
  },
  // API oficial da Meta (Bloco F, Task 2) -- cliente não configurou método
  // de pagamento na própria WABA. Bloqueia TODO envio faturável até resolver
  // (não é falha pontual de um destinatário só).
  billing_not_configured: {
    label: 'Pagamento pendente',
    fullLabel: 'Pagamento não configurado no WhatsApp Manager da Meta',
    Icon: CreditCard,
    tone: RED,
    actionHint: 'Configure um método de pagamento no WhatsApp Manager da Meta para esta WABA — sem isso, nenhum envio faturável é entregue.',
  },

  // ─ Email ───────────────────────────────────────────────────────────────
  recipient_invalid: {
    label: 'E-mail inválido',
    fullLabel: 'Endereço de e-mail inválido',
    Icon: EnvelopeOpen,
    tone: ZINC,
    actionHint: 'Confirme o e-mail do lead — formato pode estar errado.',
  },
  recipient_inexistent: {
    label: 'E-mail inexistente',
    fullLabel: 'Caixa postal do destinatário não existe',
    Icon: EnvelopeOpen,
    tone: ZINC,
    actionHint: 'O e-mail pode ter sido desativado pelo provedor.',
  },
  recipient_blocked: {
    label: 'Bloqueado',
    fullLabel: 'E-mail rejeitado por anti-spam/lista negra',
    Icon: ShieldWarning,
    tone: ORANGE,
    actionHint: 'Reveja o conteúdo da mensagem ou troque de remetente.',
  },
  auth_failure: {
    label: 'SMTP recusou login',
    fullLabel: 'Servidor SMTP rejeitou login/senha',
    Icon: Lock,
    tone: RED,
    actionHint: 'Atualize a senha em Conexões → SMTP.',
  },
  quota_exceeded: {
    label: 'Caixa cheia',
    fullLabel: 'Caixa do destinatário sem espaço',
    Icon: Database,
    tone: ZINC,
    actionHint: 'Não tem como contornar — o destinatário precisa liberar espaço.',
  },
  connection: {
    label: 'Conexão SMTP',
    fullLabel: 'Falha ao conectar com o servidor SMTP',
    Icon: CloudSlash,
    tone: RED,
    actionHint: 'Verifique host/porta em Conexões → SMTP.',
  },
  tls_error: {
    label: 'TLS/SSL',
    fullLabel: 'Erro de TLS/SSL ao conectar',
    Icon: Lock,
    tone: RED,
    actionHint: 'Ajuste a porta (geralmente 465 com SSL ou 587 com STARTTLS).',
  },
  relay_denied: {
    label: 'Relay negado',
    fullLabel: 'Servidor SMTP recusou enviar para este destinatário',
    Icon: Prohibit,
    tone: ORANGE,
    actionHint: 'Verifique se o domínio do e-mail FROM é o autorizado.',
  },
  missing_email: {
    label: 'Sem e-mail',
    fullLabel: 'Lead sem e-mail cadastrado',
    Icon: UserMinus,
    tone: ZINC,
    actionHint: 'Edite o lead e adicione um e-mail (use o "Buscar email do domínio" se aplicável).',
  },

  // ─ Compartilhados ──────────────────────────────────────────────────────
  deduped_today: {
    label: 'Já contatado hoje',
    fullLabel: 'Lead já contatado hoje por outra campanha',
    Icon: CalendarX,
    tone: AMBER,
    actionHint: 'Este lead já recebeu mensagem de outra campanha hoje via a mesma instância. Aguarde até amanhã ou use uma instância diferente.',
  },
  rate_limited: {
    label: 'Limite atingido',
    fullLabel: 'Limite de envios do provedor atingido',
    Icon: Clock,
    tone: AMBER,
    actionHint: 'Aguarde alguns minutos e use "Reenviar falhas".',
  },
  server_error: {
    label: 'Erro do servidor',
    fullLabel: 'Servidor respondeu com erro',
    Icon: XCircle,
    tone: ORANGE,
    actionHint: 'Geralmente temporário — tente "Reenviar falhas" mais tarde.',
  },
  network: {
    label: 'Falha de rede',
    fullLabel: 'Falha de conexão com o servidor',
    Icon: CloudSlash,
    tone: ORANGE,
    actionHint: 'Conexão interrompida. Use "Reenviar falhas".',
  },
  unknown: {
    label: 'Erro desconhecido',
    fullLabel: 'Erro inesperado',
    Icon: Question,
    tone: ZINC,
    actionHint: 'Tente "Reenviar falhas". Se persistir, reporte ao suporte.',
  },
}

export function getErrorMeta(kind: RecipientErrorKind | null | undefined): ErrorMeta {
  if (!kind) return META.unknown
  return META[kind] ?? META.unknown
}

export const TONE_CLASSES: Record<ErrorMeta['tone'], { bg: string; text: string; border: string }> = {
  red: {
    bg: 'bg-red-50 dark:bg-red-950/30',
    text: 'text-red-700 dark:text-red-400',
    border: 'border-red-200 dark:border-red-900',
  },
  orange: {
    bg: 'bg-orange-50 dark:bg-orange-950/30',
    text: 'text-orange-700 dark:text-orange-400',
    border: 'border-orange-200 dark:border-orange-900',
  },
  amber: {
    bg: 'bg-amber-50 dark:bg-amber-950/30',
    text: 'text-amber-700 dark:text-amber-400',
    border: 'border-amber-200 dark:border-amber-900',
  },
  zinc: {
    bg: 'bg-zinc-100 dark:bg-zinc-800/60',
    text: 'text-zinc-700 dark:text-zinc-300',
    border: 'border-zinc-200 dark:border-zinc-800',
  },
}
