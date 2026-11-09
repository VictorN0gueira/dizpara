import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CircleNotch, LockKey, Plugs } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { apiRpc, errorMessage } from '../../lib/apiRpc'
import { ScopePicker } from '../tokens/ScopePicker'
import { Callout } from '../Callout'
import { ErrorState } from '../ListStates'

// Tela de consentimento OAuth 2.1 do servidor MCP (/mcp/autorizar, Plano 3/N -- Task 5,
// docs/superpowers/plans/2026-10-21-mcp-server-plan-3-oauth.md). Chega aqui via redirect do
// backend (/oauth/authorize, Task 3), que já validou client_id/redirect_uri/PKCE antes de
// redirecionar -- MAS esta própria URL pode ser acessada direto (sem passar pelo backend), então
// o fluxo de "Cancelar" nunca confia cegamente no redirect_uri da query string: ele confirma com
// mcp_oauth_client_allows_redirect (migration 621) antes de montar a URL de retorno. O fluxo de
// "Aprovar" já é protegido indiretamente -- create_mcp_authorization_code (620) valida a mesma
// coisa no servidor e nunca devolve um code se não bater, então um redirect_uri forjado nunca
// chega a navegar o usuário pra lugar nenhum.
//
// Sem PermissionRoute na rota (App.tsx) -- a checagem de permissão é feita AQUI, via
// list_grantable_api_scopes(): quem não tem can_manage_api_tokens vê uma mensagem clara em vez de
// um formulário que pareceria funcional mas falharia ao clicar em "Aprovar" (Review Focus #5).

interface OAuthRequest {
  clientId: string
  redirectUri: string
  codeChallenge: string
  state: string | null
  resource: string | null
  requestedScopes: string[]
}

function parseOAuthRequest(params: URLSearchParams): OAuthRequest | null {
  const clientId = params.get('client_id')?.trim() ?? ''
  const redirectUri = params.get('redirect_uri')?.trim() ?? ''
  const codeChallenge = params.get('code_challenge')?.trim() ?? ''
  if (!clientId || !redirectUri || !codeChallenge) return null
  return {
    clientId,
    redirectUri,
    codeChallenge,
    state: params.get('state'),
    resource: params.get('resource'),
    requestedScopes: (params.get('scope') ?? '').split(/\s+/).filter(Boolean),
  }
}

/** Monta a URL de retorno (redirect_uri + query params extras), sem reescrever o que já estava lá. */
function appendParams(redirectUri: string, extra: Record<string, string | null | undefined>): string {
  const url = new URL(redirectUri)
  for (const [key, value] of Object.entries(extra)) {
    // `!= null` (não `if (value)`): um `state=''` explícito na query precisa ser ecoado de volta
    // tal qual, não tratado como se fosse ausente -- só `null`/`undefined` (de fato "não veio") são pulados.
    if (value != null) url.searchParams.set(key, value)
  }
  return url.toString()
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'load-error'; message: string }
  | { kind: 'no-permission' }
  | { kind: 'ready'; grantable: ReadonlySet<string> }
  | { kind: 'blocked' }

function CenteredCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <div className="w-full max-w-lg space-y-5 rounded-3xl border bg-card p-6 shadow-sm sm:p-8">
        {children}
      </div>
    </div>
  )
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Para onde o código de autorização vai depois de aprovar. `null` quando o redirect_uri nem é uma URL (aí a aprovação falha no servidor). */
function describeDestination(redirectUri: string): { host: string; isLoopback: boolean } | null {
  try {
    const url = new URL(redirectUri)
    return { host: url.host, isLoopback: LOOPBACK_HOSTS.has(url.hostname) }
  } catch {
    return null
  }
}

function Header({ clientId, redirectUri }: { clientId: string; redirectUri: string }) {
  // O cadastro de cliente OAuth é público (RFC 7591): qualquer pessoa registra um cliente com o próprio redirect_uri e manda o link ao
  // dono da conta. O client_id sozinho não diz nada ao usuário; o destino real do código é o que permite reconhecer o golpe.
  // O host mostrado é confiável no caminho de aprovar: create_mcp_authorization_code só emite o código se o redirect_uri bater
  // exatamente com o registrado (migration 620).
  const destination = describeDestination(redirectUri)
  return (
    <div className="space-y-2 text-center">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-brand text-white shadow-md">
        <Plugs size={22} weight="fill" aria-hidden="true" />
      </div>
      <h1 className="text-lg font-bold">Autorizar aplicativo</h1>
      <p className="text-sm text-muted-foreground">
        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-medium">{clientId}</code> quer se conectar à sua conta DizPara.
      </p>
      {destination && (
        <div className="text-left">
          {/* Sem `role`: é conteúdo estático, e o role="status" desta tela é o da mensagem de permissão (o teste e o leitor de tela dependem disso). */}
          <Callout tone={destination.isLoopback ? 'info' : 'warning'}>
            Se você aprovar, o acesso será entregue em <strong className="break-all font-mono">{destination.host}</strong>.
            {' '}Aprove só se você acabou de iniciar esta conexão no aplicativo que usa esse endereço; se não reconhece, feche esta aba.
          </Callout>
        </div>
      )}
    </div>
  )
}

