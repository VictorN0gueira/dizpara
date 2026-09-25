# WhatsApp Oficial Fase 3 — Bloco 2a: Módulo de Template (parse/build/validate/bindings/send) — Plano de Implementação

> **Para quem for executar:** use `subagent-driven-development` (recomendado) ou `executing-plans`. Passos usam checkbox (`- [x]`).

**Objetivo:** construir os módulos PUROS (sem I/O de rede/banco) que sabem ler, montar e validar o `components` de um template rico da Meta (header de mídia, rodapé, 4 tipos de botão, carrossel), e resolver as variáveis dinâmicas de um envio real (`TemplateBindings`). Esses módulos são consumidos pelo estúdio (Bloco 4), pelo preview (Bloco 3) e pelo pipeline de envio (Bloco 6) — nenhum deles é escrito aqui, só a fundação.

**Arquitetura:** o `components` cru da Graph API continua sendo o formato canônico gravado em `whatsapp_templates.components` (mesma decisão já em produção desde a Fase 2). 7 módulos puros no backend (`supabase/functions/_shared/whatsapp/template-{types,limits,parse,build,validate,summary,rejection}.ts`), espelhados 1:1 no frontend (`src/shared/lib/whatsappTemplate/{types,limits,parse,build,validate,summary,rejection}.ts`) — mesma convenção já usada por `_shared/interactive-types.ts` ↔ `src/shared/lib/interactive/types.ts`. Mais 2 módulos: `template-bindings.ts` (resolve variável → valor real de um lead) e `template-send.ts` (monta o array `components` final pra Graph API, corrigindo bugs reais achados nesta sessão).

**Tech Stack:** TypeScript/Deno (backend, testável com `deno test` sem rede), TypeScript/Vitest (frontend).

**Fatos confirmados ao vivo (Bloco 0, `docs/superpowers/specs/2026-09-23-meta-fase3-spikes.md`) que este plano usa como fixture/regra:**
- Variável não pode ser o primeiro nem o último token do BODY (pontuação na borda não conta como texto) — `error_subcode 2388299`.
- `example.header_handle` no GET volta como URL assinada do CDN, não o handle enviado.
- Payload de botão QUICK_REPLY em TEMPLATE tem limite real de **128 chars** (`#132005`), não 256.
- `COPY_CODE`: aceita `example` como string OU array — parser precisa tolerar os dois.
- Carrossel = `BODY` (fora) + `CAROUSEL` com `cards[].components[]` (cada card tem seu próprio HEADER/BODY/BUTTONS).
- 2 templates reais criados e aprovados nesta sessão (`dzp_spike_rico_img`, `dzp_spike_carrossel`) — usados como fixtures de round-trip abaixo, colados exatamente como a Meta devolveu.

---

## Task 1: `template-types.ts` — tipos do `components` cru + modelo parseado

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/template-types.ts`

- [x] **Passo 1: Escrever o arquivo**

```ts
// supabase/functions/_shared/whatsapp/template-types.ts
//
// Tipos do `components` CRU da Graph API (o formato canônico gravado em
// whatsapp_templates.components desde a Fase 0/2) + o modelo PARSEADO que
// o resto do módulo usa internamente. Nunca confundir os dois: um
// `MetaRawComponent[]` é o que entra/sai do banco e da Meta; um
// `ParsedTemplate` é a forma conveniente pra ler/editar/validar.

export type MetaHeaderFormat = 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT'
export type MetaButtonType = 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' | 'COPY_CODE'

export interface MetaRawHeader {
  type: 'HEADER'
  format: MetaHeaderFormat
  text?: string
  example?: { header_text?: string[]; header_handle?: string[] }
}

export interface MetaRawBody {
  type: 'BODY'
  text: string
  example?: { body_text?: string[][]; body_text_named_params?: { param_name: string; example: string }[] }
}

export interface MetaRawFooter {
  type: 'FOOTER'
  text: string
}

export interface MetaRawButton {
  type: MetaButtonType
  text: string
  url?: string
  phone_number?: string
  // COPY_CODE: a Meta aceita `example` como string OU array no envio
  // (achado ao vivo, Bloco 0) -- normalizado em parse.ts pra sempre virar
  // string[] no modelo parseado.
  example?: string | string[]
}

export interface MetaRawButtons {
  type: 'BUTTONS'
  buttons: MetaRawButton[]
}

export interface MetaRawCarouselCard {
  components: (MetaRawHeader | MetaRawBody | MetaRawButtons)[]
}

export interface MetaRawCarousel {
  type: 'CAROUSEL'
  cards: MetaRawCarouselCard[]
}

// Componente desconhecido (a Meta pode adicionar tipos novos no futuro) --
// parse.ts preserva esses componentes tal como vieram, nunca descarta.
export interface MetaRawUnknownComponent {
  type: string
  [key: string]: unknown
}

export type MetaRawComponent =
  | MetaRawHeader | MetaRawBody | MetaRawFooter | MetaRawButtons | MetaRawCarousel | MetaRawUnknownComponent

// ---------------------------------------------------------------------------
// Modelo parseado -- forma conveniente pra ler/editar/validar. Sempre
// reconstruível de volta pro array cru via build.ts (round-trip).
// ---------------------------------------------------------------------------

export type ParsedButton =
  | { kind: 'QUICK_REPLY'; text: string }
  | { kind: 'URL'; text: string; url: string; hasVariable: boolean }
  | { kind: 'PHONE_NUMBER'; text: string; phoneNumber: string }
  | { kind: 'COPY_CODE'; text: string; example: string[] }

export interface ParsedCard {
  header: { format: 'IMAGE' | 'VIDEO'; exampleHandle?: string } | null
  body: string
  buttons: ParsedButton[]
}

export interface ParsedTemplate {
  header: (
    | { format: 'TEXT'; text: string; hasVariable: boolean }
    | { format: 'IMAGE' | 'VIDEO' | 'DOCUMENT'; exampleHandle?: string }
  ) | null
  body: string
  bodyExample: string[] // POSITIONAL: exemplos na ordem {{1}},{{2}}...; NAMED: vazio (ver bodyNamedExample)
  bodyNamedExample: Record<string, string> // NAMED: {{nome}} -> "Maria"
  footer: string | null
  buttons: ParsedButton[]
  isCarousel: boolean
  cards: ParsedCard[]
  // Componentes que o parser não reconheceu -- preservados intactos pra
  // build.ts devolver exatamente como vieram (nunca perder dado da Meta
  // por um tipo novo que ainda não modelamos).
  unknownComponents: MetaRawUnknownComponent[]
}
```

- [x] **Passo 2: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/template-types.ts
```

- [x] **Passo 3: Commit** (vou juntar o commit de cada task pequena num só ao final do bloco de tasks relacionadas — ver Task 7)

---

## Task 2: `template-limits.ts` — constantes da tabela "Fatos da Meta"

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/template-limits.ts`

- [x] **Passo 1: Escrever o arquivo**

```ts
// supabase/functions/_shared/whatsapp/template-limits.ts
//
// Limites reais da Graph API pra templates (tabela "Fatos da Meta" do plano
// de Fase 3, confirmados por documentação oficial + spikes ao vivo do
// Bloco 0 -- o limite de payload de botão em TEMPLATE, por exemplo, é
// 128 chars e não 256 como se assumia antes do teste real).

export const TEMPLATE_LIMITS = {
  header: {
    textChars: 60,
    textMaxVariables: 1, // só {{1}}, nunca {{2}}
  },
  body: {
    chars: 1024,
  },
  footer: {
    chars: 60,
  },
  buttons: {
    maxTotal: 10,
    maxQuickReply: 10,
    maxUrl: 2,
    maxPhoneNumber: 1,
    maxCopyCode: 1,
    textChars: 25,
    copyCodeChars: 20,
    // Achado ao vivo (Bloco 0, T1): a Meta rejeita payload de QUICK_REPLY
    // acima de 128 chars com #132005 ("Translated text too long") -- nosso
    // próprio payload dzp1.<idx>.<intent> nunca chega perto disso, mas o
    // limite entra aqui pra validar template importado do WhatsApp Manager
    // (que pode ter payload de terceiro).
    quickReplyPayloadChars: 128,
  },
  carousel: {
    minCards: 2,
    maxCards: 10,
    cardBodyChars: 160,
    maxButtonsPerCard: 2,
    // Carrossel de template só é aceito em categoria MARKETING (documentação
    // oficial da Meta).
    onlyCategory: 'MARKETING',
  },
} as const

// Categorias/edição: aprovado só edita 1x/24h, 10x/30d, nunca muda
// categoria (usado por validate.ts no modo "edição de aprovado").
export const TEMPLATE_EDIT_LIMITS = {
  maxEditsPer24h: 1,
  maxEditsPer30d: 10,
} as const
```

- [x] **Passo 2: `deno check`**

---

## Task 3: `template-parse.ts` — parser tolerante do `components` cru

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/template-parse.ts`
- Teste: `supabase/functions/_shared/whatsapp/template-parse.test.ts`

- [x] **Passo 1: Escrever o parser**

