# Bloco 7 — Webhook: paridade de cliques entre Meta e Evolution

> **Para quem for executar:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans pra executar este plano tarefa a tarefa. Passos usam checkbox (`- [ ]`) pra rastreamento.

**Objetivo:** hoje, quando um lead clica num botão/lista numa mensagem enviada pela Evolution, o webhook correspondente (`whatsapp-webhook/index.ts`) já faz tudo: extrai o id do botão clicado, acha de qual campanha/passo veio, grava o clique em `campaign_button_events`, aplica a intenção declarada (qualifica/descarta lead, notifica "quer falar com humano", opt-out se clicou "Parar") e manda a intenção real pro `trigger-processor` decidir a automação. O webhook da Meta (`meta-whatsapp-webhook/index.ts`) **não faz NADA disso** — extrai só o texto visível do clique, nunca grava em `campaign_button_events`, só resolve origem pra campanha simples (nunca passo de sequência), e manda sempre `null`/`[]`/`null` pro trigger-processor. Este bloco fecha essa lacuna real.

**Escopo explicitamente FORA deste bloco:** qualquer mudança de UI; qualquer migration nova (a tabela `campaign_button_events` e as colunas `wa_message_id`/`interactive_sent` já existem — só faltam tipos TypeScript e lógica de leitura/escrita real do lado Meta).

**Arquitetura:** um módulo novo, `_shared/interactive-intent.ts`, concentra a lógica de resolução de intenção que hoje só existe (e só é usada de verdade) do lado Evolution — os dois webhooks passam a importar dali, eliminando a cópia morta que já existe no lado Meta. `extract-meta.ts` ganha a extração de clique que falta. O core do bloco é religar `meta-whatsapp-webhook/index.ts` com uma cascata de resolução de origem em 3 níveis (rápido → médio → heurística), documentada abaixo.

**Tech stack:** Deno (Edge Functions), Postgres (só leitura/escrita de colunas/tabela já existentes).

---

## Contexto herdado (confirmado nesta sessão por leitura direta do código real — não redescobrir)

- **`meta-whatsapp-webhook/index.ts` hoje não faz nada disso**: `extract-meta.ts:136-138` (`isStructuredReply`) só serve pra PULAR os gates de opt-out por texto quando o clique é estruturado — nunca extrai o id/payload do botão. `MetaTemplateButtonClick.payload` está tipado (`extract-meta.ts`) mas **nunca lido em lugar nenhum**. A correlação de origem (linhas ~471-486) só busca `campaign_recipients` com `.is('step_id', null)` — decisão de escopo documentada no próprio comentário ("sequência/interativa via Meta ainda não existe"), não um bug. A chamada ao `trigger-processor` (~585-589) sempre manda `interactive_reply: null, interactive_options: [], declared_intent: null` — hardcoded. Não há INSERT em `campaign_button_events` neste arquivo. `applyDeclaredIntentUpdate` (linhas ~722-754) é uma CÓPIA morta (sem nenhum call site) de `whatsapp-webhook/index.ts:907-940`.
- **`whatsapp-webhook/index.ts` (Evolution) já tem tudo funcionando** — é o MODELO a replicar: `extractInteractiveReply` (extração do clique, específica do formato Baileys — NÃO reutilizável direto pro lado Meta, cada provider tem seu próprio parser de payload cru), 2 queries de correlação (uma `.is('step_id', null)` pra campanha simples, outra `.not('step_id', 'is', null)` + join em `campaign_steps` pra sequência — linhas ~510-528), escolhe a mais recente entre as duas (linha ~542), resolve `declaredIntent` via `resolveButtonIntent` (linha ~569-570), grava `campaign_button_events` (linhas ~577-584), trata `parar` como opt-out (linhas ~588-601), aplica `applyDeclaredIntentUpdate` pras demais intenções (linha ~606-608), manda os 3 campos REAIS pro trigger-processor.
- **Funções a mover pra `_shared/interactive-intent.ts`** (todas hoje em `whatsapp-webhook/extract.ts`, PROVIDER-AGNÓSTICAS — operam só sobre o jsonb `interactive` salvo em `campaigns`/`campaign_steps`, nunca sobre o formato cru do provider):
  - `resolveButtonIntent(interactiveJson: unknown, buttonId: string): 'interessado'|'sem_interesse'|'talvez'|'falar_humano'|'parar'|null` (`extract.ts:232-245`).
  - `getInteractiveOptionLabels(interactiveJson: unknown): string[]` (`extract.ts:255-282`).
  - `resolveDegradedNumericReply(interactiveJson: unknown, n: string): string | null` (`extract.ts:289-294`).
  - `applyDeclaredIntentUpdate(supabase, leadId, orgId, intent): Promise<void>` (`whatsapp-webhook/index.ts:907-943` — usa `logError` de `_shared/log-error.ts`, `increment_lead_score` RPC, e as tabelas `leads`/`notifications`). Copiar o corpo EXATO (já tem a guarda de irreversibilidade `interessado`/`sem_interesse` correta, achado real de revisão anterior — não simplificar).
  - `extractInteractiveReply` do lado Evolution (`extract.ts:200-223`) **NÃO se move** — é específica do formato Baileys (`msg.message.buttonsResponseMessage`/`listResponseMessage`), fica onde está.
