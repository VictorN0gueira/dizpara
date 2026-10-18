import { readFileSync, existsSync, readdirSync, statSync } from 'fs'
import { join, sep } from 'path'
import { describe, test, expect } from 'vitest'
import { TOUR_STEPS, type TourStep } from './tour-steps'
import { navGroups } from '@/shared/components/layout/navGroups'

// Marca o próprio diretório do tour para ser excluído da varredura — ver nota abaixo.
const TOUR_DIR_MARKER = join('src', 'features', 'tour') + sep

function readdirAll(dir: string): string[] {
  // Node >=20.1 (projeto roda em v22): readdirSync com recursive:true devolve
  // paths relativos ao `dir`, usando o separador do SO (confirmado ao vivo:
  // "\\" no Windows). `join(dir, f)` reconstrói o caminho absoluto certo.
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter(f => !f.includes('node_modules'))
    .map(f => join(dir, f))
    .filter(f => existsSync(f) && !statSync(f).isDirectory())
}

function readAllSourceFiles(): string {
  const root = join(process.cwd(), 'src')
  const entries = readdirAll(root)
  return entries
    .filter(f => /\.(tsx?|jsx?)$/.test(f) && !f.includes('.test.'))
    // IMPORTANTE: exclui src/features/tour/ inteiro. tour-steps.tsx é a FONTE
    // dos valores data-tour (ex.: 'nav-dashboard'), não um consumidor — sem
    // essa exclusão o teste sempre encontraria a si mesmo e nunca pegaria um
    // data-tour removido de verdade de Sidebar.tsx/Leads.tsx/Header.tsx,
    // tornando a asserção abaixo vácua (achado da revisão da Task 5).
    .filter(f => !f.includes(TOUR_DIR_MARKER))
    .map(f => readFileSync(f, 'utf8'))
    .join('\n')
}

describe('tour-steps drift guard', () => {
  test('every tour target value appears somewhere in src/ fora de src/features/tour/', () => {
    const allSrc = readAllSourceFiles()
    for (const step of TOUR_STEPS) {
      if (!step.target) continue
      const match = step.target.match(/data-tour="([^"]+)"/)
      expect(match, `target "${step.target}" (step ${step.id}) não é um seletor [data-tour="..."] válido`).toBeTruthy()
      const value = match![1]
      // Busca o VALOR puro (ex. "nav-dashboard"), não o atributo completo
      // `data-tour="nav-dashboard"` — Sidebar.tsx monta a navegação a partir
      // de um array de dados (`tour: 'nav-dashboard'`, interpolado como
      // `data-tour={item.tour}` na renderização), então o atributo completo
      // nunca aparece como substring literal no arquivo-fonte, só o valor.
      // Leads.tsx e Header.tsx, que usam atributo JSX literal
      // (`data-tour="btn-search-leads"`/`data-tour="header-help"`), continuam
      // batendo normalmente com essa busca mais ampla.
      expect(allSrc.includes(value), `"${value}" (step ${step.id}, target ${step.target}) não foi encontrado em nenhum arquivo de src/ — a feature pode ter sido removida/renomeada sem atualizar tour-steps.tsx`).toBe(true)
    }
  })
})

/**
 * Tag de abertura de cada `<Route ...>` como UMA unidade de texto, com os atributos podendo quebrar linha. Não dá para
 * cortar no primeiro `/>`: ele costuma estar dentro do próprio `element={<Suspense fallback={<X />}>...}`. A tag só
 * fecha num `>` FORA de chaves; aspas só contam fora de chaves (são os valores de atributo da própria Route, como
 * `path="/x"`). `</Route>` e `<Routes>` não casam com `<Route\b`.
 */
