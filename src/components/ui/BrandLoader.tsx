import { Logo } from './Logo'

interface BrandLoaderProps {
  /** Tela cheia (overlay fixo centralizado) ou inline (preenche o container) */
  fullscreen?: boolean
  /** Tamanho do ícone central em px. Default: 44 */
  size?: number
  /** Mensagem opcional abaixo do loader */
  label?: string
  className?: string
}

/**
 * Loader oficial do DizPara — anel de gradiente da marca (navy → azul → ciano →
 * lima) girando ao redor do ícone, com glow pulsante. Moderno, minimalista e
 * on-brand. Usar em TODAS as telas de carregamento (rota, página, layout) para
 * consistência. O 1º load (pré-React) replica o mesmo visual em CSS no index.html.
 */
export function BrandLoader({ fullscreen = false, size = 44, label, className }: BrandLoaderProps) {
  const ring = Math.round(size * 1.85)

  const content = (
    <div className="flex flex-col items-center gap-4">
      <div className="relative flex items-center justify-center" style={{ width: ring, height: ring }}>
        {/* Glow pulsante ao fundo */}
        <span className="dz-loader-glow" aria-hidden="true" />
        {/* Anel de gradiente girando */}
        <span className="dz-loader-ring" style={{ width: ring, height: ring }} aria-hidden="true" />
        {/* Ícone da marca no centro */}
        <Logo variant="badge" size={size} className="relative z-10 shadow-md" />
      </div>
      {label && (
        <p className="text-sm font-medium text-muted-foreground animate-pulse">{label}</p>
      )}
    </div>
  )

  if (fullscreen) {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label="Carregando"
        className={`fixed inset-0 z-50 flex items-center justify-center bg-background ${className ?? ''}`}
      >
        {content}
      </div>
    )
  }

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Carregando"
      className={`flex-1 flex items-center justify-center w-full min-h-[200px] ${className ?? ''}`}
    >
      {content}
    </div>
  )
}
