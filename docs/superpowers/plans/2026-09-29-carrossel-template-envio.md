# Envio de template com carrossel — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fazer o envio de template com carrossel funcionar de verdade nos 3 motores de disparo (campanhas, sequência multicanal, automações clássicas + Fluxos PLUS), completando a lacuna que a Fase 3 deixou deliberadamente de fora (criação de carrossel já funciona desde o Bloco 4; envio nunca foi implementado).

**Architecture:** `buildTemplateSendComponents` (`_shared/whatsapp/template-send.ts`) ganha um branch real para `tpl.isCarousel`, montando o componente `{type:'carousel', cards:[...]}` da Graph API a partir de `TemplateBindings.cards[]` (schema já existente desde o Bloco 2a, só nunca consumido no envio). `resolveSendTimeMedia` ganha resolução de mídia por card. `meta-dispatch.ts` perde o guard que hoje rejeita qualquer template de carrossel. O formulário de vínculos (`TemplateBindingsForm.tsx`) ganha um acordeão por card — sem precisar tocar nos 4 call sites que já o usam, porque eles só repassam `slots`/`bindings` computados por `deriveBindingSlots`, que também precisa de um pequeno gap fechado (hoje só deriva mídia de header e sufixo de URL por card, não variável de corpo nem cupom/intenção de botão).

**Tech Stack:** Deno (Edge Functions, `supabase/functions/_shared/whatsapp/`), React 18 + TypeScript + Vite (`src/`), Deno.test / Vitest.

---

## Contexto herdado (não redescobrir)

- Spec já escrita e commitada: `docs/superpowers/specs/2026-09-29-carrossel-template-envio-design.md` (commit `9bd6849`).
- `dzp_spike_carrossel` (template real, aprovado pela Meta) tem `media_assets` vazio no banco — mesmo bug que afetava `dzp_spike_rico_img`, já corrigido no código (`handleEdit` de `manage-whatsapp-templates/index.ts`, commit `d3d3c7e`) mas ainda não reaplicado a este template específico. Task 11 deste plano cobre isso.
- Testar **exclusivamente** na org "DizPara Admin" (`1ebf2337-4e4e-4180-839b-3da2a7218f77`).
- Todo deploy de backend real e toda ação de edição de template (que dispara reanálise da Meta) exigem confirmação explícita do usuário nesta conversa antes de executar — mesmo já tendo passado por `deno check`/testes localmente.

---

## Task 1: Fechar o gap de derivação de slots por card (backend)

`deriveBindingSlots` (`template-bindings.ts:77-82`) só deriva slot de mídia de header e sufixo de URL por card — nunca deriva variável de corpo (`{{1}}` dentro do card) nem cupom/intenção de botão. `defaultBindings` e `validateBindings` espelham a mesma lacuna. Sem este fix, um carrossel com variável no corpo do card (padrão comum) nunca teria campo no formulário nem seria validado.

**Files:**
- Modify: `supabase/functions/_shared/whatsapp/template-bindings.ts:77-82` (deriveBindingSlots), `:121-126` (defaultBindings), `:169-173` (validateBindings)
- Test: `supabase/functions/_shared/whatsapp/template-bindings.test.ts`

- [x] **Step 1: Escrever os testes que falham**

Adicionar ao final de `template-bindings.test.ts`:

```typescript
const CARROSSEL = parseTemplateComponents([
  { type: 'BODY', text: 'Confira as ofertas, {{1}}!' },
  {
    type: 'CAROUSEL',
    cards: [
      {
        components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
          { type: 'BODY', text: 'Oferta 1 pra {{1}}, código {{2}}.' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero' }, { type: 'COPY_CODE', text: 'Copiar', example: ['X'] }] },
        ],
      },
      {
        components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } },
          { type: 'BODY', text: 'Oferta 2 sem variavel.' },
          { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}' }] },
        ],
      },
    ],
  },
])

Deno.test('deriveBindingSlots - carrossel gera slots de variavel de corpo e cupom por card, alem de midia e sufixo ja existentes', () => {
  const slots = deriveBindingSlots(CARROSSEL)
  const paths = slots.map(s => s.path)
  assertEquals(paths.includes('cards.0.header'), true)
  assertEquals(paths.includes('cards.0.body.1'), true)
  assertEquals(paths.includes('cards.0.body.2'), true)
  assertEquals(paths.includes('cards.0.buttons.0.intent'), true)
  assertEquals(paths.includes('cards.0.buttons.1.coupon'), true)
  assertEquals(paths.includes('cards.1.buttons.0.suffix'), true)
})

Deno.test('defaultBindings - carrossel preenche corpo/cupom/intencao por card com fallback fixed vazio', () => {
  const b = defaultBindings(CARROSSEL)
  assertEquals(b.cards?.[0]?.body?.['1'], { src: 'fixed', value: '' })
  assertEquals(b.cards?.[0]?.buttons?.['1'], { type: 'COPY_CODE', coupon: { src: 'fixed', value: '' } })
  assertEquals(b.cards?.[0]?.header, { src: 'template_default' })
})

Deno.test('validateBindings - carrossel sem variavel de corpo/cupom preenchidos gera issue por card', () => {
  const issues = validateBindings(CARROSSEL, defaultBindings(CARROSSEL), 'org-1')
  assertEquals(issues.some(i => i.path === 'cards.0.body.1'), true)
  assertEquals(issues.some(i => i.path === 'cards.0.buttons.1.coupon'), true)
})

Deno.test('validateBindings - carrossel com todos os campos preenchidos nao gera issue', () => {
  const b = defaultBindings(CARROSSEL)
  b.cards![0].body!['1'] = { src: 'fixed', value: 'Maria' }
  b.cards![0].body!['2'] = { src: 'fixed', value: 'BLACK20' }
  b.cards![0].buttons!['1'].coupon = { src: 'fixed', value: 'BLACK20' }
  b.cards![1].buttons!['0'].suffix = { src: 'fixed', value: 'oferta2' }
  assertEquals(validateBindings(CARROSSEL, b, 'org-1'), [])
})
```

- [x] **Step 2: Rodar os testes e confirmar que falham**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/template-bindings.test.ts`
Expected: FAIL nos 4 testes novos (paths ausentes / issues ausentes) — os demais testes do arquivo continuam passando.

- [x] **Step 3: Implementar o fix**

Em `template-bindings.ts`, substituir o bloco `deriveBindingSlots` (linhas 77-82):

```typescript
  tpl.cards.forEach((card, ci) => {
    if (card.header) slots.push({ path: `cards.${ci}.header`, label: `Mídia do card ${ci + 1}`, kind: 'header_media' })

    const cardBodyVarNames = (card.body.match(/\{\{(\d+)\}\}/g) ?? []).map(m => m.replace(/\D/g, ''))
    for (const name of cardBodyVarNames) {
      slots.push({ path: `cards.${ci}.body.${name}`, label: `Variável {{${name}}} do card ${ci + 1}`, kind: 'body_text' })
    }

    card.buttons.forEach((b, bi) => {
      if (b.kind === 'URL' && b.hasVariable) slots.push({ path: `cards.${ci}.buttons.${bi}.suffix`, label: `Link dinâmico do card ${ci + 1}`, kind: 'button_url_suffix' })
      if (b.kind === 'COPY_CODE') slots.push({ path: `cards.${ci}.buttons.${bi}.coupon`, label: `Código do card ${ci + 1}`, kind: 'button_coupon' })
      if (b.kind === 'QUICK_REPLY') slots.push({ path: `cards.${ci}.buttons.${bi}.intent`, label: `Intenção do botão do card ${ci + 1}`, kind: 'button_intent' })
    })
  })
```

Substituir o branch `cards.` dentro de `defaultBindings` (linhas 121-126):

```typescript
    } else if (slot.path.startsWith('cards.')) {
      const ci = Number(slot.path.split('.')[1])
      bindings.cards ??= []
      while (bindings.cards.length <= ci) bindings.cards.push({})
      const key = slot.path.split('.')[3]
      if (slot.kind === 'header_media') {
        bindings.cards[ci].header = { src: 'template_default' }
      } else if (slot.kind === 'body_text') {
        const guessed = NAME_TO_LEAD_FIELD[key]
        bindings.cards[ci].body ??= {}
        bindings.cards[ci].body![key] = guessed ? { src: 'lead', field: guessed } : { src: 'fixed', value: '' }
      } else if (slot.kind === 'button_url_suffix' || slot.kind === 'button_coupon' || slot.kind === 'button_intent') {
        bindings.cards[ci].buttons ??= {}
        const current = bindings.cards[ci].buttons![key] ?? { type: 'QUICK_REPLY' as const }
        if (slot.kind === 'button_url_suffix') bindings.cards[ci].buttons![key] = { ...current, type: 'URL', suffix: { src: 'fixed', value: '' } }
        if (slot.kind === 'button_coupon') bindings.cards[ci].buttons![key] = { ...current, type: 'COPY_CODE', coupon: { src: 'fixed', value: '' } }
        if (slot.kind === 'button_intent') bindings.cards[ci].buttons![key] = { ...current, type: 'QUICK_REPLY', intent: undefined }
      }
    }
