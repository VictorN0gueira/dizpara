import { extractText, getDocumentProxy } from 'npm:unpdf'

export function extractFileExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.')
  if (idx === -1) return ''
  return fileName.slice(idx + 1).toLowerCase()
}

export async function extractTextFromFile(bytes: Uint8Array, extension: string): Promise<string> {
  if (extension === 'txt' || extension === 'md') {
    return new TextDecoder('utf-8').decode(bytes)
  }
  if (extension === 'pdf') {
    const pdf = await getDocumentProxy(bytes)
    const { text } = await extractText(pdf, { mergePages: true })
    return text
  }
  throw new Error(`Tipo de arquivo não suportado: .${extension}`)
}
