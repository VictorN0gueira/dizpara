import { readFileSync, existsSync, readdirSync, statSync } from 'fs'
import { join, sep } from 'path'
import { describe, test, expect } from 'vitest'
import { TOUR_STEPS } from './tour-steps'

// Marca o próprio diretório do tour para ser excluído da varredura — ver nota abaixo.
const TOUR_DIR_MARKER = join('src', 'features', 'tour') + sep

function readdirAll(dir: string): string[] {
  // Node >=20.1 (projeto roda em v22): readdirSync com recursive:true devolve
  // paths relativos ao `dir`, usando o separador do SO (confirmado ao vivo:
  // "\\" no Windows). `join(dir, f)` reconstrói o caminho absoluto certo.
  return (readdirSync(dir, { recursive: true, encoding: 'utf8' } as any) as string[])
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
