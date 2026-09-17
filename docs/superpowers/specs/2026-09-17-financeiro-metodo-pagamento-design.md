# Método de pagamento na tela Financeiro — Design

## Contexto

Usuário, olhando `/admin/financeiro`, perguntou se dava pra mostrar o método de pagamento (cartão/pix/boleto) das cobranças — "a Stripe não retorna isso?? seria legal ter mais informações".

Investigação feita ao vivo antes deste design:

- **Stripe retorna sim.** O objeto `Charge` tem `payment_method_details.type` (`card`/`boleto`/`pix`/etc) e, quando `type='card'`, `payment_method_details.card.brand` (bandeira: visa/mastercard/elo/...).
- **O dado já está sendo buscado, de graça.** `billing-snapshot/index.ts` e `billing-backfill/index.ts` (duplicação real, mesma classe de "motor irmão" já documentada no CLAUDE.md) já chamam `stripe.charges.retrieve(chargeId, { expand: ['balance_transaction'] })` pra calcular a taxa real da Stripe. O objeto `Charge` retornado já inclui `payment_method_details` por padrão — não precisa de `expand` adicional nem de chamada extra à API.
- **Hoje, 100% das cobranças são cartão.** Confirmado ao vivo via API da Stripe (`GET /v1/payment_method_configurations`): `boleto.available = false`, `pix.available = false` na configuração ativa da conta. A única charge real existente na conta é `card`. Ou seja, o breakdown por **tipo** vai mostrar 100% cartão até a conta habilitar pix/boleto (decisão de negócio, fora deste escopo) — mas o breakdown por **bandeira** (Visa/Mastercard/Elo/...) já varia hoje e é o dado imediatamente útil.
- **`billing_invoices` não tem coluna nenhuma pra isso.** Schema atual (migration 496): `stripe_invoice_id, org_id, stripe_customer_id, stripe_subscription_id, amount_paid_cents, fee_cents, currency, billing_reason, plan, mrr_cents_normalized, period_start, period_end, paid_at, ingested_at`.
- **A tela hoje só mostra dado agregado.** Resumo (KPIs), Evolução de MRR, Movimentações do mês, Margem por cliente, Resultado da plataforma — nenhuma lista de faturas individuais existe em lugar nenhum.

Decisão do usuário (via pergunta direta): quer as duas coisas — um card de resumo por método (% e R$ no período) E uma lista de faturas individuais, no mesmo padrão "card clicável abre modal" já usado no bloco de Observabilidade de Envios Transacionais (mesma sessão).

## Decisões de design

1. **Duas colunas novas em `billing_invoices`**: `payment_method_type` (text, nullable, texto livre — mesmo raciocínio de `transactional_send_log.send_type`: Stripe pode adicionar tipo novo sem exigir migration) e `payment_method_brand` (text, nullable, só preenchido quando `type='card'`).
2. **Sem coluna de moeda nova**: `amount_paid_cents` já é a moeda real da fatura (`currency`), que neste projeto é sempre BRL (preços em `_shared/stripe-prices.ts` são todos BRL) — nenhuma conversão de câmbio nova é necessária pra este bloco, diferente do custo de Places/IA (que são em USD).
3. **Instrumentar os dois "motores irmãos"**: `billing-snapshot/index.ts` (cron diário, ingestão incremental) e `billing-backfill/index.ts` (sob demanda, carga histórica completa) — ambos já fazem `stripe.charges.retrieve(...)`, só precisam ler mais 2 campos do mesmo objeto já em mãos: `charge.payment_method_details?.type` e, se `type === 'card'`, `charge.payment_method_details.card?.brand`.
4. **Backfill dos dados já existentes**: nenhum mecanismo novo — o botão "Rodar carga histórica" já existe em `/admin/financeiro` (chama `billing-backfill` via `runBillingBackfill()`, `src/shared/lib/admin.ts`) e faz `upsert` por `stripe_invoice_id` (PK). Rodar de novo depois do deploy preenche as 2 colunas novas nas faturas já ingeridas, sem duplicar nada.
5. **RPC nova de resumo**: `admin_payment_method_breakdown(p_from date, p_to date)` — agrega contagem e R$ por `(payment_method_type, payment_method_brand)` no período. Sem paginação (cardinalidade baixa: no máximo ~10 combinações tipo+bandeira possíveis).
6. **RPC nova paginada**: `admin_invoices_list(p_from date, p_to date, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)` — lista faturas individuais do período (org, data, valor, tipo, bandeira), mesmo padrão de paginação com `total_count` replicado em cada linha já usado por `admin_org_margin` (migration 497/500) — não o padrão de leitura direta de tabela usado no bloco de Observabilidade (cada bloco desta tela já segue a convenção de RPC paginada, não misturar os dois estilos dentro da mesma tela).
7. **Sem filtro por método na lista de faturas**: dado o volume real hoje (poucos clientes pagantes, poucas faturas/mês), a lista mostra todas as faturas do período com o método como coluna — sem seletor de filtro adicional (YAGNI; a Tarefa de Observabilidade tinha filtro de status porque o volume ali é ordens de magnitude maior).
8. **Posicionamento na tela**: um card novo `PaymentMethodBreakdownCard`, inserido em `AdminFinanceiro.tsx` logo depois do bloco "Movimentações do mês" e antes de "Margem por cliente" — mesmo estilo visual (`bg-card border rounded-2xl`) e mesmo `from`/`to` (mês atual) já usados pelos blocos vizinhos.
9. **Card clicável → modal paginado**: mesmo padrão comportamental do bloco de Observabilidade (`TransactionalSendHealthSection` → `TransactionalSendLogModal`), mas usando o padrão de paginação por RPC já estabelecido nesta tela (igual `MarginTable`), não o padrão de leitura direta de tabela.

