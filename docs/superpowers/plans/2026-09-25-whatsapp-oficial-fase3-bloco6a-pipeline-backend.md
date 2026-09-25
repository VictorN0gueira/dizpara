# Bloco 6a — Pipeline de envio Meta: template rico, modo de mensagem, ciclo de vida (backend)

> **Para quem for executar:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans pra executar este plano tarefa a tarefa. Passos usam checkbox (`- [ ]`) pra rastreamento.

**Objetivo:** religar de vez o motor de campanhas (`send-whatsapp/index.ts`) com os módulos puros do Bloco 2a/2b que já existem mas nunca foram consumidos (`template-send.ts`, `template-bindings.ts`) e com as colunas de `message_mode`/`template_bindings` (migration 531) que já existem mas nunca são lidas. Hoje o envio de template Meta é um hardcode simples que só manda `{type:'body', parameters}` — nunca envia header/footer/botões, mesmo pra templates ricos já aprovados (o estúdio do Bloco 4 permite criar, mas o pipeline de envio não sabia usar). Este bloco corrige isso, adiciona o "gate" que impede debitar cota de campanha quando o template não está pronto, e fecha o ciclo de vida (campanha pausada esperando aprovação retoma sozinha).

**Escopo explicitamente FORA deste bloco (YAGNI, documentar como limitação conhecida):** envio de template CARROSSEL (só a criação existe, via Bloco 4 — `buildTemplateSendComponents` já documenta isso como pendente); UI do wizard (Bloco 6b, plano separado); qualquer migration SQL nova (não deveria ser necessária — todas as colunas usadas já existem desde as migrations 525/531).

**Arquitetura:** um módulo novo, `_shared/whatsapp/meta-dispatch.ts`, concentra a decisão "como mandar essa mensagem" (`template`/`free`/`combined`) que hoje está espalhada e duplicada dentro de `send-whatsapp/index.ts`. Ele é construído em cima de módulos que JÁ EXISTEM e já são testados (`template-send.ts`, `template-bindings.ts`, `template-parse.ts`, `meta-interactive-build.ts`, `window-check.ts`, `provider.ts`) — este bloco não reinventa nenhuma lógica de baixo nível, só COMPÕE o que já está pronto e nunca foi ligado.

**Tech stack:** Deno (Edge Functions), Postgres (só leitura de colunas já existentes).

---

## Contexto herdado (não redescobrir — já confirmado nesta sessão por leitura direta do código real)

