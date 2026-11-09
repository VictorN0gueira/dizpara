// Trava de registro (lição do CLAUDE.md sobre `media_url`/`website` em `href`, 2026-11-09): o React 18 NÃO bloqueia `javascript:` em
// `href` e o CSP do site tem `script-src 'unsafe-inline'`, então um campo que membro, lead ou visitante grava só pode virar link ou
// redirecionamento depois de passar por um helper de esquema (safeUrl.ts). Foi o segundo caso da mesma classe (`media_url`, depois
// `leads.website`) e só a convenção protegia: este teste lê o `src/` como TEXTO e quebra se um destino de navegação ler um campo de
// tenant sem helper.
//
// Destinos que olha: `href={...}`, `to={...}` (Link/Navigate), `src={...}` (iframe, img), `href: ...` em objeto (o `contactRows` do
// LeadDetailModal só renderiza depois), `window.open(...)` e `location.href = ...`/`location.assign(...)`/`location.replace(...)`.
// Origem que reconhece: acesso direto (`lead.website`) e alias cru no mesmo arquivo (`const url = campaign.media_url!` ... `href={url}`,
// o bug original do CampaignDetail). O helper só vale se for a RAIZ do valor: `safeHttpUrl(x) ?? x` continua flagrado, porque o campo
// cru aparece fora da chamada ("pin por presença enfraquece sozinho").
// Também rastreia desestruturação (`const { website } = lead`, `const { website: site } = lead`).
// O que NÃO enxerga: valor que chega por prop de componente ou por função própria, `lead['website']`, alias de várias linhas, nomes fora de
// TENANT_URL_FIELDS e HTML montado em string (`<a href="${...}">` em `.ts`, como o campaignTemplateRender: ali a proteção é o CHECK do
// banco e a validação ao salvar). A regra de ouro segue sendo "o valor vira variável SÓ depois do helper"
// (`const websiteHref = safeHttpUrl(lead.website)`).

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = resolve(__dirname, '../..')

// Campos que um membro, lead ou visitante grava e que o app já usou (ou pode usar) como link.
const TENANT_URL_FIELDS = [
  'website', 'media_url', 'mediaUrl', 'cta_url', 'ctaUrl', 'source_url', 'sourceUrl',
  'facebook_url', 'instagram_url', 'linkedin_url', 'whatsapp_link', 'redirect_url', 'redirectUrl',
]
const FIELD_ACCESS = new RegExp('\\.(' + TENANT_URL_FIELDS.join('|') + ')\\b')
const HELPER_CALL = /\b(?:safeHttpUrl|safeSocialHref|normalizeWebsiteInput|safeInternalPath)\s*\(/y

// Atributo JSX: o conteúdo de `{...}` é lido por contagem de chaves (aguenta objeto e template literal dentro do valor).
const ATTR_OPEN = /\b(?:href|to|src)=\{/g
// Cada padrão captura (grupo 1) a expressão que decide para onde o navegador vai. Aceita um nível de `${...}` em template literal.
const SINK_PATTERNS: RegExp[] = [
  /\bhref:\s*((?:[^{},\n]|\$\{[^}]*\})+)/g,
  /\bwindow\.open\(\s*((?:[^(),]|\([^)]*\))+)/g,
  /\blocation\.(?:assign|replace)\(\s*((?:[^()]|\([^)]*\))+)\)/g,
  /\blocation\.href\s*=\s*([^;\n]+)/g,
]

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')
}

/** Tira da expressão toda chamada de helper de esquema (com os parênteses balanceados): o que sobra é o que NÃO foi validado. */
function withoutHelperCalls(expr: string): string {
  let out = ''
  let i = 0
  while (i < expr.length) {
    HELPER_CALL.lastIndex = i
    const m = HELPER_CALL.exec(expr)
    if (!m) {
      out += expr[i]
      i += 1
      continue
    }
    let depth = 1
    let j = i + m[0].length
    while (j < expr.length && depth > 0) {
      if (expr[j] === '(') depth += 1
      else if (expr[j] === ')') depth -= 1
      j += 1
    }
    out += ' '
    i = j
  }
  return out
}

/** Conteúdo de `{...}` a partir do índice da chave que abre, com as chaves balanceadas. `null` se a chave nunca fecha. */
function balancedBraces(source: string, open: number): string | null {
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, i)
    }
  }
  return null
}

