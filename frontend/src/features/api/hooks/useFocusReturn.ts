import { useCallback, useRef } from 'react'

/**
 * Devolve o foco ao elemento que abriu um diálogo. Os diálogos desta tela são
 * controlados (sem `Dialog.Trigger`), e o Radix só restaura o foco para um Trigger:
 * sem isto, ao fechar, o foco cai no <body> e quem usa teclado perde o lugar.
 *
 * Use `capture()` no handler que abre o diálogo e passe `onCloseAutoFocus` ao conteúdo.
 * Se o elemento já saiu do DOM (ex.: item de menu), cai no comportamento padrão.
 */
export function useFocusReturn() {
  const target = useRef<HTMLElement | null>(null)

  const capture = useCallback(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body) target.current = active
  }, [])

  const onCloseAutoFocus = useCallback((event: Event) => {
    const element = target.current
    if (element?.isConnected) {
      event.preventDefault()
      element.focus()
    }
  }, [])

  return { capture, onCloseAutoFocus }
}
