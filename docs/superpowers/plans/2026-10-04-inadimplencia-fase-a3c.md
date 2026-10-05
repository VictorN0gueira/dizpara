# Inadimplência — Fase A3c (gate único no frontend, rota /conta, aviso ao cliente) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fechar as lacunas que as revisões da Fase A3 deixaram abertas e que podem prejudicar o cliente ou a conformidade, sem tocar em caminhos quentes de envio.

**Architecture:** O frontend passa a obedecer o veredito do banco (`check_subscription_active`) SOMADO à regra local (bloqueia se qualquer um bloquear; falha da consulta = comportamento de hoje). A rota `/conta` (exportar/apagar dados) fica isenta dos dois gates (`needsPlan`/`isOverdue` e `SuspendedScreen`), reaproveitando componentes extraídos de `Settings.tsx`. O e-mail de bloqueio e a faixa de `/billing` passam a dizer o que fica indisponível. O guarda de pagamento entra também no `run-whatsapp-groups-sync`.

**Tech Stack:** React 18 + Vite + TypeScript, Vitest + Testing Library, Playwright (e2e de produção), Deno (Edge Functions), Supabase self-hosted.

**Spec:** `docs/superpowers/specs/2026-10-04-inadimplencia-ciclo-congelado-design.md` (seção G e status da 2ª camada).

## Decisões (tomadas com o dono: "faça como achar melhor, de forma segura")

| Item | Decisão | Por quê |
|---|---|---|
| Rota de conta/LGPD pro inadimplente | **FAZER** (`/conta`) | Obrigação legal e o servidor já permite; só a tela impede. |
| Formulário público 503 | **MANTER** + avisar o cliente (e-mail + faixa) | Reverter contraria a regra "sem exceção"; o dano real é o cliente não saber por que perde leads. |
| Gate do `OrgContext` | **FAZER** (união com o banco) | Fecha a janela "salvo sem salvar" e o trial de admin expirado; só bloqueia onde o servidor já bloqueia. |
| `run-whatsapp-groups-sync` | **FAZER** | ~15 linhas, risco nulo, consistência. |
| `auto-resume-campaigns` | **NÃO FAZER** | Hoje a campanha barrada é reagendada +5 min e sai da janela de 20 vagas/tick; "pular" sem reagendar a deixaria vencida para sempre e **tomaria vagas de quem paga**. Ganho (~288 chamadas/dia/campanha, sem custo) não paga o risco. Correção certa é em `get_due_campaign_batches_fair` — fica para quando houver escala. |
| Cota semanal de IA / `claim_*_volume_slot` | **NÃO FAZER agora (risco aceito, documentado)** | Exposição máxima: ≤3 dias de carência atravessando uma segunda-feira (Starter = 100 unidades de IA, centavos) ou o dia 1º. Exigiria reescrever 4 funções por onde passa todo envio de automação. |

## Global Constraints

