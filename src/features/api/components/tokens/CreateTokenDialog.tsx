import { useEffect } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { CircleNotch, Key } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { CustomSelect } from '@/shared/ui/custom-select'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { useApiErrorToast } from '../../hooks/useApiErrorToast'
import { useCreateApiToken, useGrantableScopes } from '../../hooks/useApiTokens'
import { errorMessage } from '../../lib/apiRpc'
import { sanitizeSelection } from '../../lib/apiScopes'
import type { CreatedApiToken } from '../../lib/apiSchemas'
import { EXPIRY_OPTIONS, createTokenSchema, defaultTokenForm, expiryDays, type CreateTokenForm } from '../../lib/tokenForm'
import { Callout } from '../Callout'
import { ErrorState } from '../ListStates'
import { ScopePicker } from './ScopePicker'

function FieldError({ id, message }: { id?: string; message?: string }) {
  if (!message) return null
  return <p id={id} role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">{message}</p>
}

interface ScopesState {
  grantable: ReadonlySet<string>
  isLoading: boolean
  error: unknown
  isFetching: boolean
  refetch: () => void
}

interface FormBodyProps {
  scopes: ScopesState
  isPending: boolean
  onSubmit: (values: CreateTokenForm) => Promise<void>
  onCancel: () => void
}

/** Montado a cada abertura do diálogo (Radix desmonta o conteúdo ao fechar): nome e escopos de um token anterior nunca "sobram". */
function CreateTokenFormBody({ scopes, isPending, onSubmit, onCancel }: FormBodyProps) {
  const { register, control, handleSubmit, watch, getValues, setValue, formState: { errors } } = useForm<CreateTokenForm>({
    resolver: zodResolver(createTokenSchema),
    defaultValues: defaultTokenForm(),
  })
  const expiresIn = watch('expiresIn')
  const { grantable } = scopes

  // Se a lista de escopos concedíveis mudar com o formulário aberto (recarga, permissão
  // perdida), o que ficou marcado e agora está desabilitado não dá pra desmarcar e o
  // envio falharia no banco: tira da seleção.
  useEffect(() => {
    if (grantable.size === 0) return
    const current = getValues('scopes')
    const kept = sanitizeSelection(current, grantable)
    if (kept.length !== current.length) setValue('scopes', kept)
  }, [grantable, getValues, setValue])

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="flex min-h-0 flex-1 flex-col" noValidate>
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-5 sm:p-7">
        <DialogHeader className="mb-0 pr-6">
          <div className="mb-1 flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-brand text-white shadow-md">
            <Key size={22} weight="fill" aria-hidden="true" />
          </div>
          <DialogTitle className="text-xl">Criar token de API</DialogTitle>
          <DialogDescription>
            Um token por integração, com só os escopos de que ela precisa. O segredo é mostrado uma única vez, depois de criar.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="api-token-name">Nome</Label>
            <Input
              id="api-token-name"
              autoComplete="off"
              placeholder="Ex.: N8N produção"
              maxLength={100}
              aria-invalid={!!errors.name}
              aria-describedby="api-token-name-error"
              {...register('name')}
            />
            <FieldError id="api-token-name-error" message={errors.name?.message} />
          </div>
          <div className="space-y-1.5" role="group" aria-labelledby="api-token-expiry-label">
            <Label id="api-token-expiry-label">Validade</Label>
            <Controller
              control={control}
              name="expiresIn"
              render={({ field }) => (
                <CustomSelect
                  value={field.value}
                  onValueChange={field.onChange}
                  options={EXPIRY_OPTIONS.map(({ value, label }) => ({ value, label }))}
                  className="py-2"
                />
              )}
            />
          </div>
        </div>

        {expiresIn === 'never' && (
          <Callout tone="warning">
            <strong className="font-semibold">Sem expiração é mais arriscado.</strong> Se este token vazar, ele continua valendo até você revogá-lo. Prefira uma validade e renove na data.
          </Callout>
        )}

        <div className="space-y-2">
          <div>
            <p className="text-sm font-semibold">Escopos</p>
            <p className="text-xs text-muted-foreground">O que este token poderá fazer. Ele nunca pode mais do que você pode hoje.</p>
          </div>
          {scopes.isLoading ? (
            <div role="status" className="animate-pulse space-y-2" aria-label="Carregando escopos">
              {Array.from({ length: 4 }, (_, index) => <div key={index} className="h-14 rounded-xl bg-muted" />)}
            </div>
          ) : scopes.error ? (
            <ErrorState message={errorMessage(scopes.error)} onRetry={scopes.refetch} isRetrying={scopes.isFetching} />
          ) : (
            <Controller
              control={control}
              name="scopes"
              render={({ field }) => <ScopePicker value={field.value} onChange={field.onChange} grantable={scopes.grantable} disabled={isPending} />}
            />
          )}
          <FieldError message={errors.scopes?.message} />
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 border-t bg-muted/30 px-5 py-4 sm:px-7">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={isPending}>Cancelar</Button>
        <Button type="submit" disabled={isPending || scopes.isLoading || !!scopes.error}>
          {isPending ? <><CircleNotch size={15} className="animate-spin" aria-hidden="true" />Criando...</> : 'Criar token'}
        </Button>
      </div>
    </form>
  )
}

interface CreateTokenDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Entrega o token recém-criado ao pai, que o exibe uma única vez. */
  onCreated: (token: CreatedApiToken) => void
  onCloseAutoFocus?: (event: Event) => void
}

export function CreateTokenDialog({ open, onOpenChange, onCreated, onCloseAutoFocus }: CreateTokenDialogProps) {
  const { grantable, isLoading, error, refetch, isFetching } = useGrantableScopes()
  const { run: createToken, isPending } = useCreateApiToken()
  const reportError = useApiErrorToast()

  async function handleSubmit(values: CreateTokenForm) {
    try {
      onCreated(await createToken({ name: values.name, scopes: values.scopes, expiresInDays: expiryDays(values.expiresIn) }))
    } catch (err) {
      reportError(err)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!isPending) onOpenChange(next) }}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus} className="flex max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-2xl flex-col gap-0 overflow-hidden rounded-3xl p-0">
        <CreateTokenFormBody
          scopes={{ grantable, isLoading, error, isFetching, refetch: () => { void refetch() } }}
          isPending={isPending}
          onSubmit={handleSubmit}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}
