import {
  XCircle, PhoneSlash, WifiSlash, Lock, Clock, EnvelopeOpen,
  ShieldWarning, Warning, CloudSlash, Question, UserMinus,
  Prohibit, Database, CalendarX, CreditCard, UsersThree, FileX,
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
  // Achado ao vivo na Fase 3 (Bloco 1, 2026-09-25): mesmo gap de sempre --
  // send-whatsapp/send-email já gravavam esses 3 kinds, mas sem entrada
  // aqui caíam no fallback "Erro desconhecido" (getErrorMeta). Só apareceram
  // porque META virou Record<RecipientErrorKind, ErrorMeta> exaustivo.
  lead_deleted: {
    label: 'Lead excluído',
    fullLabel: 'Lead foi excluído antes do envio',
    Icon: UserMinus,
    tone: ZINC,
    actionHint: 'Permanente — o lead não existe mais no sistema. Não adianta reenviar.',
  },
  lead_discarded: {
    label: 'Lead descartado',
    fullLabel: 'Lead foi descartado (Pipeline) antes do envio',
    Icon: UserMinus,
    tone: ZINC,
    actionHint: 'Permanente — o lead foi marcado como descartado. Reative-o no Pipeline se quiser retomar o contato.',
  },
  invalid_phone: {
    label: 'Telefone inválido',
    fullLabel: 'Telefone do lead em formato inválido',
    Icon: Warning,
    tone: ORANGE,
    actionHint: 'Corrija o telefone no cadastro do lead — o formato atual não pôde ser processado.',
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
  // Os 6 abaixo (Bloco F, Task 4) fecham o gap rastreado em
  // project_group_unavailable_frontend_mirror_gap_2026_09_20 -- o backend
  // (_shared/send-errors.ts) já gravava esses error_kind há vários blocos,
  // mas sem entrada aqui todos caíam no fallback genérico de getErrorMeta()
  // ("Erro desconhecido"), escondendo o motivo real na UI.
  group_unavailable: {
    label: 'Removido do grupo',
    fullLabel: 'Número removido deste grupo ou grupo não existe mais',
    Icon: UsersThree,
    tone: ZINC,
    actionHint: 'Permanente — o número não é mais participante deste grupo ou o grupo deixou de existir. Não adianta reenviar.',
  },
  outside_24h_window: {
    label: 'Fora da janela de 24h',
    fullLabel: 'Fora da janela de atendimento de 24h — precisa de template aprovado',
    Icon: Clock,
    tone: AMBER,
    actionHint: 'Mensagem de texto livre só é entregue dentro de 24h da última resposta do lead. Envie um template aprovado pela Meta para reabrir a conversa.',
  },
  template_invalid: {
    label: 'Template inválido',
    fullLabel: 'Template rejeitado, pausado ou com parâmetro inválido',
    Icon: FileX,
    tone: ORANGE,
    actionHint: 'Revise o template no Estúdio de Templates — pode estar rejeitado/pausado pela Meta ou com uma variável sem valor de fallback.',
  },
  meta_quality_red: {
    label: 'Qualidade Baixa (Meta)',
    fullLabel: 'Instância com classificação de qualidade Baixa (RED) na Meta',
    Icon: ShieldWarning,
    tone: RED,
    actionHint: 'Envios bloqueados preventivamente pela qualidade baixa do número na Meta. Aguarde a reclassificação ou reduza o volume de disparo.',
  },
  meta_org_blocked: {
    label: 'Canal oficial bloqueado',
    fullLabel: 'Canal oficial da Meta bloqueado administrativamente',
    Icon: Prohibit,
    tone: RED,
    actionHint: 'Bloqueio administrativo (kill-switch) ativo para o canal oficial desta organização. Contate o suporte.',
  },
  meta_plan_ineligible: {
    label: 'Fora do plano',
    fullLabel: 'Plano da organização não inclui o canal oficial da Meta',
    Icon: Lock,
    tone: AMBER,
    actionHint: 'O canal oficial da Meta é exclusivo dos planos Pro e Business. Faça upgrade para continuar enviando por este número.',
  },
  // Fase 3 (Bloco 1): reconciliação de error_kind da Meta com templates ricos
  // -- mesma classe de gap já documentada (backend grava, frontend precisa
  // do espelho ou cai no fallback genérico "Erro desconhecido").
  media_unavailable: {
    label: 'Mídia indisponível',
    fullLabel: 'Mídia do cabeçalho ou carrossel inválida ou expirada na Meta',
    Icon: FileX,
    tone: ORANGE,
    actionHint: 'Reenvie a mídia no Estúdio de Templates — o arquivo pode ter expirado ou não corresponder ao formato do componente.',
  },
  meta_marketing_limited: {
    label: 'Limite de marketing atingido',
    fullLabel: 'Limite de mensagens de marketing da conta atingido na Meta',
    Icon: Clock,
    tone: AMBER,
    actionHint: 'A Meta limita quantas mensagens de marketing sua conta pode enviar por período. Aguarde a renovação do limite ou reduza o volume de disparo.',
  },
  marketing_opted_out: {
    label: 'Optou por não receber',
    fullLabel: 'Destinatário optou por não receber mensagens de marketing',
    Icon: UserMinus,
    tone: ZINC,
    actionHint: 'Permanente — o destinatário pediu pra não receber mensagens de marketing na Meta. Não adianta reenviar.',
  },
  // BSUID (abril/2026): a Meta recusou o envio (131062) porque este contato só é
  // alcançável por identificador oculto (BSUID, sem telefone visível) e esse tipo
  // de mensagem -- ex.: template de autenticação -- não aceita esse destinatário.
  bsuid_unsupported: {
    label: 'Contato sem telefone visível',
    fullLabel: 'Este tipo de mensagem não pode ser enviado a contatos que ocultaram o telefone',
    Icon: PhoneSlash,
    tone: ZINC,
    actionHint: 'Permanente para este tipo de mensagem — o contato ocultou o telefone no WhatsApp. Use um template de utilidade ou marketing, ou peça o telefone ao lead.',
  },
  // Achado real (2026-10-21, campanha de teste): meta-dispatch.ts detecta
  // isso ANTES de chamar a Meta -- sem essa entrada caía no "Erro
  // desconhecido" genérico, já que a Graph API só devolve "(#100) Invalid
  // parameter" sem nenhum detalhe nesse caso.
  self_send_blocked: {
    label: 'Mesmo número da instância',
    fullLabel: 'Destinatário é o mesmo número conectado a esta instância do WhatsApp',
    Icon: Prohibit,
    tone: ZINC,
    actionHint: 'Permanente — a Meta não permite enviar mensagem de uma instância para o próprio número dela. Remova este contato dos destinatários ou use outra instância.',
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
    // Achado real do dono (2026-10-02, campanha de WhatsApp mostrando texto
    // de e-mail): recipient_blocked é um error_kind COMPARTILHADO entre os
    // 2 canais (send-whatsapp/index.ts e send-email/index.ts gravam o
    // mesmo kind -- confirmado por grep) -- rejeição de anti-spam no e-mail
    // e opt-out "PARE" no WhatsApp caem na MESMA categoria aqui. Texto
    // neutro entre os 2 canais; o `error_msg` real (mostrado por recipient,
    // não aqui) já é específico e correto pros dois casos.
    fullLabel: 'Destinatário bloqueou o contato ou se descadastrou',
    Icon: ShieldWarning,
    tone: ORANGE,
    actionHint: 'E-mail: reveja o conteúdo/remetente (pode ter caído em anti-spam). WhatsApp: o lead pediu para parar — não reenvie para ele.',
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
