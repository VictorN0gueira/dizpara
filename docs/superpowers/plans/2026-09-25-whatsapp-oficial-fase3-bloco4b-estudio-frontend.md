# WhatsApp Oficial Fase 3 — Bloco 4b: Estúdio de templates ricos (Frontend) — Plano de Implementação

> **Para quem for executar:** use `subagent-driven-development` (recomendado) ou `executing-plans`. Passos usam checkbox (`- [ ]`).

**Objetivo:** `TemplateEditorModal.tsx` hoje só edita o corpo de texto de um template (header/footer/botões/carrossel só aparecem em LEITURA, no preview, quando o template original já os tem de outra origem). Este bloco transforma o modal num contêiner que orquestra editores dedicados (header de mídia/texto, rodapé, até 10 botões em 4 tipos, carrossel de 2-10 cards) sobre um `ParsedTemplate` (o MESMO modelo do módulo puro do Bloco 2a) gerenciado por um reducer puro e testável, consome a API já corrigida no Bloco 4a (`media_assets`, `request_appeal`, `handleSync` com `imported_count`/`skipped_by_plan`), e substitui o link estático de contestação por um painel real usando `translateRejectionReason`.

**Escopo herdado (lido por completo antes deste plano — não reler):**
- `TemplateEditorModal.tsx` (562 linhas, código INTEIRO já em contexto): 9 `useState` (`name, language, category, instanceId, bodyText, variableMap, exampleValues, variableIds, saving, submitting`), `buildComponents()` só gera `{type:'BODY', ...}`, `persist()` decide entre UPDATE direto (draft/rejected), ação `edit` (aprovado/pausado) ou `create`+`submit` (novo/duplicado). Preview já usa `parseTemplateComponents`/`fromTemplate` (Bloco 2a/3) só pra LER o template original.
- `templatesEdgeClient.ts` (71 linhas, código INTEIRO): `TemplatesEdgeRequest` é união discriminada por `action` (`create|submit|sync|delete|edit`) — **precisa ganhar `media_assets` em `create`/`edit` e a ação `request_appeal`** (já existe no backend desde o Bloco 4a, só o tipo do frontend ficou pra trás).
- `ButtonsEditor.tsx` (120 linhas, código INTEIRO) é o padrão visual de referência pra editor de lista de itens com limite (usa `CustomSelect`, `Input` cru, contador de caracteres, botão de adicionar/remover) — **mirar este estilo** nos editores novos deste bloco.
- Padrão de upload direto pro Storage já estabelecido: `CampaignCreateModal.tsx:1100-1122` (`uploadCarouselImage`) + `:225-233` (`signCampaignMediaUrl`) — valida tamanho/MIME no client, monta path `{org_id}/{prefixo}-{índice}-{timestamp}.{ext}`, `supabase.storage.from(bucket).upload(...)` direto (sem Edge Function), signed URL só pra exibir.
- Bucket `whatsapp-template-media` (migration 533, Bloco 1): privado, 20MB, mimes `image/jpeg|png|webp, video/mp4, application/pdf` (**sem gif**, diferente de `campaign-media`), path `{org_id}/{arquivo}`.
- Módulo puro do Bloco 2a disponível: `src/shared/lib/whatsappTemplate/{types,limits,parse,build,validate,summary,rejection}.ts` — `ParsedTemplate`/`ParsedButton`/`ParsedCard`, `parseTemplateComponents`, `buildTemplateComponents`, `validateTemplateForSubmit`, `TEMPLATE_LIMITS`, `translateRejectionReason`.
- Módulo de preview do Bloco 3: `src/features/campaigns/components/preview/{PhoneFrame,MessagePreview,previewAdapters}.tsx` — `fromTemplate(parsed, bodyOverride?)` só sobrepõe o CORPO, não a mídia do header/cards (gap real: pra ver a mídia recém-enviada ANTES de submeter pra Meta, o preview precisa de uma URL local, não só `exampleHandle`, que só existe depois do submit).
- Backend já corrigido no Bloco 4a e deployado em produção: `manage-whatsapp-templates` aceita `media_assets` em `create`/`edit`, tem `request_appeal`, `sync` devolve `{updated_count, imported_count, skipped_by_plan}` (frontend hoje só lê um campo antigo — achado ao vivo: toast mostrou "0 templates atualizados" mesmo importando um template novo).

---

## Task 1: `templateDraft.ts` — modelo de rascunho + reducer puro

**Arquivos:**
- Criar: `src/features/whatsapp/lib/templateDraft.ts`
- Teste: `src/features/whatsapp/lib/__tests__/templateDraft.test.ts`

- [x] **Passo 1: Escrever o módulo**

```ts
// src/features/whatsapp/lib/templateDraft.ts
//
// Estado do estúdio de templates = um ParsedTemplate (MESMO modelo do
// módulo puro do Bloco 2a) + os paths de mídia ainda não resolvidos pela
// Meta (media_assets -- só vira header_handle de verdade no submit/edit,
// resolvido pelo backend via Resumable Upload API, Bloco 4a). Gerenciado
// por um reducer puro pra ser testável sem montar o componente inteiro.

import type { ParsedTemplate, ParsedButton, ParsedCard } from '@/shared/lib/whatsappTemplate/types'

export interface TemplateMediaAssetsDraft {
  header?: string // path no bucket whatsapp-template-media
  headerPreviewUrl?: string // signed URL só pra exibir no preview local (nunca mandado pro backend)
  cards?: (string | undefined)[]
  cardsPreviewUrls?: (string | undefined)[]
}

export interface TemplateDraftState {
  draft: ParsedTemplate
  mediaAssets: TemplateMediaAssetsDraft
}

export function emptyDraft(): TemplateDraftState {
  return {
    draft: { header: null, body: '', bodyExample: [], bodyNamedExample: {}, footer: null, buttons: [], isCarousel: false, cards: [], unknownComponents: [] },
    mediaAssets: {},
  }
}

export type TemplateDraftAction =
  | { type: 'load'; state: TemplateDraftState }
  | { type: 'setHeaderFormat'; format: 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | null }
  | { type: 'setHeaderText'; text: string; hasVariable: boolean }
  | { type: 'setHeaderMedia'; path: string; previewUrl: string }
  | { type: 'setBody'; text: string }
  | { type: 'setBodyExample'; example: string[] }
  | { type: 'setFooter'; text: string | null }
  | { type: 'addButton'; button: ParsedButton }
  | { type: 'updateButton'; index: number; button: ParsedButton }
  | { type: 'removeButton'; index: number }
  | { type: 'setIsCarousel'; value: boolean }
  | { type: 'addCard' }
  | { type: 'removeCard'; index: number }
  | { type: 'updateCard'; index: number; card: ParsedCard }
  | { type: 'setCardMedia'; index: number; path: string; previewUrl: string }

const EMPTY_CARD: ParsedCard = { header: null, body: '', buttons: [] }

export function templateDraftReducer(state: TemplateDraftState, action: TemplateDraftAction): TemplateDraftState {
  switch (action.type) {
    case 'load':
      return action.state

    case 'setHeaderFormat': {
      if (!action.format) return { ...state, draft: { ...state.draft, header: null }, mediaAssets: { ...state.mediaAssets, header: undefined, headerPreviewUrl: undefined } }
      if (action.format === 'TEXT') return { ...state, draft: { ...state.draft, header: { format: 'TEXT', text: '', hasVariable: false } } }
      return { ...state, draft: { ...state.draft, header: { format: action.format } } }
    }

    case 'setHeaderText':
      if (state.draft.header?.format !== 'TEXT') return state
      return { ...state, draft: { ...state.draft, header: { format: 'TEXT', text: action.text, hasVariable: action.hasVariable } } }

    case 'setHeaderMedia': {
      const header = state.draft.header
      if (!header || header.format === 'TEXT') return state
      return {
        draft: { ...state.draft, header: { ...header, exampleHandle: undefined } },
        mediaAssets: { ...state.mediaAssets, header: action.path, headerPreviewUrl: action.previewUrl },
      }
    }

    case 'setBody':
      return { ...state, draft: { ...state.draft, body: action.text } }

    case 'setBodyExample':
      return { ...state, draft: { ...state.draft, bodyExample: action.example } }

    case 'setFooter':
      return { ...state, draft: { ...state.draft, footer: action.text } }

    case 'addButton':
      return { ...state, draft: { ...state.draft, buttons: [...state.draft.buttons, action.button] } }

    case 'updateButton':
      return { ...state, draft: { ...state.draft, buttons: state.draft.buttons.map((b, i) => i === action.index ? action.button : b) } }

    case 'removeButton':
      return { ...state, draft: { ...state.draft, buttons: state.draft.buttons.filter((_, i) => i !== action.index) } }

    case 'setIsCarousel':
      if (action.value === state.draft.isCarousel) return state
      return action.value
        ? { draft: { ...state.draft, isCarousel: true, buttons: [], cards: [EMPTY_CARD, EMPTY_CARD] }, mediaAssets: { ...state.mediaAssets, cards: [undefined, undefined], cardsPreviewUrls: [undefined, undefined] } }
        : { draft: { ...state.draft, isCarousel: false, cards: [] }, mediaAssets: { ...state.mediaAssets, cards: undefined, cardsPreviewUrls: undefined } }

    case 'addCard': {
      if (state.draft.cards.length >= 10) return state
      return {
        draft: { ...state.draft, cards: [...state.draft.cards, EMPTY_CARD] },
        mediaAssets: {
          ...state.mediaAssets,
          cards: [...(state.mediaAssets.cards ?? []), undefined],
          cardsPreviewUrls: [...(state.mediaAssets.cardsPreviewUrls ?? []), undefined],
        },
      }
    }

    case 'removeCard': {
      if (state.draft.cards.length <= 2) return state
      return {
        draft: { ...state.draft, cards: state.draft.cards.filter((_, i) => i !== action.index) },
        mediaAssets: {
          ...state.mediaAssets,
          cards: (state.mediaAssets.cards ?? []).filter((_, i) => i !== action.index),
          cardsPreviewUrls: (state.mediaAssets.cardsPreviewUrls ?? []).filter((_, i) => i !== action.index),
        },
      }
    }

    case 'updateCard':
      return { ...state, draft: { ...state.draft, cards: state.draft.cards.map((c, i) => i === action.index ? action.card : c) } }

    case 'setCardMedia': {
      const cards = [...(state.mediaAssets.cards ?? [])]
      const previewUrls = [...(state.mediaAssets.cardsPreviewUrls ?? [])]
      cards[action.index] = action.path
      previewUrls[action.index] = action.previewUrl
      const draftCards = state.draft.cards.map((c, i) => i === action.index && c.header ? { ...c, header: { ...c.header, exampleHandle: undefined } } : c)
      return { draft: { ...state.draft, cards: draftCards }, mediaAssets: { ...state.mediaAssets, cards, cardsPreviewUrls: previewUrls } }
    }

    default:
      return state
  }
}
```

