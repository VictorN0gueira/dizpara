// Enriquecimento de leads pelo site do próprio lead (migrations 605–607): funções puras do frontend — o texto que a tela mostra depois de
// um pedido, a soma dos lotes e o filtro dos links de rede social que viram <a href>. Nada aqui fala com a rede: o servidor decide
// elegibilidade, cota e permissão (RPC `request_lead_enrichment`); a tela só traduz o que ele respondeu.

import type { Plan } from '@/shared/types/database'

/** Teto de leads por pedido na RPC `request_lead_enrichment` (o servidor recusa acima disso). */
export const SITE_ENRICH_MAX_PER_REQUEST = 200

// Quanto tempo a tela espera o desfecho de UM lead. Espelha o ciclo do servidor (`settle_lead_enrichment`, migration 606): até 3 tentativas,
// com espera de 60 s e 120 s entre elas, e o cron do worker só roda a cada minuto (cada tentativa espera o próximo ciclo). Medido ao vivo com um
// site fora do ar (503 DEPLOYMENT_PAUSED, 09/10/2026): clique 09:46, lead marcado como falho 09:52, ou seja, 6 min. Com 3 min a tela desistia antes
// do desfecho e o resultado real nunca aparecia para quem estava olhando. Mude a política de tentativas no banco e esta conta junto.
const SERVER_RETRY_WAITS_S = [60, 120]
const WORKER_TICK_S = 60
const WORKER_SLACK_S = 60
export const SITE_ENRICH_WAIT_MAX_MS =
  (SERVER_RETRY_WAITS_S.reduce((sum, s) => sum + s, 0) + WORKER_TICK_S * (SERVER_RETRY_WAITS_S.length + 1) + WORKER_SLACK_S) * 1000

// ── Cota por plano e abertura do recurso (telas de plano, upgrade/downgrade, landing) ───────────────────────────────────────────
// Cota mensal de leituras por plano: MESMOS valores de `plan_resource_limit(plano, 'lead_enrichment_monthly')` (migration 605) e de
// `LEAD_ENRICHMENT_LIMITS` em supabase/functions/_shared/plan-limits.ts (e-mails) — espelho manual, travado por
// siteEnrichmentPlans.test.ts (frontend x migration mais recente) e por plan-limits-enrichment.test.ts (backend x migration mais recente). Business NÃO tem ajuste por
// organização nesta cota: o valor abaixo é o real, não um "sob consulta".
export const SITE_ENRICH_LIMITS: Record<Plan, number> = { basico: 400, inicial: 900, pro: 2600, business: 30000 }

/**
 * Quando o recurso abre para TODOS os clientes: a vigência do texto legal (Termos/Política `2026-10e-accept`, aviso de 30 dias).
 * Tem de ser a MESMA data de `site_enrich_config.effective_at` (banco) e de `SITE_ENRICH_OPENS_AT` em plan-limits.ts (e-mails):
 * nada as sincroniza sozinho (runbook docs/runbooks/enriquecimento-site-lead.md). Até lá, toda tela que o anuncia diz a data.
 */
export const SITE_ENRICH_OPENS_AT = '2026-11-12T00:00:00-03:00'

export function isSiteEnrichOpen(nowMs: number = Date.now()): boolean {
  return nowMs >= Date.parse(SITE_ENRICH_OPENS_AT)
}

/** "a partir de 12/11/2026" (data no fuso de Brasília, igual ao banco e aos textos legais). */
export function siteEnrichOpensLabel(): string {
  const date = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(SITE_ENRICH_OPENS_AT))
  return `a partir de ${date}`
}

/**
 * Rótulo da linha da matriz de planos (tabelas da Landing/Billing e diffs de upgrade/downgrade). Calculado ao carregar a página:
 * antes da abertura traz a data; depois, não (uma aba aberta atravessando 12/11 só atualiza ao recarregar — aceitável).
 */
export function siteEnrichMatrixLabel(nowMs: number = Date.now()): string {
  const base = 'Enriquecimento de leads pelo site (leituras/mês'
  return isSiteEnrichOpen(nowMs) ? `${base})` : `${base}, ${siteEnrichOpensLabel()})`
}

/**
 * Nota do diálogo "Confirmar downgrade" (Billing): o que muda na cota de enriquecimento. `null` quando a cota não diminui.
 * Com o recurso aberto, descreve o comportamento REAL do servidor: o contador do mês não é zerado na troca de plano, então quem já usou
 * mais que o novo teto fica sem poder enfileirar até o mês seguinte (`quota_exhausted`). Antes da abertura só diz o que vai valer.
 */