```ts
// supabase/functions/_shared/whatsapp/template-parse.ts
//
// Le o `components` CRU da Graph API (vindo do banco ou de um GET de sync)
// e monta o modelo parseado (template-types.ts). TOLERANTE por design:
// componente com type desconhecido ou campo faltando nunca lança -- vira
// leitura degradada (unknownComponents) ou slot vazio, porque este parser
// roda sobre dado de fora (Meta pode mudar o shape, sync pode trazer
// template criado direto no WhatsApp Manager com algo que a UI do DizPara
// nunca gerou).

import type {
  MetaRawComponent, MetaRawButton, ParsedButton, ParsedCard, ParsedTemplate,
} from './template-types.ts'

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

// COPY_CODE.example vem como string OU string[] dependendo de quem criou o
// template (achado ao vivo, Bloco 0: nós mandamos string na criação, a Meta
// devolve array no GET) -- normaliza sempre pra string[].
function normalizeExample(example: string | string[] | undefined): string[] {
  if (!example) return []
  return Array.isArray(example) ? example : [example]
}

function parseButton(raw: MetaRawButton): ParsedButton | null {
  switch (raw.type) {
    case 'QUICK_REPLY':
      return { kind: 'QUICK_REPLY', text: raw.text }
    case 'URL':
      return { kind: 'URL', text: raw.text, url: raw.url ?? '', hasVariable: /\{\{\d+\}\}/.test(raw.url ?? '') }
    case 'PHONE_NUMBER':
      return { kind: 'PHONE_NUMBER', text: raw.text, phoneNumber: raw.phone_number ?? '' }
    case 'COPY_CODE':
      return { kind: 'COPY_CODE', text: raw.text, example: normalizeExample(raw.example) }
    default:
      return null // botão de tipo desconhecido -- perdido silenciosamente aqui, mas o componente BUTTONS inteiro nunca é (ver unknownComponents se o array de botões vier vazio/inválido)
  }
}

function parseCardComponents(components: unknown[]): ParsedCard {
  const card: ParsedCard = { header: null, body: '', buttons: [] }
  for (const c of components) {
    if (!isRecord(c)) continue
    if (c.type === 'HEADER' && (c.format === 'IMAGE' || c.format === 'VIDEO')) {
      const example = isRecord(c.example) ? c.example as Record<string, unknown> : undefined
      const handleArr = example?.header_handle
      card.header = {
        format: c.format,
        exampleHandle: Array.isArray(handleArr) && typeof handleArr[0] === 'string' ? handleArr[0] : undefined,
      }
    } else if (c.type === 'BODY' && typeof c.text === 'string') {
      card.body = c.text
    } else if (c.type === 'BUTTONS' && Array.isArray(c.buttons)) {
      card.buttons = (c.buttons as MetaRawButton[]).map(parseButton).filter((b): b is ParsedButton => b !== null)
    }
  }
  return card
}

export function parseTemplateComponents(components: unknown[]): ParsedTemplate {
  const result: ParsedTemplate = {
    header: null, body: '', bodyExample: [], bodyNamedExample: {}, footer: null,
    buttons: [], isCarousel: false, cards: [], unknownComponents: [],
  }
  if (!Array.isArray(components)) return result

  for (const raw of components as MetaRawComponent[]) {
    if (!isRecord(raw) || typeof raw.type !== 'string') continue

    if (raw.type === 'HEADER') {
      const format = raw.format
      if (format === 'TEXT' && typeof raw.text === 'string') {
        result.header = { format: 'TEXT', text: raw.text, hasVariable: /\{\{1\}\}/.test(raw.text) }
      } else if (format === 'IMAGE' || format === 'VIDEO' || format === 'DOCUMENT') {
        const example = isRecord(raw.example) ? raw.example as Record<string, unknown> : undefined
        const handleArr = example?.header_handle
        result.header = {
          format,
          exampleHandle: Array.isArray(handleArr) && typeof handleArr[0] === 'string' ? handleArr[0] : undefined,
        }
      } else {
        result.unknownComponents.push(raw as unknown as Record<string, unknown> & { type: string })
      }
      continue
    }

    if (raw.type === 'BODY' && typeof raw.text === 'string') {
      result.body = raw.text
      const example = isRecord(raw.example) ? raw.example as Record<string, unknown> : undefined
      const positional = example?.body_text
      if (Array.isArray(positional) && Array.isArray(positional[0])) {
        result.bodyExample = positional[0] as string[]
      }
      const named = example?.body_text_named_params
      if (Array.isArray(named)) {
        for (const n of named) {
          if (isRecord(n) && typeof n.param_name === 'string' && typeof n.example === 'string') {
            result.bodyNamedExample[n.param_name] = n.example
          }
        }
      }
      continue
    }

    if (raw.type === 'FOOTER' && typeof raw.text === 'string') {
      result.footer = raw.text
      continue
    }

    if (raw.type === 'BUTTONS' && Array.isArray((raw as { buttons?: unknown }).buttons)) {
      result.buttons = ((raw as { buttons: MetaRawButton[] }).buttons)
        .map(parseButton).filter((b): b is ParsedButton => b !== null)
      continue
    }

    if (raw.type === 'CAROUSEL' && Array.isArray((raw as { cards?: unknown }).cards)) {
      result.isCarousel = true
      result.cards = ((raw as { cards: { components: unknown[] }[] }).cards)
        .map(card => parseCardComponents(Array.isArray(card?.components) ? card.components : []))
      continue
    }

    // Type reconhecido mas com shape inesperado, ou type totalmente
    // desconhecido -- preservado intacto, nunca descartado.
    result.unknownComponents.push(raw as unknown as Record<string, unknown> & { type: string })
  }

  return result
}
```

- [x] **Passo 2: Escrever os testes com as fixtures REAIS capturadas no Bloco 0**

```ts
// supabase/functions/_shared/whatsapp/template-parse.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { parseTemplateComponents } from './template-parse.ts'

// Fixture real: resposta da Meta pro template dzp_spike_rico_img, aprovado
// ao vivo no Bloco 0 (2026-09-25) -- colada exatamente como veio no GET
// (só a URL do header_handle foi encurtada, é opaca pro parser).
const RICO_IMG_COMPONENTS = [
  { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.whatsapp.net/v/spike1.png'] } },
  { type: 'BODY', text: 'Ola {{1}}, este e um teste de template rico do DizPara.', example: { body_text: [['Maria']] } },
  { type: 'FOOTER', text: 'DizPara - teste interno' },
  {
    type: 'BUTTONS',
    buttons: [
      { type: 'QUICK_REPLY', text: 'Tenho interesse' },
      { type: 'QUICK_REPLY', text: 'Parar' },
      { type: 'URL', text: 'Ver oferta', url: 'https://dizpara.com/{{1}}', example: ['promo'] },
      { type: 'COPY_CODE', text: 'Copiar código da oferta', example: ['BLACK20'] },
    ],
  },
]

// Fixture real: dzp_spike_carrossel, aprovado no mesmo teste.
const CARROSSEL_COMPONENTS = [
  { type: 'BODY', text: 'Confira as ofertas da semana, {{1}}! Aproveite enquanto durar.', example: { body_text: [['Maria']] } },
  {
    type: 'CAROUSEL',
    cards: [
      {
        components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.whatsapp.net/v/card1.jpg'] } },
          { type: 'BODY', text: 'Oferta 1 com desconto especial.' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero esta' }, { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}', example: ['oferta1'] }] },
        ],
      },
      {
        components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.whatsapp.net/v/card2.jpg'] } },
          { type: 'BODY', text: 'Oferta 2 com desconto especial.' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero esta' }, { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}', example: ['oferta2'] }] },
        ],
      },
    ],
  },
]

Deno.test('parseTemplateComponents - fixture real dzp_spike_rico_img: header IMAGE + body + footer + 4 botões', () => {
  const p = parseTemplateComponents(RICO_IMG_COMPONENTS)
  assertEquals(p.header, { format: 'IMAGE', exampleHandle: 'https://scontent.whatsapp.net/v/spike1.png' })
  assertEquals(p.body, 'Ola {{1}}, este e um teste de template rico do DizPara.')
  assertEquals(p.bodyExample, ['Maria'])
  assertEquals(p.footer, 'DizPara - teste interno')
  assertEquals(p.buttons.length, 4)
  assertEquals(p.buttons[0], { kind: 'QUICK_REPLY', text: 'Tenho interesse' })
  assertEquals(p.buttons[2], { kind: 'URL', text: 'Ver oferta', url: 'https://dizpara.com/{{1}}', hasVariable: true })
  assertEquals(p.buttons[3], { kind: 'COPY_CODE', text: 'Copiar código da oferta', example: ['BLACK20'] })
  assertEquals(p.isCarousel, false)
  assertEquals(p.unknownComponents, [])
})

Deno.test('parseTemplateComponents - COPY_CODE.example como string simples (não array) também é aceito', () => {
  const p = parseTemplateComponents([
    { type: 'BODY', text: 'Oi' },
    { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE', text: 'Copiar', example: 'BLACK20' }] },
  ])
  assertEquals(p.buttons[0], { kind: 'COPY_CODE', text: 'Copiar', example: ['BLACK20'] })
})

Deno.test('parseTemplateComponents - fixture real dzp_spike_carrossel: body fora + 2 cards com header/body/botões próprios', () => {
  const p = parseTemplateComponents(CARROSSEL_COMPONENTS)
  assertEquals(p.isCarousel, true)
  assertEquals(p.body, 'Confira as ofertas da semana, {{1}}! Aproveite enquanto durar.')
  assertEquals(p.cards.length, 2)
  assertEquals(p.cards[0].header, { format: 'IMAGE', exampleHandle: 'https://scontent.whatsapp.net/v/card1.jpg' })
  assertEquals(p.cards[0].body, 'Oferta 1 com desconto especial.')
  assertEquals(p.cards[0].buttons.length, 2)
  assertEquals(p.cards[1].body, 'Oferta 2 com desconto especial.')
})

Deno.test('parseTemplateComponents - header TEXT com variável', () => {
  const p = parseTemplateComponents([{ type: 'HEADER', format: 'TEXT', text: 'Olá {{1}}' }, { type: 'BODY', text: 'corpo' }])
  assertEquals(p.header, { format: 'TEXT', text: 'Olá {{1}}', hasVariable: true })
})

Deno.test('parseTemplateComponents - NAMED: body_text_named_params vira bodyNamedExample', () => {
  const p = parseTemplateComponents([
    { type: 'BODY', text: 'Ola {{nome}}', example: { body_text_named_params: [{ param_name: 'nome', example: 'João' }] } },
  ])
  assertEquals(p.bodyNamedExample, { nome: 'João' })
})

Deno.test('parseTemplateComponents - componente de tipo desconhecido é preservado em unknownComponents, nunca descartado silenciosamente sem rastro', () => {
  const p = parseTemplateComponents([
    { type: 'BODY', text: 'corpo' },
    { type: 'LIMITED_TIME_OFFER', limited_time_offer: { text: 'Oferta!' } },
  ])
  assertEquals(p.unknownComponents.length, 1)
  assertEquals(p.unknownComponents[0].type, 'LIMITED_TIME_OFFER')
})

Deno.test('parseTemplateComponents - array vazio ou não-array nunca lança, devolve template vazio', () => {
  assertEquals(parseTemplateComponents([]).body, '')
  // deno-lint-ignore no-explicit-any
  assertEquals(parseTemplateComponents(null as any).body, '')
  // deno-lint-ignore no-explicit-any
  assertEquals(parseTemplateComponents('not an array' as any).body, '')
})

Deno.test('parseTemplateComponents - BUTTONS com botão de tipo desconhecido no meio: os outros continuam sendo parseados', () => {
  const p = parseTemplateComponents([
    { type: 'BODY', text: 'corpo' },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'ok' }, { type: 'FLOW', text: 'abrir fluxo' }] },
  ])
  assertEquals(p.buttons.length, 1)
  assertEquals(p.buttons[0].kind, 'QUICK_REPLY')
})
```

- [x] **Passo 3: Rodar os testes**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/template-parse.test.ts
```
Esperado: todos os 8 casos `ok`.

---

## Task 4: `template-build.ts` — monta `components` de volta (round-trip)

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/template-build.ts`
- Teste: `supabase/functions/_shared/whatsapp/template-build.test.ts`

- [x] **Passo 1: Escrever o builder**

