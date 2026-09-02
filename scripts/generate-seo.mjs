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
// Limitação conhecida: só cobre os posts ESTÁTICOS (array `posts` de
// Blog.tsx, replicado abaixo — ver comentário de sync). Posts publicados
// via banco (blog_posts, fetchPostsFromDB) não geram snapshot próprio nem
// entram no sitemap ainda — ficam servidos pelo index.html genérico até
// esse fluxo dinâmico ganhar o mesmo tratamento (achado registrado, fora
// do escopo desta rodada).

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

// Metadados de SEO dos posts estáticos — manter em sync com o array
// `posts` de src/features/legal/Blog.tsx (slug/title/excerpt/date/category).
const BLOG_POSTS = [
  { slug: 'como-capturar-leads-google-maps', title: 'Como capturar leads qualificados do Google Maps em menos de 5 minutos', excerpt: 'Descubra como usar o DizPara para extrair centenas de empresas segmentadas por nicho e cidade, com e-mail, telefone e site, diretamente do Google Maps.', date: '2026-05-12' },
  { slug: 'roi-email-marketing-pme', title: 'ROI de e-mail marketing para PMEs: como medir e melhorar seus resultados', excerpt: 'Entenda como calcular o retorno das suas campanhas de e-mail e quais métricas realmente importam para pequenas e médias empresas.', date: '2026-05-15' },
  { slug: 'whatsapp-business-prospeccao', title: 'WhatsApp Business para prospecção: guia completo para times de vendas', excerpt: 'Como usar o WhatsApp de forma profissional e escalável para prospectar novos clientes sem parecer spam.', date: '2026-05-20' },
  { slug: 'segmentacao-leads-por-nicho', title: 'Segmentação de leads por nicho: como aumentar sua taxa de conversão', excerpt: 'Aprenda a segmentar sua base de leads por nicho de mercado para campanhas mais certeiras e conversões maiores.', date: '2026-05-25' },
  { slug: 'lgpd-disparos-email', title: 'LGPD e disparo de e-mails: o que toda empresa precisa saber', excerpt: 'Guia prático de conformidade com a LGPD para quem faz disparo de e-mail e WhatsApp em prospecção B2B.', date: '2026-06-01' },
  { slug: 'automacao-prospeccao-digital', title: 'Automação de prospecção digital: como escalar sem perder personalização', excerpt: 'Estratégias para automatizar sua prospecção B2B mantendo mensagens personalizadas e taxas de resposta altas.', date: '2026-06-10' },
]

function escapeXml(s) {
  return s.replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]))
}

function buildSitemap() {
  const urls = [
    ...STATIC_ROUTES.map(r => ({ loc: `${SITE}${r.path}`, priority: r.priority, changefreq: r.changefreq })),
    // Barra final: cada post vira um diretório real em dist/blog/<slug>/
    // (writePage abaixo) — sem a barra, o nginx emite um redirect antes de
    // servir 200 (achado SEO: cadeia de redirect http:// atrás do Cloudflare).
    ...BLOG_POSTS.map(p => ({ loc: `${SITE}/blog/${p.slug}/`, priority: '0.8', changefreq: 'monthly' })),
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

function main() {
  const baseHtml = readFileSync(join(DIST, 'index.html'), 'utf-8')

  for (const post of BLOG_POSTS) {
    const html = replaceMeta(baseHtml, {
      title: `${post.title} — Blog DizPara`,
      description: post.excerpt,
      path: `/blog/${post.slug}/`,
    })
    writePage(join('blog', post.slug), html)
  }

  writeFileSync(join(DIST, 'sitemap.xml'), buildSitemap())

  console.log(`[generate-seo] ${BLOG_POSTS.length} snapshots de post + sitemap.xml (${STATIC_ROUTES.length + BLOG_POSTS.length} URLs) gerados.`)
}

main()
