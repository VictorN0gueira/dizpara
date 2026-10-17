import { useEffect, useId, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Popover, PopoverAnchor, PopoverContent } from '@/shared/ui/popover'
import { useTourContext } from '../TourProvider'
import type { TourStep } from '../tour-steps'
import { TourStepBubble } from './TourStep'

/** Folga em volta do alvo, dentro do "buraco" iluminado. */
const SPOTLIGHT_PADDING = 6
const SPOTLIGHT_RADIUS = 12
/** Distância entre a borda do buraco e a bolha. */
const BUBBLE_GAP = 10
/** Margem mínima entre a bolha e a borda da janela (o Radix empurra/vira a bolha para caber). */
const VIEWPORT_MARGIN = 16
/** Quanto esperar o alvo aparecer (rota recém-navegada por `routeOnEnter`, chunk lazy carregando) antes de centralizar. */
const TARGET_WAIT_MS = 2000
const OVERLAY_COLOR = 'rgba(0, 0, 0, 0.6)'
/** Acima de TermsGate, Dialog e Popover comuns (z-[9999]). A bolha ancorada fica 1 acima (z-[10001]). */
const OVERLAY_Z = 10000

interface TargetRect { top: number; left: number; width: number; height: number }

type TargetResolution =
  | { kind: 'searching' }
  | { kind: 'anchored'; rect: TargetRect }
  | { kind: 'centered' }

const SEARCHING: TargetResolution = { kind: 'searching' }
const CENTERED: TargetResolution = { kind: 'centered' }

/** Onde a bolha deve ficar AGORA, lendo o DOM. `elapsedMs` = tempo desde que o passo começou. */
function resolveTarget(target: string | undefined, elapsedMs: number): TargetResolution {
  if (!target) return CENTERED
  let el: Element | null
  try {
    el = document.querySelector(target)
  } catch {
    // Seletor malformado em tour-steps.tsx: mostrar o passo centralizado em vez de derrubar o AppLayout inteiro.
    return CENTERED
  }
  if (!el) return elapsedMs >= TARGET_WAIT_MS ? CENTERED : SEARCHING
  const r = el.getBoundingClientRect()
  // Existe mas não tem caixa (display:none): ex. a Sidebar é `hidden md:flex`, então no celular os itens
  // `nav-*` estão no DOM sem tamanho. Não há o que iluminar — mostra o passo centralizado.
  if (r.width === 0 && r.height === 0) return CENTERED
  return { kind: 'anchored', rect: { top: r.top, left: r.left, width: r.width, height: r.height } }
}

function sameResolution(a: TargetResolution, b: TargetResolution): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind !== 'anchored' || b.kind !== 'anchored') return true
  const close = (x: number, y: number) => Math.abs(x - y) < 0.5
  return close(a.rect.top, b.rect.top) && close(a.rect.left, b.rect.left)
    && close(a.rect.width, b.rect.width) && close(a.rect.height, b.rect.height)
}

/**
 * Mede o alvo a cada frame enquanto o passo está na tela. Um loop de rAF (e não só ouvir resize/scroll) porque o
 * alvo também se move sozinho: o conteúdo da rota entra com `animate-fade-in` (desloca 8px em 0,3s), a Sidebar
 * recolhe/expande, e depois de `routeOnEnter` o alvo só aparece quando o chunk lazy da página termina de carregar.
 * O setState só re-renderiza quando algo mudou de verdade (o updater devolve o mesmo objeto).
 */
function useTargetResolution(target: string | undefined): TargetResolution {
  const [resolution, setResolution] = useState<TargetResolution>(() => (target ? SEARCHING : CENTERED))

  useLayoutEffect(() => {
    const startedAt = Date.now()
    const update = () => {
      const next = resolveTarget(target, Date.now() - startedAt)
      setResolution(prev => (sameResolution(prev, next) ? prev : next))
    }
    // 1ª medição síncrona, antes da pintura: se o alvo já está na tela, o overlay nunca aparece sem o buraco.
    update()
    if (!target) return
    let frame = 0
    const loop = () => {
      update()
      frame = requestAnimationFrame(loop)
    }
    frame = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(frame)
  }, [target])

  return resolution
}

function preventDefault(e: Event) {
  e.preventDefault()
}

/** Camada transparente em tela cheia: enquanto o tour roda, cliques na página não fazem nada (só a bolha responde). */
function ClickBlocker() {
  return <div aria-hidden="true" data-tour-overlay="" style={{ position: 'fixed', inset: 0, zIndex: OVERLAY_Z }} />
}

function SearchingLayer() {
  return (
    <div aria-hidden="true" data-tour-overlay="" style={{ position: 'fixed', inset: 0, zIndex: OVERLAY_Z, background: OVERLAY_COLOR }} />
  )
}