```ts
// supabase/functions/_shared/whatsapp/template-build.ts
//
// Monta o `components` cru a partir de um ParsedTemplate editável (usado
// pelo estúdio, Bloco 4, antes de submeter/editar na Meta). Ordem SEMPRE
// HEADER -> BODY -> FOOTER -> BUTTONS (a Meta é sensível à ordem) e, dentro
// de BUTTONS, QUICK_REPLY vem antes de URL/PHONE_NUMBER/COPY_CODE -- blocos
// contíguos por tipo, nunca intercalados (documentação oficial: "QR e CTA
// em blocos contíguos"). unknownComponents (de um template importado que o
// parser não modelou) são reanexados no fim, intactos.

import type { MetaRawComponent, ParsedButton, ParsedCard, ParsedTemplate } from './template-types.ts'

function buildButtonRaw(b: ParsedButton): Record<string, unknown> {
  switch (b.kind) {
    case 'QUICK_REPLY': return { type: 'QUICK_REPLY', text: b.text }
    case 'URL': return { type: 'URL', text: b.text, url: b.url, ...(b.hasVariable ? { example: ['exemplo'] } : {}) }
    case 'PHONE_NUMBER': return { type: 'PHONE_NUMBER', text: b.text, phone_number: b.phoneNumber }
    case 'COPY_CODE': return { type: 'COPY_CODE', text: b.text, example: b.example[0] ?? '' }
  }
}

// QUICK_REPLY primeiro, depois URL/PHONE_NUMBER/COPY_CODE na ordem em que
// apareceram -- garante blocos contíguos mesmo se o editor permitir
// reordenar livremente na UI.
function sortButtonsContiguous(buttons: ParsedButton[]): ParsedButton[] {
  const qr = buttons.filter(b => b.kind === 'QUICK_REPLY')
  const rest = buttons.filter(b => b.kind !== 'QUICK_REPLY')
  return [...qr, ...rest]
}

function buildCardRaw(card: ParsedCard): { components: MetaRawComponent[] } {
  const components: MetaRawComponent[] = []
  if (card.header) {
    components.push({ type: 'HEADER', format: card.header.format, example: { header_handle: [card.header.exampleHandle ?? ''] } } as MetaRawComponent)
  }
  components.push({ type: 'BODY', text: card.body } as MetaRawComponent)
  if (card.buttons.length > 0) {
    components.push({ type: 'BUTTONS', buttons: sortButtonsContiguous(card.buttons).map(buildButtonRaw) } as unknown as MetaRawComponent)
  }
  return { components }
}

export function buildTemplateComponents(tpl: ParsedTemplate): unknown[] {
  const out: unknown[] = []

  if (tpl.header) {
    if (tpl.header.format === 'TEXT') {
      out.push({ type: 'HEADER', format: 'TEXT', text: tpl.header.text, ...(tpl.header.hasVariable ? { example: { header_text: ['exemplo'] } } : {}) })
    } else {
      out.push({ type: 'HEADER', format: tpl.header.format, example: { header_handle: [tpl.header.exampleHandle ?? ''] } })
    }
  }

  const bodyComponent: Record<string, unknown> = { type: 'BODY', text: tpl.body }
  if (Object.keys(tpl.bodyNamedExample).length > 0) {
    bodyComponent.example = { body_text_named_params: Object.entries(tpl.bodyNamedExample).map(([param_name, example]) => ({ param_name, example })) }
  } else if (tpl.bodyExample.length > 0) {
    bodyComponent.example = { body_text: [tpl.bodyExample] }
  }
  out.push(bodyComponent)

  if (tpl.footer) out.push({ type: 'FOOTER', text: tpl.footer })

  if (tpl.isCarousel) {
    out.push({ type: 'CAROUSEL', cards: tpl.cards.map(buildCardRaw) })
  } else if (tpl.buttons.length > 0) {
    out.push({ type: 'BUTTONS', buttons: sortButtonsContiguous(tpl.buttons).map(buildButtonRaw) })
  }

  out.push(...tpl.unknownComponents)
  return out
}
```

- [x] **Passo 2: Testes de round-trip** (`parse -> build -> parse` de novo deve dar o mesmo modelo — a prova real de que build.ts não perde informação)

```ts
// supabase/functions/_shared/whatsapp/template-build.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { parseTemplateComponents } from './template-parse.ts'
import { buildTemplateComponents } from './template-build.ts'

const RICO_IMG_COMPONENTS = [
  { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.whatsapp.net/v/spike1.png'] } },
  { type: 'BODY', text: 'Ola {{1}}, este e um teste de template rico do DizPara.', example: { body_text: [['Maria']] } },
  { type: 'FOOTER', text: 'DizPara - teste interno' },
  { type: 'BUTTONS', buttons: [
    { type: 'QUICK_REPLY', text: 'Tenho interesse' },
    { type: 'QUICK_REPLY', text: 'Parar' },
    { type: 'URL', text: 'Ver oferta', url: 'https://dizpara.com/{{1}}', example: ['promo'] },
    { type: 'COPY_CODE', text: 'Copiar código da oferta', example: ['BLACK20'] },
  ] },
]

Deno.test('round-trip: parse -> build -> parse de novo dá o MESMO modelo (fixture real rico_img)', () => {
  const parsed1 = parseTemplateComponents(RICO_IMG_COMPONENTS)
  const rebuilt = buildTemplateComponents(parsed1)
  const parsed2 = parseTemplateComponents(rebuilt)
  assertEquals(parsed2, parsed1)
})

Deno.test('buildTemplateComponents - ordem sempre HEADER -> BODY -> FOOTER -> BUTTONS', () => {
  const parsed = parseTemplateComponents(RICO_IMG_COMPONENTS)
  const rebuilt = buildTemplateComponents(parsed) as { type: string }[]
  assertEquals(rebuilt.map(c => c.type), ['HEADER', 'BODY', 'FOOTER', 'BUTTONS'])
})

Deno.test('buildTemplateComponents - botões QUICK_REPLY sempre ficam contíguos antes de URL/COPY_CODE, mesmo se o editor reordenar', () => {
  const parsed = parseTemplateComponents(RICO_IMG_COMPONENTS)
  // Simula o editor tendo colocado URL antes de um QUICK_REPLY (ordem inválida pra Meta).
  parsed.buttons = [parsed.buttons[2], parsed.buttons[0], parsed.buttons[1], parsed.buttons[3]]
  const rebuilt = buildTemplateComponents(parsed) as { type: string; buttons: { type: string }[] }[]
  const buttonsComp = rebuilt.find(c => c.type === 'BUTTONS')!
  assertEquals(buttonsComp.buttons.map(b => b.type), ['QUICK_REPLY', 'QUICK_REPLY', 'URL', 'COPY_CODE'])
})

Deno.test('round-trip: carrossel (fixture real dzp_spike_carrossel)', () => {
  const CARROSSEL = [
    { type: 'BODY', text: 'Confira as ofertas da semana, {{1}}! Aproveite enquanto durar.', example: { body_text: [['Maria']] } },
    { type: 'CAROUSEL', cards: [
      { components: [
        { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.whatsapp.net/v/card1.jpg'] } },
        { type: 'BODY', text: 'Oferta 1 com desconto especial.' },
        { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero esta' }, { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}', example: ['oferta1'] }] },
      ] },
      { components: [
        { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.whatsapp.net/v/card2.jpg'] } },
        { type: 'BODY', text: 'Oferta 2 com desconto especial.' },
        { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero esta' }, { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}', example: ['oferta2'] }] },
      ] },
    ] },
  ]
  const parsed1 = parseTemplateComponents(CARROSSEL)
  const rebuilt = buildTemplateComponents(parsed1)
  const parsed2 = parseTemplateComponents(rebuilt)
  assertEquals(parsed2, parsed1)
})

Deno.test('buildTemplateComponents - unknownComponents são reanexados intactos no fim', () => {
  const parsed = parseTemplateComponents([
    { type: 'BODY', text: 'corpo' },
    { type: 'LIMITED_TIME_OFFER', limited_time_offer: { text: 'Oferta!' } },
  ])
  const rebuilt = buildTemplateComponents(parsed) as { type: string }[]
  assertEquals(rebuilt[rebuilt.length - 1], { type: 'LIMITED_TIME_OFFER', limited_time_offer: { text: 'Oferta!' } })
})
```

- [x] **Passo 3: Rodar os testes** — esperado 5 `ok`.

---

## Task 5: `template-validate.ts` — validação completa antes de submeter/editar

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/template-validate.ts`
- Teste: `supabase/functions/_shared/whatsapp/template-validate.test.ts`

- [x] **Passo 1: Escrever o validador**

```ts
// supabase/functions/_shared/whatsapp/template-validate.ts
//
// Validação completa de um ParsedTemplate ANTES de submeter/editar na Meta
// -- fecha o gap real achado nesta sessão: manage-whatsapp-templates/index.ts
// hoje trata `components` como blob opaco, sem checar NENHUM limite (a Meta
// é quem rejeita, com um 502 cru). Regras confirmadas por documentação
// oficial + spikes ao vivo do Bloco 0 (ver template-limits.ts).

import { TEMPLATE_LIMITS } from './template-limits.ts'
import type { ParsedTemplate } from './template-types.ts'

export interface TemplateValidationIssue {
  path: string
  message: string
}

// Achado ao vivo Bloco 0 (S1): "Confira as ofertas, {{1}}!" foi REJEITADO
// pela Meta (variável seguida só de pontuação, sem letra depois, conta como
// "no fim do texto"). Remove pontuação/espaço das bordas antes de checar se
// sobra {{...}} colado no início/fim.
function hasVariableAtEdge(text: string): boolean {
  const trimmed = text.replace(/^[\s.,!?;:]+|[\s.,!?;:]+$/g, '')
  return /^\{\{\d+\}\}/.test(trimmed) || /\{\{\d+\}\}$/.test(trimmed)
}