- [x] **Passo 2: Testes**

```ts
// src/features/whatsapp/lib/__tests__/templateDraft.test.ts
import { describe, it, expect } from 'vitest'
import { emptyDraft, templateDraftReducer } from '../templateDraft'

describe('templateDraftReducer', () => {
  it('setHeaderFormat TEXT cria header de texto vazio', () => {
    const s = templateDraftReducer(emptyDraft(), { type: 'setHeaderFormat', format: 'TEXT' })
    expect(s.draft.header).toEqual({ format: 'TEXT', text: '', hasVariable: false })
  })

  it('setHeaderFormat null remove header e limpa media_assets', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setHeaderFormat', format: 'IMAGE' })
    s = templateDraftReducer(s, { type: 'setHeaderMedia', path: 'org1/h.png', previewUrl: 'https://x/h.png' })
    s = templateDraftReducer(s, { type: 'setHeaderFormat', format: null })
    expect(s.draft.header).toBeNull()
    expect(s.mediaAssets.header).toBeUndefined()
  })

  it('setHeaderMedia grava path/previewUrl e zera exampleHandle (precisa reenviar pra Meta)', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setHeaderFormat', format: 'IMAGE' })
    s = templateDraftReducer(s, { type: 'setHeaderMedia', path: 'org1/h.png', previewUrl: 'https://x/h.png' })
    expect(s.mediaAssets).toEqual({ header: 'org1/h.png', headerPreviewUrl: 'https://x/h.png' })
    expect(s.draft.header).toEqual({ format: 'IMAGE', exampleHandle: undefined })
  })

  it('setBody atualiza o corpo', () => {
    const s = templateDraftReducer(emptyDraft(), { type: 'setBody', text: 'Olá {{1}}' })
    expect(s.draft.body).toBe('Olá {{1}}')
  })

  it('addButton/updateButton/removeButton', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'addButton', button: { kind: 'QUICK_REPLY', text: 'Ok' } })
    expect(s.draft.buttons).toHaveLength(1)
    s = templateDraftReducer(s, { type: 'updateButton', index: 0, button: { kind: 'QUICK_REPLY', text: 'Confirmar' } })
    expect(s.draft.buttons[0]).toEqual({ kind: 'QUICK_REPLY', text: 'Confirmar' })
    s = templateDraftReducer(s, { type: 'removeButton', index: 0 })
    expect(s.draft.buttons).toHaveLength(0)
  })

  it('setIsCarousel true cria 2 cards vazios e limpa buttons; false zera cards', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'addButton', button: { kind: 'QUICK_REPLY', text: 'Ok' } })
    s = templateDraftReducer(s, { type: 'setIsCarousel', value: true })
    expect(s.draft.isCarousel).toBe(true)
    expect(s.draft.cards).toHaveLength(2)
    expect(s.draft.buttons).toHaveLength(0)
    expect(s.mediaAssets.cards).toEqual([undefined, undefined])
    s = templateDraftReducer(s, { type: 'setIsCarousel', value: false })
    expect(s.draft.isCarousel).toBe(false)
    expect(s.draft.cards).toHaveLength(0)
  })

  it('addCard respeita o teto de 10; removeCard respeita o mínimo de 2', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    for (let i = 0; i < 10; i++) s = templateDraftReducer(s, { type: 'addCard' })
    expect(s.draft.cards.length).toBe(10) // 2 iniciais + 10 tentativas, travado em 10
    const beyond = templateDraftReducer(s, { type: 'addCard' })
    expect(beyond.draft.cards.length).toBe(10)

    let s2 = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    s2 = templateDraftReducer(s2, { type: 'removeCard', index: 0 })
    expect(s2.draft.cards.length).toBe(2) // não desce de 2
  })

  it('setCardMedia grava path/previewUrl do card certo e zera o exampleHandle dele', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    s = templateDraftReducer(s, { type: 'updateCard', index: 0, card: { header: { format: 'IMAGE' }, body: 'c1', buttons: [] } })
    s = templateDraftReducer(s, { type: 'setCardMedia', index: 0, path: 'org1/c0.png', previewUrl: 'https://x/c0.png' })
    expect(s.mediaAssets.cards?.[0]).toBe('org1/c0.png')
    expect(s.draft.cards[0].header).toEqual({ format: 'IMAGE', exampleHandle: undefined })
  })

  it('load substitui o estado inteiro (usado ao abrir o modal com um template existente)', () => {
    const loaded = { draft: { ...emptyDraft().draft, body: 'já existente' }, mediaAssets: { header: 'org1/x.png' } }
    const s = templateDraftReducer(emptyDraft(), { type: 'load', state: loaded })
    expect(s).toEqual(loaded)
  })
})
```

- [x] **Passo 3:** `pnpm vitest run src/features/whatsapp/lib` — esperado 9 `ok`. `pnpm build` — 0 erro novo.