function routeOpeningTags(source: string): string[] {
  const tags: string[] = []
  for (const match of source.matchAll(/<Route\b/g)) {
    const start = match.index ?? 0
    let depth = 0
    let quote: string | null = null
    let end = -1
    for (let i = start + match[0].length; i < source.length && end === -1; i++) {
      const c = source[i]
      if (quote) {
        if (c === quote) quote = null
      } else if (depth === 0 && (c === '"' || c === "'")) {
        quote = c
      } else if (c === '{') {
        depth++
      } else if (c === '}') {
        depth--
      } else if (c === '>' && depth === 0) {
        end = i
      }
    }
    if (end === -1) throw new Error(`tag <Route> sem fechamento em App.tsx (posição ${start})`)
    tags.push(source.slice(start, end + 1))
  }
  return tags
}

// Permissão de rota em App.tsx (`<Route path="/x" ... <PermissionRoute permissionKey="y">`), lida como texto: o
// App.tsx inteiro não é importável num teste (lazy imports de todas as telas). Lê a tag inteira da Route, não a
// linha: uma Route reformatada em várias linhas não pode fazer a guarda sumir em silêncio.
function routePermissionIn(source: string, href: string): string | undefined {
  const tags = routeOpeningTags(source).filter(tag => tag.match(/\bpath\s*=\s*"([^"]*)"/)?.[1] === href)
  if (tags.length === 0) throw new Error(`rota ${href} não encontrada em App.tsx`)
  if (tags.length > 1) throw new Error(`rota ${href} declarada ${tags.length} vezes em App.tsx`)
  // `[^>]*?` atravessa quebras de linha e outros atributos (ex.: requiresWhatsApp) sem sair da tag da PermissionRoute.
  return tags[0].match(/<PermissionRoute\b[^>]*?\bpermissionKey\s*=\s*"([^"]+)"/)?.[1]
}

function routePermission(href: string): string | undefined {
  return routePermissionIn(readFileSync(join(process.cwd(), 'src', 'app', 'App.tsx'), 'utf8'), href)
}

// O teste de paridade abaixo só vale se esta leitura enxergar a guarda da rota. Uma <Route> reformatada em várias
// linhas (outro formatador, edição manual) não pode fazer a guarda "sumir" em silêncio: a leitura devolveria
// undefined e a paridade passaria a comparar contra "rota sem permissão".
describe('routePermissionIn — leitura de <Route> de App.tsx como texto', () => {
  const app = [
    '<Routes>',
    '  <Route path="/leads" element={<Suspense fallback={<PageLoadingFallback />}><LeadsPage /></Suspense>} />',
    '  <Route path="/radar" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_access_radar"><RadarPage /></PermissionRoute></Suspense>} />',
    '  <Route',
    '    path="/automations"',
    '    element={',
    '      <Suspense fallback={<PageLoadingFallback />}>',
    '        <PermissionRoute',
    '          requiresWhatsApp',
    '          permissionKey="can_access_automations"',
    '        >',
    '          <AutomationsPage />',
    '        </PermissionRoute>',
    '      </Suspense>',
    '    }',
    '  />',
    '  <Route',
    '    path="/settings"',
    '    element={<Suspense fallback={<PageLoadingFallback />}><SettingsPage /></Suspense>}',
    '  />',
    '  {/* comentário que cita <PermissionRoute permissionKey="can_x"> entre duas rotas */}',
    '  <Route path="/conta" element={<AccountDataPage />} />',
    '  <Route element={<PrivateRoute><AppLayout /></PrivateRoute>}>',
    '    <Route path="/pipeline" element={<PermissionRoute permissionKey="can_access_pipeline"><PipelinePage /></PermissionRoute>} />',
    '  </Route>',
    '</Routes>',
  ].join('\n')

  test('rota numa linha só, com e sem guarda', () => {
    expect(routePermissionIn(app, '/radar')).toBe('can_access_radar')
    expect(routePermissionIn(app, '/leads')).toBeUndefined()
  })

  test('rota com os atributos quebrados em várias linhas (inclusive os da PermissionRoute)', () => {
    expect(routePermissionIn(app, '/automations')).toBe('can_access_automations')
  })

  test('rota sem guarda em várias linhas, seguida de um comentário que cita PermissionRoute: continua sem guarda', () => {
    expect(routePermissionIn(app, '/settings')).toBeUndefined()
    expect(routePermissionIn(app, '/conta')).toBeUndefined()
  })

  test('rota filha do layout (<Route element> com filhos)', () => {
    expect(routePermissionIn(app, '/pipeline')).toBe('can_access_pipeline')
  })

  test('rota inexistente ou declarada duas vezes: erro, nunca "sem guarda"', () => {
    expect(() => routePermissionIn(app, '/nao-existe')).toThrow(/não encontrada/)
    const duplicated = `${app}\n<Route path="/radar" element={<RadarPage />} />`
    expect(() => routePermissionIn(duplicated, '/radar')).toThrow(/2 vezes/)
  })

  test('no App.tsx real: lê a guarda de uma rota protegida e a ausência dela numa rota livre', () => {
    expect(routePermission('/radar')).toBe('can_access_radar')
    expect(routePermission('/leads')).toBeUndefined()
  })
})

