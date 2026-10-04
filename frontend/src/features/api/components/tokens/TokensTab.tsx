import { useId, useState } from 'react'
import { Plus } from '@phosphor-icons/react'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { useApiTokens, useRevokeApiToken } from '../../hooks/useApiTokens'
import { useFocusReturn } from '../../hooks/useFocusReturn'
import { resolveApiLimits } from '../../lib/apiLimits'
import type { ApiToken, CreatedApiToken } from '../../lib/apiSchemas'
import { ToggleSwitch } from '../ToggleSwitch'
import { UsageMeter } from '../UsageMeter'
import { CreateTokenDialog } from './CreateTokenDialog'
import { TokenCreatedDialog } from './TokenCreatedDialog'
import { TokenList } from './TokenList'

export function TokensTab() {
  const { org, plan, isAdmin } = useOrg()
  const { confirm, dialog } = useAlertDialog()
  const switchId = useId()
  const [showRevoked, setShowRevoked] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  // O segredo vive SÓ neste estado local, até o modal ser fechado. Nunca vai ao cache.
  const [created, setCreated] = useState<CreatedApiToken | null>(null)

  const focusReturn = useFocusReturn()
  const tokens = useApiTokens(showRevoked)
  const revoke = useRevokeApiToken()
  const limits = resolveApiLimits(org, plan)
  // Suspenso continua sem revogação e o trigger do banco o conta contra o limite do plano.
  const activeCount = (tokens.data ?? []).filter((token) => token.status === 'active' || token.status === 'suspended').length
  const atLimit = activeCount >= limits.tokens

  function handleRevoke(token: ApiToken) {
    confirm({
      title: `Revogar o token "${token.name}"?`,
      description: `A integração que usa ${token.token_prefix}… para de funcionar imediatamente e não há como desfazer. A revogação fica registrada no histórico de atividades.`,
      confirmLabel: 'Revogar token',
      variant: 'destructive',
      onConfirm: () => revoke.mutate(token.id),
    })
  }

  function openCreate() {
    focusReturn.capture()
    setCreateOpen(true)
  }

  function handleCreated(token: CreatedApiToken) {
    setCreateOpen(false)
    setCreated(token)
  }

  return (
    <section aria-labelledby="api-tokens-title" className="space-y-5">
      {dialog}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-3">
          <div>
            <h3 id="api-tokens-title" className="text-lg font-bold">Tokens de API</h3>
            <p className="text-sm text-muted-foreground">Cada integração usa o seu próprio token, com escopos e validade definidos.</p>
          </div>
          {/* Sem lista (carregando ou com erro) não há contagem confiável: não mostra "0 de N". */}
          {tokens.data && (
            <UsageMeter
              used={activeCount}
              limit={limits.tokens}
              noun={limits.tokens === 1 ? 'token ativo' : 'tokens ativos'}
              partialNote={isAdmin ? undefined : 'Você vê só os seus tokens. O limite vale para toda a organização.'}
            />
          )}
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <ToggleSwitch id={switchId} checked={showRevoked} onChange={setShowRevoked} label="Mostrar revogados" />
          <Button
            type="button"
            onClick={openCreate}
            disabled={atLimit}
            title={atLimit ? 'Limite de tokens do plano atingido. Revogue um token ou faça upgrade.' : undefined}
          >
            <Plus size={15} weight="bold" aria-hidden="true" />
            Criar token
          </Button>
        </div>
      </div>

      <TokenList
        tokens={tokens.data}
        isLoading={tokens.isLoading}
        error={tokens.error}
        onRetry={() => tokens.refetch()}
        isRetrying={tokens.isFetching}
        showCreator={isAdmin}
        onRevoke={handleRevoke}
        revokingId={revoke.isPending ? (revoke.variables ?? null) : null}
        showingRevoked={showRevoked}
        canCreate={!atLimit}
        onCreate={openCreate}
      />

      <CreateTokenDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={handleCreated} onCloseAutoFocus={focusReturn.onCloseAutoFocus} />
      <TokenCreatedDialog token={created} onClose={() => setCreated(null)} onCloseAutoFocus={focusReturn.onCloseAutoFocus} />
    </section>
  )
}