---

## Task 2: `uploadTemplateMedia.ts` — upload de mídia pro bucket `whatsapp-template-media`

**Arquivos:**
- Criar: `src/features/whatsapp/lib/uploadTemplateMedia.ts`
- Teste: `src/features/whatsapp/lib/__tests__/uploadTemplateMedia.test.ts`

- [x] **Passo 1: Escrever o módulo** (mesmo padrão de `uploadCarouselImage`/`signCampaignMediaUrl` em `CampaignCreateModal.tsx:1100-1122,225-233`, adaptado pro bucket/limites de template)

```ts
// src/features/whatsapp/lib/uploadTemplateMedia.ts
//
// Upload direto pro bucket privado whatsapp-template-media (migration 533) --
// mesmo padrão já estabelecido em CampaignCreateModal.tsx (uploadCarouselImage
// + signCampaignMediaUrl): valida tamanho/MIME no client, sobe direto via
// client do Supabase Storage (sem Edge Function no meio), gera signed URL só
// pra exibir no preview local. O path (não a signed URL) é o que vai pro
// backend em media_assets -- o backend baixa o arquivo de novo no
// submit/edit pra gerar o header_handle da Meta (Bloco 4a).

import { supabase } from '@/shared/lib/supabase'

export type TemplateMediaFormat = 'IMAGE' | 'VIDEO' | 'DOCUMENT'

const MAX_SIZE_BYTES: Record<TemplateMediaFormat, number> = {
  IMAGE: 5 * 1024 * 1024, VIDEO: 16 * 1024 * 1024, DOCUMENT: 20 * 1024 * 1024,
}
// Bucket whatsapp-template-media NÃO inclui image/gif (diferente de
// campaign-media) -- confirmado na migration 533.
const ALLOWED_MIME: Record<TemplateMediaFormat, Set<string>> = {
  IMAGE: new Set(['image/jpeg', 'image/png', 'image/webp']),
  VIDEO: new Set(['video/mp4']),
  DOCUMENT: new Set(['application/pdf']),
}
const FORMAT_LABEL: Record<TemplateMediaFormat, string> = { IMAGE: 'imagem', VIDEO: 'vídeo', DOCUMENT: 'documento' }

export interface UploadedTemplateMedia {
  path: string
  previewUrl: string
}

export async function uploadTemplateMedia(orgId: string, file: File, format: TemplateMediaFormat, slot: string): Promise<UploadedTemplateMedia> {
  if (file.size > MAX_SIZE_BYTES[format]) {
    const maxMb = MAX_SIZE_BYTES[format] / 1024 / 1024
    throw new Error(`Arquivo muito grande (${(file.size / 1024 / 1024).toFixed(1)} MB). Máximo pra ${FORMAT_LABEL[format]}: ${maxMb} MB.`)
  }
  if (!ALLOWED_MIME[format].has(file.type)) {
    throw new Error(`Formato não suportado pra ${FORMAT_LABEL[format]}.`)
  }
  const ext = file.name.split('.').pop() ?? 'bin'
  const path = `${orgId}/${slot}-${Date.now()}.${ext}`
  const { error: uploadErr } = await supabase.storage.from('whatsapp-template-media').upload(path, file, { contentType: file.type, upsert: false })
  if (uploadErr) throw new Error(`Erro ao enviar arquivo: ${uploadErr.message}`)
  const { data, error: signErr } = await supabase.storage.from('whatsapp-template-media').createSignedUrl(path, 3600)
  if (signErr || !data?.signedUrl) throw new Error(`Erro ao gerar preview: ${signErr?.message ?? 'signedUrl ausente'}`)
  return { path, previewUrl: data.signedUrl }
}
```

- [x] **Passo 2: Testes** (mockar `@/shared/lib/supabase` — ver como outro teste do projeto já mocka esse módulo, se existir algum; senão, mockar com `vi.mock`)

```ts
// src/features/whatsapp/lib/__tests__/uploadTemplateMedia.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { uploadTemplateMedia } from '../uploadTemplateMedia'

const uploadMock = vi.fn()
const createSignedUrlMock = vi.fn()

vi.mock('@/shared/lib/supabase', () => ({
  supabase: {
    storage: {
      from: () => ({ upload: (...args: unknown[]) => uploadMock(...args), createSignedUrl: (...args: unknown[]) => createSignedUrlMock(...args) }),
    },
  },
}))

function fakeFile(sizeBytes: number, type: string, name = 'x.png'): File {
  return new File([new Uint8Array(sizeBytes)], name, { type })
}

describe('uploadTemplateMedia', () => {
  beforeEach(() => {
    uploadMock.mockReset().mockResolvedValue({ error: null })
    createSignedUrlMock.mockReset().mockResolvedValue({ data: { signedUrl: 'https://x/signed' }, error: null })
  })

  it('imagem dentro do limite e MIME permitido faz upload e devolve path+previewUrl', async () => {
    const result = await uploadTemplateMedia('org1', fakeFile(1024, 'image/png'), 'IMAGE', 'header')
    expect(result.previewUrl).toBe('https://x/signed')
    expect(result.path).toMatch(/^org1\/header-\d+\.png$/)
    expect(uploadMock).toHaveBeenCalledTimes(1)
  })

  it('imagem maior que 5MB é rejeitada antes de tentar upload', async () => {
    await expect(uploadTemplateMedia('org1', fakeFile(6 * 1024 * 1024, 'image/png'), 'IMAGE', 'header')).rejects.toThrow(/muito grande/)
    expect(uploadMock).not.toHaveBeenCalled()
  })

  it('MIME não permitido (gif) é rejeitado -- bucket não inclui image/gif', async () => {
    await expect(uploadTemplateMedia('org1', fakeFile(100, 'image/gif'), 'IMAGE', 'header')).rejects.toThrow(/não suportado/)
  })

  it('vídeo até 16MB com MIME video/mp4 é aceito', async () => {
    const result = await uploadTemplateMedia('org1', fakeFile(15 * 1024 * 1024, 'video/mp4', 'v.mp4'), 'VIDEO', 'header')
    expect(result.path).toMatch(/\.mp4$/)
  })

  it('documento maior que 20MB é rejeitado', async () => {
    await expect(uploadTemplateMedia('org1', fakeFile(21 * 1024 * 1024, 'application/pdf', 'd.pdf'), 'DOCUMENT', 'header')).rejects.toThrow(/muito grande/)
  })

  it('falha no upload propaga mensagem clara', async () => {
    uploadMock.mockResolvedValue({ error: { message: 'bucket cheio' } })
    await expect(uploadTemplateMedia('org1', fakeFile(100, 'image/png'), 'IMAGE', 'header')).rejects.toThrow(/bucket cheio/)
  })
})
```

- [x] **Passo 3:** `pnpm vitest run src/features/whatsapp/lib` — esperado +6 `ok` (15 total com Task 1).

---

## Task 3: Estender `previewAdapters.fromTemplate` com override de mídia local (toca o Bloco 3)

**Arquivos:**
- Modificar: `src/features/campaigns/components/preview/previewAdapters.ts`
- Modificar: `src/features/campaigns/components/preview/__tests__/previewAdapters.test.ts`

**Por quê**: antes de submeter um template pra Meta, a mídia enviada só existe como signed URL local (`mediaAssets.headerPreviewUrl`/`cardsPreviewUrls`) — `parsed.header.exampleHandle` fica `undefined` até o backend resolver no submit/edit (Bloco 4a). Sem essa extensão, o estúdio mostraria sempre o placeholder "Imagem do cabeçalho" mesmo com uma imagem de verdade já selecionada.

