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

// Permissão de rota em App.tsx (`<Route path="/x" ... <PermissionRoute permissionKey="y">`), lida como texto: o
// App.tsx inteiro não é importável num teste (lazy imports de todas as telas).
function routePermission(href: string): string | undefined {
  const app = readFileSync(join(process.cwd(), 'src', 'app', 'App.tsx'), 'utf8')
  const line = app.split(/\r?\n/).find(l => l.includes(`path="${href}"`))
  if (!line) throw new Error(`rota ${href} não encontrada em App.tsx`)
  return line.match(/PermissionRoute permissionKey="([^"]+)"/)?.[1]
}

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