- **`extract-meta.ts` precisa ganhar** uma extração equivalente (formato Meta, bem diferente do Baileys): clique em botão de TEMPLATE chega como `{type:'button', button:{text, payload}}`; clique em interativa livre chega como `{type:'interactive', interactive:{type:'button_reply'|'list_reply', button_reply:{id,title}, list_reply:{id,title,description?}}}`. O `payload` de um botão QUICK_REPLY de template (Bloco 6a, `template-send.ts:paramFromButton`) tem o formato `dzp1.<índice>.<intent|->` (ex.: `dzp1.0.interessado`) — `parseDizparaPayload` precisa reconhecer esse formato específico.
- **`campaign_button_events`** (tabela já existe, migration 307): `id, org_id, campaign_id, recipient_id, button_id, button_label, declared_intent, clicked_at`. RLS só SELECT pra `authenticated` (INSERT só via `service_role`, que é como as Edge Functions rodam). **Não está tipada em `src/shared/types/database.ts`** — precisa adicionar.
- **`campaign_recipients.wa_message_id`** (coluna já existe, migration 347) — **não está tipada em `DbCampaignRecipient`** (`database.ts:525-553`) — precisa adicionar.
- **`whatsapp_messages.interactive_sent`** (jsonb, migration 307, tipado como `InteractiveMessage | null` em `database.ts:736`) — **Bloco 6a grava ERRADO**: `_shared/whatsapp/record-outbound.ts:44-49` grava o booleano literal `true` em vez do objeto `InteractiveMessage` de verdade, quando deveria gravar `params.interactive` (o objeto real enviado). Isso PRECISA ser corrigido neste bloco porque a estratégia de resolução de origem (ver abaixo) depende de LER esse campo de volta pra reconstruir `interactiveJson` pra automações/fluxos (que não usam `campaign_recipients`, só `whatsapp_messages`).
- **`trigger-processor/index.ts`**: já aceita e usa de verdade `interactive_reply`/`interactive_options`/`declared_intent` no body (linhas ~126-163, repassados até `actionAiQualifyLead` ~1340-1368) — quando `declared_intent` vem preenchido, a IA nem roda (custo zero); `interactive_reply`/`interactive_options` viram tag `<BOTAO>` no prompt. Este bloco só precisa MANDAR os valores reais — o lado que recebe já está pronto.

---

### Task 1: tipos — `campaign_button_events` + `wa_message_id`

**Arquivos:**
- Modificar: `src/shared/types/database.ts`