- [x] **Passo 1:** Ler o arquivo real (já conhecido desta sessão, Bloco 3) e adicionar 2 parâmetros opcionais à assinatura de `fromTemplate`, sem quebrar as chamadas com 1-2 argumentos já existentes (`TemplateEditorModal.tsx`, `CampaignCreateModal.tsx`):
```ts
export function fromTemplate(
  parsed: ParsedTemplate,
  bodyOverride?: string,
  headerMediaUrlOverride?: string,
  cardMediaUrlOverrides?: (string | undefined)[],
): PreviewMessage {
  const body = bodyOverride ?? parsed.body

  if (parsed.isCarousel) {
    return {
      kind: 'carousel',
      body,
      cards: parsed.cards.map((card, i): PreviewCard => ({
        header: card.header ? mediaHeaderFromExampleHandle(card.header.format, cardMediaUrlOverrides?.[i] ?? card.header.exampleHandle) : null,
        body: card.body,
        buttons: card.buttons.map(templateButtonToPreview),
      })),
    }
  }

  const header: PreviewHeader | null = parsed.header
    ? parsed.header.format === 'TEXT'
      ? { kind: 'text', text: parsed.header.hasVariable ? parsed.header.text.replace(/\{\{1\}\}/, '[exemplo]') : parsed.header.text }
      : mediaHeaderFromExampleHandle(parsed.header.format, headerMediaUrlOverride ?? parsed.header.exampleHandle)
    : null

  return { kind: 'bubble', header, body, footer: parsed.footer, buttons: parsed.buttons.map(templateButtonToPreview) }
}
```

- [x] **Passo 2:** Adicionar 2 casos de teste novos ao arquivo de teste existente (sem tocar nos 20 já existentes):
```ts
it('headerMediaUrlOverride tem prioridade sobre exampleHandle (preview local antes do submit)', () => {
  const tpl: ParsedTemplate = { ...EMPTY_TEMPLATE, header: { format: 'IMAGE', exampleHandle: 'https://meta.cdn/x.png' } }
  expect(fromTemplate(tpl, undefined, 'https://local.signed/preview.png')).toMatchObject({ header: { kind: 'image', url: 'https://local.signed/preview.png' } })
})

it('cardMediaUrlOverrides aplica por índice, mantendo exampleHandle nos cards sem override', () => {
  const tpl: ParsedTemplate = {
    ...EMPTY_TEMPLATE, isCarousel: true,
    cards: [
      { header: { format: 'IMAGE', exampleHandle: 'https://meta.cdn/a.png' }, body: 'c1', buttons: [] },
      { header: { format: 'IMAGE', exampleHandle: 'https://meta.cdn/b.png' }, body: 'c2', buttons: [] },
    ],
  }
  const result = fromTemplate(tpl, undefined, undefined, ['https://local.signed/a.png', undefined])
  expect(result).toMatchObject({ cards: [{ header: { url: 'https://local.signed/a.png' } }, { header: { url: 'https://meta.cdn/b.png' } }] })
})
```

- [x] **Passo 3:** `pnpm vitest run src/features/campaigns/components/preview` — esperado 22 `ok` (20 existentes + 2 novos). `pnpm build`.

---

## Task 4: `HeaderEditor.tsx` + `FooterEditor.tsx`

**Arquivos:**
- Criar: `src/features/whatsapp/components/template-editor/HeaderEditor.tsx`
- Criar: `src/features/whatsapp/components/template-editor/FooterEditor.tsx`

- [x] **Passo 1: `HeaderEditor.tsx`** (escolha de formato + upload de mídia ou texto com variável; mesmo estilo visual de `ButtonsEditor.tsx`)

```tsx
// src/features/whatsapp/components/template-editor/HeaderEditor.tsx
import { useState } from 'react'
import { Image as ImageIcon, VideoCamera, FileText, X, CircleNotch } from '@phosphor-icons/react'
import { CustomSelect } from '@/shared/ui/custom-select'
import { TEMPLATE_LIMITS } from '@/shared/lib/whatsappTemplate/limits'
import { uploadTemplateMedia, type TemplateMediaFormat } from '../../lib/uploadTemplateMedia'
import type { ParsedTemplate } from '@/shared/lib/whatsappTemplate/types'

type HeaderValue = ParsedTemplate['header']

const FORMAT_OPTIONS = [
  { value: 'none', label: 'Sem cabeçalho' },
  { value: 'TEXT', label: 'Texto' },
  { value: 'IMAGE', label: 'Imagem' },
  { value: 'VIDEO', label: 'Vídeo' },
  { value: 'DOCUMENT', label: 'Documento (PDF)' },
]

export function HeaderEditor({
  value, previewUrl, orgId, disabled, onFormatChange, onTextChange, onMediaUploaded,
}: {
  value: HeaderValue
  previewUrl?: string
  orgId: string
  disabled?: boolean
  onFormatChange: (format: 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | null) => void
  onTextChange: (text: string, hasVariable: boolean) => void
  onMediaUploaded: (path: string, previewUrl: string) => void
}) {
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const format = value?.format ?? 'none'

  async function handleFile(file: File | undefined) {
    if (!file || !value || value.format === 'TEXT') return
    setError(null)
    setUploading(true)
    try {
      const result = await uploadTemplateMedia(orgId, file, value.format as TemplateMediaFormat, 'header')
      onMediaUploaded(result.path, result.previewUrl)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao enviar arquivo')
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="space-y-1.5">
      <label className="text-xs font-semibold">Cabeçalho (opcional)</label>
      <CustomSelect
        value={format}
        onValueChange={v => onFormatChange(v === 'none' ? null : (v as 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT'))}
        options={FORMAT_OPTIONS}
        disabled={disabled}
      />

      {value?.format === 'TEXT' && (
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={value.text}
            onChange={e => onTextChange(e.target.value, /\{\{1\}\}/.test(e.target.value))}
            maxLength={TEMPLATE_LIMITS.header.textChars}
            placeholder="Ex: Confirmação de {{1}}"
            disabled={disabled}
            className="flex-1 border rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
          />
          <span className="text-[10px] text-muted-foreground flex-shrink-0">{value.text.length}/{TEMPLATE_LIMITS.header.textChars}</span>
        </div>
      )}

      {value && value.format !== 'TEXT' && (
        <div className="flex items-center gap-2">
          <input type="file" id="header-media-input" className="hidden" accept={value.format === 'IMAGE' ? 'image/jpeg,image/png,image/webp' : value.format === 'VIDEO' ? 'video/mp4' : 'application/pdf'} onChange={e => handleFile(e.target.files?.[0])} />
          <label
            htmlFor="header-media-input"
            className="w-16 h-16 rounded-lg border-2 border-dashed border-border flex items-center justify-center overflow-hidden flex-shrink-0 cursor-pointer hover:border-brand-blue/40 transition-colors"
          >
            {uploading ? <CircleNotch size={18} className="animate-spin text-muted-foreground" />
              : previewUrl ? (value.format === 'IMAGE' ? <img src={previewUrl} alt="" className="w-full h-full object-cover" /> : <FileText size={18} className="text-muted-foreground" />)
              : value.format === 'IMAGE' ? <ImageIcon size={18} className="text-muted-foreground" />
              : value.format === 'VIDEO' ? <VideoCamera size={18} className="text-muted-foreground" />
              : <FileText size={18} className="text-muted-foreground" />}
          </label>
          <p className="text-[10px] text-muted-foreground">
            {value.format === 'IMAGE' && 'JPEG/PNG/WebP, até 5 MB'}
            {value.format === 'VIDEO' && 'MP4, até 16 MB'}
            {value.format === 'DOCUMENT' && 'PDF, até 20 MB'}
          </p>
        </div>
      )}
      {error && <p className="text-[10px] text-destructive flex items-center gap-1"><X size={10} /> {error}</p>}
    </div>
  )
}
```

- [x] **Passo 2: `FooterEditor.tsx`**

