// Regra ÚNICA de "esta URL pode receber webhook" aplicada no CADASTRO, para webhooks de saída da API e para
// a ação `send_webhook` das automações. O despacho usa o mesmo classificador (url-guard.ts): webhook-delivery.ts
// nos webhooks de saída e isPublicHttpUrlResolved (evolution.ts) no trigger-processor/flow-processor. Duas regras
// diferentes para o mesmo bloqueio fabricam recurso que nasce morto, sem aviso (QA 2026-10-03, CLAUDE.md).
//
// Só recusa o que NUNCA vai funcionar: literal/nome interno ou domínio que RESOLVE para IP privado/reservado.
// Domínio ainda sem registro DNS é aceito: pode ser configurado depois, e o despacho confere de novo a cada
// execução. Isso reduz a janela de DNS rebinding, mas não a elimina (o fetch resolve o nome outra vez).

import { classifyWebhookHost, type HostClass } from './url-guard.ts'
import { errors } from './types.ts'

export type HostClassifier = (url: string) => Promise<HostClass>

export interface WebhookTargetOptions {
  /** Como a mensagem chama o destino ("O endereço do webhook", "A URL da ação send_webhook"). */
  subject?: string
  /** Campo que o erro aponta (`details.field`); sem ele, o erro não leva `details`. */
  field?: string
  /** Injetável em teste: sem isso, um domínio faria DNS de verdade. */
  classify?: HostClassifier
}

export async function assertUrlResolvesPublic(url: string, opts: WebhookTargetOptions = {}): Promise<void> {
  const { subject = 'O endereço do webhook', field, classify = classifyWebhookHost } = opts
  if ((await classify(url)) !== 'blocked') return
  throw errors.invalid(
    `${subject} resolve para um IP privado, interno ou reservado: use um domínio público acessível pela internet.`,
    field ? { field } : undefined,
  )
}