export function siteEnrichDowngradeNote(from: Plan, to: Plan, nowMs: number = Date.now()): string | null {
  const before = SITE_ENRICH_LIMITS[from]
  const after = SITE_ENRICH_LIMITS[to]
  if (after >= before) return null
  const fmt = (n: number) => n.toLocaleString('pt-BR')
  if (!isSiteEnrichOpen(nowMs)) {
    return `Enriquecimento de leads pelo site (${siteEnrichOpensLabel()}): sua cota passará de ${fmt(before)} para ${fmt(after)} leituras por mês.`
  }
  return `Enriquecimento de leads pelo site: a cota mensal passa de ${fmt(before)} para ${fmt(after)} leituras. O que você já usou neste mês continua contando: se já atingiu ou passou do novo limite, novos pedidos ficam pausados até o próximo mês.`
}

/** "900 leituras/mês" — e, enquanto o recurso não abriu, "900 leituras/mês (a partir de 12/11/2026)". */
export function siteEnrichQuotaText(plan: Plan, nowMs: number = Date.now()): string {
  const base = `${SITE_ENRICH_LIMITS[plan].toLocaleString('pt-BR')} leituras/mês`
  return isSiteEnrichOpen(nowMs) ? base : `${base} (${siteEnrichOpensLabel()})`
}

/**
 * Tira a data "a partir de 12/11/2026" de um texto de plano. Para telas LOGADAS de uma organização que JÁ tem o recurso liberado (interruptor do banco,
 * `get_my_site_enrich_status().enabled`, antes da vigência — hoje só a organização do dono): o relógio diz "ainda não abriu" para todo mundo, mas para ela
 * o botão já funciona. Cobre as 3 formas do texto: "… (a partir de …)", "… (leituras/mês, a partir de …)" e "… (…; a partir de …)".
 */
export function stripSiteEnrichDate(text: string): string {
  const label = siteEnrichOpensLabel()
  return text.split(` (${label})`).join('').split(`, ${label})`).join(')').split(`; ${label})`).join(')')
}

/** Estado para a tela (RPC `get_my_site_enrich_status`): o botão só aparece com `enabled` E `can_enrich`. */
export interface SiteEnrichStatus {
  enabled: boolean
  can_enrich: boolean
  quota_limit?: number
  quota_used?: number
}

export type SiteEnrichRequestResult =
  | { ok: true; enqueued: number; quota_exhausted?: boolean; quota_limit?: number; quota_used?: number }
  // `enqueued_before`: quantos leads de lotes ANTERIORES já tinham entrado na fila (e gastado cota) quando um lote posterior falhou.
  | { ok: false; error: string; max?: number; enqueued_before?: number }

export interface SiteEnrichOutcome {
  kind: 'success' | 'info' | 'error'
  message: string
}

const ERROR_MESSAGES: Record<string, string> = {
  not_enabled: 'O enriquecimento pelo site ainda não está liberado para a sua organização.',
  forbidden: 'Você não tem permissão para enriquecer leads pelo site. Peça a um administrador.',
  rate_limited: 'Muitos pedidos em pouco tempo. Aguarde um minuto e tente de novo.',
  payment_required: 'A assinatura da sua organização precisa estar em dia para usar este recurso.',
  not_authenticated: 'Sua sessão expirou. Entre de novo para continuar.',
}

const GENERIC_ERROR = 'Não foi possível pedir o enriquecimento agora. Tente de novo em instantes.'