```tsx
// src/features/whatsapp/components/template-editor/FooterEditor.tsx
import { TEMPLATE_LIMITS } from '@/shared/lib/whatsappTemplate/limits'

export function FooterEditor({ value, disabled, onChange }: { value: string | null; disabled?: boolean; onChange: (text: string | null) => void }) {
  return (
    <div className="space-y-1">
      <label className="text-xs font-semibold">Rodapé (opcional)</label>
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={value ?? ''}
          onChange={e => onChange(e.target.value || null)}
          maxLength={TEMPLATE_LIMITS.footer.chars}
          placeholder="Ex: Esta é uma mensagem automática"
          disabled={disabled}
          className="flex-1 border rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
        />
        <span className="text-[10px] text-muted-foreground flex-shrink-0">{(value ?? '').length}/{TEMPLATE_LIMITS.footer.chars}</span>
      </div>
    </div>
  )
}
```

- [x] **Passo 3:** `pnpm build` — confirmar 0 erro (ainda sem consumidor, exceto entre si; usados na Task 9).

---

## Task 5: `TemplateButtonsEditor.tsx` — até 10 botões em 4 tipos

**Arquivos:**
- Criar: `src/features/whatsapp/components/template-editor/TemplateButtonsEditor.tsx`

- [x] **Passo 1: Escrever o componente** (grupos "Respostas rápidas" e "Ações", contadores por tipo, menu só oferece o tipo que ainda cabe — mesmo espírito de `ButtonsEditor.tsx`)

```tsx
// src/features/whatsapp/components/template-editor/TemplateButtonsEditor.tsx
import { Plus, Trash, Link as LinkIcon, Phone, Copy, ChatCircleDots } from '@phosphor-icons/react'
import { TEMPLATE_LIMITS } from '@/shared/lib/whatsappTemplate/limits'
import type { ParsedButton } from '@/shared/lib/whatsappTemplate/types'

const KIND_META: Record<ParsedButton['kind'], { label: string; icon: typeof ChatCircleDots; max: keyof typeof TEMPLATE_LIMITS.buttons }> = {
  QUICK_REPLY: { label: 'Resposta rápida', icon: ChatCircleDots, max: 'maxQuickReply' },
  URL: { label: 'Link', icon: LinkIcon, max: 'maxUrl' },
  PHONE_NUMBER: { label: 'Telefone', icon: Phone, max: 'maxPhoneNumber' },
  COPY_CODE: { label: 'Copiar código', icon: Copy, max: 'maxCopyCode' },
}

function emptyButton(kind: ParsedButton['kind']): ParsedButton {
  switch (kind) {
    case 'QUICK_REPLY': return { kind, text: 'Opção' }
    case 'URL': return { kind, text: 'Ver mais', url: 'https://', hasVariable: false }
    case 'PHONE_NUMBER': return { kind, text: 'Ligar', phoneNumber: '' }
    case 'COPY_CODE': return { kind, text: 'Copiar código', example: [''] }
  }
}

export function TemplateButtonsEditor({
  buttons, disabled, onAdd, onUpdate, onRemove,
}: {
  buttons: ParsedButton[]
  disabled?: boolean
  onAdd: (button: ParsedButton) => void
  onUpdate: (index: number, button: ParsedButton) => void
  onRemove: (index: number) => void
}) {
  const counts = { QUICK_REPLY: 0, URL: 0, PHONE_NUMBER: 0, COPY_CODE: 0 }
  buttons.forEach(b => counts[b.kind]++)
  const atTotalLimit = buttons.length >= TEMPLATE_LIMITS.buttons.maxTotal
  const availableKinds = (Object.keys(KIND_META) as ParsedButton['kind'][]).filter(k => counts[k] < TEMPLATE_LIMITS.buttons[KIND_META[k].max])

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-semibold text-muted-foreground">Botões ({buttons.length}/{TEMPLATE_LIMITS.buttons.maxTotal})</p>
        {!atTotalLimit && availableKinds.length > 0 && !disabled && (
          <div className="flex gap-1">
            {availableKinds.map(k => (
              <button key={k} type="button" onClick={() => onAdd(emptyButton(k))} className="flex items-center gap-1 text-[10px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors px-1.5 py-0.5 rounded-md border border-brand-blue/20">
                <Plus size={9} /> {KIND_META[k].label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-2">
        {buttons.map((btn, idx) => {
          const meta = KIND_META[btn.kind]
          const Icon = meta.icon
          const labelOverLimit = btn.text.length > TEMPLATE_LIMITS.buttons.textChars
          return (
            <div key={idx} className="flex items-start gap-2 p-2.5 rounded-xl border bg-muted/20">
              <Icon size={14} className="text-muted-foreground mt-1.5 flex-shrink-0" />
              <div className="flex-1 space-y-1.5 min-w-0">
                <div className="flex items-center gap-1.5">
                  <input
                    type="text" value={btn.text} disabled={disabled}
                    onChange={e => onUpdate(idx, { ...btn, text: e.target.value } as ParsedButton)}
                    placeholder="Texto do botão"
                    className={`flex-1 border rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 ${labelOverLimit ? 'border-destructive focus:ring-destructive/30' : 'border-input focus:ring-brand-blue/30'}`}
                  />
                  <span className={`text-[10px] flex-shrink-0 ${labelOverLimit ? 'text-destructive font-semibold' : 'text-muted-foreground'}`}>{btn.text.length}/{TEMPLATE_LIMITS.buttons.textChars}</span>
                </div>
                {btn.kind === 'URL' && (
                  <input
                    type="text" value={btn.url} disabled={disabled}
                    onChange={e => onUpdate(idx, { ...btn, url: e.target.value, hasVariable: /\{\{1\}\}/.test(e.target.value) })}
                    placeholder="https://exemplo.com/{{1}} (variável opcional só no fim)"
                    className="w-full border rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
                  />
                )}
                {btn.kind === 'PHONE_NUMBER' && (
                  <input
                    type="text" value={btn.phoneNumber} disabled={disabled}
                    onChange={e => onUpdate(idx, { ...btn, phoneNumber: e.target.value })}
                    placeholder="+5581999999999"
                    className="w-full border rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
                  />
                )}
                {btn.kind === 'COPY_CODE' && (
                  <input
                    type="text" value={btn.example[0] ?? ''} disabled={disabled} maxLength={TEMPLATE_LIMITS.buttons.copyCodeChars}
                    onChange={e => onUpdate(idx, { ...btn, example: [e.target.value] })}
                    placeholder="Código a copiar, ex: BLACK20"
                    className="w-full border rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
                  />
                )}
              </div>
              {!disabled && (
                <button type="button" onClick={() => onRemove(idx)} className="p-1.5 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors flex-shrink-0" title="Remover botão">
                  <Trash size={13} />
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
```

- [x] **Passo 2:** `pnpm build` — confirmar 0 erro.

---

## Task 6: `CarouselCardsEditor.tsx` — 2-10 cards

**Arquivos:**
- Criar: `src/features/whatsapp/components/template-editor/CarouselCardsEditor.tsx`

- [x] **Passo 1: Escrever o componente** (cada card: mídia obrigatória via `uploadTemplateMedia`, corpo ≤160 chars, até 2 botões QUICK_REPLY/URL)

