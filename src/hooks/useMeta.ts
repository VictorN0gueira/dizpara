import { useEffect } from 'react'

interface MetaOptions {
  title?: string
  description?: string
  canonical?: string
  ogImage?: string
  /** Structured data JSON-LD para injetar na página (Article, FAQPage, etc.) */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  structuredData?: Record<string, any>
  /** Tipo OG — padrão 'website', usar 'article' para posts do blog */
  ogType?: 'website' | 'article'
  /** Data de publicação do artigo (ISO) — og:article:published_time */
  publishedTime?: string
  /** Categoria / seção do artigo */
  articleSection?: string
  /** true pra páginas sem conteúdo indexável (ex: post removido/nunca existiu) — evita
   *  o soft-404 que confunde o Google ("Página com redirecionamento") quando uma SPA
   *  sem esse sinal só troca de rota no cliente sem nunca dizer "não indexe isto". */
  noindex?: boolean
}

const BASE = 'DizPara'
export const DEFAULT_TITLE = `DizPara — Captura de Leads do Google Maps + WhatsApp e E-mail`
export const DEFAULT_DESC = 'Capture leads de empresas direto do Google Maps, dispare campanhas por WhatsApp e e-mail e qualifique prospects com IA. Prospecção B2B automatizada para PMEs brasileiras.'
const DEFAULT_ROBOTS = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1'

function setMeta(name: string, content: string, attr: 'name' | 'property' = 'name') {
  const sel = `meta[${attr}="${name}"]`
  let el = document.querySelector<HTMLMetaElement>(sel)
  if (el) {
    el.setAttribute('content', content)
  } else {
    el = document.createElement('meta')
    el.setAttribute(attr, name)
    el.setAttribute('content', content)
    document.head.appendChild(el)
  }
}

function removeMeta(name: string, attr: 'name' | 'property' = 'name') {
  document.querySelector(`meta[${attr}="${name}"]`)?.remove()
}

const STRUCTURED_DATA_ID = 'dynamic-structured-data'

/** Escapa sequências que poderiam encerrar a tag <script> ou abrir um comentário HTML. */
function safeJsonLd(data: object): string {
  return JSON.stringify(data)
    .replace(/<\/script>/gi, '<\\/script>')
    .replace(/<!--/g, '<\\!--')
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function injectStructuredData(data: Record<string, any>) {
  document.getElementById(STRUCTURED_DATA_ID)?.remove()
  const script = document.createElement('script')
  script.id = STRUCTURED_DATA_ID
  script.type = 'application/ld+json'
  script.textContent = safeJsonLd({ '@context': 'https://schema.org', ...data })
  document.head.appendChild(script)
}

export function useMeta({
  title, description, canonical, ogImage,
  structuredData, ogType = 'website', publishedTime, articleSection, noindex,
}: MetaOptions = {}) {
  // Fase 27.17: `structuredData` é um objeto — callers que passam um literal
  // inline (`useMeta({ structuredData: { ... } })`) criam uma referência nova
  // a cada render, fazendo o dep array mudar sempre e o efeito (título,
  // JSON-LD) ser desmontado/remontado a cada render, piscando o <title> e
  // reinjetando o <script> sem necessidade. Depender do conteúdo
  // serializado, não da referência, resolve pra qualquer caller.
  const structuredDataKey = structuredData ? JSON.stringify(structuredData) : undefined
  useEffect(() => {
    const fullTitle = title ? `${title} — ${BASE}` : DEFAULT_TITLE
    const desc = description ?? DEFAULT_DESC

    document.title = fullTitle

    setMeta('description', desc)
    setMeta('og:type', ogType, 'property')
    setMeta('og:title', fullTitle, 'property')
    setMeta('og:description', desc, 'property')
    setMeta('twitter:title', fullTitle)
    setMeta('twitter:description', desc.slice(0, 200))

    if (ogImage) {
      setMeta('og:image', ogImage, 'property')
      setMeta('twitter:image', ogImage)
    }

    if (canonical) {
      const link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')
      if (link) link.href = canonical
      setMeta('og:url', canonical, 'property')
    }

    if (ogType === 'article' && publishedTime) {
      setMeta('article:published_time', publishedTime, 'property')
      setMeta('article:author', 'DizPara', 'property')
    }
    if (ogType === 'article' && articleSection) {
      setMeta('article:section', articleSection, 'property')
    }

    if (structuredData) {
      injectStructuredData(structuredData)
    }

    setMeta('robots', noindex ? 'noindex, follow' : DEFAULT_ROBOTS)

    return () => {
      document.title = DEFAULT_TITLE
      setMeta('description', DEFAULT_DESC)
      setMeta('og:type', 'website', 'property')
      setMeta('og:title', DEFAULT_TITLE, 'property')
      setMeta('og:description', DEFAULT_DESC, 'property')
      setMeta('twitter:title', DEFAULT_TITLE)
      setMeta('twitter:description', DEFAULT_DESC.slice(0, 200))
      removeMeta('article:published_time', 'property')
      removeMeta('article:section', 'property')
      removeMeta('article:author', 'property')
      if (canonical) {
        const link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')
        if (link) link.href = 'https://dizpara.com'
        setMeta('og:url', 'https://dizpara.com', 'property')
      }
      setMeta('robots', DEFAULT_ROBOTS)
      document.getElementById(STRUCTURED_DATA_ID)?.remove()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- structuredDataKey (conteúdo serializado) substitui structuredData (referência) de propósito, ver comentário acima
  }, [title, description, canonical, ogImage, structuredDataKey, ogType, publishedTime, articleSection, noindex])
}
