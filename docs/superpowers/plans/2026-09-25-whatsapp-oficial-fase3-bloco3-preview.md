# WhatsApp Oficial Fase 3 — Bloco 3: Preview único de mensagem WhatsApp — Plano de Implementação

> **Para quem for executar:** use `subagent-driven-development` (recomendado) ou `executing-plans`. Passos usam checkbox (`- [ ]`).

**Objetivo:** hoje o preview de "como o WhatsApp vai mostrar a mensagem" (`WhatsAppPhonePreview.tsx`) só sabe renderizar texto simples + 1 mídia solta — nenhuma das 8 mensagens interativas (botões, lista, carrossel, etc.) aparece nele, e nenhum campo de template rico (header/footer/botões/carrossel, criados no Bloco 2a) é mostrado. Isso significa que hoje, ao montar uma campanha com interativa pela Evolution, **o usuário não vê preview nenhum da interativa** — só do texto de fallback. Este bloco extrai a "moldura de celular" pra um componente reusável, cria um modelo de mensagem de preview único (`PreviewMessage`), 3 adaptadores puros (`fromPlainText`/`fromTemplate`/`fromInteractive`) que traduzem os 3 modelos de dado existentes (texto+mídia solta, `ParsedTemplate` do Bloco 2a, `InteractiveMessage` já existente) pra esse modelo único, e migra os 2 únicos chamadores existentes.

**Correção de escopo vs. o plano macro original:** o plano macro (`~/.claude/plans/eventual-toasting-diffie.md`) assumia que o componente vivia em `src/features/whatsapp/components/preview/` — mapeamento real (2026-09-25) confirmou que ele vive em `src/features/campaigns/components/preview/WhatsAppPhonePreview.tsx`. Este plano constrói os componentes novos NO MESMO diretório real (`src/features/campaigns/components/preview/`), sem mover nada — mudar de diretório seria churn desnecessário sem ganho.

**Arquitetura:**
- `previewTypes.ts` define `PreviewMessage` (união: `bubble | carousel | list | location | contact`) — o único formato que os componentes de UI sabem renderizar.
- `previewAdapters.ts` (`fromPlainText`, `fromTemplate`, `fromInteractive`) são PUROS e **nunca interpolam variável** (`{nome}` etc.) — só transformam FORMA. Quem chama já entrega o texto pronto (mesma responsabilidade que os 2 call sites já têm hoje) ou usa a função `interpolateVars` real (`@/shared/lib/messageVars`, criada no Bloco 2a) antes de montar a mensagem — substituindo a interpolação ad-hoc duplicada que `WhatsAppPhonePreview.tsx` fazia sozinha com regex própria (achado real do mapeamento: essa era uma 3ª cópia da mesma lógica de `interpolateVars`, mesma classe de bug de "espelho dessincronizado" já documentada no CLAUDE.md).
- `PhoneFrame.tsx` é só "chrome" (moldura + header verde + barra de input), com um slot `children` pra qualquer conteúdo.
- `MessagePreview.tsx` despacha pro componente certo (`MessageBubble`/`CarouselStrip`/`ListMessage`/`LocationMessage`/`ContactMessage`) conforme `message.kind`.
- `formatWhatsAppText.tsx` interpreta `*negrito*`/`_itálico_`/`~tachado~`/`` ```mono``` `` — não existia NENHUM utilitário equivalente antes (confirmado por grep amplo); implementado como parser de token + componente React (nunca `dangerouslySetInnerHTML`, seguindo a regra de segurança React do projeto).
- `useSampleLead.ts` + `LeadPreviewSelector.tsx` — infraestrutura de "ver com: [lead]" pronta, mas os 2 call sites migrados nesta bloc a usam SEM leads reais (`options.length <= 1` esconde o seletor), preservando 100% do comportamento visual de hoje; futuros blocos (4/6) plugam leads reais.
- **Vídeo no preview é sempre um placeholder** (decisão já firmada no plano macro — CSP não tem `media-src` dedicado, e não vale a pena investigar isso agora). **Documento também é sempre um card de ícone genérico**, igual já era antes.
- `WhatsAppPhonePreview.tsx` é **apagado** ao final (substituído integralmente, 0 outros importadores confirmados por grep).