- Textos de UI e comentários em português; comentário explica o porquê e cita a decisão.
- Nenhuma dependência nova.
- Frontend ANTES do e-mail: o e-mail aponta para `/conta`, então a rota tem que estar no ar antes de `_shared/transactional-templates.ts` subir.
- `'ok'` do banco NUNCA libera o que a regra local bloqueia; `'suspended'` do banco é tratado pela `SuspendedScreen`, não pelo gate de plano; qualquer string desconhecida bloqueia.
- Commits: Conventional Commits em português, `git add`/`git commit -- <pathspec>` explícito, linha `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Verificação final: `pnpm build` (que roda `tsc -b`), `pnpm test` (70+ arquivos, conferir o total), `deno test` das funções tocadas, e simulação em PRODUÇÃO sem tocar em dados.

## Review Focus

1. Gate: divergência relógio do navegador × servidor (carência) e trial de admin expirado → bloqueia; RPC falha → como hoje; `'suspended'` não vira redirecionamento para `/billing`.
2. `/conta` com org suspensa/inadimplente: abre; qualquer OUTRA rota continua bloqueada; sem laço de redirect entre `/billing` e `/conta`.
3. A exclusão de conta extraída mantém a trava (digitar o nome da org + senha, só dono) e `signOut` ao concluir.
4. Duas abas/avisos: o poll de 45 s do veredito não pode causar rajada de renderizações (só atualizar estado quando o valor muda).
5. E-mail de bloqueio: texto só promete o que o sistema cumpre (API 403, formulário 503), link `/conta` válido.

---

### Task 1: Regra do gate como função pura (TDD)

**Files:**
- Create: `src/app/providers/paymentGate.ts`
- Test: `src/app/providers/__tests__/paymentGate.test.ts`

**Interfaces:**
- Produces: `derivePaymentGate(subscription, serverStatus, now, loading): PaymentGate`; `resolveGate(input): GateAction`; `ACCOUNT_ROUTE = '/conta'`.

- [ ] **Step 1: Escrever os testes (vermelho)** — `paymentGate.test.ts` com os casos: loading não bloqueia; assinatura nula → `needsPlan`; trial sem Stripe → `needsPlan`, com Stripe → livre; `active` livre; `past_due` na carência → `isInGrace`; `past_due` vencido/sem carência → `isOverdue`; `canceled/unpaid/paused/incomplete/incomplete_expired/canceling` → `isOverdue`; servidor `no_subscription` com `active` local (trial de admin expirado) → `needsPlan`; servidor `payment_overdue`/`canceled` com `active` local → `isOverdue`; servidor `payment_overdue` com `past_due` em carência pelo relógio local → `isInGrace=false`, `isOverdue=true`; servidor `ok` nunca libera o que o local bloqueia; servidor `suspended` ignorado; servidor `null` = só local; string desconhecida → `isOverdue`. `resolveGate`: `/conta` isenta com `needsPlan`, `isOverdue` e `suspended`; `/billing` isenta com `needsPlan`/`isOverdue`; `/leads` bloqueada redireciona para `/billing?welcome=true` (needsPlan) ou `/billing?overdue=true` (overdue); suspensa em outra rota → `suspended`; rota `/admin/...` não sofre gate de plano mas sofre `suspended`; barra final em `/conta/` é normalizada.
- [ ] **Step 2: Rodar e ver falhar** — `pnpm exec vitest run src/app/providers/__tests__/paymentGate.test.ts` → FAIL (módulo inexistente).
- [ ] **Step 3: Implementar** `paymentGate.ts` (regra local copiada literalmente de `OrgContext.tsx:452-483` + soma do veredito do banco + `resolveGate`).
- [ ] **Step 4: Rodar e ver passar** — mesmo comando → PASS.
- [ ] **Step 5: Commit** — `feat(billing): regra do gate de pagamento como função pura, somando o veredito do banco`.

### Task 2: Ligar o gate ao `OrgContext` e ao `AppLayout`

**Files:**
- Modify: `src/app/providers/OrgContext.tsx` (substitui o bloco `needsPlan/gracePeriodEnd/isInGrace/isOverdue`, linhas ~451-489; novo estado + efeito do veredito)
- Modify: `src/shared/components/layout/AppLayout.tsx` (usa `resolveGate`)

- [ ] **Step 1:** `OrgContext`: `const [serverPaymentStatus, setServerPaymentStatus] = useState<string | null>(null)`; efeito `[org?.id, subscription?.status, subscription?.grace_period_end, tick]` que chama `supabase.rpc('check_subscription_active', { p_org_id: org.id })` na hora e a cada 45 s, só chama `setServerPaymentStatus` quando o valor muda e ignora erro (mantém o último valor). Zerar o estado quando o usuário/org muda.
- [ ] **Step 2:** trocar o bloco local por `const gate = derivePaymentGate(subscription, serverPaymentStatus, new Date(), loading)`; `graceDaysLeft` continua calculado a partir de `gate.isInGrace`/`gate.gracePeriodEnd`.
- [ ] **Step 3:** `AppLayout`: `const action = resolveGate({ pathname: location.pathname, isAdminRoute, suspended: !!org?.suspended_at, needsPlan, isOverdue })`; `suspended` → `<SuspendedScreen/>`; `redirect` → `<Navigate/>`.
- [ ] **Step 4: Verificar** — `pnpm build` limpo; `pnpm exec vitest run` completo.
- [ ] **Step 5: Commit** — `fix(billing): a tela obedece o veredito do banco (trial de admin expirado, relógio, carência vencendo)`.

### Task 3: Extrair exportar/apagar dados de `Settings.tsx`

**Files:**
- Create: `src/features/settings/components/SettingRow.tsx`, `src/features/settings/components/AccountDataSections.tsx` (exporta `LgpdExportSection`, `DeleteAccountSection`)
- Modify: `src/features/settings/Settings.tsx` (importa os componentes; remove os estados `deleteConfirmText/deletePassword/isDeletingAccount` e `handleDeleteAccount`, que passam para `DeleteAccountSection`)
- Test: `src/features/settings/components/__tests__/AccountDataSections.test.tsx`

- [ ] **Step 1: Teste (vermelho)** — `DeleteAccountSection`: botão desabilitado até digitar exatamente o nome da org E uma senha; habilitado com os dois; `LgpdExportSection` renderiza o botão "Exportar meus dados".
- [ ] **Step 2:** mover o código **verbatim** (nenhuma mudança de comportamento) e ligar os imports.
- [ ] **Step 3:** `pnpm exec vitest run` (os testes de Settings existentes + o novo) e `pnpm build`.
- [ ] **Step 4: Commit** — `refactor(settings): extrai exportar/apagar dados para componentes reutilizáveis`.

### Task 4: Página `/conta`, isenções e links

**Files:**
- Create: `src/features/settings/AccountData.tsx`
- Modify: `src/app/App.tsx` (rota `/conta` dentro do `AppLayout`, sem `PermissionRoute`), `src/shared/components/layout/SuspendedScreen.tsx` (link "Exportar ou apagar meus dados" → `/conta`), `src/features/billing/Billing.tsx` (link na faixa de pagamento pendente e no estado sem plano)

- [ ] **Step 1:** `AccountData.tsx`: cabeçalho "Meus dados", texto explicando que mesmo com pagamento pendente ou conta suspensa o titular pode exportar e apagar os próprios dados (LGPD), `LgpdExportSection`, `DeleteAccountSection` só para `currentRole === 'owner'`, link "Voltar para Planos & Faturamento".
- [ ] **Step 2:** `SuspendedScreen` e `Billing`: links com texto literal **"Exportar ou apagar meus dados"** (string usada na verificação do chunk em produção).
- [ ] **Step 3:** `pnpm build` + `pnpm exec vitest run`.
- [ ] **Step 4: Commit** — `feat(conta): rota /conta para exportar e apagar dados mesmo com pagamento pendente ou conta suspensa`.

### Task 5: Aviso ao cliente (e-mail + faixa) com TDD

**Files:**
- Modify: `supabase/functions/_shared/transactional-templates.ts` (`paymentBlockedTemplate`), `supabase/functions/_shared/transactional-templates.test.ts`, `src/features/billing/Billing.tsx` (faixa "Pagamento pendente")

- [ ] **Step 1: Teste (vermelho)** — o HTML do e-mail de bloqueio contém "API" e "formulários públicos" e o link `/conta`; segue escapando `userName`.
- [ ] **Step 2:** acrescentar ao e-mail um parágrafo: "Enquanto o pagamento não for confirmado, o acesso fica bloqueado, as integrações pela API deixam de funcionar e os formulários públicos ficam indisponíveis (quem preencher verá uma mensagem de indisponibilidade). Você pode exportar ou apagar seus dados a qualquer momento em <link>/conta</link>."
- [ ] **Step 3:** faixa de `/billing`: uma frase "Sem o pagamento, o acesso é bloqueado e os formulários públicos e a API ficam indisponíveis."
- [ ] **Step 4:** `deno test --allow-read --allow-env --allow-net supabase/functions/_shared/transactional-templates.test.ts` e `pnpm build`.
- [ ] **Step 5: Commit** — `feat(billing): e-mail e faixa dizem o que fica indisponível sem pagamento`.

### Task 6: Guarda de pagamento no `run-whatsapp-groups-sync` (TDD)

**Files:**
- Create: `supabase/functions/_shared/org-payment-checker.ts`, `supabase/functions/_shared/org-payment-checker.test.ts`
- Modify: `supabase/functions/run-whatsapp-groups-sync/index.ts`

- [ ] **Step 1: Teste (vermelho)** — `createOrgPaymentChecker(sb)`: consulta `check_subscription_active` uma vez por org (cache), só `'ok'` libera, erro da RPC = não libera (fail-closed).
- [ ] **Step 2:** implementar o helper; no loop do sync, org fora de `ok` → carimba `groups_synced_at` (para não travar o cursor) e registra `skipped`, sem chamar a Evolution.
- [ ] **Step 3:** `deno test` do helper + `deno check` da função.
- [ ] **Step 4: Commit** — `fix(whatsapp): sincronização diária de grupos pula org sem pagamento em dia`.

### Task 7: Revisão, deploy e prova

- [ ] **Step 1:** `pnpm build`, `pnpm test` (conferir `Test Files N passed (N)`), `deno test` das funções tocadas, `deno check`.
- [ ] **Step 2:** revisão independente do diff (`security-reviewer` + `code-reviewer`), corrigir o que for real.
- [ ] **Step 3:** `git pull --rebase`, push, disparar o build do front (Easypanel), conferir nova imagem/container e, no chunk publicado, a string literal "Exportar ou apagar meus dados".
- [ ] **Step 4:** simulação em PRODUÇÃO sem tocar em dados (Playwright interceptando `get_my_org_context` e `check_subscription_active`): atraso → `/leads` redireciona e `/conta` abre; trial de admin expirado (local `active`, servidor `no_subscription`) → redireciona; RPC falhando → comportamento de hoje; org em dia → app normal. Virar spec permanente `e2e/prod/payment-gate-ui.spec.ts`.
- [ ] **Step 5:** só DEPOIS do front no ar: deploy das Edge Functions (`run-whatsapp-groups-sync`, e o `_shared/transactional-templates.ts` com os importadores) por `deploy_billing.py`, comparando md5 e o boot-health contra o baseline.
- [ ] **Step 6:** CLAUDE.md, spec e memória (inclui a decisão de NÃO mexer em `auto-resume-campaigns` e na cota de IA/volume, com os números).
- [ ] **Step 7: Commit/push final.**
