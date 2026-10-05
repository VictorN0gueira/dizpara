# Detecção de Pedido de Parar + Preferências de Notificação — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Consertar o detector de "pedido de parar" (3 níveis em vez de 1, palavra inteira em vez de substring, remoção do rodapé do DizPara), adicionar selos no Kanban, toast em tempo real, resumo diário por e-mail opt-in, nova tela de preferências de notificação, e publicar `2026-10d-accept`.

**Architecture:** O detector vira módulo `_shared/optOut/` com dicionário versionado + testes. Nos 3 pontos de entrada (webhook Evolution, webhook Meta, e-mail reply), um único `detectOptOutSignal` roda. Preferências de notificação ficam em tabela nova, lidas na transação do envio. O `pode_contatar()` do banco não muda — é a fonte única da regra de bloqueio.

**Tech Stack:** Deno (Edge Functions), React 19 + Vite, Supabase/Postgres, pg_cron, Realtime.

**Spec:** `docs/superpowers/specs/2026-10-05-deteccao-de-pedido-de-parar-design.md`

**Instruções verbatim do dono:**
> *"Vamos melhorar tudo que der para melhorar, isso precisa estar perfeito... e sobre as palavras, vamos cobrir muito mais, não pode haver erros e nem falhas, ainda mais com a nossa nova função de novas colunas e regras no pipeline e também follow-up."*
> *"E lembre-se que os emails devem ser seguros, nao vazer informacoes de outras orgs, e ser inteligente para sbaer quais mandar e quais nao mandar de acordo com a escolha do usuario, alem de ter templates bonitos."*

## Global Constraints

- **Versão dos termos:** sobe para `2026-10d-accept` (letra `d` após `c` — já existe `10b` e `10c`).
- **`pode_contatar()` e `OPT_OUT` regex não mudam de nome** — o novo detector produz os mesmos efeitos de banco (grava `unsubscribed_whatsapp`/`contact_pause_at`/`contact_flag_at`).
- **E-mail nunca pode vazar informação entre orgs** (requisito expresso do dono). Testes de segurança obrigatórios em `send-leads-digest`.
- **Default LGPD:** marketing/promoções desligados por default. Alertas de lead e resumo diário ligados por default.
- **Textos legais:** cada versão legal muda com data atualizada (`TERMS_PUBLISHED_AT`, Termos, Política, LGPD) no MESMO commit.
- **Horário de Brasília** em toda mensagem e e-mail para o usuário (`_shared/brt-time.ts`); UTC só em métricas internas.
- **REVOKE em funções SECURITY DEFINER:** sempre `FROM PUBLIC, anon, authenticated` + verificação `has_function_privilege` nas 4 roles.
- **Nenhum envio real para a Josiane** (cliente real) durante os testes. Usar sempre a conta de teste `55d5c7d9-c499-4f2a-90e8-f91317190eb2` ou org fake em dry-run.
- **Dry-run obrigatório** (`BEGIN;…ROLLBACK;`) para TODA migration antes de aplicar em produção.
- **`git commit` com pathspec explícito** (`-- <arquivos>`), nunca `git commit -a`. Nunca commitar `deno.lock`.
- **Build com `pnpm build` (ou `tsc -b`):** `tsc --noEmit -p .` é no-op silencioso.
- **Deploy de Edge Function:** confirmar `md5sum` de cada `_shared/` tocado + baseline do `boot-health`.
- **Verificação final por string literal** no chunk publicado, não só pelo hash do `index-*.js`.
- **Trailer de co-autoria em TODO commit:** `Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>`.

## Review Focus

Entradas que a spec deixa implícitas mas podem morder:

1. **Mensagem com palavra válida DENTRO de citação ("ela disse 'não quero mais'"):** deve pausar? A entrega da tarefa 1 fixa que SIM, só o rodapé-exato do DizPara é removido.
2. **Rodapé do DizPara em outro idioma ou com formatação diferente** (negrito, cursiva, sem acento): o `stripDizparaFooter` precisa cobrir as variantes conhecidas (lista fechada na tarefa 2).
3. **Mensagem muito longa com palavra de PAUSA no meio** (`basta` em "o nascimento basta pra provar"): no detector novo, `basta` é `flag` (não pausa). Confirmado nas tarefas 3 e 4.
4. **Duas orgs no mesmo dia:** o digest da org A **nunca** pode conter lead da org B. Tarefa 11 tem teste dedicado que roda em 2 orgs.
5. **Cliente desligou o toggle entre o cron e o envio:** o send relê a preferência na transação; se desligou, não envia. Tarefa 11.
6. **Lead de org cancelada:** não entra no digest (coerente com portão de pagamento). Tarefa 11.
7. **Rate limit cross-day:** chamada 2x no mesmo dia manda só 1. Tarefa 11.
8. **Falha silenciosa no `send-transactional-email`:** o chamador do digest precisa logar o erro em `platform_error_log` (não ficar mudo). Tarefa 11.
9. **Modal de termos reaparecendo em loop (incidente 2026-10-03):** a tarefa 17 publica a `10d` com o mesmo roteiro de prova ao vivo que já provou 13/13 na `10b` e `10c`.
10. **Selos no Kanban: lead com AMBOS os flags** (descadastrado + pausado): o selo prioritário é o 🚫. Tarefa 7.

