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

/**
 * Quanto esperar um alvo RECORTADO (no DOM, com caixa, mas escondido por um ancestral `overflow: hidden` de altura 0 —
 * grupo recolhido da Sidebar) antes de centralizar. Cobre a transição de 0,2s do grupo quando ele está abrindo; um
 * grupo que o usuário deixou recolhido não vai abrir sozinho, então não faz sentido esperar os 2s de TARGET_WAIT_MS
 * com a tela escura e sem bolha.
 */
const CLIPPED_WAIT_MS = 400

/** Estado do alvo no DOM agora, antes de virar posição de bolha. */
type TargetProbe =
  | { kind: 'none' }                       // passo sem alvo ou seletor malformado
  | { kind: 'missing' }                    // ainda não está no DOM (rota/chunk carregando)
  | { kind: 'hidden' }                     // no DOM sem caixa (display:none)
  | { kind: 'clipped' }                    // tem caixa, mas um ancestral overflow:hidden o recorta por inteiro
  | { kind: 'visible'; el: Element; rect: DOMRect }

/**
 * true quando algum ancestral com `overflow: hidden/clip` NAQUELE eixo não deixa nenhum pedaço do alvo à mostra. Caso
 * real: grupo recolhido da Sidebar (`gridTemplateRows: 0fr` + `overflow-hidden`) — os itens continuam com
 * getBoundingClientRect e offsetHeight do tamanho cheio (quem encolhe é o contêiner, não o item), então só cruzando
 * com o retângulo do ancestral dá para saber que estão invisíveis.
 *
 * A busca de cada eixo PARA no primeiro contêiner rolável (`auto`/`scroll`) naquele eixo, ex.: o <nav> da Sidebar
 * (`overflow-y-auto`). Dali para cima, a posição do alvo nesse eixo se resolve rolando (scrollIntoView), não é recorte.
 * Sem essa parada a busca chegava ao shell do AppLayout (`h-screen overflow-hidden`, do tamanho da janela) e todo item
 * do menu abaixo da dobra virava "recortado": o tour centralizava a bolha e nunca rolava o menu até o alvo (revisão da
 * 2ª rodada de correções do tour, 2026-10-17). O recorte de um grupo recolhido continua sendo achado porque o grupo
 * fica DENTRO do <nav>, antes da parada.
 */
function isClippedByHiddenAncestor(el: Element, rect: DOMRect): boolean {
  const hides = (overflow: string) => overflow === 'hidden' || overflow === 'clip'
  const scrolls = (overflow: string) => overflow === 'auto' || overflow === 'scroll'
  let checkX = true
  let checkY = true
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node)
    const clipsX = checkX && hides(style.overflowX)
    const clipsY = checkY && hides(style.overflowY)
    if (clipsX || clipsY) {
      const box = node.getBoundingClientRect()
      if (clipsY && Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top) <= 0) return true
      if (clipsX && Math.min(rect.right, box.right) - Math.max(rect.left, box.left) <= 0) return true
    }
    if (scrolls(style.overflowY)) checkY = false
    if (scrolls(style.overflowX)) checkX = false
    if (!checkX && !checkY) return false
  }
  return false
}

function probeTarget(target: string | undefined): TargetProbe {
  if (!target) return { kind: 'none' }
  let el: Element | null
  try {
    el = document.querySelector(target)
  } catch {
    // Seletor malformado em tour-steps.tsx: mostrar o passo centralizado em vez de derrubar o AppLayout inteiro.
    return { kind: 'none' }
  }
  if (!el) return { kind: 'missing' }
  const rect = el.getBoundingClientRect()
  // Existe mas não tem caixa (display:none): ex. a Sidebar é `hidden md:flex`, então no celular os itens
  // `nav-*` estão no DOM sem tamanho. Não há o que iluminar — mostra o passo centralizado.
  if (rect.width === 0 && rect.height === 0) return { kind: 'hidden' }
  if (isClippedByHiddenAncestor(el, rect)) return { kind: 'clipped' }
  return { kind: 'visible', el, rect }
}

/** Onde a bolha deve ficar AGORA. `elapsedMs` = tempo desde que o passo começou. */
function toResolution(probe: TargetProbe, elapsedMs: number): TargetResolution {
  switch (probe.kind) {
    case 'none':
    case 'hidden':
      return CENTERED
    case 'missing':
      return elapsedMs >= TARGET_WAIT_MS ? CENTERED : SEARCHING
    case 'clipped':
      return elapsedMs >= CLIPPED_WAIT_MS ? CENTERED : SEARCHING
    case 'visible': {
      const r = probe.rect
      return { kind: 'anchored', rect: { top: r.top, left: r.left, width: r.width, height: r.height } }
    }
  }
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
    let scrolled = false
    const update = () => {
      let probe = probeTarget(target)
      // Na 1ª vez que o alvo aparece visível, traz para dentro da área rolável (uma vez só por passo): no notebook
      // 1366x768 o menu da Sidebar passa da altura útil e Automações/Conexões/Configurações ficam abaixo da dobra
      // do <nav>, com o buraco e a bolha fora da tela. Alvo recortado (grupo recolhido) NÃO rola: rolar contêineres
      // overflow:hidden de altura 0 não mostra nada e deixaria o grupo com scrollTop torto quando abrir.
      // O jsdom não implementa scrollIntoView, daí a checagem.
      if (probe.kind === 'visible' && !scrolled) {
        scrolled = true
        if (typeof probe.el.scrollIntoView === 'function') {
          probe.el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
          probe = probeTarget(target) // a rolagem é síncrona: mede de novo já na posição nova
        }
      }
      const next = toResolution(probe, Date.now() - startedAt)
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
 * bolha nele. Sem alvo (welcome), alvo escondido, recortado (grupo recolhido da Sidebar) ou que não apareceu em
 * TARGET_WAIT_MS: bolha centralizada. Alvo fora da área visível de um contêiner rolável é trazido com scrollIntoView.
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
