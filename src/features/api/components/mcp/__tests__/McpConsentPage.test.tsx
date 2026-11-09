import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'

// Tela de consentimento OAuth /mcp/autorizar (Plano 3/N, Task 5). react-dom/client + act (sem
// @testing-library/react, que não é dependência deste projeto -- mesmo padrão dos outros testes de
// componente desta base, ex. BulkSiteEnrichButton.test.tsx).
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const apiRpcMock = vi.hoisted(() => ({
  listGrantableScopes: vi.fn(),
  createMcpConnection: vi.fn(),
  createMcpAuthorizationCode: vi.fn(),
  mcpOauthClientAllowsRedirect: vi.fn(),
  revokeToken: vi.fn(),
}))

vi.mock('../../../lib/apiRpc', () => ({
  apiRpc: apiRpcMock,
  errorMessage: (err: unknown) => (err instanceof Error ? err.message : 'Não foi possível concluir a operação. Verifique sua conexão e tente novamente.'),
}))

import McpConsentPage from '../McpConsentPage'

const CODE_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
const REDIRECT_URI = 'https://chatgpt.com/connector_platform_oauth_redirect'
const CLIENT_ID = 'mcp_client_abc123'

function buildSearch(overrides: Record<string, string | undefined> = {}): string {
  const base: Record<string, string | undefined> = {
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    code_challenge: CODE_CHALLENGE,
    code_challenge_method: 'S256',
    state: 'xyz123',
    resource: 'https://mcp.dizpara.com',
    scope: 'leads:read campaigns:send',
    ...overrides,
  }
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) params.set(key, value)
  }
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

let container: HTMLDivElement
let root: Root
let location: { href: string }

async function renderPage(search: string) {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[`/mcp/autorizar${search}`]}>
        <McpConsentPage />
      </MemoryRouter>,
    )
  })
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim().startsWith(text)) as HTMLButtonElement | undefined
}

function checkboxFor(scope: string): HTMLInputElement | undefined {
  const row = Array.from(container.querySelectorAll('code')).find((code) => code.textContent === scope)
  return row?.closest('div.flex.items-start')?.querySelector('input[type="checkbox"]') as HTMLInputElement | undefined
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)

  location = { href: 'https://app.dizpara.com/mcp/autorizar' }
  Object.defineProperty(window, 'location', { configurable: true, writable: true, value: location })

  apiRpcMock.listGrantableScopes.mockReset().mockResolvedValue(['leads:read', 'leads:write'])
  apiRpcMock.createMcpConnection.mockReset()
  apiRpcMock.createMcpAuthorizationCode.mockReset()
  apiRpcMock.mcpOauthClientAllowsRedirect.mockReset()
  apiRpcMock.revokeToken.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

describe('McpConsentPage: request inválida', () => {
  it('client_id e redirect_uri ausentes -> mensagem de erro, nenhum formulário, nenhuma RPC chamada', async () => {
    await renderPage(buildSearch({ client_id: undefined, redirect_uri: undefined }))
    expect(container.textContent).toContain('Link de autorização inválido')
    expect(buttonByText('Aprovar')).toBeUndefined()
    expect(container.querySelector('input[type="checkbox"]')).toBeNull()
    expect(apiRpcMock.listGrantableScopes).not.toHaveBeenCalled()
  })

  it('client_id e redirect_uri malformados (string vazia) -> mesma mensagem de erro', async () => {
    await renderPage(buildSearch({ client_id: '', redirect_uri: '  ' }))
    expect(container.textContent).toContain('Link de autorização inválido')
    expect(apiRpcMock.listGrantableScopes).not.toHaveBeenCalled()
  })

  it('code_challenge ausente -> também tratado como request inválida (PKCE é obrigatório)', async () => {
    await renderPage(buildSearch({ code_challenge: undefined }))
    expect(container.textContent).toContain('Link de autorização inválido')
    expect(apiRpcMock.listGrantableScopes).not.toHaveBeenCalled()
  })
})

