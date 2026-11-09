// Guard da pré-visualização de link do texto enviado pela Evolution.
//
// Provado ao vivo em 2026-11-08: a Evolution BUSCA, a partir da rede dela (fora do filtro de egress), a URL que aparece no
// TEXTO da mensagem para montar o cartão de pré-visualização (o canário recebeu um GET com user-agent de bot). Provado
// também que `linkPreview: false` DESLIGA essa busca (o canário não recebeu nada) e que a busca NÃO seguiu um
// redirecionamento (só a 1ª URL foi requisitada). Quem escreve o texto (campanha, automação, fluxo, variável de lead)
// escolhia o destino dessa requisição.
//
// Desligar a pré-visualização sempre tiraria um recurso útil de marketing. O guard liga a pré-visualização só quando TODA
// URL do texto é pública (mesma regra do guard de mídia: resolve o DNS, exige IP público e porta 80/443); se alguma não for,
// a mensagem sai normalmente, só sem o cartão. Extrai TODAS as ocorrências, inclusive as embutidas em outra
// (`www.ok.com/?u=https://alvo/x`): um extrator diferente do nosso poderia escolher a embutida. Limite herdado do guard: o
// DNS é resolvido por este processo e depois a Evolution resolve de novo (rebinding reduzido, não eliminado).

import { allowedMediaUrl } from './media-url-guard.ts'
import type { DnsResolver } from './api/url-guard.ts'

// Acima destes tetos não vale conferir uma a uma (nem arriscar custo): a pré-visualização é desligada.
const MAX_TEXTO = 20_000
const MAX_URLS_CONFERIDAS = 8
const MAX_TAMANHO_URL = 2048

// Lookahead de largura zero: devolve a URL a partir de CADA ponto de início (inclusive os sobrepostos, como o `https://`
// que aparece no meio de um token que começa com `www.`).
const INICIO_DE_URL = /(?=((?:https?:\/\/|www\.)[^\s<>"'`]+))/gi
// Pontuação e marcação de texto coladas ao fim da URL (negrito/itálico do WhatsApp, reticências, aspas).
const FIM_DE_URL = '.,;:!?)]}*_~…。»'

/** Aparar de trás para frente: um regex `[...]+$` seria quadrático em sequências longas de pontuação. */
function aparar(url: string): string {
  let fim = url.length
  while (fim > 0 && FIM_DE_URL.includes(url[fim - 1])) fim--
  return url.slice(0, fim)
}

/** URLs do texto, normalizadas (`www.` ganha `https://`), sem pontuação colada no fim e sem repetidas. Para ao passar do limite. */
export function extractUrls(text: string, limite = MAX_URLS_CONFERIDAS + 1): string[] {
  const vistas = new Set<string>()
  for (const achado of text.matchAll(INICIO_DE_URL)) {
    const limpa = aparar(achado[1])
    if (!limpa) continue
    vistas.add(/^www\./i.test(limpa) ? `https://${limpa}` : limpa)
    if (vistas.size >= limite) break
  }
  return [...vistas]
}

/** true quando o texto não tem URL ou todas são públicas. false = envie com `linkPreview: false`. */
export async function linkPreviewAllowed(text: string, resolve?: DnsResolver): Promise<boolean> {
  if (typeof text !== 'string' || text === '') return true
  if (text.length > MAX_TEXTO) return false
  const urls = extractUrls(text)
  if (urls.length === 0) return true
  if (urls.length > MAX_URLS_CONFERIDAS || urls.some((url) => url.length > MAX_TAMANHO_URL)) return false
  const conferidas = await Promise.all(urls.map((url) => allowedMediaUrl(url, resolve)))
  return conferidas.every((conferida) => !conferida.blocked)
}
