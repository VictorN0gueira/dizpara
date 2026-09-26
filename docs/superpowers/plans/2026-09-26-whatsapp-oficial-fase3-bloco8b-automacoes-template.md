# Bloco 8b — Automações clássicas ganham template Meta

> **Para quem for executar:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans pra executar este plano tarefa a tarefa. Passos usam checkbox (`- [ ]`) pra rastreamento.

**Objetivo:** segundo dos 3 sub-blocos do Bloco 8 (8a Sequência já concluído; 8c Fluxos PLUS a escrever depois). Hoje, a ação "Enviar WhatsApp" de uma automação clássica (`trigger-processor`) manda mensagem via `sendViaMetaOfficial` DIRETO — sem passar por `dispatchMetaMessage` (Bloco 6a), sem nenhum conceito de template vinculado. Este bloco religa a ação de automação com o mesmo pipeline rico que campanhas e sequência já usam.

**Escopo explicitamente FORA deste bloco:** Fluxos PLUS (Bloco 8c, plano separado); qualquer migration (`action_payload` é jsonb genérico, novos campos não exigem schema novo); grupos de WhatsApp continuam Evolution-only (Cloud API não suporta, já bloqueado no backend — este bloco só ESCONDE a opção na UI quando a instância é Meta, não muda a regra em si).

**Tech stack:** Deno (Edge Function `trigger-processor`) + React 18/TypeScript (`Automations.tsx`).

---

## Contexto herdado (confirmado nesta sessão por leitura direta do código real — não redescobrir)

- **`actionSendWhatsApp`** (`supabase/functions/trigger-processor/index.ts:741-1004`). Payload tipado inline: `trigger.action_payload as {instance_id?, message?, target?, group_jid?, media_url?, media_type?, mention_all?}` (linhas ~747-755) — sem nenhum campo de template. Ramo `meta_official` (linhas ~815-878) chama `sendViaMetaOfficial` DIRETO (import de `_shared/whatsapp/provider.ts`, linha 15) — nunca `dispatchMetaMessage`. `message` é montado via `interpolateVars` LOCAL do arquivo (linhas ~2027-2049, resolve `{nome}{email}{telefone}{cidade}{empresa}{status}{score}{tags}{data}{hora}` — mais campos do que a UI hoje oferece, ver abaixo). Histórico de envio pro ramo Meta já é gravado manualmente (linhas ~867-873, INSERT em `whatsapp_messages`) — ao trocar por `recordOutbound` (Bloco 6a), esse INSERT manual deixa de ser necessário (substituído).
- **`lead: Lead` (tipo do trigger-processor) já é estruturalmente compatível com `MessageVarsLead`** (`_shared/message-vars.ts:13-19`, exige só `name`/`email?`/`phone?`/`city?`/`category?`) — `Lead` tem todos esses campos com tipos iguais ou mais estritos, então passar `lead` direto pro parâmetro `lead: MessageVarsLead` de `dispatchMetaMessage` funciona sem conversão nenhuma.
- **`AUTOMATION_WHATSAPP_VARIABLES`** (`src/shared/lib/messageVariables.ts:39`) é um vocabulário DIFERENTE de `CAMPAIGN_BODY_VARIABLES` (usado pelo wizard de campanha) — `string[]` simples (`['{nome}','{email}','{telefone}','{status}','{score}','{tags}']`), não os objetos tipados `{tag,label,desc,leadOnly}` de `CAMPAIGN_BODY_VARIABLES`. **`TemplateBindingsForm.tsx` (Bloco 6b-1) importa `CAMPAIGN_BODY_VARIABLES` HARDCODED** (linha 20) pra montar `LEAD_FIELD_OPTIONS` (filtra por `leadOnly`: nome/email/telefone/cidade/empresa) — **decisão deste bloco**: reusar `TemplateBindingsForm` TAL COMO ESTÁ (sem adicionar prop nova) — os campos `leadOnly` de `CAMPAIGN_BODY_VARIABLES` (nome/email/telefone/cidade/empresa) são TODOS resolvidos por `interpolateVars` do trigger-processor também (confirmado), então funcionam de verdade em automação. A ÚNICA perda é não poder vincular binding a `{status}`/`{score}`/`{tags}` (exclusivos de automação) — aceito como limitação conhecida nesta v1, documentada no plano, pra não generalizar o componente prematuramente (YAGNI).
- **`Automations.tsx`**: query de instâncias (linha ~246) hoje só busca `id,instance_name,phone_number,status` — **não busca `provider` nem `waba_id`/`phone_number_id`** — precisa estender. Seletor de instância (linhas ~720-738) lista Evolution+Meta juntas, sem distinção. Destino Lead/Grupo (linhas ~748-777) não tem NENHUM gate por provider hoje — é possível escolher instância Meta + destino Grupo sem aviso na UI (só falha no backend). **Não existe QUALQUER query de `whatsapp_templates` neste arquivo** — precisa ser adicionada do zero.
- **`action_payload`** (tabela `triggers`, migration 012) é `jsonb not null default '{}'` — adicionar chaves novas ao payload (`whatsapp_template_id`, `message_mode`, `template_bindings`) não exige migration.
- `dispatchMetaMessage` (`_shared/whatsapp/meta-dispatch.ts`, Bloco 6a) espera `{supabase, mode, instanceId, phoneNumberId, to, lead, leadId?, officialTemplate?: OfficialTemplateRow, templateBindings?, freeText?, freeMediaUrl?, freeMediaType?, interactive?}` + `accessTokenForMedia` (2º argumento). `OfficialTemplateRow` (mesmo módulo) espera `{name, language, parameter_format, components, media_assets}` — igual ao que `send-whatsapp/index.ts` já busca de `whatsapp_templates` (Bloco 6a), incluindo o join `whatsapp_instances(waba_id)` se for reusar a checagem de WABA (**este bloco NÃO precisa da checagem de WABA** — automação sempre usa 1 única instância fixa por trigger, não tem conceito de split multi-instância, então não há "template de outra WABA" possível aqui).
- `recordOutbound` (`_shared/whatsapp/record-outbound.ts`, Bloco 6a/7) grava `whatsapp_messages` com o texto REAL renderizado — substitui o INSERT manual que `actionSendWhatsApp` já faz hoje.