```tsx
// src/features/whatsapp/components/template-editor/CarouselCardsEditor.tsx
import { useState } from 'react'
import { Plus, Trash, Image as ImageIcon, CircleNotch } from '@phosphor-icons/react'
import { TEMPLATE_LIMITS } from '@/shared/lib/whatsappTemplate/limits'
import { uploadTemplateMedia } from '../../lib/uploadTemplateMedia'
import type { ParsedCard, ParsedButton } from '@/shared/lib/whatsappTemplate/types'

function emptyCardButton(): ParsedButton {
  return { kind: 'QUICK_REPLY', text: 'Quero esta' }
}

export function CarouselCardsEditor({
  cards, previewUrls, orgId, disabled, onAddCard, onRemoveCard, onUpdateCard, onCardMediaUploaded,
}: {
  cards: ParsedCard[]
  previewUrls: (string | undefined)[]
  orgId: string
  disabled?: boolean
  onAddCard: () => void
  onRemoveCard: (index: number) => void
  onUpdateCard: (index: number, card: ParsedCard) => void
  onCardMediaUploaded: (index: number, path: string, previewUrl: string) => void
}) {
  const [uploadingIdx, setUploadingIdx] = useState<number | null>(null)
  const [uploadError, setUploadError] = useState<{ idx: number; message: string } | null>(null)
  const lim = TEMPLATE_LIMITS.carousel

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
    <div className="space-y-2">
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
          const buttons = card.buttons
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

              <div className="flex items-center gap-1.5">
                <textarea
                  value={card.body} disabled={disabled} rows={2}
                  onChange={e => onUpdateCard(idx, { ...card, body: e.target.value })}
                  placeholder="Texto do card"
                  className={`flex-1 border rounded-lg px-2 py-1 text-[11px] bg-background resize-none focus:outline-none focus:ring-2 ${bodyOverLimit ? 'border-destructive' : 'border-input focus:ring-brand-blue/30'}`}
                />
              </div>
              <p className={`text-[9px] text-right ${bodyOverLimit ? 'text-destructive' : 'text-muted-foreground'}`}>{card.body.length}/{lim.cardBodyChars}</p>

              <div className="space-y-1">
                {buttons.map((b, bi) => (
                  <div key={bi} className="flex items-center gap-1">
                    <input
                      type="text" value={b.text} disabled={disabled}
                      onChange={e => onUpdateCard(idx, { ...card, buttons: buttons.map((bb, i) => i === bi ? { ...bb, text: e.target.value } as ParsedButton : bb) })}
                      className="flex-1 border rounded-md px-1.5 py-1 text-[10px] bg-background"
                      placeholder="Texto do botão"
                    />
                    {b.kind === 'URL' && (
                      <input
                        type="text" value={b.url} disabled={disabled}
                        onChange={e => onUpdateCard(idx, { ...card, buttons: buttons.map((bb, i) => i === bi && bb.kind === 'URL' ? { ...bb, url: e.target.value } : bb) })}
                        className="flex-1 border rounded-md px-1.5 py-1 text-[10px] bg-background"
                        placeholder="URL"
                      />
                    )}
                    {!disabled && (
                      <button type="button" onClick={() => onUpdateCard(idx, { ...card, buttons: buttons.filter((_, i) => i !== bi) })} className="p-1 text-muted-foreground hover:text-destructive">
                        <Trash size={11} />
                      </button>
                    )}
                  </div>
                ))}
                {buttons.length < lim.maxButtonsPerCard && !disabled && (
                  <button type="button" onClick={() => onUpdateCard(idx, { ...card, buttons: [...buttons, emptyCardButton()] })} className="text-[10px] text-brand-blue font-semibold flex items-center gap-1">
                    <Plus size={9} /> Botão
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
```

- [x] **Passo 2:** `pnpm build` — confirmar 0 erro.

---

## Task 7: `TemplateIssuesSummary.tsx` + `TemplateRejectionPanel.tsx` + `AppealGuideDialog.tsx`

**Arquivos:**
- Criar: `src/features/whatsapp/components/template-editor/TemplateIssuesSummary.tsx`
- Criar: `src/features/whatsapp/components/template-editor/TemplateRejectionPanel.tsx`
- Criar: `src/features/whatsapp/components/template-editor/AppealGuideDialog.tsx`

- [x] **Passo 1: `TemplateIssuesSummary.tsx`**

```tsx
// src/features/whatsapp/components/template-editor/TemplateIssuesSummary.tsx
import { Warning } from '@phosphor-icons/react'
import type { TemplateValidationIssue } from '@/shared/lib/whatsappTemplate/validate'

export function TemplateIssuesSummary({ issues }: { issues: TemplateValidationIssue[] }) {
  if (issues.length === 0) return null
  return (
    <div className="rounded-lg border border-amber-300/70 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-900/50 px-3 py-2 space-y-1">
      <p className="text-[11px] font-semibold text-amber-800 dark:text-amber-400 flex items-center gap-1">
        <Warning size={12} /> {issues.length} {issues.length === 1 ? 'pendência' : 'pendências'} antes de enviar
      </p>
      <ul className="text-[11px] text-amber-700 dark:text-amber-400 list-disc list-inside space-y-0.5">
        {issues.map((issue, i) => <li key={i}>{issue.message}</li>)}
      </ul>
    </div>
  )
}
```

- [x] **Passo 2: `AppealGuideDialog.tsx`** (guia de 3 passos, copia o nome do template, abre WhatsApp Manager, confirma via `request_appeal`)

```tsx
// src/features/whatsapp/components/template-editor/AppealGuideDialog.tsx
import { useState } from 'react'
import { toast } from 'sonner'
import { Copy, ArrowSquareOut, CircleNotch } from '@phosphor-icons/react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'
import { callTemplatesEdge } from '../../lib/templatesEdgeClient'

export function AppealGuideDialog({
  open, onClose, templateId, templateName, onAppealRequested,
}: {
  open: boolean
  onClose: () => void
  templateId: string
  templateName: string
  onAppealRequested: () => void
}) {
  const [confirming, setConfirming] = useState(false)

  function copyName() {
    navigator.clipboard.writeText(templateName)
    toast.success('Nome copiado')
  }

  async function handleConfirm() {
    setConfirming(true)
    try {
      await callTemplatesEdge({ action: 'request_appeal', template_id: templateId })
      toast.success('Contestação registrada -- acompanhe o status no WhatsApp Manager')
      onAppealRequested()
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao registrar contestação')
    } finally {
      setConfirming(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose() }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Contestar rejeição na Meta</DialogTitle></DialogHeader>
        <ol className="space-y-3 text-xs">
          <li className="flex items-start gap-2">
            <span className="font-bold text-brand-blue flex-shrink-0">1.</span>
            <span>
              Copie o nome do template: <strong>{templateName}</strong>{' '}
              <button type="button" onClick={copyName} className="inline-flex items-center gap-1 text-brand-blue underline"><Copy size={11} /> copiar</button>
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="font-bold text-brand-blue flex-shrink-0">2.</span>
            <span>
              Abra o WhatsApp Manager, encontre o template pelo nome e clique em "Solicitar revisão", justificando o motivo.{' '}
              <a href="https://business.facebook.com/wa/manage/message-templates/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand-blue underline">
                Abrir <ArrowSquareOut size={11} />
              </a>
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="font-bold text-brand-blue flex-shrink-0">3.</span>
            <span>A resposta da Meta costuma levar 24-48h, sem prazo garantido. Clique em "Já solicitei a revisão" abaixo pra marcar como em andamento aqui no DizPara.</span>
          </li>
        </ol>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={confirming}>Cancelar</Button>
          <Button onClick={handleConfirm} disabled={confirming}>
            {confirming && <CircleNotch size={14} className="animate-spin" />} Já solicitei a revisão
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
```

- [x] **Passo 3: `TemplateRejectionPanel.tsx`** (substitui o bloco estático em `TemplateEditorModal.tsx:511-528`, usa `translateRejectionReason`)