- `supabase/functions/send-whatsapp/index.ts` tem **3249 linhas** (não ~2600 como uma nota antiga do plano macro dizia). Tem **2 ramos quase idênticos** que montam `template:` pra `sendViaMetaOfficial` — um no modo multi-instância (loop `filteredRecipientsMulti`, linhas **1658-1745**), outro no modo legado (loop `filteredRecipients`, linhas **2663-2725**), sufixo `Multi`/`Legacy` nas variáveis. Os dois usam SÓ `buildNamedParameters`/`buildPositionalParameters` (`_shared/whatsapp/template-params.ts`) pra montar `[{type:'body', parameters}]` — **nunca enviam header, footer ou botões**, mesmo que o template aprovado tenha essas partes. Isso significa que hoje, na prática, um template com header de imagem provavelmente falha ou é enviado incompleto — ninguém testou isso ao vivo ainda porque o pipeline nunca tentou montar esses componentes.
- O SELECT de campanha (linha ~352) usa `*` — então `message_mode`/`template_bindings` (migration 531) **já vêm no objeto `campaign`**, mas **0 ocorrências** desses 2 nomes em todo o arquivo — nunca são lidos. O SELECT de `campaign_steps` (linha ~409) é explícito (`body_text, media_url, media_type, interactive, whatsapp_instances(*)`) e **não traz** `whatsapp_template_id`, `message_mode` nem `template_bindings` do passo — precisa ser estendido.
- O SELECT de `officialTemplate` (linhas ~380-388) só traz `name, language, parameter_format, variable_map, instance_id`, filtrado por `.eq('status','approved')`. **Não traz `components` nem `media_assets`** — por isso o pipeline hoje é estruturalmente incapaz de montar header/footer/botões (não tem o dado). Precisa virar `select('name, language, parameter_format, variable_map, instance_id, components, media_assets, whatsapp_instances(waba_id)')` — o `whatsapp_instances(waba_id)` é um join aninhado pela FK `instance_id`, dá o `waba_id` do dono do template sem precisar de coluna nova.
- A chamada de cota (`try_count_whatsapp_campaign_dispatch`, linhas ~458-470) roda **incondicionalmente**, sem checar se `officialTemplate` foi resolvido — hoje a cota é debitada mesmo que o template esteja pendente/rejeitado (nesse caso `officialTemplate` cai `null` e o código tenta um envio livre por engano, que falha fora da janela de 24h).
- A checagem `officialTemplate?.instance_id === config.instance_id` (linhas **1689** e **2677**, ambas já comentadas "achado HIGH da revisão") é o bug real do "template pertence à WABA, não ao número" — vai virar comparação por `waba_id`.
- Updates de sucesso em `campaign_recipients` ficam em 4 pontos: multi completo (linhas **1833-1840**), multi mínimo/retry (linhas **1579-1581**), legado completo (linhas **2821-2828**), legado mínimo/retry (linhas **2595-2597**) — `message_variant` (coluna já existe, migration 531) precisa entrar nos 2 completos.
- `_shared/whatsapp/template-send.ts` (já existe, Bloco 2a) exporta `buildTemplateSendComponents(tpl: ParsedTemplate, bindings: TemplateBindings, lead: MessageVarsLead, media: {header?: ResolvedMedia; cards?: ResolvedMedia[]}, now?: Date): {components: MetaTemplateComponent[]; renderedText: string}`. Monta header (texto com variável, ou mídia via `id`/`link`), body (via bindings) e botões dinâmicos — **carrossel explicitamente fora do escopo dessa função** (comentário próprio do arquivo).
- `_shared/whatsapp/template-bindings.ts` (já existe) exporta `deriveBindingSlots`, `defaultBindings`, `validateBindings(tpl, bindings, orgId): BindingValidationIssue[]`, `resolveBodyBinding`, `bindingsStale`. **Não existem** `resolveValue` nem `sendRequirements` (nomes usados em versões antigas de notas do plano macro — ignorar, os nomes reais são os listados acima).
- `_shared/whatsapp/template-parse.ts` exporta `parseTemplateComponents(components: unknown[]): ParsedTemplate` — usa pra transformar o `components` cru (Graph API) do template em `ParsedTemplate` antes de chamar `buildTemplateSendComponents`.
- `_shared/whatsapp/meta-media.ts` (já existe, Bloco 2b) exporta `uploadMediaViaPhoneEndpoint(phoneNumberId, accessToken, file: Uint8Array<ArrayBuffer>, mimeType, fetchImpl?): Promise<{ok, mediaId?, rawError?}>` — comentário do próprio arquivo já diz "Usado pelo Bloco 6 (pipeline de envio)". É o jeito certo de gerar um `media id` válido por 30 dias pra usar no ENVIO (diferente de `resumableUpload`, que é só pra CRIAÇÃO de template). `_shared/whatsapp/template-media-resolve.ts` (Bloco 4a) tem o padrão de download do Storage a copiar (`downloadMedia`, bucket `whatsapp-template-media`, path `media_assets.header`).
- `_shared/whatsapp/window-check.ts` exporta `isWithin24hWindow(supabase, instanceId, phone, leadId?): Promise<boolean>`.
- `_shared/whatsapp/meta-interactive-build.ts` exporta `buildMetaInteractiveMessage(msg: InteractiveMessage, bodyText: string, cardMedia?): MetaInteractiveBody` (`MetaInteractiveBody = Record<string, unknown>`, vai direto em `MetaSendParams.interactiveBody`).
- `_shared/whatsapp/meta-errors.ts` exporta `classifyMetaError(rawBody: string): WhatsAppErrorKind` — código Graph `131047` vira `'outside_24h_window'`. O código ATUAL (linhas 1710-1714/2693-2699) já sintetiza esse erro manualmente quando a janela fecha: `throw new Error(JSON.stringify({error: {code: 131047, message: '...'}}))` — o dispatcher novo deve preservar exatamente esse formato de erro sintético (é o que o resto do pipeline já sabe interpretar).
- `_shared/whatsapp/provider.ts` exporta `sendViaMetaOfficial(supabase, params: MetaSendParams): Promise<MetaSendResult>` — é a ÚNICA função que efetivamente chama a Graph API pra mandar mensagem. `MetaSendParams` tem `instanceId, phoneNumberId, to, text?, mediaUrl?, mediaType?, template?, interactiveBody?`. `MetaSendResult` tem `ok, status, rawError?, waMessageId?`.
- `auto-resume-campaigns/index.ts` (546 linhas) só trata `pause_reason IN ('daily_limit','rate_limit')` hoje — **zero tratamento** pra `'template_pending'`/`'template_unavailable'`/`'meta_billing'` (migration 531). Padrão de "claim atômico" já estabelecido no arquivo (repetido em ~4 lugares): `.update({...}).eq('id', id).eq('status','pausada').eq('pause_reason', motivo_esperado).select('id').maybeSingle()` — 0 linhas retornadas = outra instância do cron já pegou, seguir em frente sem erro.
- `meta-whatsapp-webhook/template-status-update.ts` (130 linhas) hoje só faz UPDATE em `whatsapp_templates` — **zero lógica** de retomar campanha nenhuma quando o status de um template muda.
- `create-campaign-occurrences`/a RPC `create_campaign_schedule_occurrence` (migration 451) tem um bug real confirmado: o INSERT de `campaigns` dentro da RPC não copia `whatsapp_template_id`/`message_mode`/`template_bindings` de `campaign_schedules.campaign_template` — **e o frontend (`CampaignCreateModal.tsx`, INSERT de `campaign_schedules`, linhas 1673-1698) também nunca grava esses 3 campos no jsonb `campaign_template`**. **Esta task NÃO inclui a correção da RPC SQL** (fica pra ser feita separadamente pelo controller da sessão, dado que mexer em `CREATE OR REPLACE FUNCTION` exige colar a definição VIVA inteira via `pg_get_functiondef` e dry-run antes de aplicar — ver armadilha documentada no CLAUDE.md do projeto). A Task 8 abaixo cobre só o lado frontend (gravar os 3 campos no jsonb), que não precisa de migration.

---

### Task 1: `_shared/whatsapp/message-mode.ts` — resolução pura do modo de mensagem

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/message-mode.ts`
- Criar: `supabase/functions/_shared/whatsapp/message-mode.test.ts`

- [ ] **Passo 1: escrever os testes primeiro**

```ts
// supabase/functions/_shared/whatsapp/message-mode.test.ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { resolveMessageMode } from './message-mode.ts'