function CenteredLayer({ titleId, children }: { titleId: string; children: ReactNode }) {
  // `m-auto` no filho em vez de items-center/justify-center: centraliza igual, mas se a bolha passar da altura da
  // janela (celular baixo, zoom) o overlay rola e o topo continua alcançável — mesma lição do TermsGate (2026-10-05).
  return (
    <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="fixed inset-0 z-[10000] flex overflow-y-auto bg-black/60 p-4 backdrop-blur-sm">
      <div className="m-auto">{children}</div>
    </div>
  )
}

function AnchoredLayer({ rect, placement, titleId, children }: {
  rect: TargetRect
  placement: TourStep['placement']
  titleId: string
  children: ReactNode
}) {
  const side = placement === 'auto' ? undefined : placement
  return (
    <>
      <ClickBlocker />
      {/* O "buraco": uma caixa transparente do tamanho do alvo cuja sombra de 9999px escurece todo o resto da tela. */}
      <div
        aria-hidden="true"
        data-tour-spotlight=""
        style={{
          position: 'fixed',
          top: rect.top - SPOTLIGHT_PADDING,
          left: rect.left - SPOTLIGHT_PADDING,
          width: rect.width + SPOTLIGHT_PADDING * 2,
          height: rect.height + SPOTLIGHT_PADDING * 2,
          borderRadius: SPOTLIGHT_RADIUS,
          boxShadow: `0 0 0 9999px ${OVERLAY_COLOR}`,
          pointerEvents: 'none',
          zIndex: OVERLAY_Z,
        }}
      />
      <Popover open>
        {/* Âncora invisível exatamente sobre o alvo: o Radix posiciona a bolha em relação a ela, sem tocar no elemento real. */}
        <PopoverAnchor asChild>
          <div
            aria-hidden="true"
            data-tour-anchor=""
            style={{ position: 'fixed', top: rect.top, left: rect.left, width: rect.width, height: rect.height, pointerEvents: 'none' }}
          />
        </PopoverAnchor>
        <PopoverContent
          side={side}
          sideOffset={SPOTLIGHT_PADDING + BUBBLE_GAP}
          collisionPadding={VIEWPORT_MARGIN}
          // A âncora muda de lugar por estilo (top/left), sem resize nem scroll de ancestral — "always" reposiciona a cada frame.
          updatePositionStrategy="always"
          aria-labelledby={titleId}
          // Foco: o botão "Próximo" já recebe autoFocus. Sem estes dois, o Radix jogaria o foco no X (pular) ao abrir e,
          // ao desmontar o passo anterior, devolveria o foco para fora da bolha depois do autoFocus do passo novo.
          onOpenAutoFocus={preventDefault}
          onCloseAutoFocus={preventDefault}
          className="z-[10001] w-auto max-h-[var(--radix-popover-content-available-height)] overflow-y-auto rounded-2xl border-0 bg-transparent p-0 shadow-none"
        >
          {children}
        </PopoverContent>
      </Popover>
    </>
  )
}

/**
 * Overlay do tour para o passo atual: escurece a tela, abre um "buraco" sobre o alvo (`step.target`) e ancora a
 * bolha nele. Sem alvo (welcome), alvo escondido ou que não apareceu em TARGET_WAIT_MS: bolha centralizada.
 * Vai por portal para o `#app-portal-root` (o mesmo dos Dialogs/Popovers), para disputar z-index no mesmo
 * stacking context do Header.
 */
export function TourSpotlight({ step }: { step: TourStep }) {
  const { currentIndex, steps, next, prev, skip } = useTourContext()
  const resolution = useTargetResolution(step.target)
  const titleId = useId()
  const portalContainer = useMemo(() => document.getElementById('app-portal-root') ?? document.body, [])

  // Escape pula o tour. Mesmo padrão do TermsGate: listener na fase de captura da window, para chegar antes do
  // DismissableLayer do Radix e de qualquer outro atalho de Escape da página.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      void skip()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [skip])

  const bubble = (
    <TourStepBubble
      step={step}
      index={currentIndex}
      total={steps.length}
      onNext={next}
      onPrev={prev}
      onSkip={() => { void skip() }}
      isLast={currentIndex === steps.length - 1}
      titleId={titleId}
    />
  )

  let layer: ReactNode
  if (resolution.kind === 'searching') layer = <SearchingLayer />
  else if (resolution.kind === 'centered') layer = <CenteredLayer titleId={titleId}>{bubble}</CenteredLayer>
  else layer = <AnchoredLayer rect={resolution.rect} placement={step.placement} titleId={titleId}>{bubble}</AnchoredLayer>

  return createPortal(layer, portalContainer)
}