---

### Task 1: Dicionário de Opt-Out (dados + tipos)

**Files:**
- Create: `supabase/functions/_shared/optOut/dictionary.ts`
- Create: `supabase/functions/_shared/optOut/dictionary.test.ts`

**Interfaces:**
- Consumes: nada (ponto de partida).
- Produces:
  ```ts
  export type OptOutLevel = 'optout' | 'pause' | 'flag'
  export type OptOutMatchKind = 'exact-word' | 'substring'
  export interface DictionaryEntry {
    phrase: string
    kind: OptOutMatchKind
    level: OptOutLevel
    category: string
  }
  export const DICTIONARY: readonly DictionaryEntry[]
  ```

- [ ] **Step 1: Testes do shape e dos invariantes do dicionário** (ver corpo detalhado na seção 10 abaixo — eu replico os testes ipsis litteris para o executor).

- [ ] **Step 2: Rodar os testes, confirmar que falham (arquivo não existe ainda)**

Run: `cd supabase/functions && deno test --allow-all _shared/optOut/dictionary.test.ts`
Expected: FAIL (`Cannot find module`).

- [ ] **Step 3: Criar o dicionário mínimo que passa** (ver seção 10, "Dicionário fechado").

- [ ] **Step 4: Rodar os testes, confirmar que passam**
Expected: PASS (todos; dicionário >= 50 entradas).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/optOut/dictionary.ts \
        supabase/functions/_shared/optOut/dictionary.test.ts
git commit -m "feat(opt-out): dicionário versionado de pedido de parar (3 níveis, 50+ frases)

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>" -- \
  supabase/functions/_shared/optOut/dictionary.ts \
  supabase/functions/_shared/optOut/dictionary.test.ts
```

---

### Task 2: Remoção do rodapé do DizPara

**Files:**
- Create: `supabase/functions/_shared/optOut/strip-dizpara-footer.ts`
- Create: `supabase/functions/_shared/optOut/strip-dizpara-footer.test.ts`

**Interfaces:**
- Consumes: nada.
- Produces: `export function stripDizparaFooter(raw: string): string`

- [ ] **Step 1: Testes** (ver seção 10, "Casos do strip").

- [ ] **Step 2: Rodar, confirmar RED**

- [ ] **Step 3: Implementar** (lista fechada de padrões regex, cobre WhatsApp e e-mail).

- [ ] **Step 4: Rodar, confirmar GREEN**

- [ ] **Step 5: Commit**

```bash
git commit -m "feat(opt-out): remove rodapé do DizPara antes do detector (lição 27/09)

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>" -- \
  supabase/functions/_shared/optOut/strip-dizpara-footer.ts \
  supabase/functions/_shared/optOut/strip-dizpara-footer.test.ts
```

---

### Task 3: Detector novo (3 níveis, palavra inteira)

**Files:**
- Create: `supabase/functions/_shared/optOut/detect.ts`
- Create: `supabase/functions/_shared/optOut/detect.test.ts`

**Interfaces:**
- Consumes: Task 1 (`DICTIONARY`), Task 2 (`stripDizparaFooter`).
- Produces:
  ```ts
  export interface OptOutSignal {
    level: OptOutLevel
    category: OptOutCategory
    phrase: string
    excerpt: string
  }
  export function detectOptOutSignal(raw: string): OptOutSignal | null
  export function normalize(text: string): string
  ```

- [ ] **Step 1: Testes de normalização e dos 3 níveis + precedência + excerpt** (ver seção 10, "Casos do detect").

- [ ] **Step 2: Rodar, confirmar RED**

- [ ] **Step 3: Implementar** (passada única sobre o dicionário, retorna o `level` de maior prioridade; usa `\b` para `exact-word` e `.includes()` para `substring`).

- [ ] **Step 4: Rodar, confirmar GREEN**

- [ ] **Step 5: Commit**

```bash
git commit -m "feat(opt-out): detector novo com 3 níveis e palavra inteira (fim do bug Erica)

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>" -- \
  supabase/functions/_shared/optOut/detect.ts \
  supabase/functions/_shared/optOut/detect.test.ts
