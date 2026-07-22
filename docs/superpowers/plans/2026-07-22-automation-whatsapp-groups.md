# Grupos de WhatsApp em Automações e Fluxos Plus — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adicionar "Grupo de WhatsApp" como destino selecionável na ação de envio de WhatsApp, tanto em Automações simples quanto em Fluxos Plus, com suporte a mídia (imagem/vídeo/documento) e menção @all — sem alterar a arquitetura "1 execução = 1 lead" dos dois motores (o lead que disparou o gatilho continua resolvendo as variáveis de personalização, mesmo quando a mensagem vai para um grupo).

**Architecture:** Nenhuma migration nova. Reaproveita a tabela `whatsapp_groups` já existente (catálogo sincronizado via `/whatsapp-groups`). O payload JSON da ação de WhatsApp (`trigger_actions.action_payload` em Automações simples; `node.data.payload` em Fluxos Plus) ganha campos opcionais novos (`target`, `group_jid`, `group_name`, `media_type`, `media_url`, `mention_all`), retrocompatíveis — ações já salvas sem esses campos continuam se comportando exatamente como hoje (destino = lead, texto puro).

**Tech Stack:** React + TypeScript (frontend), Deno Edge Functions (`trigger-processor`, `flow-processor`), Supabase (Postgres + JS client), Evolution API (WhatsApp gateway).

## Global Constraints

- Nenhuma migration de schema — só payload JSON e código.
- `payload` em Automações simples (`src/pages/Automations.tsx`) é sempre `Record<string, string>` (todos os campos são strings, mesmo os que representam booleano — ex.: `mention_all: 'true' | 'false'`). Em Fluxos Plus (`node.data.payload`), o tipo é `Record<string, unknown>` e aceita valores nativos (`mention_all: boolean`).
- `whatsapp_groups` tem colunas: `id, org_id, instance_id, group_jid, name, picture_url, participant_count, is_announce, is_favorite, last_synced_at, created_at, updated_at`.
- Nunca usar `value=""` em opção de `CustomSelect` (é baseado em Radix Select, que rejeita valor vazio em item — usar um sentinel como `'none'`).
- `deno check --no-lock supabase/functions/send-whatsapp/index.ts` tem baseline de exatamente 15 erros pré-existentes (não relacionados a este projeto) — depois de qualquer edição nesse arquivo, o comando deve continuar reportando exatamente 15. `trigger-processor/index.ts` e `flow-processor/index.ts` — rodar o mesmo comando ANTES de editar para estabelecer a baseline real de cada um (não assumir 0).
- Nunca disparar automação/fluxo real para lead ou grupo de produção. Testes manuais usam a org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`.
- Deploy de Edge Function no self-hosted é manual: SFTP do arquivo para `/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/<nome-da-function>/index.ts` (e para `_shared/<arquivo>.ts` quando aplicável) + `docker restart dizpara_supabase-functions-1`. Deploy de frontend: `git push` + `POST https://painel-admin.contadordepadaria.com/api/trpc/services.app.deployService` com body `{"json":{"projectName":"dizpara","serviceName":"dizpara-front"}}`.

---

### Task 1: `_shared/whatsapp-media.ts` — extrair MIME_MAP e composingDelayMs

**Files:**
- Create: `supabase/functions/_shared/whatsapp-media.ts`
- Create: `supabase/functions/_shared/whatsapp-media.test.ts`
- Modify: `supabase/functions/send-whatsapp/index.ts:53-58` (remove `composingDelayMs` local, importar)
- Modify: `supabase/functions/send-whatsapp/index.ts:673-680` (primeira ocorrência de `MIME_MAP`, remover e importar)
- Modify: `supabase/functions/send-whatsapp/index.ts` (segunda ocorrência de `MIME_MAP`, por volta da linha 1748 — remover a declaração local duplicada, se houver; usar a importada)

**Interfaces:**
- Produces: `MIME_MAP: Record<string, string>`, `composingDelayMs(text: string | null | undefined): number` — usados por `trigger-processor` (Task 2) e `flow-processor` (Task 3).

- [ ] **Step 1: Criar o módulo compartilhado**

```ts
// supabase/functions/_shared/whatsapp-media.ts

// Mapa de extensão → mimetype, usado ao enviar documento via Evolution API (sendMedia).
export const MIME_MAP: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  gif: 'image/gif', webp: 'image/webp',
  mp4: 'video/mp4', mov: 'video/quicktime',
}

// Delay de "digitando..." antes de enviar (o delay é "presence time before sending message"
// na Evolution API). Um delay fixo curto (1s) parece robô; escalar por caractere + jitter
// imita uma pessoa digitando — humanização anti-ban.
// ~55ms/caractere (≈ digitação humana casual), piso 1,5s, teto 8s, jitter ±20%.
export function composingDelayMs(text: string | null | undefined): number {
  const len = (text ?? '').length
  const base = Math.min(8000, Math.max(1500, Math.round(len * 55)))
  const jitter = Math.round(base * (Math.random() * 0.4 - 0.2)) // ±20%
  return Math.max(1000, base + jitter)
}
```

- [ ] **Step 2: Escrever os testes**

```ts
// supabase/functions/_shared/whatsapp-media.test.ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { MIME_MAP, composingDelayMs } from './whatsapp-media.ts'

Deno.test('MIME_MAP - resolve extensões comuns de documento', () => {
  assertEquals(MIME_MAP.pdf, 'application/pdf')
  assertEquals(MIME_MAP.docx, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
})

Deno.test('composingDelayMs - texto vazio ou nulo retorna o piso mínimo', () => {
  const a = composingDelayMs('')
  const b = composingDelayMs(null)
  const c = composingDelayMs(undefined)
  assertEquals(a >= 1000 && a <= 1900, true)
  assertEquals(b >= 1000 && b <= 1900, true)
  assertEquals(c >= 1000 && c <= 1900, true)
})

Deno.test('composingDelayMs - nunca retorna menos que 1000ms', () => {
  for (let i = 0; i < 30; i++) {
    assertEquals(composingDelayMs('a') >= 1000, true)
  }
})

Deno.test('composingDelayMs - texto muito longo é limitado ao teto (8000ms base + até 20% jitter)', () => {
  const longText = 'x'.repeat(1000) // base = min(8000, max(1500, 1000*55)) = 8000
  for (let i = 0; i < 30; i++) {
    const d = composingDelayMs(longText)
    assertEquals(d <= 8000 * 1.2, true)
  }
})

Deno.test('composingDelayMs - texto curto usa o piso de 1500ms de base antes do jitter', () => {
  // 10 chars * 55ms = 550ms, abaixo do piso de 1500ms de base
  for (let i = 0; i < 30; i++) {
    const d = composingDelayMs('curtinho!!')
    assertEquals(d >= 1000 && d <= 1500 * 1.2, true)
  }
})
```