- [ ] **Passo 1: adicionar a interface `DbCampaignButtonEvent`** (campos exatos da migration 307, seção "Contexto herdado" acima) e registrar no mapa de tabelas do arquivo (mesmo padrão de `TableDef` já usado pras outras tabelas — ler um exemplo próximo, ex. `campaign_recipients`, antes de escrever).

- [ ] **Passo 2: adicionar `wa_message_id: string | null` em `DbCampaignRecipient`** (linha ~525-553).

- [ ] **Passo 3: `pnpm build`**

- [ ] **Passo 4: commit**

```bash
git add src/shared/types/database.ts
git commit -m "feat(whatsapp-oficial): tipa campaign_button_events e campaign_recipients.wa_message_id"
```

---

### Task 2: corrige `record-outbound.ts` — grava o payload real, não um booleano

**Arquivos:**
- Modificar: `supabase/functions/_shared/whatsapp/record-outbound.ts`
- Modificar: `supabase/functions/_shared/whatsapp/record-outbound.test.ts`

- [ ] **Passo 1: ler o trecho atual (linhas ~44-49) e o tipo de `params` que a função recebe** — confirmar como o objeto `InteractiveMessage` de fato enviado chega até essa função (provavelmente já é passado como parâmetro, só não é usado no branch que grava `interactive_sent`).

- [ ] **Passo 2: ajustar o teste existente** que cobria o caso `variant==='free' && hasInteractive` — hoje deve estar checando `interactive_sent === true`; mudar pra checar que o valor gravado é o OBJETO `InteractiveMessage` real passado (não mais um booleano).

- [ ] **Passo 3: implementar o fix**

```ts
  // Bloco 7 (Fase 3): grava o payload REAL da interativa enviada, não um
  // booleano -- a estratégia de resolução de origem do webhook (Bloco 7)
  // depende de reconstruir a estrutura interactiveJson a partir daqui pra
  // automações/fluxos (que não passam por campaign_recipients). Bug real:
  // até aqui gravava `true` (nem bate com o tipo declarado em
  // database.ts, InteractiveMessage | null).
  if (params.variant === 'free' && params.interactive) {
    payload.interactive_sent = params.interactive
  }
```

(Confirmar o nome exato do campo em `params` que carrega o `InteractiveMessage` — pode já se chamar `interactive` ou outro nome; ler a interface de parâmetros da função antes de assumir.)

- [ ] **Passo 4: rodar os testes do arquivo e confirmar que passam**

- [ ] **Passo 5: `deno check` comparado ao baseline** (`git stash push -- supabase/functions/_shared/whatsapp/record-outbound.ts`, escopado)

- [ ] **Passo 6: commit**

```bash
git add supabase/functions/_shared/whatsapp/record-outbound.ts supabase/functions/_shared/whatsapp/record-outbound.test.ts
git commit -m "fix(whatsapp-oficial): recordOutbound grava o payload real da interativa, nao um booleano"
```

---

### Task 3: `_shared/interactive-intent.ts` — módulo compartilhado, elimina duplicação

**Arquivos:**
- Criar: `supabase/functions/_shared/interactive-intent.ts`
- Criar: `supabase/functions/_shared/interactive-intent.test.ts`
- Modificar: `supabase/functions/whatsapp-webhook/extract.ts` (remove as 3 funções que se mudam, opcionalmente re-exporta de `_shared` se algum teste externo depender do caminho antigo — checar antes de decidir)
- Modificar: `supabase/functions/whatsapp-webhook/index.ts` (import de `applyDeclaredIntentUpdate` passa a vir de `_shared/interactive-intent.ts`, remove a definição local)
- Modificar: `supabase/functions/meta-whatsapp-webhook/index.ts` (remove a CÓPIA MORTA de `applyDeclaredIntentUpdate`, linhas ~722-754 — vai ser importada e usada de verdade na Task 5)

- [ ] **Passo 1: copiar os testes existentes de `resolveButtonIntent`/`getInteractiveOptionLabels`/`resolveDegradedNumericReply`** (se já existirem em algum `.test.ts` do lado Evolution — procurar antes de escrever do zero) pro arquivo novo, ajustando só o import.