```tsx
// src/features/whatsapp/components/template-editor/TemplateRejectionPanel.tsx
import { useState } from 'react'
import { translateRejectionReason } from '@/shared/lib/whatsappTemplate/rejection'
import { AppealGuideDialog } from './AppealGuideDialog'

export function TemplateRejectionPanel({
  templateId, templateName, rejectionReason, rejectionRecommendation, appealRequestedAt, onAppealRequested,
}: {
  templateId: string
  templateName: string
  rejectionReason: string | null
  rejectionRecommendation: string | null
  appealRequestedAt: string | null
  onAppealRequested: () => void
}) {
  const [guideOpen, setGuideOpen] = useState(false)
  const { label, hint } = translateRejectionReason(rejectionReason)

  return (
    <div className="rounded-lg border border-red-300/70 bg-red-50 dark:bg-red-950/30 dark:border-red-900/50 px-3 py-2 space-y-1.5">
      <p className="text-[11px] text-red-700 dark:text-red-400">
        <strong>Rejeitado pela Meta: {label}.</strong> {rejectionRecommendation ?? hint}
      </p>
      {appealRequestedAt ? (
        <p className="text-[11px] text-red-600 dark:text-red-500 font-medium">
          Contestação em andamento desde {new Date(appealRequestedAt).toLocaleDateString('pt-BR')} -- acompanhe no WhatsApp Manager.
        </p>
      ) : (
        <button type="button" onClick={() => setGuideOpen(true)} className="text-[11px] font-medium text-red-700 dark:text-red-400 underline">
          Contestar decisão na Meta →
        </button>
      )}
      <AppealGuideDialog open={guideOpen} onClose={() => setGuideOpen(false)} templateId={templateId} templateName={templateName} onAppealRequested={onAppealRequested} />
    </div>
  )
}
```

- [x] **Passo 4:** `pnpm build` — confirmar 0 erro.

---

## Task 8: Estender `templatesEdgeClient.ts` (`media_assets` + `request_appeal`)

**Arquivos:**
- Modificar: `src/features/whatsapp/lib/templatesEdgeClient.ts`

- [x] **Passo 1:** Estender `TemplatesEdgeRequest`:
```ts
export type TemplatesEdgeRequest =
  | {
      action: 'create'
      instance_id: string
      name: string
      language: string
      category: WhatsAppTemplateCategory
      parameter_format?: WhatsAppTemplateParameterFormat
      components: Record<string, unknown>[]
      variable_map: string[]
      media_assets?: Record<string, unknown>
    }
  | { action: 'submit'; template_id: string }
  | { action: 'sync'; instance_id: string }
  | { action: 'delete'; template_id: string }
  | {
      action: 'edit'
      template_id: string
      components: Record<string, unknown>[]
      variable_map: string[]
      category: WhatsAppTemplateCategory
      media_assets?: Record<string, unknown>
    }
  | { action: 'request_appeal'; template_id: string }
```
(`media_assets` fica como `Record<string, unknown>` solto de propósito — o backend já faz sua própria validação de forma; não vale a pena acoplar o tipo exato do frontend ao formato interno do backend.)

- [x] **Passo 2:** `pnpm build` — confirmar 0 erro.

---

## Task 9: Reescrever `TemplateEditorModal.tsx` como contêiner do estúdio

**Arquivos:**
- Modificar: `src/features/whatsapp/components/TemplateEditorModal.tsx`

- [x] **Passo 1:** Ler o arquivo real por completo (562 linhas, já reproduzido integralmente nesta sessão para escrever este plano — confirmar que não mudou desde então).

- [x] **Passo 2:** Trocar os imports do topo — manter TUDO que já existe (nome/idioma/categoria/corpo continuam com a MESMA lógica de hoje, incluindo a inserção de variável por clique e a checagem de sequência `{{1}},{{2}}...`) e adicionar:
```tsx
import { useReducer } from 'react' // adicionar ao import de 'react' já existente
import { emptyDraft, templateDraftReducer, type TemplateDraftState } from '../lib/templateDraft'
import { buildTemplateComponents } from '@/shared/lib/whatsappTemplate/build'
import { validateTemplateForSubmit } from '@/shared/lib/whatsappTemplate/validate'
import { summarizeTemplate } from '@/shared/lib/whatsappTemplate/summary'
import { HeaderEditor } from './template-editor/HeaderEditor'
import { FooterEditor } from './template-editor/FooterEditor'
import { TemplateButtonsEditor } from './template-editor/TemplateButtonsEditor'
import { CarouselCardsEditor } from './template-editor/CarouselCardsEditor'
import { TemplateIssuesSummary } from './template-editor/TemplateIssuesSummary'
import { TemplateRejectionPanel } from './template-editor/TemplateRejectionPanel'
import { useOrg } from '@/app/providers/OrgContext' // confirmar o path real do hook antes de colar -- usado só pra obter org.id pro upload de mídia
```

- [x] **Passo 3:** Adicionar o `useReducer` do rascunho rico, carregado a partir do `template.components` existente (reusa `parseTemplateComponents`, já importado) — manter os 9 `useState` de nome/idioma/categoria/corpo COMO ESTÃO (não modificar essa parte, ela já funciona e é testada):
```tsx
const [draftState, dispatchDraft] = useReducer(templateDraftReducer, emptyDraft())
const { org } = useOrg()

useEffect(() => {
  if (!open) return
  if (template) {
    const parsed = parseTemplateComponents(template.components as unknown[])
    const assets = (template.media_assets ?? {}) as TemplateDraftState['mediaAssets']
    dispatchDraft({ type: 'load', state: { draft: parsed, mediaAssets: assets } })
  } else {
    dispatchDraft({ type: 'load', state: emptyDraft() })
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [open, template])
```

- [x] **Passo 4:** Trocar `buildComponents()` (linhas 213-219) pra combinar o corpo (que já é gerenciado pelos `useState` existentes) com o resto do rascunho rico gerenciado pelo reducer:
```tsx
function buildComponents(): Record<string, unknown>[] {
  const bodyComponent = {
    ...draftState.draft,
    body: bodyText.trim(),
    bodyExample: exampleValues.map(v => v.trim()),
  }
  return buildTemplateComponents(bodyComponent) as Record<string, unknown>[]
}
```

- [x] **Passo 5:** Em `persist()` (linhas 227-268), passar `media_assets` (só os paths, nunca as preview URLs locais) nas 2 chamadas que hoje faltam esse campo:
```ts
const mediaAssetsForBackend = {
  ...(draftState.mediaAssets.header ? { header: draftState.mediaAssets.header } : {}),
  ...(draftState.mediaAssets.cards ? { cards: draftState.mediaAssets.cards } : {}),
}
// dentro do branch isEditableInPlace (UPDATE direto): adicionar media_assets: mediaAssetsForBackend ao payload do .update(...)
// dentro do branch isMetaEditable (action:'edit'): adicionar media_assets: mediaAssetsForBackend
// dentro do branch de criação (action:'create'): adicionar media_assets: mediaAssetsForBackend
```

- [x] **Passo 6:** Adicionar validação em tempo real (não bloqueante, só informativa) antes do JSX de botões do rodapé:
```tsx
const fullDraftForValidation = { ...draftState.draft, body: bodyText.trim(), bodyExample: exampleValues.map(v => v.trim()) }
const issues = useMemo(() => validateTemplateForSubmit(fullDraftForValidation, { category }), [fullDraftForValidation, category])
const summary = useMemo(() => summarizeTemplate(fullDraftForValidation), [fullDraftForValidation])
```

- [x] **Passo 7:** No JSX, adicionar (nesta ordem, entre o campo de categoria e o campo de corpo já existentes):
```tsx
<HeaderEditor
  value={draftState.draft.header}
  previewUrl={draftState.mediaAssets.headerPreviewUrl}
  orgId={org!.id}
  disabled={readOnly || busy}
  onFormatChange={format => dispatchDraft({ type: 'setHeaderFormat', format })}
  onTextChange={(text, hasVariable) => dispatchDraft({ type: 'setHeaderText', text, hasVariable })}
  onMediaUploaded={(path, previewUrl) => dispatchDraft({ type: 'setHeaderMedia', path, previewUrl })}
/>
```
Depois do campo de corpo/variáveis já existente, adicionar:
```tsx
<FooterEditor value={draftState.draft.footer} disabled={readOnly || busy} onChange={text => dispatchDraft({ type: 'setFooter', text })} />

<div className="flex items-center gap-2">
  <label className="text-xs font-semibold">Tipo</label>
  <CustomSelect
    value={draftState.draft.isCarousel ? 'carousel' : 'standard'}
    onValueChange={v => dispatchDraft({ type: 'setIsCarousel', value: v === 'carousel' })}
    options={[{ value: 'standard', label: 'Padrão' }, { value: 'carousel', label: 'Carrossel (só Marketing)', }]}
    disabled={readOnly || busy || category !== 'MARKETING'}
  />
</div>

{draftState.draft.isCarousel ? (
  <CarouselCardsEditor
    cards={draftState.draft.cards}
    previewUrls={draftState.mediaAssets.cardsPreviewUrls ?? []}
    orgId={org!.id}
    disabled={readOnly || busy}
    onAddCard={() => dispatchDraft({ type: 'addCard' })}
    onRemoveCard={index => dispatchDraft({ type: 'removeCard', index })}
    onUpdateCard={(index, card) => dispatchDraft({ type: 'updateCard', index, card })}
    onCardMediaUploaded={(index, path, previewUrl) => dispatchDraft({ type: 'setCardMedia', index, path, previewUrl })}
  />
) : (
  <TemplateButtonsEditor
    buttons={draftState.draft.buttons}
    disabled={readOnly || busy}
    onAdd={button => dispatchDraft({ type: 'addButton', button })}
    onUpdate={(index, button) => dispatchDraft({ type: 'updateButton', index, button })}
    onRemove={index => dispatchDraft({ type: 'removeButton', index })}
  />
)}

<TemplateIssuesSummary issues={issues} />
```

