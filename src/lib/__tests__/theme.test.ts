import { describe, it, expect } from 'vitest'
import { computeBootTheme, reconcileProfileTheme } from '../theme'

describe('computeBootTheme', () => {
  it('usa o valor salvo quando existe, ignorando o sistema', () => {
    expect(computeBootTheme('dark', false)).toBe('dark')
    expect(computeBootTheme('light', true)).toBe('light')
  })

  it('cai pro sistema quando não há valor salvo', () => {
    expect(computeBootTheme(null, true)).toBe('dark')
    expect(computeBootTheme(null, false)).toBe('light')
  })

  it('ignora valor salvo inválido e cai pro sistema', () => {
    expect(computeBootTheme('sistema', true)).toBe('dark')
    expect(computeBootTheme('sistema', false)).toBe('light')
  })
})

describe('reconcileProfileTheme', () => {
  it('retorna null quando o perfil não tem preferência salva', () => {
    expect(reconcileProfileTheme('light', null)).toBeNull()
  })

  it('retorna null quando a preferência do perfil já é a atual', () => {
    expect(reconcileProfileTheme('dark', 'dark')).toBeNull()
  })

  it('retorna a preferência do perfil quando difere da atual', () => {
    expect(reconcileProfileTheme('light', 'dark')).toBe('dark')
  })
})