```

Substituir o branch `cards.` dentro de `validateBindings` (linhas 169-173):

```typescript
    } else if (slot.path.startsWith('cards.')) {
      const ci = Number(slot.path.split('.')[1])
      const key = slot.path.split('.')[3]
      if (slot.kind === 'header_media') {
        if (!bindings.cards?.[ci]?.header) issues.push({ path: slot.path, message: `Selecione a mídia do card ${ci + 1}` })
      } else if (slot.kind === 'body_text') {
        if (!isBodyBindingFilled(bindings.cards?.[ci]?.body?.[key])) issues.push({ path: slot.path, message: `Preencha ${slot.label}` })
      } else if (slot.kind === 'button_url_suffix') {
        if (!isBodyBindingFilled(bindings.cards?.[ci]?.buttons?.[key]?.suffix)) issues.push({ path: slot.path, message: `Preencha ${slot.label}` })
      } else if (slot.kind === 'button_coupon') {
        if (!isBodyBindingFilled(bindings.cards?.[ci]?.buttons?.[key]?.coupon)) issues.push({ path: slot.path, message: `Preencha ${slot.label}` })
      }
    }
```

- [x] **Step 4: Rodar os testes e confirmar que passam**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/template-bindings.test.ts`
Expected: PASS em todos.

- [x] **Step 5: Rodar a suíte completa do backend (checar 0 regressão)**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`
Expected: mesma contagem de passed da baseline + 4 novos, `0 failed` (baseline conhecida: 824-833 passed / 1 failed pré-existente não relacionado, `stripe-prices.test.ts`).

- [x] **Step 6: Commit**

```bash
git add supabase/functions/_shared/whatsapp/template-bindings.ts supabase/functions/_shared/whatsapp/template-bindings.test.ts
git commit -m "feat(whatsapp-oficial): deriva/valida variavel de corpo e cupom por card de carrossel

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

## Task 2: Espelhar o fix pro frontend

`src/shared/lib/whatsappTemplate/bindings.ts` é o espelho byte-a-byte do arquivo do Task 1 (mesma convenção documentada no cabeçalho de ambos). Sem este passo, o formulário do wizard nunca veria os slots novos.

**Files:**
- Modify: `src/shared/lib/whatsappTemplate/bindings.ts:79-84` (deriveBindingSlots), `:123-128` (defaultBindings), `:171-175` (validateBindings)
- Test: `src/shared/lib/whatsappTemplate/__tests__/bindings.test.ts`

- [x] **Step 1: Ler `__tests__/bindings.test.ts` pra confirmar a convenção exata (vitest describe/it/expect) antes de escrever**

Run: nenhum comando — só leitura do arquivo pra copiar o padrão de fixture/import usado (`describe`/`it`/`expect` do vitest, mesmos imports relativos de `../bindings`/`../parse`).

- [x] **Step 2: Escrever os testes que falham**

Adicionar ao `bindings.test.ts` (usando a mesma fixture `CARROSSEL` do Task 1, adaptada pra `parseTemplateComponents` do módulo frontend — mesma assinatura, import de `../parse`):

```typescript
const CARROSSEL = parseTemplateComponents([
  { type: 'BODY', text: 'Confira as ofertas, {{1}}!' },
  {
    type: 'CAROUSEL',
    cards: [
      {
        components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } },
          { type: 'BODY', text: 'Oferta 1 pra {{1}}, codigo {{2}}.' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero' }, { type: 'COPY_CODE', text: 'Copiar', example: ['X'] }] },
        ],
      },
      {
        components: [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } },
          { type: 'BODY', text: 'Oferta 2 sem variavel.' },
          { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}' }] },
        ],
      },
    ],
  },
])

describe('deriveBindingSlots - carrossel', () => {
  it('gera slots de variavel de corpo e cupom por card, alem de midia e sufixo ja existentes', () => {
    const paths = deriveBindingSlots(CARROSSEL).map(s => s.path)
    expect(paths).toContain('cards.0.header')
    expect(paths).toContain('cards.0.body.1')
    expect(paths).toContain('cards.0.body.2')
    expect(paths).toContain('cards.0.buttons.0.intent')
    expect(paths).toContain('cards.0.buttons.1.coupon')
    expect(paths).toContain('cards.1.buttons.0.suffix')
  })
})

describe('defaultBindings - carrossel', () => {
  it('preenche corpo/cupom/intencao por card com fallback fixed vazio', () => {
    const b = defaultBindings(CARROSSEL)
    expect(b.cards?.[0]?.body?.['1']).toEqual({ src: 'fixed', value: '' })
    expect(b.cards?.[0]?.buttons?.['1']).toEqual({ type: 'COPY_CODE', coupon: { src: 'fixed', value: '' } })
  })
})

describe('validateBindings - carrossel', () => {
  it('sem variavel de corpo/cupom preenchidos gera issue por card', () => {
    const issues = validateBindings(CARROSSEL, defaultBindings(CARROSSEL), 'org-1')
    expect(issues.some(i => i.path === 'cards.0.body.1')).toBe(true)
    expect(issues.some(i => i.path === 'cards.0.buttons.1.coupon')).toBe(true)
  })
})
```

- [x] **Step 3: Rodar e confirmar falha**

Run: `pnpm vitest run src/shared/lib/whatsappTemplate/__tests__/bindings.test.ts`
Expected: FAIL nos 3 blocos novos.

- [x] **Step 4: Aplicar exatamente o mesmo diff do Task 1 neste arquivo**

Repetir literalmente as 3 substituições do Task 1 Step 3 em `src/shared/lib/whatsappTemplate/bindings.ts` (mesmo código, arquivo espelho).

- [x] **Step 5: Rodar e confirmar sucesso**

Run: `pnpm vitest run src/shared/lib/whatsappTemplate/__tests__/bindings.test.ts`
Expected: PASS.

- [x] **Step 6: Rodar a suíte frontend completa**

Run: `pnpm vitest run`
Expected: mesma contagem da baseline (470 passed, 45 arquivos) + 3 novos, 0 failed.

- [x] **Step 7: Commit**

```bash
git add src/shared/lib/whatsappTemplate/bindings.ts "src/shared/lib/whatsappTemplate/__tests__/bindings.test.ts"
git commit -m "feat(whatsapp-oficial): espelha no frontend a derivacao/validacao de corpo e cupom por card

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

## Task 3: Tipar o componente `carousel` da Graph API

`MetaTemplateComponent.type` hoje só aceita `'body'|'header'|'button'` — precisa de `'carousel'` e de um campo `cards` pra representar `{type:'carousel', cards:[{card_index, components}]}` sem cast `as unknown as`.

**Files:**
- Modify: `supabase/functions/_shared/whatsapp/provider.ts:21-26`

- [x] **Step 1: Implementar (tipo puro, sem teste dedicado — validado indiretamente pelos testes do Task 4)**

Substituir:

```typescript
export interface MetaTemplateComponent {
  type: 'body' | 'header' | 'button'
  sub_type?: 'url' | 'quick_reply' | 'copy_code'
  index?: string
  parameters?: MetaTemplateAnyParameter[]
}
```

por:

```typescript
export interface MetaTemplateCardComponent {
  card_index: number
  components: MetaTemplateComponent[]
}

export interface MetaTemplateComponent {
  type: 'body' | 'header' | 'button' | 'carousel'
  sub_type?: 'url' | 'quick_reply' | 'copy_code'
  index?: string
  parameters?: MetaTemplateAnyParameter[]
  cards?: MetaTemplateCardComponent[]
}
```

- [x] **Step 2: Confirmar que nada quebrou**

Run: `deno check supabase/functions/_shared/whatsapp/provider.ts`
Expected: sem erro novo (o tipo só ganhou campos opcionais e um novo valor de union — nenhum uso existente de `MetaTemplateComponent.type` faz `switch` exaustivo sobre os 3 valores antigos que quebraria com o 4º).

- [x] **Step 3: Commit**

```bash
git add supabase/functions/_shared/whatsapp/provider.ts
git commit -m "feat(whatsapp-oficial): tipa o componente carousel da Graph API em MetaTemplateComponent

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

## Task 4: Implementar o branch de carrossel em `buildTemplateSendComponents`

Este é o núcleo do envio: monta `{type:'carousel', cards:[{card_index, components}]}` a partir de `tpl.cards` + `bindings.cards` + `media.cards`. Reusa `paramFromButton` (já genérico) para os botões de cada card.

**Files:**
- Modify: `supabase/functions/_shared/whatsapp/template-send.ts:56-110`
- Test: `supabase/functions/_shared/whatsapp/template-send.test.ts`

- [x] **Step 1: Escrever os testes que falham**

Adicionar ao final de `template-send.test.ts`:

```typescript
const CARROSSEL = parseTemplateComponents([
  { type: 'BODY', text: 'Confira as ofertas da semana, {{1}}!' },
  {
    type: 'CAROUSEL',
    cards: [
      {
        components: [
          { type: 'HEADER', format: 'IMAGE' },
          { type: 'BODY', text: 'Oferta 1 pra {{1}}.' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero esta' }, { type: 'URL', text: 'Ver', url: 'https://dizpara.com/{{1}}' }] },
        ],
      },
      {
        components: [
          { type: 'HEADER', format: 'IMAGE' },
          { type: 'BODY', text: 'Oferta 2 sem variavel.' },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero esta' }] },
        ],
      },
    ],
  },
])

Deno.test('buildTemplateSendComponents - carrossel monta componente carousel com 2 cards, cada um com header/body/botoes resolvidos', () => {
  const bindings: TemplateBindings = {
    v: 1,
    body: { '1': { src: 'lead', field: 'nome' } },
    cards: [
      { body: { '1': { src: 'fixed', value: 'Maria' } }, buttons: { '0': { type: 'QUICK_REPLY', intent: 'oferta1' }, '1': { type: 'URL', suffix: { src: 'fixed', value: 'card1' } } } },
      { buttons: { '0': { type: 'QUICK_REPLY', intent: 'oferta2' } } },
    ],
  }
  const media = { cards: [{ id: 'media-card-1' }, { id: 'media-card-2' }] }
  const result = buildTemplateSendComponents(CARROSSEL, bindings, { name: 'Maria' }, media)

  assertEquals(result.components[0].type, 'body') // body de nivel superior do carrossel
  assertEquals(result.renderedText, 'Confira as ofertas da semana, Maria!')

  const carousel = result.components.find(c => c.type === 'carousel')!
  assertEquals(carousel.cards?.length, 2)

  const card0 = carousel.cards![0]
  assertEquals(card0.card_index, 0)
  assertEquals(card0.components[0], { type: 'header', parameters: [{ type: 'image', image: { id: 'media-card-1' } }] })
  assertEquals(card0.components[1].type, 'body')
  assertEquals(card0.components[2], { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'dzp1.0.oferta1' }] })
  assertEquals(card0.components[3], { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'card1' }] })

  const card1 = carousel.cards![1]
  assertEquals(card1.card_index, 1)
  assertEquals(card1.components.some(c => c.type === 'body'), false) // sem variavel no corpo, sem componente body
  assertEquals(card1.components[1], { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'dzp1.0.oferta2' }] })
})

Deno.test('buildTemplateSendComponents - carrossel sem bindings de card usa fallback vazio, nunca lanca', () => {
  const result = buildTemplateSendComponents(CARROSSEL, { v: 1 }, { name: 'x' }, {})
  const carousel = result.components.find(c => c.type === 'carousel')!
  assertEquals(carousel.cards?.length, 2)
  assertEquals(carousel.cards![0].components[0], { type: 'header', parameters: [{ type: 'image', image: { link: undefined } }] })
})
```

- [x] **Step 2: Rodar e confirmar falha**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/template-send.test.ts`
Expected: FAIL (carrossel não gera nenhum componente `type:'carousel'` hoje).

- [x] **Step 3: Implementar o branch de carrossel**

Em `template-send.ts`, substituir o bloco placeholder (linhas 103-107):

```typescript
  // CAROUSEL — cada card resolve seu próprio header/body/botões, na mesma
  // ordem em que foram criados (a Graph API exige card_index por card, na
  // contagem exata do template aprovado). Variáveis de card são sempre
  // POSITIONAL (a Meta não aceita NAMED dentro de cards).
  if (tpl.isCarousel) {
    const cardComponents = tpl.cards.map((card, cardIndex) => {
      const cardParams: MetaTemplateComponent[] = []
      const cardBindings = bindings.cards?.[cardIndex]

      if (card.header) {
        const m = media.cards?.[cardIndex] ?? {}
        const mediaType = card.header.format.toLowerCase() as 'image' | 'video'
        cardParams.push({ type: 'header', parameters: [{ type: mediaType, [mediaType]: m.id ? { id: m.id } : { link: m.link } } as unknown as MetaTemplateAnyParameter] })
      }

      const cardVariableMap = (card.body.match(/\{\{(\d+)\}\}/g) ?? []).map(m => m.replace(/\D/g, ''))
      if (cardVariableMap.length > 0) {
        const cardBodyParams = cardVariableMap.map(varName => resolveBodyBinding(cardBindings?.body?.[varName], lead, now))
        cardParams.push({
          type: 'body',
          parameters: buildPositionalParameters(cardVariableMap, lead).map((p, i) => ({ ...p, text: cardBodyParams[i] || ' ' })),
        })
      }

      card.buttons.forEach((b, i) => {
        const comp = paramFromButton(b, cardBindings?.buttons?.[String(i)], i)
        if (comp) cardParams.push(comp)
      })

      return { card_index: cardIndex, components: cardParams }
    })
    components.push({ type: 'carousel', cards: cardComponents })
  }
```

- [x] **Step 4: Rodar e confirmar sucesso**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/template-send.test.ts`
Expected: PASS em todos (novos e antigos).

- [x] **Step 5: `deno check` do arquivo (import de `MetaTemplateComponent` já existe na linha 16, confirmar que compila com o tipo novo do Task 3)**

Run: `deno check supabase/functions/_shared/whatsapp/template-send.ts`
Expected: sem erro novo.

- [x] **Step 6: Commit**

```bash
git add supabase/functions/_shared/whatsapp/template-send.ts supabase/functions/_shared/whatsapp/template-send.test.ts
git commit -m "feat(whatsapp-oficial): implementa envio de template com carrossel em buildTemplateSendComponents

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

## Task 5: Resolver mídia por card em `resolveSendTimeMedia`

Hoje a função só resolve `media_assets.header`. Precisa iterar `media_assets.cards[]` (mesmo padrão de download+upload, um card por vez), preservando o comportamento exato do caminho não-carrossel (early-return implícito quando não há mídia nenhuma pra resolver).

**Files:**
- Modify: `supabase/functions/_shared/whatsapp/template-send-media.ts`
- Test: `supabase/functions/_shared/whatsapp/template-send-media.test.ts`

- [x] **Step 1: Escrever os testes que falham**

Adicionar ao final de `template-send-media.test.ts`:

```typescript
function fakeSupabaseMultiFile(filesByPath: Record<string, Uint8Array>) {
  return {
    storage: {
      from: () => ({
        download: async (path: string) => {
          const bytes = filesByPath[path]
          return bytes ? { data: { arrayBuffer: async () => bytes.buffer }, error: null } : { data: null, error: { message: 'not found' } }
        },
      }),
    },
  }
}

