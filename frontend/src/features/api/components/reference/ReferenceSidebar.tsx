import { MagnifyingGlass, X } from '@phosphor-icons/react'
import { cn } from '@/shared/lib/utils'
import type { DocSection } from '../../lib/apiDocs.types'
import type { ApiHttpMethod, ApiResourceDoc } from '../../lib/apiReference.types'
import type { ReferenceHit } from '../../lib/referenceSearch'
import { METHOD_BADGE } from '../../lib/statusMeta'

/**
 * O que está aberto. Seção fixa e recurso têm espaços de id SEPARADOS (a seção
 * "webhooks" e o recurso "webhooks" podem coexistir), por isso o `kind` faz parte da identidade.
 */
export interface ActiveRef {
  kind: 'section' | 'resource'
  id: string
}

export interface ReferenceNavProps {
  sections: readonly DocSection[]
  resources: readonly ApiResourceDoc[]
  active: ActiveRef
  activeEndpointId: string | null
  search: string
  hits: readonly ReferenceHit[]
  onSearchChange: (value: string) => void
  onSelectSection: (sectionId: string) => void
  onSelectResource: (resourceId: string) => void
  onSelectEndpoint: (resourceId: string, endpointId: string) => void
}

function MethodTag({ method }: { method: ApiHttpMethod }) {
  return (
    <span className={cn('inline-flex w-12 shrink-0 justify-center rounded border py-px font-mono text-[9px] font-extrabold', METHOD_BADGE[method])}>
      {method}
    </span>
  )
}

const ITEM_BASE =
  'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
const ITEM_IDLE = 'text-muted-foreground hover:bg-muted hover:text-foreground'
const ITEM_ACTIVE = 'bg-brand-blue/10 font-semibold text-brand-blue'

function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="relative">
      <label htmlFor="api-reference-search" className="sr-only">Buscar na referência</label>
      <MagnifyingGlass size={15} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
      <input
        id="api-reference-search"
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Buscar por rota, escopo ou tema"
        autoComplete="off"
        className="h-9 w-full rounded-lg border border-input bg-background pl-8 pr-8 text-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Limpar busca"
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

function SearchResults({ hits, search, onSelectSection, onSelectEndpoint }: Pick<ReferenceNavProps, 'hits' | 'search' | 'onSelectSection' | 'onSelectEndpoint'>) {
  if (hits.length === 0) {
    return <p className="px-2 py-6 text-center text-xs text-muted-foreground">Nenhum resultado para "{search}".</p>
  }
  return (
    <ul className="space-y-0.5" aria-label="Resultados da busca">
      {hits.map((hit) => (
        <li key={`${hit.kind}-${hit.id}`}>
          <button
            type="button"
            className={cn(ITEM_BASE, ITEM_IDLE, 'flex-col items-start gap-0.5')}
            onClick={() => (hit.kind === 'section' ? onSelectSection(hit.id) : onSelectEndpoint(hit.resourceId, hit.id))}
          >
            <span className="flex w-full items-center gap-2">
              {hit.kind === 'endpoint' && <MethodTag method={hit.method} />}
              <span className="truncate font-medium text-foreground">{hit.kind === 'endpoint' ? hit.path : hit.title}</span>
            </span>
            <span className="line-clamp-2 text-xs">{hit.kind === 'endpoint' ? hit.title : hit.subtitle}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function ResourceGroup({ resource, isActive, activeEndpointId, onSelectResource, onSelectEndpoint }: {
  resource: ApiResourceDoc
  isActive: boolean
  activeEndpointId: string | null
  onSelectResource: ReferenceNavProps['onSelectResource']
  onSelectEndpoint: ReferenceNavProps['onSelectEndpoint']
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={isActive && activeEndpointId === null ? 'page' : undefined}
        aria-expanded={isActive}
        onClick={() => onSelectResource(resource.id)}
        className={cn(ITEM_BASE, 'justify-between font-semibold', isActive && activeEndpointId === null ? ITEM_ACTIVE : isActive ? 'text-foreground' : ITEM_IDLE)}
      >
        <span className="truncate">{resource.title}</span>
        <span className="text-[11px] font-medium tabular-nums text-muted-foreground">{resource.endpoints.length}</span>
      </button>
      {isActive && (
        <ul className="ml-3 mt-0.5 space-y-0.5 border-l pl-2">
          {resource.endpoints.map((endpoint) => (
            <li key={endpoint.id}>
              <button
                type="button"
                aria-current={activeEndpointId === endpoint.id ? 'page' : undefined}
                onClick={() => onSelectEndpoint(resource.id, endpoint.id)}
                className={cn(ITEM_BASE, 'py-1 text-xs', activeEndpointId === endpoint.id ? ITEM_ACTIVE : ITEM_IDLE)}
              >
                <MethodTag method={endpoint.method} />
                <span className="truncate font-mono">{endpoint.path}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

/** Busca + navegação (seções fixas e endpoints por recurso). Usada na lateral (desktop) e no painel (mobile). */
export function ReferenceNav(props: ReferenceNavProps) {
  const { sections, resources, active, activeEndpointId, search, hits, onSearchChange, onSelectSection } = props
  const searching = search.trim() !== ''
  return (
    <nav aria-label="Navegação da referência da API" className="space-y-3">
      <SearchBox value={search} onChange={onSearchChange} />
      {searching ? (
        <SearchResults hits={hits} search={search} onSelectSection={onSelectSection} onSelectEndpoint={props.onSelectEndpoint} />
      ) : (
        <div className="space-y-4">
          <div>
            <p className="mb-1 px-2.5 text-[10px] font-black uppercase tracking-[0.13em] text-muted-foreground">Introdução</p>
            <ul className="space-y-0.5">
              {sections.map((section) => (
                <li key={section.id}>
                  <button
                    type="button"
                    aria-current={active.kind === 'section' && active.id === section.id ? 'page' : undefined}
                    onClick={() => onSelectSection(section.id)}
                    className={cn(ITEM_BASE, active.kind === 'section' && active.id === section.id ? ITEM_ACTIVE : ITEM_IDLE)}
                  >
                    {section.title}
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="mb-1 px-2.5 text-[10px] font-black uppercase tracking-[0.13em] text-muted-foreground">Endpoints</p>
            {resources.length === 0 ? (
              <p className="px-2.5 text-xs leading-relaxed text-muted-foreground">
                A referência rota por rota está sendo publicada. Enquanto isso, siga a Visão geral e a Autenticação e teste com <code className="font-mono">GET /me</code>.
              </p>
            ) : (
              <ul className="space-y-0.5">
                {resources.map((resource) => (
                  <ResourceGroup
                    key={resource.id}
                    resource={resource}
                    isActive={active.kind === 'resource' && active.id === resource.id}
                    activeEndpointId={activeEndpointId}
                    onSelectResource={props.onSelectResource}
                    onSelectEndpoint={props.onSelectEndpoint}
                  />
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </nav>
  )
}