/** Expressões de destino de navegação do arquivo, nas formas listadas no cabeçalho. */
function sinkExpressions(source: string): string[] {
  const limpo = stripComments(source)
  const emAtributo = [...limpo.matchAll(ATTR_OPEN)].map((m) => {
    const conteudo = balancedBraces(limpo, m.index + m[0].length - 1)
    // Atributo que o leitor não consegue fechar nunca é ignorado em silêncio: o teste quebra e alguém olha.
    if (conteudo === null) throw new Error(`atributo ${m[0]} sem chave de fechamento: ${limpo.slice(m.index, m.index + 80)}`)
    return conteudo.trim()
  })
  return [...emAtributo, ...SINK_PATTERNS.flatMap((padrao) => [...limpo.matchAll(padrao)].map((m) => m[1].trim()))]
}

/** Nomes que guardam o valor CRU de um campo de tenant (`const url = campaign.media_url!`), a forma do bug original do CampaignDetail. */
function taintedNames(source: string): string[] {
  const names = new Set<string>()
  for (const m of stripComments(source).matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*([^\n;]+)/g)) {
    if (FIELD_ACCESS.test(withoutHelperCalls(m[2]))) names.add(m[1])
  }
  // Desestruturação: `const { website } = lead` e `const { website: site } = lead` (com valor padrão opcional) guardam o campo cru.
  for (const m of stripComments(source).matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
    for (const parte of m[1].split(',')) {
      const [campo, local] = parte.split(':').map((x) => x.replace(/\s*=.*$/, '').trim())
      if (campo && TENANT_URL_FIELDS.includes(campo)) names.add(local || campo)
    }
  }
  return [...names]
}

/** Destinos de navegação que leem um campo de tenant (direto ou por um alias cru) fora de um helper de esquema. */
function findUnsafeSinks(source: string): string[] {
  const aliases = taintedNames(source).map((n) => new RegExp('(?<![\\w$.])' + n + '(?![\\w$])'))
  return sinkExpressions(source).filter((expr) => {
    const cru = withoutHelperCalls(expr)
    return FIELD_ACCESS.test(cru) || aliases.some((alias) => alias.test(cru))
  })
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === '__tests__') continue
      out.push(...sourceFiles(full))
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith('.d.ts')) {
      out.push(full)
    }
  }
  return out
}