```

---

### Task 4: Regressão com casos reais

**Files:**
- Create: `supabase/functions/_shared/optOut/regression-reais.test.ts`

**Interfaces:**
- Consumes: Task 3.
- Produces: suíte de regressão com as mensagens que pausaram os 11 leads de 05/10 (começando pelo caso Erica).

- [ ] **Step 1: Testes com mensagens reais do banco** (ver seção 10).

- [ ] **Step 2: Rodar, confirmar GREEN**

- [ ] **Step 3: Commit**

```bash
git commit -m "test(opt-out): regressão com casos reais que causaram falso positivo em 05/10

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>" -- \
  supabase/functions/_shared/optOut/regression-reais.test.ts
```

---

### Task 5: Integração nos 2 webhooks de WhatsApp

**Files:**
- Modify: `supabase/functions/whatsapp-webhook/index.ts` (trecho ~454-494)
- Modify: `supabase/functions/meta-whatsapp-webhook/index.ts` (trecho ~388-420)
- Modify: `supabase/functions/_shared/optOutDetection.ts` (vira wrapper: `export { detectOptOutSignal } from './optOut/detect.ts'`)
- Create: `supabase/functions/whatsapp-webhook/opt-out-integration.test.ts`

**Interfaces:**
- Consumes: Task 3.
- Produces: nos 2 webhooks, 3 ramos distintos conforme `signal.level`:
  - `optout` → fluxo que o regex exato já aciona (grava `unsubscribed_whatsapp=true`, nota em `leads.notes`, notificação 🚫)
  - `pause` → grava `contact_pause_at`/`contact_pause_reason`, notificação ⏸️ com corpo informativo (palavra + trecho)
  - `flag` → grava `contact_flag_at`/`contact_flag_reason`, notificação simples

- [ ] **Step 1: Teste de integração** (fake supabase, verifica os 3 ramos chamando `.from('leads').update(...)` com o payload certo e `.from('notifications').insert(...)` com `metadata.detected_phrase` e `metadata.message_excerpt`).

- [ ] **Step 2: Rodar, confirmar RED**

- [ ] **Step 3: Alterar `_shared/optOutDetection.ts` para wrapper compat**

- [ ] **Step 4: Alterar o trecho do `whatsapp-webhook/index.ts`** (switch sobre `signal.level`; remover a lógica antiga de `confidence='alta'` e `'media'`)

- [ ] **Step 5: Mesma alteração em `meta-whatsapp-webhook/index.ts`**

- [ ] **Step 6: Rodar, confirmar GREEN**

- [ ] **Step 7: Commit**

```bash
git commit -m "feat(opt-out): integra detector novo nos 2 webhooks de WhatsApp (3 níveis, notificação informativa)

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>" -- \
  supabase/functions/whatsapp-webhook/index.ts \
  supabase/functions/meta-whatsapp-webhook/index.ts \
  supabase/functions/_shared/optOutDetection.ts \
  supabase/functions/whatsapp-webhook/opt-out-integration.test.ts
```

---

### Task 6: Detector em resposta de e-mail

**Files:**
- Modify: `supabase/functions/track/index.ts` (OU criar `email-inbound-webhook/index.ts` se a spike na implementação mostrar que não há handler de reply ainda)

**Interfaces:**
- Consumes: Task 3.
- Produces: mesmo detector roda em respostas de e-mail inbound ANTES de qualquer automação de resposta.

- [ ] **Step 1: Spike (10 min)**: `grep -rn "inbound.*email\|email.*inbound\|email-reply\|handleEmailReply" supabase/functions/ --include="*.ts"`
  - Se existir handler, modificar
  - Se não, DOCUMENTAR na implementação da tarefa 6 que ela criou `email-inbound-webhook/index.ts` só com detecção (sem automação de resposta — fora de escopo)

- [ ] **Step 2: Teste** (fake supabase, verifica que opt-out via e-mail grava `unsubscribed_email`)

- [ ] **Step 3: Rodar, confirmar RED**

- [ ] **Step 4: Implementar**

- [ ] **Step 5: Rodar, confirmar GREEN**

- [ ] **Step 6: Commit**

```bash
git commit -m "feat(opt-out): detector roda em respostas de e-mail inbound

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>" -- \
  supabase/functions/track/index.ts   # ou supabase/functions/email-inbound-webhook/*