- [ ] **Step 3: Rodar os testes**

Run: `cd supabase/functions/_shared && deno test --allow-none whatsapp-media.test.ts`
Expected: `ok | 5 passed | 0 failed`

- [ ] **Step 4: Estabelecer a baseline de erros de `send-whatsapp/index.ts` antes de editar**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx deno check --no-lock supabase/functions/send-whatsapp/index.ts 2>&1 | tail -3`
Expected: `Found 15 errors.` (baseline conhecida, confirmada em sessões anteriores)

- [ ] **Step 5: Substituir as duas declarações locais de `MIME_MAP` e a de `composingDelayMs` por import**

No topo do arquivo `supabase/functions/send-whatsapp/index.ts`, junto aos outros imports (próximo à linha 1-10), adicionar:

```ts
import { MIME_MAP, composingDelayMs } from '../_shared/whatsapp-media.ts'
```

Remover a função local `composingDelayMs` (linhas 53-58, o bloco de comentário acima dela pode ficar ou ser movido para o novo arquivo — já foi para o novo arquivo, então remover o bloco inteiro daqui).

Remover a primeira declaração local `const MIME_MAP: Record<string, string> = { ... }` (linhas 673-680).

Remover a segunda declaração local de `MIME_MAP` (por volta da linha 1748 — buscar `const MIME_MAP` novamente no arquivo; se for a mesma constante redeclarada em outro escopo de função, remover também, já que agora vem do import de módulo, visível em todo o arquivo).

- [ ] **Step 6: Verificar que a baseline de erros não mudou**

Run: `npx deno check --no-lock supabase/functions/send-whatsapp/index.ts 2>&1 | tail -3`
Expected: `Found 15 errors.` — o mesmo número do Step 4. Se for diferente, revisar a substituição (provavelmente um `import` duplicado ou uma referência a `MIME_MAP`/`composingDelayMs` que ficou fora do escopo do import).

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/_shared/whatsapp-media.ts supabase/functions/_shared/whatsapp-media.test.ts supabase/functions/send-whatsapp/index.ts
git commit -m "refactor(whatsapp): extrai MIME_MAP e composingDelayMs para _shared/whatsapp-media.ts"
```

---

### Task 2: `trigger-processor/index.ts` — destino grupo + mídia + @all em `actionSendWhatsApp`

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts:450-504` (função `actionSendWhatsApp` inteira)

**Interfaces:**
- Consumes: `MIME_MAP`, `composingDelayMs` de `../_shared/whatsapp-media.ts` (Task 1).
- Produces: nenhuma interface nova exposta a outros arquivos — `actionSendWhatsApp` continua chamada só internamente por `executeAction` (linha ~412-414), assinatura inalterada.

- [ ] **Step 1: Estabelecer a baseline de erros antes de editar**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx deno check --no-lock supabase/functions/trigger-processor/index.ts 2>&1 | tail -3`
Expected: anote o número exato reportado (ex.: `Found N errors.`) — essa é a baseline a preservar nos steps seguintes.

- [ ] **Step 2: Substituir a função `actionSendWhatsApp`**

Localizar o bloco atual (linhas 450-504):

