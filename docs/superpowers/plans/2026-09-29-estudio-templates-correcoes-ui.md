# Correções de UI/validação do estúdio de templates — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Corrigir 4 problemas reais confirmados no editor de templates (`TemplateEditorModal.tsx` e subcomponentes), reportados pelo usuário via screenshot ou descobertos na investigação: campo "Idioma" quebra visualmente em telas estreitas; a seleção "Carrossel" não é revertida quando a categoria deixa de ser MARKETING (fica um estado inconsistente até a validação de envio pegar); o editor de carrossel só permite botão do tipo QUICK_REPLY (sem Link/Telefone); e nenhuma validação garante que todos os cards de um carrossel tenham os mesmos tipos de botão, na mesma ordem — exigência real da Meta confirmada via documentação oficial.

**Architecture:** Fix 1 é isolado em `custom-select.tsx` (componente compartilhado por toda a plataforma — mudança mínima e conservadora, só truncamento de texto). Fix 2 é um `useEffect` de sincronização em `TemplateEditorModal.tsx`. Fixes 3+4 mudam o modelo de interação do `CarouselCardsEditor.tsx`: hoje cada card tem seus próprios botões, geridos de forma independente; a Meta exige que todos os cards compartilhem o MESMO conjunto de tipos de botão, na mesma ordem — então os botões passam a ser geridos por "slot compartilhado" (tipo fixo, replicado em todos os cards) com texto/URL editável individualmente por card. `templateDraft.ts` ganha 3 ações novas de reducer para isso; a validação (`validate.ts`/espelho backend) ganha a checagem de consistência como rede de segurança.

**Tech Stack:** React 18 + TypeScript (frontend), Deno (espelho backend puro), Vitest / Deno.test.

---

## Achados confirmados nesta pesquisa (não redescobrir)