```

---

### Task 7: Selo no card do Kanban

**Files:**
- Create: `src/features/pipeline/components/LeadCardBadges.tsx`
- Create: `src/features/pipeline/components/LeadCardBadges.test.tsx`
- Modify: `src/features/pipeline/components/LeadCardParts.tsx`
- Modify: `src/features/pipeline/components/KanbanColumn.tsx` (SELECT: adicionar `contact_pause_at`)

**Interfaces:**
- Consumes: colunas do banco `unsubscribed_whatsapp`, `unsubscribed_email`, `contact_pause_at` (já existem).
- Produces: componente `LeadCardBadges` com 🚫 (prioridade) ou ⏸️, tooltip explicativo.

- [ ] **Step 1: Testes** (prioridade de 🚫 sobre ⏸️; renderiza nada se lead limpo; tooltip no `title`)

- [ ] **Step 2: Rodar, confirmar RED**

- [ ] **Step 3: Implementar componente**

- [ ] **Step 4: Rodar, confirmar GREEN**

- [ ] **Step 5: Integrar em `LeadCardParts.tsx`** (importar e renderizar junto dos ícones de contato)

- [ ] **Step 6: Adicionar `contact_pause_at` ao SELECT da linha 45 de `KanbanColumn.tsx`**

- [ ] **Step 7: Vitest completo**

- [ ] **Step 8: Commit**

```bash
git commit -m "feat(pipeline): selo 🚫/⏸️ no card do Kanban para descadastrado/pausado

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>" -- \
  src/features/pipeline/components/LeadCardBadges.tsx \
  src/features/pipeline/components/LeadCardBadges.test.tsx \
  src/features/pipeline/components/LeadCardParts.tsx \
  src/features/pipeline/components/KanbanColumn.tsx
```

---

### Task 8: Migration 602 — tabela de preferências

**Files:**
- Create: `supabase/migrations/602_user_notification_preferences.sql`
- Create: `supabase/tests/notification_preferences_security_test.sql`

**Interfaces:**
- Consumes: nada.
- Produces: tabela com RLS, policies do portão de pagamento, função `get_notification_preferences(user_id)` que devolve defaults se não há linha.

- [ ] **Step 1: Teste SQL** (`BEGIN;…ROLLBACK;` que confirma que user A não lê prefs de user B; portão de pagamento barra INSERT quando org `canceled`; `has_function_privilege` nas 4 roles)

- [ ] **Step 2: Migration** (schema completo da seção 10, defaults LGPD seguros, trigger de `updated_at`)

- [ ] **Step 3: Dry-run `BEGIN;…ROLLBACK;` via `sql_run.py`**

- [ ] **Step 4: Commit (NÃO aplicar ainda — só na Task 14)**

```bash
git commit -m "feat(migrations): 602 user_notification_preferences (defaults LGPD-friendly)

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>" -- \
  supabase/migrations/602_user_notification_preferences.sql \
  supabase/tests/notification_preferences_security_test.sql
```

---

### Task 9: Tela `/configuracoes/notificacoes`

**Files:**
- Create: `src/features/settings/NotificationPreferences.tsx`
- Create: `src/features/settings/NotificationPreferences.test.tsx`
- Modify: `src/features/settings/Settings.tsx` (link para a tela)
- Modify: `src/app/App.tsx` (rota `/configuracoes/notificacoes`)

**Interfaces:**
- Consumes: Task 8 (`user_notification_preferences`, `get_notification_preferences`).
- Produces: tela com toggles agrupados por categoria + select de hora + botão Salvar.

- [ ] **Step 1: Testes** (defaults LGPD; marketing desligado; aviso quando desligar alertas de leads; botão Salvar só habilita após mudança)

- [ ] **Step 2: Rodar, confirmar RED**

- [ ] **Step 3: Implementar**

- [ ] **Step 4: Rodar, confirmar GREEN**

- [ ] **Step 5: Commit**

```bash
git commit -m "feat(settings): tela de Preferências de notificação (defaults LGPD-friendly)

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>" -- \
  src/features/settings/NotificationPreferences.tsx \
  src/features/settings/NotificationPreferences.test.tsx \
  src/features/settings/Settings.tsx \
  src/app/App.tsx