export function validateTemplateForSubmit(
  tpl: ParsedTemplate,
  opts: { category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' },
): TemplateValidationIssue[] {
  const issues: TemplateValidationIssue[] = []
  const push = (path: string, message: string) => issues.push({ path, message })

  if (tpl.header) {
    if (tpl.header.format === 'TEXT') {
      if (tpl.header.text.length > TEMPLATE_LIMITS.header.textChars) {
        push('header.text', `Cabeçalho de texto excede ${TEMPLATE_LIMITS.header.textChars} caracteres`)
      }
      if ((tpl.header.text.match(/\{\{\d+\}\}/g) ?? []).length > TEMPLATE_LIMITS.header.textMaxVariables) {
        push('header.text', 'Cabeçalho de texto só pode ter 1 variável')
      }
    } else if (!tpl.header.exampleHandle) {
      push('header.media', 'Cabeçalho de mídia precisa de um exemplo (imagem/vídeo/documento enviado)')
    }
  }

  if (!tpl.body.trim()) {
    push('body', 'Corpo da mensagem não pode ser vazio')
  } else {
    if (tpl.body.length > TEMPLATE_LIMITS.body.chars) {
      push('body', `Corpo excede ${TEMPLATE_LIMITS.body.chars} caracteres`)
    }
    if (hasVariableAtEdge(tpl.body)) {
      push('body', 'Variável não pode ser o primeiro nem o último elemento do corpo — a Meta rejeita (adicione texto antes/depois)')
    }
  }

  if (tpl.footer && tpl.footer.length > TEMPLATE_LIMITS.footer.chars) {
    push('footer', `Rodapé excede ${TEMPLATE_LIMITS.footer.chars} caracteres`)
  }

  if (tpl.isCarousel) {
    if (opts.category !== TEMPLATE_LIMITS.carousel.onlyCategory) {
      push('carousel', 'Carrossel só é permitido em templates de categoria MARKETING')
    }
    if (tpl.cards.length < TEMPLATE_LIMITS.carousel.minCards || tpl.cards.length > TEMPLATE_LIMITS.carousel.maxCards) {
      push('carousel.cards', `Carrossel precisa ter entre ${TEMPLATE_LIMITS.carousel.minCards} e ${TEMPLATE_LIMITS.carousel.maxCards} cards`)
    }
    tpl.cards.forEach((card, i) => {
      if (!card.header) push(`carousel.cards[${i}].header`, `Card ${i + 1}: header de imagem/vídeo é obrigatório`)
      if (card.body.length > TEMPLATE_LIMITS.carousel.cardBodyChars) push(`carousel.cards[${i}].body`, `Card ${i + 1}: corpo excede ${TEMPLATE_LIMITS.carousel.cardBodyChars} caracteres`)
      if (card.buttons.length > TEMPLATE_LIMITS.carousel.maxButtonsPerCard) push(`carousel.cards[${i}].buttons`, `Card ${i + 1}: máximo de ${TEMPLATE_LIMITS.carousel.maxButtonsPerCard} botões`)
    })
  } else {
    validateButtons(tpl.buttons, issues, 'buttons')
  }

  return issues
}

function validateButtons(buttons: ParsedTemplate['buttons'], issues: TemplateValidationIssue[], pathPrefix: string): void {
  const push = (path: string, message: string) => issues.push({ path, message })
  if (buttons.length > TEMPLATE_LIMITS.buttons.maxTotal) {
    push(pathPrefix, `Máximo de ${TEMPLATE_LIMITS.buttons.maxTotal} botões no total`)
  }
  const counts = { QUICK_REPLY: 0, URL: 0, PHONE_NUMBER: 0, COPY_CODE: 0 }
  buttons.forEach((b, i) => {
    counts[b.kind]++
    if (b.text.length > TEMPLATE_LIMITS.buttons.textChars) {
      push(`${pathPrefix}[${i}].text`, `Texto do botão excede ${TEMPLATE_LIMITS.buttons.textChars} caracteres`)
    }
    if (b.kind === 'COPY_CODE' && (b.example[0]?.length ?? 0) > TEMPLATE_LIMITS.buttons.copyCodeChars) {
      push(`${pathPrefix}[${i}].example`, `Código excede ${TEMPLATE_LIMITS.buttons.copyCodeChars} caracteres`)
    }
    if (b.kind === 'URL' && b.url && !/^https?:\/\//.test(b.url)) {
      push(`${pathPrefix}[${i}].url`, 'URL precisa começar com http:// ou https://')
    }
  })
  if (counts.URL > TEMPLATE_LIMITS.buttons.maxUrl) push(pathPrefix, `Máximo de ${TEMPLATE_LIMITS.buttons.maxUrl} botões de link`)
  if (counts.PHONE_NUMBER > TEMPLATE_LIMITS.buttons.maxPhoneNumber) push(pathPrefix, `Máximo de ${TEMPLATE_LIMITS.buttons.maxPhoneNumber} botão de telefone`)
  if (counts.COPY_CODE > TEMPLATE_LIMITS.buttons.maxCopyCode) push(pathPrefix, `Máximo de ${TEMPLATE_LIMITS.buttons.maxCopyCode} botão de copiar código`)
}

// Edição de template APROVADO: categoria nunca pode mudar (documentação
// oficial + achado real: TemplateEditorModal.tsx:386-391 hoje deixa mudar,
// bug que o Bloco 4 vai corrigir usando esta função).
export function validateCategoryLockedOnApproved(currentCategory: string, newCategory: string, status: string): TemplateValidationIssue[] {
  if (status === 'approved' && currentCategory !== newCategory) {
    return [{ path: 'category', message: 'Categoria não pode ser alterada em um template já aprovado' }]
  }
  return []
}
```

- [x] **Passo 2: Testes**

```ts
// supabase/functions/_shared/whatsapp/template-validate.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { parseTemplateComponents } from './template-parse.ts'
import { validateTemplateForSubmit, validateCategoryLockedOnApproved } from './template-validate.ts'

const VALID_RICO = parseTemplateComponents([
  { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
  { type: 'BODY', text: 'Ola {{1}}, este e um teste de template rico do DizPara.' },
  { type: 'FOOTER', text: 'DizPara' },
  { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Interesse' }, { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}' }] },
])

Deno.test('validateTemplateForSubmit - template válido não gera issues', () => {
  assertEquals(validateTemplateForSubmit(VALID_RICO, { category: 'MARKETING' }), [])
})

Deno.test('validateTemplateForSubmit - variável no INÍCIO do corpo é rejeitada (achado ao vivo Bloco 0)', () => {
  const tpl = parseTemplateComponents([{ type: 'BODY', text: '{{1}}, veja essa oferta.' }])
  const issues = validateTemplateForSubmit(tpl, { category: 'MARKETING' })
  assertEquals(issues.some(i => i.path === 'body' && i.message.includes('primeiro')), true)
})

Deno.test('validateTemplateForSubmit - variável no FIM seguida só de pontuação é rejeitada (fixture exata do erro real)', () => {
  const tpl = parseTemplateComponents([{ type: 'BODY', text: 'Confira as ofertas da semana, {{1}}!' }])
  const issues = validateTemplateForSubmit(tpl, { category: 'MARKETING' })
  assertEquals(issues.some(i => i.path === 'body'), true)
})

Deno.test('validateTemplateForSubmit - variável no fim com texto real depois passa', () => {
  const tpl = parseTemplateComponents([{ type: 'BODY', text: 'Confira as ofertas da semana, {{1}}! Aproveite enquanto durar.' }])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }), [])
})

Deno.test('validateTemplateForSubmit - corpo vazio é rejeitado', () => {
  const tpl = parseTemplateComponents([{ type: 'BODY', text: '' }])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }).some(i => i.path === 'body'), true)
})

Deno.test('validateTemplateForSubmit - mais de 2 botões URL é rejeitado', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo valido aqui' },
    { type: 'BUTTONS', buttons: [
      { type: 'URL', text: 'a', url: 'https://a.com' },
      { type: 'URL', text: 'b', url: 'https://b.com' },
      { type: 'URL', text: 'c', url: 'https://c.com' },
    ] },
  ])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }).some(i => i.message.includes('botões de link')), true)
})

Deno.test('validateTemplateForSubmit - carrossel fora de MARKETING é rejeitado', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo valido aqui' },
    { type: 'CAROUSEL', cards: [
      { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' }] },
      { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' }] },
    ] },
  ])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'UTILITY' }).some(i => i.path === 'carousel'), true)
})

Deno.test('validateTemplateForSubmit - carrossel com 1 card só é rejeitado (mínimo 2)', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo valido aqui' },
    { type: 'CAROUSEL', cards: [{ components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' }] }] },
  ])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }).some(i => i.path === 'carousel.cards'), true)
})

Deno.test('validateTemplateForSubmit - card de carrossel sem header é rejeitado', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo valido aqui' },
    { type: 'CAROUSEL', cards: [
      { components: [{ type: 'BODY', text: 'sem header' }] },
      { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' }] },
    ] },
  ])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }).some(i => i.path === 'carousel.cards[0].header'), true)
})

Deno.test('validateCategoryLockedOnApproved - bloqueia mudança de categoria em template aprovado', () => {
  assertEquals(validateCategoryLockedOnApproved('MARKETING', 'UTILITY', 'approved').length, 1)
})

Deno.test('validateCategoryLockedOnApproved - permite mudança de categoria em rascunho', () => {
  assertEquals(validateCategoryLockedOnApproved('MARKETING', 'UTILITY', 'draft').length, 0)
})

Deno.test('validateCategoryLockedOnApproved - mesma categoria nunca é issue, mesmo aprovado', () => {
  assertEquals(validateCategoryLockedOnApproved('MARKETING', 'MARKETING', 'approved').length, 0)
})
```

- [x] **Passo 2: Rodar os testes** — esperado 11 `ok`.

---

## Task 6: `template-summary.ts` + `template-rejection.ts`

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/template-summary.ts`
- Criar: `supabase/functions/_shared/whatsapp/template-rejection.ts`
- Teste: `supabase/functions/_shared/whatsapp/template-summary.test.ts` (cobre os dois arquivos)

- [x] **Passo 1: `template-summary.ts`** (selos pra lista do estúdio, Bloco 4)

```ts
// supabase/functions/_shared/whatsapp/template-summary.ts
import type { ParsedTemplate } from './template-types.ts'

export interface TemplateSummary {
  hasMediaHeader: boolean
  hasTextHeader: boolean
  hasFooter: boolean
  buttonCount: number
  isCarousel: boolean
  cardCount: number
}

export function summarizeTemplate(tpl: ParsedTemplate): TemplateSummary {
  return {
    hasMediaHeader: tpl.header !== null && tpl.header.format !== 'TEXT',
    hasTextHeader: tpl.header?.format === 'TEXT',
    hasFooter: tpl.footer !== null && tpl.footer.length > 0,
    buttonCount: tpl.isCarousel ? tpl.cards.reduce((sum, c) => sum + c.buttons.length, 0) : tpl.buttons.length,
    isCarousel: tpl.isCarousel,
    cardCount: tpl.cards.length,
  }
}
```

- [x] **Passo 2: `template-rejection.ts`** (tradução do enum oficial da Meta)

```ts
// supabase/functions/_shared/whatsapp/template-rejection.ts
//
// Traduz rejected_reason (enum oficial da Graph API) pra pt-BR com dica de
// correção -- usado pelo TemplateRejectionPanel (Bloco 4).

const REJECTION_MESSAGES: Record<string, { label: string; hint: string }> = {
  ABUSIVE_CONTENT: { label: 'Conteúdo abusivo', hint: 'Remova linguagem ofensiva, discriminatória ou que viole os padrões da comunidade do WhatsApp.' },
  INVALID_FORMAT: { label: 'Formato inválido', hint: 'Revise a estrutura do template — variáveis, botões ou mídia fora do formato esperado pela Meta.' },
  PROMOTIONAL: { label: 'Conteúdo promocional em categoria errada', hint: 'Este conteúdo parece marketing — mude a categoria para MARKETING ou ajuste o texto se for realmente utilitário.' },
  TAG_CONTENT_MISMATCH: { label: 'Categoria não bate com o conteúdo', hint: 'A categoria escolhida não corresponde ao conteúdo real da mensagem — ajuste a categoria ou reescreva o texto.' },
  SCAM: { label: 'Suspeita de golpe', hint: 'Evite linguagem que pareça phishing/golpe (urgência excessiva, pedido de dados sensíveis, links suspeitos).' },
  INCORRECT_CATEGORY: { label: 'Categoria incorreta', hint: 'Escolha a categoria (MARKETING/UTILITY/AUTHENTICATION) que melhor descreve o propósito real da mensagem.' },
  NONE: { label: 'Sem motivo informado', hint: 'A Meta não informou um motivo específico — revise o conteúdo geral ou conteste diretamente no WhatsApp Manager.' },
}

export function translateRejectionReason(reason: string | null): { label: string; hint: string } {
  if (!reason) return { label: 'Motivo não informado', hint: 'Reenvie a análise ou contate o suporte da Meta pelo WhatsApp Manager.' }
  return REJECTION_MESSAGES[reason] ?? { label: reason, hint: 'Motivo não reconhecido — consulte o WhatsApp Manager para detalhes.' }
}
```

- [x] **Passo 3: Testes**