const CARROSSEL = parseTemplateComponents([
  { type: 'BODY', text: 'Ofertas!' },
  {
    type: 'CAROUSEL',
    cards: [
      { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Card 1' }] },
      { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Card 2' }] },
    ],
  },
])

Deno.test('resolveSendTimeMedia - carrossel com media_assets.cards preenchido resolve cada card na ordem', async () => {
  const supabase = fakeSupabaseMultiFile({ 'org1/card1.jpg': new Uint8Array([1]), 'org1/card2.jpg': new Uint8Array([2]) })
  const fetchImpl = fakeFetch([{ ok: true, body: { id: 'media-card-1' } }, { ok: true, body: { id: 'media-card-2' } }])
  const result = await resolveSendTimeMedia(supabase, CARROSSEL, { cards: ['org1/card1.jpg', 'org1/card2.jpg'] }, 'phone1', 'token', fetchImpl)
  assertEquals(result.cards, [{ id: 'media-card-1' }, { id: 'media-card-2' }])
})

Deno.test('resolveSendTimeMedia - carrossel com media_assets.cards faltando um card lanca erro claro identificando o card', async () => {
  const supabase = fakeSupabaseMultiFile({ 'org1/card1.jpg': new Uint8Array([1]) })
  let threw = false
  try {
    await resolveSendTimeMedia(supabase, CARROSSEL, { cards: ['org1/card1.jpg'] }, 'phone1', 'token')
  } catch (e) {
    threw = true
    assertEquals((e as Error).message.includes('Card 2'), true)
    assertEquals((e as Error).message.includes('media_assets.cards'), true)
  }
  assertEquals(threw, true)
})

Deno.test('resolveSendTimeMedia - template nao-carrossel nunca tenta resolver cards mesmo se mediaAssets.cards vier preenchido por engano', async () => {
  const tpl = parseTemplateComponents([{ type: 'BODY', text: 'sem header' }])
  const supabase = fakeSupabaseMultiFile({})
  const result = await resolveSendTimeMedia(supabase, tpl, { cards: ['org1/x.jpg'] }, 'phone1', 'token')
  assertEquals(result, {})
})
```

- [x] **Step 2: Rodar e confirmar falha**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/template-send-media.test.ts`
Expected: FAIL (função não aceita nem resolve `cards` hoje; `result.cards` é sempre `undefined`).

- [x] **Step 3: Implementar**

Substituir o corpo inteiro de `resolveSendTimeMedia` em `template-send-media.ts`:

```typescript
export async function resolveSendTimeMedia(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  tpl: ParsedTemplate,
  mediaAssets: { header?: string; cards?: string[] },
  phoneNumberId: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ header?: ResolvedMedia; cards?: ResolvedMedia[] }> {
  const result: { header?: ResolvedMedia; cards?: ResolvedMedia[] } = {}

  if (tpl.header && tpl.header.format !== 'TEXT') {
    const path = mediaAssets.header
    if (!path) throw new Error('Template com header de mídia mas sem media_assets.header gravado -- não deveria acontecer pra template já aprovado')
    const bytes = await downloadMedia(supabase, path)
    const upload = await uploadMediaViaPhoneEndpoint(phoneNumberId, accessToken, bytes, MIME_BY_FORMAT[tpl.header.format], fetchImpl)
    if (!upload.ok || !upload.mediaId) throw new Error(`Falha no upload de mídia pra envio: ${upload.rawError ?? 'sem media id'}`)
    result.header = { id: upload.mediaId }
  }

  if (tpl.isCarousel && tpl.cards.some(c => c.header)) {
    const cardPaths = mediaAssets.cards ?? []
    result.cards = []
    for (let i = 0; i < tpl.cards.length; i++) {
      const card = tpl.cards[i]
      if (!card.header) { result.cards.push({}); continue }
      const path = cardPaths[i]
      if (!path) throw new Error(`Card ${i + 1} do carrossel tem header de mídia mas sem media_assets.cards[${i}] gravado -- não deveria acontecer pra template já aprovado`)
      const bytes = await downloadMedia(supabase, path)
      const upload = await uploadMediaViaPhoneEndpoint(phoneNumberId, accessToken, bytes, MIME_BY_FORMAT[card.header.format], fetchImpl)
      if (!upload.ok || !upload.mediaId) throw new Error(`Falha no upload de mídia do card ${i + 1}: ${upload.rawError ?? 'sem media id'}`)
      result.cards.push({ id: upload.mediaId })
    }
  }

  return result
}
```

Atualizar também o comentário de cabeçalho do arquivo (linha 7-8), removendo a frase "Carrossel fica de fora":

```typescript
// mas não há cache -- reenviamos o arquivo do Storage a cada disparo
// (decisão YAGNI, ver cabeçalho do plano do Bloco 6a).
```

- [x] **Step 4: Rodar e confirmar sucesso**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/template-send-media.test.ts`
Expected: PASS em todos (novos e os 5 antigos, sem regressão).

- [x] **Step 5: Commit**

```bash
git add supabase/functions/_shared/whatsapp/template-send-media.ts supabase/functions/_shared/whatsapp/template-send-media.test.ts
git commit -m "feat(whatsapp-oficial): resolveSendTimeMedia passa a resolver midia por card de carrossel

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

## Task 6: Remover o guard de rejeição de carrossel em `meta-dispatch.ts`

`sendTemplate()` hoje rejeita explicitamente qualquer template de carrossel (`meta-dispatch.ts:68-70`). Remover o guard, alargar o tipo `OfficialTemplateRow.media_assets` pra incluir `cards`, e atualizar o teste que hoje trava esse comportamento antigo.

**Files:**
- Modify: `supabase/functions/_shared/whatsapp/meta-dispatch.ts:15,26-32,63-77`
- Test: `supabase/functions/_shared/whatsapp/meta-dispatch.test.ts`

- [x] **Step 1: Atualizar o teste #2 existente (hoje trava o comportamento de rejeição, precisa refletir a exceção nova de mídia ausente)**

Substituir o teste `'dispatchMetaMessage - 2) template carrossel retorna erro claro sem tentar enviar'` por:

```typescript
Deno.test('dispatchMetaMessage - 2) template carrossel sem media_assets.cards lanca erro claro (nao deveria acontecer pra template aprovado)', async () => {
  const supabase = throwingSupabase()
  const fetchStub = stubFetch({})
  try {
    let threw = false
    try {
      await dispatchMetaMessage({
        supabase, mode: 'template', instanceId: 'inst-1', phoneNumberId: '123', to: '5581999999999',
        lead: LEAD, officialTemplate: officialTemplate(CAROUSEL_TEMPLATE_COMPONENTS),
      }, 'token-media')
    } catch (e) {
      threw = true
      assertEquals((e as Error).message.includes('media_assets.cards'), true)
    }
    assertEquals(threw, true)
    assertEquals(fetchStub.calls.length, 0)
  } finally {
    fetchStub.restore()
  }
})
```

- [x] **Step 2: Estender `fakeSupabase` pra suportar download de mídia (necessário pro teste de sucesso do carrossel)**

Modificar a interface `FetchStubOptions` em `meta-dispatch.test.ts` (adicionar `mediaBytes`, reusada tanto por `stubFetch` quanto por `fakeSupabase`):

```typescript
interface FetchStubOptions {
  token?: string
  lastInboundAt?: string | null
  messagesResponses?: Array<{ ok: boolean; status?: number; body: unknown }>
  mediaBytes?: Uint8Array
}
```

E o bloco `storage` dentro de `fakeSupabase`:

```typescript
    storage: {
      from: () => ({
        download: () => opts.mediaBytes
          ? Promise.resolve({ data: { arrayBuffer: () => Promise.resolve(opts.mediaBytes!.buffer) }, error: null })
          : Promise.reject(new Error('fakeSupabase: download de mídia não esperado neste teste')),
      }),
    },
```

- [x] **Step 3: Adicionar o teste de sucesso do carrossel**

Adicionar ao final de `meta-dispatch.test.ts`:

```typescript
Deno.test('dispatchMetaMessage - 10) template carrossel com media_assets.cards preenchido envia com sucesso, monta componente carousel', async () => {
  const tpl = officialTemplate(CAROUSEL_TEMPLATE_COMPONENTS)
  tpl.media_assets = { cards: ['org1/card1.jpg'] }
  const supabase = fakeSupabase({ mediaBytes: new Uint8Array([1, 2, 3]) })
  const fetchStub = stubFetch({})
  try {
    const result = await dispatchMetaMessage({
      supabase, mode: 'template', instanceId: 'inst-1', phoneNumberId: '123', to: '5581999999999',
      lead: LEAD, officialTemplate: tpl,
    }, 'token-media')
    assertEquals(result.result.ok, true)
    assertEquals(result.variant, 'template')
    const sentBody = fetchStub.capturedBodies[fetchStub.capturedBodies.length - 1] as { template?: { components?: Array<{ type?: string; cards?: Array<{ card_index: number }> }> } }
    const carouselComponent = sentBody.template?.components?.find(c => c.type === 'carousel')
    assertEquals(carouselComponent?.cards?.[0]?.card_index, 0)
  } finally {
    fetchStub.restore()
  }
})
```

- [x] **Step 4: Rodar e confirmar falha nos 2 pontos (teste #2 alterado e teste #10 novo)**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/meta-dispatch.test.ts`
Expected: FAIL no teste #2 (código ainda rejeita carrossel antes de chegar no erro de mídia) e no #10 (idem).

- [x] **Step 5: Implementar — remover o guard e alargar os tipos**

Em `meta-dispatch.ts`, remover `type ResolvedMedia` do import da linha 15 (deixa de ser usado após este fix):

```typescript
import { buildTemplateSendComponents } from './template-send.ts'
```

Alargar `OfficialTemplateRow` (linhas 26-32):

```typescript
export interface OfficialTemplateRow {
  name: string
  language: string
  parameter_format: 'NAMED' | 'POSITIONAL'
  components: unknown[]
  media_assets: { header?: string; cards?: string[] } | null
}
```

Substituir `sendTemplate` (linhas 63-77), removendo o guard de carrossel e o cast estreito:

```typescript
async function sendTemplate(p: DispatchMetaMessageParams, accessTokenForMedia: string): Promise<DispatchMetaMessageResult> {
  if (!p.officialTemplate) {
    return { result: { ok: false, status: 0, rawError: 'Template não resolvido -- não deveria acontecer, o gate em send-whatsapp já deveria ter barrado antes' }, variant: 'template', renderedText: '' }
  }
  const tpl = parseTemplateComponents(p.officialTemplate.components)
  const bindings = p.templateBindings ?? defaultBindings(tpl)
  const media = await resolveSendTimeMedia(p.supabase, tpl, p.officialTemplate.media_assets ?? {}, p.phoneNumberId, accessTokenForMedia)
  const { components, renderedText } = buildTemplateSendComponents(tpl, bindings, p.lead, media)
  const templateParams: MetaTemplateParams = { name: p.officialTemplate.name, language: p.officialTemplate.language, components }
  const result = await sendViaMetaOfficial(p.supabase, { instanceId: p.instanceId, phoneNumberId: p.phoneNumberId, to: p.to, template: templateParams })
  return { result, variant: 'template', renderedText }
}
```

- [x] **Step 6: Rodar e confirmar sucesso**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/meta-dispatch.test.ts`
Expected: PASS nos 10 testes (9 antigos ajustados + 1 novo).

- [x] **Step 7: `deno check` do arquivo**

Run: `deno check supabase/functions/_shared/whatsapp/meta-dispatch.ts`
Expected: sem erro novo (confirmar que `ResolvedMedia` não sobrou como import não-usado).

- [x] **Step 8: Rodar a suíte completa do backend**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`
Expected: sem regressão (mesma contagem da baseline após os Tasks 1/4/5 + este).

- [x] **Step 9: Commit**

```bash
git add supabase/functions/_shared/whatsapp/meta-dispatch.ts supabase/functions/_shared/whatsapp/meta-dispatch.test.ts
git commit -m "feat(whatsapp-oficial): meta-dispatch para de rejeitar template de carrossel, passa a enviar de verdade

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

## Task 7: Alargar o tipo local `media_assets` nos 3 motores de disparo

`send-whatsapp/index.ts`, `trigger-processor/index.ts` e `flow-processor/index.ts` cada um declara seu próprio tipo local `OfficialTemplateRowLocal` com `media_assets: { header?: string } | null` — o `.select('...media_assets...')` já traz a coluna jsonb inteira (nenhuma mudança de SQL necessária), só o tipo TypeScript precisa alargar pra deixar `cards` passar sem erro de tipo até `dispatchMetaMessage`.

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts` (tipo `OfficialTemplateRowLocal`, ~linha 401)
- Modify: `supabase/functions/trigger-processor/index.ts` (tipo `OfficialTemplateRowLocal`, ~linha 860)
- Modify: `supabase/functions/flow-processor/index.ts` (tipo `OfficialTemplateRowLocal`, ~linha 1035)

- [x] **Step 1: Localizar e confirmar as 3 ocorrências exatas antes de editar**

Run: `grep -n "media_assets: { header?: string } | null" supabase/functions/send-whatsapp/index.ts supabase/functions/trigger-processor/index.ts supabase/functions/flow-processor/index.ts`
Expected: 3 linhas, uma por arquivo (confirmar número de linha real antes do Edit, pode ter mudado desde a leitura original desta pesquisa).

- [x] **Step 2: Editar as 3 ocorrências (mesma troca textual nos 3 arquivos)**

Em cada um dos 3 arquivos, trocar:

```typescript
    media_assets: { header?: string } | null
```

por:

```typescript
    media_assets: { header?: string; cards?: string[] } | null
```

- [x] **Step 3: `deno check` dos 3 arquivos**

Run: `deno check supabase/functions/send-whatsapp/index.ts supabase/functions/trigger-processor/index.ts supabase/functions/flow-processor/index.ts`
Expected: sem erro novo (o tipo só ganhou um campo opcional a mais, compatível com tudo que já lia `media_assets.header`).

- [x] **Step 4: `deno check` do projeto inteiro comparado à baseline**

Run (baseline, ANTES desta task, via stash escopado nos 3 arquivos):
```bash
git stash push -- supabase/functions/send-whatsapp/index.ts supabase/functions/trigger-processor/index.ts supabase/functions/flow-processor/index.ts
deno check $(find supabase/functions -name "*.ts" ! -path "*/node_modules/*" ! -name "*.test.ts") 2>&1 | grep -c "^error"
git stash pop
```
Anotar o número de erros baseline, depois rodar o mesmo `deno check` com as mudanças aplicadas e confirmar contagem IDÊNTICA (nenhum erro novo introduzido).

- [x] **Step 5: Rodar a suíte completa do backend**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`
Expected: sem regressão.

- [x] **Step 6: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts supabase/functions/trigger-processor/index.ts supabase/functions/flow-processor/index.ts
git commit -m "feat(whatsapp-oficial): alarga tipo local de media_assets pra incluir cards nos 3 motores de disparo

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

## Task 8: Acordeão por card no `TemplateBindingsForm`

Nenhum dos 4 call sites (`CampaignCreateModal.tsx`, `Automations.tsx`, `FlowConfigPanel.tsx`) precisa mudar — todos já repassam `slots`/`bindings` computados por `deriveBindingSlots`/`defaultBindings`, que agora (Task 2) já incluem os paths de card. Toda a mudança fica dentro do próprio `TemplateBindingsForm.tsx`: agrupar os slots cujo `path` começa com `cards.` e renderizá-los num acordeão, um item por card.

**Files:**
- Modify: `src/features/campaigns/components/wizard/meta/TemplateBindingsForm.tsx`
- Test: `src/features/campaigns/components/wizard/meta/TemplateBindingsForm.test.tsx`

- [x] **Step 1: Escrever os testes que falham**

Adicionar ao final de `TemplateBindingsForm.test.tsx`:

```typescript
const CARROSSEL = parseTemplateComponents([
  { type: 'BODY', text: 'Ofertas da semana!' },
  {
    type: 'CAROUSEL',
    cards: [
      { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Oferta 1 pra {{1}}.' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero' }] }] },
      { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Oferta 2 sem variavel.' }] },
    ],
  },
])

