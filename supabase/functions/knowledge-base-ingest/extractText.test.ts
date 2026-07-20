import { assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { extractFileExtension, extractTextFromFile } from './extractText.ts'

Deno.test('extractFileExtension - extrai extensão em minúsculas', () => {
  assertEquals(extractFileExtension('manual.PDF'), 'pdf')
  assertEquals(extractFileExtension('faq.txt'), 'txt')
  assertEquals(extractFileExtension('README.md'), 'md')
})

Deno.test('extractFileExtension - sem extensão retorna string vazia', () => {
  assertEquals(extractFileExtension('semextensao'), '')
})

Deno.test('extractTextFromFile - .txt decodifica UTF-8 direto', async () => {
  const bytes = new TextEncoder().encode('Olá, mundo!')
  const text = await extractTextFromFile(bytes, 'txt')
  assertEquals(text, 'Olá, mundo!')
})

Deno.test('extractTextFromFile - .md decodifica UTF-8 direto', async () => {
  const bytes = new TextEncoder().encode('# Título\n\nConteúdo.')
  const text = await extractTextFromFile(bytes, 'md')
  assertEquals(text, '# Título\n\nConteúdo.')
})

Deno.test('extractTextFromFile - extensão desconhecida lança erro', async () => {
  await assertRejects(
    () => extractTextFromFile(new Uint8Array(), 'docx'),
    Error,
    'Tipo de arquivo não suportado: .docx',
  )
})