- [ ] **Passo 2: implementar `_shared/interactive-intent.ts`**, copiando o corpo EXATO das 4 funções (`resolveButtonIntent`, `getInteractiveOptionLabels`, `resolveDegradedNumericReply` de `extract.ts:232-294`; `applyDeclaredIntentUpdate` de `whatsapp-webhook/index.ts:907-943`) — sem simplificar nem "melhorar" nada, só mover. Preservar TODOS os comentários (documentam achados reais de revisão, ex. a guarda de irreversibilidade em `applyDeclaredIntentUpdate`).

- [ ] **Passo 3: atualizar os 2 webhooks pra importar de `_shared/interactive-intent.ts`**:
  - `whatsapp-webhook/extract.ts`: remover as 3 funções que se mudaram (deixar só `extractInteractiveReply`, que fica).
  - `whatsapp-webhook/index.ts`: trocar o import local de `applyDeclaredIntentUpdate` (e das outras 3, se importadas de `extract.ts` hoje) pelo import de `_shared/interactive-intent.ts`. Comportamento do Evolution **não muda em nada** — é refactor puro.
  - `meta-whatsapp-webhook/index.ts`: **remover** a cópia morta de `applyDeclaredIntentUpdate` (linhas ~722-754) — não sobra código morto. O import de verdade (usado na Task 5) vem de `_shared/interactive-intent.ts`.

- [ ] **Passo 4: rodar `deno test` nos 2 webhooks + no módulo novo**, confirmar que nada quebrou (Evolution deve continuar com o MESMO comportamento, só a origem do import mudou).

- [ ] **Passo 5: `deno check` comparado ao baseline** nos 3 arquivos modificados.

- [ ] **Passo 6: commit**

```bash
git add supabase/functions/_shared/interactive-intent.ts supabase/functions/_shared/interactive-intent.test.ts supabase/functions/whatsapp-webhook/extract.ts supabase/functions/whatsapp-webhook/index.ts supabase/functions/meta-whatsapp-webhook/index.ts
git commit -m "refactor(whatsapp-oficial): move resolucao de intencao pra _shared/interactive-intent.ts (elimina duplicacao morta no lado Meta)"
```

---

### Task 4: `extract-meta.ts` — extração de clique + parser do payload `dzp1.`

**Arquivos:**
- Modificar: `supabase/functions/meta-whatsapp-webhook/extract-meta.ts`
- Criar: `supabase/functions/meta-whatsapp-webhook/extract-meta.test.ts` (se não existir já um arquivo de teste pra este módulo — verificar antes)

- [ ] **Passo 1: escrever os testes primeiro** — tabela de casos pra `extractInteractiveReply`:
  1. `msg.type==='button'` com `button:{text:'Tenho interesse', payload:'dzp1.0.interessado'}` → `{kind:'reply', id:'dzp1.0.interessado', label:'Tenho interesse'}` (o `id` de um clique de TEMPLATE é o payload cru — quem decodifica o índice/intent é `parseDizparaPayload`, função separada).
  2. `msg.type==='interactive'`, `interactive.type==='button_reply'`, `button_reply:{id:'btn1', title:'Sim'}` → `{kind:'reply', id:'btn1', label:'Sim'}`.
  3. `msg.type==='interactive'`, `interactive.type==='list_reply'`, `list_reply:{id:'row1', title:'Opção A', description:'...'}` → `{kind:'list', id:'row1', label:'Opção A'}`.
  4. `msg.type==='text'` (mensagem comum, sem clique) → `null`.
  5. `msg.type==='button'` sem `payload` (só `text`) → ainda retorna `{kind:'reply', id: text, label: text}` (fallback gracioso — usar o texto como id quando não há payload, nunca lançar).

  E pra `parseDizparaPayload`:
  6. `'dzp1.0.interessado'` → `{index: 0, intent: 'interessado'}`.
  7. `'dzp1.3.-'` → `{index: 3, intent: null}` (`-` é o sentinela de "sem intent", ver `paramFromButton` em `template-send.ts`).
  8. `'algo que não é do DizPara'` (payload de outro sistema, ou vazio) → `null` (nunca lança, nunca assume formato).
  9. `undefined`/`null` → `null`.

