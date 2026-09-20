# Bloco B — send-whatsapp provider-aware (API Oficial da Meta) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **STATUS: CONCLUÍDO em 2026-09-20.** Todas as 6 tasks (+ Task 1b) implementadas, revisadas (spec + qualidade/segurança) e aplicadas em produção. **Achado real no teste funcional ao vivo da Task 6, corrigido antes de fechar o bloco**: existia um pré-check ativo (em ambos os modos) que consulta a Evolution API pra confirmar conexão antes de enviar, nunca condicionado a `provider` — no modo legado isso pausava PERMANENTEMENTE qualquer campanha Meta com "instância não encontrada", antes mesmo de chegar no roteamento novo (commit `28d040c`, corrigido e reaplicado). Efeito colateral do teste ANTES da correção: a instância Meta de teste teve a coluna `status` flipada pra `disconnected` pelo código antigo — corrigido com um UPDATE pontual (autorizado explicitamente pelo usuário), sem afetar a conexão real com a Meta. Depois da correção, teste ao vivo completo confirmou: (1) lead via Meta → `status='enviado'` com `wa_message_id` real da Graph API; (2) grupo via Meta → `status='falhou'`, `error_kind='unsupported_by_provider'`, sem nenhuma chamada de rede; (3) frontend bloqueia a combinação grupo+Meta na criação da campanha, confirmado visualmente em produção (Playwright) — banner de erro aparece e a etapa não avança. **Limitação conhecida**: o teste de regressão via Evolution (Step 5 da Task 6) não pôde ser feito com envio real porque a única instância Evolution da org de teste está desconectada — a ausência de regressão foi confirmada de forma estática e independente por dois revisores (`security-reviewer`), que compararam o diff estrutural e mostraram que o caminho Evolution é byte-idêntico ao anterior. Dois achados adicionais, fora de escopo deste bloco, documentados na memória do projeto (não corrigidos aqui): `group_unavailable` nunca foi espelhado no frontend (gap de ~2 meses), e `sendViaMetaOfficial` trata timeout de rede como erro retentável (risco de duplicar envio).

**Goal:** Fazer `send-whatsapp/index.ts` (motor de Campanhas) reconhecer `whatsapp_instances.provider === 'meta_official'` e rotear pra `sendViaMetaOfficial` em vez de martelar a Evolution — hoje uma campanha usando instância Meta falha silenciosamente batendo em `${EVO_URL}/instance/connectionState/meta-...`, que nunca existiu.

**Architecture:** `send-whatsapp/index.ts` tem dois loops de envio quase idênticos — multi-instância (`for (const config of instanceConfigs!)`) e legado (instância única). Os dois já calculam o corpo final da mensagem (spintax + variante A/B + rodapé de opt-out) de forma idêntica pros dois provedores — não há necessidade de bifurcar isso, `sendViaMetaOfficial` aceita texto livre igual a Evolution. A única bifurcação real é: (1) bloquear grupo antes de qualquer chamada de rede — a API oficial da Meta nunca suportou grupos — e (2) trocar a chamada de transporte (Evolution `fetch` vs `sendViaMetaOfficial`) e o classificador de erro usado no `catch` (`classifyWhatsAppError` espera texto solto do Baileys; `classifyMetaError` espera o JSON estruturado da Graph API). Mensagens interativas (botões/lista) e templates ficam fora de escopo aqui — `sendViaMetaOfficial` hoje só manda texto/mídia, e estender pra interativa/template sem consumidor real (webhook ainda não existe) violaria YAGNI; isso é trabalho dos Blocos A.6/C do plano macro.

**Tech Stack:** Deno Edge Functions (Supabase self-hosted), TypeScript, React 18 + Vite no frontend (`CampaignCreateModal.tsx`).

**Antes de começar — desvios deliberados do texto do plano macro (`~/.claude/plans/eventual-toasting-diffie.md`, seção Bloco B), confirmados relendo o código real desta sessão:**

1. **Spintax, variantes A/B e rodapé de opt-out NÃO são pulados pra Meta.** O plano macro sugeria pular os três "porque o rodapé vira componente FOOTER do template" — mas o Bloco C (templates) não existe ainda. Pular o rodapé agora faria uma campanha de texto livre via Meta sair SEM o aviso de opt-out obrigatório por LGPD — uma regressão de compliance pior do que manter tudo igual. `sendViaMetaOfficial` manda texto livre de qualquer forma, então spintax/variante/rodapé funcionam idênticos nos dois provedores sem nenhum código novo.
2. **`sendViaMetaOfficial` NÃO ganha suporte a `type: 'interactive'` nem `type: 'template'` neste bloco.** O plano macro lista isso sob "Bloco B", mas quem consome interativa é o webhook (Bloco A.6, ainda não existe) e quem consome template é o Bloco C (ainda não existe) — estender a interface agora criaria código sem consumidor testável. Uma campanha com mensagem interativa configurada, ao rodar numa instância Meta, simplesmente nunca entra no ramo de interativa (o branch novo desta implementação vem ANTES do `attemptInteractiveMulti`/`attemptInteractiveLegacy` na cadeia if/else-if, então sempre vence primeiro) — a mensagem sai como texto puro via Meta, sem tentar botão/lista.
3. **Sem template, uma campanha fria (primeiro contato) via Meta vai falhar com `outside_24h_window`** pra todo lead que nunca mandou mensagem pro número antes — isso é o comportamento CORRETO e esperado da API da Meta, não um bug deste bloco. O que este bloco corrige é a campanha falhar **de forma clara e classificada** (erro específico, sem retry infinito, notificação certa) em vez de travar tentando falar com um endpoint Evolution que não existe. Campanhas pra leads que já responderam a esse número nas últimas 24h funcionam normalmente.
4. **`campaign_recipients.error_kind` não tem CHECK constraint no banco** (confirmado via grep nas migrations) — o novo valor `unsupported_by_provider` não precisa de migration.

