// Fase 21.3/21.4 da auditoria completa (SEO/indexação e link-sharing).
//
// O app é uma SPA client-side pura (Vite/React, sem SSR) — todo request serve
// o MESMO dist/index.html, então crawlers que não rodam JS (Facebook,
// WhatsApp, LinkedIn, Slack — e o próprio Googlebot em parte dos casos) sempre
// viam o card genérico da landing, mesmo compartilhando um post do blog.
// E o sitemap.xml era um arquivo estático em public/ com lastmod congelado
// em 2026-06-18, 2 slugs de post que não existem mais e 3 rotas (/status,
// /parceiros, /afiliados) que nunca existiram no App.tsx.
//
// Este script roda como `postbuild` (depois do `vite build`, que já copiou
// public/ pra dist/): pra cada rota estática e cada post do blog, escreve
// dist/<rota>/index.html — uma cópia do index.html de produção com <title>,
// meta description, canonical, Open Graph e Twitter Card trocados pro
// conteúdo daquela página específica, mantendo os mesmos <script>/<link>
// de asset (o React monta em cima normalmente pra usuários reais). O
// nginx.conf já serve isso de graça via `try_files $uri $uri/ /index.html`
// — sem precisar de nenhuma mudança de infra.
//
// Os posts do blog vêm direto do banco (blog_posts) via fetchPublishedPosts()
// abaixo — mesma fonte que o frontend usa (src/features/legal/Blog.tsx). Até
// a Task 4 do CMS de blog (2026-09-03) este script tinha um array `BLOG_POSTS`
// hardcoded e duplicado à mão do array estático que existia em Blog.tsx; os
// dois foram removidos juntos (achado registrado: posts só no banco não
// geravam snapshot nem entravam no sitemap — corrigido aqui).

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, execSync } from 'node:child_process'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DIST = join(__dirname, '..', 'dist')
const SITE = 'https://dizpara.com'
const TODAY = new Date().toISOString().slice(0, 10)

const PREVIEW_PORT = 4321
const CONTENT_WAIT_TIMEOUT_MS = 15_000
const MIN_CONTENT_LENGTH = 300

// Rotas estáticas reais (conferidas contra src/App.tsx — remove /status,
// /parceiros, /afiliados, que o Changelog/sitemap antigo anunciavam sem
// nunca ter existido).
const STATIC_ROUTES = [
  { path: '/', priority: '1.0', changefreq: 'weekly' },
  { path: '/blog', priority: '0.9', changefreq: 'weekly' },
  { path: '/ajuda', priority: '0.9', changefreq: 'monthly' },
  { path: '/sobre', priority: '0.7', changefreq: 'monthly' },
  { path: '/changelog', priority: '0.7', changefreq: 'weekly' },
  { path: '/termos', priority: '0.4', changefreq: 'yearly' },
  { path: '/privacidade', priority: '0.4', changefreq: 'yearly' },
  { path: '/lgpd', priority: '0.4', changefreq: 'yearly' },
]

// Slug válido: apenas letras minúsculas, números e hífens (sem
// traversal/injection) — mesmo padrão de submit-capture-form/track-form-event.
// Necessário porque slug do banco vira caminho de arquivo em writePage() logo
// abaixo, e blog_posts não tem CHECK de formato na coluna (CRUD admin direto,
// RLS é a única defesa — migration 465).
function isValidSlug(slug) {
  return typeof slug === 'string' && /^[a-z0-9-]{1,80}$/.test(slug)
}