1. **`custom-select.tsx`**: `<SelectPrimitive.Value>` não tem `truncate`/`min-w-0` — em telas estreitas (confirmado ao vivo em 414px de viewport via Playwright), o texto do valor selecionado ("Português (Brasil)") quebra em 2 linhas, fazendo o trigger crescer em altura e desalinhar com o campo vizinho no grid. Reproduzido e print salvo.
2. **`TemplateEditorModal.tsx:607-615`**: o campo "Tipo" (Padrão/Carrossel) fica `disabled` quando `category !== 'MARKETING'`, mas nada reseta `draftState.draft.isCarousel` quando isso acontece — se o usuário monta um carrossel com categoria Marketing e DEPOIS muda a categoria, o estado fica "Categoria: Utilidade" + "Carrossel selecionado" simultâneos (confirmado na screenshot do usuário), só pego depois pela lista de pendências no envio.
3. **`CarouselCardsEditor.tsx:8-10,109-113`**: `emptyCardButton()` sempre cria `{ kind: 'QUICK_REPLY', text: 'Quero esta' }` — não existe NENHUM caminho na UI pra criar um botão do tipo URL, Telefone (ou mudar o tipo de um já existente) dentro de um card de carrossel, ao contrário do `TemplateButtonsEditor.tsx` (modo não-carrossel), que oferece os 4 tipos.
4. **Regra real da Meta, confirmada por 2 buscas web independentes** ([Gallabox docs](https://docs.gallabox.com/basic-modules/whatsapp-template-guidelines/carousel-template), [Meta for Developers — Media card carousel templates](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates/media-card-carousel-templates)): tipos de botão permitidos em card de carrossel são QUICK_REPLY, URL e PHONE_NUMBER (não COPY_CODE); **todos os cards de um template de carrossel precisam ter exatamente os mesmos tipos de botão, na mesma ordem** — a Meta rejeita se não bater. `validate.ts`/`template-validate.ts` (frontend e backend, hoje idênticos) nunca checam essa consistência entre cards, só limites por card isolado.
5. Confirmado em `build.ts:38` que o componente `BODY` de cada card é sempre incluído incondicionalmente — não há o problema irmão "card com corpo, card sem corpo" que a doc da Meta também menciona.

---

## Task 1: Corrigir o truncamento do valor selecionado em `CustomSelect`

**Files:**
- Modify: `src/shared/ui/custom-select.tsx`

- [ ] **Step 1: Aplicar o fix**

Em `custom-select.tsx`, envolver `SelectPrimitive.Value` com um `span` que trunca (o componente não tem teste dedicado hoje — verificação será visual via Playwright no Step 2):

```typescript
        <SelectPrimitive.Value asChild placeholder={placeholder}>
          <span className="truncate min-w-0 flex-1 text-left" />
        </SelectPrimitive.Value>
```

Isso troca a linha atual:
```typescript
<SelectPrimitive.Value placeholder={placeholder} />
```

- [ ] **Step 2: Verificar ao vivo (Playwright, viewport 414px, org DizPara Admin)**

Reabrir o modal "Novo template" em `https://dizpara.com/connections/templates` com viewport `{width: 414, height: 900}` e confirmar por screenshot que o campo "Idioma" não quebra mais em 2 linhas (texto truncado com reticências se necessário, altura do trigger igual à do campo "Nome" ao lado).

- [ ] **Step 3: `pnpm build` + suíte completa**

Run: `pnpm build && pnpm vitest run`
Expected: build limpo, nenhuma regressão (CustomSelect é usado em dezenas de telas — essa é a verificação mais importante deste fix).

- [ ] **Step 4: Commit**

```bash
git add src/shared/ui/custom-select.tsx
git commit -m "$(cat <<'EOF'
fix(whatsapp-oficial): trunca valor selecionado do CustomSelect, evitando quebra de layout em telas estreitas

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

## Task 2: Resetar "Carrossel" automaticamente quando a categoria deixa de ser MARKETING

**Files:**
- Modify: `src/features/whatsapp/components/TemplateEditorModal.tsx`

- [ ] **Step 1: Implementar o `useEffect` de sincronização**

Adicionar logo após o `useEffect` que carrega o rascunho rico (depois da linha ~216, antes de `insertVariable`):

```typescript
  // Sincroniza o estado "isCarousel" com a categoria -- o select de Tipo já
  // fica desabilitado quando category !== MARKETING (linha ~613), mas sem
  // isso o VALOR interno permanece 'carousel' se o usuário montou um
  // carrossel e DEPOIS trocou a categoria, gerando um estado inconsistente
  // (Categoria: Utilidade + Tipo: Carrossel simultâneos) só detectado pela
  // lista de pendências no envio, nunca corrigido de verdade.
  useEffect(() => {
    if (category !== 'MARKETING' && draftState.draft.isCarousel) {
      dispatchDraft({ type: 'setIsCarousel', value: false })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category])
```

- [ ] **Step 2: Verificar ao vivo**

No modal "Novo template": selecionar categoria Marketing, Tipo Carrossel, adicionar conteúdo num card; trocar a categoria pra Utilidade; confirmar por screenshot que o campo "Tipo" volta pra "Padrão" automaticamente (e o editor de botões padrão aparece no lugar dos cards).

- [ ] **Step 3: `pnpm build` + suíte completa**

Run: `pnpm build && pnpm vitest run`

- [ ] **Step 4: Commit**

```bash
git add src/features/whatsapp/components/TemplateEditorModal.tsx
git commit -m "$(cat <<'EOF'
fix(whatsapp-oficial): reseta tipo Carrossel automaticamente quando categoria deixa de ser MARKETING

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

## Task 3: Validar consistência de botões entre cards do carrossel (backend + frontend)

Rede de segurança contra template importado do WhatsApp Manager ou qualquer estado inconsistente que escape da UI — implementado ANTES da Task 4 pra já existir quando o novo editor de botões compartilhados (Task 4) for testado contra ele.

**Files:**
- Modify: `supabase/functions/_shared/whatsapp/template-validate.ts`
- Modify: `supabase/functions/_shared/whatsapp/template-validate.test.ts`
- Modify: `src/shared/lib/whatsappTemplate/validate.ts`
- Modify: `src/shared/lib/whatsappTemplate/__tests__/validate.test.ts`

- [ ] **Step 1: Escrever os testes que falham (backend)**

Adicionar ao final de `template-validate.test.ts`:

```typescript
Deno.test('validateTemplateForSubmit - carrossel com tipos de botao diferentes entre cards e rejeitado', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo valido aqui' },
    { type: 'CAROUSEL', cards: [
      { components: [
        { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' },
        { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero' }] },
      ] },
      { components: [
        { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' },
        { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Ver', url: 'https://x.com' }] },
      ] },
    ] },
  ])
  const issues = validateTemplateForSubmit(tpl, { category: 'MARKETING' })
  assertEquals(issues.some(i => i.path === 'carousel.cards' && i.message.includes('mesmos tipos de botão')), true)
})

Deno.test('validateTemplateForSubmit - carrossel com mesmos tipos de botao em todos os cards nao gera issue de consistencia', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo valido aqui' },
    { type: 'CAROUSEL', cards: [
      { components: [
        { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' },
        { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero 1' }, { type: 'URL', text: 'Ver', url: 'https://a.com' }] },
      ] },
      { components: [
        { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' },
        { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero 2' }, { type: 'URL', text: 'Ver', url: 'https://b.com' }] },
      ] },
    ] },
  ])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }), [])
})

Deno.test('validateTemplateForSubmit - carrossel com PHONE_NUMBER em card e permitido pela Meta', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo valido aqui' },
    { type: 'CAROUSEL', cards: [
      { components: [
        { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' },
        { type: 'BUTTONS', buttons: [{ type: 'PHONE_NUMBER', text: 'Ligar', phoneNumber: '+5581999999999' }] },
      ] },
      { components: [
        { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' },
        { type: 'BUTTONS', buttons: [{ type: 'PHONE_NUMBER', text: 'Ligar', phoneNumber: '+5581999999999' }] },
      ] },
    ] },
  ])
  assertEquals(validateTemplateForSubmit(tpl, { category: 'MARKETING' }), [])
})

Deno.test('validateTemplateForSubmit - carrossel com COPY_CODE em card e rejeitado (tipo nao suportado pela Meta em cards)', () => {
  const tpl = parseTemplateComponents([
    { type: 'BODY', text: 'corpo valido aqui' },
    { type: 'CAROUSEL', cards: [
      { components: [
        { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['x'] } }, { type: 'BODY', text: 'a' },
        { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE', text: 'Copiar', example: ['X'] }] },
      ] },
      { components: [
        { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['y'] } }, { type: 'BODY', text: 'b' },
        { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE', text: 'Copiar', example: ['Y'] }] },
      ] },
    ] },
  ])
  const issues = validateTemplateForSubmit(tpl, { category: 'MARKETING' })
  assertEquals(issues.some(i => i.message.includes('Copiar código') || i.message.includes('COPY_CODE')), true)
})
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/template-validate.test.ts`
Expected: FAIL nos 4 novos.

- [ ] **Step 3: Implementar no backend**

Em `template-validate.ts`, substituir o bloco `if (tpl.isCarousel) { ... }`:

```typescript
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
      // A Meta só aceita QUICK_REPLY, URL e PHONE_NUMBER dentro de card de
      // carrossel -- COPY_CODE não é suportado nesse contexto (confirmado
      // via documentação oficial, 2026-09-29).
      card.buttons.forEach((b, bi) => {
        if (b.kind === 'COPY_CODE') push(`carousel.cards[${i}].buttons[${bi}]`, `Card ${i + 1}: botão "Copiar código" não é permitido em card de carrossel`)
      })
    })
    // Consistência entre cards: a Meta exige que TODOS os cards tenham
    // exatamente os mesmos tipos de botão, na mesma ordem -- confirmado via
    // documentação oficial (2026-09-29). Compara a sequência de `kind` do
    // primeiro card com a de cada card seguinte.
    if (tpl.cards.length > 1) {
      const firstKinds = tpl.cards[0].buttons.map(b => b.kind)
      const inconsistent = tpl.cards.some(card => {
        const kinds = card.buttons.map(b => b.kind)
        return kinds.length !== firstKinds.length || kinds.some((k, i) => k !== firstKinds[i])
      })
      if (inconsistent) push('carousel.cards', 'Todos os cards precisam ter os mesmos tipos de botão, na mesma ordem (exigência da Meta)')
    }
  } else {
    validateButtons(tpl.buttons, issues, 'buttons')
  }
```

- [ ] **Step 4: Rodar e confirmar sucesso + suíte completa do backend**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/template-validate.test.ts`
Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`
Expected: PASS em todos, sem regressão na suíte completa.

- [ ] **Step 5: Repetir Steps 1-4 no espelho frontend**

Aplicar o MESMO diff em `src/shared/lib/whatsappTemplate/validate.ts`, e os MESMOS 4 testes (convertendo `Deno.test`/`assertEquals` pra `it`/`expect` do vitest, mesma convenção já usada no resto de `validate.test.ts`) em `src/shared/lib/whatsappTemplate/__tests__/validate.test.ts`.

Run: `pnpm vitest run src/shared/lib/whatsappTemplate/__tests__/validate.test.ts`
Run: `pnpm vitest run` (suíte completa)

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/whatsapp/template-validate.ts supabase/functions/_shared/whatsapp/template-validate.test.ts src/shared/lib/whatsappTemplate/validate.ts "src/shared/lib/whatsappTemplate/__tests__/validate.test.ts"
git commit -m "$(cat <<'EOF'
fix(whatsapp-oficial): valida consistencia de tipo de botao entre cards de carrossel

A Meta exige que todos os cards de um carrossel tenham os mesmos tipos de
botao, na mesma ordem, e nao aceita COPY_CODE dentro de card -- nenhuma
das duas regras era validada antes (confirmado via documentacao oficial).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

## Task 4: Editor de botões do carrossel — suportar Link/Telefone, sincronizados entre cards

Redesenha a interação: em vez de cada card gerir seus próprios botões de forma independente (causa raiz do gap), os botões passam a ser "slots compartilhados" — o TIPO é decidido uma vez e replicado em todos os cards; o TEXTO e a URL/telefone continuam editáveis individualmente por card (útil quando cada card aponta pra uma oferta/produto diferente).

**Files:**
- Modify: `src/features/whatsapp/lib/templateDraft.ts`
- Modify: `src/features/whatsapp/lib/__tests__/templateDraft.test.ts`
- Modify: `src/features/whatsapp/components/template-editor/CarouselCardsEditor.tsx`
- Modify: `src/features/whatsapp/components/TemplateEditorModal.tsx`

- [ ] **Step 1: Escrever os testes que falham (reducer)**

Adicionar ao final de `templateDraft.test.ts`:

```typescript
  it('addCarouselButton adiciona o mesmo tipo de botao em TODOS os cards', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    s = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'QUICK_REPLY', text: 'Quero esta' } })
    expect(s.draft.cards[0].buttons).toEqual([{ kind: 'QUICK_REPLY', text: 'Quero esta' }])
    expect(s.draft.cards[1].buttons).toEqual([{ kind: 'QUICK_REPLY', text: 'Quero esta' }])
  })

  it('setCarouselButtonKind troca o tipo do botao naquele slot em TODOS os cards', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    s = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'QUICK_REPLY', text: 'Quero esta' } })
    s = templateDraftReducer(s, { type: 'setCarouselButtonKind', index: 0, button: { kind: 'URL', text: 'Ver', url: 'https://', hasVariable: false } })
    expect(s.draft.cards[0].buttons[0]).toEqual({ kind: 'URL', text: 'Ver', url: 'https://', hasVariable: false })
    expect(s.draft.cards[1].buttons[0]).toEqual({ kind: 'URL', text: 'Ver', url: 'https://', hasVariable: false })
  })

  it('removeCarouselButton remove o slot de TODOS os cards', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    s = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'QUICK_REPLY', text: 'A' } })
    s = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'URL', text: 'B', url: 'https://', hasVariable: false } })
    s = templateDraftReducer(s, { type: 'removeCarouselButton', index: 0 })
    expect(s.draft.cards[0].buttons).toEqual([{ kind: 'URL', text: 'B', url: 'https://', hasVariable: false }])
    expect(s.draft.cards[1].buttons).toEqual([{ kind: 'URL', text: 'B', url: 'https://', hasVariable: false }])
  })

  it('addCarouselButton respeita o teto de 2 botoes por card (limite da Meta)', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    s = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'QUICK_REPLY', text: 'A' } })
    s = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'URL', text: 'B', url: 'https://', hasVariable: false } })
    const beyond = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'PHONE_NUMBER', text: 'C', phoneNumber: '' } })
    expect(beyond.draft.cards[0].buttons).toHaveLength(2)
  })

  it('updateCard continua editando texto/url individual de um card sem afetar os outros', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    s = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'URL', text: 'Ver', url: 'https://', hasVariable: false } })
    s = templateDraftReducer(s, { type: 'updateCard', index: 0, card: { ...s.draft.cards[0], buttons: [{ kind: 'URL', text: 'Ver', url: 'https://produto1.com', hasVariable: false }] } })
    expect(s.draft.cards[0].buttons[0]).toEqual({ kind: 'URL', text: 'Ver', url: 'https://produto1.com', hasVariable: false })
    expect(s.draft.cards[1].buttons[0]).toEqual({ kind: 'URL', text: 'Ver', url: 'https://', hasVariable: false })
  })
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `pnpm vitest run src/features/whatsapp/lib/__tests__/templateDraft.test.ts`
Expected: FAIL (ações `addCarouselButton`/`setCarouselButtonKind`/`removeCarouselButton` não existem ainda).

- [ ] **Step 3: Implementar as 3 ações novas no reducer**

Em `templateDraft.ts`, adicionar aos tipos de ação (depois de `setCardMedia`):

```typescript
  | { type: 'addCarouselButton'; button: ParsedButton }
  | { type: 'setCarouselButtonKind'; index: number; button: ParsedButton }
  | { type: 'removeCarouselButton'; index: number }
```

E os 3 novos `case`s no reducer (depois de `setCardMedia`, antes de `default`):

```typescript
    case 'addCarouselButton': {
      if (state.draft.cards.some(c => c.buttons.length >= 2)) return state
      return { ...state, draft: { ...state.draft, cards: state.draft.cards.map(c => ({ ...c, buttons: [...c.buttons, action.button] })) } }
    }

    case 'setCarouselButtonKind':
      return { ...state, draft: { ...state.draft, cards: state.draft.cards.map(c => ({ ...c, buttons: c.buttons.map((b, i) => i === action.index ? action.button : b) })) } }

    case 'removeCarouselButton':
      return { ...state, draft: { ...state.draft, cards: state.draft.cards.map(c => ({ ...c, buttons: c.buttons.filter((_, i) => i !== action.index) })) } }
```

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `pnpm vitest run src/features/whatsapp/lib/__tests__/templateDraft.test.ts`
Expected: PASS em todos (5 novos + os já existentes).

- [ ] **Step 5: Reescrever `CarouselCardsEditor.tsx` com a seção de botões compartilhados**

Substituir o arquivo inteiro:

```typescript
// src/features/whatsapp/components/template-editor/CarouselCardsEditor.tsx
//
// Botões de carrossel são SLOTS COMPARTILHADOS entre todos os cards -- a
// Meta exige que todo card tenha exatamente os mesmos tipos de botão, na
// mesma ordem (confirmado via documentação oficial, 2026-09-29). O tipo é
// decidido uma vez (seção "Botões do carrossel" abaixo) e replicado pra
// todos os cards via addCarouselButton/setCarouselButtonKind/
// removeCarouselButton (templateDraft.ts); texto e URL/telefone continuam
// editáveis individualmente por card (cada card tipicamente aponta pra uma
// oferta/produto diferente) via updateCard, que já existia.
import { useState } from 'react'
import { Plus, Trash, Image as ImageIcon, CircleNotch, Link as LinkIcon, Phone, ChatCircleDots } from '@phosphor-icons/react'
import { TEMPLATE_LIMITS } from '@/shared/lib/whatsappTemplate/limits'
import { uploadTemplateMedia } from '../../lib/uploadTemplateMedia'
import type { ParsedCard, ParsedButton } from '@/shared/lib/whatsappTemplate/types'

// COPY_CODE não é suportado pela Meta dentro de card de carrossel (só
// QUICK_REPLY/URL/PHONE_NUMBER) -- diferente do TemplateButtonsEditor
// (modo não-carrossel), que oferece os 4 tipos.
const CAROUSEL_BUTTON_KINDS: { kind: Exclude<ParsedButton['kind'], 'COPY_CODE'>; label: string; icon: typeof ChatCircleDots }[] = [
  { kind: 'QUICK_REPLY', label: 'Resposta rápida', icon: ChatCircleDots },
  { kind: 'URL', label: 'Link', icon: LinkIcon },
  { kind: 'PHONE_NUMBER', label: 'Telefone', icon: Phone },
]

function emptyButtonOfKind(kind: ParsedButton['kind']): ParsedButton {
  switch (kind) {
    case 'QUICK_REPLY': return { kind, text: 'Quero esta' }
    case 'URL': return { kind, text: 'Ver mais', url: 'https://', hasVariable: false }
    case 'PHONE_NUMBER': return { kind, text: 'Ligar', phoneNumber: '' }
    case 'COPY_CODE': return { kind, text: 'Copiar código', example: [''] }
  }
}

function updateCardButtonField(card: ParsedCard, buttonIndex: number, patch: Partial<ParsedButton>): ParsedCard {
  return { ...card, buttons: card.buttons.map((b, i) => i === buttonIndex ? { ...b, ...patch } as ParsedButton : b) }
}

export function CarouselCardsEditor({
  cards, previewUrls, orgId, disabled, onAddCard, onRemoveCard, onUpdateCard, onCardMediaUploaded,
  onAddCarouselButton, onSetCarouselButtonKind, onRemoveCarouselButton,
}: {
  cards: ParsedCard[]
  previewUrls: (string | undefined)[]
  orgId: string
  disabled?: boolean
  onAddCard: () => void
  onRemoveCard: (index: number) => void
  onUpdateCard: (index: number, card: ParsedCard) => void
  onCardMediaUploaded: (index: number, path: string, previewUrl: string) => void
  onAddCarouselButton: (button: ParsedButton) => void
  onSetCarouselButtonKind: (index: number, button: ParsedButton) => void
  onRemoveCarouselButton: (index: number) => void
}) {
  const [uploadingIdx, setUploadingIdx] = useState<number | null>(null)
  const [uploadError, setUploadError] = useState<{ idx: number; message: string } | null>(null)
  const lim = TEMPLATE_LIMITS.carousel
  // Slots de botão = os botões do PRIMEIRO card (todos os cards são
  // sincronizados, então qualquer um serviria de referência).
  const buttonSlots = cards[0]?.buttons ?? []
  const atButtonLimit = buttonSlots.length >= lim.maxButtonsPerCard

  async function handleFile(idx: number, file: File | undefined) {
    if (!file) return
    setUploadError(null)
    setUploadingIdx(idx)
    try {
      const result = await uploadTemplateMedia(orgId, file, 'IMAGE', `card-${idx}`)
      onCardMediaUploaded(idx, result.path, result.previewUrl)
    } catch (err) {
      setUploadError({ idx, message: err instanceof Error ? err.message : 'Erro ao enviar imagem' })
    } finally {
      setUploadingIdx(null)
    }
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <p className="text-[11px] font-semibold text-muted-foreground">Botões do carrossel ({buttonSlots.length}/{lim.maxButtonsPerCard})</p>
          {!atButtonLimit && !disabled && (
            <div className="flex gap-1">
              {CAROUSEL_BUTTON_KINDS.map(({ kind, label, icon: Icon }) => (
                <button key={kind} type="button" onClick={() => onAddCarouselButton(emptyButtonOfKind(kind))} className="flex items-center gap-1 text-[10px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors px-1.5 py-0.5 rounded-md border border-brand-blue/20">
                  <Icon size={10} /> {label}
                </button>
              ))}
            </div>
          )}
        </div>
        <p className="text-[10px] text-muted-foreground">
          O tipo de cada botão é o mesmo em todos os cards (exigência da Meta) -- o texto e o link/telefone podem ser diferentes por card, editados abaixo.
        </p>
        {buttonSlots.length > 0 && (
          <div className="space-y-1">
            {buttonSlots.map((b, bi) => {
              const meta = CAROUSEL_BUTTON_KINDS.find(k => k.kind === b.kind)
              const Icon = meta?.icon ?? ChatCircleDots
              return (
                <div key={bi} className="flex items-center gap-2 px-2 py-1 rounded-lg border bg-muted/20 text-[11px]">
                  <Icon size={12} className="text-muted-foreground flex-shrink-0" />
                  <span className="flex-1">{meta?.label ?? b.kind}</span>
                  {!disabled && (
                    <button type="button" onClick={() => onRemoveCarouselButton(bi)} className="p-1 text-muted-foreground hover:text-destructive" title="Remover botão de todos os cards">
                      <Trash size={11} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between">
        <p className="text-[11px] font-semibold text-muted-foreground">Cards do carrossel ({cards.length}/{lim.maxCards})</p>
        {cards.length < lim.maxCards && !disabled && (
          <button type="button" onClick={onAddCard} className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80">
            <Plus size={11} /> Adicionar card
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {cards.map((card, idx) => {
          const bodyOverLimit = card.body.length > lim.cardBodyChars
          return (
            <div key={idx} className="p-2.5 rounded-xl border bg-muted/20 space-y-2">
              <div className="flex items-center gap-2">
                <input type="file" id={`card-media-${idx}`} className="hidden" accept="image/jpeg,image/png,image/webp" onChange={e => handleFile(idx, e.target.files?.[0])} />
                <label htmlFor={`card-media-${idx}`} className="w-14 h-14 rounded-lg border-2 border-dashed border-border flex items-center justify-center overflow-hidden flex-shrink-0 cursor-pointer hover:border-brand-blue/40">
                  {uploadingIdx === idx ? <CircleNotch size={16} className="animate-spin text-muted-foreground" />
                    : previewUrls[idx] ? <img src={previewUrls[idx]} alt="" className="w-full h-full object-cover" />
                    : <ImageIcon size={16} className="text-muted-foreground" />}
                </label>
                <p className="text-[10px] text-muted-foreground flex-1">Imagem obrigatória (JPEG/PNG/WebP, até 5 MB)</p>
                {cards.length > lim.minCards && !disabled && (
                  <button type="button" onClick={() => onRemoveCard(idx)} className="p-1 rounded-md hover:bg-destructive/10 text-muted-foreground hover:text-destructive" title="Remover card">
                    <Trash size={13} />
                  </button>
                )}
              </div>
              {uploadError?.idx === idx && <p className="text-[10px] text-destructive">{uploadError.message}</p>}

              <textarea
                value={card.body} disabled={disabled} rows={2}
                onChange={e => onUpdateCard(idx, { ...card, body: e.target.value })}
                placeholder="Texto do card"
                className={`w-full border rounded-lg px-2 py-1 text-[11px] bg-background resize-none focus:outline-none focus:ring-2 ${bodyOverLimit ? 'border-destructive' : 'border-input focus:ring-brand-blue/30'}`}
              />
              <p className={`text-[9px] text-right ${bodyOverLimit ? 'text-destructive' : 'text-muted-foreground'}`}>{card.body.length}/{lim.cardBodyChars}</p>

              {card.buttons.length > 0 && (
                <div className="space-y-1">
                  {card.buttons.map((b, bi) => (
                    <div key={bi} className="flex items-center gap-1">
                      <input
                        type="text" value={b.text} disabled={disabled}
                        onChange={e => onUpdateCard(idx, updateCardButtonField(card, bi, { text: e.target.value }))}
                        className="flex-1 border rounded-md px-1.5 py-1 text-[10px] bg-background"
                        placeholder="Texto do botão"
                      />
                      {b.kind === 'URL' && (
                        <input
                          type="text" value={b.url} disabled={disabled}
                          onChange={e => onUpdateCard(idx, updateCardButtonField(card, bi, { url: e.target.value }))}
                          className="flex-1 border rounded-md px-1.5 py-1 text-[10px] bg-background"
                          placeholder="URL"
                        />
                      )}
                      {b.kind === 'PHONE_NUMBER' && (
                        <input
                          type="text" value={b.phoneNumber} disabled={disabled}
                          onChange={e => onUpdateCard(idx, updateCardButtonField(card, bi, { phoneNumber: e.target.value }))}
                          className="flex-1 border rounded-md px-1.5 py-1 text-[10px] bg-background"
                          placeholder="+5581999999999"
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
```

- [ ] **Step 6: Atualizar o call site em `TemplateEditorModal.tsx`**

Trocar a chamada a `<CarouselCardsEditor ... />` (linhas ~618-627) pra incluir os 3 handlers novos:

```typescript
              <CarouselCardsEditor
                cards={draftState.draft.cards}
                previewUrls={draftState.mediaAssets.cardsPreviewUrls ?? []}
                orgId={org?.id ?? ''}
                disabled={readOnly || busy}
                onAddCard={() => dispatchDraft({ type: 'addCard' })}
                onRemoveCard={index => dispatchDraft({ type: 'removeCard', index })}
                onUpdateCard={(index, card) => dispatchDraft({ type: 'updateCard', index, card })}
                onCardMediaUploaded={(index, path, previewUrl) => dispatchDraft({ type: 'setCardMedia', index, path, previewUrl })}
                onAddCarouselButton={button => dispatchDraft({ type: 'addCarouselButton', button })}
                onSetCarouselButtonKind={(index, button) => dispatchDraft({ type: 'setCarouselButtonKind', index, button })}
                onRemoveCarouselButton={index => dispatchDraft({ type: 'removeCarouselButton', index })}
              />
```

- [ ] **Step 7: `pnpm build` + suíte completa**

Run: `pnpm build && pnpm vitest run`
Expected: build limpo (confirma que o novo shape de props do `CarouselCardsEditor` bate no único call site existente), suíte sem regressão.

- [ ] **Step 8: Verificar ao vivo (Playwright, org DizPara Admin)**

Abrir "Novo template", categoria Marketing, Tipo Carrossel; clicar "+ Link" na seção "Botões do carrossel"; confirmar visualmente que AMBOS os cards ganham o campo de URL simultaneamente; editar a URL de cada card com valores diferentes; confirmar que os textos/URLs individuais persistem corretos.

- [ ] **Step 9: Commit**

```bash
git add src/features/whatsapp/lib/templateDraft.ts "src/features/whatsapp/lib/__tests__/templateDraft.test.ts" src/features/whatsapp/components/template-editor/CarouselCardsEditor.tsx src/features/whatsapp/components/TemplateEditorModal.tsx
git commit -m "$(cat <<'EOF'
feat(whatsapp-oficial): editor de carrossel ganha botoes Link/Telefone sincronizados entre cards

Tipo do botao agora e' um slot compartilhado (replicado em todos os cards,
exigencia real da Meta); texto/URL/telefone continuam editaveis por card.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

## Task 5: Deploy do backend (Task 3) — requer confirmação do usuário

**Files:** `supabase/functions/_shared/whatsapp/template-validate.ts` (único arquivo backend alterado neste plano).

- [ ] **Step 1: PARAR e pedir confirmação explícita** antes de subir em produção.
- [ ] **Step 2: Deploy via SSH** (mesmo padrão dos scripts já usados nesta sessão — backup `.bak_<timestamp>`, restart do container, boot-health-check, confirmação por `md5sum`).
- [ ] **Step 3: Verificar ao vivo** que criar/editar um template de carrossel com botões inconsistentes entre cards é rejeitado com a mensagem nova.

O frontend (Tasks 1, 2, 3-frontend, 4) é servido direto do bundle Vite — precisa do deploy de `dizpara-front` (git push + trigger do build no Easypanel), não do backend.

---

## Self-Review

1. **Cobertura**: os 4 achados da investigação têm task correspondente (1→Task1, 2→Task2, 3+4(COPY_CODE/consistência)→Task3, 3(falta de tipos)→Task4).
2. **Placeholder scan**: nenhum "TBD" — código completo em todo step.
3. **Consistência de tipos**: `ParsedButton`/`ParsedCard` usados exatamente como definidos em `types.ts`; novas ações do reducer (`addCarouselButton`/`setCarouselButtonKind`/`removeCarouselButton`) com nomes usados de forma idêntica entre `templateDraft.ts` e o call site em `TemplateEditorModal.tsx`.
4. **Risco assumido conscientemente**: Task 4 reescreve `CarouselCardsEditor.tsx` inteiro (não é um patch incremental) porque o modelo de interação muda de raiz (botão por card → botão compartilhado) — mantém tudo que já funcionava (upload de mídia, texto do card, limites) e só substitui a seção de botões.
