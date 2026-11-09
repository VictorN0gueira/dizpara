import { describe, expect, it } from 'vitest'
import { safeFileLabel, safeHttpUrl } from './safeUrl'

// Dado do tenant que vira href/src/nome na tela. O caso que importa: `javascript:` em href executa com o CSP atual
// (`script-src 'unsafe-inline'`) e o React 18 não o bloqueia.

describe('safeHttpUrl', () => {
  it('aceita http e https e devolve a URL normalizada', () => {
    expect(safeHttpUrl('https://cdn.exemplo.com.br/a.png?x=1')).toBe('https://cdn.exemplo.com.br/a.png?x=1')
    expect(safeHttpUrl('http://exemplo.com/a b.png')).toBe('http://exemplo.com/a%20b.png')
    expect(safeHttpUrl('  HTTPS://Exemplo.com/x  ')).toBe('https://exemplo.com/x')
  })

  it('recusa javascript: em qualquer disfarce', () => {
    const casos = [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      '  javascript:alert(1)',
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      '\u0000javascript:alert(1)',
      'javascript://exemplo.com/%0aalert(1)',
    ]
    for (const caso of casos) expect(safeHttpUrl(caso), JSON.stringify(caso)).toBeNull()
  })

  it('recusa data:, vbscript:, file:, blob:, ftp: e esquema desconhecido', () => {
    for (const caso of ['data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)', 'file:///etc/passwd', 'blob:https://x/uuid', 'ftp://x/a.png', 'foo:bar']) {
      expect(safeHttpUrl(caso), caso).toBeNull()
    }
  })

  it('recusa vazio, só espaços, texto solto, caminho relativo e valores que não são texto', () => {
    for (const caso of ['', '   ', 'arquivo.png', '/storage/v1/a.png', '//exemplo.com/a.png', 'http://', null, undefined]) {
      expect(safeHttpUrl(caso as string | null | undefined), String(caso)).toBeNull()
    }
    expect(safeHttpUrl(123 as unknown as string)).toBeNull()
    expect(safeHttpUrl({} as unknown as string)).toBeNull()
  })
})

describe('safeFileLabel', () => {
  it('usa o último trecho do caminho, sem query nem fragmento, decodificado', () => {
    expect(safeFileLabel('https://cdn.exemplo.com.br/dir/foto%20bonita.png?x=1#y')).toBe('foto bonita.png')
  })

  it('nunca lança com % malformado: mostra como veio', () => {
    expect(() => safeFileLabel('https://cdn.exemplo.com.br/%E0%A4%A.png')).not.toThrow()
    expect(safeFileLabel('https://cdn.exemplo.com.br/%E0%A4%A.png')).toBe('%E0%A4%A.png')
  })

  it('remove controle bidirecional (RLO esconde a extensão real)', () => {
    const rlo = String.fromCharCode(0x202e)
    const lro = String.fromCharCode(0x202d)
    const rotulo = safeFileLabel(`https://cdn.exemplo.com.br/foto${rlo}gpj.exe`)
    expect(rotulo).toBe('fotogpj.exe')
    expect(safeFileLabel(`https://cdn.exemplo.com.br/${lro}a.png`)).toBe('a.png')
  })

  it('cai em "arquivo" quando não há nome, e limita a 80 caracteres', () => {
    expect(safeFileLabel('https://cdn.exemplo.com.br/')).toBe('arquivo')
    expect(safeFileLabel(null)).toBe('arquivo')
    expect(safeFileLabel('')).toBe('arquivo')
    expect(safeFileLabel(`https://cdn.exemplo.com.br/${'a'.repeat(300)}.png`)).toHaveLength(80)
  })

  it('aceita texto que não é URL (a tela pode receber lixo do banco)', () => {
    expect(safeFileLabel('javascript:alert(1)')).toBe('alert(1)')
  })
})