function stepForTour(tour: string): TourStep | undefined {
  return TOUR_STEPS.find(s => s.target === `[data-tour="${tour}"]`)
}

// Achado da revisão final da branch do tour (2026-10-17): nav-pipeline e nav-campaigns apontavam para itens que a
// Sidebar esconde sem a permissão, mas o passo não exigia nenhuma — um membro restrito via ~2s de tela escura e
// depois uma bolha anunciando um menu que ele não tem. Este teste compara as DUAS listas reais.
describe('tour-steps x Sidebar — paridade de permissão', () => {
  const tourItems = navGroups.flatMap(g => g.items).filter(i => i.tour)

  test('a Sidebar tem itens marcados para o tour', () => {
    expect(tourItems.length).toBeGreaterThan(0)
  })

  test('todo item da Sidebar com `tour` tem um passo que exige a MESMA permissão que esconde o item', () => {
    for (const item of tourItems) {
      const step = stepForTour(item.tour!)
      expect(step, `item "${item.label}" (tour ${item.tour}) não tem passo em TOUR_STEPS`).toBeDefined()
      expect(step!.requiresPermission, `passo ${step!.id}: requiresPermission deveria ser ${item.permissionKey ?? 'nenhuma'} (permissionKey do item "${item.label}" na Sidebar)`).toBe(item.permissionKey)
    }
  })

  test('a permissão do item da Sidebar é a mesma que protege a rota em App.tsx', () => {
    for (const item of tourItems) {
      expect(routePermission(item.href), `rota ${item.href}: PermissionRoute diverge do permissionKey da Sidebar`).toBe(item.permissionKey)
    }
  })

  test('nenhum item do tour depende de WhatsApp (o passo não tem como expressar essa condição)', () => {
    for (const item of tourItems) {
      expect(item.requiresWhatsApp, `item "${item.label}" exige WhatsApp: acrescente essa condição ao filtro do tour antes de marcá-lo`).toBeFalsy()
    }
  })

  test('todo passo que aponta para um item de menu (nav-*) corresponde a um item real da Sidebar', () => {
    const tours = new Set(tourItems.map(i => i.tour))
    for (const step of TOUR_STEPS) {
      const value = step.target?.match(/data-tour="(nav-[^"]+)"/)?.[1]
      if (!value) continue
      expect(tours.has(value), `passo ${step.id} aponta para ${value}, que não é um item com \`tour\` em navGroups.ts`).toBe(true)
    }
  })

  test('passo com routeOnEnter exige a permissão que protege a rota de destino', () => {
    for (const step of TOUR_STEPS) {
      if (!step.routeOnEnter) continue
      expect(step.requiresPermission, `passo ${step.id} navega para ${step.routeOnEnter}`).toBe(routePermission(step.routeOnEnter))
    }
  })
})