describe('McpConsentPage: permissão (Review Focus #5)', () => {
  it('usuário sem can_manage_api_tokens vê mensagem de permissão, nunca o ScopePicker', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue([])
    await renderPage(buildSearch())
    expect(container.textContent).toContain('Você não tem permissão para autorizar aplicativos')
    expect(container.querySelector('input[type="checkbox"]')).toBeNull()
    expect(buttonByText('Aprovar')).toBeUndefined()
    // É uma mensagem informativa de estado (não um erro de ação disparado pelo usuário) --
    // role="status" (não "alert", reservado ao Callout de actionError) pra leitor de tela anunciar sem roubar foco.
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Você não tem permissão para autorizar aplicativos')
  })
})

describe('McpConsentPage: formulário de consentimento', () => {
  it('usuário com permissão vê o client_id e os escopos pedidos pré-selecionados (dentro do grantable)', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue(['leads:read', 'leads:write', 'campaigns:read'])
    // scope pedido: leads:read campaigns:send -- só leads:read é grantable, campaigns:send não é.
    await renderPage(buildSearch({ scope: 'leads:read campaigns:send' }))
    expect(container.textContent).toContain(CLIENT_ID)
    expect(checkboxFor('leads:read')?.checked).toBe(true)
    expect(checkboxFor('leads:write')?.checked).toBe(false)
    // campaigns:send não é grantable: tem que EXISTIR na tela (regressão real seria sumir o
    // checkbox inteiro), aparecer desabilitado e nunca marcado -- as 3 asserções são
    // independentes de propósito (um "?? false" sozinho passaria igual se o elemento nem
    // existisse, mascarando exatamente essa regressão).
    const campaignsSend = checkboxFor('campaigns:send')
    expect(campaignsSend).toBeDefined()
    expect(campaignsSend?.checked).toBe(false)
    expect(campaignsSend?.disabled).toBe(true)
    expect(buttonByText('Aprovar')).toBeDefined()
  })

  it('scope totalmente ausente da query (nem a chave aparece): vira array vazio, formulário carrega normal com 0 escopos pré-selecionados', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue(['leads:read', 'leads:write'])
    await renderPage(buildSearch({ scope: undefined }))

    expect(container.textContent).toContain(CLIENT_ID)
    expect(checkboxFor('leads:read')?.checked).toBe(false)
    expect(checkboxFor('leads:write')?.checked).toBe(false)
    expect(buttonByText('Aprovar')).toBeDefined()
  })

  // O cadastro de cliente OAuth é público: o client_id sozinho não deixa o usuário reconhecer um golpe, o destino do código deixa.
  it('mostra para onde o acesso será entregue (host do redirect_uri), antes de qualquer botão', async () => {
    await renderPage(buildSearch({ redirect_uri: 'https://evil.example.com/cb?x=1' }))
    expect(container.textContent).toContain('será entregue em')
    expect(container.textContent).toContain('evil.example.com')
    // só o host, nunca o caminho: a pessoa decide pelo domínio
    expect(container.textContent).not.toContain('/cb?x=1')
  })

  it('redirect_uri de loopback (cliente local): mostra o host com a porta', async () => {
    await renderPage(buildSearch({ redirect_uri: 'http://localhost:8765/callback' }))
    expect(container.textContent).toContain('será entregue em')
    expect(container.textContent).toContain('localhost:8765')
  })

  it('redirect_uri que nem é URL: não mostra aviso de destino e a tela não quebra', async () => {
    await renderPage(buildSearch({ redirect_uri: 'isto não é uma url' }))
    expect(container.textContent).not.toContain('será entregue em')
    expect(container.textContent).toContain(CLIENT_ID)
    expect(buttonByText('Aprovar')).toBeDefined()
  })

  it('aprovar chama create_mcp_connection, depois create_mcp_authorization_code, depois redireciona com code e state', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue(['leads:read'])
    apiRpcMock.createMcpConnection.mockResolvedValue({
      id: 'conn-1', token: 'dzp_mcp_plaintext_token', token_prefix: 'dzp_mcp_pl', name: 'x', scopes: ['leads:read'], expires_at: null, organization_id: 'org-1',
    })
    apiRpcMock.createMcpAuthorizationCode.mockResolvedValue('authcode-xyz')
    await renderPage(buildSearch({ scope: 'leads:read' }))

    await act(async () => { buttonByText('Aprovar')?.click() })

    expect(apiRpcMock.createMcpConnection).toHaveBeenCalledWith(
      expect.objectContaining({ scopes: ['leads:read'], expiresInDays: 1 }),
    )
    expect(apiRpcMock.createMcpAuthorizationCode).toHaveBeenCalledWith({
      connectionId: 'conn-1',
      plaintextToken: 'dzp_mcp_plaintext_token',
      clientId: CLIENT_ID,
      redirectUri: REDIRECT_URI,
      codeChallenge: CODE_CHALLENGE,
      resource: 'https://mcp.dizpara.com',
    })
    expect(location.href).toBe(`${REDIRECT_URI}?code=authcode-xyz&state=xyz123`)
  })

  it('falha em create_mcp_authorization_code depois de create_mcp_connection ter sucesso: limpa a conexão órfã e mostra o erro, sem redirecionar', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue(['leads:read'])
    apiRpcMock.createMcpConnection.mockResolvedValue({
      id: 'conn-orfa', token: 'dzp_mcp_plaintext_token', token_prefix: 'dzp_mcp_pl', name: 'x', scopes: ['leads:read'], expires_at: null, organization_id: 'org-1',
    })
    apiRpcMock.createMcpAuthorizationCode.mockRejectedValue(new Error('client_id ou redirect_uri inválido'))
    apiRpcMock.revokeToken.mockResolvedValue(undefined)
    await renderPage(buildSearch({ scope: 'leads:read' }))

    await act(async () => { buttonByText('Aprovar')?.click() })

    expect(apiRpcMock.revokeToken).toHaveBeenCalledWith('conn-orfa')
    expect(location.href).toBe('https://app.dizpara.com/mcp/autorizar')
    expect(container.textContent).toContain('client_id ou redirect_uri inválido')
  })

  it('se a limpeza da conexão órfã também falhar, ainda assim mostra o erro original (nunca esconde)', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue(['leads:read'])
    apiRpcMock.createMcpConnection.mockResolvedValue({
      id: 'conn-orfa-2', token: 'tok', token_prefix: 'dzp_mcp_pl', name: 'x', scopes: ['leads:read'], expires_at: null, organization_id: 'org-1',
    })
    apiRpcMock.createMcpAuthorizationCode.mockRejectedValue(new Error('erro original da troca'))
    apiRpcMock.revokeToken.mockRejectedValue(new Error('revoke também falhou'))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    await renderPage(buildSearch({ scope: 'leads:read' }))

    await act(async () => { buttonByText('Aprovar')?.click() })

    expect(container.textContent).toContain('erro original da troca')
    expect(container.textContent).not.toContain('revoke também falhou')
    expect(consoleError).toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it('se create_mcp_connection falhar, nunca chama create_mcp_authorization_code nem tenta limpar nada', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue(['leads:read'])
    apiRpcMock.createMcpConnection.mockRejectedValue(new Error('Limite de conexões MCP do plano atingido'))
    await renderPage(buildSearch({ scope: 'leads:read' }))

    await act(async () => { buttonByText('Aprovar')?.click() })

    expect(apiRpcMock.createMcpAuthorizationCode).not.toHaveBeenCalled()
    expect(apiRpcMock.revokeToken).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Limite de conexões MCP do plano atingido')
  })
})

