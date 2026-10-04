import { useState } from 'react'
import { LockKey, Plus, WebhooksLogo } from '@phosphor-icons/react'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { useApiWebhooks } from '../../hooks/useApiWebhooks'
import { useFocusReturn } from '../../hooks/useFocusReturn'
import { useWebhookActions } from '../../hooks/useWebhookActions'
import { resolveApiLimits } from '../../lib/apiLimits'
import { errorMessage } from '../../lib/apiRpc'
import type { CreatedWebhook, WebhookEndpoint } from '../../lib/apiSchemas'
import { EmptyState, ErrorState, ListSkeleton } from '../ListStates'
import { UsageMeter } from '../UsageMeter'
import { DeliveriesDrawer } from './DeliveriesDrawer'
import { WebhookCard } from './WebhookCard'
import { WebhookFormDialog } from './WebhookFormDialog'
import { WebhookSecretDialog, type WebhookSecretReveal } from './WebhookSecretDialog'

/** Só owner/admin gerenciam webhooks (regra das RPCs); os demais veem o motivo, não um erro. */
function RestrictedNotice() {
  return (
    <EmptyState
      icon={<LockKey size={28} weight="duotone" aria-hidden="true" />}
      title="Webhooks são gerenciados por owner e admin"
      description="Peça a um administrador da organização para registrar o endpoint. Você continua podendo criar tokens de API e consultar a documentação na aba Referência."
    />
  )
}

export function WebhooksTab() {
  const { isAdmin } = useOrg()
  return isAdmin ? <WebhooksManager /> : <RestrictedNotice />
}

function WebhooksManager() {
  const { org, plan } = useOrg()
  const endpoints = useApiWebhooks(true)
  const focusReturn = useFocusReturn()
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<WebhookEndpoint | null>(null)
  const [reveal, setReveal] = useState<WebhookSecretReveal | null>(null)
  const [deliveriesFor, setDeliveriesFor] = useState<WebhookEndpoint | null>(null)

  function openForm(endpoint: WebhookEndpoint | null) {
    focusReturn.capture()
    setEditing(endpoint)
    setFormOpen(true)
  }

  const { actions, dialog, busyId } = useWebhookActions({
    onEdit: openForm,
    onOpenDeliveries: (endpoint) => {
      focusReturn.capture()
      setDeliveriesFor(endpoint)
    },
    onSecretRotated: (endpoint, secret) => setReveal({ kind: 'rotated', endpointName: endpoint.name, secret }),
  })

  function handleCreated(created: CreatedWebhook) {
    setFormOpen(false)
    setReveal({ kind: 'created', endpointName: created.name, secret: created.secret })
  }

  const limit = resolveApiLimits(org, plan).webhookEndpoints
  const list = endpoints.data ?? []
  const atLimit = list.length >= limit

  return (
    <section aria-labelledby="api-webhooks-title" className="space-y-5">
      {dialog}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-3">
          <div>
            <h3 id="api-webhooks-title" className="text-lg font-bold">Webhooks de saída</h3>
            <p className="text-sm text-muted-foreground">O DizPara avisa o seu sistema quando algo acontece, com cada chamada assinada.</p>
          </div>
          {endpoints.data && <UsageMeter used={list.length} limit={limit} noun={limit === 1 ? 'endpoint' : 'endpoints'} />}
        </div>
        <Button type="button" onClick={() => openForm(null)} disabled={atLimit} title={atLimit ? 'Limite de endpoints do plano atingido. Exclua um endpoint ou faça upgrade.' : undefined}>
          <Plus size={15} weight="bold" aria-hidden="true" />
          Registrar endpoint
        </Button>
      </div>

      {endpoints.isLoading ? (
        <ListSkeleton label="Carregando endpoints" />
      ) : endpoints.error && !endpoints.data ? (
        <ErrorState title="Não foi possível carregar os endpoints" message={errorMessage(endpoints.error)} onRetry={() => { void endpoints.refetch() }} isRetrying={endpoints.isFetching} />
      ) : list.length === 0 ? (
        <EmptyState
          icon={<WebhooksLogo size={28} weight="duotone" aria-hidden="true" />}
          title="Nenhum endpoint registrado"
          description="Registre a URL do seu sistema e escolha os eventos (lead criado, mensagem recebida, campanha concluída...). O DizPara faz um POST assinado a cada evento, com novas tentativas automáticas se falhar."
          action={<Button type="button" onClick={() => openForm(null)}><Plus size={15} weight="bold" aria-hidden="true" />Registrar primeiro endpoint</Button>}
        />
      ) : (
        <ul className="space-y-3" aria-label="Endpoints de webhook">
          {list.map((endpoint) => (
            <WebhookCard key={endpoint.id} endpoint={endpoint} isBusy={busyId === endpoint.id} {...actions} />
          ))}
        </ul>
      )}

      <WebhookFormDialog open={formOpen} onOpenChange={setFormOpen} endpoint={editing} onCreated={handleCreated} onCloseAutoFocus={focusReturn.onCloseAutoFocus} />
      <WebhookSecretDialog reveal={reveal} onClose={() => setReveal(null)} onCloseAutoFocus={focusReturn.onCloseAutoFocus} />
      <DeliveriesDrawer endpoint={deliveriesFor} onClose={() => setDeliveriesFor(null)} onCloseAutoFocus={focusReturn.onCloseAutoFocus} />
    </section>
  )
}
