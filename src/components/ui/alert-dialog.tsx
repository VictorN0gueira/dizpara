import { createPortal } from 'react-dom'
import { Warning, Trash, X } from '@phosphor-icons/react'
import { Button } from './button'

interface AlertDialogProps {
  open: boolean
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
  variant?: 'destructive' | 'default'
  onConfirm: () => void
  onCancel: () => void
}

export function AlertDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  variant = 'destructive',
  onConfirm,
  onCancel,
}: AlertDialogProps) {
  if (!open) return null

  // Renderiza via portal no body — modais nunca devem ficar no fluxo da página
  // (renderizar inline dentro de um container space-y/flex causa espaço em branco no layout).
  // z-[10001]: precisa renderizar acima de QUALQUER Dialog aberto por baixo
  // (dialog.tsx usa z-[9998]/z-[9999]) — vários call sites chamam confirm()
  // sem fechar o Dialog que disparou a ação primeiro (ex.: AdminOrgDetail.tsx,
  // confirmação de "criar como Dono"). Com z-[60] o confirm ficava escondido
  // atrás do Dialog ainda aberto — clique parecia não fazer nada ("travou"),
  // e o diálogo só aparecia depois que o usuário fechava o Dialog na mão.
  return createPortal(
    <div className="fixed inset-0 z-[10001] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onCancel} />
      <div className="relative bg-card border rounded-2xl shadow-2xl w-full max-w-sm animate-scale-in p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${
            variant === 'destructive' ? 'bg-destructive/10' : 'bg-primary/10'
          }`}>
            {variant === 'destructive'
              ? <Trash size={18} className="text-destructive" weight="fill" />
              : <Warning size={18} className="text-primary" weight="fill" />
            }
          </div>
          <div>
            <h3 className="font-semibold text-base">{title}</h3>
            {description && (
              <p className="text-sm text-muted-foreground mt-1">{description}</p>
            )}
          </div>
          <button onClick={onCancel} className="ml-auto text-muted-foreground hover:text-foreground transition-colors">
            <X size={16} />
          </button>
        </div>
        <div className="flex gap-2 justify-end pt-1">
          <Button variant="outline" onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button
            variant={variant === 'destructive' ? 'destructive' : 'default'}
            onClick={() => { try { onConfirm() } finally { onCancel() } }}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

// Hook simples para usar o dialog
import { useState, useCallback } from 'react'

export function useAlertDialog() {
  const [state, setState] = useState<{
    open: boolean
    title: string
    description?: string
    confirmLabel?: string
    cancelLabel?: string
    variant?: 'destructive' | 'default'
    onConfirm: () => void
  }>({ open: false, title: '', onConfirm: () => {} })

  const confirm = useCallback((opts: {
    title: string
    description?: string
    confirmLabel?: string
    cancelLabel?: string
    variant?: 'destructive' | 'default'
    onConfirm: () => void
  }) => {
    setState({ ...opts, open: true })
  }, [])

  const close = useCallback(() => {
    setState(prev => ({ ...prev, open: false }))
  }, [])

  const dialog = (
    <AlertDialog
      open={state.open}
      title={state.title}
      description={state.description}
      confirmLabel={state.confirmLabel}
      cancelLabel={state.cancelLabel}
      variant={state.variant}
      onConfirm={state.onConfirm}
      onCancel={close}
    />
  )

  return { confirm, dialog }
}