// Posts do blog vêm do banco (blog_posts) — busca via REST público no
// momento do build, mesma URL que o frontend usa. Antes disso era um array
// hardcoded duplicado à mão do array de Blog.tsx, que já foi removido
// (achado registrado: posts só no banco não geravam snapshot nem entravam
// no sitemap — corrigido aqui).
async function fetchPublishedPosts() {
  const supabaseUrl = process.env.VITE_SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY
  if (!supabaseUrl || !anonKey) {
    console.warn('[generate-seo] VITE_SUPABASE_URL/VITE_SUPABASE_ANON_KEY ausentes — sitemap/snapshots de blog ficam vazios')
    return []
  }
  const url = `${supabaseUrl}/rest/v1/blog_posts?published=eq.true&order=date.desc&select=slug,title,excerpt,date,cover_image_url`
  try {
    const res = await fetch(url, {
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      console.warn(`[generate-seo] fetch de blog_posts falhou (${res.status}) — sitemap/snapshots de blog ficam vazios`)
      return []
    }
    const rows = await res.json()
    const valid = rows.filter(r => {
      if (isValidSlug(r.slug)) return true
      console.warn(`[generate-seo] post com slug inválido ignorado: ${JSON.stringify(r.slug)}`)
      return false
    })
    return valid.map(r => ({
      slug: r.slug,
      title: r.title,
      excerpt: r.excerpt,
      date: r.date,
      image: r.cover_image_url || undefined,
    }))
  } catch (e) {
    console.warn('[generate-seo] erro ao buscar blog_posts:', e instanceof Error ? e.message : String(e))
    return []
  }
}

function escapeXml(s) {
  return s.replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]))
}

async function waitForPreviewServer(url, maxAttempts = 30) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) })
      if (res.ok || res.status === 404) return true
    } catch { /* ainda subindo */ }
    await new Promise(r => setTimeout(r, 500))
  }
  return false
}

async function prerenderRoute(browser, baseUrl, routePath) {
  const page = await browser.newPage()
  try {
    // 'domcontentloaded' (usado antes) causou um bug real: em rotas com chunk
    // JS grande e sem <Suspense> local (ex.: /ajuda, ~67KB), o build ainda
    // capturava o innerText do #root ANTES do lazy import terminar de
    // carregar/executar — a checagem de tamanho de texto passava com
    // conteúdo de OUTRA página. 'networkidle' espera o carregamento
    // assíncrono do bundle terminar antes de sequer tentar medir o conteúdo.
    await page.goto(`${baseUrl}${routePath}`, { waitUntil: 'networkidle', timeout: 20_000 })
    await page.waitForFunction(
      (minLen) => (document.getElementById('root')?.innerText?.length ?? 0) > minLen,
      MIN_CONTENT_LENGTH,
      { timeout: CONTENT_WAIT_TIMEOUT_MS },
    )
    return await page.evaluate(() => document.getElementById('root').innerHTML)
  } catch (e) {
    console.warn(`[generate-seo] pré-renderização de ${routePath} não completou a tempo (${e instanceof Error ? e.message : String(e)}) — mantendo só o meta tag swap pra essa rota.`)
    return null
  } finally {
    await page.close()
  }
}

// Não usa regex simples "casa até o </div> logo antes de <script>" — o
// index.html real tem um comentário HTML (~950 chars, o watchdog do achado
// 17.3 do Ultimate Code Review) ENTRE o fechamento do #root e o primeiro
// <script> seguinte, o que quebra silenciosamente esse tipo de regex (nunca
// casa, replace() vira no-op, e o build "funciona" sem erro nenhum enquanto
// não injeta nada — só percebido comparando tamanho de arquivo antes/depois).
// Em vez disso, varre profundidade de <div>/</div> a partir de "root" pra
// achar o </div> que realmente fecha ele, não importa o que vier depois.
function injectRenderedContent(html, rootInnerHtml) {
  const openTag = '<div id="root">'
  const startIdx = html.indexOf(openTag)
  if (startIdx === -1) return html // marcador não encontrado — devolve sem mudar

  const contentStart = startIdx + openTag.length
  let depth = 1
  let pos = contentStart
  let closeTagStart = -1
  while (pos < html.length) {
    const nextOpen = html.indexOf('<div', pos)
    const nextClose = html.indexOf('</div>', pos)
    if (nextClose === -1) break
    if (nextOpen !== -1 && nextOpen < nextClose) {
      depth++
      pos = nextOpen + 4
    } else {
      depth--
      if (depth === 0) {
        closeTagStart = nextClose
        break
      }
      pos = nextClose + 6
    }
  }
  if (closeTagStart === -1) return html // não achou o fechamento correspondente — devolve sem mudar

  return html.slice(0, contentStart) + rootInnerHtml + html.slice(closeTagStart)
}

