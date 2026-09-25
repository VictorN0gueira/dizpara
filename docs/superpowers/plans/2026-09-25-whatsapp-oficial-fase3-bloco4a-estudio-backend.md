# WhatsApp Oficial Fase 3 — Bloco 4a: Estúdio de templates ricos (Backend) — Plano de Implementação

> **Para quem for executar:** use `subagent-driven-development` (recomendado) ou `executing-plans`. Passos usam checkbox (`- [ ]`).

**Objetivo:** hoje `manage-whatsapp-templates/index.ts` está 100% desconectado do módulo puro de template do Bloco 2a (zero import de `template-{parse,build,validate,...}.ts`) — `components` é aceito e gravado como blob livre, sem nenhuma validação de forma, e `handleSync` tem um bug real confirmado (só faz `UPDATE`, nunca `INSERT` — um template que existe na Meta mas não localmente nunca aparece, mesmo o sync "dizendo sucesso"). Este bloco conecta o backend ao módulo puro, corrige o bug do sync, adiciona resolução de mídia (upload real pro `header_handle`/cards de carrossel via Resumable Upload API do Bloco 2b), trava categoria em template aprovado (bug de segurança/produto confirmado: hoje permite trocar), adiciona a ação `request_appeal`, e fecha o `delete` sem checagem de uso. **Este bloco é só backend** — o frontend (editor rico de verdade, com UI de header/footer/botões/carrossel) é o Bloco 4b, que consome esta API.

**Escopo herdado (mapeamento completo feito antes deste plano — não reler):**
- `manage-whatsapp-templates/index.ts` (412 linhas): roteamento por `action` (`create|submit|edit|sync|delete`), zero import do módulo `_shared/whatsapp/template-*.ts`.
- `handleCreate`: `components` aceito como `unknown[]` sem validação de forma (só truthiness).
- `handleSubmit`: já monta `parameter_format` condicional (`NAMED` só quando necessário — não mexer nisso), mas nunca revalida `components`.
- `handleEdit`: **NÃO trava categoria em template aprovado** (bug real confirmado — linha 271 permite trocar livremente); `components` só checado com `Array.isArray`.
- `handleSync` (código INTEIRO já lido): **só faz `.update()`, nunca `.insert()`** — bug real confirmado ainda presente. Também não atualiza `category` no UPDATE (outro gap real: a Meta recategoriza sozinha, achado do Bloco 0 S6).
- `handleDelete`: **nenhuma checagem de referência** em `triggers`/`flow_automations` no backend (só existe um aviso cosmético no frontend, que não bloqueia nada).
- Não existem ações `upload_media` nem `request_appeal` em lugar nenhum.
- `supabase/functions/meta-whatsapp-webhook/template-status-update.ts` (116 linhas): grava só `status`+`rejection_reason`; nunca grava `rejection_recommendation` nem `appeal_requested_at` (colunas existem desde a migration 530, mas 100% sem uso em código funcional).
- Tabela `whatsapp_templates` hoje tem: `id, org_id, instance_id, meta_template_id, name, language, category, status, rejection_reason, components, variable_map, created_at, synced_at, parameter_format, media_assets, rejection_recommendation, appeal_requested_at, last_edited_at, source`.
- Bucket `whatsapp-template-media` (migration 533) já existe: privado, 20MB, mimes `image/jpeg|png|webp, video/mp4, application/pdf`, path `{org_id}/{arquivo}`, policies `whatsapp-template-media-{select,insert,delete}` restritas por `org_id`. **Zero consumidor de código ainda.**
- Padrão de upload de mídia já estabelecido no projeto (`CampaignCreateModal.tsx:1100-1122`, usado por `CarouselEditor.tsx`): client sobe DIRETO pro Supabase Storage (sem Edge Function no meio) — o Bloco 4b (frontend) vai reusar esse mesmo padrão pro bucket `whatsapp-template-media`. Este bloco (4a, backend) só precisa saber LER o arquivo já enviado (`supabase.storage.from(...).download(path)`), nunca escrever.
- Módulo puro do Bloco 2a já pronto e testado, disponível pra importar: `_shared/whatsapp/template-types.ts` (`ParsedTemplate` etc.), `template-parse.ts` (`parseTemplateComponents`), `template-build.ts` (`buildTemplateComponents`), `template-validate.ts` (`validateTemplateForSubmit`, `validateCategoryLockedOnApproved`), `template-rejection.ts` (`translateRejectionReason`).
- Módulo de upload do Bloco 2b já pronto e testado: `_shared/whatsapp/meta-media.ts` (`resumableUpload(appId, accessToken, file, fileName, fileType, fetchImpl?)`, assinatura real: `file: Uint8Array<ArrayBuffer>`).

