import { describe, it, expect } from 'vitest'
import { extractPaths } from '../useTemplateMediaPreviewUrls'

describe('extractPaths', () => {
  it('extrai header e cards de um media_assets completo', () => {
    const result = extractPaths({ header: 'org1/header.png', cards: ['org1/card-0.png', 'org1/card-1.png'] })
    expect(result).toEqual({ header: 'org1/header.png', cards: ['org1/card-0.png', 'org1/card-1.png'] })
  })

  it('media_assets vazio devolve undefined pros dois', () => {
    expect(extractPaths({})).toEqual({ header: undefined, cards: undefined })
  })

  it('media_assets null/undefined nunca lanca', () => {
    expect(extractPaths(null)).toEqual({ header: undefined, cards: undefined })
    expect(extractPaths(undefined)).toEqual({ header: undefined, cards: undefined })
  })

  it('cards com entrada nao-string (ex.: null de um card sem midia) vira undefined nessa posicao', () => {
    const result = extractPaths({ cards: ['org1/card-0.png', null, 'org1/card-2.png'] })
    expect(result.cards).toEqual(['org1/card-0.png', undefined, 'org1/card-2.png'])
  })

  it('so header, sem cards (template nao-carrossel)', () => {
    expect(extractPaths({ header: 'org1/header.png' })).toEqual({ header: 'org1/header.png', cards: undefined })
  })
})