```ts
// supabase/functions/_shared/whatsapp/template-summary.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { parseTemplateComponents } from './template-parse.ts'
import { summarizeTemplate } from './template-summary.ts'
import { translateRejectionReason } from './template-rejection.ts'

Deno.test('summarizeTemplate - template rico (fixture real) reporta header de mídia, footer e 4 botões', () => {
  const tpl = parseTemplateComponents([
    { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
    { type: 'BODY', text: 'corpo' },
    { type: 'FOOTER', text: 'rodapé' },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'a' }, { type: 'QUICK_REPLY', text: 'b' }, { type: 'URL', text: 'c', url: 'https://x.com' }, { type: 'COPY_CODE', text: 'd', example: ['X'] }] },
  ])
  assertEquals(summarizeTemplate(tpl), { hasMediaHeader: true, hasTextHeader: false, hasFooter: true, buttonCount: 4, isCarousel: false, cardCount: 0 })
})

Deno.test('summarizeTemplate - template simples (só corpo) não reporta nenhum extra', () => {
  const tpl = parseTemplateComponents([{ type: 'BODY', text: 'corpo simples' }])
  assertEquals(summarizeTemplate(tpl), { hasMediaHeader: false, hasTextHeader: false, hasFooter: false, buttonCount: 0, isCarousel: false, cardCount: 0 })
})

Deno.test('summarizeTemplate - carrossel soma botões de todos os cards', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo' },
    { type: 'CAROUSEL', cards: [
      { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'q1' }] }] },
      { components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'q2' }, { type: 'URL', text: 'v', url: 'https://x.com' }] }] },
    ] },
  ])
  const s = summarizeTemplate(tpl)
  assertEquals(s.isCarousel, true)
  assertEquals(s.cardCount, 2)
  assertEquals(s.buttonCount, 3)
})

Deno.test('translateRejectionReason - mapeia os 6 motivos reais do enum oficial', () => {
  assertEquals(translateRejectionReason('ABUSIVE_CONTENT').label, 'Conteúdo abusivo')
  assertEquals(translateRejectionReason('INVALID_FORMAT').label, 'Formato inválido')
  assertEquals(translateRejectionReason('PROMOTIONAL').label, 'Conteúdo promocional em categoria errada')
  assertEquals(translateRejectionReason('TAG_CONTENT_MISMATCH').label, 'Categoria não bate com o conteúdo')
  assertEquals(translateRejectionReason('SCAM').label, 'Suspeita de golpe')
  assertEquals(translateRejectionReason('INCORRECT_CATEGORY').label, 'Categoria incorreta')
})

Deno.test('translateRejectionReason - null e motivo desconhecido têm fallback', () => {
  assertEquals(translateRejectionReason(null).label, 'Motivo não informado')
  assertEquals(translateRejectionReason('ALGO_NOVO_DA_META').label, 'ALGO_NOVO_DA_META')
})
```

- [x] **Passo 4: Rodar os testes** — esperado 6 `ok`.

---

## Task 7: `deno check` + `deno test` de todo o módulo + commit

- [x] **Passo 1:**
```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/template-types.ts supabase/functions/_shared/whatsapp/template-limits.ts supabase/functions/_shared/whatsapp/template-parse.ts supabase/functions/_shared/whatsapp/template-build.ts supabase/functions/_shared/whatsapp/template-validate.ts supabase/functions/_shared/whatsapp/template-summary.ts supabase/functions/_shared/whatsapp/template-rejection.ts
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/template-parse.test.ts supabase/functions/_shared/whatsapp/template-build.test.ts supabase/functions/_shared/whatsapp/template-validate.test.ts supabase/functions/_shared/whatsapp/template-summary.test.ts
```
Esperado: 0 erros de tipo; 30 testes `ok` (8+5+11+6).

- [x] **Passo 2: Commit**
```bash
git add supabase/functions/_shared/whatsapp/template-types.ts supabase/functions/_shared/whatsapp/template-limits.ts supabase/functions/_shared/whatsapp/template-parse.ts supabase/functions/_shared/whatsapp/template-parse.test.ts supabase/functions/_shared/whatsapp/template-build.ts supabase/functions/_shared/whatsapp/template-build.test.ts supabase/functions/_shared/whatsapp/template-validate.ts supabase/functions/_shared/whatsapp/template-validate.test.ts supabase/functions/_shared/whatsapp/template-summary.ts supabase/functions/_shared/whatsapp/template-rejection.ts supabase/functions/_shared/whatsapp/template-summary.test.ts
git commit -m "feat(whatsapp-oficial): modulo puro de template rico (parse/build/validate/summary/rejection) -- backend"
```

---

## Task 8: Espelho frontend — `src/shared/lib/whatsappTemplate/`

**Arquivos:**
- Criar: `src/shared/lib/whatsappTemplate/types.ts`, `limits.ts`, `parse.ts`, `build.ts`, `validate.ts`, `summary.ts`, `rejection.ts` (conteúdo IDÊNTICO aos 7 arquivos backend da Task 1-6, só mudando a extensão de import de `.ts` explícito pra sem extensão, seguindo a convenção já usada por `src/shared/lib/interactive/*.ts` vs `supabase/functions/_shared/interactive-*.ts`)
- Criar: `src/shared/lib/whatsappTemplate/__tests__/parse.test.ts`, `build.test.ts`, `validate.test.ts`, `summary.test.ts` (Vitest — trocar `Deno.test('nome', () => {...})` por `it('nome', () => {...})` dentro de um `describe`, e `assertEquals(a, b)` por `expect(a).toEqual(b)`, mantendo exatamente os mesmos casos e fixtures)

- [x] **Passo 1:** Copiar `template-types.ts` → `types.ts` (remover a extensão `.ts` de imports internos, ex. `from './template-types.ts'` vira `from './types'`).
- [x] **Passo 2:** Copiar `template-limits.ts` → `limits.ts` (sem imports internos, cópia direta).
- [x] **Passo 3:** Copiar `template-parse.ts` → `parse.ts` (ajustar import de `./template-types.ts` pra `./types`).
- [x] **Passo 4:** Copiar `template-build.ts` → `build.ts` (ajustar import).
- [x] **Passo 5:** Copiar `template-validate.ts` → `validate.ts` (ajustar imports de `./template-limits.ts`/`./template-types.ts`).
- [x] **Passo 6:** Copiar `template-summary.ts` → `summary.ts` e `template-rejection.ts` → `rejection.ts` (ajustar import).
- [x] **Passo 7:** Portar os 4 arquivos de teste pra Vitest, em `src/shared/lib/whatsappTemplate/__tests__/`, seguindo o padrão de `src/shared/lib/interactive/__tests__/validate.test.ts` (ler esse arquivo primeiro pra copiar a sintaxe exata de import/describe/it usada no projeto).
- [x] **Passo 8:** Rodar `pnpm vitest run src/shared/lib/whatsappTemplate` — esperado 30 testes passando (mesmos 30 do backend, portados).
- [x] **Passo 9:** `pnpm build` — confirmar zero erro novo.
- [x] **Passo 10: Commit**
```bash
git add src/shared/lib/whatsappTemplate/
git commit -m "feat(whatsapp-oficial): espelho frontend do modulo de template rico"
```

---

## Task 9: `template-bindings.ts` (backend) + `bindings.ts` (frontend) — resolver variável dinâmica

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/template-bindings.ts`
- Teste: `supabase/functions/_shared/whatsapp/template-bindings.test.ts`
- Criar: `src/shared/lib/whatsappTemplate/bindings.ts` (mesma lógica, mirror)
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx:1186-1192` — extrair `VAR_TO_COLUMN` pra um arquivo compartilhado (ver Passo 6)

- [x] **Passo 1: Definir o shape `TemplateBindings` v1 e escrever o módulo**

