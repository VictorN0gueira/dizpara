import { describe, expect, it, vi } from 'vitest'
import type { CreatedApiToken } from '../../lib/apiSchemas'
import { TokenCreatedDialog } from '../tokens/TokenCreatedDialog'
import { buttonByText, click, mount, page, pressKey } from './domTestUtils'

const TOKEN: CreatedApiToken = {
  id: 't1',
  token: `dzp_live_${'9f8e7d6c'.repeat(8)}`,
  token_prefix: 'dzp_live_9f8e7d6c',
  name: 'Make financeiro',
  scopes: ['leads:read', 'org:read'],
  expires_at: null,
  organization_id: 'org-1',
}

function occurrences(text: string, part: string): number {
  return text.split(part).length - 1
}

describe('TokenCreatedDialog', () => {
  it('sem token não renderiza nada', () => {
    mount(<TokenCreatedDialog token={null} onClose={() => {}} />)
    expect(page().textContent).toBe('')
  })

  it('mostra nome, escopos e validade, o token e um cURL pronto já com o token', () => {
    mount(<TokenCreatedDialog token={TOKEN} onClose={() => {}} />)
    const text = page().textContent ?? ''
    expect(text).toContain('Make financeiro')
    expect(text).toContain('2 escopos')
    expect(text).toContain('Sem expiração')
    expect(text).toContain("curl 'https://api.dizpara.com/v1/me'")
    expect(text).toContain(`Authorization: Bearer ${TOKEN.token}`)
  })

  it('o token só aparece em dois lugares: o campo do segredo e o cURL (instruções de Postman/N8N não o repetem)', () => {
    mount(<TokenCreatedDialog token={TOKEN} onClose={() => {}} />)
    expect(occurrences(page().textContent ?? '', TOKEN.token)).toBe(2)
    expect(page().textContent).toContain('Bearer Token')
    expect(page().textContent).toContain('Header Auth')
  })

  it('exige confirmação antes de fechar', () => {
    const onClose = vi.fn()
    mount(<TokenCreatedDialog token={TOKEN} onClose={onClose} />)
    pressKey('Escape')
    expect(onClose).not.toHaveBeenCalled()
    click(page().querySelector('input[type="checkbox"]') as HTMLInputElement)
    click(buttonByText(page(), 'Concluir'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