Deno.test('resolveMessageMode: explicito template -> template', () => {
  assertEquals(resolveMessageMode('template', true), 'template')
})
Deno.test('resolveMessageMode: explicito free -> free', () => {
  assertEquals(resolveMessageMode('free', false), 'free')
})
Deno.test('resolveMessageMode: explicito combined -> combined', () => {
  assertEquals(resolveMessageMode('combined', true), 'combined')
})
Deno.test('resolveMessageMode: null com template vinculado -> template (legado inferido)', () => {
  assertEquals(resolveMessageMode(null, true), 'template')
})
Deno.test('resolveMessageMode: null sem template vinculado -> free (legado inferido)', () => {
  assertEquals(resolveMessageMode(null, false), 'free')
})
```

- [ ] **Passo 2: rodar e confirmar falha** (`deno test --config deno.json --no-check --allow-env _shared/whatsapp/message-mode.test.ts`)

- [ ] **Passo 3: implementar**

```ts
// supabase/functions/_shared/whatsapp/message-mode.ts
//
// message_mode (migration 531, campaigns.message_mode/campaign_steps.message_mode)
// -- NULL significa campanha/passo criado ANTES deste campo existir (legado):
// nesse caso o modo é INFERIDO por ter ou não um whatsapp_template_id
// vinculado, nunca fica indefinido.
export type MessageMode = 'template' | 'free' | 'combined'

export function resolveMessageMode(explicitMode: MessageMode | null | undefined, hasTemplate: boolean): MessageMode {
  if (explicitMode) return explicitMode
  return hasTemplate ? 'template' : 'free'
}
```

- [ ] **Passo 4: rodar e confirmar que passa**

- [ ] **Passo 5: commit**

```bash
git add supabase/functions/_shared/whatsapp/message-mode.ts supabase/functions/_shared/whatsapp/message-mode.test.ts
git commit -m "feat(whatsapp-oficial): resolveMessageMode puro (template/free/combined, legado inferido)"
```

---

### Task 2: `_shared/whatsapp/template-send-media.ts` — resolve mídia de header no momento do ENVIO

**Contexto:** `template-media-resolve.ts` (Bloco 4a) resolve mídia na CRIAÇÃO do template (gera `header_handle` via `resumableUpload`, válido só pra submissão). No ENVIO é diferente: precisa de um `media id` fresco via `uploadMediaViaPhoneEndpoint` (válido 30 dias), baixando o MESMO arquivo do Storage (`media_assets.header`, bucket `whatsapp-template-media`). Sem cache (nenhuma tabela de cache existe — decisão YAGNI: reenviar o arquivo a cada disparo é mais simples e correto que construir infraestrutura de cache sem evidência de que o custo/tempo extra importa).

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/template-send-media.ts`
- Criar: `supabase/functions/_shared/whatsapp/template-send-media.test.ts`

- [ ] **Passo 1: escrever os testes primeiro**, usando um `fetchImpl` fake (mesmo padrão de `meta-media.test.ts` — leia esse arquivo primeiro pra replicar o padrão exato de mock de `fetch`/`supabase.storage`).

Casos mínimos: (a) template sem header ou header TEXT → retorna `{}` sem tentar baixar nada; (b) header IMAGE com `media_assets.header` presente → baixa do storage e faz upload, retorna `{header: {id: '<mediaId>'}}`; (c) header IMAGE mas `media_assets.header` ausente → lança erro claro; (d) falha no upload → lança erro com a mensagem da Meta.

- [ ] **Passo 2: rodar e confirmar falha**

- [ ] **Passo 3: implementar**

```ts
// supabase/functions/_shared/whatsapp/template-send-media.ts
//
// Resolve mídia de header pra ENVIO (não confundir com
// template-media-resolve.ts, que resolve pra CRIAÇÃO/EDIÇÃO do template em
// si). O media id gerado aqui via uploadMediaViaPhoneEndpoint dura 30 dias,
// mas não há cache -- reenviamos o arquivo do Storage a cada disparo
// (decisão YAGNI, ver cabeçalho do plano do Bloco 6a). Carrossel fica de
// fora (mesma decisão de escopo de template-send.ts:buildTemplateSendComponents).
import { uploadMediaViaPhoneEndpoint } from './meta-media.ts'
import type { ParsedTemplate } from './template-types.ts'
import type { ResolvedMedia } from './template-send.ts'

const MIME_BY_FORMAT: Record<'IMAGE' | 'VIDEO' | 'DOCUMENT', string> = {
  IMAGE: 'image/png', VIDEO: 'video/mp4', DOCUMENT: 'application/pdf',
}

// deno-lint-ignore no-explicit-any
async function downloadMedia(supabase: any, path: string): Promise<Uint8Array<ArrayBuffer>> {
  const { data, error } = await supabase.storage.from('whatsapp-template-media').download(path)
  if (error || !data) throw new Error(`Falha ao baixar mídia do template (${path}): ${error?.message ?? 'sem dado'}`)
  const buf = await data.arrayBuffer()
  return new Uint8Array(buf)
}

export async function resolveSendTimeMedia(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  tpl: ParsedTemplate,
  mediaAssets: { header?: string },
  phoneNumberId: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ header?: ResolvedMedia }> {
  if (!tpl.header || tpl.header.format === 'TEXT') return {}
  const path = mediaAssets.header
  if (!path) throw new Error('Template com header de mídia mas sem media_assets.header gravado -- não deveria acontecer pra template já aprovado')
  const bytes = await downloadMedia(supabase, path)
  const upload = await uploadMediaViaPhoneEndpoint(phoneNumberId, accessToken, bytes, MIME_BY_FORMAT[tpl.header.format], fetchImpl)
  if (!upload.ok || !upload.mediaId) throw new Error(`Falha no upload de mídia pra envio: ${upload.rawError ?? 'sem media id'}`)
  return { header: { id: upload.mediaId } }
}
```

- [ ] **Passo 4: rodar e confirmar que passa**

