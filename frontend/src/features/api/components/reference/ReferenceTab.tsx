import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { CaretDown, List } from '@phosphor-icons/react'
import { cn } from '@/shared/lib/utils'
import { API_DOC_SECTIONS } from '../../lib/apiAuthDocs'
import type { DocSection } from '../../lib/apiDocs.types'
import { API_REFERENCE } from '../../lib/apiReference'
import type { ApiResourceDoc } from '../../lib/apiReference.types'
import { searchReference } from '../../lib/referenceSearch'
import { DocBlocks } from './DocBlocks'
import { EndpointDoc } from './EndpointDoc'
import { ReferenceNav, type ActiveRef } from './ReferenceSidebar'

interface ReferenceTabProps {
  /** Injetáveis para teste; em produção usam o conteúdo real. */
  sections?: readonly DocSection[]
  resources?: readonly ApiResourceDoc[]
}

function scrollBehavior(): ScrollBehavior {
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  return reduced ? 'auto' : 'smooth'
}

function SectionContent({ section }: { section: DocSection }) {
  return (
    <article className="rounded-3xl border bg-card p-5 shadow-sm sm:p-7">
      <h2 className="text-2xl font-extrabold tracking-tight">{section.title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{section.summary}</p>
      <div className="mt-2"><DocBlocks blocks={section.blocks} /></div>
    </article>
  )
}

function ResourceContent({ resource }: { resource: ApiResourceDoc }) {
  return (
    <div className="space-y-5">
      <header>
        <h2 className="text-2xl font-extrabold tracking-tight">{resource.title}</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{resource.description}</p>
      </header>
      {resource.endpoints.map((endpoint) => <EndpointDoc key={endpoint.id} endpoint={endpoint} />)}
    </div>
  )
}

/**
 * Aba Referência: busca + navegação lateral + conteúdo. Mostra uma seção fixa ou um
 * recurso (com todos os endpoints dele) por vez -- sem renderizar a API inteira de
 * uma só vez. Layout inspirado na Central de Ajuda; no celular a navegação vira um
 * painel recolhível acima do conteúdo.
 */
export function ReferenceTab({ sections = API_DOC_SECTIONS, resources = API_REFERENCE }: ReferenceTabProps) {
  const navId = useId()
  const contentRef = useRef<HTMLDivElement>(null)
  // Só rola depois de uma navegação do usuário (nunca na montagem da aba, nem no
  // segundo disparo do efeito do StrictMode).
  const shouldScroll = useRef(false)
  const [active, setActive] = useState<ActiveRef>({ kind: 'section', id: sections[0]?.id ?? '' })
  const [endpointId, setEndpointId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [navOpen, setNavOpen] = useState(false)

  const hits = useMemo(() => searchReference(search, sections, resources), [search, sections, resources])
  const activeSection = active.kind === 'section' ? sections.find((s) => s.id === active.id) : undefined
  const activeResource = active.kind === 'resource' ? resources.find((r) => r.id === active.id) : undefined
  const heading = activeSection?.title ?? activeResource?.title ?? 'Referência'

  // Depois de renderizar o conteúdo escolhido, leva o leitor até ele (endpoint
  // específico ou topo da página). O scroll real é do <main> do layout.
  useEffect(() => {
    if (!shouldScroll.current) return
    shouldScroll.current = false
    const target = endpointId ? document.getElementById(endpointId) : contentRef.current
    target?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
    // Leva o foco junto (leitor de tela percebe a troca; teclado não perde a posição,
    // sobretudo no celular, onde o painel de navegação que tinha o foco acabou de fechar).
    target?.focus({ preventScroll: true })
  }, [active, endpointId])

  const go = useCallback((kind: ActiveRef['kind'], id: string, endpoint: string | null) => {
    shouldScroll.current = true
    setActive({ kind, id })
    setEndpointId(endpoint)
    setSearch('')
    setNavOpen(false)
  }, [])

  const nav = (
    <ReferenceNav
      sections={sections}
      resources={resources}
      active={active}
      activeEndpointId={endpointId}
      search={search}
      hits={hits}
      onSearchChange={setSearch}
      onSelectSection={(id) => go('section', id, null)}
      onSelectResource={(id) => go('resource', id, null)}
      onSelectEndpoint={(resourceId, id) => go('resource', resourceId, id)}
    />
  )

  return (
    <div className="grid gap-5 lg:grid-cols-[17rem_minmax(0,1fr)] lg:items-start">
      <aside className="lg:sticky lg:top-3 lg:max-h-[calc(100vh-7rem)] lg:overflow-y-auto lg:rounded-2xl lg:border lg:bg-card lg:p-3">
        <button
          type="button"
          aria-expanded={navOpen}
          aria-controls={navId}
          onClick={() => setNavOpen((open) => !open)}
          className="flex w-full items-center justify-between gap-2 rounded-2xl border bg-card px-4 py-3 text-left text-sm font-semibold shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
        >
          <span className="flex min-w-0 items-center gap-2">
            <List size={16} aria-hidden="true" />
            <span className="truncate">Navegar: {heading}</span>
          </span>
          <CaretDown size={14} aria-hidden="true" className={cn('transition-transform', navOpen && 'rotate-180')} />
        </button>
        <div id={navId} className={cn('mt-2 rounded-2xl border bg-card p-3 shadow-sm lg:mt-0 lg:block lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none', navOpen ? 'block' : 'hidden')}>
          {nav}
        </div>
      </aside>

      <div ref={contentRef} tabIndex={-1} className="min-w-0 scroll-mt-4 space-y-5 focus:outline-none">
        {activeSection && <SectionContent section={activeSection} />}
        {activeResource && <ResourceContent resource={activeResource} />}
      </div>
    </div>
  )
}
