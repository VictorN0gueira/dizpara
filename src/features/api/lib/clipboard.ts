/**
 * Copia texto para a área de transferência. Devolve false (nunca lança) quando o
 * navegador bloqueia -- o chamador mostra um aviso. Fallback com `execCommand`
 * pra contextos sem Clipboard API (HTTP, iframes, navegadores antigos).
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // cai no fallback abaixo
  }
  return legacyCopy(text)
}

function legacyCopy(text: string): boolean {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  // Dentro do diálogo aberto (se houver): o trap de foco do Radix devolveria o foco ao
  // diálogo assim que o textarea o recebesse, e o execCommand copiaria vazio.
  const host = document.activeElement?.closest('[role="dialog"]') ?? document.body
  host.appendChild(area)
  area.select()
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    host.removeChild(area)
  }
}
