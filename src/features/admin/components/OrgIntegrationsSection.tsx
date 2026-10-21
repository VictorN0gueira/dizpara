// Fase 10 do plano mestre do servidor MCP (2026-10-21): visao do superadmin, por org, de
// tokens de API, conexoes MCP e webhooks -- nunca mostrada antes no painel. Le via
// get_org_api_integrations (leitura cross-org com audit log) e age via as 3 novas acoes de
// admin-actions, mesmo padrao do resto de AdminOrgDetail.tsx (adminRead/adminCall).
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CircleNotch, Key, Plugs, Prohibit, Warning, WebhooksLogo } from '@phosphor-icons/react'
import { adminCall, adminRead } from '@/shared/lib/admin'
import { Button } from '@/shared/ui/button'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { ToggleSwitch } from '@/features/api/components/ToggleSwitch'

interface ConnectionRow {
  id: string
  name: string
  token_prefix: string
  scopes: string[]
  kind: 'api' | 'mcp'
  created_at: string
  expires_at: string | null
  revoked_at: string | null
  last_used_at: string | null
}

interface WebhookRow {
  id: string
  name: string
  url: string
  status: 'active' | 'paused' | 'disabled'
  consecutive_failures: number
  last_success_at: string | null
  last_failure_at: string | null
  disabled_reason: string | null
  created_at: string
}

interface OrgApiIntegrations {
  api_tokens: ConnectionRow[]
  mcp_connections: ConnectionRow[]
  webhook_endpoints: WebhookRow[]
  mcp_org_enabled: boolean
  mcp_enabled_combined: boolean
}

function connectionStatus(row: ConnectionRow): 'active' | 'expired' | 'revoked' {
  if (row.revoked_at) return 'revoked'
  if (row.expires_at && new Date(row.expires_at) <= new Date()) return 'expired'
  return 'active'
}

const STATUS_LABEL: Record<'active' | 'expired' | 'revoked', string> = {
  active: 'Ativo',
  expired: 'Expirado',
  revoked: 'Revogado',
}

