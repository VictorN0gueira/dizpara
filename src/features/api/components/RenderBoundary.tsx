import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Button } from '@/shared/ui/button'
import { Sentry } from '@/shared/lib/sentry'

interface RenderBoundaryProps {
  children: ReactNode
  /** O que mostrar no lugar do conteúdo quebrado. */
  message: string
  /** Mostra "Tentar novamente" (remonta o conteúdo). */
  retryable?: boolean
}

interface RenderBoundaryState {
  hasError: boolean
}

/**
 * Isola uma falha de renderização num pedaço da tela. O ChunkErrorBoundary do App
 * RECARREGA a página em qualquer erro de render, o que destruiria um segredo
 * exibido uma única vez (token/whsec_) ou derrubaria todas as abas por causa da
 * Referência. Aqui o erro fica contido e o resto continua de pé.
 *
 * Precisa ser classe: não existe error boundary com função em React 18.
 */
export class RenderBoundary extends Component<RenderBoundaryProps, RenderBoundaryState> {
  state: RenderBoundaryState = { hasError: false }

  static getDerivedStateFromError(): RenderBoundaryState {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    Sentry.captureException(error, { tags: { context: 'api-integrations' }, extra: { componentStack: info.componentStack } })
  }

  render() {
    if (!this.state.hasError) return this.props.children
    return (
      <div role="alert" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
        <p>{this.props.message}</p>
        {this.props.retryable && (
          <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => this.setState({ hasError: false })}>
            Tentar novamente
          </Button>
        )}
      </div>
    )
  }
}
