import { useId, useState, type ReactNode } from 'react'
import { WarningOctagon } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { CopyButton } from './CopyButton'
import { RenderBoundary } from './RenderBoundary'

interface SecretRevealDialogProps {
  open: boolean
  title: string
  /** Frase curta explicando o que é o segredo e por que só aparece agora. */
  description: string
  /** Nome do segredo para rótulos: "token de API", "segredo de assinatura". */
  secretLabel: string
  /** O segredo em claro. Vive só nas props deste modal -- o pai o descarta ao fechar. */
  secret: string
  /** Texto do checkbox de confirmação. */
  confirmLabel: string
  onClose: () => void
  /** Devolve o foco a quem abriu o fluxo (ver useFocusReturn). */
  onCloseAutoFocus?: (event: Event) => void
  /** Conteúdo extra abaixo do segredo (exemplo cURL, snippets de verificação...). */
  children?: ReactNode
}

/**
 * Modal "copie agora, não será mostrado de novo". Só fecha depois que a pessoa
 * confirma que guardou o segredo: Esc, clique fora e o X ficam bloqueados antes
 * disso. O estado de confirmação é local; o pai monta este componente com `key={segredo}`
 * pra um segredo novo (ex.: duas rotações seguidas) sempre começar não confirmado. O segredo nunca
 * sai das props: não vai pra storage, cache, URL nem log.
 */
export function SecretRevealDialog({
  open,
  title,
  description,
  secretLabel,
  secret,
  confirmLabel,
  onClose,
  onCloseAutoFocus,
  children,
}: SecretRevealDialogProps) {
  const checkboxId = useId()
  const [confirmed, setConfirmed] = useState(false)

  function handleOpenChange(next: boolean) {
    if (!next && confirmed) onClose()
  }

  const guard = (event: Event) => {
    if (!confirmed) event.preventDefault()
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        showClose={false}
        onEscapeKeyDown={guard}
        onPointerDownOutside={guard}
        onInteractOutside={guard}
        onCloseAutoFocus={onCloseAutoFocus}
        className="flex max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-2xl flex-col gap-0 overflow-hidden rounded-3xl p-0"
      >
        <div className="space-y-4 overflow-y-auto p-5 sm:p-7">
          <DialogHeader className="mb-0 pr-2">
            <DialogTitle className="text-xl">{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>

          <div role="alert" className="flex items-start gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5">
            <WarningOctagon size={20} weight="fill" className="mt-0.5 shrink-0 text-amber-500" aria-hidden="true" />
            <p className="text-sm leading-relaxed">
              <strong className="font-bold">Copie agora: não será mostrado de novo.</strong> Se perder, será preciso gerar outro. Guarde em um cofre de senhas ou nas variáveis de ambiente da sua integração.
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-950 p-1">
            <div className="flex items-center justify-between gap-2 px-3 pb-1 pt-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{secretLabel}</span>
              <CopyButton value={secret} label={secretLabel} variant="text" tone="dark" />
            </div>
            <code
              className="block select-all break-all rounded-xl bg-white/[0.05] px-3 py-3 font-mono text-[13px] leading-relaxed text-brand-lime"
              data-secret=""
            >
              {secret}
            </code>
          </div>

          {children && (
            <RenderBoundary message="Não foi possível exibir os exemplos, mas o segredo acima continua válido. Copie-o antes de fechar.">
              {children}
            </RenderBoundary>
          )}
        </div>

        <div className="space-y-3 border-t bg-muted/30 p-4 sm:px-7">
          <div className="flex items-start gap-2.5">
            <input
              id={checkboxId}
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded accent-[hsl(var(--primary))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <label htmlFor={checkboxId} className="cursor-pointer text-sm font-medium leading-snug">
              {confirmLabel}
            </label>
          </div>
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {confirmed ? 'Tudo certo. Você já pode fechar.' : 'Você só poderá fechar depois de confirmar.'}
            </p>
            <Button type="button" onClick={onClose} disabled={!confirmed}>
              Concluir
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