- [ ] **Passo 2: rodar e confirmar falha**

- [ ] **Passo 3: implementar**

```ts
// Adicionar em supabase/functions/meta-whatsapp-webhook/extract-meta.ts

export interface MetaInteractiveReply {
  kind: 'reply' | 'list'
  id: string
  label: string
}

// Clique em botão de TEMPLATE (type:'button') ou em mensagem interativa
// livre (type:'interactive') -- os únicos 2 tipos de mensagem da Meta que
// representam uma resposta a um botão/lista. `id` de um clique de template
// é o PAYLOAD cru (dzp1.<indice>.<intent>) -- parseDizparaPayload decodifica
// depois, separado, porque nem todo `id` segue esse formato (interativa
// livre usa o id que o PRÓPRIO editor do wizard definiu, nunca dzp1.).
export function extractInteractiveReply(msg: MetaMessage): MetaInteractiveReply | null {
  if (msg.type === 'button' && msg.button) {
    const payload = msg.button.payload
    const text = msg.button.text ?? ''
    return { kind: 'reply', id: payload || text, label: text || payload || '' }
  }
  if (msg.type === 'interactive' && msg.interactive) {
    if (msg.interactive.type === 'button_reply' && msg.interactive.button_reply) {
      const { id, title } = msg.interactive.button_reply
      return { kind: 'reply', id, label: title || id }
    }
    if (msg.interactive.type === 'list_reply' && msg.interactive.list_reply) {
      const { id, title } = msg.interactive.list_reply
      return { kind: 'list', id, label: title || id }
    }
  }
  return null
}

// Decodifica o payload sintético dos botões QUICK_REPLY de TEMPLATE
// (formato `dzp1.<indice>.<intent|->`, gerado em
// _shared/whatsapp/template-send.ts:paramFromButton, Bloco 6a) -- nunca
// lança pra payload de formato diferente (pode ser um botão criado direto
// no WhatsApp Manager, fora do DizPara, ou um id de interativa livre que
// não segue esse formato).
export interface DizparaPayload {
  index: number
  intent: string | null
}

export function parseDizparaPayload(payload: string | null | undefined): DizparaPayload | null {
  if (!payload) return null
  const match = /^dzp1\.(\d+)\.(.+)$/.exec(payload)
  if (!match) return null
  const index = Number(match[1])
  if (!Number.isFinite(index)) return null
  const intentRaw = match[2]
  return { index, intent: intentRaw === '-' ? null : intentRaw }
}
```

(Confirmar o nome real do tipo `MetaMessage`/estrutura de `msg.button`/`msg.interactive` já definida no topo de `extract-meta.ts` antes de escrever a assinatura — o plano assume os nomes já reportados nesta sessão, mas releia o arquivo real primeiro.)

- [ ] **Passo 4: rodar e confirmar que os 9 casos passam**

- [ ] **Passo 5: `deno check` comparado ao baseline**

