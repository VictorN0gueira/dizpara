# Método de Pagamento na Tela Financeiro — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Responder ao pedido real do usuário em `/admin/financeiro` — mostrar método de pagamento (cartão/pix/boleto + bandeira) das faturas pagas. Card de resumo por método/bandeira no período + lista paginada de faturas individuais, clicável.

**Architecture:** 2 colunas novas em `billing_invoices` (`payment_method_type`, `payment_method_brand`), preenchidas pelos 2 pontos de ingestão já existentes (`billing-snapshot`/`billing-backfill`) sem nenhuma chamada extra à API da Stripe (o objeto `Charge` já é buscado por outro motivo — calcular a taxa real). 2 RPCs novas seguindo o padrão de paginação já estabelecido nesta tela (`admin_org_margin`). 2 componentes de frontend novos (card + modal), mesmo padrão comportamental do bloco de Observabilidade de Envios Transacionais.

**Tech Stack:** React 18 + TypeScript + Vite + Tailwind (frontend); Supabase self-hosted — Postgres (PL/pgSQL, RLS) + Edge Functions Deno (backend); Stripe API.

---

## Contexto operacional (repita em toda tarefa que precisar)

- Spec completa: `docs/superpowers/specs/2026-09-17-financeiro-metodo-pagamento-design.md` — leia antes de começar.
- Próxima migration livre: **510**. Confirme com `ls supabase/migrations | tail -3` antes de criar.
- `npx tsc --noEmit -p .` é no-op neste repo — use sempre `pnpm build`.
- Toda migration: dry-run em transação (`BEGIN;`/`ROLLBACK;`) via SSH antes de aplicar de verdade — a aplicação real só acontece na Tarefa 7, com gate explícito de confirmação do usuário.
- Depois de aplicar migration com RPC nova: `has_function_privilege` ao vivo pras 3 roles — nunca confiar no texto da migration. Chamar a RPC de verdade (simulando JWT de superadmin via `SET LOCAL request.jwt.claim.sub`), não só verificar grants.
- Commits em português, `Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`.
- `billing-snapshot` e `billing-backfill` são "motores irmãos" (duplicação DE PROPÓSITO, documentada no topo de `billing-backfill/index.ts` — volume pequeno não justifica módulo compartilhado ainda) — uma correção/adição num precisa ser replicada manualmente no outro, nunca assumir que corrigir um resolve os dois.

---

## Estrutura de arquivos

**Migrations novas:**
- `supabase/migrations/510_billing_invoices_payment_method.sql` — 2 colunas novas.
- `supabase/migrations/511_admin_payment_method_rpcs.sql` — 2 RPCs.

**Backend a alterar:**
- `supabase/functions/billing-snapshot/index.ts` — em `ingestRecentInvoices()`.
- `supabase/functions/billing-backfill/index.ts` — mesmo ponto, duplicado.

**Frontend novo:**
- `src/features/admin/components/financeiro/PaymentMethodBreakdownCard.tsx`
- `src/features/admin/components/financeiro/InvoiceListModal.tsx`

**Frontend a alterar:**
- `src/features/admin/AdminFinanceiro.tsx` — insere o card novo entre "Movimentações" e "Margem por cliente".

---

### Task 1: Migration 510 — colunas de método de pagamento

**Files:**
- Create: `supabase/migrations/510_billing_invoices_payment_method.sql`

- [ ] **Step 1: Confirmar o próximo número de migration livre**

```bash
cd c:\Users\santo\Documents\Github\diz-para
ls supabase/migrations | tail -3
```
Esperado: `509_admin_whatsapp_campaign_health.sql` é o mais recente. Se houver algo depois, ajuste o número desta migration e das seguintes.

- [ ] **Step 2: Escrever a migration**

