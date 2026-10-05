import type { ReactNode } from 'react'

// Linha de configuração (rótulo/descrição à esquerda, controle à direita). Estava dentro de Settings.tsx; foi
// extraída na Fase A3c para a rota /conta reaproveitar exportar/apagar dados sem duplicar o layout.
export function SettingRow({
  label,
  description,
  children,
}: {
  label: string
  description?: string
  children: ReactNode
}) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 py-6 border-b last:border-0">
      <div className="lg:col-span-1">
        <p className="text-sm font-semibold text-foreground">{label}</p>
        {description && <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{description}</p>}
      </div>
      <div className="lg:col-span-2">
        {children}
      </div>
    </div>
  )
}
