import { useState, useEffect, useId } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Eye, EyeSlash, Lock, Plus, X } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/shared/lib/supabase'
import { CustomSelect } from '@/shared/ui/custom-select'
import type { McpToolPayload } from './types'

const inputCls =
  'w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300 dark:focus:ring-slate-600'
const labelCls = 'block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1'
const fieldCls = 'flex flex-col'

type Props = {
  nodeId: string
  payload: McpToolPayload
  orgId?: string
  onChangeData: (nodeId: string, newData: Record<string, unknown>) => void
}

type McpServer = { id: string; name: string }
type McpTool = { name: string; description?: string; inputSchema: Record<string, unknown> }
type AuthType = 'none' | 'bearer' | 'basic' | 'custom_headers' | 'oauth_client_credentials'

const AUTH_TYPES: Array<{ key: AuthType; label: string }> = [
  { key: 'none', label: 'Sem autenticação' },
  { key: 'bearer', label: 'Bearer token' },
  { key: 'basic', label: 'Basic' },
  { key: 'custom_headers', label: 'Headers custom' },
  { key: 'oauth_client_credentials', label: 'OAuth' },
]

export function McpToolConfigPanel({ nodeId, payload, orgId, onChangeData }: Props) {
  const serverNameId = useId()
  const serverUrlId = useId()
  const bearerTokenId = useId()
  const basicUsernameId = useId()
  const basicPasswordId = useId()
  const oauthClientIdId = useId()
  const oauthClientSecretId = useId()
  const oauthTokenUrlId = useId()
  const oauthScopeId = useId()

  const [showAddServer, setShowAddServer] = useState(false)
  const [serverName, setServerName] = useState('')
  const [serverUrl, setServerUrl] = useState('')
  const [authType, setAuthType] = useState<AuthType>('none')

  const [bearerToken, setBearerToken] = useState('')
  const [bearerVisible, setBearerVisible] = useState(false)
  const [basicUsername, setBasicUsername] = useState('')
  const [basicPassword, setBasicPassword] = useState('')
  const [basicPasswordVisible, setBasicPasswordVisible] = useState(false)
  const [customHeaders, setCustomHeaders] = useState<Array<{ id: string; name: string; value: string }>>([
    { id: crypto.randomUUID(), name: '', value: '' },
  ])
  const [oauthClientId, setOauthClientId] = useState('')
  const [oauthClientSecret, setOauthClientSecret] = useState('')
  const [oauthSecretVisible, setOauthSecretVisible] = useState(false)
  const [oauthTokenUrl, setOauthTokenUrl] = useState('')
  const [oauthScope, setOauthScope] = useState('')

  const [savingServer, setSavingServer] = useState(false)

  const [tools, setTools] = useState<McpTool[]>([])
  const [discovering, setDiscovering] = useState(false)
  const [discoverError, setDiscoverError] = useState('')

  useEffect(() => {
    if (payload.mcp_server_id) {
      discoverTools(payload.mcp_server_id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- roda só na montagem para descobrir ferramentas de um nó já configurado; discoverTools é intencionalmente omitido
  }, [])

  const { data: servers = [], refetch: refetchServers, isError: serversError } = useQuery<McpServer[]>({
    queryKey: ['mcp-servers', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('mcp_servers')
        .select('id, name')
        .eq('org_id', orgId!)
        .order('name')
      if (error) throw error
      return data ?? []
    },
    enabled: !!orgId,
  })

  function patchPayload(fields: Partial<McpToolPayload>) {
    onChangeData(nodeId, { payload: { ...payload, ...fields } })
  }

  async function discoverTools(serverId: string) {
    setDiscovering(true)
    setDiscoverError('')
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        setDiscoverError('Sessão expirada. Faça login novamente.')
        return
      }
      const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
      const res = await fetch(`${SUPABASE_URL}/functions/v1/mcp-discover-tools`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mcp_server_id: serverId }),
      })
      const json = await res.json()
      if (!res.ok) {
        setDiscoverError(json.error ?? 'Erro ao descobrir ferramentas')
        setTools([])
        return
      }
      setTools(json.tools ?? [])
    } catch {
      setDiscoverError('Erro de conexão ao descobrir ferramentas')
      setTools([])
    } finally {
      setDiscovering(false)
    }
  }

  function handleServerChange(serverId: string) {
    patchPayload({ mcp_server_id: serverId, mcp_tool_name: undefined, mcp_input_schema: undefined })
    setTools([])
    setDiscoverError('')
    if (serverId) discoverTools(serverId)
  }

  function handleToolChange(toolName: string) {
    const selected = tools.find((t) => t.name === toolName)
    patchPayload({
      mcp_tool_name: toolName,
      mcp_input_schema: selected?.inputSchema ?? {},
      tool_description: selected?.description,
    })
  }

  function addCustomHeaderRow() {
    setCustomHeaders((rows) => [...rows, { id: crypto.randomUUID(), name: '', value: '' }])
  }

  function removeCustomHeaderRow(id: string) {
    setCustomHeaders((rows) => rows.filter((row) => row.id !== id))
  }

  function updateCustomHeaderRow(id: string, field: 'name' | 'value', value: string) {
    setCustomHeaders((rows) => rows.map((row) => (row.id === id ? { ...row, [field]: value } : row)))
  }

  async function handleSaveServer() {
    if (!serverName.trim()) {
      toast.error('Informe um nome para o servidor')
      return
    }
    if (!serverUrl.trim()) {
      toast.error('Informe a URL do servidor')
      return
    }
    if (!orgId) {
      toast.error('Organização não encontrada')
      return
    }
    setSavingServer(true)
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        toast.error('Sessão expirada. Faça login novamente.')
        return
      }
      const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
      const res = await fetch(`${SUPABASE_URL}/functions/v1/save-mcp-server`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: serverName.trim(),
          url: serverUrl.trim(),
          auth_type: authType,
          bearer_token: bearerToken,
          basic_username: basicUsername,
          basic_password: basicPassword,
          custom_headers: customHeaders
            .filter((h) => h.name.trim() && h.value.trim())
            .map((h) => ({ name: h.name, value: h.value })),
          oauth_client_id: oauthClientId,
          oauth_client_secret: oauthClientSecret,
          oauth_token_url: oauthTokenUrl,
          oauth_scope: oauthScope,
        }),
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        toast.error(err.error ?? 'Erro ao salvar servidor MCP')
        return
      }
      const result = (await res.json()) as { id?: string }
      await refetchServers()
      if (result.id) {
        handleServerChange(result.id)
      }
      setServerName('')
      setServerUrl('')
      setAuthType('none')
      setBearerToken('')
      setBasicUsername('')
      setBasicPassword('')
      setCustomHeaders([{ id: crypto.randomUUID(), name: '', value: '' }])
      setOauthClientId('')
      setOauthClientSecret('')
      setOauthTokenUrl('')
      setOauthScope('')
      setShowAddServer(false)
      toast.success('Servidor MCP salvo com segurança')
    } catch {
      toast.error('Erro ao salvar servidor MCP')
    } finally {
      setSavingServer(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className={fieldCls}>
        <label className={labelCls}>Servidor MCP</label>
        {serversError ? (
          <p className="text-xs text-red-600 bg-red-50 rounded-lg px-3 py-2">Erro ao carregar servidores MCP — tente recarregar a página.</p>
        ) : servers.length > 0 ? (
          <CustomSelect
            value={payload.mcp_server_id ?? ''}
            onValueChange={handleServerChange}
            options={servers.map((s) => ({ value: s.id, label: s.name }))}
            placeholder="Selecionar servidor…"
            size="sm"
          />
        ) : (
          <p className="text-xs text-slate-400 dark:text-slate-500 bg-slate-50 dark:bg-slate-800 rounded-lg px-3 py-2">Nenhum servidor MCP cadastrado.</p>
        )}

        {!showAddServer && (
          <button
            type="button"
            onClick={() => setShowAddServer(true)}
            className="mt-1.5 text-xs text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 self-start"
          >
            + Adicionar servidor
          </button>
        )}

        {showAddServer && (
          <div className="mt-2 flex flex-col gap-2 border border-slate-200 dark:border-slate-700 rounded-lg p-3 bg-slate-50 dark:bg-slate-800">
            <div className={fieldCls}>
              <label className={labelCls} htmlFor={serverNameId}>Nome do servidor</label>
              <input
                id={serverNameId}
                className={inputCls}
                type="text"
                placeholder="Ex.: Servidor MCP de suporte"
                value={serverName}
                onChange={(e) => setServerName(e.target.value)}
              />
            </div>
            <div className={fieldCls}>
              <label className={labelCls} htmlFor={serverUrlId}>URL do servidor</label>
              <input
                id={serverUrlId}
                className={inputCls}
                type="text"
                placeholder="https://…"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
              />
            </div>

            <div className={fieldCls}>
              <label className={labelCls} id={`${serverNameId}-auth-label`}>Autenticação</label>
              <div className="flex flex-wrap gap-1" role="radiogroup" aria-labelledby={`${serverNameId}-auth-label`}>
                {AUTH_TYPES.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    role="radio"
                    aria-checked={authType === t.key}
                    onClick={() => setAuthType(t.key)}
                    className={`text-[11px] px-2.5 py-1 rounded-md border transition-colors ${
                      authType === t.key
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {authType === 'none' && (
              <p className="text-[11px] text-slate-400 dark:text-slate-500">Endpoint público — não envia credencial.</p>
            )}

            {authType === 'bearer' && (
              <div className={fieldCls}>
                <label className={labelCls} htmlFor={bearerTokenId}>Token</label>
                <div className="relative">
                  <input
                    id={bearerTokenId}
                    className={`${inputCls} pr-10`}
                    type={bearerVisible ? 'text' : 'password'}
                    value={bearerToken}
                    onChange={(e) => setBearerToken(e.target.value)}
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => setBearerVisible((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300"
                    aria-label={bearerVisible ? 'Ocultar token' : 'Mostrar token'}
                  >
                    {bearerVisible ? <EyeSlash size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
            )}

            {authType === 'basic' && (
              <>
                <div className={fieldCls}>
                  <label className={labelCls} htmlFor={basicUsernameId}>Usuário</label>
                  <input id={basicUsernameId} className={inputCls} type="text" value={basicUsername} onChange={(e) => setBasicUsername(e.target.value)} />
                </div>
                <div className={fieldCls}>
                  <label className={labelCls} htmlFor={basicPasswordId}>Senha</label>
                  <div className="relative">
                    <input
                      id={basicPasswordId}
                      className={`${inputCls} pr-10`}
                      type={basicPasswordVisible ? 'text' : 'password'}
                      value={basicPassword}
                      onChange={(e) => setBasicPassword(e.target.value)}
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      onClick={() => setBasicPasswordVisible((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300"
                      aria-label={basicPasswordVisible ? 'Ocultar senha' : 'Mostrar senha'}
                    >
                      {basicPasswordVisible ? <EyeSlash size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
              </>
            )}

            {authType === 'custom_headers' && (
              <div className={fieldCls}>
                <label className={labelCls}>Headers</label>
                <div className="flex flex-col gap-1.5">
                  {customHeaders.map((row) => (
                    <div key={row.id} className="flex gap-1.5">
                      <input
                        className={inputCls}
                        type="text"
                        placeholder="Nome (ex.: X-Api-Key)"
                        aria-label="Nome do header"
                        value={row.name}
                        onChange={(e) => updateCustomHeaderRow(row.id, 'name', e.target.value)}
                      />
                      <input
                        className={inputCls}
                        type="text"
                        placeholder="Valor"
                        aria-label="Valor do header"
                        value={row.value}
                        onChange={(e) => updateCustomHeaderRow(row.id, 'value', e.target.value)}
                      />
                      <button
                        type="button"
                        onClick={() => removeCustomHeaderRow(row.id)}
                        className="text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-400 px-1"
                        aria-label="Remover header"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={addCustomHeaderRow}
                  className="mt-1.5 flex items-center gap-1 text-[11px] text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 self-start"
                >
                  <Plus size={12} /> Adicionar header
                </button>
              </div>
            )}

            {authType === 'oauth_client_credentials' && (
              <>
                <div className={fieldCls}>
                  <label className={labelCls} htmlFor={oauthClientIdId}>Client ID</label>
                  <input id={oauthClientIdId} className={inputCls} type="text" value={oauthClientId} onChange={(e) => setOauthClientId(e.target.value)} />
                </div>
                <div className={fieldCls}>
                  <label className={labelCls} htmlFor={oauthClientSecretId}>Client Secret</label>
                  <div className="relative">
                    <input
                      id={oauthClientSecretId}
                      className={`${inputCls} pr-10`}
                      type={oauthSecretVisible ? 'text' : 'password'}
                      value={oauthClientSecret}
                      onChange={(e) => setOauthClientSecret(e.target.value)}
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      onClick={() => setOauthSecretVisible((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300"
                      aria-label={oauthSecretVisible ? 'Ocultar client secret' : 'Mostrar client secret'}
                    >
                      {oauthSecretVisible ? <EyeSlash size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
                <div className={fieldCls}>
                  <label className={labelCls} htmlFor={oauthTokenUrlId}>Token URL</label>
                  <input id={oauthTokenUrlId} className={inputCls} type="text" placeholder="https://…/oauth/token" value={oauthTokenUrl} onChange={(e) => setOauthTokenUrl(e.target.value)} />
                </div>
                <div className={fieldCls}>
                  <label className={labelCls} htmlFor={oauthScopeId}>Scope (opcional)</label>
                  <input id={oauthScopeId} className={inputCls} type="text" value={oauthScope} onChange={(e) => setOauthScope(e.target.value)} />
                </div>
              </>
            )}

            {authType !== 'none' && (
              <p className="flex items-center gap-1 mt-1 text-[11px] text-slate-400 dark:text-slate-500">
                <Lock size={11} />
                Credenciais armazenadas com segurança (Vault). Nunca aparecem nos logs.
              </p>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleSaveServer}
                disabled={savingServer}
                className="flex-1 text-xs bg-blue-600 text-white rounded-lg py-1.5 hover:bg-blue-700 disabled:opacity-50 transition-colors"
              >
                {savingServer ? 'Salvando…' : 'Salvar'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddServer(false)
                  setServerName('')
                  setServerUrl('')
                }}
                className="flex-1 text-xs border border-slate-200 dark:border-slate-700 rounded-lg py-1.5 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
              >
                Cancelar
              </button>
            </div>
          </div>
        )}
      </div>

      {payload.mcp_server_id && (
        <div className={fieldCls}>
          <div className="flex items-center justify-between mb-1">
            <label className={labelCls} style={{ marginBottom: 0 }}>Ferramenta</label>
            <button
              type="button"
              onClick={() => discoverTools(payload.mcp_server_id!)}
              disabled={discovering}
              className="text-[11px] text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 disabled:opacity-50"
            >
              {discovering ? 'Buscando…' : 'Recarregar ferramentas'}
            </button>
          </div>
          {discoverError && <p className="text-[11px] text-red-600 dark:text-red-400 mb-1">{discoverError}</p>}
          {tools.length > 0 ? (
            <CustomSelect
              value={payload.mcp_tool_name ?? ''}
              onValueChange={handleToolChange}
              options={tools.map((t) => ({ value: t.name, label: t.name, sublabel: t.description }))}
              placeholder="Selecionar ferramenta…"
              size="sm"
            />
          ) : (
            !discovering && !discoverError && (
              <p className="text-xs text-slate-400 dark:text-slate-500 bg-slate-50 dark:bg-slate-800 rounded-lg px-3 py-2">
                Nenhuma ferramenta descoberta ainda.
              </p>
            )
          )}
        </div>
      )}
    </div>
  )
}