- [ ] **Passo 5: commit**

```bash
git add supabase/functions/_shared/whatsapp/template-send-media.ts supabase/functions/_shared/whatsapp/template-send-media.test.ts
git commit -m "feat(whatsapp-oficial): resolve midia de header no momento do envio (template-send-media.ts)"
```

---

### Task 3: `_shared/whatsapp/meta-dispatch.ts` — roteamento único template/free/combined

**Contexto:** esta é a peça central do bloco. Substitui os 2 ramos duplicados de `send-whatsapp/index.ts` por UMA função testável.

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/meta-dispatch.ts`
- Criar: `supabase/functions/_shared/whatsapp/meta-dispatch.test.ts`

- [ ] **Passo 1: escrever os testes primeiro** — tabela de casos cobrindo (use mocks de `sendViaMetaOfficial`/`isWithin24hWindow`/`resolveSendTimeMedia` via injeção de dependência, não import direto, pra não precisar de rede real nem `supabase.rpc` real — ver Passo 3 pra saber como a função aceita essas dependências):

  1. `mode='template'`, template não-carrossel, sem header de mídia → chama `buildTemplateSendComponents` e `sendViaMetaOfficial` com `template:` preenchido, retorna sucesso.
  2. `mode='template'`, `tpl.isCarousel === true` → retorna erro claro sem tentar enviar (`ok: false`, mensagem citando "carrossel ainda não suportado no envio de campanha").
  3. `mode='free'`, dentro da janela, sem interativa → `sendViaMetaOfficial` chamado com `text:`.
  4. `mode='free'`, dentro da janela, COM interativa → `buildMetaInteractiveMessage` chamado, `sendViaMetaOfficial` com `interactiveBody:`.
  5. `mode='free'`, FORA da janela → `sendViaMetaOfficial` **nunca chamado**, retorna erro sintético `{ok:false, status:0, rawError: JSON.stringify({error:{code:131047,...}})}` (mesmo shape do código atual).
  6. `mode='combined'`, dentro da janela → comporta-se como `free` (caso 3/4).
  7. `mode='combined'`, dentro da janela, mas `sendViaMetaOfficial` (mockado) devolve erro com `code:131047` (corrida — a janela fechou entre a checagem e o envio) → dispatcher tenta de novo pelo caminho `template` na MESMA chamada, sem exigir nova invocação externa.
  8. `mode='combined'`, FORA da janela → vai direto pro caminho `template` (caso 1), nunca tenta `free`.
  9. `mode='template'` sem `officialTemplate` resolvido (undefined) → erro claro, nunca lança exceção não tratada.

- [ ] **Passo 2: rodar e confirmar falha**

- [ ] **Passo 3: implementar**

```ts
// supabase/functions/_shared/whatsapp/meta-dispatch.ts
//
// Roteamento único de envio Meta pelos 3 modos (message_mode, migration 531)
// -- substitui os 2 ramos quase-idênticos que existiam em
// send-whatsapp/index.ts (linhas ~1658-1745 e ~2663-2725 antes desta task).
// 'template': exige template aprovado + mesma WABA, nunca checa janela de
// 24h (é o único jeito de mandar mensagem business-initiated). 'free': só
// dentro da janela de 24h -- fora, erro sintético 131047 (mesmo contrato que
// classifyMetaError já reconhece). 'combined': tenta 'free' quando dentro da
// janela, mas se a Meta responder 131047 mesmo assim (corrida: a janela
// fechou entre a checagem local e o envio de verdade), cai pro caminho
// 'template' NA MESMA chamada -- evita que o lead fique sem receber nada só
// por um instante de corrida.
import { parseTemplateComponents } from './template-parse.ts'
import { buildTemplateSendComponents, type ResolvedMedia } from './template-send.ts'
import { defaultBindings, type TemplateBindings } from './template-bindings.ts'
import { buildMetaInteractiveMessage } from './meta-interactive-build.ts'
import { classifyMetaError } from './meta-errors.ts'
import { sendViaMetaOfficial, type MetaSendResult, type MetaTemplateParams } from './provider.ts'
import { resolveSendTimeMedia } from './template-send-media.ts'
import { isWithin24hWindow } from './window-check.ts'
import type { MessageMode } from './message-mode.ts'
import type { MessageVarsLead } from '../message-vars.ts'
import type { InteractiveMessage } from '../interactive-types.ts' // confirmar nome real do tipo lendo meta-interactive-build.ts antes de importar

export interface OfficialTemplateRow {
  name: string
  language: string
  parameter_format: 'NAMED' | 'POSITIONAL'
  components: unknown[]
  media_assets: { header?: string } | null
}

export interface DispatchMetaMessageParams {
  // deno-lint-ignore no-explicit-any
  supabase: any
  mode: MessageMode
  instanceId: string
  phoneNumberId: string
  to: string
  lead: MessageVarsLead
  leadId?: string
  officialTemplate?: OfficialTemplateRow
  templateBindings?: TemplateBindings | null
  freeText?: string
  freeMediaUrl?: string
  freeMediaType?: 'image' | 'video' | 'document' | 'audio'
  interactive?: InteractiveMessage
  appId: string // pra uploadMediaViaPhoneEndpoint via resolveSendTimeMedia -- na prática phoneNumberId já basta, appId fica só se necessário
}

export interface DispatchMetaMessageResult {
  result: MetaSendResult
  variant: 'template' | 'free'
  renderedText: string // texto real mandado -- pra recordOutbound gravar em whatsapp_messages.body em vez do body_text da campanha
}