## Arquitetura

**Migrations novas:**
- `NNN_billing_invoices_payment_method.sql` — 2 colunas novas em `billing_invoices` (ambas nullable, sem `NOT NULL`/`DEFAULT`, já que faturas existentes não têm esse dado até o backfill rodar de novo).
- `NNN+1_admin_payment_method_rpcs.sql` — as 2 RPCs novas (`admin_payment_method_breakdown`, `admin_invoices_list`), mesmo padrão de guarda/grants de todas as outras RPCs deste bloco (`is_platform_admin()`, `REVOKE ALL ... FROM PUBLIC, anon` + `GRANT EXECUTE ... TO authenticated`).

**Backend a alterar:**
- `supabase/functions/billing-snapshot/index.ts` — em `ingestRecentInvoices()`, ler `charge.payment_method_details` do objeto já retornado por `stripe.charges.retrieve(...)` e incluir os 2 campos novos no `upsert`.
- `supabase/functions/billing-backfill/index.ts` — mesma mudança, mesmo ponto de código (duplicado do snapshot).

**Frontend novo:**
- `src/features/admin/components/financeiro/PaymentMethodBreakdownCard.tsx` — card com breakdown % + R$ por tipo/bandeira no período, clicável, abre o modal.
- `src/features/admin/components/financeiro/InvoiceListModal.tsx` — modal com lista paginada de faturas do período (org, data, valor, tipo, bandeira), mesmo padrão de paginação de `MarginTable.tsx` (RPC com `p_limit`/`p_offset`, `total_count` replicado, `placeholderData: prev => prev`, botão "Carregar mais").

**Frontend a alterar:**
- `src/features/admin/AdminFinanceiro.tsx` — importa e insere `<PaymentMethodBreakdownCard from={from} to={to} />` entre o bloco "Movimentações do mês" e o bloco "Margem por cliente".

## Verificação

- Dry-run das 2 migrations via SSH antes de aplicar de verdade (padrão do projeto).
- `has_function_privilege` ao vivo pras 3 roles nas 2 RPCs novas.
- Chamada real das 2 RPCs (não só verificação de grant) — histórico deste projeto já teve RPC que só quebrou no primeiro uso real.
- `deno check` nas 2 Edge Functions tocadas, comparado contra baseline.
- Depois do deploy: rodar o botão "Rodar carga histórica" de verdade e confirmar que as faturas já existentes ganham `payment_method_type`/`payment_method_brand` preenchidos (não ficam NULL pra sempre).
- `pnpm build` limpo.
- Verificação visual real em produção (Playwright): card mostra o breakdown, clique abre o modal, modal lista as faturas reais.
- Deploy de frontend verificado por conteúdo real (string nova no chunk que contém `AdminFinanceiro`), não só hash do bundle principal.

## Fora de escopo

- Habilitar pix/boleto na conta da Stripe — decisão de negócio do usuário, fora do código.
- Filtro por método na lista de faturas — YAGNI dado o volume atual.
- Conversão de câmbio — não se aplica, `billing_invoices.amount_paid_cents` já é BRL.
