import { describe, expect, it } from 'vitest'
import {
  API_SCOPE_DEFS,
  API_SCOPE_GROUPS,
  API_SCOPE_IDS,
  groupScopes,
  quotaScopesIn,
  sanitizeSelection,
  scopeLabel,
  scopesForPreset,
  toggleScope,
} from '../apiScopes'

const ALL = new Set(API_SCOPE_IDS)
// Perfil de membro comum: sem excluir leads, campanhas, formulários, pipeline, conexões, tags e webhooks.
const MEMBER = new Set(['leads:read', 'leads:write', 'leads:capture', 'forms:submit', 'groups:read', 'groups:write', 'tags:read', 'org:read'])

describe('catálogo de escopos', () => {
  it('tem os 24 escopos, todos com rótulo, descrição e grupo conhecido', () => {
    expect(API_SCOPE_DEFS).toHaveLength(24)
    const groups = new Set(API_SCOPE_GROUPS.map((g) => g.id))
    for (const def of API_SCOPE_DEFS) {
      expect(def.label.length).toBeGreaterThan(3)
      expect(def.description.length).toBeGreaterThan(10)
      expect(groups.has(def.group)).toBe(true)
    }
  })

  it('marca como "consome cota" exatamente captura, disparo de campanha, escrita de lead e envio de formulário', () => {
    const quota = API_SCOPE_DEFS.filter((d) => d.consumesQuota).map((d) => d.id).sort()
    expect(quota).toEqual(['campaigns:send', 'forms:submit', 'leads:capture', 'leads:write'])
  })

  it('escopo desconhecido (futuro) cai no id cru em vez de quebrar', () => {
    expect(scopeLabel('futuro:novo')).toBe('futuro:novo')
    expect(scopeLabel('leads:read')).toBe('Ler leads')
  })
})

describe('atalhos (presets)', () => {
  it('"Somente leitura" seleciona só escopos de leitura', () => {
    const read = scopesForPreset('read', ALL)
    expect(read.length).toBeGreaterThan(0)
    expect(read.every((id) => id.endsWith(':read'))).toBe(true)
    expect(read).not.toContain('leads:write')
  })

  it('"Leitura e escrita" inclui leitura e escrita, sem disparo, captura, exclusão nem webhooks', () => {
    const readWrite = scopesForPreset('readwrite', ALL)
    expect(readWrite).toContain('leads:read')
    expect(readWrite).toContain('leads:write')
    expect(readWrite).toContain('pipeline:write')
    for (const blocked of ['campaigns:send', 'leads:capture', 'leads:delete', 'forms:submit', 'webhooks:manage']) {
      expect(readWrite).not.toContain(blocked)
    }
  })

  it('"Selecionar tudo permitido" devolve todo o concedível, na ordem do catálogo', () => {
    expect(scopesForPreset('all', ALL)).toEqual([...API_SCOPE_IDS])
  })

  it('todo atalho respeita o que o usuário PODE conceder', () => {
    for (const preset of ['read', 'readwrite', 'all'] as const) {
      for (const id of scopesForPreset(preset, MEMBER)) expect(MEMBER.has(id)).toBe(true)
    }
    expect(scopesForPreset('all', MEMBER).sort()).toEqual([...MEMBER].sort())
  })

  it('sem nenhum escopo concedível, o atalho vem vazio', () => {
    expect(scopesForPreset('all', new Set())).toEqual([])
  })
})

describe('agrupamento por recurso', () => {
  it('agrupa todos os escopos, cada um uma única vez, na ordem dos grupos', () => {
    const groups = groupScopes(ALL)
    expect(groups.map((g) => g.group.id)).toEqual(API_SCOPE_GROUPS.map((g) => g.id))
    expect(groups.flatMap((g) => g.scopes.map((s) => s.def.id)).sort()).toEqual([...API_SCOPE_IDS].sort())
  })

  it('escopo não concedível continua listado, mas marcado como indisponível', () => {
    const view = groupScopes(MEMBER)
    const flat = view.flatMap((g) => g.scopes)
    expect(flat.find((s) => s.def.id === 'leads:delete')?.grantable).toBe(false)
    expect(flat.find((s) => s.def.id === 'webhooks:manage')?.grantable).toBe(false)
    expect(flat.find((s) => s.def.id === 'leads:read')?.grantable).toBe(true)
  })
})

describe('seleção', () => {
  it('toggleScope liga e desliga sem mutar a seleção original', () => {
    const original = ['leads:read']
    const added = toggleScope(original, 'leads:write', ALL)
    expect(added).toEqual(['leads:read', 'leads:write'])
    expect(original).toEqual(['leads:read'])
    expect(toggleScope(added, 'leads:read', ALL)).toEqual(['leads:write'])
  })

  it('toggleScope IGNORA escopo que o usuário não pode conceder', () => {
    expect(toggleScope(['leads:read'], 'leads:delete', MEMBER)).toEqual(['leads:read'])
  })

  it('sanitizeSelection remove o que deixou de ser concedível', () => {
    expect(sanitizeSelection(['leads:read', 'leads:delete', 'webhooks:manage'], MEMBER)).toEqual(['leads:read'])
  })

  it('quotaScopesIn lista só os escopos selecionados que gastam cota', () => {
    expect(quotaScopesIn(['leads:read', 'campaigns:send', 'leads:capture']).map((d) => d.id)).toEqual(['campaigns:send', 'leads:capture'])
    expect(quotaScopesIn(['leads:read', 'tags:read'])).toEqual([])
  })
})
