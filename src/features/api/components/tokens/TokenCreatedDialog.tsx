import { useMemo } from 'react'
import { buildCurl } from '../../lib/codeSamples'
import type { CreatedApiToken } from '../../lib/apiSchemas'
import { expiryInfo } from '../../lib/format'
import { CodeBlock } from '../CodeBlock'
import { SecretRevealDialog } from '../SecretRevealDialog'

interface TokenCreatedDialogProps {
  /** Token recém-criado (com o segredo) ou null com o modal fechado. */
  token: CreatedApiToken | null
  onClose: () => void
  onCloseAutoFocus?: (event: Event) => void
}

/** "Copie agora": exibe o token UMA vez, com um cURL pronto e como colar no Postman/N8N. */
export function TokenCreatedDialog({ token, onClose, onCloseAutoFocus }: TokenCreatedDialogProps) {
  // O exemplo com o token real só existe enquanto o modal estiver aberto.
  const curl = useMemo(
    () => (token ? buildCurl({ method: 'GET', path: '/me', token: token.token }) : ''),
    [token],
  )

  if (!token) return null
  return (
    <SecretRevealDialog
      key={token.token}
      open
      title="Token criado"
      description={`"${token.name}" (${token.scopes.length} ${token.scopes.length === 1 ? 'escopo' : 'escopos'}). ${expiryInfo(token.expires_at).label}.`}
      secretLabel="Token de API"
      secret={token.token}
      confirmLabel="Já copiei o token e guardei em um local seguro"
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <div className="space-y-2">
        <p className="text-sm font-semibold">Teste agora</p>
        <p className="text-xs text-muted-foreground">
          Cole no terminal. Se voltar 200 com os dados da sua organização, está funcionando.
        </p>
        <CodeBlock title="cURL: GET /me" language="bash" code={curl} maxHeightClass="max-h-40" />
      </div>
      <div className="grid gap-3 text-xs leading-relaxed sm:grid-cols-2">
        <div className="rounded-xl border bg-muted/40 p-3">
          <p className="mb-1 font-bold">No Postman</p>
          <p className="text-muted-foreground">
            Aba <strong className="text-foreground">Authorization</strong> → Auth Type <strong className="text-foreground">Bearer Token</strong> → cole o token no campo Token.
          </p>
        </div>
        <div className="rounded-xl border bg-muted/40 p-3">
          <p className="mb-1 font-bold">No N8N</p>
          <p className="text-muted-foreground">
            Nó <strong className="text-foreground">HTTP Request</strong> → Authentication: Generic Credential Type → <strong className="text-foreground">Header Auth</strong> → Name <code className="font-mono">Authorization</code>, Value <code className="font-mono">Bearer</code> + espaço + o token.
          </p>
        </div>
      </div>
    </SecretRevealDialog>
  )
}