```sql
-- Migration 510 — acrescenta metodo de pagamento (tipo + bandeira) em
-- billing_invoices, respondendo a um pedido real do usuario na tela
-- /admin/financeiro. Ver docs/superpowers/specs/2026-09-17-financeiro-metodo-pagamento-design.md.
--
-- Nullable de proposito: faturas ja ingeridas antes desta migration nao tem
-- esse dado ate o botao "Rodar carga historica" (billing-backfill) rodar de
-- novo -- upsert por PK (stripe_invoice_id) preenche essas 2 colunas sem
-- duplicar nada.
--
-- Texto livre (sem CHECK), mesmo raciocinio de transactional_send_log.send_type
-- (migration 506): a Stripe pode adicionar um payment_method_details.type
-- novo (ex: um metodo de pagamento novo lancado no Brasil) sem que isso
-- exija uma migration aqui. payment_method_brand so e preenchido quando
-- type='card' (visa/mastercard/elo/...), fica NULL pros demais tipos.
ALTER TABLE public.billing_invoices
  ADD COLUMN payment_method_type text,
  ADD COLUMN payment_method_brand text;
```

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/510_billing_invoices_payment_method.sql
git commit -m "$(cat <<'EOF'
feat(admin): colunas de metodo de pagamento em billing_invoices

payment_method_type/payment_method_brand, nullable e texto livre --
preenchidas pelos pontos de ingestao ja existentes (billing-snapshot/
billing-backfill), sem chamada extra a API da Stripe. Responde a pedido
real do usuario em /admin/financeiro.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Migration 511 — RPCs `admin_payment_method_breakdown` e `admin_invoices_list`

**Files:**
- Create: `supabase/migrations/511_admin_payment_method_rpcs.sql`

- [ ] **Step 1: Confirmar o schema real de `billing_invoices` e `organizations`**

```bash
cd c:\Users\santo\Documents\Github\diz-para
grep -n "CREATE TABLE public.billing_invoices" -A 20 supabase/migrations/496_billing_history_tables.sql
```
Confirme que as colunas usadas abaixo (`org_id`, `amount_paid_cents`, `paid_at`, e as 2 novas da Tarefa 1) existem exatamente com esses nomes.

- [ ] **Step 2: Escrever a migration**

```sql
-- Migration 511 — RPCs de leitura pro bloco de metodo de pagamento em
-- /admin/financeiro (ver docs/superpowers/specs/2026-09-17-financeiro-metodo-pagamento-design.md).
-- Mesmo padrao de guarda/grants de todas as outras RPCs deste bloco
-- (admin_revenue_overview/movements/org_margin/platform_result, migrations
-- 497/500).

-- admin_payment_method_breakdown: resumo por tipo+bandeira no periodo, sem
-- paginacao (cardinalidade baixa -- no maximo ~10 combinacoes tipo+bandeira
-- possiveis, nunca vai precisar de "carregar mais").
CREATE OR REPLACE FUNCTION public.admin_payment_method_breakdown(p_from date, p_to date)
RETURNS TABLE(
  payment_method_type text,
  payment_method_brand text,
  invoice_count bigint,
  revenue_brl_cents bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    i.payment_method_type,
    i.payment_method_brand,
    COUNT(*),
    SUM(i.amount_paid_cents)
  FROM public.billing_invoices i
  WHERE i.paid_at::date BETWEEN p_from AND p_to
  GROUP BY i.payment_method_type, i.payment_method_brand
  ORDER BY SUM(i.amount_paid_cents) DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_payment_method_breakdown(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_payment_method_breakdown(date, date) TO authenticated;

-- admin_invoices_list: lista paginada de faturas do periodo, mesmo padrao de
-- paginacao (p_limit/p_offset, total_count replicado em cada linha) ja
-- usado por admin_org_margin (migration 497, corrigida na 500) -- nao o
-- padrao de leitura direta de tabela usado no bloco de Observabilidade
-- (esta tela ja tem sua propria convencao estabelecida, nao misturar).
CREATE OR REPLACE FUNCTION public.admin_invoices_list(
  p_from date, p_to date, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0
)
RETURNS TABLE(
  stripe_invoice_id text,
  org_id uuid,
  org_name text,
  amount_paid_cents bigint,
  payment_method_type text,
  payment_method_brand text,
  paid_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH filtered AS (
    SELECT i.stripe_invoice_id, i.org_id, i.amount_paid_cents, i.payment_method_type, i.payment_method_brand, i.paid_at
    FROM public.billing_invoices i
    WHERE i.paid_at::date BETWEEN p_from AND p_to
  ),
  total AS (SELECT COUNT(*) AS n FROM filtered)
  SELECT
    f.stripe_invoice_id,
    f.org_id,
    COALESCE(o.name, 'Org excluída'),
    f.amount_paid_cents,
    f.payment_method_type,
    f.payment_method_brand,
    f.paid_at,
    total.n
  FROM filtered f
  LEFT JOIN public.organizations o ON o.id = f.org_id
  CROSS JOIN total
  ORDER BY f.paid_at DESC
  LIMIT p_limit OFFSET p_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_invoices_list(date, date, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_invoices_list(date, date, integer, integer) TO authenticated;
```

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/511_admin_payment_method_rpcs.sql
git commit -m "$(cat <<'EOF'
feat(admin): RPCs admin_payment_method_breakdown e admin_invoices_list