function ConnectionList({ rows, orgId }: { rows: ConnectionRow[]; orgId: string }) {
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const revoke = useMutation({
    mutationFn: (connectionId: string) => adminCall('admin_revoke_connection', { connection_id: connectionId }),
    onSuccess: () => {
      toast.success('Conexão revogada.')
      qc.invalidateQueries({ queryKey: ['admin-org-integrations', orgId] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  if (rows.length === 0) return <p className="text-sm text-muted-foreground px-6 py-4">Nenhuma.</p>
  return (
    <>
      {dialog}
      <div className="divide-y">
        {rows.map(row => {
          const status = connectionStatus(row)
          return (
            <div key={row.id} className="px-6 py-3 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{row.name}</p>
                <p className="text-xs text-muted-foreground font-mono">{row.token_prefix}… · {status === 'active' ? STATUS_LABEL.active : status === 'expired' ? STATUS_LABEL.expired : STATUS_LABEL.revoked} · {row.scopes.length} {row.scopes.length === 1 ? 'escopo' : 'escopos'}
                  {row.last_used_at && <> · último uso {new Date(row.last_used_at).toLocaleDateString('pt-BR')}</>}
                </p>
              </div>
              {status !== 'revoked' && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={revoke.isPending}
                  onClick={() => confirm({
                    title: `Revogar "${row.name}"?`,
                    description: `O cliente que usa ${row.token_prefix}… para de funcionar imediatamente. Fica registrado no audit log de admin.`,
                    confirmLabel: 'Revogar',
                    variant: 'destructive',
                    onConfirm: () => revoke.mutate(row.id),
                  })}
                  className="shrink-0 border-red-500/40 text-red-600 hover:bg-red-500/10"
                >
                  Revogar
                </Button>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}

export function OrgIntegrationsSection({ orgId }: { orgId: string }) {
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const [disablingWebhookId, setDisablingWebhookId] = useState<string | null>(null)

  const { data, isLoading, isError, error } = useQuery<OrgApiIntegrations>({
    queryKey: ['admin-org-integrations', orgId],
    queryFn: () => adminRead<OrgApiIntegrations>('get_org_api_integrations', { org_id: orgId }),
    enabled: !!orgId,
  })

  const setMcpEnabled = useMutation({
    mutationFn: (enabled: boolean) => adminCall('admin_set_org_mcp_enabled', { org_id: orgId, enabled }),
    onSuccess: () => {
      toast.success('Interruptor de MCP da org atualizado.')
      qc.invalidateQueries({ queryKey: ['admin-org-integrations', orgId] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const disableWebhook = useMutation({
    mutationFn: (endpointId: string) => adminCall('admin_disable_webhook_endpoint', { endpoint_id: endpointId }),
    onSuccess: () => {
      toast.success('Endpoint desativado.')
      qc.invalidateQueries({ queryKey: ['admin-org-integrations', orgId] })
    },
    onError: (e: Error) => toast.error(e.message),
    onSettled: () => setDisablingWebhookId(null),
  })

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      {dialog}
      <div className="px-6 py-4 border-b flex items-center gap-2">
        <Plugs size={16} className="text-sky-500" />
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Integrações (API, Webhooks, MCP)</p>
      </div>

      {isLoading && <div className="py-6 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/50" /></div>}
      {isError && (
        <p className="px-6 py-4 text-sm text-muted-foreground flex items-center gap-2">
          <Warning size={14} className="text-amber-500" /> Não foi possível carregar: {error instanceof Error ? error.message : 'erro desconhecido'}
        </p>
      )}

      {data && (
        <>
          <div className="px-6 py-3 border-b flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Key size={14} className="text-muted-foreground" />
              <p className="text-sm font-semibold">Tokens de API ({data.api_tokens.length})</p>
            </div>
          </div>
          <ConnectionList rows={data.api_tokens} orgId={orgId} />

          <div className="px-6 py-3 border-t border-b flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Plugs size={14} className="text-muted-foreground" />
              <p className="text-sm font-semibold">Conexões MCP ({data.mcp_connections.length})</p>
            </div>
            <ToggleSwitch
              checked={data.mcp_org_enabled}
              onChange={(next) => setMcpEnabled.mutate(next)}
              disabled={setMcpEnabled.isPending}
              label={data.mcp_org_enabled ? 'Habilitado pela org' : 'Desabilitado pela org'}
            />
          </div>
          {!data.mcp_enabled_combined && (
            <p className="px-6 py-2 text-xs text-muted-foreground bg-muted/30">
              MCP indisponível pra esta org agora (plano não inclui, ou rollout global ainda não liberou) — independente do interruptor acima.
            </p>
          )}
          <ConnectionList rows={data.mcp_connections} orgId={orgId} />

          <div className="px-6 py-3 border-t flex items-center gap-2">
            <WebhooksLogo size={14} className="text-muted-foreground" />
            <p className="text-sm font-semibold">Webhooks ({data.webhook_endpoints.length})</p>
          </div>
          {data.webhook_endpoints.length === 0 ? (
            <p className="text-sm text-muted-foreground px-6 py-4">Nenhum.</p>
          ) : (
            <div className="divide-y">
              {data.webhook_endpoints.map(wh => (
                <div key={wh.id} className="px-6 py-3 flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{wh.name}</p>
                    <p className="text-xs text-muted-foreground truncate">{wh.url}</p>
                    <p className="text-xs text-muted-foreground">
                      {wh.status === 'active' ? 'Ativo' : wh.status === 'paused' ? 'Pausado' : 'Desativado'}
                      {wh.consecutive_failures > 0 && <> · {wh.consecutive_failures} falhas seguidas</>}
                      {wh.disabled_reason && <> · {wh.disabled_reason}</>}
                    </p>
                  </div>
                  {wh.status !== 'disabled' && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={disableWebhook.isPending && disablingWebhookId === wh.id}
                      onClick={() => confirm({
                        title: `Desativar o endpoint "${wh.name}"?`,
                        description: 'Nenhum evento novo será entregue até a organização reativar manualmente. Fica registrado no audit log de admin.',
                        confirmLabel: 'Desativar',
                        variant: 'destructive',
                        onConfirm: () => { setDisablingWebhookId(wh.id); disableWebhook.mutate(wh.id) },
                      })}
                      className="shrink-0 border-red-500/40 text-red-600 hover:bg-red-500/10"
                    >
                      <Prohibit size={12} /> Desativar
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