async function sendTemplate(p: DispatchMetaMessageParams, accessTokenForMedia: string): Promise<DispatchMetaMessageResult> {
  if (!p.officialTemplate) {
    return { result: { ok: false, status: 0, rawError: 'Template não resolvido -- não deveria acontecer, o gate em send-whatsapp já deveria ter barrado antes' }, variant: 'template', renderedText: '' }
  }
  const tpl = parseTemplateComponents(p.officialTemplate.components)
  if (tpl.isCarousel) {
    return { result: { ok: false, status: 0, rawError: 'Carrossel ainda não suportado no envio de campanha (Bloco 6a) -- só a criação existe hoje' }, variant: 'template', renderedText: '' }
  }
  const bindings = p.templateBindings ?? defaultBindings(tpl)
  const media = await resolveSendTimeMedia(p.supabase, tpl, p.officialTemplate.media_assets ?? {}, p.phoneNumberId, accessTokenForMedia)
  const { components, renderedText } = buildTemplateSendComponents(tpl, bindings, p.lead, media as { header?: ResolvedMedia })
  const templateParams: MetaTemplateParams = { name: p.officialTemplate.name, language: p.officialTemplate.language, components }
  const result = await sendViaMetaOfficial(p.supabase, { instanceId: p.instanceId, phoneNumberId: p.phoneNumberId, to: p.to, template: templateParams })
  return { result, variant: 'template', renderedText }
}

async function sendFree(p: DispatchMetaMessageParams): Promise<DispatchMetaMessageResult> {
  const within = await isWithin24hWindow(p.supabase, p.instanceId, p.to, p.leadId)
  if (!within) {
    return {
      result: { ok: false, status: 0, rawError: JSON.stringify({ error: { code: 131047, message: 'Message failed to send because more than 24 hours have passed since the customer last replied to this number.' } }) },
      variant: 'free',
      renderedText: p.freeText ?? '',
    }
  }
  if (p.interactive) {
    const body = buildMetaInteractiveMessage(p.interactive, p.freeText ?? '')
    const result = await sendViaMetaOfficial(p.supabase, { instanceId: p.instanceId, phoneNumberId: p.phoneNumberId, to: p.to, interactiveBody: body })
    return { result, variant: 'free', renderedText: p.freeText ?? '' }
  }
  const result = await sendViaMetaOfficial(p.supabase, {
    instanceId: p.instanceId, phoneNumberId: p.phoneNumberId, to: p.to,
    text: p.freeText, mediaUrl: p.freeMediaUrl, mediaType: p.freeMediaType,
  })
  return { result, variant: 'free', renderedText: p.freeText ?? '' }
}

export async function dispatchMetaMessage(p: DispatchMetaMessageParams, accessTokenForMedia: string): Promise<DispatchMetaMessageResult> {
  if (p.mode === 'template') return sendTemplate(p, accessTokenForMedia)
  if (p.mode === 'free') return sendFree(p)

  // combined: tenta livre primeiro; se a janela já estava fechada OU se a
  // Meta recusar por 131047 na hora H (corrida), cai pro template.
  const freeAttempt = await sendFree(p)
  if (freeAttempt.result.ok) return freeAttempt
  if (classifyMetaError(freeAttempt.result.rawError ?? '') === 'outside_24h_window') {
    return sendTemplate(p, accessTokenForMedia)
  }
  return freeAttempt
}
```

(Ajustar o import de `InteractiveMessage` pro caminho/nome real depois de ler `meta-interactive-build.ts`/`interactive-types.ts` -- o plano assume o nome mas não confirmou o caminho exato do arquivo de tipos.)

**Nota sobre `accessTokenForMedia`:** só é usado no caminho `template` quando o header tem mídia (`resolveSendTimeMedia`); `sendViaMetaOfficial` busca seu PRÓPRIO token via `get_meta_token` internamente — os dois tokens são buscados separadamente porque `dispatchMetaMessage` não deveria depender de `sendViaMetaOfficial` expor o token que já buscou. Se isso gerar uma segunda chamada RPC desnecessária, é aceitável (a RPC é barata, não é uma chamada de rede externa) — não otimizar prematuramente.

- [ ] **Passo 4: rodar e confirmar que os 9 casos passam**

- [ ] **Passo 5: commit**

```bash
git add supabase/functions/_shared/whatsapp/meta-dispatch.ts supabase/functions/_shared/whatsapp/meta-dispatch.test.ts
git commit -m "feat(whatsapp-oficial): dispatchMetaMessage unifica envio template/free/combined"
```

---

### Task 4: `_shared/whatsapp/record-outbound.ts` — grava a mensagem enviada com o texto REAL

**Contexto:** hoje `whatsapp_messages.body` de um envio via template grava o `body_text` da CAMPANHA (texto genérico, sem variável resolvida) — achado real do plano macro ("histórico da IA errado"). `dispatchMetaMessage` já devolve `renderedText` (texto de verdade, resolvido). Também é a primeira vez que a coluna `interactive_sent` (migration 307, nunca usada) passa a ser gravada de fato.

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/record-outbound.ts`
- Criar: `supabase/functions/_shared/whatsapp/record-outbound.test.ts`

- [ ] **Passo 1: ler o INSERT em `whatsapp_messages` que já existe hoje em `send-whatsapp/index.ts`** (buscar `whatsapp_messages').insert` no arquivo) pra copiar EXATAMENTE as colunas gravadas hoje (org_id, instance_id, lead_id, phone, direction, body, external_id, status, sent_at, etc.) — não inventar um shape novo, só trocar `body` pelo `renderedText` e adicionar `interactive_sent`.

- [ ] **Passo 2: escrever teste(s)** confirmando que `recordOutbound` grava `body: renderedText` (não o `body_text` da campanha) e `interactive_sent: true` só quando `variant==='free' && interactive presente`.

