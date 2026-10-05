# Fase C — resumo da org antes da exclusão + reconciliação de assinatura com o Stripe

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (inline, TDD, ledger). Steps use checkbox syntax.

**Goal:** (1) A exclusão de conta de uma org suspensa MANUALMENTE por abuso deixa de apagar a evidência sem rastro. (2) Quando um webhook do Stripe se perde, o banco volta a refletir o Stripe — sem nunca liberar acesso por engano.

**Architecture:** (1) Migration 594: tabela de plataforma `org_deletion_snapshots` + helper `_snapshot_org_before_deletion` chamado por `delete_operator_account` (injetado na definição VIVA, na mesma transação do `DELETE`). (2) `_shared/subscription-reconcile.ts` (decisão pura, testada) + Edge Function `reconcile-subscriptions` (cron de 30 min, token interno) que, em caso de divergência, REENVIA ao `stripe-webhook` um evento sintético ASSINADO — o handler existente re-busca o estado atual no Stripe, então toda a lógica (plano, carência, rebaixamento, e-mails, deduplicação) é reaproveitada sem tocar no webhook.

**Spec:** `docs/superpowers/specs/2026-10-04-inadimplencia-ciclo-congelado-design.md` (seção G, item 5).

## Decisões (rulings)

| Item | Decisão | Por quê |
|---|---|---|
| Resumo só em suspensão manual | `suspended_at IS NOT NULL AND suspended_by IS NOT NULL` | Minimização de dados (LGPD): exclusão normal não retém nada; só retém quem foi suspenso por abuso (exercício regular de direitos, art. 16 II/IV). |
| Retenção | `retain_until = now() + 5 anos` + cron mensal de purga | Prazo é decisão jurídica (sugestão: prescrição civil); a purga automática evita reter para sempre. Ajustável. |
| Falha ao gravar o resumo | NÃO bloqueia a exclusão | Honrar o pedido do titular vem antes; falha vira `WARNING` + linha em `platform_error_log`. |
| Reconciliar só no sentido SEGURO | Banco "pago" (`active`/`trialing`) × Stripe diz outra coisa → alinha ao Stripe (bloqueia). Banco "bloqueado" × Stripe `active` → **NÃO libera**, só alerta | Os handlers de reembolso (`unpaid`) e disputa (`past_due`) bloqueiam de propósito com a assinatura ainda `active` no Stripe, sem marcador: liberar por "Stripe ativo" reativaria quem foi reembolsado ou abriu chargeback. |
| `check_subscription_active` | NÃO muda | Bloquear cliente pagante porque o Stripe está fora do ar é pior que o gap; o reconciliador corrige o estado e o portão existente faz o resto. |
| Limiar | 24 h após `current_period_end` (spec dizia 72 h) | O reenvio é idempotente (o handler re-busca o Stripe), então agir cedo é seguro; 24 h reduz o tempo de acesso indevido. |
| Evento sintético | Assinado com `STRIPE_WEBHOOK_SECRET` (mesmo container), id `evt_reconcile_*` | Zero mudança no handler de dinheiro; mesma técnica já validada à mão em 2026-10-04. |

## Global Constraints
- Comentários em português explicando o porquê; nada de segredo no código/log.
- Migration: dry-run `BEGIN/ROLLBACK` em produção ANTES de aplicar; `REVOKE` nomeando `PUBLIC, anon, authenticated` e conferido com `has_function_privilege`.
- Ordem de deploy: função + `_shared` → migration (que agenda o cron).
- Commits com pathspec explícito; `Co-Authored-By: Claude Sonnet 5.5`.

## Review Focus
1. Reconciliador NUNCA aumenta acesso (casos: reembolso, disputa, `canceling`, sentinelas `admin_*`).
2. Evento sintético aceito pelo `constructEventAsync` real e deduplicado (`evt_reconcile_*` único por execução).
3. Stripe fora do ar / erro de API → nada muda (falha segura), erro registrado.
4. Snapshot atômico com o `DELETE`; nenhum e-mail/dado além do mínimo; leitura só por admin de plataforma.

---

### Task 1 — Migration 594: resumo da org antes da exclusão
- [ ] Escrever `594_org_deletion_snapshot.sql` (tabela + RLS + helper + injeção em `delete_operator_account` + cron de purga + verificação).
- [ ] Dry-run em transação com `SET LOCAL ROLE authenticated`: (a) suspensão manual → resumo + linha no log; (b) sem suspensão → nada; (c) suspensão automática (`suspended_by` nulo) → nada; (d) não-admin não lê a tabela; (e) grants fechados.
- [ ] Aplicar, conferir estado, commit.

### Task 2 — `_shared/subscription-reconcile.ts` (TDD)
- [ ] Testes (vermelho): `planReconciliation` (iguais → nada; banco ativo × Stripe past_due/unpaid/paused/incomplete → `replay_updated`; banco ativo × Stripe canceled/ausente → `replay_deleted`; banco ativo × Stripe ativo com período novo → `replay_updated`; banco bloqueado × Stripe ativo → `alert_only`; `canceling` e sentinelas nunca entram; datas iguais com ruído de ms) e `signStripeEvent` verificado pelo `constructEventAsync` real do Stripe.
- [ ] Implementar o mínimo; verde.

### Task 3 — Edge Function `reconcile-subscriptions`
- [ ] Candidatos: `sub_%`, `trialing/active` com `current_period_end < now()-24h` OU bloqueados (`past_due/unpaid`) para o alerta; ignora `canceling`; debounce 10 min (`updated_at`); teto 50/execução.
- [ ] Token interno em tempo constante; Stripe pinado `2024-11-20.acacia`; erro de API → registra e segue; reenvio ao webhook; alerta deduplicado em 24 h.
- [ ] `deno check` + suíte.

### Task 4 — Migration 595 (cron) + deploy + prova
- [ ] `595_reconcile_subscriptions_cron.sql` (função `trigger_reconcile_subscriptions` via Vault + job `reconcile-subscriptions` `*/30`, por jobid).
- [ ] Deploy função+_shared → dry-run → aplicar → conferir 1 job; execução manual contra produção (a Josiane está sincronizada com o Stripe → nada a reenviar) e prova do reenvio sintético em ambiente controlado.

### Task 5 — Revisão independente, docs, memória, push