---

### Task 1: `WhatsAppActionPayload` — tipo nomeado (frontend)

**Arquivos:**
- Criar: `src/features/automations/lib/whatsappActionPayload.ts`
- Modificar: `src/features/automations/Automations.tsx`

- [ ] **Passo 1: ler o estado de payload atual em `Automations.tsx` (linha ~168, `Record<string,string>`) e todos os `setPayload(at, prev => ({...prev, campo: valor}))` relacionados à ação WhatsApp** antes de decidir a forma exata da interface — ela precisa cobrir TODOS os campos já usados hoje (`instance_id`, `message`, `target`, `group_jid`, `group_name`, `media_url`, `media_type`, `mention_all`) mais os 3 novos.

- [ ] **Passo 2: criar o tipo**

```ts
// src/features/automations/lib/whatsappActionPayload.ts
//
// Substitui o Record<string,string> genérico que o payload de ação
// "Enviar WhatsApp" usava até aqui -- Bloco 8b (Fase 3) adiciona os 3
// campos de template Meta (whatsapp_template_id/message_mode/
// template_bindings), que nunca são string (o plano macro já citava isso
// como achado: "WhatsAppActionPayload tipado, sai do Record<string,string>").
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import type { TemplateBindings } from '@/shared/lib/whatsappTemplate/bindings'

export interface WhatsAppActionPayload {
  instance_id?: string
  message?: string
  target?: 'lead' | 'group'
  group_jid?: string
  group_name?: string
  media_url?: string
  media_type?: string
  mention_all?: string // 'true'|'false' -- mantém string por compatibilidade com o payload já gravado (achado real do trigger-processor: "payload de Automações simples é sempre string")
  whatsapp_template_id?: string
  message_mode?: MessageMode | null
  template_bindings?: TemplateBindings | null
}
```

- [ ] **Passo 3: trocar `Record<string, string>` por `WhatsAppActionPayload`** no estado/`setPayload` de `Automations.tsx` (linha ~168 e onde mais for necessário) — ajustar qualquer `as Record<string,string>` que quebre com o tipo mais estrito.