describe('McpConsentPage: negar (Cancelar)', () => {
  it('redireciona para redirect_uri com error=access_denied e o state original, sem chamar nenhuma RPC de criação', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue(['leads:read'])
    apiRpcMock.mcpOauthClientAllowsRedirect.mockResolvedValue(true)
    await renderPage(buildSearch())

    await act(async () => { buttonByText('Cancelar')?.click() })

    expect(apiRpcMock.mcpOauthClientAllowsRedirect).toHaveBeenCalledWith(CLIENT_ID, REDIRECT_URI)
    expect(apiRpcMock.createMcpConnection).not.toHaveBeenCalled()
    expect(apiRpcMock.createMcpAuthorizationCode).not.toHaveBeenCalled()
    expect(location.href).toBe(`${REDIRECT_URI}?error=access_denied&state=xyz123`)
  })

  it('redirect_uri que não bate com o client registrado: NUNCA redireciona, mostra erro de segurança', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue(['leads:read'])
    apiRpcMock.mcpOauthClientAllowsRedirect.mockResolvedValue(false)
    await renderPage(buildSearch())

    await act(async () => { buttonByText('Cancelar')?.click() })

    expect(location.href).toBe('https://app.dizpara.com/mcp/autorizar')
    expect(container.textContent).toContain('Não foi possível continuar com segurança')
  })

  it('falha ao validar o redirect_uri (erro de rede/RPC): também nunca redireciona', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue(['leads:read'])
    apiRpcMock.mcpOauthClientAllowsRedirect.mockRejectedValue(new Error('timeout'))
    await renderPage(buildSearch())

    await act(async () => { buttonByText('Cancelar')?.click() })

    expect(location.href).toBe('https://app.dizpara.com/mcp/autorizar')
    expect(container.textContent).toContain('Não foi possível continuar com segurança')
  })

  it('sem state na query: a URL de retorno não ganha um &state= do nada', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue(['leads:read'])
    apiRpcMock.mcpOauthClientAllowsRedirect.mockResolvedValue(true)
    await renderPage(buildSearch({ state: undefined }))

    await act(async () => { buttonByText('Cancelar')?.click() })

    expect(location.href).toBe(`${REDIRECT_URI}?error=access_denied`)
    expect(location.href).not.toContain('state')
  })

  it('state="" explícito na query é ecoado de volta tal qual (não tratado como ausente)', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue(['leads:read'])
    apiRpcMock.mcpOauthClientAllowsRedirect.mockResolvedValue(true)
    await renderPage(buildSearch({ state: '' }))

    await act(async () => { buttonByText('Cancelar')?.click() })

    const url = new URL(location.href)
    expect(url.searchParams.has('state')).toBe(true)
    expect(url.searchParams.get('state')).toBe('')
  })
})

