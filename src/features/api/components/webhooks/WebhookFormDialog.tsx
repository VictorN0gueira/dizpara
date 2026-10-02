import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { CircleNotch, WebhooksLogo } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { useApiErrorToast } from '../../hooks/useApiErrorToast'
import { useCreateWebhook, useUpdateWebhook } from '../../hooks/useApiWebhooks'
import type { CreatedWebhook, WebhookEndpoint } from '../../lib/apiSchemas'
import { API_WEBHOOK_EVENT_IDS } from '../../lib/apiWebhookEvents'
import { emptyWebhookForm, webhookFormSchema, type WebhookForm } from '../../lib/webhookForm'
import { Callout } from '../Callout'
import { EventPicker } from './EventPicker'

function initialValues(endpoint: WebhookEndpoint | null): WebhookForm {
  if (!endpoint) return emptyWebhookForm()
  return {
    name: endpoint.name,
    url: endpoint.url,
    // Evento que deixou de existir no catálogo não tem checkbox pra desmarcar: some da edição.
    events: endpoint.events.filter((event) => API_WEBHOOK_EVENT_IDS.includes(event)),
  }
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null
  return <p id={id} role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">{message}</p>
}

interface FormBodyProps {
  endpoint: WebhookEndpoint | null
  isPending: boolean
  onSubmit: (values: WebhookForm) => Promise<void>
  onCancel: () => void
}

/** Montado a cada abertura do diálogo (Radix desmonta o conteúdo ao fechar): o formulário nasce limpo, sem efeito de reset. */
function WebhookFormBody({ endpoint, isPending, onSubmit, onCancel }: FormBodyProps) {
  const isEdit = endpoint !== null
  const { register, control, handleSubmit, formState: { errors } } = useForm<WebhookForm>({
    resolver: zodResolver(webhookFormSchema),
    defaultValues: initialValues(endpoint),
  })

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5 sm:p-7">
        <DialogHeader className="mb-0 pr-6">
          <div className="mb-1 flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-brand text-white shadow-md">
            <WebhooksLogo size={22} weight="fill" aria-hidden="true" />
          </div>
          <DialogTitle className="text-xl">{isEdit ? 'Editar endpoint' : 'Registrar endpoint'}</DialogTitle>
          <DialogDescription>O DizPara envia um POST assinado para a sua URL a cada evento escolhido.</DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="api-webhook-name">Nome</Label>
          <Input id="api-webhook-name" autoComplete="off" maxLength={100} placeholder="Ex.: CRM interno" aria-invalid={!!errors.name} aria-describedby="api-webhook-name-error" {...register('name')} />
          <FieldError id="api-webhook-name-error" message={errors.name?.message} />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="api-webhook-url">URL do endpoint</Label>
          <Input id="api-webhook-url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://seu-sistema.com.br/webhooks/dizpara" className="font-mono text-xs" aria-invalid={!!errors.url} aria-describedby="api-webhook-url-hint api-webhook-url-error" {...register('url')} />
          <p id="api-webhook-url-hint" className="text-xs text-muted-foreground">Precisa ser HTTPS e pública, sem usuário e senha na URL.</p>
          <FieldError id="api-webhook-url-error" message={errors.url?.message} />
        </div>

        <div className="space-y-2">
          <p className="text-sm font-semibold">Eventos</p>
          <Controller control={control} name="events" render={({ field }) => <EventPicker value={field.value} onChange={field.onChange} disabled={isPending} />} />
          <FieldError id="api-webhook-events-error" message={errors.events?.message} />
        </div>

        {!isEdit && (
          <Callout tone="info">
            Ao registrar, você recebe um <strong className="font-semibold">segredo de assinatura</strong> (<code className="font-mono">whsec_...</code>), mostrado uma única vez, para conferir que cada chamada veio do DizPara.
          </Callout>
        )}
      </div>

      <div className="flex items-center justify-end gap-2 border-t bg-muted/30 px-5 py-4 sm:px-7">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={isPending}>Cancelar</Button>
        <Button type="submit" disabled={isPending}>
          {isPending
            ? <><CircleNotch size={15} className="animate-spin" aria-hidden="true" />{isEdit ? 'Salvando...' : 'Registrando...'}</>
            : isEdit ? 'Salvar alterações' : 'Registrar endpoint'}
        </Button>
      </div>
    </form>
  )
}

interface WebhookFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Preenchido = edição; null = novo endpoint. */
  endpoint: WebhookEndpoint | null
  /** Só no cadastro: entrega o segredo recém-gerado ao pai, que o exibe uma única vez. */
  onCreated: (created: CreatedWebhook) => void
  onCloseAutoFocus?: (event: Event) => void
}

export function WebhookFormDialog({ open, onOpenChange, endpoint, onCreated, onCloseAutoFocus }: WebhookFormDialogProps) {
  const { run: createWebhook, isPending: isCreating } = useCreateWebhook()
  const updateWebhook = useUpdateWebhook('Endpoint atualizado.')
  const reportError = useApiErrorToast()
  const isPending = isCreating || updateWebhook.isPending

  async function handleSubmit(values: WebhookForm) {
    const input = { name: values.name.trim(), url: values.url.trim(), events: values.events }
    try {
      if (endpoint) {
        await updateWebhook.mutateAsync({ endpointId: endpoint.id, ...input })
        onOpenChange(false)
      } else {
        // Sem toast de sucesso: o modal do segredo que abre em seguida já confirma o cadastro.
        onCreated(await createWebhook(input))
      }
    } catch (error) {
      // A edição já mostra o toast no onError do hook; o cadastro mostra aqui.
      if (!endpoint) reportError(error)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!isPending) onOpenChange(next) }}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus} className="flex max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-2xl flex-col gap-0 overflow-hidden rounded-3xl p-0">
        <WebhookFormBody endpoint={endpoint} isPending={isPending} onSubmit={handleSubmit} onCancel={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}