- [ ] **Passo 4: `pnpm build`**

- [ ] **Passo 5: commit**

```bash
git add src/features/automations/lib/whatsappActionPayload.ts src/features/automations/Automations.tsx
git commit -m "feat(whatsapp-oficial): WhatsAppActionPayload tipado (sai do Record<string,string>)"
```

---

### Task 2: `trigger-processor` — `actionSendWhatsApp` usa `dispatchMetaMessage`

**Arquivos:**
- Modificar: `supabase/functions/trigger-processor/index.ts`

- [ ] **Passo 1: ler `actionSendWhatsApp` INTEIRA de novo (linhas ~741-1004) antes de editar** — o ramo Evolution (879-1004) NÃO muda nesta task, só o ramo `meta_official` (815-878).

- [ ] **Passo 2: estender o cast inline do payload** (linhas ~747-755) com os 3 campos novos:

```ts
  const payload = trigger.action_payload as {
    instance_id?: string
    message?: string
    target?: 'lead' | 'group'
    group_jid?: string
    media_url?: string
    media_type?: 'image' | 'video' | 'document' | ''
    mention_all?: string
    whatsapp_template_id?: string
    message_mode?: 'template' | 'free' | 'combined' | null
    template_bindings?: Record<string, unknown> | null
  }
```

- [ ] **Passo 3: dentro do ramo `if (inst.provider === 'meta_official')` (linhas ~815-878), substituir a chamada a `sendViaMetaOfficial` + o INSERT manual em `whatsapp_messages`** por:
  1. Resolver `officialTemplate` (se `payload.whatsapp_template_id` estiver setado) via SELECT em `whatsapp_templates` (`select('name, language, parameter_format, components, media_assets').eq('id', payload.whatsapp_template_id).eq('org_id', trigger.org_id).eq('status','approved').maybeSingle()`) — igual ao padrão já usado em `send-whatsapp/index.ts` (Bloco 6a), mas SEM o join de `waba_id` (automação não tem split multi-instância, não precisa checar WABA).
  2. Resolver `mode = resolveMessageMode(payload.message_mode ?? null, !!officialTemplate)` (import de `_shared/whatsapp/message-mode.ts`).
  3. Buscar `accessTokenForMedia` via `get_meta_token` RPC (mesmo padrão do Bloco 6a).
  4. Chamar `dispatchMetaMessage({ supabase, mode, instanceId: inst.id, phoneNumberId: inst.phone_number_id ?? '', to: number, lead, leadId: lead.id, officialTemplate: officialTemplate ?? undefined, templateBindings: payload.template_bindings as TemplateBindings | undefined, freeText: message, freeMediaUrl: payload.media_url, freeMediaType: payload.media_type || undefined }, accessTokenForMedia)`.
  5. Em caso de falha (`!dispatchResult.result.ok`), preservar o tratamento de erro EXISTENTE (`classifyMetaError`, linhas ~843-851) — só troca a chamada de rede em si, não a lógica de erro.
  6. Em caso de sucesso, chamar `recordOutbound(supabase, {...})` no lugar do INSERT manual (linhas ~867-873) — usar `dispatchResult.renderedText`/`dispatchResult.variant`/`dispatchResult.result.waMessageId`, preservando os demais campos (`org_id: trigger.org_id, instance_id: inst.id, lead_id: lead.id, phone: number`) que o INSERT manual já tinha.

- [ ] **Passo 4: adicionar os imports novos** no topo do arquivo (`dispatchMetaMessage`, `recordOutbound`, `resolveMessageMode` — trocar/complementar o import existente de `sendViaMetaOfficial`, que pode continuar importado se ainda for usado em outro lugar do arquivo — CONFIRMAR com grep antes de remover).

- [ ] **Passo 5: `deno check` comparado ao baseline** (`git stash push -- supabase/functions/trigger-processor/index.ts`, escopado).

- [ ] **Passo 6: rodar/ajustar os testes existentes de `actionSendWhatsApp`** (se existirem — buscar `trigger-processor/*.test.ts` antes) pra cobrir o novo caminho com template.