---

### Task 1: Novo error_kind `unsupported_by_provider`

**Files:**
- Modify: `supabase/functions/_shared/send-errors.ts`
- Modify: `supabase/functions/_shared/retry-policy.ts`
- Modify: `supabase/functions/_shared/retry-policy.test.ts`

- [x] **Step 1: Adicionar o kind novo ao union type e ao label**

Em `supabase/functions/_shared/send-errors.ts`, no `export type WhatsAppErrorKind =`, localize esta linha exata (é a última antes do `| 'unknown'`):

```typescript
  | 'billing_not_configured' // API oficial da Meta: cliente não configurou cartão na própria WABA
  | 'unknown'
```

Substitua por:

```typescript
  | 'billing_not_configured' // API oficial da Meta: cliente não configurou cartão na própria WABA
  | 'unsupported_by_provider' // recurso pedido (ex.: grupo) não existe nesse provedor — permanente, nunca adianta reenviar
  | 'unknown'
```

Depois, no `export const ERROR_KIND_LABEL`, localize:

```typescript
  billing_not_configured: 'Pagamento não configurado na Meta',
  // Email
```

Substitua por:

```typescript
  billing_not_configured: 'Pagamento não configurado na Meta',
  unsupported_by_provider: 'Recurso não suportado pelo provedor',
  // Email
```

- [x] **Step 2: Marcar como erro permanente (nunca reenviar)**

Em `supabase/functions/_shared/retry-policy.ts`, localize `PERMANENT_ERRORS`:

```typescript
const PERMANENT_ERRORS = new Set([
  'invalid_number',
  'invalid_format',
  'missing_phone',
  'missing_email',
  'recipient_invalid',
  'recipient_inexistent',
  'recipient_blocked',
  'instance_unauthorized',
  'auth_failure',
  'lead_deleted',
  'lead_discarded',
  'invalid_phone',
  'group_unavailable',
  'outside_24h_window',
  'template_invalid',
  'billing_not_configured',
])
```

Substitua por:

```typescript
const PERMANENT_ERRORS = new Set([
  'invalid_number',
  'invalid_format',
  'missing_phone',
  'missing_email',
  'recipient_invalid',
  'recipient_inexistent',
  'recipient_blocked',
  'instance_unauthorized',
  'auth_failure',
  'lead_deleted',
  'lead_discarded',
  'invalid_phone',
  'group_unavailable',
  'outside_24h_window',
  'template_invalid',
  'billing_not_configured',
  'unsupported_by_provider',
])
```

- [x] **Step 3: Escrever o teste (falha antes da Step 2)**

Em `supabase/functions/_shared/retry-policy.test.ts`, localize o último teste do arquivo:

```typescript
Deno.test('isRetryEligible - erros permanentes da API oficial do WhatsApp NUNCA são elegíveis a retry', () => {
  assertEquals(isRetryEligible('outside_24h_window', 0), false)
  assertEquals(isRetryEligible('template_invalid', 0), false)
  assertEquals(isRetryEligible('billing_not_configured', 0), false)
})
```

Adicione logo depois (fim do arquivo):

```typescript

Deno.test('isRetryEligible - unsupported_by_provider NUNCA é elegível a retry (ex.: grupo via API oficial)', () => {
  assertEquals(isRetryEligible('unsupported_by_provider', 0), false)
})
```

- [x] **Step 4: Rodar o teste (deve falhar antes da Step 2, se você reverter a Step 2 mentalmente — mas como a Step 2 já foi aplicada acima, rode direto pra confirmar que passa)**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/retry-policy.test.ts`
Expected: todos os testes do arquivo passam, incluindo o novo.

- [x] **Step 5: `deno check` comparado ao baseline**

Run:
```bash
git stash
deno check --config supabase/functions/deno.json supabase/functions/_shared/send-errors.ts supabase/functions/_shared/retry-policy.ts 2>&1 | grep -c "\[ERROR\]" > /tmp/baseline_count.txt
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/_shared/send-errors.ts supabase/functions/_shared/retry-policy.ts 2>&1 | grep -c "\[ERROR\]" > /tmp/after_count.txt
diff /tmp/baseline_count.txt /tmp/after_count.txt
```
Expected: nenhuma diferença (0 erros novos). Se os arquivos não tiverem erro nenhum no baseline, os dois arquivos devem mostrar `0`.

- [x] **Step 6: Commit**

```bash
git add supabase/functions/_shared/send-errors.ts supabase/functions/_shared/retry-policy.ts supabase/functions/_shared/retry-policy.test.ts
git commit -m "feat(whatsapp): adiciona error_kind unsupported_by_provider

