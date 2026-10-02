import { Key, Plus } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { errorMessage } from '../../lib/apiRpc'
import type { ApiToken } from '../../lib/apiSchemas'
import { EmptyState, ErrorState, ListSkeleton } from '../ListStates'
import { TokenCard } from './TokenCard'

interface TokenListProps {
  tokens: readonly ApiToken[] | undefined
  isLoading: boolean
  error: unknown
  onRetry: () => void
  isRetrying: boolean
  showCreator: boolean
  onRevoke: (token: ApiToken) => void
  revokingId: string | null
  /** "Mostrar revogados" está ligado? Muda só o título do estado vazio. */
  showingRevoked: boolean
  canCreate: boolean
  onCreate: () => void
}

/** Lista de tokens com os 4 estados: carregando, erro (com retry), vazio e lista. Puramente visual. */
export function TokenList({
  tokens, isLoading, error, onRetry, isRetrying, showCreator, onRevoke, revokingId, showingRevoked, canCreate, onCreate,
}: TokenListProps) {
  if (isLoading) return <ListSkeleton label="Carregando tokens" />
  // Falha de atualização em segundo plano não esconde a lista que já está na tela.
  if (error && !tokens) {
    return <ErrorState title="Não foi possível carregar os tokens" message={errorMessage(error)} onRetry={onRetry} isRetrying={isRetrying} />
  }
  if (!tokens || tokens.length === 0) {
    return (
      <EmptyState
        icon={<Key size={28} weight="duotone" aria-hidden="true" />}
        title={showingRevoked ? 'Nenhum token ainda' : 'Nenhum token ativo'}
        description="Crie um token para conectar o Postman, o N8N, o Make ou o seu próprio sistema aos dados da sua organização. Cada token tem escopos e validade próprios e pode ser revogado a qualquer momento."
        action={canCreate ? (
          <Button type="button" onClick={onCreate}>
            <Plus size={15} weight="bold" aria-hidden="true" />
            Criar primeiro token
          </Button>
        ) : undefined}
      />
    )
  }
  return (
    <ul className="space-y-3" aria-label="Tokens de API">
      {tokens.map((token) => (
        <TokenCard key={token.id} token={token} showCreator={showCreator} onRevoke={onRevoke} isRevoking={revokingId === token.id} />
      ))}
    </ul>
  )
}
