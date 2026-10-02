import { describe, expect, it, vi } from 'vitest'
import { ApiRpcError } from '../../lib/apiRpc'
import type { ApiToken } from '../../lib/apiSchemas'
import { TokenList } from '../tokens/TokenList'
import { buttonByLabel, buttonByText, click, mount, page } from './domTestUtils'

const BASE: ApiToken = {
  id: 't1',
  name: 'N8N produção',
  token_prefix: 'dzp_live_ab12cd34',
  scopes: ['leads:read', 'leads:write'],
  expires_at: null,
  last_used_at: null,
  created_at: '2026-10-01T10:00:00.000+00:00',
  created_by: 'u1',
  created_by_name: 'Ana Souza',
  revoked_at: null,
  revoked_by: null,
  status: 'active',
}

function renderList(overrides: Partial<React.ComponentProps<typeof TokenList>> = {}) {
  const props = {
    tokens: [BASE],
    isLoading: false,
    error: null,
    onRetry: vi.fn(),
    isRetrying: false,
    showCreator: true,
    onRevoke: vi.fn(),
    revokingId: null,
    showingRevoked: false,
    canCreate: true,
    onCreate: vi.fn(),
    ...overrides,
  }
  mount(<TokenList {...props} />)
  return props
}

describe('TokenList: estados', () => {
  it('carregando: mostra o esqueleto acessível', () => {
    renderList({ tokens: undefined, isLoading: true })
    const status = page().querySelector('[role="status"]')
    expect(status?.getAttribute('aria-label')).toBe('Carregando tokens')
    expect(page().textContent).not.toContain('Nenhum token')
  })

  it('erro: mostra a mensagem em um alerta e o botão de tentar de novo chama onRetry', () => {
    const props = renderList({ tokens: undefined, error: new ApiRpcError('Você não tem permissão para gerenciar tokens de API', '42501') })
    expect(page().querySelector('[role="alert"]')?.textContent).toContain('Você não tem permissão para gerenciar tokens de API')
    click(buttonByText(page(), 'Tentar novamente'))
    expect(props.onRetry).toHaveBeenCalledTimes(1)
  })

  it('erro técnico não vaza a mensagem interna', () => {
    renderList({ tokens: undefined, error: new Error('relation "api_tokens" does not exist') })
    expect(page().textContent).not.toContain('api_tokens')
    expect(page().textContent).toContain('Não foi possível')
  })

  it('vazio: explica o que fazer e o botão cria o primeiro token', () => {
    const props = renderList({ tokens: [] })
    expect(page().textContent).toContain('Nenhum token ativo')
    click(buttonByText(page(), 'Criar primeiro token'))
    expect(props.onCreate).toHaveBeenCalledTimes(1)
  })

  it('vazio no limite do plano: não oferece o botão de criar', () => {
    renderList({ tokens: [], canCreate: false })
    expect(page().textContent).toContain('Nenhum token ativo')
    expect(page().textContent).not.toContain('Criar primeiro token')
  })

  it('vazio com "mostrar revogados" ligado muda o título', () => {
    renderList({ tokens: [], showingRevoked: true })
    expect(page().textContent).toContain('Nenhum token ainda')
  })
})

describe('TokenList: lista', () => {
  it('mostra nome, prefixo, escopos, quem criou e "Nunca usado"', () => {
    renderList()
    const text = page().textContent ?? ''
    expect(text).toContain('N8N produção')
    expect(text).toContain('dzp_live_ab12cd34…')
    expect(text).toContain('leads:read')
    expect(text).toContain('leads:write')
    expect(text).toContain('por Ana Souza')
    expect(text).toContain('Nunca usado')
    expect(text).toContain('Sem expiração')
    expect(text).toContain('Ativo')
  })

  it('nunca exibe um token completo (só o prefixo)', () => {
    renderList()
    expect(page().textContent).not.toMatch(/dzp_live_[0-9a-f]{64}/)
  })

  it('membro (sem showCreator) não vê o nome de quem criou', () => {
    renderList({ showCreator: false })
    expect(page().textContent).not.toContain('Ana Souza')
  })

  it('Revogar chama onRevoke com o token certo', () => {
    const props = renderList()
    click(buttonByLabel(page(), 'Revogar token N8N produção'))
    expect(props.onRevoke).toHaveBeenCalledWith(BASE)
  })

  it('token revogado não tem botão Revogar e aparece como Revogado', () => {
    renderList({ tokens: [{ ...BASE, status: 'revoked', revoked_at: '2026-10-02T10:00:00.000+00:00' }] })
    expect(page().textContent).toContain('Revogado')
    expect(page().querySelector('button[aria-label^="Revogar token"]')).toBeNull()
  })

  it('token expirado aparece como Expirado em vermelho e ainda pode ser revogado', () => {
    renderList({ tokens: [{ ...BASE, status: 'expired', expires_at: '2026-09-01T10:00:00.000+00:00' }] })
    expect(page().textContent).toContain('Expirado')
    expect(page().textContent).toMatch(/Expirou/)
    expect(page().querySelector('button[aria-label^="Revogar token"]')).not.toBeNull()
  })

  it('com muitos escopos mostra os 5 primeiros e expande com "+N escopos"', () => {
    const scopes = ['leads:read', 'leads:write', 'campaigns:read', 'forms:read', 'pipeline:read', 'groups:read', 'tags:read']
    renderList({ tokens: [{ ...BASE, scopes }] })
    expect(page().textContent).not.toContain('tags:read')
    click(buttonByText(page(), '+2 escopos'))
    expect(page().textContent).toContain('tags:read')
    expect(buttonByText(page(), 'Mostrar menos').getAttribute('aria-expanded')).toBe('true')
  })

  it('o botão Revogar do token em andamento fica desabilitado', () => {
    renderList({ revokingId: 't1' })
    expect(buttonByLabel(page(), 'Revogar token N8N produção').disabled).toBe(true)
  })
})