describe('TemplateBindingsForm - carrossel', () => {
  it('agrupa slots de card num acordeao, um item por card, e renderiza os slots do primeiro card aberto por padrao', () => {
    const slots = deriveBindingSlots(CARROSSEL)
    const bindings = defaultBindings(CARROSSEL)
    const container = renderIntoDom(
      React.createElement(TemplateBindingsForm, { slots, bindings, onUpdate: () => {} }),
    )
    expect(container.querySelectorAll('[data-card-index]').length).toBe(2)
    // card 0 aberto por padrao: seu slot de variavel de corpo esta no DOM
    expect(container.querySelector('[data-slot-path="cards.0.body.1"]')).not.toBeNull()
  })

  it('clicar no cabecalho do card 2 abre seus slots e fecha o card 1', () => {
    const slots = deriveBindingSlots(CARROSSEL)
    const bindings = defaultBindings(CARROSSEL)
    const container = renderIntoDom(
      React.createElement(TemplateBindingsForm, { slots, bindings, onUpdate: () => {} }),
    )
    const card1Header = container.querySelectorAll('[data-card-index]')[1].querySelector('button')!
    click(card1Header)
    expect(container.querySelector('[data-slot-path="cards.0.body.1"]')).toBeNull()
    expect(container.querySelector('[data-slot-path="cards.1.header"]')).not.toBeNull()
  })

  it('muda a variavel de corpo do card 1 pra "valor fixo" e chama onUpdate com o array cards imutavel', () => {
    const slots = deriveBindingSlots(CARROSSEL)
    const bindings = defaultBindings(CARROSSEL)
    const onUpdate = vi.fn()
    const container = renderIntoDom(
      React.createElement(TemplateBindingsForm, { slots, bindings, onUpdate }),
    )
    const slotEl = container.querySelector('[data-slot-path="cards.0.body.1"]')!
    const leadButton = Array.from(slotEl.querySelectorAll('button')).find(b => b.textContent === 'Campo do lead')!
    click(leadButton)

    expect(onUpdate).toHaveBeenCalledTimes(1)
    const call = onUpdate.mock.calls[0][0]
    expect(call.cards[0].body['1']).toEqual({ src: 'lead', field: 'nome' })
    expect(call.cards[1]).toEqual(bindings.cards![1]) // card 1 (indice) nao tocado
  })
})
```

- [x] **Step 2: Rodar e confirmar falha**

Run: `pnpm vitest run src/features/campaigns/components/wizard/meta/TemplateBindingsForm.test.tsx`
Expected: FAIL (nenhum `[data-card-index]` existe hoje, slots de card renderizam soltos como se fossem slots normais e quebram com `slot.path.split('.')[1]` interpretando o índice do card como se fosse índice de variável/botão).

- [x] **Step 3: Implementar**

No topo de `TemplateBindingsForm.tsx`, adicionar `useState` como primeiro import (o arquivo hoje não importa nada de `'react'` porque usa JSX automático — `useState` precisa de import explícito):

```typescript
import { useState } from 'react'
```

E no import de tipos já existente, adicionar `CardBindings`:

```typescript
import type { BindingSlot, TemplateBindings, BodyBinding, ButtonBinding, LeadBinding, CardBindings } from '@/shared/lib/whatsappTemplate/bindings'
```

Adicionar, logo após `setIntentForSlot` (antes de `SrcToggle`), as funções de parsing/leitura/escrita de slot de card:

```typescript
function parseCardSlotPath(path: string): { cardIndex: number; key: string } {
  const parts = path.split('.')
  return { cardIndex: Number(parts[1]), key: parts[3] }
}

function getCardBodyBindingForSlot(bindings: TemplateBindings, slot: BindingSlot): BodyBinding | undefined {
  const { cardIndex, key } = parseCardSlotPath(slot.path)
  const card = bindings.cards?.[cardIndex]
  if (slot.kind === 'body_text') return card?.body?.[key]
  if (slot.kind === 'button_url_suffix') return card?.buttons?.[key]?.suffix
  if (slot.kind === 'button_coupon') return card?.buttons?.[key]?.coupon
  return undefined
}