**Tech Stack:** React + TypeScript + Vitest (funções puras: `previewAdapters.ts`, `formatWhatsAppText.tsx`'s `tokenizeWhatsAppText`). Componentes de UI (`PhoneFrame`, `MessageBubble`, etc.) não ganham teste automatizado de renderização nesta bloc — o projeto não usa React Testing Library hoje e introduzir essa dependência é fora de escopo; a verificação de UI é visual (ver Task 10).

## Estado atual confirmado (mapeamento completo já feito — não reler)

- Path real: `src/features/campaigns/components/preview/WhatsAppPhonePreview.tsx` (132 linhas). Props: `{ body: string; mediaPreviewUrl: string | null; mediaType: string | null }`. Faz sua PRÓPRIA interpolação de `{nome}/{email}/{telefone}/{cidade}/{empresa}/{data}/{hora}` via `.replace()` regex (linhas 20-30) — duplicada da real `interpolateVars`. Renderiza só 3 tipos de mídia solta (`image`/`document`|`pdf`/`video`), texto truncado em 200 chars, ZERO suporte a interativa/template rico.
- 2 chamadores confirmados (nenhum 3º):
  1. `CampaignCreateModal.tsx:4900` — painel lateral fixo do step 1 (`showPhonePreview`, linha 2158: `step === 1 && channel === 'whatsapp'`). `body={isTemplateMode ? templatePreviewText : activeBody}`. Variáveis confirmadas por leitura direta do código: `chosenTemplate` (linha 2126), `isTemplateMode` (linha 2127), `templatePreviewText` (linhas 2128-2133, via `resolveTemplatePreviewText`), `interactiveMsg` (estado usado em `normalizeForPersist(interactiveMsg)` nas linhas 1681/1738/1912), `interactiveAllowedForCampaignType` (linha 896: `channel === 'whatsapp' && waProvider !== 'meta_official' && campaignTypeAllowsInteractive(campaignType) && org?.interactive_messages_enabled === true`), `activeBody`, `mediaPreviewUrl`, `mediaType`.
  2. `TemplateEditorModal.tsx:523` — `<WhatsAppPhonePreview body={previewText} mediaPreviewUrl={null} mediaType={null} />` (mídia SEMPRE null aqui, mesmo que o template tenha header de mídia — confirma que hoje esse header nunca aparece no preview deste editor). `previewText` (linha 311): `resolveTemplatePreviewText(bodyText, variableMap, exampleValues) || 'Corpo do template aparecerá aqui...'`. **Confirmado**: este editor só tem estado de `body`/`variableMap`/`exampleValues` — NÃO tem estado de header/footer/botões/carrossel (isso é o Bloco 4, "Estúdio", que ainda não existe). O preview desta bloc mostra o header/footer/botões/carrossel do template ORIGINAL (se for edição de um template já rico), sobrepondo só o corpo com o texto sendo editado ao vivo.
- `src/shared/lib/whatsappTemplate/types.ts` — `ParsedTemplate`/`ParsedButton`/`ParsedCard` confirmados (Bloco 2a). `ParsedTemplate.header` pra mídia só carrega `exampleHandle` (URL assinada da Meta ou `undefined`); header TEXT com variável **não tem valor de exemplo capturado** no modelo parseado (gap conhecido, documentado no código — preview mostra `[exemplo]` genérico nesse caso).
- `src/shared/lib/interactive/types.ts` — `InteractiveMessage`/`InteractiveKind`/`CarouselCard.videoUrl?` confirmados (Bloco 2b).
- `src/shared/lib/messageVars.ts` — `interpolateVars`/`MessageVarsLead` já existem (criados no Bloco 2a).
- CSP (`nginx.conf`, 3 ocorrências idênticas): `img-src 'self' data: blob: https:;` — qualquer HTTPS já passa, **nenhuma mudança de CSP necessária** pra exibir imagem do CDN da Meta (`scontent.whatsapp.net`).
- Nenhum dos editores (`CarouselEditor`/`ButtonsEditor`/`ListEditor`/etc.) tem preview próprio nem usa `WhatsAppPhonePreview` hoje.
- Zero teste (unit/component/E2E) cobre `WhatsAppPhonePreview` hoje — nenhuma rede de segurança a preservar.

---

## Task 1: `previewTypes.ts` — modelo único de mensagem de preview

**Arquivos:**
- Criar: `src/features/campaigns/components/preview/previewTypes.ts`

- [x] **Passo 1: Escrever o arquivo**

```ts
// src/features/campaigns/components/preview/previewTypes.ts
//
// Modelo ÚNICO que os componentes de preview sabem renderizar -- os 3
// modelos de dado reais do projeto (texto+mídia solta da campanha,
// ParsedTemplate do Bloco 2a, InteractiveMessage já existente) são
// traduzidos pra isto via previewAdapters.ts (fromPlainText/fromTemplate/
// fromInteractive). Nunca confundir: isto é só forma de EXIBIÇÃO, não é
// persistido em lugar nenhum.

export type PreviewHeader =
  | { kind: 'text'; text: string }
  | { kind: 'image'; url: string | null } // url null = sem valor resolvido ainda -> mostra placeholder
  | { kind: 'video' } // vídeo é SEMPRE placeholder no preview (decisão do plano macro -- CSP sem media-src dedicado)
  | { kind: 'document'; filename?: string }

export type PreviewButtonKind = 'reply' | 'url' | 'phone' | 'copy'
export interface PreviewButton {
  kind: PreviewButtonKind
  label: string
}

export interface PreviewCard {
  header: PreviewHeader | null
  body: string
  buttons: PreviewButton[]
}

export interface PreviewBubble {
  kind: 'bubble'
  header: PreviewHeader | null
  body: string
  footer: string | null
  buttons: PreviewButton[]
}

export interface PreviewCarousel {
  kind: 'carousel'
  body: string
  cards: PreviewCard[]
}

export interface PreviewListRow {
  title: string
  description?: string
}
export interface PreviewListSection {
  title: string
  rows: PreviewListRow[]
}
export interface PreviewList {
  kind: 'list'
  body: string
  footer: string | null
  buttonText: string
  sections: PreviewListSection[]
}

export interface PreviewLocation {
  kind: 'location'
  latitude: number
  longitude: number
  name?: string
  address?: string
}

export interface PreviewContactEntry {
  fullName: string
  phone: string
  organization?: string
}
export interface PreviewContact {
  kind: 'contact'
  contacts: PreviewContactEntry[]
}

export type PreviewMessage = PreviewBubble | PreviewCarousel | PreviewList | PreviewLocation | PreviewContact
```

- [x] **Passo 2:** `pnpm build` — confirmar 0 erro (arquivo novo, sem consumidor ainda).

---

## Task 2: `previewAdapters.ts` — os 3 tradutores puros

**Arquivos:**
- Criar: `src/features/campaigns/components/preview/previewAdapters.ts`
- Teste: `src/features/campaigns/components/preview/__tests__/previewAdapters.test.ts`

- [x] **Passo 1: Escrever o módulo**

```ts
// src/features/campaigns/components/preview/previewAdapters.ts
//
// 3 adaptadores PUROS -- nunca interpolam variável ({nome} etc.), só
// transformam FORMA. `bodyOverride` é o texto JÁ resolvido por quem chama
// (via interpolateVars ou resolveTemplatePreviewText) -- sem isso, o
// adaptador usa o texto cru do modelo de origem (com {{1}}/{nome} visíveis,
// aceitável como fallback mas nunca o caminho preferido num call site real).

import type { ParsedTemplate, ParsedButton as TemplateParsedButton } from '@/shared/lib/whatsappTemplate/types'
import type { InteractiveMessage, InteractiveButton, CarouselCard as InteractiveCarouselCard } from '@/shared/lib/interactive/types'
import type { PreviewMessage, PreviewHeader, PreviewButton, PreviewCard } from './previewTypes'

function templateButtonToPreview(b: TemplateParsedButton): PreviewButton {
  switch (b.kind) {
    case 'QUICK_REPLY': return { kind: 'reply', label: b.text }
    case 'URL': return { kind: 'url', label: b.text }
    case 'PHONE_NUMBER': return { kind: 'phone', label: b.text }
    case 'COPY_CODE': return { kind: 'copy', label: b.text }
  }
}

function interactiveButtonToPreview(b: InteractiveButton): PreviewButton {
  switch (b.kind) {
    case 'reply': return { kind: 'reply', label: b.label }
    case 'url': return { kind: 'url', label: b.label }
    case 'copy': return { kind: 'copy', label: b.label }
    // PIX não tem representação visual própria no preview ainda (é
    // Evolution-only, botão real da Meta não existe) -- mostrado como
    // botão genérico pra nunca "sumir calado" da tela.
    case 'pix': return { kind: 'reply', label: b.label }
  }
}

function mediaHeaderFromExampleHandle(format: 'IMAGE' | 'VIDEO' | 'DOCUMENT', exampleHandle: string | undefined): PreviewHeader {
  if (format === 'VIDEO') return { kind: 'video' }
  if (format === 'DOCUMENT') return { kind: 'document' }
  return { kind: 'image', url: exampleHandle ?? null }
}

export function fromTemplate(parsed: ParsedTemplate, bodyOverride?: string): PreviewMessage {
  const body = bodyOverride ?? parsed.body

  if (parsed.isCarousel) {
    return {
      kind: 'carousel',
      body,
      cards: parsed.cards.map((card): PreviewCard => ({
        header: card.header ? mediaHeaderFromExampleHandle(card.header.format, card.header.exampleHandle) : null,
        body: card.body,
        buttons: card.buttons.map(templateButtonToPreview),
      })),
    }
  }

  const header: PreviewHeader | null = parsed.header
    ? parsed.header.format === 'TEXT'
      // Achado do Bloco 2a: ParsedTemplate não guarda valor de exemplo pro
      // header de TEXTO (só body tem bodyExample/bodyNamedExample) --
      // mostra placeholder genérico quando há variável, mesma convenção
      // de buildTemplateComponents ao montar o exemplo pro submit.
      ? { kind: 'text', text: parsed.header.hasVariable ? parsed.header.text.replace(/\{\{1\}\}/, '[exemplo]') : parsed.header.text }
      : mediaHeaderFromExampleHandle(parsed.header.format, parsed.header.exampleHandle)
    : null

  return { kind: 'bubble', header, body, footer: parsed.footer, buttons: parsed.buttons.map(templateButtonToPreview) }
}

export function fromInteractive(msg: InteractiveMessage, bodyOverride?: string): PreviewMessage {
  const body = bodyOverride ?? msg.fallbackText ?? ''

  if (msg.kind === 'carousel') {
    const cards = msg.carousel?.cards ?? []
    return {
      kind: 'carousel',
      body,
      cards: cards.map((card: InteractiveCarouselCard): PreviewCard => ({
        header: card.videoUrl && !card.imageUrl ? { kind: 'video' } : { kind: 'image', url: card.imageUrl || null },
        body: card.body,
        buttons: card.buttons.map(interactiveButtonToPreview),
      })),
    }
  }

  if (msg.kind === 'list') {
    const list = msg.list
    return {
      kind: 'list',
      body,
      footer: msg.footer ?? null,
      buttonText: list?.buttonText ?? '',
      sections: (list?.sections ?? []).map(s => ({
        title: s.title,
        rows: s.rows.map(r => ({ title: r.title, description: r.description })),
      })),
    }
  }

  if (msg.kind === 'location') {
    const loc = msg.location
    return { kind: 'location', latitude: loc?.latitude ?? 0, longitude: loc?.longitude ?? 0, name: loc?.name, address: loc?.address }
  }

  if (msg.kind === 'contact') {
    const contacts = msg.contact?.contacts ?? []
    return { kind: 'contact', contacts: contacts.map(c => ({ fullName: c.fullName, phone: c.phone, organization: c.organization })) }
  }

  // reply | cta | pix | poll -- todos viram bolha com botões. Enquete não
  // tem representação visual própria ainda: as opções aparecem como
  // "botões" de resposta (aproximação aceitável, nunca "some calada").
  const isPoll = msg.kind === 'poll'
  const buttons = isPoll
    ? (msg.poll?.options ?? []).map((o): PreviewButton => ({ kind: 'reply', label: o.text }))
    : (msg.buttons ?? []).map(interactiveButtonToPreview)
  return {
    kind: 'bubble',
    header: msg.title ? { kind: 'text', text: msg.title } : null,
    body: isPoll ? (msg.poll?.question ?? body) : body,
    footer: msg.footer ?? null,
    buttons,
  }
}

export function fromPlainText(body: string, media?: { url: string; type: 'image' | 'video' | 'document' | 'audio' }): PreviewMessage {
  const header: PreviewHeader | null = !media
    ? null
    : media.type === 'image' ? { kind: 'image', url: media.url }
    : media.type === 'video' ? { kind: 'video' }
    : { kind: 'document' } // document e audio (sem player no preview) caem no mesmo card genérico
  return { kind: 'bubble', header, body, footer: null, buttons: [] }
}
```

- [x] **Passo 2: Testes**

```ts
// src/features/campaigns/components/preview/__tests__/previewAdapters.test.ts
import { describe, it, expect } from 'vitest'
import { fromTemplate, fromInteractive, fromPlainText } from '../previewAdapters'
import type { ParsedTemplate } from '@/shared/lib/whatsappTemplate/types'
import type { InteractiveMessage } from '@/shared/lib/interactive/types'

const EMPTY_TEMPLATE: ParsedTemplate = {
  header: null, body: 'corpo', bodyExample: [], bodyNamedExample: {}, footer: null,
  buttons: [], isCarousel: false, cards: [], unknownComponents: [],
}

describe('fromTemplate', () => {
  it('template só-texto vira bolha simples sem header/footer/botões', () => {
    expect(fromTemplate(EMPTY_TEMPLATE)).toEqual({ kind: 'bubble', header: null, body: 'corpo', footer: null, buttons: [] })
  })

  it('bodyOverride substitui o body cru do template', () => {
    expect(fromTemplate(EMPTY_TEMPLATE, 'ja resolvido').body).toBe('ja resolvido')
  })

  it('header de mídia usa exampleHandle como url; sem handle vira null (placeholder)', () => {
    const tpl: ParsedTemplate = { ...EMPTY_TEMPLATE, header: { format: 'IMAGE', exampleHandle: 'https://cdn.meta/x.png' } }
    expect(fromTemplate(tpl)).toMatchObject({ header: { kind: 'image', url: 'https://cdn.meta/x.png' } })
    const semHandle: ParsedTemplate = { ...EMPTY_TEMPLATE, header: { format: 'IMAGE' } }
    expect(fromTemplate(semHandle)).toMatchObject({ header: { kind: 'image', url: null } })
  })

  it('header de vídeo/documento nunca carrega url (sempre placeholder)', () => {
    const video: ParsedTemplate = { ...EMPTY_TEMPLATE, header: { format: 'VIDEO', exampleHandle: 'https://cdn.meta/v.mp4' } }
    expect(fromTemplate(video)).toMatchObject({ header: { kind: 'video' } })
    const doc: ParsedTemplate = { ...EMPTY_TEMPLATE, header: { format: 'DOCUMENT' } }
    expect(fromTemplate(doc)).toMatchObject({ header: { kind: 'document' } })
  })

  it('header de texto com variável mostra placeholder [exemplo] no lugar de {{1}}', () => {
    const tpl: ParsedTemplate = { ...EMPTY_TEMPLATE, header: { format: 'TEXT', text: 'Olá {{1}}', hasVariable: true } }
    expect(fromTemplate(tpl)).toMatchObject({ header: { kind: 'text', text: 'Olá [exemplo]' } })
  })

  it('template com botões mapeia os 4 tipos corretamente', () => {
    const tpl: ParsedTemplate = {
      ...EMPTY_TEMPLATE,
      buttons: [
        { kind: 'QUICK_REPLY', text: 'a' }, { kind: 'URL', text: 'b', url: 'https://x.com', hasVariable: false },
        { kind: 'PHONE_NUMBER', text: 'c', phoneNumber: '123' }, { kind: 'COPY_CODE', text: 'd', example: ['X'] },
      ],
    }
    expect(fromTemplate(tpl)).toMatchObject({
      buttons: [{ kind: 'reply', label: 'a' }, { kind: 'url', label: 'b' }, { kind: 'phone', label: 'c' }, { kind: 'copy', label: 'd' }],
    })
  })

  it('template carrossel vira PreviewCarousel com os cards mapeados', () => {
    const tpl: ParsedTemplate = {
      ...EMPTY_TEMPLATE, isCarousel: true, body: 'corpo do carrossel',
      cards: [{ header: { format: 'IMAGE', exampleHandle: 'https://x.com/a.png' }, body: 'card1', buttons: [{ kind: 'QUICK_REPLY', text: 'q' }] }],
    }
    expect(fromTemplate(tpl)).toEqual({
      kind: 'carousel', body: 'corpo do carrossel',
      cards: [{ header: { kind: 'image', url: 'https://x.com/a.png' }, body: 'card1', buttons: [{ kind: 'reply', label: 'q' }] }],
    })
  })
})

describe('fromInteractive', () => {
  it('reply vira bolha com botões mapeados', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'reply', buttons: [{ kind: 'reply', label: 'Ok', id: '1' }] }
    expect(fromInteractive(msg, 'corpo resolvido')).toEqual({ kind: 'bubble', header: null, body: 'corpo resolvido', footer: null, buttons: [{ kind: 'reply', label: 'Ok' }] })
  })

  it('title vira header de texto', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'cta', title: 'Título', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] }
    expect(fromInteractive(msg, 'corpo')).toMatchObject({ header: { kind: 'text', text: 'Título' } })
  })

  it('list vira PreviewList com seções/linhas mapeadas', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'list', list: { buttonText: 'Ver', sections: [{ title: 'S1', rows: [{ title: 'R1', description: 'D1', rowId: 'x' }] }] } }
    expect(fromInteractive(msg, 'corpo')).toEqual({
      kind: 'list', body: 'corpo', footer: null, buttonText: 'Ver',
      sections: [{ title: 'S1', rows: [{ title: 'R1', description: 'D1' }] }],
    })
  })

  it('carousel interativo com videoUrl (sem imageUrl) usa header de vídeo', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'carousel', carousel: { cards: [{ body: 'c1', imageUrl: '', videoUrl: 'https://x.com/v.mp4', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] }] } }
    expect(fromInteractive(msg, 'corpo')).toMatchObject({ kind: 'carousel', cards: [{ header: { kind: 'video' } }] })
  })

  it('carousel interativo com imageUrl usa header de imagem', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'carousel', carousel: { cards: [{ body: 'c1', imageUrl: 'https://x.com/a.png', buttons: [{ kind: 'reply', label: 'Ok', id: '1' }] }] } }
    expect(fromInteractive(msg, 'corpo')).toMatchObject({ cards: [{ header: { kind: 'image', url: 'https://x.com/a.png' } }] })
  })

  it('location vira PreviewLocation', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: -8.05, longitude: -34.9, name: 'Recife' } }
    expect(fromInteractive(msg)).toEqual({ kind: 'location', latitude: -8.05, longitude: -34.9, name: 'Recife', address: undefined })
  })

  it('contact vira PreviewContact', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'contact', contact: { contacts: [{ fullName: 'Maria', phone: '5581999999999' }] } }
    expect(fromInteractive(msg)).toEqual({ kind: 'contact', contacts: [{ fullName: 'Maria', phone: '5581999999999', organization: undefined }] })
  })

  it('poll vira bolha usando a pergunta como corpo e as opções como botões', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'poll', poll: { question: 'Qual prefere?', options: [{ id: '1', text: 'A' }, { id: '2', text: 'B' }], selectableCount: 1 } }
    expect(fromInteractive(msg)).toEqual({ kind: 'bubble', header: null, body: 'Qual prefere?', footer: null, buttons: [{ kind: 'reply', label: 'A' }, { kind: 'reply', label: 'B' }] })
  })

  it('pix vira bolha com o botão pix mapeado como resposta rápida (sem visual próprio ainda)', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'pix', buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'X', keyType: 'cpf', key: '1' }] }
    expect(fromInteractive(msg, 'corpo')).toMatchObject({ buttons: [{ kind: 'reply', label: 'Pagar' }] })
  })
})

describe('fromPlainText', () => {
  it('sem mídia vira bolha sem header', () => {
    expect(fromPlainText('oi')).toEqual({ kind: 'bubble', header: null, body: 'oi', footer: null, buttons: [] })
  })

  it('mídia de imagem vira header de imagem com url', () => {
    expect(fromPlainText('oi', { url: 'https://x.com/a.png', type: 'image' })).toMatchObject({ header: { kind: 'image', url: 'https://x.com/a.png' } })
  })

  it('mídia de vídeo vira header de vídeo (sem url, placeholder)', () => {
    expect(fromPlainText('oi', { url: 'https://x.com/v.mp4', type: 'video' })).toMatchObject({ header: { kind: 'video' } })
  })

  it('mídia de documento e áudio caem no mesmo header de documento genérico', () => {
    expect(fromPlainText('oi', { url: 'x', type: 'document' })).toMatchObject({ header: { kind: 'document' } })
    expect(fromPlainText('oi', { url: 'x', type: 'audio' })).toMatchObject({ header: { kind: 'document' } })
  })
})
```

- [x] **Passo 3: Rodar os testes**

```bash
pnpm vitest run src/features/campaigns/components/preview
```
Esperado: 20 `ok`.

---

## Task 3: `formatWhatsAppText.tsx` — formatação de texto estilo WhatsApp

**Arquivos:**
- Criar: `src/features/campaigns/components/preview/formatWhatsAppText.tsx`
- Teste: `src/features/campaigns/components/preview/__tests__/formatWhatsAppText.test.ts`

- [x] **Passo 1: Escrever o módulo**

```tsx
// src/features/campaigns/components/preview/formatWhatsAppText.tsx
//
// Interpreta a sintaxe de formatação de texto do WhatsApp -- negrito
// *texto*, itálico _texto_, tachado ~texto~, monoespaçado ```texto``` --
// pra exibir no preview exatamente como o destinatário veria. NÃO existia
// nenhum utilitário equivalente no projeto antes deste bloco (confirmado
// por grep amplo em src/features/whatsapp e src/features/campaigns) --
// WhatsAppPhonePreview.tsx mostrava "*negrito*" como texto cru.
//
// Implementado como parser de token + componente React puro -- NUNCA
// dangerouslySetInnerHTML (regra de segurança React do projeto). Não
// suporta aninhamento (o próprio WhatsApp também não garante isso de
// forma confiável).

export type FormatToken =
  | { type: 'text'; text: string }
  | { type: 'bold' | 'italic' | 'strike' | 'mono'; text: string }

const FORMAT_REGEX = /```([^`\n]+)```|\*([^*\n]+)\*|_([^_\n]+)_|~([^~\n]+)~/g

export function tokenizeWhatsAppText(text: string): FormatToken[] {
  const tokens: FormatToken[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  FORMAT_REGEX.lastIndex = 0
  while ((match = FORMAT_REGEX.exec(text))) {
    if (match.index > lastIndex) tokens.push({ type: 'text', text: text.slice(lastIndex, match.index) })
    if (match[1] !== undefined) tokens.push({ type: 'mono', text: match[1] })
    else if (match[2] !== undefined) tokens.push({ type: 'bold', text: match[2] })
    else if (match[3] !== undefined) tokens.push({ type: 'italic', text: match[3] })
    else if (match[4] !== undefined) tokens.push({ type: 'strike', text: match[4] })
    lastIndex = FORMAT_REGEX.lastIndex
  }
  if (lastIndex < text.length) tokens.push({ type: 'text', text: text.slice(lastIndex) })
  return tokens
}

export function WhatsAppFormattedText({ text }: { text: string }) {
  const tokens = tokenizeWhatsAppText(text)
  return (
    <>
      {tokens.map((token, i) => {
        if (token.type === 'text') return <span key={i}>{token.text}</span>
        if (token.type === 'bold') return <strong key={i}>{token.text}</strong>
        if (token.type === 'italic') return <em key={i}>{token.text}</em>
        if (token.type === 'strike') return <s key={i}>{token.text}</s>
        return <code key={i} className="bg-black/5 rounded px-0.5">{token.text}</code>
      })}
    </>
  )
}
```

- [x] **Passo 2: Testes**

```ts
// src/features/campaigns/components/preview/__tests__/formatWhatsAppText.test.ts
import { describe, it, expect } from 'vitest'
import { tokenizeWhatsAppText } from '../formatWhatsAppText'

describe('tokenizeWhatsAppText', () => {
  it('texto sem formatação vira um único token de texto', () => {
    expect(tokenizeWhatsAppText('Olá mundo')).toEqual([{ type: 'text', text: 'Olá mundo' }])
  })
  it('negrito com *asterisco simples*', () => {
    expect(tokenizeWhatsAppText('Isso é *importante* agora')).toEqual([
      { type: 'text', text: 'Isso é ' }, { type: 'bold', text: 'importante' }, { type: 'text', text: ' agora' },
    ])
  })
  it('itálico com _underscore_', () => {
    expect(tokenizeWhatsAppText('_aviso_')).toEqual([{ type: 'italic', text: 'aviso' }])
  })
  it('tachado com ~til~', () => {
    expect(tokenizeWhatsAppText('~antigo~')).toEqual([{ type: 'strike', text: 'antigo' }])
  })
  it('monoespaçado com crase tripla', () => {
    expect(tokenizeWhatsAppText('```codigo```')).toEqual([{ type: 'mono', text: 'codigo' }])
  })
  it('combina múltiplos marcadores na mesma string', () => {
    expect(tokenizeWhatsAppText('*bold* e _italic_ e ~strike~')).toEqual([
      { type: 'bold', text: 'bold' }, { type: 'text', text: ' e ' },
      { type: 'italic', text: 'italic' }, { type: 'text', text: ' e ' },
      { type: 'strike', text: 'strike' },
    ])
  })
  it('asterisco sem par de fechamento é tratado como texto literal', () => {
    expect(tokenizeWhatsAppText('preço: R$ 10 * 2')).toEqual([{ type: 'text', text: 'preço: R$ 10 * 2' }])
  })
  it('string vazia devolve array vazio', () => {
    expect(tokenizeWhatsAppText('')).toEqual([])
  })
  it('marcador que não fecha na mesma linha (quebra de linha no meio) não é interpretado', () => {
    expect(tokenizeWhatsAppText('*linha1\nlinha2*')).toEqual([{ type: 'text', text: '*linha1\nlinha2*' }])
  })
  it('chamando 2x seguidas na mesma string dá o mesmo resultado (lastIndex resetado corretamente)', () => {
    const a = tokenizeWhatsAppText('*x*')
    const b = tokenizeWhatsAppText('*x*')
    expect(a).toEqual(b)
  })
})
```

- [x] **Passo 3: Rodar os testes** — esperado 10 `ok`.

- [x] **Passo 4: `pnpm build`** — confirmar 0 erro.

---

## Task 4: `PhoneFrame.tsx` — moldura de celular extraída

**Arquivos:**
- Criar: `src/features/campaigns/components/preview/PhoneFrame.tsx`

- [x] **Passo 1: Escrever o componente** (extraído de `WhatsAppPhonePreview.tsx`, linhas 33-46 + 65-68 + 115-131, versão anterior a este bloco — só o "chrome", sem nenhum conteúdo de mensagem embutido)

```tsx
// src/features/campaigns/components/preview/PhoneFrame.tsx
//
// Moldura de celular extraída de WhatsAppPhonePreview.tsx (versão anterior
// a este bloco) -- puro "chrome" (moldura, notch, header verde do
// WhatsApp, fundo de chat, barra de input), sem NENHUM conteúdo de
// mensagem embutido. `children` entra dentro da área de "chat background".

import { Phone, VideoCamera, Microphone } from '@phosphor-icons/react'

interface PhoneFrameProps {
  contactName?: string
  children: React.ReactNode
}

export function PhoneFrame({ contactName = 'João Silva', children }: PhoneFrameProps) {
  const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

  return (
    <div className="flex flex-col items-center w-full px-3 py-4">
      <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-3">
        Preview WhatsApp
      </p>

      <div className="w-[224px] bg-[#111] rounded-[36px] p-[6px] shadow-2xl border border-white/10 ring-1 ring-white/5">
        <div className="flex justify-center mb-1">
          <div className="w-14 h-1 bg-[#333] rounded-full" />
        </div>

        <div className="rounded-[28px] overflow-hidden flex flex-col" style={{ height: 430, background: '#E5DDD5' }}>
          <div className="flex items-center gap-2 px-3 py-2.5 flex-shrink-0" style={{ background: '#075E54' }}>
            <div
              className="w-8 h-8 rounded-full flex items-center justify-center text-white font-bold text-xs flex-shrink-0"
              style={{ background: '#128C7E' }}
            >
              {contactName.charAt(0).toUpperCase()}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-white text-xs font-semibold leading-tight">{contactName}</p>
              <p className="text-[10px]" style={{ color: 'rgba(255,255,255,0.6)' }}>online</p>
            </div>
            <Phone size={13} className="text-white/60" weight="fill" />
            <VideoCamera size={13} className="text-white/60" weight="fill" />
          </div>

          {/* Chat background -- overflow-y-auto (não overflow-hidden como
              antes) porque agora o conteúdo pode ser mais alto que a tela
              fixa (carrossel, sheet de lista expandida). */}
          <div
            className="flex-1 p-2 overflow-y-auto overflow-x-hidden flex flex-col justify-end gap-1"
            style={{ backgroundImage: 'url("data:image/svg+xml,%3Csvg width=\'20\' height=\'20\' viewBox=\'0 0 20 20\' xmlns=\'http://www.w3.org/2000/svg\'%3E%3Cpath d=\'M0 0h20v20H0V0zm10 17.5c4.14 0 7.5-3.36 7.5-7.5S14.14 2.5 10 2.5 2.5 5.86 2.5 10s3.36 7.5 7.5 7.5z\' fill=\'%23B9B9B9\' fill-opacity=\'0.08\' fill-rule=\'evenodd\'/%3E%3C/svg%3E")' }}
          >
            {children}
          </div>

          <div className="flex items-center gap-1.5 px-2 py-2 flex-shrink-0" style={{ background: '#F0F0F0' }}>
            <div className="flex-1 rounded-full px-3 py-1.5 flex items-center" style={{ background: '#fff' }}>
              <p className="text-[10px]" style={{ color: '#aaa' }}>Mensagem</p>
            </div>
            <div className="w-7 h-7 rounded-full flex items-center justify-center" style={{ background: '#075E54' }}>
              <Microphone size={11} className="text-white" weight="fill" />
            </div>
          </div>
        </div>
      </div>

      <p className="text-[10px] text-muted-foreground mt-2 text-center leading-tight">
        Prévia de como o destinatário<br />verá a mensagem
      </p>
    </div>
  )
}
```

- [x] **Passo 2:** `pnpm build` — confirmar 0 erro.

---

## Task 5: `MessageBubble.tsx`, `CarouselStrip.tsx`, `ListMessage.tsx`, `LocationMessage.tsx`, `ContactMessage.tsx` — renderizadores por tipo

**Arquivos:**
- Criar os 5 arquivos abaixo em `src/features/campaigns/components/preview/`.

- [x] **Passo 1: `MessageBubble.tsx`** (bolha padrão — texto/template não-carrossel/reply/cta/pix/poll; botões acima de 3 colapsam em "Ver todas as opções")

```tsx
// src/features/campaigns/components/preview/MessageBubble.tsx
import { useState } from 'react'
import { FileText, VideoCamera as VideoIcon } from '@phosphor-icons/react'
import { WhatsAppFormattedText } from './formatWhatsAppText'
import type { PreviewBubble } from './previewTypes'

const MAX_INLINE_BUTTONS = 3

export function MessageBubble({ message, time }: { message: PreviewBubble; time: string }) {
  const [expanded, setExpanded] = useState(false)
  const visibleButtons = expanded ? message.buttons : message.buttons.slice(0, MAX_INLINE_BUTTONS)
  const hasMore = message.buttons.length > MAX_INLINE_BUTTONS && !expanded

  return (
    <div className="max-w-[88%] self-start">
      <div className="rounded-b-2xl rounded-tr-2xl shadow-sm overflow-hidden" style={{ background: '#fff' }}>
        {message.header?.kind === 'image' && (
          message.header.url
            ? <img src={message.header.url} alt="" className="w-full object-cover" style={{ maxHeight: 100 }} />
            : <div className="w-full flex items-center justify-center" style={{ height: 80, background: '#eee' }}><span className="text-[10px] text-gray-400">Imagem do cabeçalho</span></div>
        )}
        {message.header?.kind === 'video' && (
          <div className="relative flex items-center justify-center" style={{ height: 72, background: '#000' }}>
            <VideoIcon size={22} className="text-white/70" weight="fill" />
          </div>
        )}
        {message.header?.kind === 'document' && (
          <div className="flex items-center gap-2 px-2 py-2" style={{ background: '#f0f0f0' }}>
            <div className="w-7 h-7 rounded flex items-center justify-center" style={{ background: '#2196F3' }}>
              <FileText size={14} className="text-white" weight="fill" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-[10px] text-gray-700 font-medium truncate">{message.header.filename ?? 'documento.pdf'}</p>
              <p className="text-[9px] text-gray-400">Documento</p>
            </div>
          </div>
        )}

        <div className="px-2.5 py-2">
          {message.header?.kind === 'text' && (
            <p className="text-xs font-semibold text-gray-800 mb-1"><WhatsAppFormattedText text={message.header.text} /></p>
          )}
          <p className="text-xs text-gray-800 whitespace-pre-wrap leading-relaxed break-words">
            <WhatsAppFormattedText text={message.body.slice(0, 400)} />{message.body.length > 400 ? '…' : ''}
          </p>
          {message.footer && <p className="text-[10px] text-gray-400 mt-1">{message.footer}</p>}
          <p className="text-[10px] text-right mt-0.5" style={{ color: '#999' }}>{time} ✓✓</p>
        </div>

        {message.buttons.length > 0 && (
          <div className="border-t" style={{ borderColor: '#eee' }}>
            {visibleButtons.map((b, i) => (
              <p key={i} className="text-[11px] text-center py-1.5 border-b last:border-b-0" style={{ color: '#00A5F4', borderColor: '#eee' }}>
                {b.label}
              </p>
            ))}
            {hasMore && (
              <button type="button" onClick={() => setExpanded(true)} className="w-full text-[11px] text-center py-1.5" style={{ color: '#00A5F4' }}>
                Ver todas as opções
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
```

- [x] **Passo 2: `CarouselStrip.tsx`**

```tsx
// src/features/campaigns/components/preview/CarouselStrip.tsx
import { FileText, VideoCamera as VideoIcon } from '@phosphor-icons/react'
import { WhatsAppFormattedText } from './formatWhatsAppText'
import type { PreviewCarousel } from './previewTypes'

export function CarouselStrip({ message, time }: { message: PreviewCarousel; time: string }) {
  return (
    <div className="max-w-[92%] self-start">
      {message.body && (
        <div className="rounded-2xl shadow-sm mb-1 px-2.5 py-2" style={{ background: '#fff' }}>
          <p className="text-xs text-gray-800 whitespace-pre-wrap leading-relaxed break-words">
            <WhatsAppFormattedText text={message.body} />
          </p>
          <p className="text-[10px] text-right mt-0.5" style={{ color: '#999' }}>{time} ✓✓</p>
        </div>
      )}
      <div className="flex gap-1.5 overflow-x-auto pb-1" style={{ scrollSnapType: 'x mandatory' }}>
        {message.cards.map((card, i) => (
          <div key={i} className="flex-shrink-0 rounded-xl overflow-hidden shadow-sm" style={{ width: 140, background: '#fff', scrollSnapAlign: 'start' }}>
            {card.header?.kind === 'image' && (
              card.header.url
                ? <img src={card.header.url} alt="" className="w-full object-cover" style={{ height: 80 }} />
                : <div className="w-full flex items-center justify-center" style={{ height: 80, background: '#eee' }}><span className="text-[9px] text-gray-400">Imagem</span></div>
            )}
            {card.header?.kind === 'video' && (
              <div className="flex items-center justify-center" style={{ height: 80, background: '#000' }}>
                <VideoIcon size={18} className="text-white/70" weight="fill" />
              </div>
            )}
            {card.header?.kind === 'document' && (
              <div className="flex items-center justify-center" style={{ height: 80, background: '#f0f0f0' }}>
                <FileText size={18} className="text-gray-400" weight="fill" />
              </div>
            )}
            <div className="px-1.5 py-1.5">
              <p className="text-[10px] text-gray-800 leading-snug break-words">{card.body}</p>
            </div>
            {card.buttons.map((b, bi) => (
              <p key={bi} className="text-[10px] text-center py-1 border-t" style={{ color: '#00A5F4', borderColor: '#eee' }}>{b.label}</p>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
```

- [x] **Passo 3: `ListMessage.tsx`**

```tsx
// src/features/campaigns/components/preview/ListMessage.tsx
import { useState } from 'react'
import { WhatsAppFormattedText } from './formatWhatsAppText'
import type { PreviewList } from './previewTypes'

export function ListMessage({ message, time }: { message: PreviewList; time: string }) {
  const [sheetOpen, setSheetOpen] = useState(false)

  return (
    <div className="max-w-[88%] self-start relative">
      <div className="rounded-b-2xl rounded-tr-2xl shadow-sm overflow-hidden" style={{ background: '#fff' }}>
        <div className="px-2.5 py-2">
          <p className="text-xs text-gray-800 whitespace-pre-wrap leading-relaxed break-words">
            <WhatsAppFormattedText text={message.body} />
          </p>
          {message.footer && <p className="text-[10px] text-gray-400 mt-1">{message.footer}</p>}
          <p className="text-[10px] text-right mt-0.5" style={{ color: '#999' }}>{time} ✓✓</p>
        </div>
        <button
          type="button"
          onClick={() => setSheetOpen(v => !v)}
          className="w-full text-[11px] text-center py-1.5 border-t"
          style={{ color: '#00A5F4', borderColor: '#eee' }}
        >
          {message.buttonText || 'Ver opções'}
        </button>
      </div>

      {sheetOpen && (
        <div className="mt-1 rounded-xl shadow-sm overflow-hidden" style={{ background: '#fff' }}>
          {message.sections.map((section, si) => (
            <div key={si}>
              <p className="text-[10px] font-semibold text-gray-500 px-2.5 pt-2 pb-1 uppercase">{section.title}</p>
              {section.rows.map((row, ri) => (
                <div key={ri} className="px-2.5 py-1.5 border-t" style={{ borderColor: '#f5f5f5' }}>
                  <p className="text-[11px] text-gray-800">{row.title}</p>
                  {row.description && <p className="text-[10px] text-gray-400">{row.description}</p>}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
```

- [x] **Passo 4: `LocationMessage.tsx`**

```tsx
// src/features/campaigns/components/preview/LocationMessage.tsx
import { MapPin } from '@phosphor-icons/react'
import type { PreviewLocation } from './previewTypes'

export function LocationMessage({ message, time }: { message: PreviewLocation; time: string }) {
  return (
    <div className="max-w-[88%] self-start">
      <div className="rounded-b-2xl rounded-tr-2xl shadow-sm overflow-hidden" style={{ background: '#fff' }}>
        <div className="w-full flex items-center justify-center" style={{ height: 100, background: '#dde8e0' }}>
          <MapPin size={28} className="text-[#25D366]" weight="fill" />
        </div>
        <div className="px-2.5 py-2">
          {message.name && <p className="text-xs font-semibold text-gray-800">{message.name}</p>}
          {message.address && <p className="text-[10px] text-gray-500">{message.address}</p>}
          <p className="text-[10px] text-right mt-0.5" style={{ color: '#999' }}>{time} ✓✓</p>
        </div>
      </div>
    </div>
  )
}
```

- [x] **Passo 5: `ContactMessage.tsx`**

```tsx
// src/features/campaigns/components/preview/ContactMessage.tsx
import { User } from '@phosphor-icons/react'
import type { PreviewContact } from './previewTypes'

export function ContactMessage({ message, time }: { message: PreviewContact; time: string }) {
  return (
    <div className="max-w-[88%] self-start">
      <div className="rounded-b-2xl rounded-tr-2xl shadow-sm overflow-hidden" style={{ background: '#fff' }}>
        {message.contacts.map((c, i) => (
          <div key={i} className="flex items-center gap-2 px-2.5 py-2 border-b last:border-b-0" style={{ borderColor: '#f5f5f5' }}>
            <div className="w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0" style={{ background: '#e0e0e0' }}>
              <User size={16} className="text-gray-500" weight="fill" />
            </div>
            <div className="min-w-0">
              <p className="text-xs text-gray-800 font-medium truncate">{c.fullName}</p>
              <p className="text-[10px] text-gray-400 truncate">{c.phone}{c.organization ? ` · ${c.organization}` : ''}</p>
            </div>
          </div>
        ))}
        <p className="text-[10px] text-right px-2.5 pb-1.5" style={{ color: '#999' }}>{time} ✓✓</p>
      </div>
    </div>
  )
}
```

- [x] **Passo 6:** `pnpm build` — confirmar 0 erro nos 5 arquivos (ainda sem consumidor real, exceto entre si via `MessagePreview.tsx` na próxima task).

---

## Task 6: `MessagePreview.tsx` — dispatcher único

**Arquivos:**
- Criar: `src/features/campaigns/components/preview/MessagePreview.tsx`

- [x] **Passo 1: Escrever o componente**

```tsx
// src/features/campaigns/components/preview/MessagePreview.tsx
import { MessageBubble } from './MessageBubble'
import { CarouselStrip } from './CarouselStrip'
import { ListMessage } from './ListMessage'
import { LocationMessage } from './LocationMessage'
import { ContactMessage } from './ContactMessage'
import type { PreviewMessage } from './previewTypes'

export function MessagePreview({ message }: { message: PreviewMessage }) {
  const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  switch (message.kind) {
    case 'bubble': return <MessageBubble message={message} time={time} />
    case 'carousel': return <CarouselStrip message={message} time={time} />
    case 'list': return <ListMessage message={message} time={time} />
    case 'location': return <LocationMessage message={message} time={time} />
    case 'contact': return <ContactMessage message={message} time={time} />
  }
}
```

- [x] **Passo 2:** `pnpm build` — confirmar 0 erro. O `switch` é exaustivo sobre a união `PreviewMessage.kind` — se algum `case` faltasse, o TypeScript reportaria "not all code paths return a value" (nenhum `default` de propósito, pra pegar isso em tempo de compilação se a união crescer no futuro).

---

## Task 7: `useSampleLead.ts` + `LeadPreviewSelector.tsx` — infraestrutura de "Ver com: [lead]"

**Arquivos:**
- Criar: `src/features/campaigns/components/preview/useSampleLead.ts`
- Criar: `src/features/campaigns/components/preview/LeadPreviewSelector.tsx`

- [x] **Passo 1: Escrever o hook**

```ts
// src/features/campaigns/components/preview/useSampleLead.ts
//
// Estado de "qual lead usar no preview". Sem leads reais passados (`leads`
// vazio), usa o MESMO exemplo hardcoded que WhatsAppPhonePreview.tsx já
// usava antes deste bloco (João Silva/São Paulo/Restaurante) -- 0 mudança
// visual pros 2 call sites migrados nesta bloc, que não passam leads
// reais ainda. Futuros blocos (4 estúdio / 6 wizard) plugam leads reais
// passando `leads` não-vazio.

import { useMemo, useState } from 'react'
import type { MessageVarsLead } from '@/shared/lib/messageVars'

export interface SampleLeadOption extends MessageVarsLead {
  id: string
  label: string
}

const DEFAULT_SAMPLE: SampleLeadOption = {
  id: '__default__',
  label: 'João Silva (exemplo)',
  name: 'João Silva',
  email: 'joao@email.com',
  phone: '(11) 98765-4321',
  city: 'São Paulo',
  category: 'Restaurante',
}

export function useSampleLead(leads: SampleLeadOption[] = []) {
  const options = useMemo(() => (leads.length > 0 ? leads : [DEFAULT_SAMPLE]), [leads])
  const [selectedId, setSelectedId] = useState(options[0].id)
  const lead = options.find(o => o.id === selectedId) ?? options[0]
  return { lead, options, selectedId, setSelectedId }
}
```

- [x] **Passo 2: Escrever o seletor**

```tsx
// src/features/campaigns/components/preview/LeadPreviewSelector.tsx
import type { SampleLeadOption } from './useSampleLead'

interface Props {
  options: SampleLeadOption[]
  selectedId: string
  onChange: (id: string) => void
}

// Escondido quando só existe o exemplo padrão (options.length <= 1) -- só
// aparece quando algum chamador futuro passar leads reais pro
// useSampleLead. Garante 0 mudança visual nos 2 call sites migrados nesta
// bloc, que não passam leads reais.
export function LeadPreviewSelector({ options, selectedId, onChange }: Props) {
  if (options.length <= 1) return null
  return (
    <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground mb-2">
      Ver com:
      <select
        value={selectedId}
        onChange={e => onChange(e.target.value)}
        className="text-[10px] border rounded px-1 py-0.5 bg-background"
      >
        {options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
    </label>
  )
}
```

- [x] **Passo 3:** `pnpm build` — confirmar 0 erro.

- [x] **Passo 4: Commit** (Tasks 1-7 juntas — todo o módulo de preview novo, ainda sem migrar os call sites)
```bash
git add src/features/campaigns/components/preview/previewTypes.ts src/features/campaigns/components/preview/previewAdapters.ts src/features/campaigns/components/preview/__tests__/previewAdapters.test.ts src/features/campaigns/components/preview/formatWhatsAppText.tsx src/features/campaigns/components/preview/__tests__/formatWhatsAppText.test.ts src/features/campaigns/components/preview/PhoneFrame.tsx src/features/campaigns/components/preview/MessageBubble.tsx src/features/campaigns/components/preview/CarouselStrip.tsx src/features/campaigns/components/preview/ListMessage.tsx src/features/campaigns/components/preview/LocationMessage.tsx src/features/campaigns/components/preview/ContactMessage.tsx src/features/campaigns/components/preview/MessagePreview.tsx src/features/campaigns/components/preview/useSampleLead.ts src/features/campaigns/components/preview/LeadPreviewSelector.tsx
git commit -m "feat(whatsapp-oficial): modulo unico de preview (PhoneFrame + MessagePreview + adaptadores) suportando template rico e interativa"
```

---

## Task 8: Migrar `TemplateEditorModal.tsx`

**Arquivos:**
- Modificar: `src/features/whatsapp/components/TemplateEditorModal.tsx`

- [x] **Passo 1:** Ler o arquivo real por completo antes de editar (números de linha citados aqui são do mapeamento de 2026-09-25 — confirmar que ainda batem; se o arquivo mudou, achar os trechos pelo conteúdo).

- [x] **Passo 2:** Trocar o import (linha 38):
```tsx
// Remover:
// import { WhatsAppPhonePreview } from '@/features/campaigns/components/preview/WhatsAppPhonePreview'
// Adicionar:
import { PhoneFrame } from '@/features/campaigns/components/preview/PhoneFrame'
import { MessagePreview } from '@/features/campaigns/components/preview/MessagePreview'
import { fromTemplate } from '@/features/campaigns/components/preview/previewAdapters'
import { parseTemplateComponents } from '@/shared/lib/whatsappTemplate/parse'
```

- [x] **Passo 3:** Adicionar, perto de onde `previewText` já é calculado (linha 311), o parse do template ORIGINAL (mostra header/footer/botões/carrossel do template como ele já é hoje — este editor ainda não tem UI pra criar/editar essas partes, isso é o Bloco 4):
```tsx
// `template` é a prop já existente deste modal (o template em edição, pode
// ser null ao criar um novo) -- reusar sem mudar o nome se for diferente,
// confirmar lendo o arquivo real primeiro.
const parsedTemplate = useMemo(() => parseTemplateComponents((template?.components as unknown[]) ?? []), [template])
const previewMessage = useMemo(() => fromTemplate(parsedTemplate, previewText), [parsedTemplate, previewText])
```
(Se `useMemo` não estiver importado de `react` no topo do arquivo, adicionar ao import existente.)

- [x] **Passo 4:** Trocar o call site (linha 523):
```tsx
// Antes:
// <WhatsAppPhonePreview body={previewText} mediaPreviewUrl={null} mediaType={null} />
// Depois:
<PhoneFrame>
  <MessagePreview message={previewMessage} />
</PhoneFrame>
```

- [x] **Passo 5:** `pnpm build` — confirmar 0 erro novo.

---

## Task 9: Migrar `CampaignCreateModal.tsx` (+ religar a interativa no preview, achado real do mapeamento)

**Arquivos:**
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [x] **Passo 1:** Ler o arquivo real por completo ao redor das linhas citadas abaixo antes de editar (arquivo grande, ~5000 linhas — números de linha do mapeamento de 2026-09-25, confirmar que ainda batem antes de editar às cegas).

- [x] **Passo 2:** Trocar o import (linha 69):
```tsx
// Remover:
// import { WhatsAppPhonePreview } from '@/features/campaigns/components/preview/WhatsAppPhonePreview'
// Adicionar:
import { PhoneFrame } from '@/features/campaigns/components/preview/PhoneFrame'
import { MessagePreview } from '@/features/campaigns/components/preview/MessagePreview'
import { fromPlainText, fromTemplate, fromInteractive } from '@/features/campaigns/components/preview/previewAdapters'
import { useSampleLead } from '@/features/campaigns/components/preview/useSampleLead'
import { parseTemplateComponents } from '@/shared/lib/whatsappTemplate/parse'
import { interpolateVars } from '@/shared/lib/messageVars'
```

- [x] **Passo 3:** Adicionar, perto de onde `templatePreviewText` já é calculado (linhas 2126-2133), o cálculo da `previewMessage` única. **Antes de escrever este trecho, confirmar por leitura direta do arquivo real os nomes exatos de**: `interactiveAllowedForCampaignType` (linha 896 no mapeamento), `interactiveMsg` (estado usado em `normalizeForPersist(interactiveMsg)`), `activeBody`, `mediaPreviewUrl`, `mediaType`, `chosenTemplate`, `isTemplateMode`, `templatePreviewText` — todos já confirmados existirem com esses nomes exatos no mapeamento de 2026-09-25, mas o arquivo pode ter mudado desde então:

```tsx
const { lead: previewLead } = useSampleLead()

const previewMessage = useMemo(() => {
  if (isTemplateMode && chosenTemplate) {
    const parsed = parseTemplateComponents((chosenTemplate.components as unknown[]) ?? [])
    return fromTemplate(parsed, templatePreviewText)
  }
  const resolvedBody = interpolateVars(activeBody, previewLead, false, new Date())
  // Achado real do mapeamento (Bloco 3): antes desta mudança, uma
  // interativa configurada (interactiveMsg) NUNCA aparecia no preview do
  // canal único -- só o texto de fallback. Religado aqui.
  if (interactiveAllowedForCampaignType && interactiveMsg) {
    return fromInteractive(interactiveMsg, resolvedBody)
  }
  return fromPlainText(resolvedBody, mediaPreviewUrl && mediaType ? { url: mediaPreviewUrl, type: mediaType as 'image' | 'video' | 'document' | 'audio' } : undefined)
}, [isTemplateMode, chosenTemplate, templatePreviewText, interactiveAllowedForCampaignType, interactiveMsg, activeBody, previewLead, mediaPreviewUrl, mediaType])
```

- [x] **Passo 4:** Trocar o call site (linhas 4897-4906):
```tsx
// Antes:
// {showPhonePreview && (
//   <div className="hidden md:flex w-72 flex-shrink-0 border-l overflow-y-auto flex-col" style={{ background: 'rgba(0,0,0,0.02)' }}>
//     <WhatsAppPhonePreview
//       body={isTemplateMode ? templatePreviewText : activeBody}
//       mediaPreviewUrl={mediaPreviewUrl}
//       mediaType={mediaType}
//     />
//   </div>
// )}
// Depois:
{showPhonePreview && (
  <div className="hidden md:flex w-72 flex-shrink-0 border-l overflow-y-auto flex-col" style={{ background: 'rgba(0,0,0,0.02)' }}>
    <PhoneFrame>
      <MessagePreview message={previewMessage} />
    </PhoneFrame>
  </div>
)}
```

- [x] **Passo 5:** `pnpm build` — confirmar 0 erro novo. Se `interactiveAllowedForCampaignType`/`interactiveMsg`/algum outro nome citado não existir exatamente assim no arquivo real, achar o nome real equivalente (grep pelo conceito, não pelo nome cego) e ajustar — documentar qualquer divergência no relatório final.

---

## Task 10: Apagar `WhatsAppPhonePreview.tsx` + verificação final

**Arquivos:**
- Deletar: `src/features/campaigns/components/preview/WhatsAppPhonePreview.tsx`

- [x] **Passo 1:** Confirmar por grep que NENHUM arquivo em `src/` ainda importa `WhatsAppPhonePreview` (as Tasks 8 e 9 já devem ter removido os 2 únicos usos confirmados):
```bash
grep -rn "WhatsAppPhonePreview" src/
```
Esperado: 0 resultados (nem import, nem definição — o próprio arquivo já vai ter sido apagado neste ponto).

- [x] **Passo 2:** Apagar o arquivo:
```bash
rm src/features/campaigns/components/preview/WhatsAppPhonePreview.tsx
```

- [x] **Passo 3: Verificação automatizada completa**
```bash
pnpm build
pnpm vitest run src/features/campaigns/components/preview
```
Esperado: `pnpm build` limpo (sem erro novo, sem import quebrado apontando pro arquivo apagado); vitest com ~30 testes passando (20 de `previewAdapters.test.ts` + 10 de `formatWhatsAppText.test.ts`).

- [ ] **Passo 4: Verificação visual (recomendada, não bloqueante)** — este bloco não tem teste automatizado de renderização de componente (o projeto não usa React Testing Library hoje, ver nota da introdução). Antes de considerar o bloco 100% confiável em produção, um humano (ou uma sessão futura com acesso ao navegador) deve abrir `pnpm dev` localmente, logar na org de teste "DizPara Admin" e conferir visualmente: (a) o modal de criar campanha WhatsApp mostra o preview no step 1 igual a antes pra texto simples; (b) escolher um template rico (com botões/header) no modo template mostra o header/footer/botões no preview; (c) montar uma interativa (ex. lista ou carrossel) no canal Evolution agora aparece no preview, o que nunca acontecia antes; (d) `TemplateEditorModal` mostra o preview de um template existente corretamente. **Não declarar este bloco "verificado em produção" sem esse passo ter sido feito de verdade** — só a verificação automatizada (Passo 3) foi executada por este plano.

- [x] **Passo 5: Commit**
```bash
git add -A src/features/campaigns/components/preview/ src/features/whatsapp/components/TemplateEditorModal.tsx src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): migra os 2 chamadores do preview para o modulo unico + religa interativa no preview do canal unico"
```

- [x] **Passo 6:** Atualizar `~/.claude/plans/eventual-toasting-diffie.md` — na seção "### Bloco 3 — Preview único (M, paralelo ao B1/B2)", adicionar no início: "✅ CONCLUÍDO 2026-09-25 — ver `docs/superpowers/plans/2026-09-25-whatsapp-oficial-fase3-bloco3-preview.md`. Path real corrigido: `src/features/campaigns/components/preview/` (não `src/features/whatsapp/`)." Não mexer em mais nada do arquivo. Commit:
```bash
git add docs/superpowers/plans/2026-09-25-whatsapp-oficial-fase3-bloco3-preview.md
git commit -m "docs(whatsapp-oficial): marca Bloco 3 como concluido no plano"
```