function routeToFilePath(routePath) {
  if (routePath === '/') return join(DIST, 'index.html')
  const trimmed = routePath.replace(/^\//, '').replace(/\/$/, '')
  return join(DIST, trimmed, 'index.html')
}

// Falha aqui (browser não abre, dependência de sistema faltando, timeout por
// rota, etc.) NUNCA pode derrubar o build inteiro — só desativa a
// pré-renderização de conteúdo, deixando as páginas com o comportamento já
// existente (só meta tags trocadas, sem o corpo real). Ver docs/superpowers/
// specs/2026-09-08-prerenderizacao-seo-design.md pro raciocínio completo.
function killPreviewProcessTree(previewProcess) {
  if (!previewProcess || previewProcess.pid == null || previewProcess.killed) return
  if (process.platform === 'win32') {
    // /T mata a árvore inteira (não só o PID de topo); /F força. Sem isso, o
    // processo real do vite (filho de um filho, via cmd/npx) sobrevive.
    try {
      execSync(`taskkill /pid ${previewProcess.pid} /T /F`, { stdio: 'ignore' })
    } catch {
      // já pode ter saído sozinho — não é fatal.
    }
  } else {
    // PID negativo = sinal pro GRUPO de processos inteiro (só funciona porque
    // spawn() foi chamado com detached:true, que torna previewProcess.pid o
    // líder desse grupo).
    try {
      process.kill(-previewProcess.pid, 'SIGKILL')
    } catch {
      // já pode ter saído sozinho — não é fatal.
    }
  }
}

async function prerenderAll(blogPosts) {
  let chromium
  try {
    ;({ chromium } = await import('playwright'))
  } catch {
    console.warn('[generate-seo] playwright não instalado — pulando pré-renderização de conteúdo (só meta tags ficam atualizadas).')
    return
  }

  let previewProcess
  try {
    previewProcess = spawn('npx', ['vite', 'preview', '--port', String(PREVIEW_PORT), '--strictPort'], {
      cwd: join(__dirname, '..'),
      stdio: 'pipe',
      shell: true, // no Windows, "npx" é um .cmd — sem shell:true, spawn() falha com ENOENT
      // detached:true no POSIX faz o processo retornado (o "sh -c npx ...") virar
      // líder de um grupo de processos novo, e o vite/node real que ele spawna por
      // baixo herda esse mesmo grupo — sem isso, `previewProcess.kill()` mata só o
      // topo (sh/npx) e o vite preview real (processo neto) fica órfão. Confirmado
      // ao vivo em produção (Docker/Linux, build com --network host): um
      // `node .../vite.js preview` ficou 16+ minutos ouvindo na porta 4321 do HOST
      // depois do log de sucesso, travando o `RUN pnpm build` do Docker
      // indefinidamente (os streams `stdio: 'pipe'` do filho vivo mantinham o
      // event loop do script postbuild ocupado, então ele nunca retornava). No
      // Windows local o script em si RETORNAVA (o encadeamento de pipes se
      // rompe mais cedo ali), mas o processo órfão vazava do mesmo jeito —
      // confirmado via `netstat` achando o `vite preview` ainda vivo minutos
      // depois do build "terminado". `killPreviewProcessTree()` mata a árvore
      // inteira nos dois SOs, então corrige as duas plataformas de uma vez.
      detached: process.platform !== 'win32',
    })
    // spawn() reporta falha (ex.: ENOENT) via evento assíncrono, não via exceção
    // síncrona — sem esse listener, um erro aqui sobe como 'Unhandled error event'
    // e derruba o processo inteiro (Node mata o processo quando um EventEmitter
    // emite 'error' sem nenhum listener). waitForPreviewServer() abaixo já trata
    // "o servidor nunca respondeu" via timeout de tentativas, então só logar aqui é suficiente.
    previewProcess.on('error', (e) => {
      console.warn(`[generate-seo] falha ao iniciar vite preview: ${e.message}`)
    })

    const baseUrl = `http://localhost:${PREVIEW_PORT}`
    const up = await waitForPreviewServer(`${baseUrl}/`)
    if (!up) {
      console.warn('[generate-seo] vite preview não subiu a tempo — pulando pré-renderização de conteúdo.')
      return
    }

    const browser = await chromium.launch()
    try {
      const routes = [
        ...STATIC_ROUTES.map(r => r.path),
        ...blogPosts.map(p => `/blog/${p.slug}/`),
      ]
      let ok = 0
      for (const routePath of routes) {
        const rootHtml = await prerenderRoute(browser, baseUrl, routePath)
        if (!rootHtml) continue
        const filePath = routeToFilePath(routePath)
        const current = readFileSync(filePath, 'utf-8')
        writeFileSync(filePath, injectRenderedContent(current, rootHtml))
        ok++
      }
      console.log(`[generate-seo] pré-renderização de conteúdo: ${ok}/${routes.length} rotas com sucesso.`)
    } finally {
      await browser.close()
    }
  } catch (e) {
    console.warn(`[generate-seo] pré-renderização de conteúdo falhou por completo (${e instanceof Error ? e.message : String(e)}) — build segue normalmente, só meta tags ficam atualizadas.`)
  } finally {
    killPreviewProcessTree(previewProcess)
  }
}

function buildSitemap(blogPosts) {
  const urls = [
    ...STATIC_ROUTES.map(r => ({ loc: `${SITE}${r.path}`, priority: r.priority, changefreq: r.changefreq })),
    // Barra final: cada post vira um diretório real em dist/blog/<slug>/
    // (writePage abaixo) — sem a barra, o nginx emite um redirect antes de
    // servir 200 (achado SEO: cadeia de redirect http:// atrás do Cloudflare).
    ...blogPosts.map(p => ({ loc: `${SITE}/blog/${p.slug}/`, priority: '0.8', changefreq: 'monthly' })),
  ]
  const body = urls.map(u => `  <url>
    <loc>${escapeXml(u.loc)}</loc>
    <lastmod>${TODAY}</lastmod>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`).join('\n')

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${body}
</urlset>
`
}

function replaceMeta(html, { title, description, path, image }) {
  const canonical = `${SITE}${path}`
  const img = image ?? `${SITE}/og-image.png`
  let out = html
  out = out.replace(/<title>.*?<\/title>/s, `<title>${escapeXml(title)}</title>`)
  out = out.replace(/<meta name="description" content=".*?" \/>/s, `<meta name="description" content="${escapeXml(description)}" />`)
  out = out.replace(/<link rel="canonical" href=".*?" \/>/s, `<link rel="canonical" href="${canonical}" />`)
  out = out.replace(/<meta property="og:title" content=".*?" \/>/s, `<meta property="og:title" content="${escapeXml(title)}" />`)
  out = out.replace(/<meta property="og:description" content=".*?" \/>/s, `<meta property="og:description" content="${escapeXml(description)}" />`)
  out = out.replace(/<meta property="og:url" content=".*?" \/>/s, `<meta property="og:url" content="${canonical}" />`)
  out = out.replace(/<meta property="og:image" content=".*?" \/>/s, `<meta property="og:image" content="${img}" />`)
  out = out.replace(/<meta property="og:image:secure_url" content=".*?" \/>/s, `<meta property="og:image:secure_url" content="${img}" />`)
  out = out.replace(/<meta name="twitter:title" content=".*?" \/>/s, `<meta name="twitter:title" content="${escapeXml(title)}" />`)
  out = out.replace(/<meta name="twitter:description" content=".*?" \/>/s, `<meta name="twitter:description" content="${escapeXml(description)}" />`)
  out = out.replace(/<meta name="twitter:image" content=".*?" \/>/s, `<meta name="twitter:image" content="${img}" />`)
  return out
}

function writePage(relPath, html) {
  const dir = join(DIST, relPath)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.html'), html)
}

async function main() {
  const baseHtml = readFileSync(join(DIST, 'index.html'), 'utf-8')

  // App shell: cópia do HTML pristino (ANTES de qualquer meta-tag swap ou
  // injeção de conteúdo pré-renderizado) — usada pelo nginx como fallback
  // de SPA (qualquer rota client-side sem arquivo físico, ex. /dashboard,
  // /leads) em vez de dist/index.html. Precisa ser um arquivo SEPARADO:
  // depois que a pré-renderização de conteúdo (mais abaixo) injeta o HTML
  // real da Landing dentro de dist/index.html, servir esse MESMO arquivo
  // como fallback genérico fazia QUALQUER rota autenticada mostrar a
  // Landing por um instante até o React montar por cima — bug real achado
  // em produção logo depois da pré-renderização de SEO entrar no ar
  // (2026-09-08, relatado pelo usuário: "recarrega e aparece a landing").
  writeFileSync(join(DIST, 'app-shell.html'), baseHtml)

  const blogPosts = await fetchPublishedPosts()

  // dist/blog/ já existe fisicamente por causa dos snapshots de post logo
  // abaixo (dist/blog/<slug>/index.html) — sem um index.html próprio aqui,
  // o nginx encontra um diretório real sem arquivo de índice e responde 403
  // em vez de cair no fallback da SPA (try_files $uri $uri/ /index.html).
  // Isso deixava a própria página de listagem /blog quebrada pra qualquer
  // navegação direta/fresca (crawler, link externo, refresh) desde sempre —
  // só não aparecia em navegação client-side dentro do app (React Router
  // nunca faz um request novo pro servidor). Achado real na verificação ao
  // vivo da Task 11 do CMS de blog (2026-09-03).
  const blogListingHtml = replaceMeta(baseHtml, {
    title: 'Blog — Prospecção B2B, Leads e WhatsApp Marketing',
    description: 'Artigos práticos sobre prospecção B2B, captura de leads do Google Maps, WhatsApp marketing, campanhas de e-mail e automação de vendas para PMEs brasileiras.',
    path: '/blog/',
  })
  writePage('blog', blogListingHtml)

  for (const post of blogPosts) {
    const html = replaceMeta(baseHtml, {
      title: `${post.title} — Blog DizPara`,
      description: post.excerpt,
      path: `/blog/${post.slug}/`,
      image: post.image,
    })
    writePage(join('blog', post.slug), html)
  }

  // Demais rotas estáticas (fora / e /blog, já tratadas acima): hoje não têm
  // meta tag própria (ficam com a do index.html base) — só garante que cada
  // uma tenha seu próprio arquivo, pronto pra receber conteúdo pré-renderizado
  // no passo seguinte.
  for (const route of STATIC_ROUTES) {
    if (route.path === '/' || route.path === '/blog') continue
    writePage(route.path.slice(1), baseHtml)
  }

  writeFileSync(join(DIST, 'sitemap.xml'), buildSitemap(blogPosts))

  console.log(`[generate-seo] ${blogPosts.length} snapshots de post + sitemap.xml (${STATIC_ROUTES.length + blogPosts.length} URLs) gerados.`)

  await prerenderAll(blogPosts)
}

main().catch(e => {
  console.error('[generate-seo] falha fatal:', e instanceof Error ? e.message : String(e))
  process.exitCode = 1
})