- [ ] **Passo 7: commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "feat(whatsapp-oficial): actionSendWhatsApp usa dispatchMetaMessage (automacoes ganham template)"
```

---

### Task 3: `Automations.tsx` — UI de template na ação "Enviar WhatsApp"

**Arquivos:**
- Modificar: `src/features/automations/Automations.tsx`

- [ ] **Passo 1: estender a query de instâncias (linha ~246)** — adicionar `provider, waba_id, phone_number_id` ao select (`supabase.from('whatsapp_instances').select('id,instance_name,phone_number,status,provider,waba_id,phone_number_id')`).

- [ ] **Passo 2: adicionar uma query nova de templates**, condicionada à instância Meta selecionada (mesmo padrão de `selectableTemplates` do wizard de campanha, Bloco 6b-1 — `status IN ('approved','pending')`, filtrado por `instance_id`).

- [ ] **Passo 3: esconder o destino "Grupo" quando a instância selecionada é `meta_official`** — achar a instância correspondente a `p.instance_id` na lista de `waInstances` e condicionar o botão "Grupo de WhatsApp" (linhas ~748-777) a `selectedInstanceProvider !== 'meta_official'` (introduz o primeiro padrão de gate-por-provider deste arquivo — não existia nenhum antes).

- [ ] **Passo 4: adicionar o seletor de template + `MetaModeSelector` + `TemplateBindingsForm`**, só quando a instância selecionada é `meta_official` — mesmo padrão visual/estrutural do Bloco 8a (sequência) e 6b-1 (campanha simples): `<CustomSelect>` de template (com sentinela `'__none__'` = "Sem template"), `<MetaModeSelector>` quando um template é escolhido, `<TemplateBindingsForm>` com os bindings. Estado gerenciado via `setPayload(at, prev => ({...}))` (mesmo padrão já usado por todo o resto da tela, sem hook — igual à decisão do Bloco 8a de não usar `useMetaMessageState` fora do contexto de único-componente-por-campanha).

- [ ] **Passo 5: gate da textarea de mensagem livre por modo** — quando `message_mode === 'template'`, a textarea "Mensagem" (linhas ~802-813) deveria ficar oculta OU pelo menos não obrigatória (mesma lição do bug `isTemplateMode`-vs-enum já corrigido no Bloco 6b-2/8a) — decidir com base no que for mais simples de implementar corretamente: esconder é mais seguro que só tornar opcional, replicar o padrão já usado no wizard de campanha (`{mode !== 'template' && (<textarea .../>)}`).

- [ ] **Passo 6: `pnpm build`**

- [ ] **Passo 7: teste manual local** (`pnpm dev`, org "DizPara Admin") — criar/editar uma automação com ação "Enviar WhatsApp" numa instância Meta, escolher template, confirmar que o formulário de bindings aparece e salva.

- [ ] **Passo 8: commit**

```bash
git add src/features/automations/Automations.tsx
git commit -m "feat(whatsapp-oficial): UI de template Meta na acao Enviar WhatsApp de automacoes"
```

---

### Task 4: verificação final

- [ ] **Passo 1: suíte completa do backend** (`deno test --config deno.json --no-check --allow-env --permit-no-files .` a partir de `supabase/functions`) — nenhuma falha nova (baseline conhecido, 1 falha pré-existente em `stripe-prices.test.ts`).

- [ ] **Passo 2: `pnpm build` + `pnpm vitest run`** — nenhuma falha nova.

- [ ] **Passo 3: confirmar que nenhuma migration SQL nova foi criada.**

- [ ] **Passo 4: registrar limitações conhecidas**: bindings de automação só oferecem campos `leadOnly` de `CAMPAIGN_BODY_VARIABLES` (nome/email/telefone/cidade/empresa) — não é possível vincular `{status}`/`{score}`/`{tags}` (exclusivos de automação) a um slot de template nesta v1; `interpolateVars` do trigger-processor já resolveria esses 3 se um dia isso for adicionado, então não é limitação de backend, só de UI/binding form. **NÃO fazer deploy em produção nesta task.**
