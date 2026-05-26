import { useEffect } from 'react'

interface MetaOptions {
  title?: string
  description?: string
  canonical?: string
  ogImage?: string
}

const BASE = 'DizPara'
const DEFAULT_TITLE = `${BASE} — Capture leads e dispare campanhas`
const DEFAULT_DESC = 'Capture leads do Google Maps, dispare campanhas por e-mail e WhatsApp e acompanhe resultados em um único painel. Automatize sua prospecção B2B.'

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

export function useMeta({ title, description, canonical, ogImage }: MetaOptions = {}) {
  useEffect(() => {
    const fullTitle = title ? `${title} — ${BASE}` : DEFAULT_TITLE
    const desc = description ?? DEFAULT_DESC

    document.title = fullTitle

    setMeta('description', desc)
    setMeta('og:title', fullTitle, 'property')
    setMeta('og:description', desc, 'property')
    if (ogImage) setMeta('og:image', ogImage, 'property')
    if (canonical) {
      const link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')
      if (link) link.href = canonical
    }

    return () => {
      document.title = DEFAULT_TITLE
      setMeta('description', DEFAULT_DESC)
      setMeta('og:title', DEFAULT_TITLE, 'property')
      setMeta('og:description', DEFAULT_DESC, 'property')
    }
  }, [title, description, canonical, ogImage])
}