```

---

### Task 10: Toast em tempo real (categoria `leads`)

**Files:**
- Create: `src/features/notifications/components/LiveToastListener.tsx`
- Create: `src/features/notifications/components/LiveToastListener.test.tsx`
- Modify: `src/app/layout/AppLayout.tsx` (montar o `<LiveToastListener />` dentro de `OrgProvider`)

**Interfaces:**
- Consumes: Realtime do Supabase na tabela `notifications`, preferência `toast_lead_alerts` do user.
- Produces: toast via `sonner` quando chega notificação categoria `leads` e a preferência está ligada.

- [ ] **Step 1: Testes** (fake Realtime; preferência off não dispara; cross-org não dispara)

- [ ] **Step 2: Rodar, confirmar RED**

- [ ] **Step 3: Implementar**

- [ ] **Step 4: Rodar, confirmar GREEN**

- [ ] **Step 5: Montar o listener em `AppLayout.tsx`** (único local global, dentro de providers)

- [ ] **Step 6: Commit**

```bash
git commit -m "feat(notifications): toast em tempo real para alertas de leads

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>" -- \
  src/features/notifications/components/LiveToastListener.tsx \
  src/features/notifications/components/LiveToastListener.test.tsx \
  src/app/layout/AppLayout.tsx
```

---

### Task 11: `send-leads-digest` + migration 603 (cron)

**Files:**
- Create: `supabase/functions/send-leads-digest/index.ts`
- Create: `supabase/functions/send-leads-digest/index.test.ts`
- Create: `supabase/functions/send-leads-digest/security.test.ts`
- Create: `supabase/functions/_shared/leads-digest-collect.ts` (lógica pura)
- Create: `supabase/functions/_shared/leads-digest-collect.test.ts`
- Modify: `supabase/functions/_shared/transactional-templates.ts` (template `leads_daily_digest`)
- Modify: `supabase/functions/send-transactional-email/index.ts` (union, whitelist, switch)
- Create: `supabase/migrations/603_cron_leads_daily_digest.sql`

**Interfaces:**
- Consumes: Task 8 (`get_notification_preferences`), tabelas `notifications`, `leads`, `check_subscription_active`.
- Produces: `collectLeadsDigest(supabase, {orgId, userId, since, until})` pura; handler que lê prefs, filtra, envia.

- [ ] **Step 1: Testes de SEGURANÇA (vêm primeiro — mais críticos)**:
  - CROSS-ORG: org A nunca vê lead de org B
  - PREFERÊNCIA DESLIGADA: respeita leitura mais recente, não envia
  - ORG CANCELADA: não envia (coerente com portão de pagamento)
  - ZERO FLOOD: 0 eventos no dia = 0 e-mail
  - RATE LIMIT 24h: 2 chamadas no dia = 1 envio
  - FALHA FECHADA: erro na leitura das prefs = não envia + log em `platform_error_log`

- [ ] **Step 2: Rodar, confirmar RED**

- [ ] **Step 3: Implementar `_shared/leads-digest-collect.ts`** (lógica pura; sem rede; só compõe payload)

- [ ] **Step 4: Implementar `send-leads-digest/index.ts`** (lê prefs, respeita horário escolhido pela org, grava `leads_digest_last_sent_at`, chama `send-transactional-email`)

- [ ] **Step 5: Template `leads_daily_digest`** no `transactional-templates.ts`:
  - `wrap()` existente, paleta DizPara
  - Topo com logo, "Resumo de dd/mm/aaaa" em BRT, nome do usuário
  - Cartão destaque: "N leads pediram pra parar hoje"
  - 1 card por lead: ícone do canal, nome, trecho de 100 chars, tag com palavra detectada, botão "Revisar no app"
  - Rodapé: link para `/configuracoes/notificacoes`, unsubscribe de 1 clique

- [ ] **Step 6: Prova visual** (render em arquivo HTML local, abrir no browser, conferir claro/escuro + mobile + Gmail)

- [ ] **Step 7: Migration 603** (cron horário que dispara a função; a função escolhe quem está na hora preferida da org)

- [ ] **Step 8: Rodar testes, confirmar GREEN**

- [ ] **Step 9: Commit**

```bash
git commit -m "feat(digest): resumo diário de leads que pediram pra parar (opt-in, cross-org safe)

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>" -- \
  supabase/functions/send-leads-digest/ \
  supabase/functions/_shared/leads-digest-collect.ts \
  supabase/functions/_shared/leads-digest-collect.test.ts \
  supabase/functions/_shared/transactional-templates.ts \
  supabase/functions/send-transactional-email/index.ts \
  supabase/migrations/603_cron_leads_daily_digest.sql
