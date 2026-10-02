import { z } from 'zod'
import { API_WEBHOOK_EVENT_IDS } from './apiWebhookEvents'

// Validação do formulário de endpoint. O servidor repete tudo (regex https, sem
// usuário/senha, evento válido) e ainda barra endereço privado a CADA entrega
// (guard de SSRF). Aqui é só o erro certo no campo certo, antes de a requisição sair.

const IPV4_LITERAL = /^\d{1,3}(\.\d{1,3}){3}$/
const PRIVATE_IPV4 = /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/
// IPv6 literal de loopback, link-local, ULA ou IPv4 mapeado (o hostname do URL vem entre colchetes).
const PRIVATE_IPV6 = /^\[(::1?|::ffff:|fe[89ab]|f[cd])/i

/** Mensagem de erro da URL, ou null se estiver ok. */
export function validateWebhookUrl(raw: string): string | null {
  const value = raw.trim()
  if (value === '') return 'Informe a URL do endpoint'
  if (value.length > 2048) return 'A URL deve ter no máximo 2048 caracteres'
  if (/\s/.test(value)) return 'A URL não pode ter espaços'
  if (!/^https:\/\//i.test(value)) return 'Use uma URL https:// (conexões sem HTTPS não são aceitas)'

  let url: URL
  try {
    url = new URL(value)
  } catch {
    return 'URL inválida'
  }
  if (url.username !== '' || url.password !== '') return 'Não inclua usuário e senha na URL'
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  const isPrivateHost =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    PRIVATE_IPV6.test(host) ||
    // Só IPv4 LITERAL: "10.empresa.com" é um domínio público legítimo.
    (IPV4_LITERAL.test(host) && PRIVATE_IPV4.test(host))
  if (isPrivateHost) {
    return 'A URL precisa ser pública: localhost e endereços de rede interna são recusados'
  }
  return null
}

export const webhookFormSchema = z.object({
  name: z.string().trim().min(1, 'Dê um nome ao endpoint').max(100, 'Use no máximo 100 caracteres'),
  url: z.string().superRefine((value, ctx) => {
    const message = validateWebhookUrl(value)
    if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, message })
  }),
  events: z
    .array(z.string())
    .min(1, 'Selecione ao menos um evento')
    .refine((events) => events.every((event) => API_WEBHOOK_EVENT_IDS.includes(event)), 'Evento inválido'),
})

export type WebhookForm = z.infer<typeof webhookFormSchema>

export function emptyWebhookForm(): WebhookForm {
  return { name: '', url: '', events: [] }
}