describe('McpConsentPage: reentrância (actionInFlightRef, achado Important da revisão final)', () => {
  // `isApproving`/`isCancelling` (useState) só refletem o clique anterior depois que o React
  // processa aquele clique -- não fecham a janela de um double-fire SÍNCRONO (duas chamadas de
  // clique na MESMA closure/tick, antes de qualquer `await`/render intermediário). Só a ref
  // mutada sincronamente na 1ª linha de cada handler (`actionInFlightRef`) bloqueia isso de
  // verdade. Dois `dispatchEvent` dentro do MESMO `act()` (sem await entre eles) reproduzem
  // exatamente essa janela -- diferente de `buttonByText(...)?.click()` duas vezes em dois
  // `act()` separados, que já passaria mesmo sem a ref (o React reconciliaria o `disabled` entre
  // os dois).
  it('double-click síncrono em Aprovar: create_mcp_connection é chamado exatamente 1 vez, não 2', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue(['leads:read'])
    apiRpcMock.createMcpConnection.mockResolvedValue({
      id: 'conn-1', token: 'dzp_mcp_plaintext_token', token_prefix: 'dzp_mcp_pl', name: 'x', scopes: ['leads:read'], expires_at: null, organization_id: 'org-1',
    })
    apiRpcMock.createMcpAuthorizationCode.mockResolvedValue('authcode-xyz')
    await renderPage(buildSearch({ scope: 'leads:read' }))

    await act(async () => {
      const btn = buttonByText('Aprovar')!
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(apiRpcMock.createMcpConnection).toHaveBeenCalledTimes(1)
  })

  it('double-click síncrono em Cancelar: mcp_oauth_client_allows_redirect é chamado exatamente 1 vez, não 2', async () => {
    apiRpcMock.listGrantableScopes.mockResolvedValue(['leads:read'])
    apiRpcMock.mcpOauthClientAllowsRedirect.mockResolvedValue(true)
    await renderPage(buildSearch())

    await act(async () => {
      const btn = buttonByText('Cancelar')!
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(apiRpcMock.mcpOauthClientAllowsRedirect).toHaveBeenCalledTimes(1)
  })
})