```ts
async function actionSendWhatsApp(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
  message_body?: string,
) {
  if (!lead.phone) return
  if (lead.unsubscribed_whatsapp) return

  const payload = trigger.action_payload as {
    instance_id?: string
    message?: string
  }

  const template = payload.message ?? ''
  const message = interpolateVars(
    template.replace(/\{mensagem\}/gi, escapeReplacement(message_body ?? '')),
    lead,
  )

  const { data: instance } = await supabase
    .from('whatsapp_instances')
    .select('id, evolution_url, instance_name')
    .eq('id', payload.instance_id)
    .eq('org_id', trigger.org_id)
    .single()

  if (!instance) return

  const { data: vaultEvoKey } = await supabase.rpc('get_evolution_key', { p_instance_id: instance.id })

  const phone = lead.phone.replace(/\D/g, '')
  const evoUrl = instance.evolution_url || EVOLUTION_API_URL
  const apiKey = (vaultEvoKey as string | null) || EVO_KEY
  if (!apiKey) {
    console.error(`[actionSendWhatsApp] API key não encontrada para instância ${instance.id} — mensagem não enviada`)
    return
  }

  const res = await fetch(`${evoUrl}/message/sendText/${instance.instance_name}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: apiKey,
    },
    body: JSON.stringify({ number: phone, textMessage: { text: message } }),
    signal: AbortSignal.timeout(15_000),
  })

  if (!res.ok) {
    const body = await res.text()
    console.error(`[trigger-processor] Evolution API retornou ${res.status}:`, body)
    throw new Error(`Evolution API error: ${res.status}`)
  }
}
```

Substituir por:

```ts
async function actionSendWhatsApp(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
  message_body?: string,
) {
  const payload = trigger.action_payload as {
    instance_id?: string
    message?: string
    target?: 'lead' | 'group'
    group_jid?: string
    media_url?: string
    media_type?: 'image' | 'video' | 'document' | ''
    mention_all?: string // 'true' | 'false' — payload de Automações simples é sempre string
  }

  const target = payload.target === 'group' ? 'group' : 'lead'

  // Guards de destino lead (telefone/opt-out) não fazem sentido para grupo —
  // mesmo precedente já usado em campanhas (campaign_recipients.recipient_type='wa_group').
  if (target === 'lead') {
    if (!lead.phone) return
    if (lead.unsubscribed_whatsapp) return
  }

  const template = payload.message ?? ''
  const message = interpolateVars(
    template.replace(/\{mensagem\}/gi, escapeReplacement(message_body ?? '')),
    lead,
  )

  const { data: instance } = await supabase
    .from('whatsapp_instances')
    .select('id, evolution_url, instance_name')
    .eq('id', payload.instance_id)
    .eq('org_id', trigger.org_id)
    .single()

  if (!instance) return

  let number: string
  if (target === 'group') {
    const groupJid = String(payload.group_jid ?? '').trim()
    if (!groupJid) return
    // Ownership check — o grupo precisa pertencer a este org e a esta instância.
    const { data: group } = await supabase
      .from('whatsapp_groups')
      .select('group_jid')
      .eq('group_jid', groupJid)
      .eq('org_id', trigger.org_id)
      .eq('instance_id', instance.id)
      .maybeSingle()
    if (!group) {
      console.error(`[actionSendWhatsApp] Grupo ${groupJid} não encontrado para org/instância — mensagem não enviada`)
      return
    }
    number = groupJid
  } else {
    number = lead.phone!.replace(/\D/g, '')
  }

  const { data: vaultEvoKey } = await supabase.rpc('get_evolution_key', { p_instance_id: instance.id })

  const evoUrl = instance.evolution_url || EVOLUTION_API_URL
  const apiKey = (vaultEvoKey as string | null) || EVO_KEY
  if (!apiKey) {
    console.error(`[actionSendWhatsApp] API key não encontrada para instância ${instance.id} — mensagem não enviada`)
    return
  }

  const mentionsEveryOne = target === 'group' && payload.mention_all === 'true'
  const mediaUrl = payload.media_url?.trim() || ''
  const mediaType = payload.media_type || ''

  let res: Response
  if (mediaUrl && mediaType) {
    const fileName = decodeURIComponent(mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo')
    const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
    const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
    const mediaPayload: Record<string, unknown> = {
      number, mediatype: mediaType, media: mediaUrl,
      delay: composingDelayMs(message),
    }
    if (mediaType === 'document') {
      mediaPayload.fileName = fileName
      mediaPayload.mimetype = mimetype
      if (message.trim()) mediaPayload.caption = message
    } else {
      mediaPayload.caption = message
    }
    if (mentionsEveryOne) mediaPayload.mentionsEveryOne = true
    res = await fetch(`${evoUrl}/message/sendMedia/${instance.instance_name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
      body: JSON.stringify(mediaPayload),
      signal: AbortSignal.timeout(25_000),
    })
  } else {
    res = await fetch(`${evoUrl}/message/sendText/${instance.instance_name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: apiKey,
      },
      body: JSON.stringify({
        number, text: message,
        delay: composingDelayMs(message), linkPreview: true,
        ...(mentionsEveryOne ? { mentionsEveryOne: true } : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    })
  }

  if (!res.ok) {
    const body = await res.text()
    console.error(`[trigger-processor] Evolution API retornou ${res.status}:`, body)
    throw new Error(`Evolution API error: ${res.status}`)
  }
}
```

**Nota:** o `sendText` legado usava `textMessage: { text: message }` (formato antigo do DTO). O novo código usa `text: message` direto no corpo, igual ao formato já usado em `send-whatsapp/index.ts:1049-1053` (formato atual da Evolution API — o DTO `textMessage` aninhado é uma variante mais antiga que a API ainda aceita, mas o padrão já estabelecido no restante do produto usa o formato plano). Isso é uma correção de consistência, não uma mudança de comportamento — ambos os formatos são aceitos pela Evolution API para `sendText`.

- [ ] **Step 3: Adicionar o import do módulo compartilhado**

No topo do arquivo `supabase/functions/trigger-processor/index.ts`, junto aos imports existentes (linha 1-3):

```ts
import { MIME_MAP, composingDelayMs } from '../_shared/whatsapp-media.ts'
```

- [ ] **Step 4: Verificar que a baseline de erros não aumentou**

Run: `npx deno check --no-lock supabase/functions/trigger-processor/index.ts 2>&1 | tail -3`
Expected: mesmo número (ou menor) do Step 1.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "feat(automations): suporte a grupo de WhatsApp, midia e @all em actionSendWhatsApp"
```

---

### Task 3: `flow-processor/index.ts` — destino grupo + mídia + @all no node WhatsApp

**Files:**
- Modify: `supabase/functions/flow-processor/index.ts:772-801` (bloco `resource === 'whatsapp'` dentro de `executeActionNode`)

**Interfaces:**
- Consumes: `MIME_MAP`, `composingDelayMs` de `../_shared/whatsapp-media.ts` (Task 1); `orgId` já disponível no escopo de `executeActionNode` (parâmetro existente).
- Produces: nenhuma interface nova — o formato do `payload` (`node.data.payload`) é o mesmo `SendWhatsAppPayload` documentado na spec, compartilhado conceitualmente com Task 2, mas aqui os campos podem vir como tipos nativos (`mention_all: boolean`), não string.

- [ ] **Step 1: Estabelecer a baseline de erros antes de editar**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx deno check --no-lock supabase/functions/flow-processor/index.ts 2>&1 | tail -3`
Expected: anote o número exato — baseline a preservar.

- [ ] **Step 2: Substituir o bloco `resource === 'whatsapp'`**

Bloco atual (linhas 772-801):

```ts
    } else if (resource === 'whatsapp') {
      const message = resolveTokens(String(payload.message ?? ''), lead, nodes, nodesLog)
      nodeInput = sanitizeIO({ ...contextSnapshot, interpolated_message: message }) as Record<string, unknown>
      const instanceId = String(payload.instance_id ?? '')
      if (message && instanceId && lead.phone) {
        // BUG-9 FIX: verificar org_id para evitar uso cross-org de instâncias WhatsApp
        const { data: instance } = await supabase
          .from('whatsapp_instances')
          .select('instance_name, evolution_url')
          .eq('id', instanceId)
          .eq('org_id', orgId)
          .single()

        if (!instance) throw new Error(`Instância WhatsApp ${instanceId} não encontrada para este org`)

        const instanceName = instance.instance_name ?? instanceId
        const evoUrl = instance.evolution_url || EVOLUTION_API_URL
        const phone = lead.phone.replace(/\D/g, '')

        const { data: vaultKey } = await supabase.rpc('get_evolution_key', { p_instance_id: instanceId })
        const apiKey = (vaultKey as string | null) || EVO_KEY

        if (!shouldSkipRealEffect('whatsapp', !dryRun)) {
          await fetch(`${evoUrl}/message/sendText/${instanceName}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
            body: JSON.stringify({ number: phone, textMessage: { text: message } }),
          })
        }
      }
    } else if (resource === 'email') {
```

Substituir por:

```ts
    } else if (resource === 'whatsapp') {
      const message = resolveTokens(String(payload.message ?? ''), lead, nodes, nodesLog)
      nodeInput = sanitizeIO({ ...contextSnapshot, interpolated_message: message }) as Record<string, unknown>
      const instanceId = String(payload.instance_id ?? '')
      const target = payload.target === 'group' ? 'group' : 'lead'
      const groupJid = String(payload.group_jid ?? '').trim()
      const hasDestination = target === 'group' ? !!groupJid : !!lead.phone

      if (message && instanceId && hasDestination) {
        // BUG-9 FIX: verificar org_id para evitar uso cross-org de instâncias WhatsApp
        const { data: instance } = await supabase
          .from('whatsapp_instances')
          .select('instance_name, evolution_url')
          .eq('id', instanceId)
          .eq('org_id', orgId)
          .single()

        if (!instance) throw new Error(`Instância WhatsApp ${instanceId} não encontrada para este org`)

        const instanceName = instance.instance_name ?? instanceId
        const evoUrl = instance.evolution_url || EVOLUTION_API_URL

        let number: string
        if (target === 'group') {
          const { data: group } = await supabase
            .from('whatsapp_groups')
            .select('group_jid')
            .eq('group_jid', groupJid)
            .eq('org_id', orgId)
            .eq('instance_id', instanceId)
            .maybeSingle()
          if (!group) throw new Error(`Grupo de WhatsApp ${groupJid} não encontrado para este org/instância`)
          number = groupJid
        } else {
          number = lead.phone!.replace(/\D/g, '')
        }

        const { data: vaultKey } = await supabase.rpc('get_evolution_key', { p_instance_id: instanceId })
        const apiKey = (vaultKey as string | null) || EVO_KEY

        const mentionsEveryOne = target === 'group' && payload.mention_all === true
        const mediaUrl = String(payload.media_url ?? '').trim()
        const mediaType = String(payload.media_type ?? '') as 'image' | 'video' | 'document' | ''

        if (!shouldSkipRealEffect('whatsapp', !dryRun)) {
          if (mediaUrl && mediaType) {
            const fileName = decodeURIComponent(mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo')
            const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
            const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
            const mediaPayload: Record<string, unknown> = {
              number, mediatype: mediaType, media: mediaUrl,
              delay: composingDelayMs(message),
            }
            if (mediaType === 'document') {
              mediaPayload.fileName = fileName
              mediaPayload.mimetype = mimetype
              if (message.trim()) mediaPayload.caption = message
            } else {
              mediaPayload.caption = message
            }
            if (mentionsEveryOne) mediaPayload.mentionsEveryOne = true
            await fetch(`${evoUrl}/message/sendMedia/${instanceName}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
              body: JSON.stringify(mediaPayload),
            })
          } else {
            await fetch(`${evoUrl}/message/sendText/${instanceName}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
              body: JSON.stringify({
                number, text: message,
                delay: composingDelayMs(message),
                ...(mentionsEveryOne ? { mentionsEveryOne: true } : {}),
              }),
            })
          }
        }
      }
    } else if (resource === 'email') {
```

- [ ] **Step 3: Adicionar o import do módulo compartilhado**

No topo do arquivo `supabase/functions/flow-processor/index.ts`, junto aos imports existentes (linha 1-5):

```ts
import { MIME_MAP, composingDelayMs } from '../_shared/whatsapp-media.ts'
```

- [ ] **Step 4: Verificar que a baseline de erros não aumentou**

Run: `npx deno check --no-lock supabase/functions/flow-processor/index.ts 2>&1 | tail -3`
Expected: mesmo número (ou menor) do Step 1.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/flow-processor/index.ts
git commit -m "feat(flows): suporte a grupo de WhatsApp, midia e @all no node WhatsApp"
```

---

### Task 4: `flow-processor/index.ts` — guard no node Campanha contra campanhas de grupo

**Files:**
- Modify: `supabase/functions/flow-processor/index.ts:1349-1374` (função `executeCampaignOperation`)

**Interfaces:**
- Consumes: nada novo.
- Produces: comportamento de `executeCampaignOperation` muda apenas para `operation === 'start_for_lead'` quando a campanha alvo tem recipients de grupo — passa a lançar erro (capturado pelo `catch` já existente em `executeActionNode`, mesmo padrão de `BUG-8 FIX`/`BUG-9 FIX` do arquivo) em vez de inserir.

- [ ] **Step 1: Substituir o branch `start_for_lead`**

Bloco atual (linhas 1364-1368):

```ts
  if (operation === 'start_for_lead') {
    // BUG-2 FIX: campaign_recipients não tem coluna org_id
    await supabase.from('campaign_recipients')
      .insert({ campaign_id: campaignId, lead_id: lead.id, status: 'pendente' })
      .select().maybeSingle()
  } else if (operation === 'pause') {
```

Substituir por:

```ts
  if (operation === 'start_for_lead') {
    // Campanhas de grupo de WhatsApp e campanhas de lead são audiências mutuamente
    // exclusivas neste produto — não faz sentido "adicionar este lead" a uma campanha
    // cuja lista de destinatários já é fixa (grupos). Ver campaign_recipients.recipient_type.
    const { data: groupRecipient } = await supabase
      .from('campaign_recipients')
      .select('id')
      .eq('campaign_id', campaignId)
      .eq('recipient_type', 'wa_group')
      .limit(1)
      .maybeSingle()
    if (groupRecipient) {
      throw new Error(`Campanha ${campaignId} é uma campanha de grupos de WhatsApp — não é possível adicionar leads individuais a ela`)
    }
    // BUG-2 FIX: campaign_recipients não tem coluna org_id
    await supabase.from('campaign_recipients')
      .insert({ campaign_id: campaignId, lead_id: lead.id, status: 'pendente' })
      .select().maybeSingle()
  } else if (operation === 'pause') {
```

- [ ] **Step 2: Verificar a baseline de erros (mesma do Task 3, deve continuar igual)**

Run: `npx deno check --no-lock supabase/functions/flow-processor/index.ts 2>&1 | tail -3`
Expected: mesmo número anotado no Task 3 Step 1.

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/flow-processor/index.ts
git commit -m "fix(flows): bloqueia adicionar lead individual a campanha de grupos de WhatsApp"
```

---

### Task 5: `src/pages/Automations.tsx` — UI de destino/mídia/@all na ação WhatsApp

**Files:**
- Modify: `src/pages/Automations.tsx:136` (destructuring de `useOrg()`)
- Modify: `src/pages/Automations.tsx:174-181` (declarar estado de `whatsappGroups` junto aos outros `useState` de listas)
- Modify: `src/pages/Automations.tsx:226-240` (`useEffect` de carregamento — adicionar fetch condicional de `whatsapp_groups`, refeito quando a instância selecionada mudar)
- Modify: `src/pages/Automations.tsx:274-285` (validação em `handleSave`)
- Modify: `src/pages/Automations.tsx:662-696` (bloco de UI da ação `send_whatsapp`)

**Interfaces:**
- Consumes: `useOrg().canUseWhatsApp` (já existe, `src/contexts/OrgContext.tsx:49`); `DbWhatsappGroup` de `@/types/database` (já existe).
- Produces: nenhuma interface nova exportada — mudança interna ao componente da página.

- [ ] **Step 1: Importar `DbWhatsappGroup` e destructurar `canUseWhatsApp`**

Em `src/pages/Automations.tsx:44`, o import de tipos já existe:
```ts
import type { DbTrigger, TriggerAction, TriggerEventType, TriggerActionType, DbWhatsAppInstance, DbEmailConfig } from '@/types/database'
```
Adicionar `DbWhatsappGroup` à lista:
```ts
import type { DbTrigger, TriggerAction, TriggerEventType, TriggerActionType, DbWhatsAppInstance, DbEmailConfig, DbWhatsappGroup } from '@/types/database'
```

Em `src/pages/Automations.tsx:136`:
```ts
const { org } = useOrg()
```
Trocar por:
```ts
const { org, canUseWhatsApp } = useOrg()
```

- [ ] **Step 2: Adicionar estado de `whatsappGroups`**

Em `src/pages/Automations.tsx`, junto ao `useState` de `groups`/`captureForms` (linhas 180-181):
```ts
const [groups, setGroups] = useState<{ id: string; name: string; color: string }[]>([])
const [captureForms, setCaptureForms] = useState<{ id: string; title: string }[]>([])
```
Adicionar:
```ts
const [groups, setGroups] = useState<{ id: string; name: string; color: string }[]>([])
const [captureForms, setCaptureForms] = useState<{ id: string; title: string }[]>([])
const [whatsappGroups, setWhatsappGroups] = useState<DbWhatsappGroup[]>([])
```

- [ ] **Step 3: Buscar `whatsapp_groups` quando a instância selecionada na ação `send_whatsapp` mudar**

Adicionar um novo `useEffect`, próximo ao `useEffect` de carregamento inicial (depois do bloco das linhas 226-240):

```ts
// Grupos de WhatsApp sincronizados para a instância escolhida na ação send_whatsapp.
useEffect(() => {
  const instanceId = actionPayloads.send_whatsapp?.instance_id
  if (!instanceId || !org?.id) { setWhatsappGroups([]); return }
  supabase
    .from('whatsapp_groups')
    .select('*')
    .eq('org_id', org.id)
    .eq('instance_id', instanceId)
    .order('is_favorite', { ascending: false })
    .order('name')
    .then(({ data, error }) => {
      if (error) { setWhatsappGroups([]); return }
      setWhatsappGroups((data ?? []) as DbWhatsappGroup[])
    })
}, [actionPayloads.send_whatsapp?.instance_id, org?.id])
```

- [ ] **Step 4: Validação em `handleSave`**

Em `src/pages/Automations.tsx:277-284`, bloco atual:
```ts
if (at === 'send_whatsapp') {
  if (!p.instance_id) {
    toast.error(waInstances.length === 0
      ? 'Conecte uma instância WhatsApp em Conexões antes de criar este gatilho'
      : 'Selecione uma instância WhatsApp')
    return
  }
  if (!p.message?.trim()) { toast.error('Digite a mensagem do WhatsApp'); return }
}
```
Substituir por:
```ts
if (at === 'send_whatsapp') {
  if (!p.instance_id) {
    toast.error(waInstances.length === 0
      ? 'Conecte uma instância WhatsApp em Conexões antes de criar este gatilho'
      : 'Selecione uma instância WhatsApp')
    return
  }
  if (!p.message?.trim()) { toast.error('Digite a mensagem do WhatsApp'); return }
  if (p.target === 'group' && !p.group_jid) {
    toast.error('Selecione um grupo de WhatsApp')
    return
  }
}
```

- [ ] **Step 5: Substituir o bloco de UI da ação `send_whatsapp`**

Bloco atual (`src/pages/Automations.tsx:662-696`):
```tsx
{/* WhatsApp */}
{at === 'send_whatsapp' && (
  <>
    <div className="space-y-1.5">
      <Label className="text-xs">Instância WhatsApp</Label>
      {waInstances.length === 0 ? (
        <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
          Nenhuma instância conectada. Conecte uma em Conexões primeiro.
        </p>
      ) : (
        <CustomSelect
          value={p.instance_id ?? ''}
          onValueChange={v => setPayload(at, prev => ({ ...prev, instance_id: v }))}
          placeholder="Selecione uma instância..."
          options={waInstances.map(i => ({
            value: i.id,
            label: i.instance_name,
            sublabel: i.phone_number ? `+${i.phone_number}` : undefined,
          }))}
        />
      )}
    </div>
    <div className="space-y-1.5">
      <Label className="text-xs">Mensagem</Label>
      <textarea
        ref={waMessageRef}
        rows={4}
        value={p.message ?? ''}
        onChange={e => setPayload(at, prev => ({ ...prev, message: e.target.value }))}
        placeholder="Olá {nome}, tudo bem?"
        className="w-full border border-input rounded-xl px-4 py-3 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 resize-none"
      />
      <VarChips vars={waVars} onInsert={v => setPayload(at, prev => ({ ...prev, message: (prev.message ?? '') + v }))} />
    </div>
  </>
)}
```

Substituir por:
```tsx
{/* WhatsApp */}
{at === 'send_whatsapp' && (
  <>
    <div className="space-y-1.5">
      <Label className="text-xs">Instância WhatsApp</Label>
      {waInstances.length === 0 ? (
        <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
          Nenhuma instância conectada. Conecte uma em Conexões primeiro.
        </p>
      ) : (
        <CustomSelect
          value={p.instance_id ?? ''}
          onValueChange={v => setPayload(at, prev => ({ ...prev, instance_id: v, group_jid: '', group_name: '' }))}
          placeholder="Selecione uma instância..."
          options={waInstances.map(i => ({
            value: i.id,
            label: i.instance_name,
            sublabel: i.phone_number ? `+${i.phone_number}` : undefined,
          }))}
        />
      )}
    </div>

    {canUseWhatsApp && (
      <div className="space-y-1.5">
        <Label className="text-xs">Destino</Label>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setPayload(at, prev => ({ ...prev, target: 'lead' }))}
            className={`flex-1 text-xs font-medium rounded-xl px-3 py-2 border transition-colors ${
              (p.target ?? 'lead') === 'lead' ? 'border-brand-blue bg-brand-blue/10 text-brand-blue' : 'border-input text-muted-foreground'
            }`}
          >
            Lead (telefone)
          </button>
          <button
            type="button"
            onClick={() => setPayload(at, prev => ({ ...prev, target: 'group' }))}
            className={`flex-1 text-xs font-medium rounded-xl px-3 py-2 border transition-colors ${
              p.target === 'group' ? 'border-brand-blue bg-brand-blue/10 text-brand-blue' : 'border-input text-muted-foreground'
            }`}
          >
            Grupo de WhatsApp
          </button>
        </div>
        {p.target === 'group' && (
          <p className="text-[10px] text-muted-foreground">
            As variáveis ({'{nome}'}, {'{email}'}, etc.) continuam resolvendo pelo lead que disparou o gatilho.
          </p>
        )}
      </div>
    )}

    {p.target === 'group' && canUseWhatsApp && (
      <div className="space-y-1.5">
        <Label className="text-xs">Grupo</Label>
        {!p.instance_id ? (
          <p className="text-xs text-muted-foreground">Selecione uma instância primeiro.</p>
        ) : whatsappGroups.length === 0 ? (
          <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
            Nenhum grupo sincronizado para esta instância. Sincronize em Grupos WhatsApp primeiro.
          </p>
        ) : (
          <CustomSelect
            value={p.group_jid ?? ''}
            onValueChange={v => {
              const g = whatsappGroups.find(g => g.group_jid === v)
              setPayload(at, prev => ({ ...prev, group_jid: v, group_name: g?.name ?? '' }))
            }}
            placeholder="Selecione um grupo..."
            options={whatsappGroups.map(g => ({ value: g.group_jid, label: g.name }))}
          />
        )}
      </div>
    )}

    <div className="space-y-1.5">
      <Label className="text-xs">Mensagem</Label>
      <textarea
        ref={waMessageRef}
        rows={4}
        value={p.message ?? ''}
        onChange={e => setPayload(at, prev => ({ ...prev, message: e.target.value }))}
        placeholder="Olá {nome}, tudo bem?"
        className="w-full border border-input rounded-xl px-4 py-3 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 resize-none"
      />
      <VarChips vars={waVars} onInsert={v => setPayload(at, prev => ({ ...prev, message: (prev.message ?? '') + v }))} />
    </div>

    <div className="space-y-1.5">
      <Label className="text-xs">Mídia (opcional)</Label>
      <CustomSelect
        value={p.media_type || 'none'}
        onValueChange={v => setPayload(at, prev => ({ ...prev, media_type: v === 'none' ? '' : v }))}
        options={[
          { value: 'none', label: 'Nenhuma' },
          { value: 'image', label: 'Imagem' },
          { value: 'video', label: 'Vídeo' },
          { value: 'document', label: 'Documento' },
        ]}
      />
      {!!p.media_type && (
        <Input
          value={p.media_url ?? ''}
          onChange={e => setPayload(at, prev => ({ ...prev, media_url: e.target.value }))}
          placeholder="https://.../arquivo.jpg"
          type="url"
        />
      )}
    </div>

    {p.target === 'group' && canUseWhatsApp && (
      <label className="flex items-center gap-2 text-xs cursor-pointer">
        <input
          type="checkbox"
          checked={p.mention_all === 'true'}
          onChange={e => setPayload(at, prev => ({ ...prev, mention_all: e.target.checked ? 'true' : 'false' }))}
        />
        Marcar @all (mencionar todos os participantes do grupo)
      </label>
    )}
  </>
)}
```

- [ ] **Step 6: Rodar o typecheck**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx tsc -p tsconfig.app.json --noEmit --pretty false 2>&1 | tail -30`
Expected: nenhuma saída (limpo).

- [ ] **Step 7: Commit**

```bash
git add src/pages/Automations.tsx
git commit -m "feat(automations): UI de destino grupo de WhatsApp, midia e @all na acao send_whatsapp"
```

---

### Task 6: `FlowConfigPanel.tsx` — mesma UI no node WhatsApp + fix do seletor de Campanha

**Files:**
- Modify: `src/components/features/flow-editor/FlowConfigPanel.tsx:246` (destructuring de `useOrg()`)
- Modify: `src/components/features/flow-editor/FlowConfigPanel.tsx:294-306` (query `campaigns` — excluir campanhas de grupo)
- Modify: `src/components/features/flow-editor/FlowConfigPanel.tsx:308-320` (query `waInstances` — adicionar query irmã `whatsappGroups`)
- Modify: `src/components/features/flow-editor/FlowConfigPanel.tsx:1274-1308` (bloco de payload do node WhatsApp)

**Interfaces:**
- Consumes: `useOrg().canUseWhatsApp`; `DbWhatsappGroup` de `@/types/database`.
- Produces: nenhuma interface nova exportada.

- [ ] **Step 1: Destructurar `canUseWhatsApp`**

Em `src/components/features/flow-editor/FlowConfigPanel.tsx:246`:
```ts
const { org } = useOrg()
```
Trocar por:
```ts
const { org, canUseWhatsApp } = useOrg()
```

- [ ] **Step 2: Importar `DbWhatsappGroup`**

Confirmar/adicionar no topo do arquivo (junto aos outros imports de tipos de `@/types/database`, se já houver um import desse módulo; caso contrário criar):
```ts
import type { DbWhatsappGroup } from '@/types/database'
```

- [ ] **Step 3: Excluir campanhas de grupo do seletor de Campanha**

Bloco atual (`src/components/features/flow-editor/FlowConfigPanel.tsx:294-306`):
```ts
const { data: campaigns = [] } = useQuery({
  queryKey: ['flow-campaigns', orgId],
  queryFn: async () => {
    const { data, error } = await supabase
      .from('campaigns')
      .select('id, name')
      .eq('org_id', orgId!)
      .order('name')
    if (error) throw error
    return data ?? []
  },
  enabled: !!orgId,
})
```
Substituir por:
```ts
const { data: campaigns = [] } = useQuery({
  queryKey: ['flow-campaigns', orgId],
  queryFn: async () => {
    const { data, error } = await supabase
      .from('campaigns')
      .select('id, name')
      .eq('org_id', orgId!)
      .order('name')
    if (error) throw error
    const all = data ?? []
    if (all.length === 0) return all
    // Exclui campanhas de grupo de WhatsApp — não fazem sentido no node "Campanha"
    // (que adiciona 1 lead por vez a uma campanha; grupo já tem lista fixa de destinatários).
    const { data: groupRows } = await supabase
      .from('campaign_recipients')
      .select('campaign_id')
      .eq('recipient_type', 'wa_group')
      .in('campaign_id', all.map(c => c.id))
    const groupCampaignIds = new Set((groupRows ?? []).map(r => r.campaign_id))
    return all.filter(c => !groupCampaignIds.has(c.id))
  },
  enabled: !!orgId,
})
```

- [ ] **Step 4: Adicionar query de `whatsappGroups`**

Depois do bloco `waInstances` (`src/components/features/flow-editor/FlowConfigPanel.tsx:308-320`), adicionar:
```ts
// instance_id do node WhatsApp atualmente selecionado — computado fora da query
// para reagir à troca de instância no node sem precisar de useEffect separado.
const selectedInstanceId = String(
  ((selectedNode?.data as Record<string, unknown> | undefined)?.payload as Record<string, unknown> | undefined)?.instance_id ?? ''
)

const { data: whatsappGroups = [] } = useQuery<DbWhatsappGroup[]>({
  queryKey: ['flow-wa-groups', orgId, selectedInstanceId],
  queryFn: async () => {
    const { data, error } = await supabase
      .from('whatsapp_groups')
      .select('*')
      .eq('org_id', orgId!)
      .eq('instance_id', selectedInstanceId)
      .order('is_favorite', { ascending: false })
      .order('name')
    if (error) throw error
    return (data ?? []) as DbWhatsappGroup[]
  },
  enabled: !!orgId && !!selectedInstanceId,
})
```

- [ ] **Step 5: Passar `whatsappGroups` e `canUseWhatsApp` para `ActionPanel` e `ActionPayloadFields`**

Em `src/components/features/flow-editor/FlowConfigPanel.tsx:519-530` (chamada de `ActionPanel`):
```tsx
{type === 'action' && (
  <ActionPanel
    nodeId={id}
    data={data as unknown as import('./types').ActionNodeData}
    groups={groups as { id: string; name: string }[]}
    campaigns={campaigns as { id: string; name: string }[]}
    waInstances={waInstances as { id: string; instance_name: string; status: string }[]}
    emailConfigs={emailConfigs as { id: string; name: string }[]}
    patch={patch}
    onChangeData={onChangeData}
    contextVars={contextVars}
    flowId={flowId}
  />
)}
```
Adicionar as duas props novas:
```tsx
{type === 'action' && (
  <ActionPanel
    nodeId={id}
    data={data as unknown as import('./types').ActionNodeData}
    groups={groups as { id: string; name: string }[]}
    campaigns={campaigns as { id: string; name: string }[]}
    waInstances={waInstances as { id: string; instance_name: string; status: string }[]}
    whatsappGroups={whatsappGroups}
    canUseWhatsApp={canUseWhatsApp}
    emailConfigs={emailConfigs as { id: string; name: string }[]}
    patch={patch}
    onChangeData={onChangeData}
    contextVars={contextVars}
    flowId={flowId}
  />
)}
```

Em `ActionPanelProps` (`src/components/features/flow-editor/FlowConfigPanel.tsx:805-816`), adicionar os dois campos:
```ts
type ActionPanelProps = {
  nodeId: string
  data: import('./types').ActionNodeData
  groups: { id: string; name: string }[]
  campaigns: { id: string; name: string }[]
  waInstances: { id: string; instance_name: string; status: string }[]
  whatsappGroups: DbWhatsappGroup[]
  canUseWhatsApp: boolean
  emailConfigs: { id: string; name: string }[]
  patch: (partial: Partial<FlowNode['data']>) => void
  onChangeData: (nodeId: string, newData: Partial<FlowNode['data']>) => void
  contextVars?: FlowVar[]
  flowId?: string
}
```

Na função `ActionPanel` (`src/components/features/flow-editor/FlowConfigPanel.tsx:891`), incluir os dois parâmetros na desestruturação:
```ts
function ActionPanel({ nodeId, data, groups, campaigns, waInstances, whatsappGroups, canUseWhatsApp, emailConfigs, patch, onChangeData, contextVars = LEAD_VARS, flowId }: ActionPanelProps) {
```

No local onde `ActionPanel` renderiza `<ActionPayloadFields ... />` (`src/components/features/flow-editor/FlowConfigPanel.tsx:960-973`), adicionar as duas props:
```tsx
<ActionPayloadFields
  nodeId={nodeId}
  resource={resource}
  operation={operation}
  payload={payload}
  groups={groups}
  campaigns={campaigns}
  waInstances={waInstances}
  whatsappGroups={whatsappGroups}
  canUseWhatsApp={canUseWhatsApp}
  emailConfigs={emailConfigs}
  patchPayload={patchPayload}
  onChangeData={onChangeData}
  contextVars={contextVars}
  flowId={flowId}
/>
```

Em `PayloadFieldsProps` (`src/components/features/flow-editor/FlowConfigPanel.tsx:999-1012`), adicionar os dois campos:
```ts
type PayloadFieldsProps = {
  nodeId: string
  resource: ActionResource
  operation: ActionOperation
  payload: Record<string, unknown>
  groups: { id: string; name: string }[]
  campaigns: { id: string; name: string }[]
  waInstances: { id: string; instance_name: string; status: string }[]
  whatsappGroups: DbWhatsappGroup[]
  canUseWhatsApp: boolean
  emailConfigs: { id: string; name: string }[]
  patchPayload: (p: Record<string, unknown>) => void
  onChangeData: (nodeId: string, newData: Partial<FlowNode['data']>) => void
  contextVars?: FlowVar[]
  flowId?: string
}
```

Na função `ActionPayloadFields` (linha 1014, verificar assinatura completa e incluir os dois novos parâmetros na desestruturação, seguindo o mesmo padrão de `waInstances`/`campaigns` já presentes).

- [ ] **Step 6: Substituir o bloco de payload do node WhatsApp**

Bloco atual (`src/components/features/flow-editor/FlowConfigPanel.tsx:1274-1308`):
```tsx
// whatsapp + send_message
if (resource === 'whatsapp' && operation === 'send_message') {
  return (
    <>
      <div className={fieldCls}>
        <label className={labelCls}>Instância WhatsApp</label>
        <CustomSelect
          value={(payload.instance_id as string) ?? ''}
          onValueChange={(val) => patchPayload({ instance_id: val })}
          options={waInstances.map(w => ({
            value: w.id,
            label: (w.instance_name ?? w.id) + (w.status !== 'connected' ? ' (desconectado)' : ''),
          }))}
          placeholder="Selecione…"
          size="sm"
        />
      </div>
      <div className={fieldCls}>
        <label className={labelCls}>Mensagem</label>
        <textarea
          ref={waRef}
          className={textareaCls}
          rows={4}
          placeholder="Olá, {nome}! Como posso ajudar?"
          value={(payload.message as string) ?? ''}
          onChange={(e) => patchPayload({ message: e.target.value })}
        />
        <VarChips
          fieldRef={waRef}
          onInsert={(val) => patchPayload({ message: val })}
          vars={contextVars}
        />
      </div>
    </>
  )
}
```

Substituir por:
```tsx
// whatsapp + send_message
if (resource === 'whatsapp' && operation === 'send_message') {
  const target = (payload.target as string) === 'group' ? 'group' : 'lead'
  const mediaType = (payload.media_type as string) ?? 'none'
  return (
    <>
      <div className={fieldCls}>
        <label className={labelCls}>Instância WhatsApp</label>
        <CustomSelect
          value={(payload.instance_id as string) ?? ''}
          onValueChange={(val) => patchPayload({ instance_id: val, group_jid: '', group_name: '' })}
          options={waInstances.map(w => ({
            value: w.id,
            label: (w.instance_name ?? w.id) + (w.status !== 'connected' ? ' (desconectado)' : ''),
          }))}
          placeholder="Selecione…"
          size="sm"
        />
      </div>

      {canUseWhatsApp && (
        <div className={fieldCls}>
          <label className={labelCls}>Destino</label>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => patchPayload({ target: 'lead' })}
              className={`flex-1 text-xs font-medium rounded-lg px-3 py-2 border transition-colors ${
                target === 'lead' ? 'border-slate-900 bg-slate-100' : 'border-slate-200 text-slate-500'
              }`}
            >
              Lead (telefone)
            </button>
            <button
              type="button"
              onClick={() => patchPayload({ target: 'group' })}
              className={`flex-1 text-xs font-medium rounded-lg px-3 py-2 border transition-colors ${
                target === 'group' ? 'border-slate-900 bg-slate-100' : 'border-slate-200 text-slate-500'
              }`}
            >
              Grupo de WhatsApp
            </button>
          </div>
        </div>
      )}

      {target === 'group' && canUseWhatsApp && (
        <div className={fieldCls}>
          <label className={labelCls}>Grupo</label>
          {!payload.instance_id ? (
            <p className="text-xs text-slate-400">Selecione uma instância primeiro.</p>
          ) : whatsappGroups.length === 0 ? (
            <p className="text-xs text-amber-600">Nenhum grupo sincronizado para esta instância.</p>
          ) : (
            <CustomSelect
              value={(payload.group_jid as string) ?? ''}
              onValueChange={(val) => {
                const g = whatsappGroups.find(g => g.group_jid === val)
                patchPayload({ group_jid: val, group_name: g?.name ?? '' })
              }}
              options={whatsappGroups.map(g => ({ value: g.group_jid, label: g.name }))}
              placeholder="Selecione…"
              size="sm"
            />
          )}
        </div>
      )}

      <div className={fieldCls}>
        <label className={labelCls}>Mensagem</label>
        <textarea
          ref={waRef}
          className={textareaCls}
          rows={4}
          placeholder="Olá, {nome}! Como posso ajudar?"
          value={(payload.message as string) ?? ''}
          onChange={(e) => patchPayload({ message: e.target.value })}
        />
        <VarChips
          fieldRef={waRef}
          onInsert={(val) => patchPayload({ message: val })}
          vars={contextVars}
        />
      </div>

      <div className={fieldCls}>
        <label className={labelCls}>Mídia (opcional)</label>
        <CustomSelect
          value={mediaType}
          onValueChange={(val) => patchPayload({ media_type: val === 'none' ? '' : val })}
          options={[
            { value: 'none', label: 'Nenhuma' },
            { value: 'image', label: 'Imagem' },
            { value: 'video', label: 'Vídeo' },
            { value: 'document', label: 'Documento' },
          ]}
          size="sm"
        />
        {mediaType !== 'none' && (
          <input
            className={inputCls}
            type="url"
            placeholder="https://.../arquivo.jpg"
            value={(payload.media_url as string) ?? ''}
            onChange={(e) => patchPayload({ media_url: e.target.value })}
          />
        )}
      </div>

      {target === 'group' && canUseWhatsApp && (
        <label className="flex items-center gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={payload.mention_all === true}
            onChange={(e) => patchPayload({ mention_all: e.target.checked })}
          />
          Marcar @all (mencionar todos os participantes do grupo)
        </label>
      )}
    </>
  )
}
```

- [ ] **Step 7: Rodar o typecheck**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx tsc -p tsconfig.app.json --noEmit --pretty false 2>&1 | tail -30`
Expected: nenhuma saída (limpo).

- [ ] **Step 8: Commit**

```bash
git add src/components/features/flow-editor/FlowConfigPanel.tsx
git commit -m "feat(flows): UI de destino grupo de WhatsApp, midia e @all no node WhatsApp; exclui campanhas de grupo do seletor de Campanha"
```

---

### Task 7: Build final e deploy guiado

**Files:** nenhum arquivo novo — só verificação e deploy dos artefatos das Tasks 1-6.

- [ ] **Step 1: Rodar o build de produção do frontend**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npm run build 2>&1 | tail -15`
Expected: `✓ built in ...s` sem erros.

- [ ] **Step 2: Confirmar as baselines finais de `deno check` nas 3 functions tocadas**

Run:
```bash
npx deno check --no-lock supabase/functions/send-whatsapp/index.ts 2>&1 | tail -3
npx deno check --no-lock supabase/functions/trigger-processor/index.ts 2>&1 | tail -3
npx deno check --no-lock supabase/functions/flow-processor/index.ts 2>&1 | tail -3
```
Expected: cada uma reportando exatamente a mesma contagem anotada nos respectivos Steps 1/4 das Tasks 1-3 (nenhuma baseline aumentou).

- [ ] **Step 3 (PARE — confirmação explícita antes de deployar em produção):**

Antes de continuar, apresente ao usuário: lista de arquivos alterados (`git log --oneline` desde o início do plano), resultado dos checks acima, e pergunte explicitamente se pode prosseguir com o deploy em produção (Edge Functions + frontend). Só continue após confirmação explícita — não assuma.

- [ ] **Step 4: Deploy das Edge Functions via SSH/SFTP**

Ordem: `_shared/whatsapp-media.ts` primeiro (dependência das outras duas), depois `send-whatsapp`, `trigger-processor`, `flow-processor` — depois um único `docker restart dizpara_supabase-functions-1` ao final (não é preciso reiniciar entre cada arquivo, o container lê os arquivos ao reiniciar).

Usar o runbook já estabelecido na sessão: SFTP de cada arquivo para `/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/<pasta>/<arquivo>` via script Python com `paramiko` (credenciais SSH já usadas nesta sessão), seguido de `docker restart dizpara_supabase-functions-1`.

- [ ] **Step 5: Verificar saúde das functions após o restart**

Run: `curl -s -o /dev/null -w "%{http_code}\n" -X POST https://dizpara.com/functions/v1/trigger-processor --max-time 15`
Expected: `401` (rejeita chamada sem auth — confirma que o container bootou e a função está servindo).

Repetir para `flow-processor` e `send-whatsapp`.

- [ ] **Step 6: Deploy do frontend**

```bash
git push origin main
curl -s -X POST "https://painel-admin.contadordepadaria.com/api/trpc/services.app.deployService" \
  -H "Authorization: Bearer ac7a3f1cf3a43bf1096302ead8be40d6ef349d0dc176681dd03c2515f628ca98" \
  -H "Content-Type: application/json" \
  -d '{"json":{"projectName":"dizpara","serviceName":"dizpara-front"}}'
```
Expected: resposta `{}` (sucesso, mesmo padrão já usado nesta sessão).

- [ ] **Step 7: Confirmar site no ar**

Run: `curl -s -o /dev/null -w "%{http_code}\n" https://dizpara.com --max-time 15`
Expected: `200`.

- [ ] **Step 8: Testes manuais na org de teste (não pular)**

Usando a org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77` com um grupo de WhatsApp de teste dedicado, validar manualmente os 5 casos listados na seção "Testes / verificação" da spec (`docs/superpowers/specs/2026-07-22-automation-whatsapp-groups-design.md`) antes de considerar o projeto concluído.