- [ ] **Passo 3: implementar** `recordOutbound(supabase, params): Promise<void>` com a mesma forma de colunas confirmada no Passo 1, usando `renderedText`/`variant`/`waMessageId` do resultado de `dispatchMetaMessage`. Nunca lança — loga erro e segue (mesmo padrão de tolerância a falha de log já usado em todo o resto do projeto pra gravação de histórico, que não deve derrubar o envio em si).

- [ ] **Passo 4: rodar testes**

- [ ] **Passo 5: commit**

```bash
git add supabase/functions/_shared/whatsapp/record-outbound.ts supabase/functions/_shared/whatsapp/record-outbound.test.ts
git commit -m "feat(whatsapp-oficial): recordOutbound grava texto real enviado + interactive_sent"
```

---

### Task 5: religar `send-whatsapp/index.ts` — gate, dispatcher único, waba_id, message_variant

**Este é o núcleo do bloco. Antes de editar, leia `send-whatsapp/index.ts` INTEIRO (3249 linhas) uma vez** — os trechos abaixo são um mapa preciso de onde mexer, confirmados por leitura direta nesta sessão, mas o arquivo tem MUITO mais contexto ao redor (tratamento de erro, retry, anti-ban) que só faz sentido visto de ponta a ponta. Não tente editar só olhando os trechos citados aqui sem entender o fluxo completo do loop em que cada um vive.

**Arquivos:**
- Modificar: `supabase/functions/send-whatsapp/index.ts`

- [ ] **Sub-tarefa 5.1 — estender os SELECTs**

  - SELECT de `campaign_steps` (linha ~409): adicionar `whatsapp_template_id, message_mode, template_bindings` à lista de colunas.
  - SELECT de `officialTemplate` (linhas ~380-388): trocar `select('name, language, parameter_format, variable_map, instance_id')` por `select('name, language, parameter_format, variable_map, instance_id, components, media_assets, whatsapp_instances(waba_id)')`.
  - Confirmar que `campaign` (já `select('*, ...')`) dá acesso direto a `campaign.message_mode`/`campaign.template_bindings` sem mudança de select.

- [ ] **Sub-tarefa 5.2 — gate ANTES da chamada de cota (linha ~458)**

  Logo depois de resolver `officialTemplate` (~linha 388) e ANTES de `supabase.rpc('try_count_whatsapp_campaign_dispatch', ...)`, adicionar a checagem:
  - Resolver `mode = resolveMessageMode(campaign.message_mode ?? step?.message_mode, !!(campaign.whatsapp_template_id ?? step?.whatsapp_template_id))`.
  - Se `mode` for `'template'` ou `'combined'` E existir `whatsapp_template_id` vinculado MAS `officialTemplate` veio `null` (o filtro `.eq('status','approved')` não achou), fazer um SEGUNDO select rápido (sem o filtro de status) só em `whatsapp_templates` pra saber o status real (`pending`/`rejected`/`paused`/`disabled`):
    - `status === 'pending'` (ou `in_appeal`) → pausar a campanha com o MESMO padrão já usado em outros pontos do arquivo (`supabase.from('campaigns').update({status:'pausada', pause_reason:'template_pending', next_batch_step_id: step_id ?? null}).eq('id', campaign_id)`) e `return`/`continue` seguindo o MESMO controle de fluxo que o ponto de pausa mais próximo já usa (ler o contexto ao redor da linha 2408 ou 2901 pra replicar exatamente — não inventar um padrão novo).
    - `status IN ('rejected','paused','disabled')` (confirmar os valores reais do enum de `whatsapp_templates.status` lendo `database.ts`/uma migration antes de escrever a condição) → pausar com `pause_reason: 'template_unavailable'`, mesmo padrão de controle de fluxo.
  - Se `templateBindings` (de `campaign`/`step`) existirem e `validateBindings(parseTemplateComponents(officialTemplate.components), templateBindings, org_id)` retornar issues → **não pausar a campanha inteira** (é um problema de configuração pontual, não de disponibilidade do template) — marcar SÓ este destinatário como `status:'falhou', error_kind:'template_invalid'` (kind já existe, ver Bloco 1) e seguir pro próximo destinatário do loop, sem chamar a RPC de cota pra este.
  - **Só depois de passar por todas essas checagens** a chamada de cota (linha ~458) deve rodar — mover o bloco de gate pra ANTES dela, não depois.

- [ ] **Sub-tarefa 5.3 — waba_id em vez de instance_id (linhas ~1689 e ~2677)**

  Trocar `officialTemplate?.instance_id === config.instance_id` (multi) e `officialTemplate?.instance_id === instance!.id` (legado) por comparação de `waba_id`: `officialTemplate?.whatsapp_instances?.waba_id === instData?.waba_id` (multi) / `=== instance?.waba_id` (legado) — confirmar que `instData`/`instance` (que já vêm de selects com `whatsapp_instances(*)`) realmente expõem `waba_id` no objeto (deveriam, já que o select usa `*`).

- [ ] **Sub-tarefa 5.4 — substituir os 2 ramos duplicados por `dispatchMetaMessage`+`recordOutbound`**

  Trecho multi (linhas ~1658-1745) e trecho legado (linhas ~2663-2725): remover a montagem manual de `metaTemplateParamMulti`/`metaTemplateParamLegacy` via `buildNamedParameters`/`buildPositionalParameters` e a chamada direta a `sendViaMetaOfficial`. Substituir por UMA chamada a `dispatchMetaMessage({...}, accessTokenForMedia)` (buscar o `accessToken` via `get_meta_token` uma vez antes da chamada, mesmo padrão já usado em outros pontos do arquivo pra obter token) seguida de `recordOutbound(...)` quando `result.ok`. Os DOIS ramos (multi e legado) devem passar a chamar exatamente a mesma função — a duplicação estrutural do arquivo (loop multi vs loop legado) continua existindo (não é escopo deste bloco unificar os 2 LOOPS), só a parte de MONTAR/ENVIAR a mensagem Meta deixa de estar duplicada.