```

---

### Task 12: Verificação completa

- [ ] `cd supabase/functions && deno test --allow-all --no-check` → PASS
- [ ] `npx vitest run` → 75+ arquivos, todos PASS
- [ ] `pnpm build` → exit 0, 0 erros TS
- [ ] `npx eslint <arquivos tocados>` → 0 erros

Não há commit nesta tarefa; é um gate.

---

### Task 13: Textos legais da 2026-10d-accept

**Files:**
- Modify: `src/features/legal/Termos.tsx`
- Modify: `src/features/legal/Privacidade.tsx`
- Modify: `src/features/legal/LGPD.tsx`
- Modify: `src/features/legal/Ajuda.tsx`
- Modify: `src/shared/lib/termsVersion.ts` (`TERMS_VERSION`, `TERMS_PUBLISHED_AT`, `TERMS_CHANGES`)
- Modify: `src/shared/lib/termsVersion.test.ts` (`PUBLISHED_VERSIONS`)
- Modify: `src/shared/components/TermsGate.test.tsx` (lista "O que mudou")
- Modify: `supabase/tests/terms_acceptance_monotonic_test.sql`
- Modify: `CLAUDE.md`

**Interfaces:**
- Consumes: nada.
- Produces: versão `10d` com 2 frases novas (detecção automática em 3 níveis, resumo diário como transacional opt-in).

- [ ] **Step 1: Frases novas em Termos, Política, Ajuda, LGPD + `TERMS_CHANGES`**

- [ ] **Step 2: Rodar `vitest run src/shared/lib/termsVersion.test.ts` → confirma RED (teste pede 10d, código ainda tem 10c)**

- [ ] **Step 3: Alterar `TERMS_VERSION`, `TERMS_PUBLISHED_AT`, adicionar `PUBLISHED_VERSIONS`**

- [ ] **Step 4: Vitest completo → GREEN**

- [ ] **Step 5: Fato-checar cada frase nova contra o código antes de publicar** (igual às rodadas 10b/10c; não escrever o que o código não faz)

- [ ] **Step 6: Dry-run SQL** com os cenários da 10d (versão forjada ainda recusada, S1..S6 continuam PASS)

- [ ] **Step 7: Commit**

```bash
git commit -m "feat(termos): publica 2026-10d-accept — detecção em 3 níveis e resumo diário de leads

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>" -- \
  src/features/legal/Termos.tsx \
  src/features/legal/Privacidade.tsx \
  src/features/legal/LGPD.tsx \
  src/features/legal/Ajuda.tsx \
  src/shared/lib/termsVersion.ts \
  src/shared/lib/termsVersion.test.ts \
  src/shared/components/TermsGate.test.tsx \
  supabase/tests/terms_acceptance_monotonic_test.sql \
  CLAUDE.md