---

## Task 1: `template-media-resolve.ts` — resolve mídia de template antes de submeter/editar

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/template-media-resolve.ts`
- Teste: `supabase/functions/_shared/whatsapp/template-media-resolve.test.ts`

- [x] **Passo 1: Escrever o módulo**

```ts
// supabase/functions/_shared/whatsapp/template-media-resolve.ts
//
// Resolve mídia de um ParsedTemplate ANTES de submeter/editar pra Meta:
// baixa o arquivo já enviado pelo frontend pro bucket privado
// whatsapp-template-media (migration 533, path {org_id}/{arquivo}) e gera
// um header_handle FRESCO via Resumable Upload API
// (meta-media.ts:resumableUpload, Bloco 2b) -- nunca reaproveita um handle
// antigo (achado ao vivo do Bloco 0: editar header depois exige novo
// upload, o handle da Meta não é reutilizável entre submissões).
//
// Templates que já têm exampleHandle (ex.: edição que não mexeu na mídia)
// não tentam baixar/subir de novo -- só resolve o que está faltando.

import { resumableUpload } from './meta-media.ts'
import type { ParsedTemplate } from './template-types.ts'

const MIME_BY_FORMAT: Record<'IMAGE' | 'VIDEO' | 'DOCUMENT', string> = {
  IMAGE: 'image/png', VIDEO: 'video/mp4', DOCUMENT: 'application/pdf',
}

export interface TemplateMediaAssets {
  header?: string // path no bucket whatsapp-template-media, ex.: "org1/header-123.png"
  cards?: (string | null | undefined)[] // 1 por card do carrossel, mesma ordem de ParsedTemplate.cards
}

// deno-lint-ignore no-explicit-any
async function downloadMedia(supabase: any, path: string): Promise<Uint8Array<ArrayBuffer>> {
  const { data, error } = await supabase.storage.from('whatsapp-template-media').download(path)
  if (error || !data) throw new Error(`Falha ao baixar mídia (${path}): ${error?.message ?? 'sem dado'}`)
  const buf = await data.arrayBuffer()
  return new Uint8Array(buf)
}

// deno-lint-ignore no-explicit-any
export async function resolveTemplateMedia(
  supabase: any,
  parsed: ParsedTemplate,
  mediaAssets: TemplateMediaAssets,
  accessToken: string,
  appId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ParsedTemplate> {
  const result: ParsedTemplate = { ...parsed }

  if (result.header && result.header.format !== 'TEXT' && !result.header.exampleHandle) {
    const path = mediaAssets.header
    if (!path) throw new Error('Mídia do cabeçalho não enviada')
    const bytes = await downloadMedia(supabase, path)
    const upload = await resumableUpload(appId, accessToken, bytes, path.split('/').pop() ?? 'header', MIME_BY_FORMAT[result.header.format], fetchImpl)
    if (!upload.ok || !upload.handle) throw new Error(`Falha no upload de mídia do cabeçalho: ${upload.rawError ?? 'sem handle'}`)
    result.header = { ...result.header, exampleHandle: upload.handle }
  }

  if (result.isCarousel && result.cards.length > 0) {
    const cards = [...result.cards]
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i]
      if (card.header && !card.header.exampleHandle) {
        const path = mediaAssets.cards?.[i]
        if (!path) throw new Error(`Mídia do card ${i + 1} não enviada`)
        const bytes = await downloadMedia(supabase, path)
        const upload = await resumableUpload(appId, accessToken, bytes, path.split('/').pop() ?? `card${i}`, MIME_BY_FORMAT[card.header.format], fetchImpl)
        if (!upload.ok || !upload.handle) throw new Error(`Falha no upload de mídia do card ${i + 1}: ${upload.rawError ?? 'sem handle'}`)
        cards[i] = { ...card, header: { ...card.header, exampleHandle: upload.handle } }
      }
    }
    result.cards = cards
  }

  return result
}
```

- [x] **Passo 2: Testes**

```ts
// supabase/functions/_shared/whatsapp/template-media-resolve.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { resolveTemplateMedia } from './template-media-resolve.ts'
import { parseTemplateComponents } from './template-parse.ts'

