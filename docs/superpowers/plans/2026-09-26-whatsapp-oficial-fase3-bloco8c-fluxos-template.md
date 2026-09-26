# Bloco 8c — Fluxos PLUS ganham template Meta

> **Para quem for executar:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans pra executar este plano tarefa a tarefa. Passos usam checkbox (`- [ ]`) pra rastreamento.

**Objetivo:** terceiro e ÚLTIMO dos 3 sub-blocos do Bloco 8 (8a Sequência e 8b Automações clássicas já concluídos nesta sessão — este fecha o Bloco 8 inteiro). O nó de WhatsApp de um Fluxo PLUS (`flow-processor`'s `executeActionNode`, ramo `resource==='whatsapp'`) está no MESMO estado "pré-8b" que a automação clássica estava antes deste bloco: chama `sendViaMetaOfficial` direto, sem template, com INSERT manual em `whatsapp_messages`. Este bloco aplica o MESMO fix já aplicado no Bloco 8b, com uma diferença real importante: **Fluxos PLUS têm modo de teste (dry-run)**, que precisa continuar funcionando sem disparar envio real.

**Escopo explicitamente FORA deste bloco:** qualquer migration (`flow_automations.nodes` é jsonb genérico); qualquer mudança em Sequência (8a) ou Automações clássicas (8b), já concluídos.

**Tech stack:** Deno (Edge Function `flow-processor`) + React 18/TypeScript (`FlowConfigPanel.tsx`, `nodeValidation.ts`).

---

## Contexto herdado (confirmado nesta sessão por leitura direta do código real — não redescobrir)

- **`flow-processor/index.ts`, `executeActionNode`, ramo `resource==='whatsapp'` → `meta_official`** (linhas ~995-1063): chama `sendViaMetaOfficial` DIRETO (linhas ~1017-1024), grava histórico via INSERT manual em `whatsapp_messages` (linhas ~1037-1043) — exatamente a mesma dívida que `trigger-processor`'s `actionSendWhatsApp` tinha ANTES do Bloco 8b. `lead: Lead` é o MESMO tipo usado no trigger-processor (compatível com `MessageVarsLead` sem conversão, já confirmado no Bloco 8b).
- **Dry-run é real e precisa ser respeitado**: `executeActionNode(..., dryRun = false)` (último parâmetro). `shouldSkipRealEffect('whatsapp', !dryRun)` (`flow-processor/actionDryRun.ts`, `REAL_EFFECT_RESOURCES` inclui `'whatsapp'`) já envolve a chamada de envio real (linha ~1015: `if (!shouldSkipRealEffect('whatsapp', !dryRun)) { ... }`) — a chamada nova a `dispatchMetaMessage`/`recordOutbound` PRECISA ficar DENTRO desse mesmo `if`, sem duplicar nem remover o guard. O guard de telefone inválido (linhas ~1000-1013) também já tem seu próprio `if (!dryRun)` específico só pra decidir se loga `logTransactionalSend` — não mexer nessa parte.
- **`FlowConfigPanel.tsx`, `ActionPayloadFields`** (bloco `resource==='whatsapp' && operation==='send_message'`, linhas ~1320-1440): estado gerenciado via `payload: Record<string, unknown>` + `patchPayload: (p: Record<string, unknown>) => void` (props, não hook/store) — `patchPayload({...campo: valor})` faz merge raso, mesmo padrão já usado por todos os campos existentes desse bloco (ex. linha ~1329, ~1395). **Diferente do Bloco 8b**: como o payload do nó já é `Record<string, unknown>` livre (não `Record<string,string>`), **não precisa de nenhum adaptador/cast especial** pra escrever `whatsapp_template_id`/`message_mode`/`template_bindings` — só `patchPayload({...})` direto.
- **`waInstances` (a lista de instâncias disponível dentro do editor de fluxo) hoje só busca `id, instance_name, status`** (query em `FlowConfigPanel.tsx:322-327`) — **sem `provider`** — propagada por 3 camadas de tipo (`ActionPanelProps.waInstances`, linha ~848; `ActionPayloadFieldsProps.waInstances`, linha ~1048) todas tipadas `{ id: string; instance_name: string; status: string }[]`. Precisa estender a query E os 2 tipos de prop pra incluir `provider`/`waba_id`/`phone_number_id`.
- **`nodeValidation.ts`** (182 linhas, arquivo inteiro já lido): padrão de validação é um `switch`/`if` manual por `node.type`/`resource`/`operation`, empurrando strings em `issues: string[]`. Bloco atual do WhatsApp (linhas 18-21): só valida `message` e `instance_id` obrigatórios — sem nenhuma noção de template.
- **`layout="compact"`** (citado no plano macro) **não existe em nenhum lugar do projeto** — não há precedente a replicar; é só uma decisão de CSS a tomar na hora, sem inventar uma abstração nova (reusar classes Tailwind já usadas no resto do `FlowConfigPanel`, mantendo o painel compacto/denso como o resto dele já é).
- `MetaModeSelector`/`TemplateBindingsForm` (Bloco 6b-1) — reusar tal como estão, mesmo padrão de handlers-sem-hook já usado nos Blocos 8a/8b (aqui, via `patchPayload`).

---

### Task 1: `flow-processor/index.ts` — ramo Meta usa `dispatchMetaMessage`/`recordOutbound`, respeitando dry-run

**Arquivos:**
- Modificar: `supabase/functions/flow-processor/index.ts`

- [x] **Passo 1: ler `executeActionNode` inteira de novo, com foco no bloco `resource==='whatsapp'` (linhas ~928-1120) e no guard `shouldSkipRealEffect`/`dryRun` ao redor** — confirmar que a estrutura não mudou desde a pesquisa desta sessão antes de editar.

- [x] **Passo 2: dentro do `if (instance.provider === 'meta_official') { ... }`, dentro do `if (!shouldSkipRealEffect('whatsapp', !dryRun)) { ... }`**, substituir a chamada a `sendViaMetaOfficial` + o INSERT manual em `whatsapp_messages` (linhas ~1017-1043) pelo mesmo padrão já aplicado no Bloco 8b (`trigger-processor/index.ts`, commit `9d55e1c`) — ler esse diff/commit como REFERÊNCIA DIRETA de como fazer aqui:
  1. Resolver `officialTemplate` (se `payload.whatsapp_template_id` estiver setado) via SELECT em `whatsapp_templates` (mesmo padrão do Bloco 8b — sem join de `waba_id`, fluxo não tem split multi-instância).
  2. Resolver `mode = resolveMessageMode(payload.message_mode as MessageMode ?? null, !!officialTemplate)`.
  3. Buscar `accessTokenForMedia` via `get_meta_token` RPC.
  4. Chamar `dispatchMetaMessage({ supabase, mode, instanceId, phoneNumberId: instance.phone_number_id ?? '', to: number, lead, leadId: lead.id, officialTemplate: officialTemplate ?? undefined, templateBindings: payload.template_bindings as TemplateBindings | undefined, freeText: message, freeMediaUrl: mediaUrl || undefined, freeMediaType: (mediaType || undefined) as 'image'|'video'|'document'|'audio'|undefined }, accessTokenForMedia)`.
  5. Erro: preservar o `try/catch` existente (linhas ~1048-1055, `logTransactionalSend` status `'failed'` + `throw sendErr`) — só troca a chamada de rede, não a estrutura de erro.
  6. Sucesso: `recordOutbound(supabase, {...})` no lugar do INSERT manual, usando `dispatchResult.renderedText`/`dispatchResult.variant`/`dispatchResult.result.waMessageId`, preservando `org_id: orgId, instance_id: instanceId, lead_id: lead.id, phone: number`. Manter o `logTransactionalSend` status `'sent'` (linhas ~1044-1047) inalterado.

- [x] **Passo 3: adicionar os imports novos** no topo (`dispatchMetaMessage`, `recordOutbound`, `resolveMessageMode`, `type MessageMode`, `type TemplateBindings` — confirmar caminhos exatos, iguais aos usados no Bloco 8b).

- [x] **Passo 4: `deno check` comparado ao baseline** (`git stash push -- supabase/functions/flow-processor/index.ts`, escopado). Resultado: 88 erros ANTES e 88 erros DEPOIS (idênticos) — nenhum erro novo introduzido.

- [x] **Passo 5: rodar/ajustar testes existentes** (se houver `flow-processor/*.test.ts` cobrindo `executeActionNode`/o ramo whatsapp — buscar antes de assumir que não existe). Confirmado: nenhum teste existente cobre `executeActionNode`/o ramo whatsapp (só helpers: actionDryRun, knowledgeBaseFormat, mathEval, mcpToolFormat, raceWithSignal, tokens) — mesmo achado do Bloco 8b, nada pra ajustar.

- [x] **Passo 6: commit**

```bash
git add supabase/functions/flow-processor/index.ts
git commit -m "feat(whatsapp-oficial): flow-processor usa dispatchMetaMessage (fluxos PLUS ganham template)"
```

---

### Task 2: `FlowConfigPanel.tsx` — UI de template no nó de WhatsApp

**Arquivos:**
- Modificar: `src/features/automations/components/flow-editor/FlowConfigPanel.tsx`

- [x] **Passo 1: estender a query `waInstances` (linhas ~322-327)** — `select('id, instance_name, status, provider, waba_id, phone_number_id')`.

- [x] **Passo 2: estender os 2 tipos de prop** (`ActionPanelProps.waInstances` ~848, `ActionPayloadFieldsProps.waInstances` ~1048) pra incluir os 3 campos novos no shape inline. Divergência: extraído pra um tipo nomeado `WaInstanceOption` (usado nos 2 lugares + no cast da chamada de `ActionPanel`) em vez de repetir o shape inline 3x.

- [x] **Passo 3: adicionar uma query de templates** dentro do componente que já busca `waInstances` (mesmo nível), condicionada à instância Meta selecionada no payload atual — mesmo padrão de `selectableTemplates` (status `approved`+`pending`).

- [x] **Passo 4: no bloco `resource==='whatsapp' && operation==='send_message'` (linhas ~1320-1440)**, adicionar — só quando a instância selecionada (`waInstances.find(w => w.id === payload.instance_id)`) tem `provider==='meta_official'`:
  - Seletor de template (`<CustomSelect>`, sentinela `'__none__'`) → `patchPayload({ whatsapp_template_id: v === '__none__' ? undefined : v, message_mode: v === '__none__' ? null : 'template', template_bindings: v === '__none__' ? null : defaultBindings(parseTemplateComponents(tpl.components)) })`.
  - `<MetaModeSelector mode={...} onChange={m => patchPayload({ message_mode: m })} />` — só quando há template escolhido. Divergência: default `?? 'template'` (não `?? 'free'` como o pseudocódigo original) — segue o precedente direto do Bloco 8b (`Automations.tsx`: `mode={wa.message_mode ?? 'template'}`), já que `message_mode` é setado explicitamente pra `'template'` no momento da escolha do template (o fallback só cobre um estado defensivo/legado).
  - `<TemplateBindingsForm slots={...} bindings={payload.template_bindings as TemplateBindings} onUpdate={partial => patchPayload({ template_bindings: { ...(payload.template_bindings as TemplateBindings ?? {}), ...partial } })} />`.
  - Textarea de mensagem (linhas ~1387-1402) e seletor de mídia (~1404-1426) só aparecem quando `payload.message_mode !== 'template'` (mesmo gate já usado nos Blocos 6b-1/8a/8b).

- [x] **Passo 5: destino "Grupo" escondido pra instância `meta_official`** (mesmo padrão introduzido no Bloco 8b pra `Automations.tsx` — confirmado com grep que era a primeira vez neste arquivo).

- [x] **Passo 6: `pnpm build`** — `tsc -b && vite build` limpo, sem erros novos (node_modules não existia na worktree recém-sincronizada — `pnpm install` rodado antes, sem alterar lockfile).

- [x] **Passo 7: teste manual local NÃO realizado** — mesma limitação documentada nos Blocos 8a/8b: worktree isolada sem `.env` real (só `.env.example`) e sem acesso a MCP do Playwright/browser nesta sessão. Validado só por `pnpm build` limpo + `pnpm vitest run` (ver Task 4).

- [x] **Passo 8: commit**

```bash
git add src/features/automations/components/flow-editor/FlowConfigPanel.tsx
git commit -m "feat(whatsapp-oficial): UI de template Meta no no de WhatsApp dos Fluxos PLUS"
```

---

### Task 3: `nodeValidation.ts` — validação de template no nó de WhatsApp

**Arquivos:**
- Modificar: `src/features/automations/components/flow-editor/nodeValidation.ts`

- [x] **Passo 1: ler o bloco atual (linhas 18-21) e o padrão geral do arquivo (já lido por completo nesta sessão) antes de editar.**

- [x] **Passo 2: estender a validação**

```ts
    if (resource === 'whatsapp' && operation === 'send_message') {
      const mode = payload.message_mode as string | undefined
      if (!String(payload.instance_id ?? '').trim()) issues.push('Instância do WhatsApp não selecionada')
      if (mode === 'template') {
        if (!String(payload.whatsapp_template_id ?? '').trim()) issues.push('Template não selecionado')
      } else if (!String(payload.message ?? '').trim()) {
        // texto só é obrigatório em modo free/combined/legado (sem
        // message_mode definido) -- em modo 'template' puro a mensagem vem
        // do template, o campo de texto livre nem aparece na UI (Task 2).
        issues.push('Mensagem não configurada')
      }
    }
```

- [x] **Passo 3: `pnpm build`** — validado pelo mesmo `pnpm build` limpo da Task 2 (a edição deste arquivo já estava em disco quando o build rodou).

- [x] **Passo 4: commit**

```bash
git add src/features/automations/components/flow-editor/nodeValidation.ts
git commit -m "feat(whatsapp-oficial): nodeValidation exige template ou mensagem conforme o modo"
```

---

### Task 4: verificação final

- [x] **Passo 1: suíte completa do backend** (`deno test --config deno.json --no-check --allow-env --permit-no-files .` a partir de `supabase/functions`) — nenhuma falha nova. Resultado: 824 passed / 1 failed (mesma falha pré-existente conhecida, `stripe-prices.test.ts` sem `--allow-read`, não relacionada a este bloco).

- [x] **Passo 2: `pnpm build` + `pnpm vitest run`** — nenhuma falha nova. `pnpm build` (`tsc -b && vite build`) limpo; `pnpm vitest run` 470 passed / 470 (45 arquivos). `node_modules` precisou de `pnpm install` (worktree tinha sido sincronizada só via `git merge main --ff-only`, sem dependências instaladas).

- [x] **Passo 3: confirmar que nenhuma migration SQL nova foi criada.** Confirmado via `git diff --name-status a5aded6..HEAD`: só 3 arquivos de código (`flow-processor/index.ts`, `FlowConfigPanel.tsx`, `nodeValidation.ts`) + este arquivo de plano. Nenhum arquivo em `supabase/migrations/`.

- [x] **Passo 4: registrar limitações conhecidas e marcar o Bloco 8 INTEIRO como concluído** (8a+8b+8c) — `~/.claude/plans/eventual-toasting-diffie.md` e a memória do projeto (`project_whatsapp_fase3_status_2026_09_25.md` + `MEMORY.md`) atualizados. Mesma limitação de bindings (`{status}`/`{score}`/`{tags}` não cobertos) do Bloco 8b se aplica aqui, já que `TemplateBindingsForm` continua o mesmo componente. Nova inconsistência registrada (não corrigida, fora de escopo): 8c esconde o seletor de mídia em modo `'template'`, 8b não — ver detalhe no commit da Task 2 e na memória do projeto. **Nenhum deploy em produção feito nesta task**, conforme instruído.