describe('detector de destino inseguro (prova que a trava consegue falhar)', () => {
  it('pega o padrão que virou o XSS de `leads.website` e de `media_url`', () => {
    const casos = [
      '<a href={lead.website} target="_blank" rel="noopener noreferrer">',
      '<a href={lead.website!}>',
      '<a href={campaign.media_url}>Baixar</a>',
      '<a href={o.website.startsWith("http") ? o.website : `https://${o.website}`}>',
      '<a href={`${c.media_url}`}>',
      '<a href={template?.cta_url}>',
      '<a\n  href={post.sourceUrl}\n  target="_blank"\n>',
      // forma de objeto: o LeadDetailModal guardava o site assim e só depois renderizava `href={r.href}`
      "if (lead.website) contactRows.push({ icon: <Globe />, value: lead.website, href: lead.website })",
      // alias cru: o CampaignDetail fazia `const url = campaign.media_url!` e depois `href={url}`
      'const url = campaign.media_url!\nreturn <a href={url} download>Baixar</a>',
      'let site = lead.website\n<a href={site}>site</a>',
    ]
    for (const caso of casos) expect(findUnsafeSinks(caso), caso).toHaveLength(1)
  })

  it('pega o helper usado só "por presença": o campo cru ainda aparece fora da chamada', () => {
    const casos = [
      '<a href={safeHttpUrl(lead.website) ?? lead.website}>',
      '<a href={safeHttpUrl(lead.website) || `https://${lead.website}`}>',
      'const site = safeHttpUrl(lead.website) ?? lead.website\n<a href={site}>site</a>',
      '<a href={cond ? safeHttpUrl(a.website) : b.website}>',
    ]
    for (const caso of casos) expect(findUnsafeSinks(caso), caso).toHaveLength(1)
  })

  it('pega campo cru dentro de chaves aninhadas e valor guardado por desestruturação', () => {
    const casos = [
      '<a href={fn({ u: lead.website })}>',
      '<a href={cond ? { a: 1 }.a : `${lead.website}`}>',
      'const { website } = lead\n<a href={website}>site</a>',
      'const { website: site } = lead\n<a href={site}>site</a>',
      'const { media_url = "" } = campaign\n<a href={media_url}>Baixar</a>',
    ]
    for (const caso of casos) expect(findUnsafeSinks(caso), caso).toHaveLength(1)
  })

  it('não acusa desestruturação de campo que não é de tenant, nem alias de campo seguro', () => {
    expect(findUnsafeSinks('const { name, email } = lead\n<a href={name}>x</a>')).toHaveLength(0)
    expect(findUnsafeSinks('const { website } = lead\nconst href = safeHttpUrl(website)\n<a href={href}>x</a>')).toHaveLength(0)
  })

  it('atributo sem chave de fechamento quebra o teste em vez de ser ignorado em silêncio', () => {
    expect(() => findUnsafeSinks('<a href={lead.website')).toThrow(/sem chave de fechamento/)
  })

  it('pega os outros destinos de navegação: Link/Navigate, iframe, window.open e location', () => {
    const casos = [
      '<Link to={lead.website}>ir</Link>',
      '<Navigate to={form.cta_url} replace />',
      '<iframe src={form.website} />',
      "window.open(lead.website, '_blank', 'noopener')",
      'window.location.href = campaign.media_url',
      'location.assign(template.cta_url)',
      'window.location.replace(post.sourceUrl)',
    ]
    for (const caso of casos) expect(findUnsafeSinks(caso), caso).toHaveLength(1)
  })

  it('aceita o que já passou por um helper de esquema, ou não lê campo de tenant', () => {
    const casos = [
      '<a href={safeHttpUrl(lead.website) ?? undefined}>',
      '<a href={normalizeWebsiteInput(o.website) ?? undefined}>',
      '<a href={safeSocialHref(lead.facebook_url)}>',
      '<a href={websiteHref}>',
      '<a href="https://dizpara.com">',
      '<a href={`/f/${slug}`}>',
      '<a href={`mailto:${lead.email}`}>',
      "contactRows.push({ value: lead.website, href: safeHttpUrl(lead.website) ?? undefined })",
      'contactRows.push({ href: `tel:${lead.phone}`, waHref: `https://wa.me/${toWaNumber(lead.phone)}` })',
      // alias que já passou pelo helper, e `url` de outra origem (não vem de campo de tenant)
      'const safe = safeHttpUrl(campaign.media_url)\n<a href={safe}>Baixar</a>',
      'const url = new URL(window.location.href)\n<a href={url.href}>aqui</a>',
      // helper aninhado e destinos que não leem campo de tenant
      '<img src={safeHttpUrl(c.media_url)!} />',
      "window.open(safeHttpUrl(lead.website)!, '_blank', 'noopener')",
      '<Link to={`/leads/${lead.id}`}>ver</Link>',
      'window.location.href = safeInternalPath(link) ?? "/"',
      '<iframe src={previewUrl} />',
    ]
    for (const caso of casos) expect(findUnsafeSinks(caso), caso).toHaveLength(0)
  })

  it('ignora comentário que só cita o padrão', () => {
    expect(findUnsafeSinks('// antes era <a href={lead.website}>\n/* href={lead.website} */\n<a href={websiteHref}>')).toHaveLength(0)
  })
})

describe('src/ não tem destino de navegação com campo de tenant sem validar o esquema', () => {
  const files = sourceFiles(SRC)

  // Timeout folgado: a leitura de centenas de arquivos passou de 5 s com a máquina ocupada (antivírus, vários builds em paralelo).
  it('varre o src/ de verdade (não passa por vazio), inclui .ts e o helper está em uso', () => {
    expect(files.length).toBeGreaterThan(200)
    expect(files.some((f) => f.endsWith('.ts'))).toBe(true)
    expect(files.some((f) => f.endsWith('.tsx'))).toBe(true)
    const usaHelper = files.some((f) => /\bsafeHttpUrl\(/.test(readFileSync(f, 'utf-8')))
    expect(usaHelper).toBe(true)
  }, 60_000)

  it('nenhum arquivo manda o navegador para um campo de tenant sem helper', () => {
    const achados: string[] = []
    for (const f of files) {
      for (const expr of findUnsafeSinks(readFileSync(f, 'utf-8'))) {
        achados.push(`${relative(SRC, f).replace(/\\/g, '/')}: ${expr}`)
      }
    }
    expect(achados, 'passe o valor por safeHttpUrl/normalizeWebsiteInput/safeSocialHref/safeInternalPath (src/shared/lib/safeUrl.ts)').toEqual([])
  }, 60_000)
})