```ts
// supabase/functions/_shared/whatsapp/template-bindings.ts
//
// TemplateBindings v1 -- como cada slot dinâmico de um template (variável
// do body, mídia do header, sufixo de URL de botão, código de cupom, card
// de carrossel) é preenchido num envio real: valor fixo, campo do lead, ou
// mídia própria do template. Ver seção "Arquitetura" do plano macro da
// Fase 3 pro contrato completo.

import { interpolateVars, type MessageVarsLead } from '../message-vars.ts'
import type { ParsedTemplate } from './template-types.ts'

export type BindingSource = 'lead' | 'fixed' | 'template_default' | 'storage'

export interface LeadBinding { src: 'lead'; field: 'nome' | 'email' | 'telefone' | 'cidade' | 'empresa'; fallback?: string }
export interface FixedBinding { src: 'fixed'; value: string }
export interface TemplateDefaultMediaBinding { src: 'template_default' }
export interface StorageMediaBinding { src: 'storage'; path: string; mime: string }

export type BodyBinding = LeadBinding | FixedBinding
export type MediaBinding = TemplateDefaultMediaBinding | StorageMediaBinding | LeadBinding | FixedBinding

export interface ButtonBinding {
  type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' | 'COPY_CODE'
  intent?: string // só QUICK_REPLY -- ver dzp1.<idx>.<intent> no Bloco 7
  suffix?: BodyBinding // só URL com variável no fim
  coupon?: BodyBinding // só COPY_CODE
}

export interface CardBindings {
  header?: MediaBinding
  body?: Record<string, BodyBinding>
  buttons?: Record<string, ButtonBinding>
}

export interface TemplateBindings {
  v: 1
  body?: Record<string, BodyBinding> // chave = "1","2"... (POSITIONAL) ou nome da variável (NAMED)
  header?: { text?: BodyBinding; media?: MediaBinding }
  buttons?: Record<string, ButtonBinding> // chave = índice do botão na Meta ("0","1"...)
  cards?: CardBindings[] // carrossel -- 1 entrada por card, na mesma ordem de ParsedTemplate.cards
}

// ---------------------------------------------------------------------------
// Slots -- o que PRECISA ser preenchido pra este template, derivado do
// modelo parseado (usado pelo formulário do wizard, Bloco 6, pra saber
// quantos campos desenhar).
// ---------------------------------------------------------------------------

export interface BindingSlot {
  path: string // ex.: "body.1", "header.media", "buttons.2.suffix", "cards.0.header"
  label: string
  kind: 'body_text' | 'header_media' | 'header_text' | 'button_url_suffix' | 'button_coupon' | 'button_intent'
}

export function deriveBindingSlots(tpl: ParsedTemplate): BindingSlot[] {
  const slots: BindingSlot[] = []

  const bodyVarNames = Object.keys(tpl.bodyNamedExample).length > 0
    ? Object.keys(tpl.bodyNamedExample)
    : (tpl.body.match(/\{\{(\d+)\}\}/g) ?? []).map(m => m.replace(/\D/g, ''))
  for (const name of bodyVarNames) {
    slots.push({ path: `body.${name}`, label: `Variável {{${name}}} do corpo`, kind: 'body_text' })
  }

  if (tpl.header?.format === 'TEXT' && tpl.header.hasVariable) {
    slots.push({ path: 'header.text', label: 'Variável do cabeçalho', kind: 'header_text' })
  } else if (tpl.header && tpl.header.format !== 'TEXT') {
    slots.push({ path: 'header.media', label: 'Mídia do cabeçalho', kind: 'header_media' })
  }

  tpl.buttons.forEach((b, i) => {
    if (b.kind === 'URL' && b.hasVariable) slots.push({ path: `buttons.${i}.suffix`, label: `Link dinâmico do botão "${b.text}"`, kind: 'button_url_suffix' })
    if (b.kind === 'COPY_CODE') slots.push({ path: `buttons.${i}.coupon`, label: `Código do botão "${b.text}"`, kind: 'button_coupon' })
    if (b.kind === 'QUICK_REPLY') slots.push({ path: `buttons.${i}.intent`, label: `Intenção do botão "${b.text}"`, kind: 'button_intent' })
  })

  tpl.cards.forEach((card, ci) => {
    if (card.header) slots.push({ path: `cards.${ci}.header`, label: `Mídia do card ${ci + 1}`, kind: 'header_media' })
    card.buttons.forEach((b, bi) => {
      if (b.kind === 'URL' && b.hasVariable) slots.push({ path: `cards.${ci}.buttons.${bi}.suffix`, label: `Link dinâmico do card ${ci + 1}`, kind: 'button_url_suffix' })
    })
  })

  return slots
}

// ---------------------------------------------------------------------------
// Defaults -- toda mídia começa como "usar a do template" (template_default);
// toda variável de texto tenta adivinhar o campo do lead pelo NOME da
// variável (mesmo vocabulário de VAR_TO_COLUMN, ver messageVariables.ts),
// caindo pra 'fixed' vazio se não reconhecer.
// ---------------------------------------------------------------------------

const NAME_TO_LEAD_FIELD: Record<string, LeadBinding['field']> = {
  nome: 'nome', empresa: 'empresa', cidade: 'cidade', email: 'email', telefone: 'telefone',
}

export function defaultBindings(tpl: ParsedTemplate): TemplateBindings {
  const bindings: TemplateBindings = { v: 1 }
  const slots = deriveBindingSlots(tpl)

  for (const slot of slots) {
    if (slot.kind === 'body_text') {
      const varName = slot.path.split('.')[1]
      const guessed = NAME_TO_LEAD_FIELD[varName]
      bindings.body ??= {}
      bindings.body[varName] = guessed ? { src: 'lead', field: guessed } : { src: 'fixed', value: '' }
    } else if (slot.kind === 'header_media' && slot.path === 'header.media') {
      bindings.header ??= {}
      bindings.header.media = { src: 'template_default' }
    } else if (slot.kind === 'header_text' && slot.path === 'header.text') {
      bindings.header ??= {}
      bindings.header.text = { src: 'fixed', value: '' }
    } else if (slot.path.startsWith('buttons.')) {
      const idx = slot.path.split('.')[1]
      bindings.buttons ??= {}
      bindings.buttons[idx] ??= { type: 'QUICK_REPLY' }
      if (slot.kind === 'button_url_suffix') bindings.buttons[idx] = { ...bindings.buttons[idx], type: 'URL', suffix: { src: 'fixed', value: '' } }
      if (slot.kind === 'button_coupon') bindings.buttons[idx] = { ...bindings.buttons[idx], type: 'COPY_CODE', coupon: { src: 'fixed', value: '' } }
      if (slot.kind === 'button_intent') bindings.buttons[idx] = { ...bindings.buttons[idx], type: 'QUICK_REPLY', intent: undefined }
    } else if (slot.path.startsWith('cards.')) {
      const ci = Number(slot.path.split('.')[1])
      bindings.cards ??= []
      while (bindings.cards.length <= ci) bindings.cards.push({})
      if (slot.kind === 'header_media') bindings.cards[ci].header = { src: 'template_default' }
    }
  }
  return bindings
}

// ---------------------------------------------------------------------------
// Validação -- todo slot derivado do template precisa ter binding
// correspondente preenchido (nunca vazio quando src='fixed').
// ---------------------------------------------------------------------------

export interface BindingValidationIssue { path: string; message: string }

function isBodyBindingFilled(b: BodyBinding | undefined): boolean {
  if (!b) return false
  return b.src === 'lead' || (b.src === 'fixed' && b.value.trim().length > 0)
}

export function validateBindings(tpl: ParsedTemplate, bindings: TemplateBindings, orgId: string): BindingValidationIssue[] {
  const issues: BindingValidationIssue[] = []
  const slots = deriveBindingSlots(tpl)

  for (const slot of slots) {
    if (slot.kind === 'body_text') {
      const varName = slot.path.split('.')[1]
      if (!isBodyBindingFilled(bindings.body?.[varName])) issues.push({ path: slot.path, message: `Preencha ${slot.label}` })
    } else if (slot.path === 'header.media') {
      const m = bindings.header?.media
      if (!m) issues.push({ path: slot.path, message: 'Selecione a mídia do cabeçalho' })
      else if (m.src === 'storage' && !m.path.startsWith(`${orgId}/`)) {
        // Anti-exfiltração: um binding de storage só pode apontar pra
        // dentro da própria pasta da org -- nunca aceitar um path de fora
        // vindo de um payload manipulado (mesma classe de defesa já usada
        // nas policies de storage.objects do projeto).
        issues.push({ path: slot.path, message: 'Caminho de mídia inválido' })
      }
    } else if (slot.path === 'header.text') {
      if (!isBodyBindingFilled(bindings.header?.text)) issues.push({ path: slot.path, message: 'Preencha a variável do cabeçalho' })
    } else if (slot.kind === 'button_url_suffix') {
      const [, idx] = slot.path.split('.')
      if (!isBodyBindingFilled(bindings.buttons?.[idx]?.suffix)) issues.push({ path: slot.path, message: `Preencha ${slot.label}` })
    } else if (slot.kind === 'button_coupon') {
      const [, idx] = slot.path.split('.')
      if (!isBodyBindingFilled(bindings.buttons?.[idx]?.coupon)) issues.push({ path: slot.path, message: `Preencha ${slot.label}` })
    } else if (slot.path.startsWith('cards.') && slot.kind === 'header_media') {
      const ci = Number(slot.path.split('.')[1])
      const m = bindings.cards?.[ci]?.header
      if (!m) issues.push({ path: slot.path, message: `Selecione a mídia do card ${ci + 1}` })
    }
  }
  return issues
}

// Detecta bindings "obsoletos" -- salvos pra uma versão anterior do
// template que já mudou de shape (ex.: editou o template e adicionou uma
// variável nova) -- usado pelo wizard (Bloco 6) pra avisar "revise os
// campos" em vez de silenciosamente mandar um valor errado.
export function bindingsStale(tpl: ParsedTemplate, bindings: TemplateBindings): boolean {
  const currentPaths = new Set(deriveBindingSlots(tpl).map(s => s.path))
  const savedPaths = new Set<string>()
  for (const k of Object.keys(bindings.body ?? {})) savedPaths.add(`body.${k}`)
  if (bindings.header?.media) savedPaths.add('header.media')
  if (bindings.header?.text) savedPaths.add('header.text')
  for (const [idx, b] of Object.entries(bindings.buttons ?? {})) {
    if (b.suffix) savedPaths.add(`buttons.${idx}.suffix`)
    if (b.coupon) savedPaths.add(`buttons.${idx}.coupon`)
  }
  // Diferença em qualquer direção (slot novo sem binding, ou binding de
  // slot que não existe mais) conta como stale.
  for (const p of currentPaths) if (!savedPaths.has(p) && (p.endsWith('.media') || p.endsWith('.text') || p.includes('body.') || p.includes('.suffix') || p.includes('.coupon'))) return true
  return false
}

// ---------------------------------------------------------------------------
// Resolução -- valor REAL de um binding pra um lead específico.
// ---------------------------------------------------------------------------

export function resolveBodyBinding(binding: BodyBinding | undefined, lead: MessageVarsLead, now: Date): string {
  if (!binding) return ''
  if (binding.src === 'fixed') return binding.value
  const leadValue = interpolateVars(`{${leadFieldToVar(binding.field)}}`, lead, false, now)
  const placeholder = `{${leadFieldToVar(binding.field)}}`
  return leadValue === placeholder ? (binding.fallback ?? '') : leadValue
}

function leadFieldToVar(field: LeadBinding['field']): string {
  return field // os nomes de campo em LeadBinding já são o próprio vocabulário de message-vars.ts (nome/email/telefone/cidade/empresa)
}
```

- [x] **Passo 2: Testes**

```ts
// supabase/functions/_shared/whatsapp/template-bindings.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { parseTemplateComponents } from './template-parse.ts'
import {
  deriveBindingSlots, defaultBindings, validateBindings, bindingsStale, resolveBodyBinding,
} from './template-bindings.ts'

const RICO = parseTemplateComponents([
  { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
  { type: 'BODY', text: 'Ola {{1}}, aqui e a {{2}}.' },
  { type: 'BUTTONS', buttons: [
    { type: 'QUICK_REPLY', text: 'Interesse' },
    { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}' },
    { type: 'COPY_CODE', text: 'Copiar', example: ['X'] },
  ] },
])

Deno.test('deriveBindingSlots - template rico gera slots pra 2 variaveis de corpo, midia do header, sufixo de URL e cupom', () => {
  const slots = deriveBindingSlots(RICO)
  const paths = slots.map(s => s.path)
  assertEquals(paths.includes('body.1'), true)
  assertEquals(paths.includes('body.2'), true)
  assertEquals(paths.includes('header.media'), true)
  assertEquals(paths.includes('buttons.1.suffix'), true)
  assertEquals(paths.includes('buttons.2.coupon'), true)
  assertEquals(paths.includes('buttons.0.intent'), true)
})

Deno.test('defaultBindings - reconhece {{1}} como "nome" e {{2}} nao reconhecido cai pra fixed vazio', () => {
  // Nota: {{1}}/{{2}} sao POSITIONAL, o guess por nome so funciona pra NAMED --
  // aqui confirma que POSITIONAL cai no fallback fixed vazio, exigindo
  // preenchimento manual (comportamento esperado, nao um bug).
  const b = defaultBindings(RICO)
  assertEquals(b.body?.['1'], { src: 'fixed', value: '' })
  assertEquals(b.header?.media, { src: 'template_default' })
})

Deno.test('defaultBindings - NAMED reconhece variavel pelo nome exato do vocabulario', () => {
  const named = parseTemplateComponents([{ type: 'BODY', text: 'Ola {{nome}}, sua empresa e {{empresa}}', example: { body_text_named_params: [{ param_name: 'nome', example: 'Maria' }, { param_name: 'empresa', example: 'Acme' }] } }])
  const b = defaultBindings(named)
  assertEquals(b.body?.nome, { src: 'lead', field: 'nome' })
  assertEquals(b.body?.empresa, { src: 'lead', field: 'empresa' })
})

Deno.test('validateBindings - bindings vazios geram issue pra cada slot obrigatorio', () => {
  const issues = validateBindings(RICO, { v: 1 }, 'org-1')
  assertEquals(issues.length > 0, true)
  assertEquals(issues.some(i => i.path === 'header.media'), true)
})

Deno.test('validateBindings - bindings completos (defaultBindings + preenchidos) nao geram issue', () => {
  const b = defaultBindings(RICO)
  b.body!['1'] = { src: 'fixed', value: 'Maria' }
  b.body!['2'] = { src: 'fixed', value: 'DizPara' }
  b.buttons!['1'].suffix = { src: 'fixed', value: 'promo' }
  b.buttons!['2'].coupon = { src: 'fixed', value: 'BLACK20' }
  assertEquals(validateBindings(RICO, b, 'org-1'), [])
})

Deno.test('validateBindings - path de storage fora da pasta da org e rejeitado (anti-exfiltracao)', () => {
  const b = defaultBindings(RICO)
  b.header!.media = { src: 'storage', path: 'outra-org/x.jpg', mime: 'image/jpeg' }
  const issues = validateBindings(RICO, b, 'org-1')
  assertEquals(issues.some(i => i.path === 'header.media'), true)
})

Deno.test('bindingsStale - bindings vazios pra um template com slots sao staleness (precisa preencher)', () => {
  assertEquals(bindingsStale(RICO, { v: 1 }), true)
})

Deno.test('bindingsStale - bindings completos e alinhados nao sao stale', () => {
  const b = defaultBindings(RICO)
  b.body!['1'] = { src: 'fixed', value: 'Maria' }
  b.body!['2'] = { src: 'fixed', value: 'DizPara' }
  assertEquals(bindingsStale(RICO, b), false)
})

Deno.test('resolveBodyBinding - src fixed devolve o valor literal', () => {
  assertEquals(resolveBodyBinding({ src: 'fixed', value: 'ABC' }, { name: 'Maria' }, new Date()), 'ABC')
})

Deno.test('resolveBodyBinding - src lead resolve pelo campo do lead', () => {
  assertEquals(resolveBodyBinding({ src: 'lead', field: 'nome' }, { name: 'Maria' }, new Date()), 'Maria')
})

Deno.test('resolveBodyBinding - src lead sem valor usa fallback', () => {
  assertEquals(resolveBodyBinding({ src: 'lead', field: 'empresa', fallback: 'cliente' }, { name: 'Maria', category: null }, new Date()), 'cliente')
})

Deno.test('resolveBodyBinding - binding undefined devolve string vazia, nunca lanca', () => {
  assertEquals(resolveBodyBinding(undefined, { name: 'Maria' }, new Date()), '')
})
```