- [x] **Passo 8:** Trocar o bloco estático de rejeição (linhas 511-528) por:
```tsx
{template?.status === 'rejected' && (
  <TemplateRejectionPanel
    templateId={template.id}
    templateName={template.name}
    rejectionReason={template.rejection_reason}
    rejectionRecommendation={template.rejection_recommendation}
    appealRequestedAt={template.appeal_requested_at}
    onAppealRequested={onSaved}
  />
)}
```

- [x] **Passo 9:** Trocar a chamada de preview (linhas 319-320) pra passar as URLs locais de mídia:
```tsx
const previewMessage = useMemo(
  () => fromTemplate(fullDraftForValidation, previewText, draftState.mediaAssets.headerPreviewUrl, draftState.mediaAssets.cardsPreviewUrls),
  [fullDraftForValidation, previewText, draftState.mediaAssets],
)
```

- [x] **Passo 10:** Ajustar `validate()` (linhas 188-211) pra também bloquear salvar/enviar se `issues.length > 0` (a validação antiga só cobria corpo; a nova cobre tudo). Concatenar a mensagem existente com a primeira issue nova, se houver:
```ts
function validate(): string | null {
  // ... todo o corpo existente sem alteração ...
  if (issues.length > 0) return issues[0].message
  return null
}
```

- [x] **Passo 11:** `pnpm build` — resolver qualquer erro de tipo que aparecer (esperado: alguns ajustes de import path, nome exato do hook `useOrg`, campos de `DbWhatsAppTemplate` como `rejection_recommendation`/`appeal_requested_at`/`media_assets` já existem desde a migration 530 — confirmar que o tipo TS já os tem, deve ter, foi conferido no mapeamento do Bloco 4a).

---

## Task 10: `WhatsAppTemplates.tsx` — mostra `imported_count`/`skipped_by_plan` do sync corrigido

**Arquivos:**
- Modificar: `src/features/whatsapp/WhatsAppTemplates.tsx`

**Achado ao vivo (deploy do Bloco 4a, 2026-09-25)**: o `sync` agora importa templates de verdade, mas o toast da UI só lê o campo antigo (`synced_count`) e sempre mostra "N templates atualizados" mesmo quando o que aconteceu foi uma IMPORTAÇÃO — confirmado testando ao vivo (toast disse "0 templates atualizados" com um template novo aparecendo na lista).

- [x] **Passo 1:** Ler o arquivo real por completo (512 linhas, já mapeado — achar `syncAll`/`syncInstance`, linhas 200-234 no mapeamento anterior) e trocar a leitura do resultado da chamada de sync pra usar os campos novos:
```ts
// Onde hoje lê algo como `result.synced_count` pra montar o toast, trocar por:
const updated = asNumber(result.updated_count)
const imported = asNumber(result.imported_count)
const skipped = asNumber(result.skipped_by_plan)
const parts = []
if (updated > 0) parts.push(`${updated} atualizado${updated !== 1 ? 's' : ''}`)
if (imported > 0) parts.push(`${imported} importado${imported !== 1 ? 's' : ''}`)
if (skipped > 0) parts.push(`${skipped} pulado${skipped !== 1 ? 's' : ''} por limite do plano`)
toast.success(parts.length > 0 ? `Sincronização concluída — ${parts.join(', ')}` : 'Sincronização concluída — nada novo')
```
(`asNumber` já está exportado de `templatesEdgeClient.ts` — reusar, não duplicar.)

- [x] **Passo 2:** Confirmar se `WhatsAppTemplates.tsx` já filtra por "Padrão"/"Carrossel" (o mapeamento anterior disse que NÃO existe esse filtro ainda) — adicionar um filtro simples usando `summarizeTemplate` (Bloco 2a) sobre `parseTemplateComponents(tpl.components)`:
```tsx
// Adicionar ao lado do filtro de status existente:
const [typeFilter, setTypeFilter] = useState<'all' | 'standard' | 'carousel'>('all')
// ... no client-side filter do array já buscado (ou incluir na query se preferir client-side simples dado que a página já pagina por status/instância server-side):
const filteredByType = typeFilter === 'all' ? templates : templates.filter(tpl => {
  const parsed = parseTemplateComponents(tpl.components as unknown[])
  return typeFilter === 'carousel' ? parsed.isCarousel : !parsed.isCarousel
})
```
(Ajustar pro padrão real de state/query já usado no arquivo — ler a estrutura exata antes de colar.)

- [x] **Passo 3:** `pnpm build`.

---

## Task 11: Verificação final do Bloco 4b + deploy do frontend

- [x] **Passo 1: Regressão completa**
```bash
pnpm build
pnpm vitest run src/features/whatsapp src/features/campaigns/components/preview
```
Esperado: `pnpm build` limpo; vitest com ~24 testes novos (9 de `templateDraft.test.ts` + 6 de `uploadTemplateMedia.test.ts` + 2 de `previewAdapters.test.ts` novos) sem regressão nos já existentes (22 de preview do Bloco 3).

- [ ] **Passo 2: Verificação visual (recomendada)** — via `pnpm dev` local + Playwright (mesmo padrão já usado nesta sessão pro Bloco 3): abrir o estúdio na org "DizPara Admin", criar um rascunho com header de imagem + rodapé + 3 botões, conferir que o preview mostra tudo corretamente; trocar pra carrossel, adicionar 2 cards com imagem, conferir preview; abrir um template rejeitado (se houver) e conferir que `TemplateRejectionPanel` mostra o motivo traduzido.

- [ ] **Passo 3: Deploy do frontend** — **PARE E PEÇA CONFIRMAÇÃO EXPLÍCITA ao usuário antes deste passo.** Confirmar `git push` já feito (Easypanel builda do GitHub, não do working tree local) antes de disparar o webhook de deploy. Este deploy publica JUNTO o Bloco 3 (preview único), que ainda não tinha sido publicado em produção. Verificar por conteúdo real do chunk (string literal nova, nunca só o hash do `index-*.js`) depois do build publicar.

- [x] **Passo 4:** Marcar as checkboxes deste plano como `[x]`.

- [x] **Passo 5:** Atualizar `~/.claude/plans/eventual-toasting-diffie.md` — na seção "### Bloco 4 — Estúdio de templates ricos", adicionar: "✅ Bloco 4b (frontend) CONCLUÍDO 2026-09-25 — ver `docs/superpowers/plans/2026-09-25-whatsapp-oficial-fase3-bloco4b-estudio-frontend.md`. Bloco 4 (estúdio completo) está ENCERRADO." Não mexer em mais nada do arquivo.

- [x] **Passo 6: Commits** — um por task, mensagens descritivas em português, terminando com:
```
Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
```
