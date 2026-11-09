// Guard da URL de mídia (ações send_whatsapp dos motores de automação, campanhas, cartões de carrossel) e das URLs do
// texto (via link-preview-guard.ts). É a PRIMEIRA barreira: toda URL de tenant passa por aqui antes de qualquer
// requisição, e `media-fetch.ts` a reaplica a CADA salto de redirecionamento.
//
// Por que existe: a Evolution roda fora do filtro de egress da VPS e busca a URL que recebe SEM validar host nem IP
// (provado ao vivo em 2026-11-08: ela segue redirecionamento na mídia e busca a URL do texto para a pré-visualização).
// Sem conferir, um owner/admin apontava a URL para um serviço interno da stack. Por isso a mídia hoje é baixada pelo
// NOSSO processo (media-fetch.ts) e a Evolution só recebe o conteúdo; este guard decide se o nosso `fetch` pode ir. Mesma
// regra do cadastro da API/MCP e do despacho de webhooks (classifyWebhookHost): resolve o DNS e exige IP público.
//
// LIMITES conhecidos, não resolvidos aqui: (1) reduz a janela de DNS rebinding, mas NÃO a elimina (o `fetch` resolve o
// nome de novo, sem fixar o IP): a barreira de rede que fecha de verdade é o filtro de egress do container de funções
// (docs/runbooks/filtro-egress-vps.md);
// (2) a memória do resultado negativo é do PROCESSO e vale para todas as organizações que caem na mesma instância da
// função: um soluço de DNS faz toda mídia daquele host perder o anexo por 30 s, inclusive a de outra organização que
// use o mesmo CDN (troca aceita: sem a memória, um host morto custaria ~4 s a cada envio).
//
// Só portas 80 e 443 passam: ver o comentário da checagem de porta, mais abaixo.
//
// Mídia que não passa é DESCARTADA e a mensagem sai só com o texto. `blocked` + `reason` deixam o chamador registrar
// por quê. `unresolved` costuma ser falha de DNS, não ataque, e por isso ganha UMA retentativa; mas continua sendo
// recusa (fail-closed): liberar a mídia quando o DNS não responde seria um desvio do guard, porque quem controla o
// servidor de nomes do domínio consegue provocar a falta de resposta.

import { classifyWebhookHost, type DnsResolver } from './api/url-guard.ts'

export type MediaDropReason = 'blocked' | 'unresolved' | 'protocol'

export interface AllowedMedia {
  /** URL NORMALIZADA (a mesma que o guard avaliou) e liberada para a Evolution baixar; vazia quando não há mídia ou foi bloqueada. */
  url: string
  /** true quando HAVIA uma URL e ela foi recusada. */
  blocked: boolean
  /** Por que foi recusada: destino não público, DNS sem resposta ou protocolo/URL inválidos. Ausente quando não bloqueou. */
  reason?: MediaDropReason
}

/** hostname -> instante (ms) até o qual o "DNS sem resposta" fica lembrado. */
export type UnresolvedMemo = Map<string, number>

// Um domínio que não responde custa até ~4 s de espera (2 consultas, 2 tentativas). Num lote de automação com a MESMA
// URL para dezenas de leads, repetir isso a cada lead estoura o prazo da função. Lembramos SÓ o resultado negativo e
// por pouco tempo: guardar o "público" por mais que alguns segundos alargaria a janela de troca de DNS (o contrário
// do que o guard quer), e a resolução que dá certo é rápida.
const UNRESOLVED_MEMO_MS = 30_000
const UNRESOLVED_MEMO_MAX = 500
// Limite do DNS para um nome: chave maior que isso não é lembrada (um tenant não consegue encher a memória do worker).
const MAX_HOSTNAME_MEMORIZADO = 253
const processUnresolvedMemo: UnresolvedMemo = new Map()

function isRememberedUnresolved(memo: UnresolvedMemo, host: string): boolean {
  const ate = memo.get(host)
  if (ate === undefined) return false
  if (ate <= Date.now()) {
    memo.delete(host)
    return false
  }
  return true
}

function rememberUnresolved(memo: UnresolvedMemo, host: string): void {
  if (memo.size >= UNRESOLVED_MEMO_MAX) memo.clear()
  memo.set(host, Date.now() + UNRESOLVED_MEMO_MS)
}

/**
 * `memo` só entra em ação com o resolvedor padrão (produção). Quem injeta `resolve` (teste) quer a consulta de verdade
 * a cada chamada, então por padrão fica sem memória; um teste do próprio mecanismo passa o seu `Map`.
 */
export async function allowedMediaUrl(
  rawUrl: string,
  resolve?: DnsResolver,
  memo: UnresolvedMemo | null = resolve === undefined ? processUnresolvedMemo : null,
): Promise<AllowedMedia> {
  // A URL vem de jsonb (cartão de carrossel, payload de automação): nada garante que seja texto. Sem esta checagem um
  // número ou objeto lançava TypeError em `.trim()` e derrubava o envio em vez de só descartar a mídia.
  if (typeof rawUrl !== 'string') return { url: '', blocked: true, reason: 'protocol' }
  const trimmed = rawUrl.trim()
  if (!trimmed) return { url: '', blocked: false }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { url: '', blocked: true, reason: 'protocol' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { url: '', blocked: true, reason: 'protocol' }

  // Porta explícita fora de 80/443 (o `URL` já apaga a padrão): os serviços internos da stack ouvem em portas não padrão
  // (kong 8000, meta 8080, studio 3000...), então um rebinding que trocasse o IP por um deles morre aqui, e o mesmo vale para as
  // portas publicadas do próprio servidor. Credenciais na URL (`https://u:p@host/`) também são recusadas: o `fetch` não as aceita
  // e elas confundem a leitura de "qual é o host".
  if (parsed.port !== '') return { url: '', blocked: true, reason: 'blocked' }
  if (parsed.username !== '' || parsed.password !== '') return { url: '', blocked: true, reason: 'blocked' }

  // Envia à Evolution a string NORMALIZADA, a mesma que foi avaliada: o texto cru podia ter tabulação ou barra
  // invertida que outro parser leria como outro host (o WHATWG remove a tabulação e normaliza a barra).
  const href = parsed.href

  // "Sem resposta" é propriedade do HOST, não do caminho: chavear pelo hostname lembra o host morto para qualquer
  // path e não retém o `?token=` da URL na memória.
  const host = parsed.hostname
  const memoAtiva = memo !== null && host.length <= MAX_HOSTNAME_MEMORIZADO ? memo : null
  if (memoAtiva && isRememberedUnresolved(memoAtiva, host)) return { url: '', blocked: true, reason: 'unresolved' }

  let classe = await classifyWebhookHost(href, resolve)
  // Uma falha PASSAGEIRA de DNS não pode derrubar a mídia legítima de uma campanha inteira: uma retentativa, só para
  // "sem resposta". Destino interno não é repetido.
  if (classe === 'unresolved') classe = await classifyWebhookHost(href, resolve)
  if (classe === 'unresolved' && memoAtiva) rememberUnresolved(memoAtiva, host)
  return classe === 'public' ? { url: href, blocked: false } : { url: '', blocked: true, reason: classe }
}