- [ ] **Sub-tarefa 5.5 — `message_variant` nos updates de sucesso**

  Nos 2 pontos de update completo de sucesso (linhas ~1833-1840 multi, ~2821-2828 legado), adicionar `message_variant: dispatchResult.variant` ao payload do `.update(...)`. Os 2 pontos de update mínimo (linhas ~1579-1581, ~2595-2597, caso "já enviado antes") não precisam do campo (são só uma correção de status, não uma gravação nova).

- [ ] **Sub-tarefa 5.6 — `deno check` comparado ao baseline**

```bash
cd supabase/functions
git stash push -- send-whatsapp/index.ts
deno check --config deno.json send-whatsapp/index.ts 2>&1 | grep -c error
git stash pop
deno check --config deno.json send-whatsapp/index.ts 2>&1 | grep -c error
```

- [ ] **Sub-tarefa 5.7: commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(whatsapp-oficial): send-whatsapp usa dispatchMetaMessage, gate de template e waba_id"
```

---

### Task 6: ciclo de vida em `auto-resume-campaigns` — retomar campanha esperando template

**Arquivos:**
- Modificar: `supabase/functions/auto-resume-campaigns/index.ts`

- [ ] **Passo 1: ler o handler `daily_limit` (linhas ~443-472) de ponta a ponta como referência de padrão** (claim atômico + reset de campos + log).

- [ ] **Passo 2: adicionar um novo bloco de trigger**, seguindo a mesma estrutura dos triggers existentes (buscar campanhas `pausada` com `pause_reason IN ('template_pending')`, joinar o `whatsapp_template_id` da campanha, checar se o template já está `approved`):

```ts
  // Bloco 6a (Fase 3): campanha pausada esperando aprovação de template --
  // retoma sozinha quando o template aprovar. 'template_unavailable'
  // (reprovado/pausado/desativado) NÃO retoma sozinho -- precisa de
  // intervenção humana (corrigir e reenviar o template), só notifica.
  const { data: pendingTemplateCampaigns } = await supabase
    .from('campaigns')
    .select('id, org_id, whatsapp_template_id, next_batch_step_id')
    .eq('status', 'pausada')
    .eq('pause_reason', 'template_pending')
    .not('whatsapp_template_id', 'is', null)

  for (const campaign of pendingTemplateCampaigns ?? []) {
    try {
      const { data: tpl } = await supabase.from('whatsapp_templates').select('status').eq('id', campaign.whatsapp_template_id).maybeSingle()
      if (tpl?.status !== 'approved') continue

      const { data: updated } = await supabase
        .from('campaigns')
        .update({ status: 'enviando', pause_reason: null })
        .eq('id', campaign.id)
        .eq('status', 'pausada')
        .eq('pause_reason', 'template_pending')
        .select('id')
        .maybeSingle()
      if (!updated) continue // outra instância do cron já retomou

      // disparar o próximo lote imediatamente, mesmo padrão já usado pelos
      // outros triggers deste arquivo pra campanhas recém-retomadas (ver
      // como daily_limit/rate_limit chamam send-whatsapp logo após o update
      // acima -- replicar o mesmo padrão de invocação, não inventar um novo).
    } catch (e) {
      console.error(`[auto-resume-campaigns] falha ao tentar retomar campanha ${campaign.id} (template_pending):`, e instanceof Error ? e.message : String(e))
    }
  }
