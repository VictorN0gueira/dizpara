import { describe, expect, it } from 'vitest'
import { normalizeWebsiteInput, safeFileLabel, safeHttpUrl, safeInternalPath } from './safeUrl'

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

  it('recusa credenciais embutidas: o texto mostra um domínio e o link leva a outro', () => {
    for (const caso of ['https://paypal.com@evil.com', 'https://user:pass@exemplo.com/a.png', 'http://user@exemplo.com', 'https://:senha@exemplo.com']) {
      expect(safeHttpUrl(caso), caso).toBeNull()
    }
    // `@` fora da parte de autoridade é legítimo (caminho e query)
    expect(safeHttpUrl('https://exemplo.com/@usuario?e=a@b.com')).toBe('https://exemplo.com/@usuario?e=a@b.com')
  })

  it('recusa vazio, só espaços, texto solto, caminho relativo e valores que não são texto', () => {
    for (const caso of ['', '   ', 'arquivo.png', '/storage/v1/a.png', '//exemplo.com/a.png', 'http://', null, undefined]) {
      expect(safeHttpUrl(caso as string | null | undefined), String(caso)).toBeNull()
    }
    expect(safeHttpUrl(123 as unknown as string)).toBeNull()
    expect(safeHttpUrl({} as unknown as string)).toBeNull()
  })
})

// O que o formulário e a importação gravam em `leads.website`. A migration 633 recusa no banco tudo que não começa com http(s)://.
describe('normalizeWebsiteInput', () => {
  it('mantém como veio o que já começa com http(s), cortando só as pontas', () => {
    expect(normalizeWebsiteInput('https://loja.com.br/contato')).toBe('https://loja.com.br/contato')
    expect(normalizeWebsiteInput('  HTTP://Loja.com.br  ')).toBe('HTTP://Loja.com.br')
  })

  it('assume https quando falta o esquema (o que uma planilha costuma trazer)', () => {
    expect(normalizeWebsiteInput('www.loja.com.br')).toBe('https://www.loja.com.br')
    expect(normalizeWebsiteInput('loja.com.br/contato?x=1')).toBe('https://loja.com.br/contato?x=1')
    expect(normalizeWebsiteInput('loja.com.br:8080/x')).toBe('https://loja.com.br:8080/x')
    expect(normalizeWebsiteInput('//loja.com.br')).toBe('https://loja.com.br')
  })

  it('recusa javascript:, data:, vbscript:, file:, ftp: e controle escondido: nada disso pode chegar ao banco', () => {
    const casos = [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      ' javascript:alert(1)',
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      '\u0000javascript:alert(1)',
      'javascript://loja.com.br/%0aalert(1)',
      'data:text/html,<b>x</b>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'ftp://loja.com.br/a',
      'mailto:a@b.com',
      // credenciais embutidas (e-mail digitado no campo de site vira `https://user@host`)
      'https://user:pass@loja.com.br',
      'user@loja.com.br',
      'https://paypal.com@evil.com',
    ]
    for (const caso of casos) expect(normalizeWebsiteInput(caso), JSON.stringify(caso)).toBeNull()
  })

  it('aceita endereços comuns sem esquema: IDN, caminho com @, porta e subdomínios', () => {
    expect(normalizeWebsiteInput('açaí.com.br')).toBe('https://açaí.com.br')
    expect(normalizeWebsiteInput('instagram.com/@loja')).toBe('https://instagram.com/@loja')
    expect(normalizeWebsiteInput('sub.dominio.co.uk/a')).toBe('https://sub.dominio.co.uk/a')
    expect(normalizeWebsiteInput('loja.com.br:8080')).toBe('https://loja.com.br:8080')
  })

  it('recusa lixo de planilha que não parece endereço (o parser o converteria em host válido)', () => {
    // `0` vira o IP 0.0.0.0, `n/a` vira o host `n`, `4.5` vira o IP 4.0.0.5: nenhum é um site
    for (const caso of ['n/a', 'N/A', '-', '0', 'nao', 'null', 'sem site', '@loja', 'loja', '4.5', '1.2.3.4', '.com', 'loja.', '--']) {
      expect(normalizeWebsiteInput(caso), caso).toBeNull()
    }
  })

  it('devolve null para vazio, espaço, host inválido e valor que não é texto', () => {
    for (const caso of ['', '   ', 'www.loja com', 'http://', null, undefined]) {
      expect(normalizeWebsiteInput(caso as string | null | undefined), String(caso)).toBeNull()
    }
    expect(normalizeWebsiteInput(123 as unknown as string)).toBeNull()
  })

  it('tudo que devolve começa com http(s):// e passa em safeHttpUrl (é o que o CHECK do banco e a tela exigem)', () => {
    for (const caso of ['www.loja.com.br', 'https://loja.com.br', '//loja.com.br', 'loja.com.br:8080', ' HTTPS://X.com/a ']) {
      const v = normalizeWebsiteInput(caso)
      expect(v, caso).toMatch(/^https?:\/\//i)
      expect(safeHttpUrl(v), caso).not.toBeNull()
    }
  })
})

describe('safeInternalPath', () => {
  it('aceita caminho interno com uma barra só, com query e fragmento', () => {
    for (const caso of ['/', '/billing', '/campaigns/abc?tab=1#fim', '/api?x=http://a.com']) expect(safeInternalPath(caso), caso).toBe(caso)
  })

  it('recusa redirecionamento aberto: //host, /\\host, controle escondido e qualquer coisa que não comece com /', () => {
    const casos = ['//evil.com', '//evil.com/x', '/\\evil.com', '/\\/evil.com', '/\t/evil.com', '/\n/evil.com', '/\u0000/evil.com', 'evil.com', 'https://evil.com', 'javascript:alert(1)', '', ' /billing']
    for (const caso of casos) expect(safeInternalPath(caso), JSON.stringify(caso)).toBeNull()
  })

  it('devolve null para null, undefined e valor que não é texto', () => {
    expect(safeInternalPath(null)).toBeNull()
    expect(safeInternalPath(undefined)).toBeNull()
    expect(safeInternalPath(123 as unknown as string)).toBeNull()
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
