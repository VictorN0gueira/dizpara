// Datas do Changelog público. As releases guardam o DIA em 'AAAA-MM-DD' (dia em Brasília, como o resto do produto).
//  - `new Date('2026-09-23')` é meia-noite UTC = 21:00 do dia 22 em Brasília: formatar isso no navegador de um cliente brasileiro mostrava
//    UM DIA A MENOS. Aqui o dia é ancorado ao meio-dia de Brasília e formatado no fuso de Brasília, então nunca recua.
//  - Release com data futura fica oculta até a meia-noite de Brasília do dia dela (a entrada do enriquecimento pelo site é escrita
//    antes, mas só aparece em 12/11/2026, quando o recurso abre).

const NOON_BRT = 'T12:00:00-03:00'
const MIDNIGHT_BRT = 'T00:00:00-03:00'

/** `true` se a meia-noite de Brasília do dia da release já passou. Data inválida => `false` (falha fechada: nada de release sem data). */
export function isReleasePublished(date: string, nowMs: number = Date.now()): boolean {
  const start = Date.parse(`${date}${MIDNIGHT_BRT}`)
  return Number.isFinite(start) && nowMs >= start
}

/** "23 de setembro de 2026", sempre o dia escrito na release. */
export function formatReleaseDate(date: string): string {
  return new Date(`${date}${NOON_BRT}`).toLocaleDateString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}
