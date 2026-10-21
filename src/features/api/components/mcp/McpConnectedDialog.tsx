import type { CreatedApiToken } from '../../lib/apiSchemas'
import { expiryInfo } from '../../lib/format'
import { SecretRevealDialog } from '../SecretRevealDialog'
import { McpConnectInstructions } from './McpConnectInstructions'

interface McpConnectedDialogProps {
  /** Conexão recém-criada (com o segredo) ou null com o modal fechado. */
  connection: CreatedApiToken | null
  onClose: () => void
  onCloseAutoFocus?: (event: Event) => void
}

/** "Copie agora": exibe o token da conexão UMA vez, com as instruções de conexão por cliente. */
export function McpConnectedDialog({ connection, onClose, onCloseAutoFocus }: McpConnectedDialogProps) {
  if (!connection) return null
  return (
    <SecretRevealDialog
      key={connection.token}
      open
      title="Conexão criada"
      description={`"${connection.name}" (${connection.scopes.length} ${connection.scopes.length === 1 ? 'escopo' : 'escopos'}). ${expiryInfo(connection.expires_at).label}.`}
      secretLabel="Token da conexão MCP"
      secret={connection.token}
      confirmLabel="Já copiei o token e guardei em um local seguro"
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <McpConnectInstructions token={connection.token} />
    </SecretRevealDialog>
  )
}