```

---

### Task 14: Dry-run + apply das migrations 602 e 603

- [ ] Dry-run `BEGIN;…ROLLBACK;` 602 (RLS, policies, portão de pagamento, `has_function_privilege` das 4 roles em `get_notification_preferences`)
- [ ] Mesmo para 603 (confirmar `cron.job` com exatamente 1 entrada do novo nome; se renomear algo, usar `jobid` para unschedule — nunca `cron.unschedule('nome')`)
- [ ] Apply em produção com verificação dentro da transação
- [ ] Verificação `has_function_privilege` ao vivo (anon=false, authenticated=false, service_role=true)

---

### Task 15: Deploy das Edge Functions

- [ ] `py -3 deploy_billing.py baseline`
- [ ] `plan T` (verificar quais arquivos vão subir — todos os novos + modificados do backend)
- [ ] `apply T`: whatsapp-webhook, meta-whatsapp-webhook, track (ou email-inbound-webhook), send-leads-digest, send-transactional-email, `_shared/optOut/*`, `_shared/transactional-templates.ts`, `_shared/leads-digest-collect.ts`
- [ ] Boot-health vs baseline: 0 regressão (nenhum 5xx novo)

---

### Task 16: Deploy do front (versão 10d)

- [ ] Atualizar `NEEDLE = "2026-10d-accept"` em `deploy_front.py`
- [ ] `py -3 deploy_front.py`
- [ ] Verificação por literal nos chunks publicados:
  - `"2026-10d-accept"` no `index-*.js`
  - `"detecção automática em três níveis"` (frase nova dos Termos)
  - `"Preferências de notificação"` (nova tela)
  - `"Resumo diário de leads"` (frase do digest)
- [ ] `curl -sI https://dizpara.com/` → `no-store` na raiz

---

### Task 17: Prova ao vivo

- [ ] E2E Playwright: `terms-gate-layout.spec.ts` + `auth.setup.ts` (3 viewports) → 4/4
- [ ] Atualizar `live_terms_proof.cjs`: `CURRENT = '2026-10c-accept'` já virou vigente, nova é `'2026-10d-accept'`; aba antiga regrava `'10c'`
- [ ] Rodar o roteiro → **13/13 PASS**
- [ ] Enviar inbound de teste pela Evolution:
  - `"ordem de chegada"` → NÃO pausa (confere com SELECT em `leads.contact_pause_at`)
  - `"basta"` → só `contact_flag_at`, selo ⏸️ laranja no card
  - `"me descadastra"` → 🚫, nota em `leads.notes`, notificação com palavra+trecho
  - `"quero reclamar no procon"` → 🚫 por `ameaca_legal`
- [ ] Toast aparece em tempo real na tela aberta
- [ ] Preferências salvam no banco; defaults respeitados em user novo
- [ ] Testar o digest: INSERT manual em `notifications` + ajustar `digest_hour_brt` para a hora atual + chamar `send-leads-digest` → 1 e-mail (destinatário de teste); INSERT 0 → nenhum e-mail

---

### Task 18: Memória de handoff + CLAUDE.md

- [ ] Atualizar `project_terms_update_handoff_2026_10_05.md`: 10d NO AR, com link para a spec e para este plano
- [ ] Atualizar `MEMORY.md` (índice): linha nova
- [ ] Acrescentar lição em `CLAUDE.md`:
  - "Detector de substring é vilão: palavra isolada tem que ser `exact-word` (`\b`), senão `chega` casa `chegada`"
  - "E-mail de resumo cross-org exige teste automatizado dedicado: a ergonomia de passar `orgId` como filtro em cada SELECT não é suficiente"

- [ ] Commit da memória (fora do repo) + CLAUDE.md:

```bash
git commit -m "docs(claude): lições do bug Erica + segurança cross-org em digest de leads

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>" -- CLAUDE.md
```

---

## 10. Anexos de corpo detalhado (para o executor copiar)

### 10.1 Dicionário fechado — `supabase/functions/_shared/optOut/dictionary.ts`

```ts
// Dicionário versionado + testado de frases que indicam pedido de parar.
// Trocar palavras exige PR (não config por org) para dar rastro e teste.
// Lição 2026-10-05: `text.includes('chega')` casava 'chegada' — entradas curtas são sempre exact-word.

export type OptOutLevel = 'optout' | 'pause' | 'flag'
export type OptOutMatchKind = 'exact-word' | 'substring'
export type OptOutCategory =
  | 'pedido_direto' | 'ameaca_legal' | 'bloqueio_anunciado'
  | 'acusacao_spam' | 'sem_interesse' | 'irritacao'

export interface DictionaryEntry {
  phrase: string
  kind: OptOutMatchKind
  level: OptOutLevel
  category: OptOutCategory
}

export const DICTIONARY: readonly DictionaryEntry[] = [
  // OPTOUT — 1 palavra: exact-word obrigatório
  { phrase: 'parar',        kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'pare',         kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'stop',         kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'sair',         kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'remover',      kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'cancelar',     kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'descadastrar', kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'descadastre',  kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  { phrase: 'unsubscribe',  kind: 'exact-word', level: 'optout', category: 'pedido_direto' },
  // OPTOUT — frases
  { phrase: 'nao quero mais',           kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'nao quero receber',        kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'nao quero mais mensagens', kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me descadastra',           kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me descadastrem',          kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me remova',                kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me retira',                kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'me tira dessa lista',      kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'sair da lista',            kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'cancelar inscricao',       kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'cancela ai',               kind: 'substring', level: 'optout', category: 'pedido_direto' },
  { phrase: 'descadastra ai',           kind: 'substring', level: 'optout', category: 'pedido_direto' },
  // OPTOUT — ameaça legal (subiu de pause para optout)
  { phrase: 'procon',                   kind: 'exact-word', level: 'optout', category: 'ameaca_legal' },
  { phrase: 'advogado',                 kind: 'exact-word', level: 'optout', category: 'ameaca_legal' },
  { phrase: 'anatel',                   kind: 'exact-word', level: 'optout', category: 'ameaca_legal' },
  { phrase: 'lgpd',                     kind: 'exact-word', level: 'optout', category: 'ameaca_legal' },
  { phrase: 'vou denunciar',            kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  { phrase: 'vou processar',            kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  { phrase: 'vou te processar',         kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  { phrase: 'direito do consumidor',    kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  { phrase: 'orgao de defesa',          kind: 'substring',  level: 'optout', category: 'ameaca_legal' },
  // PAUSE — frases inequívocas no meio
  { phrase: 'para de me mandar',        kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'para de me enviar',        kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'ja falei que nao',         kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'ja disse que nao',         kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'nao insista',              kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'nao insiste',              kind: 'substring', level: 'pause', category: 'pedido_direto' },
  { phrase: 'me deixa em paz',          kind: 'substring', level: 'pause', category: 'irritacao' },
  // PAUSE — bloqueio anunciado
  { phrase: 'vou bloquear',             kind: 'substring', level: 'pause', category: 'bloqueio_anunciado' },
  { phrase: 'bloquear seu numero',      kind: 'substring', level: 'pause', category: 'bloqueio_anunciado' },
  { phrase: 'vou marcar como spam',     kind: 'substring', level: 'pause', category: 'bloqueio_anunciado' },
  { phrase: 'vou reportar',             kind: 'substring', level: 'pause', category: 'bloqueio_anunciado' },
  { phrase: 'denunciar numero',         kind: 'substring', level: 'pause', category: 'bloqueio_anunciado' },
  // FLAG — ambíguos
  { phrase: 'basta',                    kind: 'exact-word', level: 'flag', category: 'irritacao' },
  { phrase: 'chega',                    kind: 'exact-word', level: 'flag', category: 'irritacao' },
  { phrase: 'cansei',                   kind: 'exact-word', level: 'flag', category: 'irritacao' },
  { phrase: 'nao enche',                kind: 'substring',  level: 'flag', category: 'irritacao' },
  { phrase: 'para de encher',           kind: 'substring',  level: 'flag', category: 'irritacao' },
  { phrase: 'nao tenho interesse',      kind: 'substring',  level: 'flag', category: 'sem_interesse' },
  { phrase: 'sem interesse',            kind: 'substring',  level: 'flag', category: 'sem_interesse' },
  { phrase: 'nao me interessa',         kind: 'substring',  level: 'flag', category: 'sem_interesse' },
  { phrase: 'nao preciso',              kind: 'substring',  level: 'flag', category: 'sem_interesse' },
  { phrase: 'agradeco mas nao',         kind: 'substring',  level: 'flag', category: 'sem_interesse' },
  { phrase: 'obrigado mas nao',         kind: 'substring',  level: 'flag', category: 'sem_interesse' },
  // FLAG — acusação de spam
  { phrase: 'propaganda',               kind: 'exact-word', level: 'flag', category: 'acusacao_spam' },
  { phrase: 'nao autorizei',            kind: 'substring',  level: 'flag', category: 'acusacao_spam' },
  { phrase: 'quem te deu meu contato',  kind: 'substring',  level: 'flag', category: 'acusacao_spam' },
  { phrase: 'de onde tirou meu numero', kind: 'substring',  level: 'flag', category: 'acusacao_spam' },
]
```

### 10.2 Testes de dicionário

Ver "Task 1 → Step 1" acima (replicado aqui no plano original — invariantes, size, exact-word em curtas, LGPD).

### 10.3 Testes do strip

Ver "Task 2 → Step 1" (padrões conhecidos, variantes, email, mensagem sem rodapé devolve igual).

### 10.4 Testes do detector

Ver "Task 3 → Steps 1–5" (normalização, caso Erica, caso 27/09, substrings seguros, 3 níveis, precedência, excerpt crua).

### 10.5 Testes de regressão

Ver "Task 4 → Step 1" (mensagens reais do banco em 05/10 e 27/09).

### 10.6 Testes de segurança do digest

Ver "Task 11 → Step 1" (cross-org, pref desligada, canceled, zero flood, rate limit, falha fechada).

### 10.7 Migration 602

Ver seção "4.1" da spec.

---

## Final Review Focus

- Nenhum vazamento cross-org em `send-leads-digest` sob qualquer condição.
- `pode_contatar()` continua intacto, portanto nenhum `send-*` muda comportamento.
- `OPT_OUT` regex de `whatsapp-webhook/index.ts` sumiu e virou entrada do dicionário (fonte única).
- 13/13 na prova do modal (`live_terms_proof.cjs`).
- Templates renderizados em claro e escuro; nenhum CSS avançado que o Gmail/Outlook cortem.
- `TERMS_PUBLISHED_AT` e as datas em cada tela legal mudaram no mesmo commit.