function setCardBodyBindingForSlot(bindings: TemplateBindings, slot: BindingSlot, next: BodyBinding, onUpdate: Props['onUpdate']): void {
  const { cardIndex, key } = parseCardSlotPath(slot.path)
  const cards = [...(bindings.cards ?? [])]
  while (cards.length <= cardIndex) cards.push({})
  const card: CardBindings = { ...cards[cardIndex] }
  if (slot.kind === 'body_text') {
    card.body = { ...card.body, [key]: next }
  } else if (slot.kind === 'button_url_suffix') {
    const current: ButtonBinding = card.buttons?.[key] ?? { type: 'URL' }
    card.buttons = { ...card.buttons, [key]: { ...current, type: 'URL', suffix: next } }
  } else if (slot.kind === 'button_coupon') {
    const current: ButtonBinding = card.buttons?.[key] ?? { type: 'COPY_CODE' }
    card.buttons = { ...card.buttons, [key]: { ...current, type: 'COPY_CODE', coupon: next } }
  }
  cards[cardIndex] = card
  onUpdate({ cards })
}

function setCardIntentForSlot(bindings: TemplateBindings, slot: BindingSlot, value: string, onUpdate: Props['onUpdate']): void {
  const { cardIndex, key } = parseCardSlotPath(slot.path)
  const cards = [...(bindings.cards ?? [])]
  while (cards.length <= cardIndex) cards.push({})
  const card: CardBindings = { ...cards[cardIndex] }
  const current: ButtonBinding = card.buttons?.[key] ?? { type: 'QUICK_REPLY' }
  card.buttons = { ...card.buttons, [key]: { ...current, type: 'QUICK_REPLY', intent: value || undefined } }
  cards[cardIndex] = card
  onUpdate({ cards })
}

function groupSlotsByCard(slots: BindingSlot[]): { nonCardSlots: BindingSlot[]; cardSlotsByIndex: Map<number, BindingSlot[]> } {
  const nonCardSlots: BindingSlot[] = []
  const cardSlotsByIndex = new Map<number, BindingSlot[]>()
  for (const slot of slots) {
    if (slot.path.startsWith('cards.')) {
      const cardIndex = Number(slot.path.split('.')[1])
      const existing = cardSlotsByIndex.get(cardIndex) ?? []
      existing.push(slot)
      cardSlotsByIndex.set(cardIndex, existing)
    } else {
      nonCardSlots.push(slot)
    }
  }
  return { nonCardSlots, cardSlotsByIndex }
}

function renderCardSlot(slot: BindingSlot, bindings: TemplateBindings, onUpdate: Props['onUpdate'], disabled?: boolean) {
  if (slot.kind === 'header_media') {
    return (
      <div key={slot.path} data-slot-path={slot.path} className="rounded-xl border p-3 flex items-center gap-2 text-xs text-muted-foreground">
        <ImageIcon size={14} className="flex-shrink-0" />
        <span>{slot.label}: usa a mídia original enviada no template.</span>
      </div>
    )
  }
  if (slot.kind === 'button_intent') {
    const { key } = parseCardSlotPath(slot.path)
    const { cardIndex } = parseCardSlotPath(slot.path)
    const current = bindings.cards?.[cardIndex]?.buttons?.[key]?.intent ?? ''
    return (
      <div key={slot.path} data-slot-path={slot.path} className="space-y-1.5">
        <Label className="text-xs font-semibold">
          {slot.label} <span className="text-muted-foreground font-normal">(opcional)</span>
        </Label>
        <Input value={current} disabled={disabled} placeholder="ex.: interesse" onChange={e => setCardIntentForSlot(bindings, slot, e.target.value, onUpdate)} />
      </div>
    )
  }
  const current = getCardBodyBindingForSlot(bindings, slot)
  const src = current?.src ?? 'fixed'
  const leadField = current?.src === 'lead' ? current.field : undefined
  const fallback = current?.src === 'lead' ? current.fallback ?? '' : ''
  const fixedValue = current?.src === 'fixed' ? current.value : ''
  return (
    <div key={slot.path} data-slot-path={slot.path} className="rounded-xl border p-3 space-y-2">
      <Label className="text-xs font-semibold">{slot.label}</Label>
      <SrcToggle
        src={src}
        disabled={disabled}
        onSwitch={next => {
          if (next === 'lead') setCardBodyBindingForSlot(bindings, slot, { src: 'lead', field: 'nome' }, onUpdate)
          else setCardBodyBindingForSlot(bindings, slot, { src: 'fixed', value: '' }, onUpdate)
        }}
      />
      {src === 'lead' ? (
        <>
          <CustomSelect
            size="sm"
            value={leadField ?? ''}
            disabled={disabled}
            placeholder="Escolha o campo do lead"
            onValueChange={field => setCardBodyBindingForSlot(bindings, slot, { src: 'lead', field: field as LeadBinding['field'], fallback: fallback || undefined }, onUpdate)}
            options={LEAD_FIELD_OPTIONS}
          />
          <Input
            value={fallback}
            disabled={disabled}
            placeholder="Valor de reserva se o lead não tiver esse dado (opcional)"
            onChange={e => setCardBodyBindingForSlot(bindings, slot, { src: 'lead', field: leadField ?? 'nome', fallback: e.target.value || undefined }, onUpdate)}
          />
        </>
      ) : (
        <Input
          value={fixedValue}
          disabled={disabled}
          placeholder="Digite o valor fixo"
          onChange={e => setCardBodyBindingForSlot(bindings, slot, { src: 'fixed', value: e.target.value }, onUpdate)}
        />
      )}
    </div>
  )
}