Primeira agrega contagem+R$ por tipo/bandeira no periodo (sem paginacao,
cardinalidade baixa). Segunda lista faturas individuais paginadas, mesmo
padrao de admin_org_margin (p_limit/p_offset, total_count replicado).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Instrumentar `billing-snapshot/index.ts`

**Files:**
- Modify: `supabase/functions/billing-snapshot/index.ts`

- [ ] **Step 1: Confirmar o estado real do arquivo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
grep -n "chargeId\|feeCents\|billing_invoices').upsert" supabase/functions/billing-snapshot/index.ts
```
Esperado: bloco por volta das linhas 172-222 (função `ingestRecentInvoices`). Ajuste os números abaixo se divergirem.

- [ ] **Step 2: Ler mais 2 campos do objeto `charge` já buscado**

Localize:
```ts
      const chargeId = typeof invoice.charge === 'string' ? invoice.charge : invoice.charge?.id
      let feeCents: number | null = null
      if (chargeId) {
        try {
          const charge = await stripe.charges.retrieve(chargeId, { expand: ['balance_transaction'] })
          const bt = charge.balance_transaction
          feeCents = typeof bt === 'object' && bt !== null ? bt.fee : null
        } catch { /* fatura pode não ter charge (ex.: valor zerado/crédito) */ }
      }
```

Substitua por:
```ts
      const chargeId = typeof invoice.charge === 'string' ? invoice.charge : invoice.charge?.id
      let feeCents: number | null = null
      let paymentMethodType: string | null = null
      let paymentMethodBrand: string | null = null
      if (chargeId) {
        try {
          const charge = await stripe.charges.retrieve(chargeId, { expand: ['balance_transaction'] })
          const bt = charge.balance_transaction
          feeCents = typeof bt === 'object' && bt !== null ? bt.fee : null
          // charge.payment_method_details já vem no objeto padrão (sem
          // precisar de expand adicional nem chamada extra à API).
          const pmd = charge.payment_method_details
          paymentMethodType = pmd?.type ?? null
          paymentMethodBrand = pmd?.type === 'card' ? (pmd.card?.brand ?? null) : null
        } catch { /* fatura pode não ter charge (ex.: valor zerado/crédito) */ }
      }
