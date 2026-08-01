// Fase 8.5 (Ultimate Code Review, ALTO): normaliza número BR por
// COMPRIMENTO + validade do DDD, não por prefixo. O código antigo fazia
// `if (!phone.startsWith('55')) phone = '55' + phone` — tratando "55" no
// INÍCIO do número como o DDI do Brasil. Mas "55" também é o DDD de várias
// cidades do Rio Grande do Sul: um lead com "(55) 99999-9999" já começa com
// "55", nunca recebia o DDI, ficava com 10-11 dígitos em vez de 12-13, e
// caía como "telefone inválido" pra sempre — nenhum lead do DDD 55 conseguia
// receber WhatsApp. Consolida os 3 pontos que duplicavam essa lógica
// (send-whatsapp x2, validate-whatsapp-numbers).
//
// Limitação conhecida: um número estrangeiro de 11 dígitos cujos 2 primeiros
// coincidam com um DDD real (ex.: "+1 555 123 4567" → "15551234567", "15" é
// Sorocaba/SP) ainda é interpretado como brasileiro — resolver isso de forma
// completa exigiria uma biblioteca de parsing E.164 (libphonenumber), fora
// de escopo aqui. O que este fix garante é que nenhum DDD brasileiro real
// seja rejeitado, e que números com DDD implausível (nem BR sem DDI, nem BR
// com DDI) não sejam forçados a virar um número brasileiro inventado.
const VALID_BR_DDD = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19,
  21, 22, 24, 27, 28,
  31, 32, 33, 34, 35, 37, 38,
  41, 42, 43, 44, 45, 46, 47, 48, 49,
  51, 53, 54, 55,
  61, 62, 63, 64, 65, 66, 67, 68, 69,
  71, 73, 74, 75, 77, 79,
  81, 82, 83, 84, 85, 86, 87, 88, 89,
  91, 92, 93, 94, 95, 96, 97, 98, 99,
])

/**
 * Normaliza um telefone para o formato que a Evolution API espera:
 * 55DDNNNNNNNNN (12 ou 13 dígitos, sem "+"). Retorna `null` quando não dá
 * pra produzir um número brasileiro plausível — o chamador decide o que
 * fazer (marcar como inválido), em vez de forçar um DDI/DDD que pode
 * apontar pro contato errado.
 */
export function normalizeBrazilianPhone(raw: string): string | null {
  const digits = (raw || '').replace(/\D/g, '')

  if (digits.length === 12 || digits.length === 13) {
    const ddd = Number(digits.slice(2, 4))
    return VALID_BR_DDD.has(ddd) ? digits : null
  }

  if (digits.length === 10 || digits.length === 11) {
    const ddd = Number(digits.slice(0, 2))
    return VALID_BR_DDD.has(ddd) ? `55${digits}` : null
  }

  return null
}
