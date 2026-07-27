// Tabela declarativa que alimenta o menu de escolha de tipo, o editor, a
// pré-visualização e os limites — um único lugar por tipo em vez de
// duplicar a lista em 4 componentes diferentes (é exatamente essa
// duplicação que já mordeu este projeto antes: filtros de lead, variáveis
// de mensagem, cota de IA).
//
// Adicionar um 9º tipo no futuro = 1 entrada aqui + 1 case no editor + 1
// case no preview + 1 case no fallback (build/validate já leem daqui).
//
// Só frontend — não tem espelho no backend (é puramente sobre a UI: ícone,
// rótulo, disponibilidade no rollout). O backend usa INTERACTIVE_LIMITS de
// ./types.ts diretamente.

import {
  ChatCircleDots,
  CursorClick,
  QrCode,
  ListBullets,
  Rows,
  ChartBar,
  MapPin,
  IdentificationCard,
} from '@phosphor-icons/react'
import type { InteractiveKind, InteractiveMessage } from './types'

export type AccentToken = 'green' | 'blue' | 'violet' | 'amber' | 'teal' | 'rose' | 'indigo' | 'cyan'

export interface InteractiveKindSpec {
  kind: InteractiveKind
  label: string
  tagline: string
  Icon: React.ElementType
  accent: AccentToken
  /** Endpoint real da Evolution — só tooltip/doc, não usado pra montar URL. */
  endpoint: string
  /** Ordem de entrega: reply/list chegaram na Fase 7, com payload de envio
   * confirmado contra um probe real (Fase 0). Os outros 6 chegaram na Fase
   * 13 com editor+build+interpolate+fallback+validate+testes completos, MAS
   * cta/pix/carousel/location/contact usam o payload documentado no plano
   * (painel/API reference da Evolution), nunca capturado num probe real —
   * poll é a exceção: seu payload de ENVIO foi confirmado no probe (só o
   * voto ficou fora, decisão deliberada de escopo). Recomendação: rodar um
   * probe dedicado contra um chip de teste pra esses 5 antes de expor em
   * alto volume — mesma barra que a Fase 0 exigiu de reply/list. */
  availability: 'ga' | 'soon'
  makeEmpty: () => InteractiveMessage
}

let replyIdCounter = 0
function nextReplyId(): string {
  replyIdCounter += 1
  return `opt_${replyIdCounter}`
}

export const INTERACTIVE_KINDS: Record<InteractiveKind, InteractiveKindSpec> = {
  reply: {
    kind: 'reply',
    label: 'Botões de resposta',
    tagline: 'Até 3 opções, resposta em 1 toque',
    Icon: ChatCircleDots,
    accent: 'green',
    endpoint: '/message/sendButtons',
    availability: 'ga',
    makeEmpty: () => ({
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'Confirmar', id: nextReplyId() },
        { kind: 'reply', label: 'Cancelar', id: nextReplyId() },
      ],
    }),
  },
  cta: {
    kind: 'cta',
    label: 'Botões CTA',
    tagline: 'Link ou copiar código — até 2 botões',
    Icon: CursorClick,
    accent: 'blue',
    endpoint: '/message/sendButtons',
    availability: 'ga',
    makeEmpty: () => ({
      v: 1, kind: 'cta',
      buttons: [{ kind: 'url', label: 'Abrir site', url: '' }],
    }),
  },
  pix: {
    kind: 'pix',
    label: 'Pagamento PIX',
    tagline: 'Toque para pagar direto no WhatsApp',
    Icon: QrCode,
    accent: 'teal',
    endpoint: '/message/sendButtons',
    availability: 'ga',
    makeEmpty: () => ({
      v: 1, kind: 'pix',
      buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: '', keyType: 'random', key: '' }],
    }),
  },
  list: {
    kind: 'list',
    label: 'Lista de opções',
    tagline: 'Cardápio, catálogo ou menu de escolhas',
    Icon: ListBullets,
    accent: 'cyan',
    endpoint: '/message/sendList',
    availability: 'ga',
    makeEmpty: () => ({
      v: 1, kind: 'list',
      list: { buttonText: 'Ver opções', sections: [{ title: 'Opções', rows: [] }] },
    }),
  },
  carousel: {
    kind: 'carousel',
    label: 'Carrossel',
    tagline: 'Cards com imagem, texto e botão',
    Icon: Rows,
    accent: 'violet',
    endpoint: '/message/sendCarousel',
    availability: 'ga',
    makeEmpty: () => ({
      v: 1, kind: 'carousel',
      carousel: { cards: [] },
    }),
  },
  poll: {
    kind: 'poll',
    label: 'Enquete',
    tagline: 'Pergunta com opções de voto',
    Icon: ChartBar,
    accent: 'amber',
    endpoint: '/message/sendPoll',
    availability: 'ga',
    makeEmpty: () => ({
      v: 1, kind: 'poll',
      poll: { question: '', options: [{ id: nextReplyId(), text: '' }, { id: nextReplyId(), text: '' }], selectableCount: 1 },
    }),
  },
  location: {
    kind: 'location',
    label: 'Localização',
    tagline: 'Endereço fixo no mapa',
    Icon: MapPin,
    accent: 'rose',
    endpoint: '/message/sendLocation',
    availability: 'ga',
    makeEmpty: () => ({
      v: 1, kind: 'location',
      location: { latitude: 0, longitude: 0 },
    }),
  },
  contact: {
    kind: 'contact',
    label: 'Contato',
    tagline: 'Cartão de visita compartilhável',
    Icon: IdentificationCard,
    accent: 'indigo',
    endpoint: '/message/sendContact',
    availability: 'ga',
    makeEmpty: () => ({
      v: 1, kind: 'contact',
      contact: { contacts: [{ fullName: '', phone: '' }] },
    }),
  },
}

export const INTERACTIVE_KIND_ORDER: InteractiveKind[] = [
  'reply', 'list', 'cta', 'pix', 'carousel', 'poll', 'location', 'contact',
]
