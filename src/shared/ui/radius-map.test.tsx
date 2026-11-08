import { describe, expect, test, vi, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { buildMunicipiosIndex, type Municipio } from '@/shared/lib/municipiosIndex'

// Leaflet precisa de um motor de mapa real (canvas/SVG, getBoundingClientRect
// com layout de verdade) que o jsdom não fornece direito -- mockamos
// react-leaflet como componentes de passagem simples (renderizam atributos
// como data-* pra inspeção) e testamos a lógica real do RadiusMap (slider,
// lista de vizinhas, memoização), não o motor de desenho do mapa em si.
vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }: { children?: React.ReactNode }) => <div data-testid="map-container">{children}</div>,
  TileLayer: () => <div data-testid="tile-layer" />,
  Marker: ({ position }: { position: [number, number] }) => (
    <div data-testid="marker" data-lat={position[0]} data-lng={position[1]} />
  ),
  Circle: ({ center, radius }: { center: [number, number]; radius: number }) => (
    <div data-testid="circle" data-lat={center[0]} data-lng={center[1]} data-radius={radius} />
  ),
  useMap: () => ({ fitBounds: vi.fn() }),
}))

// 'leaflet' NÃO é mockado de propósito (achado real, 2026-10-16): mockar o
// módulo inteiro escondia um crash de verdade em computeFitBounds (ver
// mapBounds.test.ts) -- L.circle(...).getBounds() exigia um mapa anexado,
// e o mock antigo nunca reproduzia isso. computeFitBounds só usa
// L.latLng(...).toBounds(...), que é matemática pura e já roda sem
// problema sob jsdom (confirmado em mapBounds.test.ts).

import { RadiusMap } from './radius-map'

const VITORIA: Municipio = { codigoIbge: '3205309', nome: 'Vitória', uf: 'ES', lat: -20.3222, lng: -40.3381 }
const VILA_VELHA: Municipio = { codigoIbge: '3205200', nome: 'Vila Velha', uf: 'ES', lat: -20.3297, lng: -40.2925 }
const SAO_PAULO: Municipio = { codigoIbge: '3550308', nome: 'São Paulo', uf: 'SP', lat: -23.5505, lng: -46.6333 }
const INDEX = buildMunicipiosIndex([VITORIA, VILA_VELHA, SAO_PAULO])

const mounted: Array<{ root: Root; container: HTMLElement }> = []

function mount(element: React.ReactElement) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mounted.push({ root, container })
  act(() => root.render(element))
  return container
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount())
    container.remove()
  }
})

function slider(container: HTMLElement): HTMLInputElement {
  const el = container.querySelector('input[type="range"]')
  if (!el) throw new Error('slider não encontrado')
  return el as HTMLInputElement
}

describe('RadiusMap', () => {
  test('renderiza um pino e um círculo por cidade selecionada', () => {
    const container = mount(
      <RadiusMap cities={[VITORIA, VILA_VELHA]} radiusKm={25} onRadiusChange={vi.fn()} index={INDEX} />,
    )
    expect(container.querySelectorAll('[data-testid="marker"]')).toHaveLength(2)
    expect(container.querySelectorAll('[data-testid="circle"]')).toHaveLength(2)
  })

  test('o raio dos círculos é radiusKm convertido pra metros', () => {
    const container = mount(
      <RadiusMap cities={[VITORIA]} radiusKm={25} onRadiusChange={vi.fn()} index={INDEX} />,
    )
    const circle = container.querySelector('[data-testid="circle"]')
    expect(circle?.getAttribute('data-radius')).toBe('25000')
  })

  test('mover o slider chama onRadiusChange com o novo valor', () => {
    const onRadiusChange = vi.fn()
    const container = mount(
      <RadiusMap cities={[VITORIA]} radiusKm={25} onRadiusChange={onRadiusChange} index={INDEX} />,
    )
    const input = slider(container)
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    act(() => {
      setter?.call(input, '50')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(onRadiusChange).toHaveBeenCalledWith(50)
  })

  test('o slider do raio tem data-testid estável (o E2E não pode depender de max=200, que colide com outros ranges do modal)', () => {
    const container = mount(
      <RadiusMap cities={[VITORIA]} radiusKm={25} onRadiusChange={vi.fn()} index={INDEX} />,
    )
    const el = container.querySelector('[data-testid="radius-slider"]')
    expect(el).not.toBeNull()
    expect((el as HTMLInputElement).type).toBe('range')
  })

  test('mostra a lista de cidades vizinhas dentro do raio', () => {
    const container = mount(
      <RadiusMap cities={[VITORIA]} radiusKm={15} onRadiusChange={vi.fn()} index={INDEX} />,
    )
    expect(container.textContent).toContain('Vila Velha')
    expect(container.textContent).not.toContain('São Paulo')
  })

  test('sem cidade selecionada não renderiza pino nem círculo', () => {
    const container = mount(<RadiusMap cities={[]} radiusKm={25} onRadiusChange={vi.fn()} index={INDEX} />)
    expect(container.querySelectorAll('[data-testid="marker"]')).toHaveLength(0)
  })

  test('onNearbyCitiesChange repassa a lista calculada pro pai', () => {
    const onNearbyCitiesChange = vi.fn()
    mount(
      <RadiusMap
        cities={[VITORIA]}
        radiusKm={15}
        onRadiusChange={vi.fn()}
        index={INDEX}
        onNearbyCitiesChange={onNearbyCitiesChange}
      />,
    )
    expect(onNearbyCitiesChange).toHaveBeenCalled()
    const lastCall = onNearbyCitiesChange.mock.calls.at(-1)?.[0]
    expect(lastCall.map((c: Municipio) => c.nome)).toEqual(['Vila Velha'])
  })
})