- [ ] **Passo 6: commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/extract-meta.ts supabase/functions/meta-whatsapp-webhook/extract-meta.test.ts
git commit -m "feat(whatsapp-oficial): extract-meta ganha extractInteractiveReply e parseDizparaPayload"
```

---

### Task 5: religar `meta-whatsapp-webhook/index.ts` — cascata de origem + clique de verdade

**Este é o núcleo do bloco. Leia `meta-whatsapp-webhook/index.ts` INTEIRO antes de editar** (arquivo grande, várias centenas de linhas) — os trechos abaixo são um mapa preciso confirmado nesta sessão, mas o fluxo completo do `handleMessages` (guards de opt-out, warmup, rate limit) precisa ser entendido de ponta a ponta antes de inserir a lógica nova no meio dele.

**Arquivos:**
- Modificar: `supabase/functions/meta-whatsapp-webhook/index.ts`

- [ ] **Sub-tarefa 5.1 — extrair o clique cedo no `handleMessages`**

  Logo depois de onde `isStructuredReply(msg)` já é calculado (usado hoje só pra pular os gates de opt-out por texto), adicionar:
  ```ts
  const interactiveReply = extractInteractiveReply(msg)
  const dizparaPayload = interactiveReply ? parseDizparaPayload(interactiveReply.id) : null
  ```

- [ ] **Sub-tarefa 5.2 — cascata de resolução de origem (substitui a query única de hoje, linhas ~471-486)**

  Implementar em 3 níveis, na ordem (parar no primeiro que resolver):

  **Nível 1 — rápido, via `context.id`** (o wamid da mensagem ORIGINAL que o lead respondeu, campo `context.id` do payload da Meta — confirmar que esse campo já é lido em algum lugar do arquivo hoje, ex. pra correlação de status; se não for, ler de `msg.context?.id`):
  ```ts
  let originCampaignId: string | null = null
  let originRecipientId: string | null = null
  let originInteractiveJson: unknown = null

  const contextId = msg.context?.id
  if (contextId) {
    const { data: recipientByWaId } = await supabase
      .from('campaign_recipients')
      .select('id, campaign_id, campaigns(interactive), campaign_steps(interactive)')
      .eq('wa_message_id', contextId)
      .maybeSingle()
    if (recipientByWaId) {
      originCampaignId = recipientByWaId.campaign_id
      originRecipientId = recipientByWaId.id
      originInteractiveJson = recipientByWaId.campaign_steps?.interactive ?? recipientByWaId.campaigns?.interactive ?? null
    }
  }
  ```

  **Nível 2 — automações/fluxos, via `whatsapp_messages.external_id` + `interactive_sent`** (cobre envio que não passa por `campaign_recipients` — `trigger-processor`/`flow-processor` mandando interativa direto):
  ```ts
  if (!originCampaignId && contextId) {
    const { data: msgByExternalId } = await supabase
      .from('whatsapp_messages')
      .select('interactive_sent')
      .eq('external_id', contextId)
      .eq('org_id', orgId)
      .maybeSingle()
    if (msgByExternalId?.interactive_sent) {
      originInteractiveJson = msgByExternalId.interactive_sent
      // sem campaign_id/recipient_id aqui -- é automação/fluxo, não campanha;
      // campaign_button_events exige campaign_id NOT NULL (migration 307),
      // então este nível só alimenta declaredIntent/interactive_reply pro
      // trigger-processor, nunca grava em campaign_button_events.
    }
  }
  ```

  **Nível 3 — heurística existente (fallback), com variante de `step_id`** (mesma lógica de 2 queries + "mais recente" que o Evolution já usa, linhas ~510-542 de `whatsapp-webhook/index.ts` — replicar o MESMO padrão de 2 queries, uma `.is('step_id', null)` outra `.not('step_id','is',null)` + join em `campaign_steps`, escolher a mais recente por `sent_at`):
  ```ts
  if (!originCampaignId && !originInteractiveJson) {
    // ... replicar as 2 queries + escolha do mais recente, adaptadas pro
    // lead_id/instance_id already resolvidos neste ponto do handler Meta ...
  }
  ```

- [ ] **Sub-tarefa 5.3 — declaredIntent + campaign_button_events + opt-out + applyDeclaredIntentUpdate**

  Replicar EXATAMENTE o padrão de `whatsapp-webhook/index.ts:566-608` (já citado no "Contexto herdado"), adaptando nomes de variável:
  ```ts
  const declaredIntent = interactiveReply?.kind === 'reply'
    ? (dizparaPayload?.intent ?? resolveButtonIntent(originInteractiveJson, interactiveReply.id))
    : null
  ```
  (Nota: pra clique em TEMPLATE, a intenção já vem DECODIFICADA no próprio payload `dzp1.<idx>.<intent>` — não precisa nem pode usar `resolveButtonIntent` sobre `originInteractiveJson`, que é pensado pro jsonb de INTERATIVA LIVRE, não de template. Só cai em `resolveButtonIntent` quando `dizparaPayload` é `null`, ou seja, quando o clique NÃO veio de um botão de template gerado pelo DizPara.)

  Depois: gravar `campaign_button_events` (só quando `originCampaignId` existe — nível 1 ou 3, nunca nível 2), tratar `parar` como opt-out, aplicar `applyDeclaredIntentUpdate` pras demais intenções — copiar o padrão exato do Evolution, incluindo o `continue`/early-return no caso de opt-out.

- [ ] **Sub-tarefa 5.4 — trigger-processor recebe os valores reais**

  Trocar o `interactive_reply: null, interactive_options: [], declared_intent: null` hardcoded (linhas ~585-589) por:
  ```ts
  interactive_reply: interactiveReply,
  interactive_options: getInteractiveOptionLabels(originInteractiveJson),
  declared_intent: declaredIntent,
  ```

- [ ] **Sub-tarefa 5.5 — imports novos no topo do arquivo**

  ```ts
  import { extractInteractiveReply, parseDizparaPayload } from './extract-meta.ts'
  import { resolveButtonIntent, getInteractiveOptionLabels, applyDeclaredIntentUpdate } from '../_shared/interactive-intent.ts'
  ```

- [ ] **Sub-tarefa 5.6 — `deno check` comparado ao baseline**

```bash
cd supabase/functions
git stash push -- meta-whatsapp-webhook/index.ts
deno check --config deno.json meta-whatsapp-webhook/index.ts 2>&1 | grep -c error
git stash pop
deno check --config deno.json meta-whatsapp-webhook/index.ts 2>&1 | grep -c error
```

- [ ] **Sub-tarefa 5.7 — testes**: adicionar/ajustar casos em `meta-whatsapp-webhook/*.test.ts` cobrindo pelo menos: clique de template com payload `dzp1.` resolve intent sem consultar `originInteractiveJson`; clique em interativa livre resolve intent via `resolveButtonIntent`; clique sem origem encontrada (nenhum dos 3 níveis bate) não grava `campaign_button_events` e manda `declared_intent: null` mesmo assim pro trigger-processor (nunca quebra o fluxo).

- [ ] **Sub-tarefa 5.8: commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/index.ts supabase/functions/meta-whatsapp-webhook/*.test.ts
git commit -m "feat(whatsapp-oficial): meta-whatsapp-webhook resolve clique de botao com paridade real ao Evolution"
```

---

### Task 6: verificação final

- [ ] **Passo 1: suíte completa do backend**

```bash
cd supabase/functions
deno test --config deno.json --no-check --allow-env --permit-no-files .
```
Esperado: nenhuma falha NOVA (baseline conhecido: 1 falha pré-existente em `stripe-prices.test.ts`).

- [ ] **Passo 2: `pnpm build` + `pnpm vitest run`** (confirma que os tipos novos de `database.ts`, Task 1, não quebraram nada no frontend).

- [ ] **Passo 3: confirmar que nenhuma migration SQL nova foi criada.**

- [ ] **Passo 4: registrar limitações conhecidas**: correlação por `step_id` (Nível 3) ainda não foi testada ao vivo contra um clique real de sequência via Meta (Cloud API não manda interativa livre em sequência ainda — só template, que resolve pelo Nível 1/payload `dzp1.`); nível 2 (automações/fluxos) depende do fix da Task 2 já estar em produção pra funcionar de verdade (`interactive_sent` só passa a gravar o payload real depois do deploy). **NÃO fazer deploy em produção nesta task.**