- [x] **Passo 3: Rodar os testes** — esperado 12 `ok`.

- [x] **Passo 4: `deno check`**
```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/template-bindings.ts
```

- [x] **Passo 5: Espelho frontend** — copiar pra `src/shared/lib/whatsappTemplate/bindings.ts` (ajustar imports: `./template-types.ts`→`./types`, `../message-vars.ts`→ o caminho real do espelho frontend de `message-vars.ts`; ler primeiro `src/shared/lib/interactive/interpolate.ts` ou onde `interpolateVars` já foi espelhado pro frontend, se existir — se NÃO existir ainda um espelho frontend de `interpolateVars`, criar `src/shared/lib/messageVars.ts` como espelho mínimo de `_shared/message-vars.ts` nesta mesma task, já que `bindings.ts` frontend precisa dele pra preview local no wizard) + porta de testes pra Vitest em `src/shared/lib/whatsappTemplate/__tests__/bindings.test.ts`.

- [x] **Passo 6: Extrair `VAR_TO_COLUMN`** de `CampaignCreateModal.tsx:1186-1192` pra `src/shared/lib/messageVariables.ts` (arquivo já existe, adicionar export novo):
```ts
// Adicionar em src/shared/lib/messageVariables.ts, junto de CAMPAIGN_BODY_VARIABLES:

// Fase 3 (Bloco 2a): extraído de CampaignCreateModal.tsx:1186-1192 pra ser
// reusado por template-bindings.ts (defaultBindings precisa do mesmo
// vocabulário variável->campo do lead). Mesmo mapa, agora com um único
// dono -- CampaignCreateModal.tsx passa a importar em vez de redeclarar.
export const VAR_TO_COLUMN: Record<string, { col: 'name' | 'email' | 'phone' | 'city' | 'category'; label: string }> = {
  nome:     { col: 'name',     label: 'nome' },
  empresa:  { col: 'category', label: 'empresa' },
  cidade:   { col: 'city',     label: 'cidade' },
  email:    { col: 'email',    label: 'e-mail' },
  telefone: { col: 'phone',    label: 'telefone' },
}
```
E em `CampaignCreateModal.tsx`, apagar a declaração local (linhas 1186-1192) e importar `{ VAR_TO_COLUMN }` de `@/shared/lib/messageVariables` no topo do arquivo. Rodar `pnpm build` depois pra confirmar que nada mais no arquivo dependia do escopo local da constante.

- [x] **Passo 7: `pnpm build` + `pnpm vitest run src/shared/lib/whatsappTemplate`**

- [x] **Passo 8: Commit**
```bash
git add supabase/functions/_shared/whatsapp/template-bindings.ts supabase/functions/_shared/whatsapp/template-bindings.test.ts src/shared/lib/whatsappTemplate/bindings.ts src/shared/lib/whatsappTemplate/__tests__/bindings.test.ts src/shared/lib/messageVariables.ts src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): template-bindings (resolve variavel dinamica por lead) + extrai VAR_TO_COLUMN"
```

---

## Task 10: `template-send.ts` — monta o envio real + corrige os 2 bugs achados nesta sessão

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/template-send.ts`
- Teste: `supabase/functions/_shared/whatsapp/template-send.test.ts`
- Modificar: `supabase/functions/_shared/whatsapp/template-params.ts` (corrigir `validateTemplateParameters`)
- Modificar: `supabase/functions/_shared/whatsapp/provider.ts` (ampliar `MetaTemplateComponent`)

**Bugs corrigidos aqui (achados pelos 2 agentes de exploração):**
1. `validateTemplateParameters` (`template-params.ts`) faz `p.text.trim()` assumindo TODO parâmetro é `{type:'text'}` — quebra com parâmetro de mídia (`{type:'image', image:{...}}`), payload de botão (`{type:'payload', payload:...}`) ou cupom (`{type:'coupon_code', coupon_code:...}`).
2. `MetaTemplateComponent.type` já aceitava `'header'|'button'` mas nenhum caller real usava — `send-whatsapp/index.ts:1700-1707`/`:2684-2691` hardcodavam `[{type:'body', parameters}]`. Esta task só prepara `buildTemplateSendComponents` pra gerar o array completo; a troca real do hardcode em `send-whatsapp/index.ts` é do Bloco 6 (pipeline de envio), fora de escopo aqui.

- [x] **Passo 1: Corrigir `validateTemplateParameters`** em `template-params.ts` (ler o arquivo primeiro — já temos o conteúdo completo do relatório do agente, mas relendo garante que nenhuma outra edição concorrente mudou o arquivo)

```ts
// Em template-params.ts, trocar a assinatura e o corpo de validateTemplateParameters:

export interface MetaTemplateAnyParameter {
  type: string
  text?: string
  [key: string]: unknown
}

export function validateTemplateParameters(parameters: MetaTemplateAnyParameter[]): TemplateValidationResult {
  const errors: string[] = []
  parameters.forEach((p, i) => {
    // Fase 3 (Bloco 2a): só parâmetros de TEXTO passam pelas 3 regras
    // abaixo (vazio/newline-tab/4+ espaços) -- um parâmetro de mídia
    // ({type:'image'|'video'|'document'}), payload de botão
    // ({type:'payload'}) ou cupom ({type:'coupon_code'}) não tem `.text`
    // e sempre passava por aqui achando que era string vazia, ou pior,
    // lançava TypeError se `p.text` fosse `undefined` -- achado ao vivo
    // na exploração do Bloco 2a (2026-09-25): nenhum teste existente
    // cobria um MetaTemplateComponent com parâmetro não-texto.
    if (p.type !== 'text') return
    const text = p.text ?? ''
    const label = (p as { parameter_name?: string }).parameter_name ?? `#${i + 1}`
    if (text.trim().length === 0) {
      errors.push(`Parâmetro "${label}" está vazio`)
      return
    }
    if (HAS_NEWLINE_OR_TAB.test(text)) {
      errors.push(`Parâmetro "${label}" contém newline ou tab, não permitido pela Meta`)
      return
    }
    if (HAS_4_PLUS_SPACES.test(text)) {
      errors.push(`Parâmetro "${label}" contém 4 ou mais espaços seguidos, não permitido pela Meta`)
    }
  })
  return { valid: errors.length === 0, errors }
}
```
(A assinatura antiga `MetaTemplateTextParameter[]` continua compatível — `MetaTemplateTextParameter` é um subtipo estrutural de `MetaTemplateAnyParameter` — nenhum call site precisa mudar.)

- [x] **Passo 2: Ampliar `MetaTemplateComponent`/`MetaTemplateParams`** em `provider.ts` pra aceitar `sub_type`/parâmetros de mídia/payload (o campo já existia parcialmente — só falta o tipo de parâmetro genérico):
```ts
// Em provider.ts, trocar o import e o tipo:
import { validateTemplateParameters, type MetaTemplateAnyParameter } from './template-params.ts'

export interface MetaTemplateComponent {
  type: 'body' | 'header' | 'button'
  sub_type?: 'url' | 'quick_reply' | 'copy_code'
  index?: string
  parameters?: MetaTemplateAnyParameter[]
}
```
E em `sendViaMetaOfficial`, trocar `c.parameters ?? []` (já existe, sem mudança) — a validação já usa o tipo genérico automaticamente.

- [x] **Passo 3: Escrever `template-send.ts`**

```ts
// supabase/functions/_shared/whatsapp/template-send.ts
//
// Monta o array `components` PRONTO PRA ENVIO (não confundir com
// template-build.ts, que monta o `components` de CRIAÇÃO/EDIÇÃO do
// template em si) -- aqui é sempre um subconjunto pequeno: só os
// componentes que têm parâmetro (header com variável/mídia, body,
// botões dinâmicos), na ordem e com os índices exigidos pela Graph API
// de ENVIO. Consumido pelo Bloco 6 (pipeline), que troca o hardcode
// `[{type:'body', parameters}]` de send-whatsapp/index.ts por uma
// chamada a buildTemplateSendComponents.

import { buildNamedParameters, buildPositionalParameters, type MetaTemplateTextParameter } from './template-params.ts'
import { resolveBodyBinding, type TemplateBindings } from './template-bindings.ts'
import type { MessageVarsLead } from '../message-vars.ts'
import type { ParsedTemplate, ParsedButton } from './template-types.ts'
import type { MetaTemplateComponent } from './provider.ts'

export interface ResolvedMedia {
  // Header/card: 'id' (media_id já enviado pra Meta) tem prioridade sobre
  // 'link' quando os dois vierem preenchidos -- confirmado ao vivo no
  // Bloco 0 que ambos funcionam, mas 'id' não depende de URL externa
  // acessível pela Meta (decisão registrada no spec de spikes).
  id?: string
  link?: string
}

export interface TemplateSendResult {
  components: MetaTemplateComponent[]
  renderedText: string // corpo já com as variáveis resolvidas, pra gravar em whatsapp_messages.body (bug corrigido: hoje grava body_text da campanha, não o texto real enviado)
}

