// Mapa de extensão → mimetype, usado ao enviar documento via Evolution API (sendMedia).
export const MIME_MAP: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  gif: 'image/gif', webp: 'image/webp',
  mp4: 'video/mp4', mov: 'video/quicktime',
}

// Delay de "digitando..." antes de enviar (o delay é "presence time before sending message"
// na Evolution API). Um delay fixo curto (1s) parece robô; escalar por caractere + jitter
// imita uma pessoa digitando — humanização anti-ban.
// ~55ms/caractere (≈ digitação humana casual) por padrão, piso 1,5s, teto 8s, jitter ±20%.
// `msPerChar` é injetável (default 55, idêntico ao comportamento de sempre) —
// send-whatsapp passa chipPersona(instanceId).typingMsPerChar (Fase 6.3 do
// plano Anti-ban v3) pra cada chip "digitar" numa velocidade ligeiramente
// diferente, em vez de todo chip da plataforma ter a mesma cadência exata.
export function composingDelayMs(text: string | null | undefined, msPerChar = 55): number {
  const len = (text ?? '').length
  const base = Math.min(8000, Math.max(1500, Math.round(len * msPerChar)))
  const jitter = Math.round(base * (Math.random() * 0.4 - 0.2)) // ±20%
  return Math.max(1000, base + jitter)
}
