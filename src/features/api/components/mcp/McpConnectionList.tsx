import { Plugs, Plus } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { errorMessage } from '../../lib/apiRpc'
import type { McpConnection } from '../../lib/apiSchemas'
import { EmptyState, ErrorState, ListSkeleton } from '../ListStates'
import { McpConnectionCard } from './McpConnectionCard'

interface McpConnectionListProps {
  connections: readonly McpConnection[] | undefined
  isLoading: boolean
  error: unknown
  onRetry: () => void
  isRetrying: boolean
  onRevoke: (connection: McpConnection) => void
  revokingId: string | null
  /** "Mostrar revogadas" está ligado? Muda só o título do estado vazio. */
  showingRevoked: boolean
  canCreate: boolean
  onCreate: () => void
}

/** Lista de conexões MCP com os 4 estados: carregando, erro (com retry), vazio e lista. Puramente visual. */
export function McpConnectionList({
  connections, isLoading, error, onRetry, isRetrying, onRevoke, revokingId, showingRevoked, canCreate, onCreate,
}: McpConnectionListProps) {
  if (isLoading) return <ListSkeleton label="Carregando conexões" />
  // Falha de atualização em segundo plano não esconde a lista que já está na tela.
  if (error && !connections) {
    return <ErrorState title="Não foi possível carregar as conexões" message={errorMessage(error)} onRetry={onRetry} isRetrying={isRetrying} />
  }
  if (!connections || connections.length === 0) {
    return (
      <EmptyState
        icon={<Plugs size={28} weight="duotone" aria-hidden="true" />}
        title={showingRevoked ? 'Nenhuma conexão ainda' : 'Nenhuma conexão ativa'}
        description="Crie uma conexão para usar um cliente de IA (Claude Code, Cursor, etc.) com os dados da sua organização. Cada conexão tem escopos e validade próprios e pode ser revogada a qualquer momento."
        action={canCreate ? (
          <Button type="button" onClick={onCreate}>
            <Plus size={15} weight="bold" aria-hidden="true" />
            Criar primeira conexão
          </Button>
        ) : undefined}
      />
    )
  }
  return (
    <ul className="space-y-3" aria-label="Conexões MCP">
      {connections.map((connection) => (
        <McpConnectionCard key={connection.id} connection={connection} onRevoke={onRevoke} isRevoking={revokingId === connection.id} />
      ))}
    </ul>
  )
}
