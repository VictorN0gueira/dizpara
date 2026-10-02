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
  expired: { label: 'Expirado', ...AMBER },
  revoked: { label: 'Revogado', ...GRAY },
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
