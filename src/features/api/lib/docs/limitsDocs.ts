import type { DocSection } from '../apiDocs.types'
import { PLAN_DISPLAY_NAMES } from '@/shared/lib/planFeatures'
import {
  API_RATE_LIMITS,
  API_TOKEN_LIMITS,
  API_WEBHOOK_ENDPOINT_LIMITS,
  PLAN_ORDER,
  RATE_CLASS_HINTS,
  RATE_CLASS_LABELS,
} from '../apiLimits'

const planHeaders = PLAN_ORDER.map((plan) => PLAN_DISPLAY_NAMES[plan])
const fmt = (n: number): string => n.toLocaleString('pt-BR')

const RATE_LIMITED_EXAMPLE = `HTTP/1.1 429 Too Many Requests
Retry-After: 23
X-RateLimit-Limit: 60
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 23

{
  "data": null,
  "error": {
    "code": "rate_limited",
    "message": "Limite de 60 requisições de Leitura por minuto atingido para este token. Aguarde 23s.",
    "details": { "limited_by": "token", "retry_after_seconds": 23 }
  },
  "meta": { "request_id": "req_8f3a1c2d4e5b6a7c8d9e0f1a" }
}`

export const LIMITS_SECTION: DocSection = {
  id: 'limites-e-cotas',
  title: 'Limites de uso e cotas',
  summary: 'Rate limit por plano, headers X-RateLimit e cotas compartilhadas com a tela',
  keywords: ['rate limit', 'limite', 'cota', 'quota', 'plano', 'retry-after', 'x-ratelimit', '429', '402'],
  blocks: [
    { type: 'h3', text: 'Requisições por minuto' },
    {
      type: 'p',
      text: 'Cada rota pertence a uma classe (leitura, escrita ou envio), indicada em cada endpoint. O limite é **por token**, por minuto, e depende do plano. Há ainda um teto agregado que soma todos os tokens da organização.',
    },
    {
      type: 'table',
      headers: ['Classe', ...planHeaders],
      rows: [
        ...(['read', 'write', 'send'] as const).map((rateClass) => [
          `**${RATE_CLASS_LABELS[rateClass]}**: ${RATE_CLASS_HINTS[rateClass]}`,
          ...PLAN_ORDER.map((plan) => `${fmt(API_RATE_LIMITS[rateClass][plan])} / min`),
        ]),
        ['**Teto da organização** (todos os tokens)', ...PLAN_ORDER.map((plan) => `${fmt(API_RATE_LIMITS.org[plan])} / min`)],
      ],
    },
    {
      type: 'table',
      headers: ['Header', 'Significado'],
      rows: [
        ['`X-RateLimit-Limit`', 'Limite da janela atual para este token e classe de rota.'],
        ['`X-RateLimit-Remaining`', 'Requisições que ainda cabem na janela de 60 segundos.'],
        ['`X-RateLimit-Reset`', 'Segundos até a janela reiniciar.'],
        ['`Retry-After`', 'Só no 429: quantos segundos esperar antes de tentar de novo.'],
      ],
    },
    { type: 'code', language: 'http', title: 'Quando o limite estoura', code: RATE_LIMITED_EXAMPLE },
    { type: 'h3', text: 'A API usa a mesma cota da tela' },
    {
      type: 'callout',
      tone: 'tip',
      text: '**Toda ação consome a MESMA cota do plano que a tela equivalente.** Buscar leads debita a captura mensal, disparar campanha debita as campanhas de WhatsApp e criar lead conta na base. Não existe franquia à parte para a API, nem forma de passar do limite do plano por ela.',
    },
    {
      type: 'table',
      headers: ['Ação pela API', 'Cota debitada', 'Mesma da tela'],
      rows: [
        ['`POST /leads/search` (`leads:capture`)', 'Captura mensal de leads do plano (renova a cada ciclo)', 'Busca de leads'],
        ['`POST /leads` e envio de formulário (`leads:write`, `forms:submit`)', 'Base de leads (capacidade total, nunca renova sozinha)', 'Leads e formulário público'],
        ['`POST /campaigns/:id/dispatch` (`campaigns:send`)', 'Campanhas de WhatsApp do ciclo (e-mail é ilimitado)', 'Disparar campanha'],
        ['`POST /forms`', 'Limite de formulários do plano', 'Formulários'],
        ['`POST /webhooks/endpoints`', 'Limite de endpoints de webhook do plano', 'Aba Webhooks'],
      ],
    },
    {
      type: 'p',
      text: 'Quando a cota acaba, a API responde **402** (`quota_exceeded` ou `plan_limit_reached`), exatamente como a tela bloquearia. `GET /me` mostra as cotas restantes antes de você chamar.',
    },
    {
      type: 'callout',
      tone: 'info',
      text: 'A assinatura precisa estar ativa. Com pagamento em atraso, conta suspensa ou plano cancelado, toda rota responde 403 `subscription_inactive`, igual ao bloqueio da tela.',
    },
    { type: 'h3', text: 'Quantidade de tokens e webhooks por plano' },
    {
      type: 'table',
      headers: ['Recurso', ...planHeaders],
      rows: [
        ['Tokens de API ativos', ...PLAN_ORDER.map((plan) => String(API_TOKEN_LIMITS[plan]))],
        ['Endpoints de webhook', ...PLAN_ORDER.map((plan) => String(API_WEBHOOK_ENDPOINT_LIMITS[plan]))],
      ],
    },
    {
      type: 'p',
      text: 'Tokens revogados ou expirados não contam. Endpoints de webhook contam todos (ativos, pausados e desativados) até serem excluídos. Organizações com plano sob medida podem ter limites diferentes.',
    },
  ],
}