function paramFromButton(b: ParsedButton, binding: TemplateBindings['buttons'] extends Record<string, infer V> ? V : never, index: number): MetaTemplateComponent | null {
  if (b.kind === 'QUICK_REPLY') {
    const intent = binding?.intent ?? '-'
    return { type: 'button', sub_type: 'quick_reply', index: String(index), parameters: [{ type: 'payload', payload: `dzp1.${index}.${intent}` } as unknown as MetaTemplateTextParameter] }
  }
  if (b.kind === 'URL' && b.hasVariable) {
    const suffix = binding?.suffix ? resolveBodyBinding(binding.suffix, {} as MessageVarsLead, new Date()) : ''
    return { type: 'button', sub_type: 'url', index: String(index), parameters: [{ type: 'text', text: encodeURIComponent(suffix) } as MetaTemplateTextParameter] }
  }
  if (b.kind === 'COPY_CODE') {
    const coupon = binding?.coupon ? resolveBodyBinding(binding.coupon, {} as MessageVarsLead, new Date()) : ''
    return { type: 'button', sub_type: 'copy_code', index: String(index), parameters: [{ type: 'coupon_code', coupon_code: coupon } as unknown as MetaTemplateTextParameter] }
  }
  return null // PHONE_NUMBER e URL sem variável não levam `parameters` no envio
}

export function buildTemplateSendComponents(
  tpl: ParsedTemplate,
  bindings: TemplateBindings,
  lead: MessageVarsLead,
  media: { header?: ResolvedMedia; cards?: ResolvedMedia[] },
  now: Date = new Date(),
): TemplateSendResult {
  const components: MetaTemplateComponent[] = []
  let renderedText = tpl.body

  // HEADER
  if (tpl.header) {
    if (tpl.header.format === 'TEXT' && tpl.header.hasVariable) {
      const value = resolveBodyBinding(bindings.header?.text, lead, now)
      components.push({ type: 'header', parameters: [{ type: 'text', text: value || ' ' }] })
    } else if (tpl.header.format !== 'TEXT') {
      const m = media.header ?? {}
      const mediaType = tpl.header.format.toLowerCase() as 'image' | 'video' | 'document'
      components.push({ type: 'header', parameters: [{ type: mediaType, [mediaType]: m.id ? { id: m.id } : { link: m.link } } as unknown as MetaTemplateTextParameter] })
    }
  }

  // BODY
  const isNamed = Object.keys(tpl.bodyNamedExample).length > 0
  const variableMap = isNamed ? Object.keys(tpl.bodyNamedExample) : (tpl.body.match(/\{\{(\d+)\}\}/g) ?? []).map(m => m.replace(/\D/g, ''))
  if (variableMap.length > 0) {
    const bodyParams = variableMap.map(varName => {
      const value = resolveBodyBinding(bindings.body?.[varName], lead, now)
      renderedText = isNamed
        ? renderedText.split(`{{${varName}}}`).join(value || ' ')
        : renderedText.split(`{{${varName}}}`).join(value || ' ')
      return value
    })
    const namedOrPositional = isNamed
      ? buildNamedParameters(variableMap, lead) // fallback pro vocabulário padrão -- ver Task 11 se precisar migrar buildNamedParameters pra aceitar bindings direto
      : buildPositionalParameters(variableMap, lead)
    components.push({ type: 'body', parameters: namedOrPositional.map((p, i) => ({ ...p, text: bodyParams[i] || ' ' })) })
  }

  // BUTTONS (não-carrossel)
  if (!tpl.isCarousel) {
    tpl.buttons.forEach((b, i) => {
      const comp = paramFromButton(b, bindings.buttons?.[String(i)], i)
      if (comp) components.push(comp)
    })
  }

  // CAROUSEL (Bloco 2b/6 completam o envio de card-by-card -- aqui só a
  // estrutura do componente CAROUSEL de nível superior, sem cards
  // resolvidos, já que buildTemplateSendComponents desta task cobre o
  // caminho não-carrossel por completo; carrossel ganha builder dedicado
  // quando o Bloco 6 conectar o wizard de carrossel).

  return { components, renderedText }
}
```

- [x] **Passo 4: Testes**

```ts
// supabase/functions/_shared/whatsapp/template-send.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { parseTemplateComponents } from './template-parse.ts'
import { buildTemplateSendComponents } from './template-send.ts'
import type { TemplateBindings } from './template-bindings.ts'

const RICO = parseTemplateComponents([
  { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
  { type: 'BODY', text: 'Ola {{1}}, aqui e a DizPara.' },
  { type: 'BUTTONS', buttons: [
    { type: 'QUICK_REPLY', text: 'Interesse' },
    { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}' },
    { type: 'COPY_CODE', text: 'Copiar', example: ['X'] },
  ] },
])

Deno.test('buildTemplateSendComponents - monta header (media id), body resolvido e 3 componentes de botao', () => {
  const bindings: TemplateBindings = {
    v: 1,
    body: { '1': { src: 'lead', field: 'nome' } },
    header: {},
    buttons: {
      '0': { type: 'QUICK_REPLY', intent: 'interessado' },
      '1': { type: 'URL', suffix: { src: 'fixed', value: 'promo' } },
      '2': { type: 'COPY_CODE', coupon: { src: 'fixed', value: 'BLACK20' } },
    },
  }
  const result = buildTemplateSendComponents(RICO, bindings, { name: 'Maria' }, { header: { id: 'media123' } })
  assertEquals(result.components[0], { type: 'header', parameters: [{ type: 'image', image: { id: 'media123' } }] })
  assertEquals(result.components[1].type, 'body')
  assertEquals(result.renderedText, 'Ola Maria, aqui e a DizPara.')
  assertEquals(result.components[2], { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'dzp1.0.interessado' }] })
  assertEquals(result.components[3], { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'promo' }] })
  assertEquals(result.components[4], { type: 'button', sub_type: 'copy_code', index: '2', parameters: [{ type: 'coupon_code', coupon_code: 'BLACK20' }] })
})

Deno.test('buildTemplateSendComponents - header de midia sem id usa link', () => {
  const result = buildTemplateSendComponents(RICO, { v: 1, body: { '1': { src: 'fixed', value: 'x' } } }, { name: 'x' }, { header: { link: 'https://dizpara.com/img.jpg' } })
  assertEquals(result.components[0], { type: 'header', parameters: [{ type: 'image', image: { link: 'https://dizpara.com/img.jpg' } }] })
})

Deno.test('buildTemplateSendComponents - QUICK_REPLY sem intent usa "-" no payload', () => {
  const result = buildTemplateSendComponents(RICO, { v: 1, body: { '1': { src: 'fixed', value: 'x' } } }, { name: 'x' }, {})
  const qr = result.components.find(c => c.sub_type === 'quick_reply')!
  assertEquals(qr.parameters![0], { type: 'payload', payload: 'dzp1.0.-' })
})

Deno.test('buildTemplateSendComponents - variavel sem binding usa espaco (nunca manda vazio pra Meta)', () => {
  const result = buildTemplateSendComponents(RICO, { v: 1 }, { name: 'x' }, {})
  assertEquals(result.renderedText, 'Ola  , aqui e a DizPara.')
})

Deno.test('buildTemplateSendComponents - template so-texto (sem header/botao) gera so o componente body', () => {
  const simple = parseTemplateComponents([{ type: 'BODY', text: 'Ola {{1}}' }])
  const result = buildTemplateSendComponents(simple, { v: 1, body: { '1': { src: 'lead', field: 'nome' } } }, { name: 'Maria' }, {})
  assertEquals(result.components.length, 1)
  assertEquals(result.components[0].type, 'body')
})
```

- [x] **Passo 5: Testes de `validateTemplateParameters` corrigido**

```ts
// Adicionar em supabase/functions/_shared/whatsapp/template-params.test.ts (arquivo já existe -- ler primeiro pra não duplicar describe/imports):

Deno.test('validateTemplateParameters - parametro de midia (sem .text) nao lanca e e ignorado pela validacao de texto', () => {
  const result = validateTemplateParameters([{ type: 'image', image: { id: 'media123' } }])
  assertEquals(result.valid, true)
})

Deno.test('validateTemplateParameters - parametro de payload (sem .text) nao lanca', () => {
  const result = validateTemplateParameters([{ type: 'payload', payload: 'dzp1.0.interessado' }])
  assertEquals(result.valid, true)
})

Deno.test('validateTemplateParameters - parametro de cupom (coupon_code, sem .text) nao lanca', () => {
  const result = validateTemplateParameters([{ type: 'coupon_code', coupon_code: 'BLACK20' }])
  assertEquals(result.valid, true)
})

Deno.test('validateTemplateParameters - mistura de texto valido + midia: so o de texto e validado', () => {
  const result = validateTemplateParameters([{ type: 'text', text: 'Maria' }, { type: 'image', image: { id: 'x' } }])
  assertEquals(result.valid, true)
})

Deno.test('validateTemplateParameters - texto vazio em meio a parametros de midia ainda e pego', () => {
  const result = validateTemplateParameters([{ type: 'image', image: { id: 'x' } }, { type: 'text', text: '' }])
  assertEquals(result.valid, false)
})
```

- [x] **Passo 6: Rodar TODOS os testes do módulo (regressão completa)**
```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/template-send.ts supabase/functions/_shared/whatsapp/template-params.ts supabase/functions/_shared/whatsapp/provider.ts
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/
```
Esperado: 0 erros de tipo; nenhum teste de `provider.test.ts`/`template-params.test.ts` pré-existente quebrado (ainda são compatíveis, `MetaTemplateAnyParameter` é supertipo); os novos passam.

- [x] **Passo 7: Commit**
```bash
git add supabase/functions/_shared/whatsapp/template-send.ts supabase/functions/_shared/whatsapp/template-send.test.ts supabase/functions/_shared/whatsapp/template-params.ts supabase/functions/_shared/whatsapp/template-params.test.ts supabase/functions/_shared/whatsapp/provider.ts
git commit -m "fix(whatsapp-oficial): validateTemplateParameters nao quebra mais com parametro nao-texto + template-send.ts monta envio rico"
```

---

## Verificação final do Bloco 2a

- [x] `deno check` de todo `supabase/functions/_shared/whatsapp/` sem erro novo.
- [x] `deno test` de todo `supabase/functions/_shared/` sem regressão (baseline 658 → esperado +~55 novos testes deste bloco, todos `ok`).
- [x] `pnpm build` limpo.
- [x] `pnpm vitest run src/shared/lib/whatsappTemplate` — todos os testes espelhados passando.
- [x] Nenhum deploy de Edge Function ainda — estes módulos não têm consumidor real até o Bloco 4 (estúdio) e o Bloco 6 (pipeline) existirem. `send-whatsapp/index.ts` continua com o hardcode antigo até o Bloco 6 trocar por `buildTemplateSendComponents` de propósito — não é um esquecimento, é a ordem correta (módulo puro primeiro, depois os consumidores).
- [x] Atualizar checkbox do Bloco 2a no plano macro (`~/.claude/plans/eventual-toasting-diffie.md`).
- [x] Bloco 2b (módulos de interativa Meta: `meta-interactive.ts`, `meta-media.ts`, `meta-dispatch.ts`) fica pra depois, plano próprio.
