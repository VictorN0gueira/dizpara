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

const __dirname = dirname(fileURLToPath(import.meta.url))
const DIST = join(__dirname, '..', 'dist')
const SITE = 'https://dizpara.com'
const TODAY = new Date().toISOString().slice(0, 10)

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

  writeFileSync(join(DIST, 'sitemap.xml'), buildSitemap(blogPosts))

  console.log(`[generate-seo] ${blogPosts.length} snapshots de post + sitemap.xml (${STATIC_ROUTES.length + blogPosts.length} URLs) gerados.`)
}

main().catch(e => {
  console.error('[generate-seo] falha fatal:', e instanceof Error ? e.message : String(e))
  process.exitCode = 1
})