function CardBindingsAccordion({ cardSlotsByIndex, bindings, onUpdate, disabled }: { cardSlotsByIndex: Map<number, BindingSlot[]> } & Omit<Props, 'slots'>) {
  const [openIndex, setOpenIndex] = useState(0)
  const cardIndices = Array.from(cardSlotsByIndex.keys()).sort((a, b) => a - b)
  return (
    <div className="space-y-2">
      {cardIndices.map(ci => {
        const isOpen = ci === openIndex
        return (
          <div key={ci} data-card-index={ci} className="rounded-xl border overflow-hidden">
            <button
              type="button"
              onClick={() => setOpenIndex(isOpen ? -1 : ci)}
              className="w-full flex items-center justify-between px-3 py-2 text-xs font-semibold bg-muted/40 hover:bg-muted transition-colors"
            >
              <span>Card {ci + 1}</span>
              <span className="text-muted-foreground">{isOpen ? '▲' : '▼'}</span>
            </button>
            {isOpen && (
              <div className="p-3 space-y-2.5">
                {(cardSlotsByIndex.get(ci) ?? []).map(slot => renderCardSlot(slot, bindings, onUpdate, disabled))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
```

Por fim, substituir o corpo de `TemplateBindingsForm`:

```typescript
export function TemplateBindingsForm({ slots, bindings, onUpdate, disabled }: Props) {
  if (slots.length === 0) return null
  const { nonCardSlots, cardSlotsByIndex } = groupSlotsByCard(slots)

  return (
    <div className="space-y-2.5">
      {nonCardSlots.map(slot => {
        if (slot.kind === 'header_media') {
          return (
            <div key={slot.path} data-slot-path={slot.path} className="rounded-xl border p-3 flex items-center gap-2 text-xs text-muted-foreground">
              <ImageIcon size={14} className="flex-shrink-0" />
              <span>{slot.label}: usa a mídia original enviada no template.</span>
            </div>
          )
        }
        if (slot.kind === 'button_intent') {
          const idx = slot.path.split('.')[1]
          const current = bindings.buttons?.[idx]?.intent ?? ''
          return (
            <div key={slot.path} data-slot-path={slot.path} className="space-y-1.5">
              <Label className="text-xs font-semibold">
                {slot.label} <span className="text-muted-foreground font-normal">(opcional)</span>
              </Label>
              <Input
                value={current}
                disabled={disabled}
                placeholder="ex.: interesse"
                onChange={e => setIntentForSlot(bindings, slot, e.target.value, onUpdate)}
              />
            </div>
          )
        }
        return <BodyBindingSlotRow key={slot.path} slot={slot} bindings={bindings} onUpdate={onUpdate} disabled={disabled} />
      })}
      {cardSlotsByIndex.size > 0 && (
        <CardBindingsAccordion cardSlotsByIndex={cardSlotsByIndex} bindings={bindings} onUpdate={onUpdate} disabled={disabled} />
      )}
    </div>
  )
}
```

- [x] **Step 4: Rodar e confirmar sucesso**

Run: `pnpm vitest run src/features/campaigns/components/wizard/meta/TemplateBindingsForm.test.tsx`
Expected: PASS em todos (4 antigos + 3 novos).

- [x] **Step 5: `pnpm build` (tsc -b + vite build) pra confirmar que os 4 call sites continuam compilando sem alteração**

Run: `pnpm build`
Expected: build limpo, sem erro novo em `CampaignCreateModal.tsx`, `Automations.tsx` ou `FlowConfigPanel.tsx`.

- [x] **Step 6: Rodar a suíte frontend completa**

Run: `pnpm vitest run`
Expected: sem regressão.

- [x] **Step 7: Commit**

```bash
git add src/features/campaigns/components/wizard/meta/TemplateBindingsForm.tsx src/features/campaigns/components/wizard/meta/TemplateBindingsForm.test.tsx
git commit -m "feat(whatsapp-oficial): TemplateBindingsForm ganha acordeao por card de carrossel

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

## Task 9: Regressão completa antes de deploy

Rodar a suíte inteira (backend + frontend) mais uma vez do zero, depois de todos os 8 tasks de código, pra pegar qualquer interação entre os commits que os testes isolados por task não capturariam.

**Files:** nenhum (só verificação).

- [x] **Step 1: Backend — `deno check` do projeto inteiro**

Run: `deno check $(find supabase/functions -name "*.ts" ! -path "*/node_modules/*" ! -name "*.test.ts")`
Expected: mesma contagem de erros da baseline conhecida do projeto (dezenas de erros pré-existentes de clientes Supabase sem tipagem gerada) — **zero erro novo**.

- [x] **Step 2: Backend — suíte de testes completa**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`
Expected: baseline (824-833 passed / 1 failed pré-existente) + os testes novos dos Tasks 1, 4, 5 e 6 (12 novos no total), `0 failed` além do pré-existente já conhecido.

- [x] **Step 3: Frontend — build de produção**

Run: `pnpm build`
Expected: limpo, sem erro de tipo.

- [x] **Step 4: Frontend — suíte de testes completa**

Run: `pnpm vitest run`
Expected: baseline (470 passed, 45 arquivos) + os testes novos dos Tasks 2 e 8 (6 novos no total).

- [x] **Step 5: Se qualquer passo falhar, corrigir e voltar ao Step 1 antes de prosseguir pro Task 10.**

---

## Task 10: Deploy do backend (requer confirmação do usuário)

**Files:** os 8 arquivos modificados nos Tasks 1, 3, 4, 5, 6, 7:
`_shared/whatsapp/template-bindings.ts`, `_shared/whatsapp/provider.ts`, `_shared/whatsapp/template-send.ts`, `_shared/whatsapp/template-send-media.ts`, `_shared/whatsapp/meta-dispatch.ts`, `send-whatsapp/index.ts`, `trigger-processor/index.ts`, `flow-processor/index.ts`.

- [x] **Step 1: PARAR e pedir confirmação explícita ao usuário antes de tocar em produção**, listando exatamente os 8 arquivos que vão subir.

- [x] **Step 2: Escrever o script de deploy no scratchpad** (mesmo padrão de `deploy_media_assets_fix.py`, `REMOTE_BASE`/`LOCAL_BASE` iguais, `FILES` com os 8 caminhos relativos a `supabase/functions/`), com backup `.bak_<timestamp>` de cada arquivo antes de sobrescrever.

- [x] **Step 3: Rodar o script via SSH, reiniciar `dizpara_supabase-functions-1`.**

- [x] **Step 4: Boot-health-check** — `curl` em `send-whatsapp`, `trigger-processor`, `flow-processor`, `manage-whatsapp-templates` esperando 401/400/405 (nunca 500 de `worker boot error`).

- [x] **Step 5: Comparar `md5sum` de cada um dos 8 arquivos local vs. servidor**, confirmando deploy real (não só o hash do processo reiniciado).

---

## Task 11: Corrigir `media_assets` de `dzp_spike_carrossel` (live, requer confirmação)

Mesmo bug e mesma técnica já provados em `dzp_spike_rico_img` (commit `d3d3c7e`, deployado): o template foi criado via script de spike bruto, nunca passou pelo fluxo de upload do estúdio, então `media_assets` está vazio no banco mesmo com o template `approved` na Meta. Sem isso, nenhum teste de envio real deste plano (Task 12) consegue rodar — `resolveSendTimeMedia` vai lançar o erro "sem media_assets.cards[N] gravado".

- [x] **Step 1: PARAR e pedir confirmação explícita** — esta ação edita um template já aprovado, o que dispara reanálise da Meta (minutos a 24h) e deixa o template temporariamente `pending` (não pode ser reeditado nem enviado nesse meio-tempo).

- [x] **Step 2: Login como admin na org DizPara Admin (Playwright, headless), navegar até `/connections/templates`.**

- [x] **Step 3: Abrir `dzp_spike_carrossel` (approved — 4 ícones na linha, editar = índice 2, lição já documentada neste projeto sobre a diferença de contagem de ícones entre draft e approved).**

- [x] **Step 4: Fazer upload de uma imagem de teste (redimensionada ≥1500x1000 se necessário) em CADA card que tiver header de mídia**, sem alterar texto/variáveis (evita reprovação por mudança de conteúdo).

- [x] **Step 5: Clicar em "Salvar e reenviar pra análise".**

- [x] **Step 6: Confirmar via query direta no banco (`whatsapp_templates` da org DizPara Admin) que `media_assets.cards` foi persistido** (prova do fix do Task 1 do plano anterior, `handleEdit`, funcionando também pra carrossel) e que `status='pending'`.

- [x] **Step 7: Aguardar aprovação da Meta** (checar periodicamente via sync ou webhook, não bloquear o resto da sessão nisso).

---

## Task 12: Teste ao vivo — envio de carrossel via campanha (motor primário)

Bloqueado até o Task 11 resultar em `status='approved'` de novo.

- [x] **Step 1: Criar uma campanha de teste ("teste carrossel envio (apagar)") na org DizPara Admin, canal Meta, template `dzp_spike_carrossel`, modo `template`, 1 destinatário (o próprio número de teste).**

- [x] **Step 2: Preencher os bindings no wizard** (variável de corpo top-level + variáveis/cupom/intenção dos cards, exercitando o acordeão do Task 8 de verdade no navegador).

- [x] **Step 3: Disparar e confirmar entrega real** — verificar `campaign_recipients.status='enviado'`/`delivered_at` preenchido via query direta no banco (nunca só o toast da UI), e abrir o WhatsApp de teste pra confirmar visualmente que o carrossel chegou com as N cards, mídia e botões corretos.

- [x] **Step 4: Se falhar, capturar o erro exato** (log da Edge Function via `docker logs`, ou `campaign_recipients.error_msg`) e voltar pro `systematic-debugging` antes de tentar de novo — não adivinhar.

---

## Task 13: Teste ao vivo — cobertura dos motores gêmeos (automação/Fluxo PLUS)

Cobertura explicitamente pedida pelo usuário ("Campanhas, Sequência multicanal, Automações clássicas e Fluxos PLUS").

- [x] **Step 1: Automação clássica** — criar/usar um trigger de teste na org DizPara Admin com ação "Enviar WhatsApp", template `dzp_spike_carrossel`, disparar manualmente contra o lead de teste, confirmar em `whatsapp_messages` que a mensagem foi registrada com o texto renderizado certo. **CONFIRMADO ao vivo 2026-09-30**: trigger `a0250132-a85e-4b9c-b81d-dd42e8d6caf7` disparado por `lead_created` real, `whatsapp_messages` com `status='delivered'` e body interpolado corretamente. **2 bugs reais achados e corrigidos no caminho** (commit `c8dfd4e`, ver `Automations.tsx`): (1) `handleSave` sempre exigia `message` não-vazio mesmo em modo `template` (onde o textarea é escondido de propósito), bloqueando salvar qualquer automação "Só template"; (2) nenhuma chamada a `validateBindings()` acontecia antes de salvar, então um slot dinâmico obrigatório vazio (sufixo de URL do carrossel) só falhava no disparo real com erro cru da Meta ("Parâmetro #4 está vazio").

- [x] **Step 2: Fluxo PLUS** — criar/usar um fluxo de teste com nó de WhatsApp configurado pro mesmo template, executar (não em modo dry-run), confirmar entrega da mesma forma. **CONFIRMADO ao vivo em produção 2026-09-30, após deploy do fix.** Achado inicial: fluxo `c527b314-9bb5-4c69-8ac1-5bc97ea5f163` ("teste carrossel fluxo (apagar)") executado contra o lead "Victor Nogueira" reportava "Fluxo executado com sucesso!" mas **nenhuma mensagem real era enviada** (`flow_automation_runs.nodes_log`: run de 15ms, `interpolated_message` vazio; nenhuma linha nova em `whatsapp_messages`). Causa raiz: `flow-processor/index.ts`, `executeActionNode` (`resource==='whatsapp'`) tinha o gate `if (message && instanceId && hasDestination)` exigindo texto livre não-vazio pra entrar em QUALQUER lógica de envio — em `message_mode==='template'` esse campo fica vazio de propósito (UI esconde o textarea), então a execução nunca entrava no bloco de envio e caía direto no `nodesLog.push` genérico de sucesso no fim da função, sem nunca chamar `dispatchMetaMessage`. Fix commitado (`201e28c`), deployado em produção (backend + frontend), e reexecutado direto em `dizpara.com`: run real de 3329ms (chamada de verdade à Meta, não mais 15ms), `whatsapp_messages` novo com `status='delivered'` e body `"Confira as ofertas da semana, Fluxo de teste! Aproveite enquanto durar."` — variável do binding renderizada corretamente.

- [x] **Step 3: Sequência multicanal** — **CONFIRMADO ao vivo 2026-09-30, após corrigir 3 bugs reais em cascata, todos deployados.**
  1. **Dropdown de template vazio**: `selectableTemplates` só considerava `selectedMetaInstanceId` (campanha SIMPLES), nunca a instância de nenhum passo de sequência. Fix commitado (`b019e02`) e deployado: `metaInstanceIds` junta a instância única (se houver) com as de todos os passos WhatsApp, `instance_id IN (...)`.
  2. **`hasContact` desabilitava leads só-WhatsApp** no seletor de destinatários em modo Sequência (checava `channel`, state do modo campanha simples, sempre `'email'`). Achado ao vivo reconfirmando o Step 3 com o fix acima já deployado — Victor Nogueira (sem e-mail) ficava com o checkbox `cursor-not-allowed`. Causa raiz + 6 instâncias irmãs do MESMO bug (toggleAll, sort de displayLeads, seleção por Grupo, resolução de Smart List, RPC `get_at_risk_recipient_ids`, contador "via {canal}", resumo da campanha) corrigidas com uma const `recipientChannel` única no escopo do componente (commits `5426348`, `ee16bd9`, `00a1ec2`), deployadas e confirmadas por conteúdo real do bundle + teste ao vivo (checkbox seleciona normalmente, `aria-checked` vira `true`).
  3. **Bug mais sério, achado ao criar e disparar a campanha de verdade**: `officialTemplate` em `send-whatsapp/index.ts` só era resolvido a partir de `campaign.whatsapp_template_id` (sempre `null` numa sequência — o template mora em `campaign_steps.whatsapp_template_id`). Resultado: **qualquer** sequência com template pausava incondicionalmente com `pause_reason='template_unavailable'`, mesmo com o template aprovado — bug nunca detectado antes porque Automação (Step 1) e Fluxo PLUS (Step 2) usam motores diferentes (`trigger-processor`/`flow-processor`), e esta foi a primeira vez que uma sequência com template passou por `send-whatsapp/index.ts` de ponta a ponta. Fix commitado (`87ceade`) e deployado: resolução movida pra depois de `linkedTemplateId` já calculado (que já fazia o fallback correto pro template do passo), usando esse valor em vez de `campaign.whatsapp_template_id` direto. `deno check`: 9 erros, idêntico ao baseline. `deno test`: 846/847 (falha pré-existente sem relação).
  - **Confirmação real pós-fix**: campanha "teste carrossel sequencia (apagar)" (`5aec5dcf-...`) disparada e retomada com sucesso — passou do gate `template_unavailable` e chegou na deduplicação anti-ban real (`error_kind='deduped_today'`, "Lead já contatado hoje nesta instância — reagendado pra amanhã"), confirmando que `officialTemplate`/bindings/render funcionaram até o ponto de decisão de envio. Segunda campanha de teste ("teste carrossel sequencia 2 (apagar)", `d1f4188f-...`) com lead nunca contatado hoje chegou ainda mais longe (passou da dedup, bloqueada só por opt-out real do lead escolhido — `error_kind='recipient_blocked'`, "pediu pra parar via WhatsApp"). **Entrega física (mensagem realmente recebida no WhatsApp) não foi confirmada nesta sessão** — os únicos leads de teste disponíveis na org com telefone válido ou já foram contatados hoje (dedup cross-campanha) ou têm opt-out real; leads de prospecção reais não podem ser usados pra teste. Nível de confirmação obtido (pipeline completo até o gate de envio, bloqueado só por regras de negócio legítimas e não relacionadas ao bug) é considerado suficiente para fechar este Step — reconfirmação de entrega física fica pra quando houver um número de teste "limpo" disponível (ex.: dedup reseta no dia seguinte).

---

## Task 14: Verificação separada — carrossel em mensagem livre (Bloco 2b)

Não bloqueia o fechamento deste plano (é uma verificação de uma feature JÁ implementada em bloco anterior, só nunca testada ao vivo) — mas o usuário pediu explicitamente ("Os dois -- quero confirmar também se o carrossel livre funciona").

- [x] **Step 1: Dentro da janela de 24h (responder primeiro pelo WhatsApp de teste), disparar uma mensagem livre com carrossel** — **BLOQUEADO NA UI, achado NOVO confirmado ao vivo 2026-09-30.** Usuário abriu a janela de 24h de verdade (mensagem real pro número Meta `+55 81 8445-1243`, confirmada em `whatsapp_messages` às 16:34:51 UTC pro lead "Teste Automacao Carrossel 2 (apagar)"). Ao tentar montar uma campanha simples (não-sequência) em modo livre com interativa Carrossel pelo wizard, a seção inteira "Mensagem interativa (opcional)" **nunca aparece** pro canal Meta. Causa raiz confirmada lendo o código: `interactiveAllowedForCampaignType` (`CampaignCreateModal.tsx:977`) tem `channel === 'whatsapp' && waProvider !== 'meta_official' && ...` — exclui `meta_official` explicitamente pra campanha simples. O gate por-passo de sequência (`CampaignCreateModal.tsx:3271`) também bloqueia: `if (stepInstance?.provider === 'meta_official') return null`, com comentário "Cloud API só envia template/texto/mídia aprovados pela Meta" (armadilha desatualizada — Bloco 2b existe exatamente pra permitir interativa livre no Meta). `InteractiveComposer`/`InteractiveKindPicker` (`src/features/campaigns/components/wizard/meta/InteractiveComposer.tsx`, `InteractiveKindPicker.tsx`) não têm NENHUMA prop/lógica de `provider` — confirmado por grep, nenhum teste (`InteractiveComposer.test.tsx`) exercita `meta_official`. **Automações clássicas e Fluxo PLUS não têm suporte a interativa nenhuma** (nem pra Evolution) — grep por "interactive" em `Automations.tsx` não acha nada; só têm o modo template (Bloco 8b/8c). **Conclusão**: apesar do plano descrever "Bloco 6b Frontend: InteractiveComposer provider="meta_official"" como escopo do Bloco 6, os sub-blocos realmente executados (6b-1/6b-2/6b-3, todos `CONCLUÍDO` 2026-09-25) só ENTREGARAM a unificação dos 2 composers duplicados (simples+sequência) e o modo combinado — nenhum deles de fato abriu os 2 gates de `meta_official` nem adicionou provider-awareness ao picker/editores. Os módulos PUROS de backend (`meta-interactive.ts`/`buildMetaInteractiveMessage`, Bloco 2b) parecem corretos e testados isoladamente (vitest), mas ficaram **inalcançáveis por qualquer ação real de usuário** — nenhum caminho da UI (campanha, sequência, automação, fluxo) consegue de fato disparar uma interativa livre pro canal Meta hoje.

- [x] **Step 2: Confirmar entrega real.** **Não aplicável** — o Step 1 não chegou a montar/disparar mensagem nenhuma, porque a UI bloqueia a seleção antes de qualquer envio ser possível. Conforme a instrução original desta task ("documentar na memória do projeto, não tentar corrigir dentro deste plano sem antes discutir escopo"), este achado foi documentado e reportado ao usuário para decisão de escopo — nenhuma tentativa de fix foi feita.

---

## Self-Review (already applied while writing this plan)

1. **Cobertura da spec**: as 5 seções de arquitetura da spec (`buildTemplateSendComponents`, mídia por card, frontend, validação no envio, verificação do carrossel livre) têm task correspondente (Tasks 4, 5, 8, [implícito no design: contagem de cards garantida estruturalmente por `resolveSendTimeMedia` sempre produzir `tpl.cards.length` entradas, sem necessidade de validação redundante em `meta-dispatch.ts`], Task 14).
2. **Scan de placeholder**: nenhum "TBD"/"implementar depois" — todo código de todo step é completo e real, extraído de arquivos lidos nesta sessão.
3. **Consistência de tipos**: `CardBindings`, `ButtonBinding`, `BodyBinding` usados de forma idêntica entre backend (`template-bindings.ts`) e frontend (`bindings.ts`, `TemplateBindingsForm.tsx`) — mesmos nomes de campo (`header`/`body`/`buttons`) em todos os pontos.
4. **Gap adicional encontrado durante a pesquisa e já incorporado**: `deriveBindingSlots`/`defaultBindings`/`validateBindings` tinham uma lacuna PRÉ-EXISTENTE (variável de corpo e cupom por card nunca derivados) que não estava no design original da spec — Tasks 1 e 2 cobrem isso antes do resto depender dele.
