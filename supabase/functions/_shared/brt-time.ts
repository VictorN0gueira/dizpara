// Horário de Brasília (America/Sao_Paulo) para tudo que o cliente lê. As Edge Functions rodam em UTC: sem fuso explícito a
// data sai errada entre 21:00 e 24:00 (00:00 UTC = 21:00 do dia anterior em Brasília), e texto com "UTC" é exatamente o
// padrão internacional que o produto não deve mostrar. Usa Intl (e não "agora − 3 h") para continuar certo se o Brasil
// voltar a ter horário de verão.

const TIME_ZONE = 'America/Sao_Paulo'

// Partes da data de Brasília, já com zero à esquerda. `hourCycle: 'h23'` garante 00:00 (e não 24:00) na meia-noite.
function brtParts(d: Date): Record<'year' | 'month' | 'day' | 'hour' | 'minute', string> {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d)
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return { year: pick('year'), month: pick('month'), day: pick('day'), hour: pick('hour'), minute: pick('minute') }
}

/** `dd/mm/aaaa hh:mm` em horário de Brasília, sem rótulo de fuso. */
export function formatBrtDateTime(d: Date): string {
  const p = brtParts(d)
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`
}

/** `aaaa-mm-dd` do dia em Brasília (chave de dia, data de publicação, data de vigência). */
export function brtDateKey(d: Date): string {
  const p = brtParts(d)
  return `${p.year}-${p.month}-${p.day}`
}
