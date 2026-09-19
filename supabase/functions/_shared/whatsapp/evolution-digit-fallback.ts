// Alguns numeros de celular brasileiros cadastrados no WhatsApp antes da
// Anatel acrescentar o 9º digito (2012) so resolvem pelo JID de 8 digitos,
// mesmo o numero "oficial" hoje ter 9. Nao da pra saber de antemao quais
// contas tem essa particularidade -- so a propria Evolution/Baileys sabe,
// via o "exists":false que ela devolve ao tentar enviar (ver
// _shared/send-errors.ts, error_kind 'invalid_number'). Este modulo so
// calcula o candidato alternativo; quem decide QUANDO usar é
// evolution-send-with-fallback.ts.
//
// So se aplica a celular com DDI completo e 9º digito presente: 55 (2) + DD
// (2) + 9 (1) + 8 digitos = 13 digitos no total, com '9' na posicao 4
// (indice 0). Numeros fixos (12 digitos, sem 9) ou ja sem DDI nao tem
// candidato alternativo -- retorna null.
export function alternateDigitCandidate(normalizedPhone: string): string | null {
  if (normalizedPhone.length === 13 && normalizedPhone[4] === '9') {
    return normalizedPhone.slice(0, 4) + normalizedPhone.slice(5)
  }
  return null
}
