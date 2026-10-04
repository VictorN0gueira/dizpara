import type { ApiTokenStatus, DeliveryStatus, WebhookStatus } from './apiSchemas'

// Rótulo + cor semântica de cada estado. A cor nunca é a única pista (sempre há
// texto), e todas as classes têm variante dark pra manter contraste nos 2 temas.

export interface StatusMeta {
  label: string
  /** Classes do selo (fundo translúcido + texto + borda). */
  badge: string
  /** Classe da bolinha de estado. */
  dot: string
}

const GREEN: Pick<StatusMeta, 'badge' | 'dot'> = {
  badge: 'bg-green-500/10 text-green-700 dark:text-green-400 border-green-500/30',
  dot: 'bg-green-500',
}
const AMBER: Pick<StatusMeta, 'badge' | 'dot'> = {
  badge: 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30',
  dot: 'bg-amber-500',
}
const RED: Pick<StatusMeta, 'badge' | 'dot'> = {
  badge: 'bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/30',
  dot: 'bg-red-500',
}
const BLUE: Pick<StatusMeta, 'badge' | 'dot'> = {
  badge: 'bg-brand-blue/10 text-brand-blue border-brand-blue/30',
  dot: 'bg-brand-blue',
}
const GRAY: Pick<StatusMeta, 'badge' | 'dot'> = {
  badge: 'bg-muted text-muted-foreground border-border',
  dot: 'bg-muted-foreground/60',
}

export const TOKEN_STATUS_META: Record<ApiTokenStatus, StatusMeta> = {
  active: { label: 'Ativo', ...GREEN },
  suspended: { label: 'Suspenso', ...AMBER },
  expired: { label: 'Expirado', ...AMBER },
  revoked: { label: 'Revogado', ...GRAY },
}

/** Por que um token "ativo" no banco é recusado pela API (mostrado no cartão do token suspenso). */
export const TOKEN_SUSPENDED_HINT =
  'A API recusa este token agora: o responsável por ele saiu da organização, perdeu a permissão de gerir tokens de API ou ficou sem nenhum escopo permitido, ou o plano atual comporta menos tokens do que existem. Ele volta a funcionar sozinho se isso for resolvido; se não for mais necessário, revogue.'

/** Por que um webhook "ativo" não está entregando nada (migration 581: delivery_blocked_reason). */
export const WEBHOOK_BLOCKED_REASON: Record<string, string> = {
  subscription_inactive: 'A assinatura da organização está inativa (cancelada, em atraso ou suspensa), então nenhum evento é entregue a nenhum endpoint. Regularize em Configurações → Planos: ao voltar a ficar ativa, as entregas retomam sozinhas.',
  plan_limit: 'O plano atual comporta menos endpoints do que existem, e este ficou de fora (só valem os mais antigos, contando também os pausados e desativados). Eventos não são entregues. Remova um endpoint mais antigo ou faça upgrade.',
  creator_missing: 'Quem registrou este endpoint saiu da organização, então ele não recebe eventos. Para assumir a responsabilidade por ele, altere a URL ou os eventos (quem salva a alteração passa a ser o responsável; exige que você tenha a permissão de exportar leads) ou recrie o endpoint.',
  export_permission: 'Este endpoint assina eventos com dados de lead, mas quem o registrou não tem mais a permissão de exportar leads. Quem tem essa permissão pode assumi-lo alterando a URL ou os eventos (passa a ser o responsável), ou devolva a permissão a essa pessoa.',
}

export const WEBHOOK_STATUS_META: Record<WebhookStatus, StatusMeta> = {
  active: { label: 'Ativo', ...GREEN },
  paused: { label: 'Pausado', ...GRAY },
  disabled: { label: 'Desativado', ...RED },
}

export const DELIVERY_STATUS_META: Record<DeliveryStatus, StatusMeta> = {
  pending: { label: 'Pendente', ...AMBER },
  delivering: { label: 'Enviando', ...BLUE },
  delivered: { label: 'Entregue', ...GREEN },
  exhausted: { label: 'Esgotada', ...RED },
}

/** Entregas que ainda mudam sozinhas (justificam atualizar a lista periodicamente). */
export function isDeliveryInFlight(status: DeliveryStatus): boolean {
  return status === 'pending' || status === 'delivering'
}

/** O botão "Reenviar" só existe para entregas já encerradas (regra de redeliver_api_webhook). */
export function canRedeliver(status: DeliveryStatus): boolean {
  return status === 'delivered' || status === 'exhausted'
}

export type HttpMethodName = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** Cor do selo de método HTTP na referência (convenção: GET verde, POST azul, PUT/PATCH âmbar, DELETE vermelho). */
export const METHOD_BADGE: Record<HttpMethodName, string> = {
  GET: 'bg-green-500/10 text-green-700 dark:text-green-400 border-green-500/30',
  POST: 'bg-brand-blue/10 text-brand-blue border-brand-blue/30',
  PUT: 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30',
  PATCH: 'bg-violet-500/10 text-violet-700 dark:text-violet-400 border-violet-500/30',
  DELETE: 'bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/30',
}