function fakeSupabaseStorage(fileBytes: Uint8Array | null) {
  return {
    storage: {
      from: () => ({
        download: async () => fileBytes
          ? { data: { arrayBuffer: async () => fileBytes.buffer }, error: null }
          : { data: null, error: { message: 'not found' } },
      }),
    },
  }
}

// deno-lint-ignore no-explicit-any
function fakeFetch(responses: { ok: boolean; body: unknown }[]): typeof fetch {
  let call = 0
  return (async (..._args: any[]) => {
    const r = responses[call++]
    return { ok: r.ok, json: async () => r.body, text: async () => JSON.stringify(r.body) } as any
  }) as typeof fetch
}

Deno.test('resolveTemplateMedia - header de imagem sem handle é resolvido via upload', async () => {
  const parsed = parseTemplateComponents([{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(new Uint8Array([1, 2, 3]))
  const fetchImpl = fakeFetch([{ ok: true, body: { id: 'upload:x' } }, { ok: true, body: { h: 'handle123' } }])
  const result = await resolveTemplateMedia(supabase, parsed, { header: 'org1/header.png' }, 'token', 'app1', fetchImpl)
  assertEquals(result.header, { format: 'IMAGE', exampleHandle: 'handle123' })
})

Deno.test('resolveTemplateMedia - header já com exampleHandle não tenta baixar/subir de novo', async () => {
  const parsed = parseTemplateComponents([{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['ja-tenho'] } }, { type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(null) // lançaria se tentasse baixar
  const result = await resolveTemplateMedia(supabase, parsed, {}, 'token', 'app1')
  assertEquals(result.header, { format: 'IMAGE', exampleHandle: 'ja-tenho' })
})

Deno.test('resolveTemplateMedia - header de mídia sem path em mediaAssets lança erro claro', async () => {
  const parsed = parseTemplateComponents([{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(new Uint8Array([1]))
  let threw = false
  try {
    await resolveTemplateMedia(supabase, parsed, {}, 'token', 'app1')
  } catch (e) {
    threw = true
    assertEquals((e as Error).message.includes('cabeçalho'), true)
  }
  assertEquals(threw, true)
})

Deno.test('resolveTemplateMedia - carrossel resolve mídia de cada card independentemente', async () => {
  const parsed = parseTemplateComponents([
    { type: 'BODY', text: 'corpo' },
    { type: 'CAROUSEL', cards: [
      { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'c1' }] },
      { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'c2' }] },
    ] },
  ])
  const supabase = fakeSupabaseStorage(new Uint8Array([1]))
  const fetchImpl = fakeFetch([
    { ok: true, body: { id: 'upload:1' } }, { ok: true, body: { h: 'h1' } },
    { ok: true, body: { id: 'upload:2' } }, { ok: true, body: { h: 'h2' } },
  ])
  const result = await resolveTemplateMedia(supabase, parsed, { cards: ['org1/c0.png', 'org1/c1.png'] }, 'token', 'app1', fetchImpl)
  assertEquals(result.cards[0].header, { format: 'IMAGE', exampleHandle: 'h1' })
  assertEquals(result.cards[1].header, { format: 'IMAGE', exampleHandle: 'h2' })
})

Deno.test('resolveTemplateMedia - template só-texto (sem header de mídia) não tenta baixar nada', async () => {
  const parsed = parseTemplateComponents([{ type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(null)
  const result = await resolveTemplateMedia(supabase, parsed, {}, 'token', 'app1')
  assertEquals(result.header, null)
})

Deno.test('resolveTemplateMedia - falha no download propaga erro claro (não engole)', async () => {
  const parsed = parseTemplateComponents([{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(null)
  let threw = false
  try {
    await resolveTemplateMedia(supabase, parsed, { header: 'org1/x.png' }, 'token', 'app1')
  } catch (e) {
    threw = true
    assertEquals((e as Error).message.includes('Falha ao baixar'), true)
  }
  assertEquals(threw, true)
})
```

- [x] **Passo 3: `deno check` + rodar os testes** — esperado 6 `ok`.
```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/template-media-resolve.ts
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/template-media-resolve.test.ts
```

---

## Task 2: Conectar `manage-whatsapp-templates/index.ts` ao módulo puro (imports + `RequestBody` + `handleCreate`)

**Arquivos:**
- Modificar: `supabase/functions/manage-whatsapp-templates/index.ts`

- [x] **Passo 1:** Ler o arquivo real por completo antes de editar (412 linhas, já mapeado nesta sessão — confirmar que os números de linha citados no plano ainda batem; se mudaram, achar pelo nome de função/conteúdo).

- [x] **Passo 2:** Adicionar os imports do módulo puro (junto dos imports existentes, linha ~18-22):
```ts
import { parseTemplateComponents } from '../_shared/whatsapp/template-parse.ts'
import { buildTemplateComponents } from '../_shared/whatsapp/template-build.ts'
import { validateTemplateForSubmit, validateCategoryLockedOnApproved } from '../_shared/whatsapp/template-validate.ts'
import { translateRejectionReason } from '../_shared/whatsapp/template-rejection.ts'
import { resolveTemplateMedia, type TemplateMediaAssets } from '../_shared/whatsapp/template-media-resolve.ts'

const META_APP_ID = Deno.env.get('META_APP_ID') ?? ''
```

- [x] **Passo 3:** Estender `type Action` (linha ~33) e o `RequestBody` (linhas 37-47):
```ts
type Action = 'create' | 'submit' | 'sync' | 'delete' | 'edit' | 'request_appeal'

interface RequestBody {
  action: Action
  instance_id?: string
  template_id?: string
  name?: string
  language?: string
  category?: TemplateCategory
  parameter_format?: ParameterFormat
  components?: unknown[]
  variable_map?: string[]
  media_assets?: TemplateMediaAssets // Fase 3 (Bloco 4a): paths no bucket whatsapp-template-media
}
```

- [x] **Passo 4:** Adicionar o case no switch (linhas 88-102):
```ts
      case 'request_appeal':
        return await handleRequestAppeal(supabase, profile.org_id, body)
```

- [x] **Passo 5:** Em `handleCreate` (linhas 144-174), gravar `media_assets` e validar estruturalmente (leve — rascunho não passa por `validateTemplateForSubmit`, só confirma que `components` é array; a validação completa só roda em `submit`/`edit`):
```ts
async function handleCreate(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { instance_id, name, language, category, parameter_format, components, variable_map, media_assets } = body
  if (!instance_id || !name || !language || !category || !components || !variable_map) {
    return jsonResponse({ error: 'Campos obrigatórios: instance_id, name, language, category, components, variable_map' }, 400)
  }
  if (!Array.isArray(components)) {
    return jsonResponse({ error: '"components" precisa ser um array' }, 400)
  }
  // ... resto do corpo (regex do nome, categoria válida, existência da
  // instância, rate limit) EXATAMENTE como está hoje, sem alteração ...

  const { data, error } = await supabase.from('whatsapp_templates').insert({
    org_id: orgId, instance_id, name, language, category,
    parameter_format: parameter_format ?? 'POSITIONAL',
    components, variable_map, status: 'draft',
    media_assets: media_assets ?? {},
  }).select('id').single()
  // ... resto igual
}
```

- [x] **Passo 6:** `deno check` do arquivo — confirmar 0 erro novo (o resto da função continua igual, só os 2 trechos acima mudam).

---

## Task 3: `handleSubmit` — revalidação + resolução de mídia antes de enviar pra Meta

**Arquivos:**
- Modificar: `supabase/functions/manage-whatsapp-templates/index.ts`

- [x] **Passo 1:** Em `handleSubmit` (linhas 177-228), inserir a resolução de mídia + validação ANTES de montar `submitBody` (depois de já ter `tpl`/`instance` carregados e o `accessToken` buscado — usar o MESMO `accessToken` que a função já busca pra chamar `metaGraphPost`, não buscar de novo):
```ts
// Depois de confirmar tpl.status em ('draft','rejected') e buscar accessToken
// (código já existente, sem alteração até aqui):

let parsed = parseTemplateComponents(tpl.components as unknown[])
try {
  parsed = await resolveTemplateMedia(supabase, parsed, (tpl.media_assets ?? {}) as TemplateMediaAssets, accessToken as string, META_APP_ID)
} catch (err) {
  return jsonResponse({ error: 'Falha ao processar mídia do template', detail: err instanceof Error ? err.message : String(err) }, 502)
}
const issues = validateTemplateForSubmit(parsed, { category: tpl.category })
if (issues.length > 0) {
  return jsonResponse({ error: 'Template inválido para submissão', issues }, 400)
}
const resolvedComponents = buildTemplateComponents(parsed)

// Grava o header_handle recém-gerado de volta no banco ANTES de submeter --
// se a chamada pra Meta falhar por outro motivo, o handle já resolvido não
// se perde (evita gerar um handle novo desnecessariamente numa retentativa).
await supabase.from('whatsapp_templates').update({ components: resolvedComponents }).eq('id', tpl.id)

const submitBody: Record<string, unknown> = {
  name: tpl.name, language: tpl.language, category: tpl.category, components: resolvedComponents,
}
if (tpl.parameter_format === 'NAMED') submitBody.parameter_format = 'NAMED'

const result = await metaGraphPost(`/${encodeURIComponent(instance.waba_id)}/message_templates`, accessToken as string, submitBody)
// ... resto da função igual (trata result.ok, grava meta_template_id/status='pending', etc.)
```

- [x] **Passo 2:** `deno check` do arquivo.

---

## Task 4: `handleEdit` — trava categoria em aprovado (bug real) + revalidação + resolução de mídia

**Arquivos:**
- Modificar: `supabase/functions/manage-whatsapp-templates/index.ts`

- [x] **Passo 1:** Em `handleEdit` (linhas 238-304), logo depois de carregar `tpl` e confirmar `status` em `('approved','paused','rejected')` e `meta_template_id` setado, adicionar a trava de categoria (bug real: hoje deixa trocar categoria em aprovado sem checagem nenhuma):
```ts
if (category && category !== tpl.category) {
  const lockIssues = validateCategoryLockedOnApproved(tpl.category, category, tpl.status)
  if (lockIssues.length > 0) {
    return jsonResponse({ error: 'Categoria não pode ser alterada em um template aprovado', issues: lockIssues }, 409)
  }
}
```

- [x] **Passo 2:** Logo depois (antes de montar `editBody`), adicionar resolução de mídia + validação completa (mesmo padrão da Task 3 — buscar `accessToken` já é feito nesta função pra chamar a Meta, reusar a mesma variável):
```ts
let parsed = parseTemplateComponents(components as unknown[])
try {
  parsed = await resolveTemplateMedia(supabase, parsed, (media_assets ?? tpl.media_assets ?? {}) as TemplateMediaAssets, accessToken as string, META_APP_ID)
} catch (err) {
  return jsonResponse({ error: 'Falha ao processar mídia do template', detail: err instanceof Error ? err.message : String(err) }, 502)
}
const issues = validateTemplateForSubmit(parsed, { category: category ?? tpl.category })
if (issues.length > 0) {
  return jsonResponse({ error: 'Template inválido para edição', issues }, 400)
}
const resolvedComponents = buildTemplateComponents(parsed)
```

- [x] **Passo 3:** Trocar as referências a `components` (cru) por `resolvedComponents` no `editBody` e no `updatePayload` que já existem na função (linhas ~270-290), e adicionar `last_edited_at`:
```ts
const editBody: Record<string, unknown> = { components: resolvedComponents }
if (category && category !== tpl.category) editBody.category = category
// ... resto igual (chamada pra Meta)

const updatePayload: Record<string, unknown> = {
  status: 'pending', components: resolvedComponents, synced_at: new Date().toISOString(), rejection_reason: null,
  last_edited_at: new Date().toISOString(),
}
if (Array.isArray(variable_map)) updatePayload.variable_map = variable_map
// ... resto igual
```

- [x] **Passo 4:** `deno check` do arquivo.

---

## Task 5: `handleSync` — corrige o bug real (upsert de verdade) + atualiza categoria + respeita limite do plano

**Arquivos:**
- Modificar: `supabase/functions/manage-whatsapp-templates/index.ts`

- [x] **Passo 1: ANTES de escrever este código, grep no repo por como `WhatsAppTemplates.tsx` calcula `templateLimit` hoje** (provavelmente via `useOrg()` ou uma coluna/RPC de `organizations`/`plans`) — reusar EXATAMENTE a mesma fonte de verdade do limite de templates por plano. Não inventar uma tabela/constante de limites nova. Documentar no relatório final qual foi a fonte encontrada e usada.

- [x] **Passo 2:** Substituir `handleSync` inteira (linhas 306-369) por:
```ts
const META_STATUS_MAP: Record<string, string> = {
  APPROVED: 'approved', REJECTED: 'rejected', PENDING: 'pending', PAUSED: 'paused', DISABLED: 'disabled',
}

interface RemoteTemplate {
  id: string
  name: string
  language: string
  status: string
  category: string
  rejected_reason?: string
  components?: unknown[]
  parameter_format?: string
}

// deno-lint-ignore no-explicit-any
async function handleSync(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { instance_id } = body
  if (!instance_id) return jsonResponse({ error: 'instance_id é obrigatório' }, 400)

  const instance = await getInstanceForOrg(supabase, orgId, instance_id)
  if (!instance?.waba_id) return jsonResponse({ error: 'Instância sem WABA configurada' }, 409)

  const rateLimited = await checkTemplateActionRateLimit(supabase, instance.id)
  if (rateLimited) return rateLimited

  const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: instance.id })
  if (tokenErr || !accessToken) return jsonResponse({ error: 'Token da Meta indisponível para essa instância' }, 502)

  // Fase 3 (Bloco 4a): limite do PLANO -- templates importados contam
  // junto com os criados no DizPara (decisão do plano macro, confirmada
  // com o usuário: "por plano, não por conta"). Busca a contagem e o
  // limite uma vez, decrementa em memória a cada import bem-sucedido.
  const templateLimit = await getOrgTemplateLimit(supabase, orgId) // ver Passo 1 -- reusar a fonte real do limite
  const { count: currentCount } = await supabase.from('whatsapp_templates').select('id', { count: 'exact', head: true }).eq('org_id', orgId)
  let remainingSlots = Math.max(0, templateLimit - (currentCount ?? 0))

  let updatedCount = 0
  let importedCount = 0
  let skippedByPlan = 0
  let after: string | null = null
  const FIELDS = 'id,name,language,status,category,rejected_reason,components,parameter_format'
  for (let page = 0; page < 20; page++) {
    const query = after ? `?fields=${FIELDS}&limit=100&after=${encodeURIComponent(after)}` : `?fields=${FIELDS}&limit=100`
    const result = await metaGraphGet(`/${encodeURIComponent(instance.waba_id)}/message_templates${query}`, accessToken as string)
    if (!result.ok) {
      console.error('[manage-whatsapp-templates] falha ao sincronizar (Meta):', result.status, result.rawBody)
      return jsonResponse({ error: 'Falha ao sincronizar com a Meta', detail: result.rawBody, updated_count: updatedCount, imported_count: importedCount }, 502)
    }

    let parsedPage: { data?: RemoteTemplate[]; paging?: { cursors?: { after?: string } } }
    try {
      parsedPage = JSON.parse(result.rawBody)
    } catch {
      return jsonResponse({ error: 'Resposta inesperada da Meta (JSON inválido)', updated_count: updatedCount, imported_count: importedCount }, 502)
    }

    for (const remote of parsedPage.data ?? []) {
      const mappedStatus = META_STATUS_MAP[remote.status] ?? null
      if (!mappedStatus) continue

      // .eq('org_id', orgId) redundante por defesa em profundidade (mesma
      // nota já documentada na versão anterior desta função): client é
      // service_role, bypassa RLS.
      const { data: existing } = await supabase.from('whatsapp_templates')
        .select('id, status')
        .eq('org_id', orgId).eq('instance_id', instance_id)
        .or(`meta_template_id.eq.${remote.id},and(name.eq.${remote.name},language.eq.${remote.language})`)
        .maybeSingle()

      if (existing) {
        // Nunca sobrescreve um draft local com o que veio da Meta -- só
        // templates que já foram submetidos (têm contraparte remota real
        // por nome+idioma, mesmo que ainda não tenham meta_template_id
        // salvo localmente) são atualizados.
        if (existing.status === 'draft') continue
        const { error: upsertErr } = await supabase.from('whatsapp_templates')
          .update({
            status: mappedStatus, category: remote.category, rejection_reason: remote.rejected_reason ?? null,
            meta_template_id: remote.id, synced_at: new Date().toISOString(),
          })
          .eq('id', existing.id)
        if (upsertErr) console.error(`[manage-whatsapp-templates] falha ao atualizar template ${remote.name}/${remote.language}:`, upsertErr.message)
        else updatedCount++
        continue
      }

      if (remainingSlots <= 0) { skippedByPlan++; continue }

      const { error: insertErr } = await supabase.from('whatsapp_templates').insert({
        org_id: orgId, instance_id, meta_template_id: remote.id, name: remote.name, language: remote.language,
        category: remote.category, status: mappedStatus, rejection_reason: remote.rejected_reason ?? null,
        components: remote.components ?? [], variable_map: [],
        parameter_format: remote.parameter_format ?? 'POSITIONAL', source: 'imported', synced_at: new Date().toISOString(),
      })
      if (insertErr) console.error(`[manage-whatsapp-templates] falha ao importar template ${remote.name}/${remote.language}:`, insertErr.message)
      else { importedCount++; remainingSlots-- }
    }

    after = parsedPage.paging?.cursors?.after ?? null
    if (!after) break
  }

  return jsonResponse({ updated_count: updatedCount, imported_count: importedCount, skipped_by_plan: skippedByPlan })
}
```
(A função `getOrgTemplateLimit` deve ser escrita reusando a fonte real achada no Passo 1 — se for uma coluna simples de `organizations`/`plans`, um `select` direto; se for uma RPC já existente, chamar a RPC.)

- [x] **Passo 3:** `deno check` do arquivo.

---

## Task 6: `handleRequestAppeal` (ação nova) + `handleDelete` (checagem real de referências)

**Arquivos:**
- Modificar: `supabase/functions/manage-whatsapp-templates/index.ts`

- [x] **Passo 1:** Adicionar a função nova, em qualquer lugar do arquivo junto das outras `handle*`:
```ts
// deno-lint-ignore no-explicit-any
async function handleRequestAppeal(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { template_id } = body
  if (!template_id) return jsonResponse({ error: 'template_id é obrigatório' }, 400)
  const { data: tpl, error: fetchErr } = await supabase.from('whatsapp_templates')
    .select('id, status').eq('org_id', orgId).eq('id', template_id).single()
  if (fetchErr || !tpl) return jsonResponse({ error: 'Template não encontrado' }, 404)
  if (tpl.status !== 'rejected') {
    return jsonResponse({ error: 'Só é possível registrar contestação de um template rejeitado' }, 409)
  }
  const { error: updateErr } = await supabase.from('whatsapp_templates')
    .update({ appeal_requested_at: new Date().toISOString() }).eq('id', template_id)
  if (updateErr) return jsonResponse({ error: 'Falha ao registrar contestação', detail: updateErr.message }, 500)
  return jsonResponse({ ok: true })
}
```

- [x] **Passo 2:** Em `handleDelete` (linhas 372-412), **antes de qualquer DELETE** (logo depois de carregar `tpl`), adicionar a checagem de referências. **Antes de escrever este código, ler o schema real de `triggers` e `flow_automations`** (`supabase/migrations/`, grep por `CREATE TABLE public.triggers`/`CREATE TABLE public.flow_automations` e por qualquer coluna que referencie `whatsapp_templates`) pra confirmar o nome exato da coluna de FK (o plano assume `whatsapp_template_id`, mas confirme antes de colar):
```ts
const { data: triggerRefs } = await supabase.from('triggers').select('id, name').eq('org_id', orgId).eq('whatsapp_template_id', tpl.id)
const { data: flowRefs } = await supabase.from('flow_automations').select('id, name').eq('org_id', orgId).eq('whatsapp_template_id', tpl.id)
const refs = [
  ...(triggerRefs ?? []).map((r: { name: string }) => ({ type: 'trigger', name: r.name })),
  ...(flowRefs ?? []).map((r: { name: string }) => ({ type: 'flow', name: r.name })),
]
if (refs.length > 0) {
  return jsonResponse({ error: 'Template em uso, não pode ser excluído', references: refs }, 409)
}
```
Se a coluna real tiver outro nome (ex.: `template_id` em vez de `whatsapp_template_id`), ajustar os 2 `.eq(...)` acima pro nome real — e registrar isso no relatório final.

- [x] **Passo 3:** `deno check` do arquivo.

---

## Task 7: `template-status-update.ts` — grava `rejection_recommendation` + limpa `appeal_requested_at`

**Arquivos:**
- Modificar: `supabase/functions/meta-whatsapp-webhook/template-status-update.ts`

- [x] **Passo 1:** Ler o arquivo real por completo (116 linhas, já mapeado — confirmar linhas).

- [x] **Passo 2:** Adicionar o import e ajustar o `.update(...)` (linhas ~97-99):
```ts
// Adicionar ao topo:
import { translateRejectionReason } from '../_shared/whatsapp/template-rejection.ts'

// Trocar o bloco final de handleTemplateStatusUpdate:
const rejectionInfo = status === 'rejected' && v.reason ? translateRejectionReason(v.reason) : null
const { error } = await supabase.from('whatsapp_templates')
  .update({
    status,
    rejection_reason: v.reason ?? null,
    rejection_recommendation: rejectionInfo?.hint ?? null,
    // Limpa appeal_requested_at sempre que o status muda PRA FORA de
    // 'rejected' (reaprovado, voltou a pending etc.) -- passar `undefined`
    // aqui faz o supabase-js OMITIR o campo do payload JSON quando o
    // status continua 'rejected' (nunca mexe no valor existente); só
    // quando muda pra outra coisa é que o campo entra como `null` de
    // verdade. "Contestação em andamento" só faz sentido enquanto o
    // template continua rejeitado.
    appeal_requested_at: status === 'rejected' ? undefined : null,
  })
  .eq('meta_template_id', String(v.message_template_id))
```

- [x] **Passo 3:** Adicionar um teste (ler o arquivo de teste existente deste módulo, se houver, pra seguir o mesmo padrão de mock; se não existir teste hoje, criar `template-status-update.test.ts` mínimo cobrindo: status rejected grava `rejection_recommendation` traduzido; status muda de rejected pra approved zera `appeal_requested_at`; status continua rejected não mexe em `appeal_requested_at` — usar mock de `supabase.from().update().eq()` capturando o payload passado).

- [x] **Passo 4:** `deno check` + rodar os testes do módulo.

---

## Task 8: Verificação final do Bloco 4a + atualização do plano macro

- [x] **Passo 1: Regressão completa**
```bash
deno check --config supabase/functions/deno.json supabase/functions/manage-whatsapp-templates/index.ts supabase/functions/meta-whatsapp-webhook/template-status-update.ts supabase/functions/_shared/whatsapp/
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/
```
Esperado: 0 erro de tipo novo; suíte `_shared/` crescendo em ~9-12 testes novos (6 de `template-media-resolve.test.ts` + ~3-6 de `template-status-update.test.ts`) sem regressão nos ~541 já existentes.

- [ ] **Passo 2: Deploy da Edge Function em produção** — **PARE E PEÇA CONFIRMAÇÃO EXPLÍCITA ao usuário antes deste passo.** Este bloco muda comportamento real de produção (sync, submit, edit, delete de templates). Ao fazer o deploy:
  - Verificar TODOS os imports de `_shared/` que `manage-whatsapp-templates/index.ts` e `template-status-update.ts` ganharam (`grep -n "_shared/" supabase/functions/manage-whatsapp-templates/index.ts supabase/functions/meta-whatsapp-webhook/template-status-update.ts`) e subir CADA módulo `_shared/whatsapp/template-*.ts` novo/modificado junto — não só o `index.ts` (achado real do CLAUDE.md: Edge Function com import novo de `_shared/` sem subir o módulo junto derruba a função inteira).
  - Backup `.bak_<timestamp>` de cada arquivo sobrescrito no servidor antes de substituir.
  - `docker restart dizpara_supabase-functions-1` depois.
  - Boot-health-check via curl esperando 401/400/405 (nunca 500) nas 2 functions.
  - Testar ao vivo na org "DizPara Admin": `sync` (deve importar os 2 templates de spike que já existem só na Meta, se ainda não tiverem sido inseridos localmente — checar antes), `submit`/`edit` de um template simples, `delete` de um template sem uso.

- [x] **Passo 3:** Marcar as checkboxes deste plano como `[x]`.

- [x] **Passo 4:** Atualizar `~/.claude/plans/eventual-toasting-diffie.md` — na seção "### Bloco 4 — Estúdio de templates ricos (L; backend + frontend)", adicionar no início: "✅ Bloco 4a (backend) CONCLUÍDO 2026-09-25 — ver `docs/superpowers/plans/2026-09-25-whatsapp-oficial-fase3-bloco4a-estudio-backend.md`. Bloco 4b (frontend, UI de header/footer/botões/carrossel) segue em plano próprio." Não mexer em mais nada do arquivo.

- [x] **Passo 5: Commit(s)** — um por task concluída (2-7), seguindo o padrão já usado nos blocos anteriores desta Fase 3, com mensagens descritivas em português e a atribuição:
```
Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
```