export default function McpConsentPage() {
  const [searchParams] = useSearchParams()
  // useMemo (não uma chamada direta a cada render): `request` precisa ser a MESMA referência
  // entre renders pra poder entrar na dependência de `loadScopes` abaixo sem causar um loop --
  // parseOAuthRequest em si não é puro o bastante pra confiar em igualdade estrutural, só
  // searchParams muda quando a navegação muda de verdade.
  const request = useMemo(() => parseOAuthRequest(searchParams), [searchParams])

  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [selectedScopes, setSelectedScopes] = useState<string[]>([])
  const [isApproving, setIsApproving] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  // Usuário navegou pra outra página do app (a rota fica dentro do AppLayout normal, com
  // sidebar/header -- não é uma tela isolada) enquanto Aprovar/Cancelar ainda tinham uma RPC em
  // voo: sem essa checagem, a promise resolve depois do componente já ter sido desmontado e
  // `window.location.href` forçaria uma navegação (possivelmente pra um domínio de terceiro) a
  // partir de onde quer que o usuário tenha ido, sem explicação nenhuma.
  const isMountedRef = useRef(true)
  useEffect(() => { isMountedRef.current = true; return () => { isMountedRef.current = false } }, [])

  // Backstop síncrono pros guards de `isApproving`/`isCancelling` abaixo (achado da revisão: um
  // estado de `useState`, lido por closure, só reflete o clique anterior depois que o React
  // processa aquele clique -- cobre qualquer clique real do navegador (que o React já serializa
  // antes do próximo evento), mas não um double-fire sintético na MESMA closure/tick, ex. dois
  // `fireEvent.click()` sem um `act()`/render no meio. Uma `ref` mutada de forma síncrona na 1ª
  // linha de CADA handler fecha essa janela de verdade, pra qualquer um dos dois lados (Aprovar
  // cria recurso; Cancelar é idempotente, mas compartilha a mesma trava por simplicidade).
  const actionInFlightRef = useRef(false)

  const loadScopes = useCallback(() => {
    if (!request) return
    setPhase({ kind: 'loading' })
    apiRpc.listGrantableScopes().then((grantableList) => {
      if (!isMountedRef.current) return
      if (grantableList.length === 0) {
        setPhase({ kind: 'no-permission' })
        return
      }
      const grantable = new Set(grantableList)
      setSelectedScopes(request.requestedScopes.filter((scope) => grantable.has(scope)))
      setPhase({ kind: 'ready', grantable })
    }).catch((err: unknown) => {
      if (!isMountedRef.current) return
      setPhase({ kind: 'load-error', message: errorMessage(err) })
    })
  }, [request])

  useEffect(() => { loadScopes() }, [loadScopes])

  async function handleApprove() {
    if (!request || phase.kind !== 'ready' || isApproving || actionInFlightRef.current) return
    actionInFlightRef.current = true
    setIsApproving(true)
    setActionError(null)
    let createdConnectionId: string | null = null
    try {
      const connection = await apiRpc.createMcpConnection({
        name: `Conectado via ${request.clientId}`,
        scopes: selectedScopes,
        expiresInDays: 1,
      })
      createdConnectionId = connection.id
      const code = await apiRpc.createMcpAuthorizationCode({
        connectionId: connection.id,
        plaintextToken: connection.token,
        clientId: request.clientId,
        redirectUri: request.redirectUri,
        codeChallenge: request.codeChallenge,
        resource: request.resource ?? undefined,
      })
      if (!isMountedRef.current) return
      window.location.href = appendParams(request.redirectUri, { code, state: request.state })
    } catch (err) {
      // A conexão MCP já foi criada (token válido), mas a troca pelo authorization_code falhou --
      // fica uma conexão órfã sem nenhuma forma de ser revogada manualmente ainda (a tela de
      // gerenciar conexões MCP é uma fase futura do plano). Best-effort: tenta limpar, mas o erro
      // original é sempre mostrado ao usuário, mesmo que a limpeza também falhe.
      if (createdConnectionId) {
        try {
          await apiRpc.revokeToken(createdConnectionId)
        } catch (cleanupErr) {
          // Best-effort: não esconde a falha de limpeza, mas também não sobrepõe o erro real mostrado ao usuário (ver catch externo abaixo).
          console.error('Falha ao revogar conexão MCP órfã após erro em create_mcp_authorization_code:', cleanupErr)
        }
      }
      actionInFlightRef.current = false
      if (!isMountedRef.current) return
      setActionError(errorMessage(err))
      setIsApproving(false)
    }
  }

  async function handleCancel() {
    if (!request || isCancelling || actionInFlightRef.current) return
    actionInFlightRef.current = true
    setIsCancelling(true)
    setActionError(null)
    let allowed = false
    try {
      allowed = await apiRpc.mcpOauthClientAllowsRedirect(request.clientId, request.redirectUri)
    } catch {
      allowed = false
    }
    if (!isMountedRef.current) return
    if (!allowed) {
      actionInFlightRef.current = false
      setPhase({ kind: 'blocked' })
      setIsCancelling(false)
      return
    }
    try {
      window.location.href = appendParams(request.redirectUri, { error: 'access_denied', state: request.state })
    } catch (err) {
      // Se montar a URL de retorno falhar por algum motivo (redirect_uri com formato que `new URL`
      // recusa), nunca deixa o botão travado em "isCancelling=true" pra sempre sem explicação nenhuma.
      // console.error (achado da revisão): sem log, uma falha aqui nunca deixaria rastro nenhum pra
      // debugar -- o irmão deste catch em handleApprove (limpeza de conexão órfã) já loga.
      console.error('Falha ao montar a URL de retorno em handleCancel:', err)
      actionInFlightRef.current = false
      setPhase({ kind: 'blocked' })
      setIsCancelling(false)
    }
  }

  if (!request) {
    return (
      <CenteredCard>
        <ErrorState
          title="Link de autorização inválido"
          message="Este link está incompleto ou foi copiado incorretamente. Peça ao aplicativo para iniciar a conexão novamente."
        />
      </CenteredCard>
    )
  }

  const canCancel = phase.kind !== 'loading' && phase.kind !== 'blocked'

  return (
    <CenteredCard>
      <Header clientId={request.clientId} redirectUri={request.redirectUri} />

      {phase.kind === 'loading' && (
        <div role="status" aria-label="Carregando" className="animate-pulse space-y-2">
          <div className="h-14 rounded-xl bg-muted" />
          <div className="h-14 rounded-xl bg-muted" />
        </div>
      )}

      {phase.kind === 'load-error' && (
        <ErrorState message={phase.message || 'Não foi possível carregar suas permissões.'} onRetry={loadScopes} />
      )}

      {phase.kind === 'no-permission' && (
        <Callout tone="warning" role="status">
          <span className="inline-flex items-center gap-1.5 font-semibold">
            <LockKey size={14} weight="fill" aria-hidden="true" />
            Você não tem permissão para autorizar aplicativos.
          </span>
          <p className="mt-1">Peça ao proprietário da conta para liberar a permissão de gerenciar conexões de API, ou para autorizar este aplicativo.</p>
        </Callout>
      )}

      {phase.kind === 'blocked' && (
        <ErrorState title="Não foi possível continuar com segurança" message="Não conseguimos confirmar este aplicativo. Feche esta aba e tente novamente a partir dele." />
      )}

      {phase.kind === 'ready' && (
        <>
          <ScopePicker value={selectedScopes} onChange={setSelectedScopes} grantable={phase.grantable} disabled={isApproving} />
          {actionError && <Callout tone="danger" role="alert">{actionError}</Callout>}
        </>
      )}

      <div className="flex items-center justify-end gap-2 pt-2">
        {canCancel && (
          <Button type="button" variant="ghost" onClick={handleCancel} disabled={isApproving || isCancelling}>
            Cancelar
          </Button>
        )}
        {phase.kind === 'ready' && (
          <Button type="button" onClick={handleApprove} disabled={isApproving || isCancelling}>
            {isApproving ? <><CircleNotch size={15} className="animate-spin" aria-hidden="true" />Autorizando...</> : 'Aprovar'}
          </Button>
        )}
      </div>
    </CenteredCard>
  )
}