```

(Confirmar, lendo o restante do arquivo, COMO os outros triggers disparam o próximo lote depois de retomar — provavelmente uma chamada HTTP interna pro próprio `send-whatsapp` ou um enqueue — e replicar exatamente esse mecanismo em vez de inventar um novo.)

- [ ] **Passo 3: `template_unavailable`/`meta_billing` — só notificação, sem retomada automática**

  Adicionar um bloco (pode ser mais simples, só leitura + notificação deduplicada — ver se o arquivo já tem algum helper de "notificar uma vez só" pra reaproveitar, ex. pra `no_engagement`) que avisa o usuário quando uma campanha está pausada há mais de N minutos por `template_unavailable` ou `meta_billing`, sem tentar retomar sozinho (esses 2 motivos exigem ação humana: corrigir/contestar o template, ou configurar pagamento).

- [ ] **Passo 4: `deno check` comparado ao baseline** (mesmo padrão de sempre)

- [ ] **Passo 5: rodar a suíte de testes do arquivo, se existir**

- [ ] **Passo 6: commit**

```bash
git add supabase/functions/auto-resume-campaigns/index.ts
git commit -m "feat(whatsapp-oficial): auto-resume-campaigns retoma campanha quando template aprova"
```

---

### Task 7: fast-path de retomada em `template-status-update.ts`

**Contexto:** sem isso, uma campanha só retoma na próxima vez que o cron `auto-resume-campaigns` rodar (pode levar minutos) — o fast-path retoma na hora, assim que o webhook de status do template chega.

**Arquivos:**
- Criar: `supabase/functions/_shared/campaign-template-resume.ts`
- Modificar: `supabase/functions/meta-whatsapp-webhook/template-status-update.ts`

- [ ] **Passo 1: extrair a lógica de retomada da Task 6 pra uma função compartilhada** `_shared/campaign-template-resume.ts`, exportando `resumeCampaignsWaitingForTemplate(supabase, templateId: string, newStatus: string): Promise<void>` — mesma lógica de claim atômico da Task 6, mas escopada a UM `templateId` específico (não a busca ampla por todas as campanhas pendentes).

- [ ] **Passo 2: fazer a Task 6 (`auto-resume-campaigns`) e este arquivo novo usarem a MESMA função** (`auto-resume-campaigns` chama pra TODOS os templates aprovados pendentes; `template-status-update.ts` chama só pro template que acabou de mudar) — evita duplicar a lógica de claim atômico duas vezes.

- [ ] **Passo 3: em `template-status-update.ts`, depois do UPDATE de status do template (linhas ~107-114 hoje)**, chamar `resumeCampaignsWaitingForTemplate(supabase, template.id, newStatus)`.

- [ ] **Passo 4: escrever/ajustar testes** em `campaign-template-resume.test.ts` e no teste existente de `template-status-update.test.ts` (ler o padrão de mock já usado no arquivo antes de adaptar).

- [ ] **Passo 5: `deno check` comparado ao baseline** nos 2 arquivos modificados

- [ ] **Passo 6: commit**

```bash
git add supabase/functions/_shared/campaign-template-resume.ts supabase/functions/_shared/campaign-template-resume.test.ts supabase/functions/meta-whatsapp-webhook/template-status-update.ts
git commit -m "feat(whatsapp-oficial): fast-path retoma campanha assim que o template aprova/reprova"
```

---

### Task 8: recorrência — gravar `whatsapp_template_id`/`message_mode`/`template_bindings` no frontend (sem migration)

**Contexto:** este é só o lado FRONTEND do bug de recorrência (ver "Contexto herdado" acima) — a RPC SQL que materializa a ocorrência (`create_campaign_schedule_occurrence`, migration 451) continua sem copiar esses 3 campos, e ISSO fica pendente pro controller da sessão aplicar depois (exige dry-run de migration). Gravar esses campos no jsonb agora já deixa o dado disponível pra quando a RPC for corrigida — sem isso, mesmo corrigindo a RPC depois, não haveria nada pra copiar.

**Arquivos:**
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: ler as linhas ~1673-1698 (objeto `campaign_template` do INSERT de `campaign_schedules`) e ~1900-1939 (INSERT de campanha avulsa, onde `whatsapp_template_id` já é gravado corretamente na linha ~1918) pra confirmar os nomes reais de variável (`waProvider`, `isTemplateMode`, `data.whatsapp_template_id`, `isSequence`) antes de editar.**

- [ ] **Passo 2: adicionar ao objeto `campaign_template`** (dentro do INSERT de `campaign_schedules`), usando a MESMA condição já usada nos pontos 2/3 (UPDATE/INSERT de campanha avulsa) pra consistência:

```ts
            // Bloco 6a (Fase 3): faltava aqui -- só os pontos de UPDATE/INSERT
            // de campanha avulsa gravavam whatsapp_template_id; a recorrência
            // nunca gravava (bug real, campanha recorrente perdia o vínculo
            // de template). message_mode/template_bindings idem -- primeira
            // vez que qualquer um dos 3 pontos os grava.
            whatsapp_template_id: (!isSequence && waProvider === 'meta_official') ? (data.whatsapp_template_id || null) : null,
            message_mode: (!isSequence && waProvider === 'meta_official') ? (messageMode ?? null) : null,
            template_bindings: (!isSequence && waProvider === 'meta_official') ? (templateBindings ?? null) : null,
```

(Os nomes `messageMode`/`templateBindings` são placeholders — o Bloco 6b ainda não criou esse estado no wizard. Se essas variáveis não existirem ainda no componente nesta task, usar `null` fixo pra `message_mode`/`template_bindings` agora — só `whatsapp_template_id` tem estado real disponível hoje — e deixar um comentário `// TODO Bloco 6b: gravar message_mode/template_bindings reais quando o estado existir`. NÃO inventar estado novo nesta task — isso é escopo do Bloco 6b.)

- [ ] **Passo 3: `pnpm build`**

- [ ] **Passo 4: commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "fix(whatsapp-oficial): recorrencia passa a gravar whatsapp_template_id (campaign_schedules)"
```

---

### Task 9: verificação final

- [ ] **Passo 1: suíte completa do backend**

```bash
cd supabase/functions
deno test --config deno.json --no-check --allow-env --permit-no-files .
```
Esperado: nenhuma falha NOVA (baseline conhecido: 1 falha pré-existente em `stripe-prices.test.ts`, precisa `--allow-read`).

- [ ] **Passo 2: `pnpm build` + `pnpm vitest run`**

- [ ] **Passo 3: confirmar que nenhuma migration SQL nova foi criada** (`git diff --stat` contra o commit antes da Task 1 -- nenhum arquivo em `supabase/migrations/` deveria aparecer).

- [ ] **Passo 4: registrar limitações conhecidas** (pro controller da sessão continuar depois): carrossel não enviável via campanha ainda; RPC `create_campaign_schedule_occurrence` ainda não copia os 3 campos novos (fica pendente, migration a ser feita separadamente); Bloco 6b (wizard) ainda não existe, então NENHUMA campanha nova vai conseguir configurar `message_mode`/`template_bindings` pela UI ainda — só campanhas manipuladas via SQL/API conseguiriam exercitar o `mode='combined'`/`'free'` completo até o Bloco 6b estar pronto. **NÃO fazer deploy em produção nesta task** — mesmo padrão de todos os blocos anteriores desta fase, aguardando decisão do usuário.