```

- [ ] **Step 3: Incluir os 2 campos no `upsert`**

Localize dentro do mesmo bloco:
```ts
      await supabase.from('billing_invoices').upsert({
        stripe_invoice_id: invoice.id,
        org_id: orgId,
        stripe_customer_id: custId,
        stripe_subscription_id: subId,
        amount_paid_cents: invoice.amount_paid,
        fee_cents: feeCents,
        currency: invoice.currency,
```

Substitua as linhas iniciais mantendo o resto igual, acrescentando logo depois de `fee_cents: feeCents,`:
```ts
      await supabase.from('billing_invoices').upsert({
        stripe_invoice_id: invoice.id,
        org_id: orgId,
        stripe_customer_id: custId,
        stripe_subscription_id: subId,
        amount_paid_cents: invoice.amount_paid,
        fee_cents: feeCents,
        payment_method_type: paymentMethodType,
        payment_method_brand: paymentMethodBrand,
        currency: invoice.currency,
```

(O resto do objeto do `upsert` — `billing_reason`, `plan`, `mrr_cents_normalized`, `period_start`, `period_end`, `paid_at` — permanece exatamente igual, não toque.)

- [ ] **Step 4: Verificar com `deno check`**

```bash
cd c:\Users\santo\Documents\Github\diz-para\supabase\functions
deno check --config deno.json billing-snapshot/index.ts
```
Esperado: sem erro novo (compare contra baseline via `git stash`/`git stash pop` se o projeto já tiver erros pré-existentes).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/billing-snapshot/index.ts
git commit -m "$(cat <<'EOF'
feat(admin): captura metodo de pagamento no ingest de faturas (snapshot)

charge.payment_method_details ja vem no objeto Charge que ja era buscado
pra calcular a taxa real -- sem chamada extra a API da Stripe. Grava tipo
(card/boleto/pix) e bandeira (so quando type=card) em billing_invoices.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Instrumentar `billing-backfill/index.ts`

**Files:**
- Modify: `supabase/functions/billing-backfill/index.ts`

Mesma mudança da Tarefa 3, no "motor irmão" (código duplicado de propósito, ver comentário no topo do arquivo).

- [ ] **Step 1: Confirmar o estado real do arquivo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
grep -n "chargeId\|feeCents\|billing_invoices').upsert" supabase/functions/billing-backfill/index.ts
```
Esperado: bloco por volta das linhas 49-97. Ajuste os números abaixo se divergirem.

- [ ] **Step 2: Ler mais 2 campos do objeto `charge` já buscado**

Localize:
```ts
        const chargeId = typeof invoice.charge === 'string' ? invoice.charge : invoice.charge?.id
        let feeCents: number | null = null
        if (chargeId) {
          try {
            const charge = await stripe.charges.retrieve(chargeId, { expand: ['balance_transaction'] })
            const bt = charge.balance_transaction
            feeCents = typeof bt === 'object' && bt !== null ? bt.fee : null
          } catch { /* segue sem taxa — melhor registrar a receita sem fee do que perder a fatura inteira */ }
        }
```

Substitua por:
```ts
        const chargeId = typeof invoice.charge === 'string' ? invoice.charge : invoice.charge?.id
        let feeCents: number | null = null
        let paymentMethodType: string | null = null
        let paymentMethodBrand: string | null = null
        if (chargeId) {
          try {
            const charge = await stripe.charges.retrieve(chargeId, { expand: ['balance_transaction'] })
            const bt = charge.balance_transaction
            feeCents = typeof bt === 'object' && bt !== null ? bt.fee : null
            const pmd = charge.payment_method_details
            paymentMethodType = pmd?.type ?? null
            paymentMethodBrand = pmd?.type === 'card' ? (pmd.card?.brand ?? null) : null
          } catch { /* segue sem taxa — melhor registrar a receita sem fee do que perder a fatura inteira */ }
        }
```

- [ ] **Step 3: Incluir os 2 campos no `upsert`**

Localize:
```ts
        await ctx.adminClient.from('billing_invoices').upsert({
          stripe_invoice_id: invoice.id,
          org_id: orgId,
          stripe_customer_id: custId,
          stripe_subscription_id: subId,
          amount_paid_cents: invoice.amount_paid,
          fee_cents: feeCents,
          currency: invoice.currency,
```

Substitua acrescentando as 2 linhas logo depois de `fee_cents: feeCents,`:
```ts
        await ctx.adminClient.from('billing_invoices').upsert({
          stripe_invoice_id: invoice.id,
          org_id: orgId,
          stripe_customer_id: custId,
          stripe_subscription_id: subId,
          amount_paid_cents: invoice.amount_paid,
          fee_cents: feeCents,
          payment_method_type: paymentMethodType,
          payment_method_brand: paymentMethodBrand,
          currency: invoice.currency,
```

(Resto do objeto permanece igual.)

- [ ] **Step 4: Verificar com `deno check`**

```bash
cd c:\Users\santo\Documents\Github\diz-para\supabase\functions
deno check --config deno.json billing-backfill/index.ts
```
Esperado: sem erro novo.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/billing-backfill/index.ts
git commit -m "$(cat <<'EOF'
feat(admin): captura metodo de pagamento no ingest de faturas (backfill)

Mesma mudanca da Tarefa 3, replicada no motor irmao (billing-backfill
duplica billing-snapshot de proposito, ver comentario no topo do
arquivo) -- sem isso, faturas historicas nunca ganhariam o dado novo.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Componentes de frontend novos

**Files:**
- Create: `src/features/admin/components/financeiro/PaymentMethodBreakdownCard.tsx`
- Create: `src/features/admin/components/financeiro/InvoiceListModal.tsx`

Este projeto não tem teste de componente — verificação é `pnpm build` limpo.

- [ ] **Step 1: Confirmar os imports reais disponíveis**

```bash
cd c:\Users\santo\Documents\Github\diz-para
ls src/shared/ui/dialog.tsx src/shared/ui/button.tsx
grep -n "export function formatBRL" src/shared/lib/admin.ts
```
Esperado: os 2 arquivos de UI existem (já usados em `MarginTable.tsx`/`TransferMemberDialog.tsx`), e `formatBRL` existe em `src/shared/lib/admin.ts`.

- [ ] **Step 2: Criar `InvoiceListModal.tsx`**

```tsx
// Modal de detalhe do card de metodo de pagamento -- lista paginada de
// faturas do periodo (admin_invoices_list, migration 511), mesmo padrao de
// paginacao ja usado em MarginTable.tsx (RPC com p_limit/p_offset,
// total_count replicado em cada linha, nao leitura direta de tabela).
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleNotch, Warning } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/admin'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'

const PAGE_SIZE = 50

interface InvoiceRow {
  stripe_invoice_id: string
  org_id: string | null
  org_name: string
  amount_paid_cents: number
  payment_method_type: string | null
  payment_method_brand: string | null
  paid_at: string
  total_count: number
}

// Compartilhada com PaymentMethodBreakdownCard.tsx -- mesma logica de rótulo
// em ambos, não extraída para módulo compartilhado dado o tamanho trivial
// (2 arquivos, ~10 linhas cada) — mesmo raciocínio de não-abstração
// prematura já usado noutros pontos desta sessão.
function methodLabel(type: string | null, brand: string | null): string {
  if (!type) return 'Desconhecido'
  const typeLabels: Record<string, string> = { card: 'Cartão', boleto: 'Boleto', pix: 'Pix' }
  const base = typeLabels[type] ?? type
  if (type === 'card' && brand) {
    return `${base} (${brand.charAt(0).toUpperCase()}${brand.slice(1)})`
  }
  return base
}

interface Props {
  from: string
  to: string
  onClose: () => void
}

export function InvoiceListModal({ from, to, onClose }: Props) {
  const [limit, setLimit] = useState(PAGE_SIZE)

  useEffect(() => { setLimit(PAGE_SIZE) }, [from, to])

  const { data, isLoading, isFetching, error } = useQuery<InvoiceRow[]>({
    queryKey: ['admin-invoices-list', from, to, limit],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_invoices_list' as never, { p_from: from, p_to: to, p_limit: limit, p_offset: 0 } as never)
      if (error) throw error
      return (data ?? []) as InvoiceRow[]
    },
    placeholderData: prev => prev,
  })

  const totalCount = data?.[0]?.total_count ?? 0
  const hasMore = (data?.length ?? 0) < totalCount

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Faturas pagas no período</DialogTitle>
        </DialogHeader>

        {isLoading ? (
          <div className="py-10 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>
        ) : error ? (
          <p className="text-sm text-red-500 py-6 text-center">Erro ao carregar faturas: {error instanceof Error ? error.message : 'erro desconhecido'}</p>
        ) : !data || data.length === 0 ? (
          <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
            <Warning size={20} className="text-amber-500" />
            Nenhuma fatura paga no período.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="py-1.5 pr-2">Quando</th>
                  <th className="py-1.5 pr-2">Organização</th>
                  <th className="py-1.5 pr-2">Valor</th>
                  <th className="py-1.5">Método</th>
                </tr>
              </thead>
              <tbody>
                {data.map(inv => (
                  <tr key={inv.stripe_invoice_id} className="border-b border-border/50">
                    <td className="py-1.5 pr-2 whitespace-nowrap">{new Date(inv.paid_at).toLocaleString('pt-BR')}</td>
                    <td className="py-1.5 pr-2 truncate max-w-[160px]">{inv.org_name}</td>
                    <td className="py-1.5 pr-2 font-mono">{formatBRL(inv.amount_paid_cents)}</td>
                    <td className="py-1.5">{methodLabel(inv.payment_method_type, inv.payment_method_brand)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {hasMore && (
          <div className="flex justify-center pt-3">
            <Button variant="outline" size="sm" disabled={isFetching} onClick={() => setLimit(l => l + PAGE_SIZE)}>
              {isFetching ? <CircleNotch size={14} className="animate-spin" /> : null}
              Carregar {PAGE_SIZE} mais ({data?.length ?? 0} de {totalCount})
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
```

- [ ] **Step 3: Criar `PaymentMethodBreakdownCard.tsx`**

```tsx
// Card de resumo de metodo de pagamento (cartao/pix/boleto + bandeira) no
// periodo -- consome admin_payment_method_breakdown (migration 511).
// Clicavel, abre InvoiceListModal com a lista de faturas do mesmo periodo
// (mesmo padrao comportamental do bloco de Observabilidade de Envios
// Transacionais: card-clicavel-abre-modal).
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleNotch } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/admin'
import { InvoiceListModal } from './InvoiceListModal'

interface BreakdownRow {
  payment_method_type: string | null
  payment_method_brand: string | null
  invoice_count: number
  revenue_brl_cents: number
}

function methodLabel(type: string | null, brand: string | null): string {
  if (!type) return 'Desconhecido'
  const typeLabels: Record<string, string> = { card: 'Cartão', boleto: 'Boleto', pix: 'Pix' }
  const base = typeLabels[type] ?? type
  if (type === 'card' && brand) {
    return `${base} (${brand.charAt(0).toUpperCase()}${brand.slice(1)})`
  }
  return base
}

export function PaymentMethodBreakdownCard({ from, to }: { from: string; to: string }) {
  const [modalOpen, setModalOpen] = useState(false)

  const { data, isLoading, error } = useQuery<BreakdownRow[]>({
    queryKey: ['admin-payment-method-breakdown', from, to],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_payment_method_breakdown' as never, { p_from: from, p_to: to } as never)
      if (error) throw error
      return (data ?? []) as BreakdownRow[]
    },
  })

  const total = (data ?? []).reduce((sum, r) => sum + r.revenue_brl_cents, 0)

  return (
    <>
      <button
        type="button"
        onClick={() => setModalOpen(true)}
        className="bg-card border rounded-2xl p-5 w-full text-left hover:opacity-90 transition-opacity"
      >
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">Método de pagamento (mês atual)</p>
        {isLoading ? (
          <div className="py-6 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/50" /></div>
        ) : error ? (
          <p className="text-sm text-red-500 text-center py-4">Erro ao carregar método de pagamento: {error instanceof Error ? error.message : 'erro desconhecido'}</p>
        ) : !data || data.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-4">Sem faturas pagas no período.</p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {data.map((r) => (
              <div key={`${r.payment_method_type ?? 'null'}-${r.payment_method_brand ?? 'null'}`} className="rounded-xl border p-3">
                <p className="text-[11px] text-muted-foreground uppercase tracking-wide">{methodLabel(r.payment_method_type, r.payment_method_brand)}</p>
                <p className="text-lg font-bold">{formatBRL(r.revenue_brl_cents)}</p>
                <p className="text-xs text-muted-foreground">
                  {r.invoice_count} fatura{r.invoice_count === 1 ? '' : 's'} · {total > 0 ? ((r.revenue_brl_cents / total) * 100).toFixed(1) : '0.0'}%
                </p>
              </div>
            ))}
          </div>
        )}
      </button>
      {modalOpen && <InvoiceListModal from={from} to={to} onClose={() => setModalOpen(false)} />}
    </>
  )
}
```

- [ ] **Step 4: Verificar com `pnpm build`**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```
Esperado: limpo. Os dois componentes ainda não são importados em lugar nenhum (Tarefa 6 faz isso).

- [ ] **Step 5: Commit**

```bash
git add src/features/admin/components/financeiro/PaymentMethodBreakdownCard.tsx src/features/admin/components/financeiro/InvoiceListModal.tsx
git commit -m "$(cat <<'EOF'
feat(admin): componentes de card + modal de metodo de pagamento

PaymentMethodBreakdownCard (resumo por tipo/bandeira no periodo,
clicavel) + InvoiceListModal (lista paginada de faturas, mesmo padrao de
paginacao de MarginTable.tsx).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Ligar o componente em `AdminFinanceiro.tsx`

**Files:**
- Modify: `src/features/admin/AdminFinanceiro.tsx`

- [ ] **Step 1: Confirmar o estado real do arquivo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
grep -n "Movimentações do mês\|Margem por cliente\|MovementList\|MarginTable" src/features/admin/AdminFinanceiro.tsx
```
Esperado: bloco "Movimentações" por volta da linha 146-152, bloco "Margem por cliente" por volta da 154-160. Ajuste os passos abaixo se os números divergirem.

- [ ] **Step 2: Adicionar o import**

No topo do arquivo, junto dos outros imports de `@/features/admin/components/financeiro/`:

```tsx
import { PaymentMethodBreakdownCard } from '@/features/admin/components/financeiro/PaymentMethodBreakdownCard'
```

- [ ] **Step 3: Inserir o card entre "Movimentações" e "Margem por cliente"**

Localize:

```tsx
      {/* Movimentações */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Movimentações do mês</p>
        </div>
        <MovementList from={from} to={to} />
      </div>

      {/* Margem por cliente */}
```

Substitua por (acrescenta o bloco novo entre os dois, sem tocar em mais nada):

```tsx
      {/* Movimentações */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Movimentações do mês</p>
        </div>
        <MovementList from={from} to={to} />
      </div>

      {/* Método de pagamento */}
      <PaymentMethodBreakdownCard from={from} to={to} />

      {/* Margem por cliente */}
```

- [ ] **Step 4: Verificar com `pnpm build`**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```
Esperado: limpo.

- [ ] **Step 5: Commit**

```bash
git add src/features/admin/AdminFinanceiro.tsx
git commit -m "$(cat <<'EOF'
feat(admin): liga o card de metodo de pagamento em /admin/financeiro

Inserido entre "Movimentacoes do mes" e "Margem por cliente", mesmo
estilo visual e mesmo periodo (mes atual) dos blocos vizinhos.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: Aplicar em produção + backfill real + verificação

**Files:** nenhum arquivo novo — só deploy, backfill e verificação.

- [ ] **Step 1: Parar aqui e pedir confirmação explícita do usuário**

Esta tarefa aplica 2 migrations em produção (uma delas `ALTER TABLE` numa tabela real de faturas pagas) e publica 2 Edge Functions alteradas. **Não prossiga sem confirmação explícita nesta conversa.**

- [ ] **Step 2: Aplicar as 2 migrations em sequência, cada uma com dry-run antes**

Ordem: 510 → 511. Dry-run de cada uma:
```bash
(echo "BEGIN;"; cat NNN_nome.sql; echo "ROLLBACK;") | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
```
Confirme sem erro, terminando em `ROLLBACK`. Depois, aplique de verdade (sem `BEGIN`/`ROLLBACK`).

- [ ] **Step 3: Verificar grants e chamar as 2 RPCs de verdade**

```sql
SELECT
  has_function_privilege('public', 'public.admin_payment_method_breakdown(date,date)', 'EXECUTE') AS pub,
  has_function_privilege('anon', 'public.admin_payment_method_breakdown(date,date)', 'EXECUTE') AS anon,
  has_function_privilege('authenticated', 'public.admin_payment_method_breakdown(date,date)', 'EXECUTE') AS auth;
-- Esperado: f, f, t (repita pra admin_invoices_list(date,date,integer,integer))
```

Chame as 2 RPCs de verdade simulando um JWT de superadmin real (mesma técnica já usada nesta sessão — `SET LOCAL role authenticated; SET LOCAL request.jwt.claim.sub = '<user_id real de platform_admins>';` dentro de uma transação `BEGIN;`/`ROLLBACK;`), não só verificação de grants.

- [ ] **Step 4: Deploy das 2 Edge Functions**

Siga `docs/runbooks/deploy-backend-vps.md`. Nenhum arquivo `_shared/` novo é necessário aqui (nenhum import novo foi adicionado) — só os 2 `index.ts` tocados. Backup `.bak_<timestamp>` de cada um antes de sobrescrever. Restart só do container de functions. Boot-health-check (esperado: sem 500 — `billing-snapshot` é chamada só por cron/CRON_SECRET, `billing-backfill` exige JWT de admin).

- [ ] **Step 5: Rodar o backfill de verdade e confirmar que as faturas existentes ganham o dado novo**

Login como superadmin em `https://dizpara.com/admin/financeiro`, clicar em "Rodar carga histórica" (botão já existente na tela). Depois, confirmar via SQL:
```sql
SELECT stripe_invoice_id, payment_method_type, payment_method_brand FROM billing_invoices ORDER BY paid_at DESC LIMIT 10;
```
Esperado: as faturas já existentes (ingeridas antes desta tarefa) agora têm `payment_method_type` preenchido (não mais NULL).

- [ ] **Step 6: Deploy do frontend, verificado por conteúdo**

Confirme `git push origin main` feito. Dispare o deploy conforme `docs/runbooks/deploy-frontend-easypanel.md`. Ache o chunk real onde `AdminFinanceiro` é carregado, `fetch()` esse chunk e confirme uma string literal nova, ex. `"Método de pagamento"` — nunca só o hash do `index-*.js` principal.

- [ ] **Step 7: Verificação visual real em produção**

Abrir `/admin/financeiro` no navegador (credenciais em `Acessos/DizPara.md`), confirmar visualmente: o card "Método de pagamento" aparece entre "Movimentações" e "Margem por cliente", mostra pelo menos 1 método com dado real, clique abre o modal com a lista de faturas.

- [ ] **Step 8: Commit final**

```bash
git add docs/superpowers/plans/2026-09-17-financeiro-metodo-pagamento-plan.md
git commit -m "$(cat <<'EOF'
docs: marca o metodo de pagamento na tela Financeiro como concluido

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
git push origin main
```

(Marque todos os checkboxes deste plano como `- [x]` antes de commitar.)

---

## Self-Review (feito pelo autor do plano, não uma tarefa a executar)

- **Cobertura da spec**: as 9 decisões de design do spec (colunas nullable/texto-livre, sem coluna de câmbio, instrumentar os 2 motores irmãos, backfill via botão já existente, RPC de resumo sem paginação, RPC de lista paginada mesmo padrão de `admin_org_margin`, sem filtro por método, posicionamento entre Movimentações e Margem, card-clicável-abre-modal) têm tarefa correspondente (1, 1, 3+4, 7, 2, 2, 5, 6, 5).
- **Sem placeholders**: todo bloco de código é completo.
- **Consistência de tipos**: `BreakdownRow`/`InvoiceRow` (Task 5) batem exatamente com os `RETURNS TABLE` das 2 RPCs (Task 2). `methodLabel()` é duplicada entre os 2 componentes (mesmo raciocínio de não-abstração prematura documentado inline no código) — nomes/assinatura idênticos nos dois lugares.
- **Ponto de atenção pra quem executar**: os números de linha citados (`billing-snapshot` ~172-222, `billing-backfill` ~49-97, `AdminFinanceiro.tsx` ~146-160) foram confirmados por leitura direta nesta sessão, mas cada tarefa já tem um Step 1 de `grep`/confirmação antes de editar.
