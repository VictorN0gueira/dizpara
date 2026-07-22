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
// ~55ms/caractere (≈ digitação humana casual), piso 1,5s, teto 8s, jitter ±20%.
export function composingDelayMs(text: string | null | undefined): number {
  const len = (text ?? '').length
  const base = Math.min(8000, Math.max(1500, Math.round(len * 55)))
  const jitter = Math.round(base * (Math.random() * 0.4 - 0.2)) // ±20%
  return Math.max(1000, base + jitter)
}
