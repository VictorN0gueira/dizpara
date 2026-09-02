# Design: Auto-suspensão/reativação por inadimplência + fix de latência do realtime de suspensão

**Data:** 2026-07-18
**Status:** Aprovado, pronto para plano de implementação

## Contexto

Hoje, quando uma cobrança Stripe falha:
1. `stripe-webhook` seta `subscriptions.status = 'past_due'` e `grace_period_end = now() + 3 dias`.
2. Um cron horário (`trigger_grace_warnings`, migration 032) manda um e-mail de aviso 24h antes do grace expirar.
3. Quando `grace_period_end` expira, o frontend (`OrgContext.isOverdue`) já bloqueia o usuário (redirect pra `/billing`), e o backend (`check_subscription_active`, migration 106) já bloqueia toda ação via Edge Function. Mas a org **não** fica com `organizations.suspended_at` setado — ela continua "ativa", só "overdue".
4. `suspended_at`/`suspended_reason`/`suspended_by` só são setados hoje por ação manual de um platform admin via `admin-actions` (`suspend_org`/`unsuspend_org`), renderizando a `SuspendedScreen` (tela "Conta suspensa", sem nenhum link de volta pra `/billing` — só e-mail de contato e "Sair").

O pedido: quando a inadimplência se arrastar por dias além do grace period atual, suspender a conta automaticamente (sem trabalho manual do operador), e reverter automaticamente quando a Stripe confirmar o pagamento — sem nunca reverter uma suspensão manual feita por um admin por outro motivo (ex.: abuso).

Foi reportado também um bug de UX: ao suspender uma org manualmente, o usuário logado precisa recarregar a página ou interagir com algo pra tela de "Conta suspensa" aparecer via realtime; ao reativar, ela desaparece instantaneamente sem ação alguma. Investigação de código não achou nenhuma assimetria no handler de Realtime (`OrgContext.tsx`) nem nas policies de RLS (`organizations` usa `id = my_org_id()`, e `my_org_id()` não depende de suspensão) — a suspeita é perda ocasional de entrega do evento `postgres_changes` no Realtime self-hosted (sem replay/retry). Como não foi possível confirmar a causa raiz exata via leitura estática, a correção proposta é defensiva (polling de baixo custo como rede de segurança), não uma correção pontual de um bug localizado.

## Decisões de design

### 1. Janela de auto-suspensão: +14 dias após o fim do grace period atual

Não substitui o fluxo atual de 3 dias de grace + bloqueio "overdue" (que preserva o acesso self-service à tela `/billing` pra regularizar o próprio cartão). A suspensão automática só age depois de mais 14 dias em estado "overdue" sem resolver — ou seja, ~17 dias desde a primeira falha de cobrança. Isso dá tempo pras tentativas automáticas de cobrança da própria Stripe (smart retries) e pros e-mails de cobrança que a Stripe manda diretamente ao cliente.

### 2. Marcador de origem: `suspended_by`

- Suspensão manual (admin via painel): `suspended_by = <uuid do admin>` (comportamento atual, inalterado).
- Suspensão automática (cron de inadimplência): `suspended_by = NULL`.

Esse campo já existe (`organizations.suspended_by`) e passa a ser o discriminador: a auto-reativação só pode agir quando `suspended_by IS NULL`. Isso garante que uma suspensão manual por abuso **nunca** é revertida automaticamente só porque a assinatura Stripe voltou a ficar ativa.

### 3. Sem entrada no `admin_audit_log` para ações automáticas

`admin_audit_log.admin_id` é `NOT NULL REFERENCES auth.users(id)` — não há "ator sistema" hoje, e criar um usuário fantasma pra isso é complexidade desproporcional ao valor. A rastreabilidade fica no próprio `suspended_reason` (texto autoexplicativo, já visível em `AdminOrgDetail`/`AdminOrgs`), sem precisar tocar no schema do audit log.

### 4. Sem alteração no `stripe-webhook/index.ts`

A auto-reativação é implementada como trigger `AFTER UPDATE ON subscriptions` (dispara quando `status` transiciona para `'active'`), não como código dentro do webhook. Hoje existem 3 pontos no webhook que setam `status = 'active'` (`invoice.payment_succeeded`, `customer.subscription.updated`, `customer.subscription.resumed`) — um trigger no banco cobre os três automaticamente, sem risco de esquecer um caso e sem aumentar a complexidade já alta desse arquivo.

### 5. E-mail de reativação

Novo tipo `account_reactivated` em `send-transactional-email`, reaproveitando a mesma estrutura visual (`wrap()`) do `account_suspended` já existente — texto e accent (verde/sucesso) trocados, CTA levando pro app.