Prepara o terreno pro Bloco B (send-whatsapp provider-aware): grupo
enviado por uma instância da API oficial da Meta precisa de uma
classificação de erro permanente própria, distinta de group_unavailable
(que significa 'o grupo existiu mas removeu o número', não 'esse
provedor nunca suportou grupo').

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 1b: Sincronizar `unsupported_by_provider` com o espelho do frontend

**Files:**
- Modify: `src/shared/types/database.ts`
- Modify: `src/shared/lib/retryEligibility.ts`
- Modify: `src/shared/lib/recipientErrorMeta.tsx`

**Por que esta task existe:** achado real da revisão de qualidade da Task 1. `src/shared/lib/retryEligibility.ts` é uma cópia manual de `PERMANENT_ERRORS` (o frontend não pode importar `supabase/functions/_shared/*`, que é um projeto Deno separado) — o próprio cabeçalho do arquivo documenta um incidente real (Fase 2.3, 2026-07-28) causado exatamente por essa lista ficar incompleta: o botão "Reenviar falhas" tentava reenviar contatos com erro permanente. Sem esta task, quando as Tasks 3/4 passarem a emitir `unsupported_by_provider` de verdade em produção, o botão "Reenviar falhas" not vai excluí-lo do lote, e a UI vai mostrar "Erro desconhecido" em vez do rótulo certo.

- [x] **Step 1: Adicionar ao union type do frontend**

Em `src/shared/types/database.ts`, localize:

```typescript
export type RecipientErrorKind =
  // WhatsApp
  | 'invalid_number'
  | 'invalid_format'
  | 'instance_disconnected'
  | 'instance_unauthorized'
  | 'send_timeout'
  | 'interactive_degraded'
  | 'missing_phone'
  // Email
```

Substitua por:

```typescript
export type RecipientErrorKind =
  // WhatsApp
  | 'invalid_number'
  | 'invalid_format'
  | 'instance_disconnected'
  | 'instance_unauthorized'
  | 'send_timeout'
  | 'interactive_degraded'
  | 'missing_phone'
  | 'unsupported_by_provider'
  // Email
```

- [x] **Step 2: Adicionar a `PERMANENT_ERROR_KINDS`**

Em `src/shared/lib/retryEligibility.ts`, localize:

```typescript
export const PERMANENT_ERROR_KINDS = new Set([
  'invalid_number',
  'invalid_format',
  'missing_phone',
  'missing_email',
  'recipient_invalid',
  'recipient_inexistent',
  'recipient_blocked',
  'instance_unauthorized',
  'auth_failure',
  'lead_deleted',
  'lead_discarded',
  'invalid_phone',
  'group_unavailable',
])
```

Substitua por:

```typescript
export const PERMANENT_ERROR_KINDS = new Set([
  'invalid_number',
  'invalid_format',
  'missing_phone',
  'missing_email',
  'recipient_invalid',
  'recipient_inexistent',
  'recipient_blocked',
  'instance_unauthorized',
  'auth_failure',
  'lead_deleted',
  'lead_discarded',
  'invalid_phone',
  'group_unavailable',
  'unsupported_by_provider',
])
```

- [x] **Step 3: Adicionar a entrada em `META` (`recipientErrorMeta.tsx`)**

`META` é tipado como `Record<RecipientErrorKind, ErrorMeta>` — depois da Step 1, o TypeScript vai EXIGIR esta entrada (o build falha sem ela, é a rede de segurança que garante que este passo não seja esquecido). Localize, dentro do bloco "─ WhatsApp ─" de `src/shared/lib/recipientErrorMeta.tsx`:

```typescript
  missing_phone: {
    label: 'Sem telefone',
    fullLabel: 'Lead sem telefone cadastrado',
    Icon: UserMinus,
    tone: ZINC,
    actionHint: 'Edite o lead e adicione um telefone.',
  },
  send_timeout: {
```

Substitua por:

```typescript
  missing_phone: {
    label: 'Sem telefone',
    fullLabel: 'Lead sem telefone cadastrado',
    Icon: UserMinus,
    tone: ZINC,
    actionHint: 'Edite o lead e adicione um telefone.',
  },
  unsupported_by_provider: {
    label: 'Não suportado pelo provedor',
    fullLabel: 'Recurso não suportado por este provedor de WhatsApp (ex.: grupo via API oficial da Meta)',
    Icon: Prohibit,
    tone: ZINC,
    actionHint: 'Remova este destinatário da campanha ou troque para uma instância Evolution.',
  },
  send_timeout: {
```

(`Prohibit` já está importado no topo do arquivo — usado também por `relay_denied`.)

- [x] **Step 4: Build limpo**

Run: `pnpm build`
Expected: build limpo. Se a Step 3 não tiver sido aplicada, o build FALHA aqui com um erro de propriedade faltando em `Record<RecipientErrorKind, ErrorMeta>` — é o comportamento esperado, confirma que o tipo está fazendo seu trabalho.

- [x] **Step 5: Commit**

```bash
git add src/shared/types/database.ts src/shared/lib/retryEligibility.ts src/shared/lib/recipientErrorMeta.tsx
git commit -m "fix(whatsapp): sincroniza unsupported_by_provider com o espelho do frontend

Achado na revisão de qualidade da Task 1 do Bloco B: retryEligibility.ts
é cópia manual de _shared/retry-policy.ts (frontend não importa Deno
Edge Functions) e já causou um incidente real (Fase 2.3, 2026-07-28)
quando ficou incompleta. Sem isso, quando send-whatsapp passar a emitir
unsupported_by_provider (grupo via API oficial da Meta), o botão
'Reenviar falhas' tentaria reenviar um erro permanente, e a UI mostraria
'Erro desconhecido' em vez do rótulo certo.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 2: Corrigir o tipo TypeScript da instância no modo legado

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts:523`

O modo multi-instância já roda `.select('*')` na tabela `whatsapp_instances` (sem cast explícito), então `provider`/`phone_number_id` já existem em runtime — só o modo legado tem um cast inline que precisa ser estendido.

- [x] **Step 1: Estender o tipo inline**

Localize (função `handleSend` ou equivalente, próximo ao topo do handler):

```typescript
  const instance = (sequenceStep?.whatsapp_instances ?? campaign.whatsapp_instances) as { id: string; instance_name: string; status: string; connected_at: string | null; interactive_consec_degradations: number | null; risk_profile: string | null; throttle_reason: string | null } | null
```

Substitua por:

```typescript
  const instance = (sequenceStep?.whatsapp_instances ?? campaign.whatsapp_instances) as { id: string; instance_name: string; status: string; connected_at: string | null; interactive_consec_degradations: number | null; risk_profile: string | null; throttle_reason: string | null; provider: string | null; phone_number_id: string | null } | null
```

- [x] **Step 2: `deno check` comparado ao baseline**

Run:
```bash
git stash
deno check --config supabase/functions/deno.json supabase/functions/send-whatsapp/index.ts 2>&1 | grep -c "\[ERROR\]" > /tmp/baseline_count.txt
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/send-whatsapp/index.ts 2>&1 | grep -c "\[ERROR\]" > /tmp/after_count.txt
diff /tmp/baseline_count.txt /tmp/after_count.txt
```
Expected: nenhuma diferença (0 erros novos — este arquivo provavelmente já tem erros baseline pré-existentes de outras partes; o que importa é a contagem não subir).

- [x] **Step 3: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "fix(whatsapp): inclui provider/phone_number_id no tipo da instância (modo legado)

Prepara o terreno pro Bloco B: o SELECT já traz esses campos (join
whatsapp_instances(*)), só o cast TypeScript inline não os listava.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 3: Modo multi-instância — rotear pra API oficial da Meta

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts`

- [x] **Step 1: Novos imports**

No topo do arquivo, localize:

```typescript
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { classifyWhatsAppError } from '../_shared/send-errors.ts'
```

Substitua por:

```typescript
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { classifyWhatsAppError, ERROR_KIND_LABEL, type ClassifiedError } from '../_shared/send-errors.ts'
import { sendViaMetaOfficial } from '../_shared/whatsapp/provider.ts'
import { classifyMetaError } from '../_shared/whatsapp/meta-errors.ts'
```

- [x] **Step 2: Calcular a flag `isMetaOfficialInst` uma vez por chip**

Localize, dentro do `for (const config of instanceConfigs!) {` do modo multi:

```typescript
      if (!instData) continue

      // Verificar warmup desta instância (mesmo contrato que modo legado)
      const warmupInst = getWarmupState(instData.connected_at)
```

Substitua por:

```typescript
      if (!instData) continue

      // WhatsApp API Oficial (Bloco B): calculada uma vez por chip — usada
      // abaixo pra bloquear grupo, desviar o envio pra sendViaMetaOfficial
      // em vez da Evolution, e escolher o classificador de erro certo no catch.
      const isMetaOfficialInst = instData.provider === 'meta_official'

      // Verificar warmup desta instância (mesmo contrato que modo legado)
      const warmupInst = getWarmupState(instData.connected_at)
```

- [x] **Step 3: Bloquear grupo pra instância Meta**

Localize:

```typescript
        let phone: string
        if (isGroupMulti) {
          // Grupos não passam pelas guardas de contato individual (opt-out,
          // lead descartado, whatsapp_valid, normalização de dígitos+DDI) —
          // são conceitos de lead que não existem para um JID de grupo.
          if (!recipient.group_jid) {
            await supabase.from('campaign_recipients').update({
              status: 'falhou',
              error_msg: 'Grupo sem JID registrado.',
              error_kind: 'missing_phone',
            }).eq('id', recipient.id)
            totalFailedMulti++
            continue
          }
          phone = recipient.group_jid as string
        } else {
```

Substitua por:

```typescript
        let phone: string
        if (isGroupMulti) {
          // WhatsApp API Oficial (Bloco B): grupos nunca existiram na
          // plataforma da Meta — bloqueia ANTES de checar o JID, mesmo
          // padrão de trigger-processor/flow-processor (actionSendWhatsApp).
          if (isMetaOfficialInst) {
            await supabase.from('campaign_recipients').update({
              status: 'falhou',
              error_msg: 'API oficial do WhatsApp (Meta) não suporta envio para grupos.',
              error_kind: 'unsupported_by_provider',
            }).eq('id', recipient.id)
            totalFailedMulti++
            continue
          }
          // Grupos não passam pelas guardas de contato individual (opt-out,
          // lead descartado, whatsapp_valid, normalização de dígitos+DDI) —
          // são conceitos de lead que não existem para um JID de grupo.
          if (!recipient.group_jid) {
            await supabase.from('campaign_recipients').update({
              status: 'falhou',
              error_msg: 'Grupo sem JID registrado.',
              error_kind: 'missing_phone',
            }).eq('id', recipient.id)
            totalFailedMulti++
            continue
          }
          phone = recipient.group_jid as string
        } else {
```

- [x] **Step 4: Rotear o envio pra `sendViaMetaOfficial`**

Localize (o `body` já foi calculado com spintax+variante+rodapé antes disso, igual pros dois provedores):

```typescript
          if (mediaUrl && mediaType) {
            const fileName = decodeURIComponent(
              mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo'
            )
            const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
            const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
            const buildPayload = (n: string): Record<string, unknown> => {
```

Substitua a primeira linha por (mantendo TODO o resto do bloco `if (mediaUrl && mediaType) { ... }` intacto — só a linha de abertura muda):

```typescript
          if (isMetaOfficialInst) {
            // WhatsApp API Oficial (Bloco B): um único caminho cobre texto E
            // mídia — sendViaMetaOfficial já aceita os dois (ver
            // _shared/whatsapp/provider.ts). Este branch vem ANTES de
            // mediaUrl/attemptInteractiveMulti de propósito: instância Meta
            // sempre usa este caminho, nunca cai em interativa (não suportada
            // ainda — ver nota "Antes de começar" no topo do plano).
            const metaResultMulti = await sendViaMetaOfficial(supabase, {
              instanceId: config.instance_id,
              phoneNumberId: instData.phone_number_id ?? '',
              to: phone,
              text: body,
              mediaUrl: mediaUrl || undefined,
              mediaType: (mediaType || undefined) as 'image' | 'video' | 'document' | 'audio' | undefined,
            })
            if (!metaResultMulti.ok) {
              throw Object.assign(new Error(metaResultMulti.rawError ?? 'Falha desconhecida no envio via API oficial'), { status: metaResultMulti.status })
            }
            waMessageIdMulti = metaResultMulti.waMessageId ?? null
          } else if (mediaUrl && mediaType) {
            const fileName = decodeURIComponent(
              mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo'
            )
            const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
            const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
            const buildPayload = (n: string): Record<string, unknown> => {
```

(O restante da cadeia — `} else if (attemptInteractiveMulti) { ... } else { ... }` — continua exatamente como está hoje, só agora aninhado sob o `if (isMetaOfficialInst)` novo.)

- [x] **Step 5: Escolher o classificador certo no catch**

Localize:

```typescript
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err)
          const errStatus = err instanceof Error ? (err as Error & { status?: number }).status : undefined
          const classified = classifyWhatsAppError(rawMsg, errStatus)
```

Substitua por:

```typescript
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err)
          const errStatus = err instanceof Error ? (err as Error & { status?: number }).status : undefined
          // WhatsApp API Oficial (Bloco B): erro da Meta vem em JSON
          // estruturado ({"error":{"code":...}}) — formato completamente
          // diferente dos padrões textuais que classifyWhatsAppError espera
          // pro Baileys/Evolution (ver _shared/whatsapp/meta-errors.ts).
          let classified: ClassifiedError
          if (isMetaOfficialInst) {
            const metaKind = classifyMetaError(rawMsg)
            classified = { kind: metaKind, message: ERROR_KIND_LABEL[metaKind] ?? 'Erro inesperado na API oficial da Meta.' }
          } else {
            classified = classifyWhatsAppError(rawMsg, errStatus)
          }
```

- [x] **Step 6: `deno check` comparado ao baseline**

Run:
```bash
git stash
deno check --config supabase/functions/deno.json supabase/functions/send-whatsapp/index.ts 2>&1 | grep -c "\[ERROR\]" > /tmp/baseline_count.txt
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/send-whatsapp/index.ts 2>&1 | grep -c "\[ERROR\]" > /tmp/after_count.txt
diff /tmp/baseline_count.txt /tmp/after_count.txt
```
Expected: nenhuma diferença (0 erros novos).

- [x] **Step 7: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(whatsapp): modo multi-instância de campanhas roteia pra API oficial da Meta

Fecha o bug ativo onde uma campanha usando split multi-instância com
uma conexão meta_official batia em \${EVO_URL}/instance/connectionState/
meta-... (endpoint que nunca existiu pra esse provedor) e falhava sem
classificação de erro útil. Agora: grupo é bloqueado antes de qualquer
chamada de rede (Meta nunca suportou), e texto/mídia vão por
sendViaMetaOfficial com o classificador de erro certo (classifyMetaError)
no catch — retry/circuit-breaker/pausa automática continuam funcionando
porque os kinds compartilhados (instance_disconnected, rate_limited,
instance_unauthorized) já batem entre os dois classificadores.

Fora de escopo aqui (ver plano): mensagem interativa e template via
Meta — sem consumidor real ainda (webhook/Bloco C não existem).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 4: Modo legado (instância única) — rotear pra API oficial da Meta

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts`

Espelha a Task 3 pro modo de instância única (usado quando a campanha não tem `campaign_instance_configs`, ou é um step de sequência com uma instância fixa).

- [x] **Step 1: Calcular a flag `isMetaOfficialLegacy`**

Localize:

```typescript
  // Declared here so it's available throughout the handler (including daily-limit notification)
  const instanceName = instance?.instance_name ?? ''
```

Substitua por:

```typescript
  // Declared here so it's available throughout the handler (including daily-limit notification)
  const instanceName = instance?.instance_name ?? ''
  // WhatsApp API Oficial (Bloco B): mesmo papel de isMetaOfficialInst no modo
  // multi-instância — aqui calculada uma única vez pra função inteira, já
  // que o modo legado usa uma instância fixa (não por chip).
  const isMetaOfficialLegacy = instance?.provider === 'meta_official'
```

- [x] **Step 2: Bloquear grupo pra instância Meta**

Localize:

```typescript
    let phone: string
    if (isGroupLegacy) {
      // Grupos não passam pelas guardas de contato individual (opt-out, lead
      // descartado, whatsapp_valid, normalização de dígitos+DDI) — conceitos
      // de lead que não existem para um JID de grupo.
      if (!recipient.group_jid) {
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: 'Grupo sem JID registrado.',
          error_kind: 'missing_phone',
        }).eq('id', recipient.id)
        failed++
        continue
      }
      phone = recipient.group_jid as string
    } else {
```

Substitua por:

```typescript
    let phone: string
    if (isGroupLegacy) {
      // WhatsApp API Oficial (Bloco B): mesmo bloqueio do modo multi-instância acima.
      if (isMetaOfficialLegacy) {
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: 'API oficial do WhatsApp (Meta) não suporta envio para grupos.',
          error_kind: 'unsupported_by_provider',
        }).eq('id', recipient.id)
        failed++
        continue
      }
      // Grupos não passam pelas guardas de contato individual (opt-out, lead
      // descartado, whatsapp_valid, normalização de dígitos+DDI) — conceitos
      // de lead que não existem para um JID de grupo.
      if (!recipient.group_jid) {
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: 'Grupo sem JID registrado.',
          error_kind: 'missing_phone',
        }).eq('id', recipient.id)
        failed++
        continue
      }
      phone = recipient.group_jid as string
    } else {
```

- [x] **Step 3: Rotear o envio pra `sendViaMetaOfficial`**

Localize:

```typescript
      if (mediaUrl && mediaType) {
        const fileName = decodeURIComponent(
          mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo'
        )
        const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
        const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'

        const buildPayload = (n: string): Record<string, unknown> => {
```

Substitua a linha de abertura por (resto do bloco intacto):

```typescript
      if (isMetaOfficialLegacy) {
        // WhatsApp API Oficial (Bloco B): ver comentário equivalente no modo
        // multi-instância acima — um único caminho cobre texto e mídia.
        const metaResultLegacy = await sendViaMetaOfficial(supabase, {
          instanceId: instance!.id,
          phoneNumberId: instance!.phone_number_id ?? '',
          to: phone,
          text: body,
          mediaUrl: mediaUrl || undefined,
          mediaType: (mediaType || undefined) as 'image' | 'video' | 'document' | 'audio' | undefined,
        })
        if (!metaResultLegacy.ok) {
          throw Object.assign(new Error(metaResultLegacy.rawError ?? 'Falha desconhecida no envio via API oficial'), { status: metaResultLegacy.status })
        }
        waMessageIdLegacy = metaResultLegacy.waMessageId ?? null
      } else if (mediaUrl && mediaType) {
        const fileName = decodeURIComponent(
          mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo'
        )
        const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
        const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'

        const buildPayload = (n: string): Record<string, unknown> => {
```

- [x] **Step 4: Escolher o classificador certo no catch**

Localize:

```typescript
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err)
      const errStatus = err instanceof Error ? (err as Error & { status?: number }).status : undefined
      const classified = classifyWhatsAppError(rawMsg, errStatus)
      await logError(supabase, { functionName: 'send-whatsapp', error: err, orgId: campaign.org_id })
```

Substitua por:

```typescript
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err)
      const errStatus = err instanceof Error ? (err as Error & { status?: number }).status : undefined
      // WhatsApp API Oficial (Bloco B): ver comentário equivalente no modo
      // multi-instância acima.
      let classified: ClassifiedError
      if (isMetaOfficialLegacy) {
        const metaKind = classifyMetaError(rawMsg)
        classified = { kind: metaKind, message: ERROR_KIND_LABEL[metaKind] ?? 'Erro inesperado na API oficial da Meta.' }
      } else {
        classified = classifyWhatsAppError(rawMsg, errStatus)
      }
      await logError(supabase, { functionName: 'send-whatsapp', error: err, orgId: campaign.org_id })
```

- [x] **Step 5: `deno check` comparado ao baseline**

Run:
```bash
git stash
deno check --config supabase/functions/deno.json supabase/functions/send-whatsapp/index.ts 2>&1 | grep -c "\[ERROR\]" > /tmp/baseline_count.txt
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/send-whatsapp/index.ts 2>&1 | grep -c "\[ERROR\]" > /tmp/after_count.txt
diff /tmp/baseline_count.txt /tmp/after_count.txt
```
Expected: nenhuma diferença (0 erros novos).

- [x] **Step 6: Rodar a suíte completa de testes Deno**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`
Expected: mesma contagem de "passed" do baseline antes desta tarefa, mais os 2 novos testes da Task 1 (nenhum teste quebrado).

- [x] **Step 7: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(whatsapp): modo legado (instância única) de campanhas roteia pra API oficial da Meta

Espelha a correção do modo multi-instância (commit anterior) pro modo
de instância única — mesma classe de bug, mesmo fix: grupo bloqueado
antes da chamada de rede, texto/mídia via sendViaMetaOfficial,
classifyMetaError no catch.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 5: Frontend — bloquear grupo + instância Meta na criação da campanha

**Files:**
- Modify: `src/features/campaigns/components/CampaignCreateModal.tsx`

Sem isso, o usuário só descobre que "grupo + Meta" não funciona quando TODOS os destinatários da campanha voltarem `falhou` — pior experiência do que travar na criação com uma mensagem clara, no mesmo padrão de validação que este arquivo já usa pra outras combinações inválidas (ex.: "grupo + split multi-instância", linha ~1197).

- [x] **Step 1: Bloquear no ramo de sequência**

Localize (dentro do handler de avançar do Step 1, ramo `if (isSequence) { ... }`):

```typescript
        if (recipientMode === 'whatsapp_groups') {
          const whatsappSteps = sequenceSteps.filter(s => s.channel === 'whatsapp')
          if (whatsappSteps.length === 0) {
            setError('Uma sequência para grupos de WhatsApp precisa de pelo menos 1 passo de WhatsApp.')
            return
          }
          const hasSplitStep = whatsappSteps.some(s => (s.instance_split_entries?.length ?? 0) >= 2)
          if (hasSplitStep) {
            setError('Campanhas de grupo não podem usar split multi-instância em nenhum passo — um grupo só pertence a uma conexão específica.')
            return
          }
          const distinctInstances = new Set(whatsappSteps.map(s => s.whatsapp_instance_id))
          if (distinctInstances.size > 1) {
            setError('Para campanhas de grupo, todos os passos de WhatsApp da sequência precisam usar a mesma instância — a que é membro dos grupos selecionados.')
            return
          }
        }
        setStep(isEditing ? 3 : 2)
```

Substitua por:

```typescript
        if (recipientMode === 'whatsapp_groups') {
          const whatsappSteps = sequenceSteps.filter(s => s.channel === 'whatsapp')
          if (whatsappSteps.length === 0) {
            setError('Uma sequência para grupos de WhatsApp precisa de pelo menos 1 passo de WhatsApp.')
            return
          }
          const hasSplitStep = whatsappSteps.some(s => (s.instance_split_entries?.length ?? 0) >= 2)
          if (hasSplitStep) {
            setError('Campanhas de grupo não podem usar split multi-instância em nenhum passo — um grupo só pertence a uma conexão específica.')
            return
          }
          const distinctInstances = new Set(whatsappSteps.map(s => s.whatsapp_instance_id))
          if (distinctInstances.size > 1) {
            setError('Para campanhas de grupo, todos os passos de WhatsApp da sequência precisam usar a mesma instância — a que é membro dos grupos selecionados.')
            return
          }
          // WhatsApp API Oficial (Bloco B): grupos nunca funcionam com Meta —
          // bloqueia aqui em vez de deixar o usuário descobrir só quando
          // TODOS os destinatários voltarem "falhou".
          const metaStep = whatsappSteps.find(s => whatsappInstances?.find(i => i.id === s.whatsapp_instance_id)?.provider === 'meta_official')
          if (metaStep) {
            setError('Grupos de WhatsApp não funcionam com a API oficial da Meta — escolha uma conexão Evolution para esta sequência ou desligue "Disparar para grupos".')
            return
          }
        }
        setStep(isEditing ? 3 : 2)
```

- [x] **Step 2: Bloquear no ramo simples (não-sequência)**

Localize:

```typescript
        if (channel === 'whatsapp' && !watch('whatsapp_instance_id')) {
          setFieldError('whatsapp_instance_id', { message: 'Selecione uma instância do WhatsApp' })
          return
        }
        if (channel === 'email' && !watch('email_config_id')) {
```

Substitua por:

```typescript
        if (channel === 'whatsapp' && !watch('whatsapp_instance_id')) {
          setFieldError('whatsapp_instance_id', { message: 'Selecione uma instância do WhatsApp' })
          return
        }
        // WhatsApp API Oficial (Bloco B): mesmo bloqueio do ramo de sequência
        // acima — cobre tanto instância única quanto split multi-instância.
        if (channel === 'whatsapp' && recipientMode === 'whatsapp_groups') {
          const candidateInstanceIds = instanceSplitEntries.length >= 2
            ? instanceSplitEntries.map(e => e.instance_id)
            : [watch('whatsapp_instance_id')]
          const hasMetaInstance = candidateInstanceIds.some(id =>
            whatsappInstances?.find(i => i.id === id)?.provider === 'meta_official'
          )
          if (hasMetaInstance) {
            setError('Grupos de WhatsApp não funcionam com a API oficial da Meta — escolha uma conexão Evolution ou desligue "Disparar para grupos".')
            return
          }
        }
        if (channel === 'email' && !watch('email_config_id')) {
```

- [x] **Step 3: Build limpo**

Run: `pnpm build`
Expected: build limpo, sem erros novos de TypeScript.

- [x] **Step 4: Commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "fix(whatsapp): bloqueia combinação grupo + instância da API oficial na criação da campanha

Antes disso, escolher 'Disparar para grupos de WhatsApp' com uma
instância meta_official só era descoberto quando send-whatsapp
falhava 100% dos destinatários (a Meta nunca suportou grupos). Agora
trava na criação, mesmo padrão de validação já usado pra 'grupo +
split multi-instância'.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 6: Deploy em produção e verificação ao vivo

**Files:** nenhum novo — só deploy dos arquivos já modificados nas Tasks 1-5.

- [x] **Step 1: Pausa obrigatória — aguardar confirmação explícita do usuário**

**PARE AQUI.** Antes de tocar em produção, pergunte ao usuário e aguarde uma resposta explícita afirmativa (ex.: "pode") nesta conversa. Não prossiga para os próximos steps sem essa confirmação — mesmo que os dry-runs e testes anteriores tenham passado limpos.

- [x] **Step 2: Deploy das Edge Functions tocadas (3 arquivos precisam ir juntos)**

`send-whatsapp/index.ts` importa de `_shared/send-errors.ts` e `_shared/retry-policy.ts` — os três foram modificados (Tasks 1, 3, 4) e precisam subir juntos, senão o servidor fica com uma versão de `_shared/` sem `unsupported_by_provider` enquanto `send-whatsapp/index.ts` já tenta usá-lo (drift documentado no CLAUDE.md — "Deploy de Edge Function que ganhou um import novo de `_shared/` NÃO é autossuficiente").

Use o script Python com paramiko já estabelecido nesta sessão (`"C:\Users\santo\AppData\Local\Programs\Python\Python312\python"`), com backup `.bak_<timestamp>` de cada arquivo antes de sobrescrever, pra:
- `supabase/functions/send-whatsapp/index.ts`
- `supabase/functions/_shared/send-errors.ts`
- `supabase/functions/_shared/retry-policy.ts`

Depois: `docker restart dizpara_supabase-functions-1` e aguardar o container ficar saudável de novo.

- [x] **Step 3: Boot-health-check**

Run (via SSH): `curl -s -o /dev/null -w "%{http_code}" -X POST https://<host>/functions/v1/send-whatsapp`
Expected: `401` ou `400` (rejeição de auth/payload — nunca `500`, que indicaria erro de boot do worker Deno).

- [x] **Step 4: Comparar `md5sum` dos `_shared/` no servidor contra o repo**

Run (via SSH): `md5sum /caminho/das/functions/_shared/send-errors.ts /caminho/das/functions/_shared/retry-policy.ts`

Compare contra `md5sum` local dos mesmos arquivos (`git show HEAD:supabase/functions/_shared/send-errors.ts | md5sum`, idem pro outro). Expected: hashes idênticos — confirma que o deploy não deixou uma versão antiga pra trás.

- [x] **Step 5: Confirmar comportamento não regrediu numa campanha Evolution real**

Na org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77` ("DizPara Admin"), disparar uma campanha pequena de teste usando uma instância **Evolution** (não Meta) pra um lead de teste. Expected: mensagem chega normalmente, `campaign_recipients.status = 'enviado'` — confirma que o `if (isMetaOfficialInst) { ... } else if (mediaUrl...` novo não quebrou o caminho Evolution existente (regressão obrigatória, mesmo teste que pegou o bug do dia em sessões anteriores).

- [x] **Step 6: Teste funcional real via instância Meta**

Na mesma org de teste, com a instância Meta já conectada (número "Head 7", ver Bloco 0 desta sessão), disparar uma campanha de teste (1 destinatário, um lead cujo telefone já trocou mensagem com esse número nas últimas 24h, pra ficar dentro da janela). Expected:
- Se dentro da janela de 24h: mensagem chega, `campaign_recipients.status = 'enviado'`, `wa_message_id` preenchido.
- Se fora da janela (esperado pra a maioria dos leads, já que não há template ainda): `campaign_recipients.status = 'falhou'`, `error_kind = 'outside_24h_window'`, `error_msg = 'Fora da janela de 24h (precisa de template)'` — confirma a classificação certa em vez do crash antigo contra `${EVO_URL}/instance/connectionState/meta-...`.

Também testar: um destinatário do tipo grupo, na mesma campanha ou numa separada, contra a instância Meta. Expected: `error_kind = 'unsupported_by_provider'`, sem nenhuma chamada de rede feita (confirmar pela ausência de log de erro de rede).

- [x] **Step 7: Deploy do frontend**

Confirmar `git push` já feito (branch `main`) antes de disparar o webhook do Easypanel — Easypanel builda do GitHub, não do working tree local. Disparar o build, aguardar novo container saudável (mesmo padrão de polling via paramiko já usado nesta sessão pro Bloco 0).

- [x] **Step 8: Verificar o deploy do frontend por conteúdo real**

Achar o chunk lazy-loaded de `CampaignCreateModal` no bundle publicado (`docker exec ... grep` pelo nome do componente dentro de `/usr/share/nginx/html/assets/index-*.js`, depois `grep -c` no chunk específico encontrado) e confirmar a presença da string literal nova:

```bash
docker exec <container> grep -c "não funcionam com a API oficial da Meta" /usr/share/nginx/html/assets/<CampaignCreateModal-chunk>.js
```

Expected: `1` (ou mais, se a string aparecer nos dois pontos do arquivo — o texto é idêntico nos dois `setError` desta implementação, então pode aparecer 2x).

- [x] **Step 9: Verificação visual ao vivo**

Login como admin (`santoosvictor447@gmail.com`, senha em `Acessos/DizPara.md`), abrir "Nova Campanha" na org de teste, selecionar a instância Meta, ligar "Disparar para grupos de WhatsApp", tentar avançar. Expected: mensagem de erro clara aparece, não avança de etapa.

- [x] **Step 10: Atualizar o plano macro e a documentação**

No arquivo `~/.claude/plans/eventual-toasting-diffie.md`, adicionar um status header ao início da seção "## Bloco B" (mesmo padrão usado no Bloco 0), documentando: implementado, testado ao vivo (Evolution sem regressão + Meta dentro/fora da janela de 24h + grupo bloqueado), e o escopo deliberadamente deixado de fora (interativa/template, ver "Antes de começar" deste plano).

- [x] **Step 11: Commit final**

```bash
git add -A
git commit -m "docs: marca Bloco B (send-whatsapp provider-aware) como concluído

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```