export function describeSiteEnrichResult(res: SiteEnrichRequestResult, requested: number): SiteEnrichOutcome {
  if (!res.ok) {
    const done = res.enqueued_before ?? 0
    const already = done > 0 ? ` ${done === 1 ? '1 lead já entrou na fila' : `${done} leads já entraram na fila`} antes do erro.` : ''
    if (res.error === 'batch_too_large') {
      return { kind: 'error', message: `Selecione no máximo ${res.max ?? SITE_ENRICH_MAX_PER_REQUEST} leads por vez.${already}` }
    }
    return { kind: 'error', message: `${ERROR_MESSAGES[res.error] ?? GENERIC_ERROR}${already}` }
  }

  if (res.enqueued === 0) {
    if (res.quota_exhausted) {
      const numbers = res.quota_limit !== undefined ? ` (${res.quota_used ?? res.quota_limit} de ${res.quota_limit} usados)` : ''
      return { kind: 'info', message: `A cota mensal de enriquecimento pelo site acabou${numbers}. Ela volta no início do próximo mês.` }
    }
    return {
      kind: 'info',
      message: 'Nenhum lead entrou na fila: sem site, descartados, descadastrados ou em pausa, já lidos nas últimas 24 h ou com site que pediu para não ser lido.',
    }
  }

  const n = res.enqueued
  const head = n === 1 ? '1 lead entrou na fila' : `${n} leads entraram na fila`
  const partial = n < requested
    ? ` (${n} de ${requested}; os outros ficaram de fora por falta de site, descarte, descadastro, leitura recente ou pedido do dono do site)`
    : ''
  const quota = res.quota_exhausted ? ' A cota mensal foi atingida.' : ''
  return { kind: 'success', message: `${head}${partial}. O e-mail e as redes sociais aparecem no lead em alguns minutos.${quota}` }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Lê o jsonb de `get_my_site_enrich_status`. Fora do contrato = tudo desligado (nunca um botão ligado por engano). */
export function parseSiteEnrichStatus(raw: unknown): SiteEnrichStatus {
  if (!isRecord(raw)) return { enabled: false, can_enrich: false }
  const status: SiteEnrichStatus = { enabled: raw.enabled === true, can_enrich: raw.can_enrich === true }
  const limit = finiteNumber(raw.quota_limit)
  const used = finiteNumber(raw.quota_used)
  if (limit !== undefined) status.quota_limit = limit
  if (used !== undefined) status.quota_used = used
  return status
}

/** Lê o jsonb de `request_lead_enrichment`. Formato inesperado = erro `unknown`, nunca sucesso. */
export function parseSiteEnrichResult(raw: unknown): SiteEnrichRequestResult {
  const unknown: SiteEnrichRequestResult = { ok: false, error: 'unknown' }
  if (!isRecord(raw)) return unknown
  if (raw.ok === true) {
    const enqueued = raw.enqueued
    if (typeof enqueued !== 'number' || !Number.isInteger(enqueued) || enqueued < 0) return unknown
    const result: SiteEnrichRequestResult = { ok: true, enqueued }
    if (raw.quota_exhausted === true) result.quota_exhausted = true
    const limit = finiteNumber(raw.quota_limit)
    const used = finiteNumber(raw.quota_used)
    if (limit !== undefined) result.quota_limit = limit
    if (used !== undefined) result.quota_used = used
    return result
  }
  if (raw.ok === false && typeof raw.error === 'string' && raw.error.length > 0) {
    const result: SiteEnrichRequestResult = { ok: false, error: raw.error }
    const max = finiteNumber(raw.max)
    if (max !== undefined) result.max = max
    return result
  }
  return unknown
}

/** Erro do PostgREST/RPC (exceção do banco) como resultado: 42501 de assinatura = payment_required; outro 42501 = forbidden. */
export function siteEnrichErrorFromRpc(error: { code?: string; message?: string } | null | undefined): SiteEnrichRequestResult {
  if (error?.code === '42501') {
    return { ok: false, error: /assinatura/i.test(error.message ?? '') ? 'payment_required' : 'forbidden' }
  }
  return { ok: false, error: 'unknown' }
}

/**
 * Soma o resultado de vários pedidos (um por lote de 200). O primeiro erro vence, mas o resultado lembra quantos leads JÁ tinham entrado
 * (`enqueued_before`): eles ficam na fila e a cota deles já foi gasta, então a tela não pode fingir que nada aconteceu.
 */
export function mergeSiteEnrichResults(results: SiteEnrichRequestResult[]): SiteEnrichRequestResult {
  let enqueued = 0
  let quotaExhausted = false
  let quotaLimit: number | undefined
  let quotaUsed: number | undefined
  for (const r of results) {
    if (!r.ok) return enqueued > 0 ? { ...r, enqueued_before: enqueued } : r
    enqueued += r.enqueued
    quotaExhausted = quotaExhausted || r.quota_exhausted === true
    if (r.quota_limit !== undefined) quotaLimit = r.quota_limit
    if (r.quota_used !== undefined) quotaUsed = r.quota_used
  }
  return { ok: true, enqueued, quota_exhausted: quotaExhausted, quota_limit: quotaLimit, quota_used: quotaUsed }
}

/** Divide os ids no teto do servidor, sem repetidos nem vazios, preservando a ordem. */
export function chunkLeadIds(ids: readonly string[]): string[][] {
  const unique = Array.from(new Set(ids.filter((id) => id.length > 0)))
  const chunks: string[][] = []
  for (let i = 0; i < unique.length; i += SITE_ENRICH_MAX_PER_REQUEST) {
    chunks.push(unique.slice(i, i + SITE_ENRICH_MAX_PER_REQUEST))
  }
  return chunks
}

export type SocialKind = 'instagram' | 'facebook' | 'linkedin' | 'whatsapp'

// ESPELHO de public.lead_social_url_ok (migration 605): o banco só guarda estas formas canônicas, então o cliente só aceita as mesmas —
// nada de subdomínio (l.facebook.com/l.php?u=… é redirecionador), porta, query, fragmento ou credencial. Mudou a regra lá, mude aqui.
const SOCIAL_CANONICAL: Record<SocialKind, RegExp> = {
  instagram: /^https:\/\/www\.instagram\.com\/([A-Za-z0-9_.]{1,30})\/$/,
  facebook: /^https:\/\/www\.facebook\.com\/([A-Za-z0-9_.-]{3,80})$/,
  linkedin: /^https:\/\/www\.linkedin\.com\/company\/([A-Za-z0-9_.-]{1,100})\/$/,
  whatsapp: /^https:\/\/wa\.me\/(\d{10,15})$/,
}

// Primeiro segmento que é página do sistema da rede (compartilhar, login, redirecionador…) e não um perfil: a regex canônica o deixaria
// passar (`/sharer`, `/l.php`, `/p/` parecem um "handle"). O servidor já descarta os genéricos ao extrair; aqui é a segunda barreira.
const RESERVED_HANDLES: ReadonlySet<string> = new Set([
  'p', 'reel', 'reels', 'explore', 'accounts', 'stories', 'tv', 'direct',
  'sharer', 'sharer.php', 'share', 'share.php', 'dialog', 'plugins', 'tr', 'l.php', 'login', 'login.php', 'profile.php',
  'help', 'policies', 'pages', 'people', 'groups', 'events', 'watch', 'marketplace', 'gaming', 'hashtag', 'intent',
])

/**
 * O valor vem do conteúdo de um site de terceiro (já filtrado no servidor), mas só vira `href` se for a forma canônica da rede esperada
 * (https, host exato, sem credenciais/porta/query), nunca `javascript:`/`data:` nem domínio de fachada, e se o primeiro segmento não for
 * uma página de sistema da rede. LinkedIn só de página de empresa. Devolve a URL ou null.
 */
export function safeSocialHref(raw: string | null | undefined, kind: SocialKind): string | null {
  if (!raw) return null
  const match = SOCIAL_CANONICAL[kind].exec(raw)
  if (!match) return null
  if (kind !== 'whatsapp' && RESERVED_HANDLES.has(match[1].toLowerCase())) return null
  return raw
}

/** Desfecho da última leitura gravado no lead (`site_enriched_result`), em português; null se desconhecido. */
export function siteEnrichResultLabel(result: string | null | undefined): string | null {
  switch (result) {
    case 'found': return 'Contato encontrado no site'
    case 'empty': return 'Nada encontrado no site'
    case 'skipped': return 'Site não pôde ser lido'
    case 'failed': return 'A leitura do site falhou'
    default: return null
  }
}

/**
 * O que dizer quando a marca de leitura do lead mudou (a leitura terminou). A marca muda também quando a leitura FALHOU ou foi pulada, então
 * "concluída" só vale para um desfecho de verdade — e uma falha não pode virar toast de sucesso.
 */
export function describeEnrichmentCompletion(result: string | null | undefined): SiteEnrichOutcome {
  switch (result) {
    case 'found': return { kind: 'success', message: 'Leitura do site concluída: encontramos contato no site. Veja os dados no lead.' }
    case 'empty': return { kind: 'info', message: 'Leitura do site concluída: nada de contato foi encontrado nesse site.' }
    case 'skipped': return { kind: 'info', message: 'Esse site não pôde ser lido (o robots.txt dele pode proibir, o endereço pode não ser de uma empresa, ou o site pode estar fora do ar ou bloqueando robôs).' }
    case 'failed': return { kind: 'error', message: 'A leitura do site falhou. Tente de novo mais tarde.' }
    default: return { kind: 'info', message: 'A leitura do site terminou, sem um resultado que possamos mostrar.' }
  }
}

/** Data/hora no fuso de Brasília (o produto fala o horário de Brasília, não o do navegador). */
export function formatSiteEnrichedAt(iso: string | null | undefined): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(date)
}