### 6. Fix de latência do realtime: polling defensivo, não uma correção pontual

Adicionar no `OrgContext.tsx` um `setInterval` leve (~45s, só quando há `org?.id` carregado) que faz um `select suspended_at, suspended_reason from organizations where id = org.id` e faz merge no estado. Isso garante convergência da tela de suspensão em no máximo ~45s mesmo se um evento de Realtime for perdido — complementa (não substitui) a subscription de Realtime existente, que continua sendo o caminho rápido no caso comum.

## Componentes a implementar

### Migration nova (`253_auto_suspend_overdue_orgs.sql` ou próximo número livre)

1. Função `auto_suspend_overdue_orgs()` — `SECURITY DEFINER`, `language plpgsql`, mesmo padrão de `trigger_grace_warnings()` (migration 032):
   - Seleciona `subscriptions` com `status = 'past_due'`, `stripe_subscription_id IS NOT NULL`, `grace_period_end IS NOT NULL`, `grace_period_end <= now() - interval '14 days'`.
   - Junta com `organizations` filtrando `suspended_at IS NULL`.
   - Exclui orgs com `platform_admins` entre seus membros (mesma query de `usersInOrg`/`adminsInOrg` do `suspendOrg()` em `admin-actions/index.ts`, portada pra SQL).
   - Para cada org elegível: `UPDATE organizations SET suspended_at = now(), suspended_reason = 'Suspensa automaticamente por inadimplência (mais de 14 dias sem pagamento desde o fim do período de tolerância)', suspended_by = NULL WHERE id = ...`.
   - Dispara `net.http_post` pra `send-transactional-email` com `type: 'account_suspended'`, mesmo padrão de secrets do Vault (`transactional_url`, `internal_function_token`) usado em `trigger_grace_warnings`.
   - Retorna `table(org_id uuid, sent boolean)` pra visibilidade via query manual.
2. Função + trigger `auto_unsuspend_on_payment_recovered()` — `AFTER UPDATE ON public.subscriptions FOR EACH ROW WHEN (NEW.status = 'active' AND OLD.status IS DISTINCT FROM NEW.status)`:
   - Busca a org via `NEW.org_id`.
   - Se `suspended_at IS NOT NULL AND suspended_by IS NULL`: `UPDATE organizations SET suspended_at = NULL, suspended_reason = NULL, suspended_by = NULL WHERE id = ...`.
   - Dispara `net.http_post` pra `send-transactional-email` com `type: 'account_reactivated'`.
3. `cron.schedule('auto-suspend-overdue-orgs', '0 * * * *', 'select public.auto_suspend_overdue_orgs();')` — idempotente (unschedule se já existir), mesmo padrão da migration 032.

### `supabase/functions/_shared/transactional-templates.ts`

Nova função `accountReactivatedTemplate(opts: { userName: string })` — mesma estrutura de `wrap()`, accent verde, heading "Conta reativada", CTA "Acessar o DizPara" → `${APP_URL}/`.

### `supabase/functions/send-transactional-email/index.ts`

- Adicionar `'account_reactivated'` ao union `EmailType` e ao array de validação.
- Importar `accountReactivatedTemplate`.
- Novo `case 'account_reactivated': rendered = accountReactivatedTemplate({ userName })`.

### `src/contexts/OrgContext.tsx`

Novo `useEffect` (dependência `[org?.id]`, ao lado do `useEffect` de Realtime existente):
```
setInterval(async () => {
  const { data } = await supabase.from('organizations')
    .select('suspended_at, suspended_reason')
    .eq('id', org.id)
    .maybeSingle()
  if (data) setOrg(prev => prev ? { ...prev, ...data } : prev)
}, 45_000)
```
Cleanup com `clearInterval` no unmount/troca de `org.id`.

## Deploy

Todas as mudanças de Edge Function (`send-transactional-email`, `_shared/transactional-templates.ts`) e a migration SQL seguem o runbook manual documentado em `Acessos/Servidor VPS.md` (SSH/SFTP + restart do container `functions`; SQL via `docker exec ... psql`). O frontend (`OrgContext.tsx`) segue via redeploy do `dizpara-front` no Easypanel (API, `autoDeploy` desligado).

## Fora de escopo (YAGNI)

- UI/indicador visual distinguindo "suspensão automática" de "manual" no painel admin — o texto de `suspended_reason` já é autoexplicativo.
- Botão de "tentar novamente" ou link pra billing dentro da `SuspendedScreen` — o e-mail de reativação automática cobre o caso de não-pagamento; a suspensão manual (abuso etc.) não deveria mesmo ter esse atalho.
- Configuração dinâmica do número de dias (14) via painel — hardcoded na migration; ajustar exige nova migration se precisar mudar no futuro.
