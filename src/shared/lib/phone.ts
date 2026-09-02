// Números de telefone no banco vêm em formato local (DDD + número, sem +55) —
// links wa.me exigem o código do país, senão o WhatsApp interpreta os
// primeiros dígitos como DDI errado (ex.: 81987348633 vira "+81 987-34-8633").
function normalizeDigits(phone: string): string {
  const d = phone.replace(/\D/g, '')
  if (d.startsWith('0055') && d.length >= 14) return d.slice(4)
  if (d.startsWith('55') && d.length >= 12) return d.slice(2)
  return d
}

// 11 dígitos locais (DDD + 9XXXXXXXX) = celular brasileiro válido pra WhatsApp.
export function isBrazilianMobile(phone: string): boolean {
  return normalizeDigits(phone).length === 11
}

// Sempre prefixa 55 quando ainda não tem — nunca deixa o número "cru" ir pro wa.me.
export function toWaNumber(phone: string): string {
  const d = phone.replace(/\D/g, '')
  if (d.startsWith('55') && d.length >= 12) return d
  if (d.startsWith('0055') && d.length >= 14) return d.slice(2)
  return '55' + d
}
