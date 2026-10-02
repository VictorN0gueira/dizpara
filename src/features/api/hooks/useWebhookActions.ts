import { useState } from 'react'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import type { WebhookCardActions } from '../components/webhooks/WebhookCard'
import type { WebhookEndpoint } from '../lib/apiSchemas'
import { useApiErrorToast } from './useApiErrorToast'
import { useDeleteWebhook, usePingWebhook, useRotateWebhookSecret, useUpdateWebhook } from './useApiWebhooks'

interface WebhookActionHandlers {
  onEdit: (endpoint: WebhookEndpoint) => void
  onOpenDeliveries: (endpoint: WebhookEndpoint) => void
  /** Chamado com o segredo novo depois de girar (o pai o exibe uma única vez). */
  onSecretRotated: (endpoint: WebhookEndpoint, secret: string) => void
}

/**
 * Ações de cada card de endpoint (pausar/reativar, teste, girar segredo, excluir) com
 * as confirmações. Centraliza as mutações pra a aba só cuidar do layout.
 */
export function useWebhookActions({ onEdit, onOpenDeliveries, onSecretRotated }: WebhookActionHandlers) {
  const { confirm, dialog } = useAlertDialog()
  const reportError = useApiErrorToast()
  const rotate = useRotateWebhookSecret()
  const setStatus = useUpdateWebhook('Status do endpoint atualizado.')
  const ping = usePingWebhook()
  const remove = useDeleteWebhook()
  const [rotatingId, setRotatingId] = useState<string | null>(null)

  async function rotateSecret(endpoint: WebhookEndpoint) {
    // O segredo antigo já é invalidado no servidor: enquanto gira, o card fica bloqueado
    // (nada de segunda rotação por cima) e o menu mostra que há algo em andamento.
    setRotatingId(endpoint.id)
    try {
      const result = await rotate.run(endpoint.id)
      onSecretRotated(endpoint, result.secret)
    } catch (error) {
      reportError(error)
    } finally {
      setRotatingId(null)
    }
  }

  const actions: WebhookCardActions = {
    onOpenDeliveries,
    onEdit,
    onPing: (endpoint) => ping.mutate(endpoint.id),
    onSetStatus: (endpoint, status) => setStatus.mutate({ endpointId: endpoint.id, status }),
    onRotate: (endpoint) => confirm({
      title: `Girar o segredo de "${endpoint.name}"?`,
      description: 'O segredo atual deixa de valer imediatamente. Atualize o seu receptor com o novo segredo, senão a verificação da assinatura das próximas chamadas vai falhar.',
      confirmLabel: 'Girar segredo',
      variant: 'default',
      onConfirm: () => { void rotateSecret(endpoint) },
    }),
    onDelete: (endpoint) => confirm({
      title: `Excluir o endpoint "${endpoint.name}"?`,
      description: 'Os eventos deixam de ser enviados e o segredo e todo o histórico de entregas são apagados. Não há como desfazer.',
      confirmLabel: 'Excluir endpoint',
      variant: 'destructive',
      onConfirm: () => remove.mutate(endpoint.id),
    }),
  }

  // Endpoint com uma ação em andamento (teste, exclusão, giro, status): o card bloqueia o menu.
  const busyId =
    (ping.isPending && ping.variables) ||
    (remove.isPending && remove.variables) ||
    (setStatus.isPending && setStatus.variables?.endpointId) ||
    rotatingId ||
    null

  return { actions, dialog, busyId }
}
