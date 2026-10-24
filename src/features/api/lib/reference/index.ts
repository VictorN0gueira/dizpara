import type { ApiResourceDoc } from '../apiReference.types'

// Agregador do CONTEÚDO da referência. Cada recurso (leads, campanhas, formulários…)
// vive em um arquivo próprio nesta pasta exportando UM `ApiResourceDoc` com nome
// terminado em `Doc` (ex.: `export const leadsDoc: ApiResourceDoc = {...}`).
// `import.meta.glob` descobre os arquivos sozinho -- criar um recurso novo não
// exige religar nada aqui; a suíte de paridade (referenceParity.test.ts) falha se
// uma rota do código ficar sem documentação.

const modules = import.meta.glob<Record<string, unknown>>('./*.ts', { eager: true })

// Ordem de exibição na barra lateral (ids desconhecidos vão para o fim, por id).
const DISPLAY_ORDER = [
  'account',
  'analytics',
  'leads',
  'lead-search',
  'campaigns',
  'forms',
  'pipeline',
  'automations',
  'groups',
  'smart-lists',
  'tags',
  'whatsapp-instances',
  'email-configs',
  'templates',
  'webhooks',
]

function isResourceDoc(value: unknown): value is ApiResourceDoc {
  const doc = value as Partial<ApiResourceDoc> | null
  return !!doc && typeof doc.id === 'string' && Array.isArray(doc.endpoints)
}

function rank(id: string): number {
  const index = DISPLAY_ORDER.indexOf(id)
  return index === -1 ? DISPLAY_ORDER.length : index
}

export const RESOURCE_DOCS: ApiResourceDoc[] = Object.entries(modules)
  .filter(([path]) => path !== './index.ts')
  .flatMap(([, mod]) => Object.entries(mod).filter(([name]) => name.endsWith('Doc')).map(([, value]) => value))
  .filter(isResourceDoc)
  .sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id))
