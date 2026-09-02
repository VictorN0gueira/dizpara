import { useState } from 'react'

interface StateData {
  state: string
  count: number
}

interface Props {
  data: StateData[]
}

// Posição geográfica aproximada de cada UF em grade [row, col]
const STATE_GRID: { uf: string; name: string; row: number; col: number }[] = [
  { uf: 'RR', name: 'Roraima',            row: 0, col: 1 },
  { uf: 'AP', name: 'Amapá',              row: 0, col: 4 },
  { uf: 'AM', name: 'Amazonas',           row: 1, col: 0 },
  { uf: 'PA', name: 'Pará',               row: 1, col: 3 },
  { uf: 'MA', name: 'Maranhão',           row: 1, col: 5 },
  { uf: 'PI', name: 'Piauí',              row: 1, col: 6 },
  { uf: 'CE', name: 'Ceará',              row: 1, col: 7 },
  { uf: 'RN', name: 'Rio Grande do Norte',row: 1, col: 8 },
  { uf: 'AC', name: 'Acre',               row: 2, col: 0 },
  { uf: 'RO', name: 'Rondônia',           row: 2, col: 1 },
  { uf: 'MT', name: 'Mato Grosso',        row: 2, col: 2 },
  { uf: 'TO', name: 'Tocantins',          row: 2, col: 4 },
  { uf: 'PB', name: 'Paraíba',            row: 2, col: 8 },
  { uf: 'PE', name: 'Pernambuco',         row: 2, col: 7 },
  { uf: 'AL', name: 'Alagoas',            row: 3, col: 8 },
  { uf: 'SE', name: 'Sergipe',            row: 3, col: 7 },
  { uf: 'GO', name: 'Goiás',              row: 3, col: 3 },
  { uf: 'BA', name: 'Bahia',              row: 3, col: 5 },
  { uf: 'DF', name: 'Distrito Federal',   row: 4, col: 3 },
  { uf: 'MG', name: 'Minas Gerais',       row: 4, col: 5 },
  { uf: 'ES', name: 'Espírito Santo',     row: 4, col: 6 },
  { uf: 'MS', name: 'Mato Grosso do Sul', row: 4, col: 2 },
  { uf: 'SP', name: 'São Paulo',          row: 5, col: 4 },
  { uf: 'RJ', name: 'Rio de Janeiro',     row: 5, col: 6 },
  { uf: 'PR', name: 'Paraná',             row: 6, col: 4 },
  { uf: 'SC', name: 'Santa Catarina',     row: 7, col: 4 },
  { uf: 'RS', name: 'Rio Grande do Sul',  row: 8, col: 4 },
]

const ROWS = 9
const COLS = 9
const CELL = 44
const GAP = 4

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t
}

// Interpola entre branco-azul claro (0) e brand-navy (1)
function heatColor(t: number, isDark: boolean): string {
  if (isDark) {
    const r = Math.round(lerp(30, 10, t))
    const g = Math.round(lerp(35, 100, t))
    const b = Math.round(lerp(60, 200, t))
    return `rgb(${r},${g},${b})`
  }
  const r = Math.round(lerp(219, 10, t))
  const g = Math.round(lerp(234, 10, t))
  const b = Math.round(lerp(254, 147, t))
  return `rgb(${r},${g},${b})`
}

export function BrazilStateGrid({ data }: Props) {
  const [tooltip, setTooltip] = useState<{ uf: string; name: string; count: number; x: number; y: number } | null>(null)

  const countMap: Record<string, number> = {}
  for (const d of data) {
    if (d.state) countMap[d.state.toUpperCase()] = d.count
  }

  const maxCount = Math.max(...Object.values(countMap), 1)

  const svgW = COLS * (CELL + GAP) + GAP
  const svgH = ROWS * (CELL + GAP) + GAP

  return (
    <div className="relative select-none">
      <svg
        viewBox={`0 0 ${svgW} ${svgH}`}
        className="w-full h-auto"
        style={{ maxHeight: 320 }}
        onMouseLeave={() => setTooltip(null)}
      >
        {STATE_GRID.map(({ uf, name, row, col }) => {
          const x = GAP + col * (CELL + GAP)
          const y = GAP + row * (CELL + GAP)
          const count = countMap[uf] ?? 0
          const t = count > 0 ? Math.pow(count / maxCount, 0.5) : 0

          return (
            <g
              key={uf}
              onMouseEnter={(e) => {
                const rect = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect()
                const svgRect = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect()
                setTooltip({
                  uf,
                  name,
                  count,
                  x: (x / svgW) * svgRect.width,
                  y: (y / svgH) * svgRect.height - (rect.top || 0),
                })
              }}
              className="cursor-pointer"
            >
              <rect
                x={x}
                y={y}
                width={CELL}
                height={CELL}
                rx={6}
                className={`transition-all duration-200 ${count > 0 ? 'opacity-100' : 'opacity-30'}`}
                fill={count > 0 ? 'var(--heat-fill)' : 'var(--heat-empty)'}
                style={{
                  ['--heat-fill' as string]: heatColor(t, false),
                  ['--heat-empty' as string]: '#e5e7eb',
                }}
              />
              <text
                x={x + CELL / 2}
                y={y + CELL / 2 - 4}
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize={10}
                fontWeight={700}
                fill={t > 0.5 ? '#ffffff' : count > 0 ? '#1e3a5f' : '#9ca3af'}
                className="pointer-events-none"
              >
                {uf}
              </text>
              {count > 0 && (
                <text
                  x={x + CELL / 2}
                  y={y + CELL / 2 + 8}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fontSize={9}
                  fontWeight={500}
                  fill={t > 0.5 ? '#ffffffbb' : '#3b5f8a'}
                  className="pointer-events-none"
                >
                  {count >= 1000 ? `${(count / 1000).toFixed(1)}k` : count}
                </text>
              )}
            </g>
          )
        })}
      </svg>

      {/* Tooltip */}
      {tooltip && (
        <div
          className="absolute z-10 pointer-events-none bg-popover border rounded-lg shadow-lg px-3 py-2 text-sm min-w-[130px]"
          style={{ left: tooltip.x + 8, top: tooltip.y - 8 }}
        >
          <p className="font-bold text-foreground">{tooltip.name}</p>
          <p className="text-muted-foreground text-xs mt-0.5">
            {tooltip.count > 0
              ? `${tooltip.count.toLocaleString('pt-BR')} lead${tooltip.count !== 1 ? 's' : ''}`
              : 'Sem leads capturados'}
          </p>
        </div>
      )}

      {/* Legenda de intensidade */}
      <div className="flex items-center gap-2 mt-2 justify-end">
        <span className="text-[10px] text-muted-foreground">Menos</span>
        {[0.1, 0.3, 0.5, 0.7, 0.9].map(t => (
          <div
            key={t}
            className="w-4 h-4 rounded"
            style={{ backgroundColor: heatColor(t, false) }}
          />
        ))}
        <span className="text-[10px] text-muted-foreground">Mais</span>
      </div>
    </div>
  )
}
