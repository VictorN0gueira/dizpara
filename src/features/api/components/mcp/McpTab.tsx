import { useId, useState } from 'react'
import { Plus } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { useFocusReturn } from '../../hooks/useFocusReturn'
import { useMcpConnections, useMcpStatus, useRevokeMcpConnection, useSetMcpEnabled } from '../../hooks/useMcpConnections'
import type { CreatedApiToken, McpConnection } from '../../lib/apiSchemas'
import { Callout } from '../Callout'
import { ErrorState, ListSkeleton } from '../ListStates'
import { ToggleSwitch } from '../ToggleSwitch'
import { UsageMeter } from '../UsageMeter'
import { CreateMcpConnectionDialog } from './CreateMcpConnectionDialog'
import { McpConnectedDialog } from './McpConnectedDialog'
import { McpConnectInstructions } from './McpConnectInstructions'
import { McpConnectionList } from './McpConnectionList'
import { MCP_TOKEN_PLACEHOLDER } from '../../lib/apiConstants'

export function McpTab() {
  const { confirm, dialog } = useAlertDialog()
  const switchId = useId()
  const [showRevoked, setShowRevoked] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  // O segredo vive SÓ neste estado local, até o modal ser fechado. Nunca vai ao cache.
  const [created, setCreated] = useState<CreatedApiToken | null>(null)

  const focusReturn = useFocusReturn()
  const status = useMcpStatus()
  const connections = useMcpConnections(showRevoked)
  const revoke = useRevokeMcpConnection()
  const setEnabled = useSetMcpEnabled()

  // Suspensa continua sem revogação e o trigger do banco a conta contra o limite do plano.
  const activeCount = (connections.data ?? []).filter((c) => c.status === 'active' || c.status === 'suspended').length
  const atLimit = status.data ? activeCount >= status.data.limit : false
  const canUse = status.data?.enabled ?? false
  const planBlocks = status.data ? status.data.limit === 0 : false

  function handleRevoke(connection: McpConnection) {
    confirm({
      title: `Revogar a conexão "${connection.name}"?`,
      description: `O cliente que usa ${connection.token_prefix}… para de funcionar imediatamente e não há como desfazer. A revogação fica registrada no histórico de atividades.`,
      confirmLabel: 'Revogar conexão',
      variant: 'destructive',
      onConfirm: () => revoke.mutate(connection.id),
    })
  }

  function openCreate() {
    focusReturn.capture()
    setCreateOpen(true)
  }

  function handleCreated(connection: CreatedApiToken) {
    setCreateOpen(false)
    setCreated(connection)
  }

  if (status.isLoading) return <ListSkeleton rows={2} label="Carregando o status do MCP" />
  if (status.error && !status.data) {
    return <ErrorState title="Não foi possível carregar o status do MCP" message="Tente recarregar a página." onRetry={() => status.refetch()} isRetrying={status.isFetching} />
  }

  return (
    <section aria-labelledby="mcp-connections-title" className="space-y-5">
      {dialog}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-3">
          <div>
            <h3 id="mcp-connections-title" className="text-lg font-bold">Servidor MCP</h3>
            <p className="text-sm text-muted-foreground">Conecte um assistente de IA (Claude Code, Cursor, etc.) à sua organização via MCP, com os mesmos escopos de um token de API.</p>
          </div>
          {status.data && canUse && (
            <UsageMeter used={activeCount} limit={status.data.limit} noun={status.data.limit === 1 ? 'conexão ativa' : 'conexões ativas'} />
          )}
          {status.data && (
            <ToggleSwitch
              id={switchId}
              checked={status.data.org_enabled}
              onChange={(next) => setEnabled.mutate(next)}
              disabled={setEnabled.isPending}
              label={status.data.org_enabled ? 'MCP habilitado para esta organização' : 'MCP desabilitado para esta organização'}
            />
          )}
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <ToggleSwitch id={`${switchId}-revoked`} checked={showRevoked} onChange={setShowRevoked} label="Mostrar revogadas" />
          <Button
            type="button"
            onClick={openCreate}
            disabled={!canUse || atLimit}
            title={!canUse ? 'MCP indisponível para esta organização agora.' : atLimit ? 'Limite de conexões do plano atingido. Revogue uma conexão ou faça upgrade.' : undefined}
          >
            <Plus size={15} weight="bold" aria-hidden="true" />
            Criar conexão
          </Button>
        </div>
      </div>

      {!canUse && status.data && (
        <Callout tone={planBlocks ? 'warning' : 'info'}>
          {!status.data.org_enabled
            ? 'Você desligou o MCP para esta organização. Ligue o interruptor acima para voltar a criar conexões.'
            : planBlocks
              ? `O plano atual (${status.data.plan}) não inclui conexões MCP. Faça upgrade para usar.`
              : 'O servidor MCP está em acesso antecipado e ainda não foi liberado para esta organização.'}
        </Callout>
      )}

      {/* A lista (e a revogação) ficam visíveis mesmo com canUse=false -- desligar o MCP da org
          não pode impedir enxergar/revogar uma conexão específica já existente (achado HIGH da
          revisão: só a CRIAÇÃO de conexão nova depende de canUse/atLimit, igual TokenList). */}
      <McpConnectionList
        connections={connections.data}
        isLoading={connections.isLoading}
        error={connections.error}
        onRetry={() => connections.refetch()}
        isRetrying={connections.isFetching}
        onRevoke={handleRevoke}
        revokingId={revoke.isPending ? (revoke.variables ?? null) : null}
        showingRevoked={showRevoked}
        canCreate={canUse && !atLimit}
        onCreate={openCreate}
      />

      {canUse && (
        <details className="group rounded-2xl border bg-card p-4 open:pb-5 sm:p-5">
          <summary className="cursor-pointer text-sm font-semibold marker:text-muted-foreground">Como conectar um cliente (instruções gerais)</summary>
          <div className="mt-4">
            <McpConnectInstructions token={MCP_TOKEN_PLACEHOLDER} />
          </div>
        </details>
      )}

      <CreateMcpConnectionDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={handleCreated} onCloseAutoFocus={focusReturn.onCloseAutoFocus} />
      <McpConnectedDialog connection={created} onClose={() => setCreated(null)} onCloseAutoFocus={focusReturn.onCloseAutoFocus} />
    </section>
  )
}
