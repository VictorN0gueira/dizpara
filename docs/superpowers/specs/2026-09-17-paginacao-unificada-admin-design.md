# Paginação Unificada no Painel Admin — Design

## Contexto

Usuário pediu um levantamento de todas as listas/tabelas do painel superadmin e se todas tinham paginação. Auditoria (agente Explore, leitura de ~15 arquivos e suas RPCs/migrations reais) encontrou 3 padrões diferentes coexistindo, e uma divisão real:

- **6 componentes com paginação real**, em 3 padrões distintos:
  1. RPC com `p_limit`/`p_offset` + `total_count` replicado em cada linha, botão "Carregar mais" (`MarginTable.tsx` → `admin_org_margin`; `InvoiceListModal.tsx` → `admin_invoices_list`).
  2. Leitura direta de tabela via RLS, `count:'exact'` + `.limit(limit)` crescente, botão "Carregar mais" (`AdminAudit.tsx`, `AdminBlog.tsx`, `TransactionalSendLogModal.tsx`).
  3. RPC com `p_page`/`p_page_size` + `count(*) OVER()`, página numerada real `◄ N de M ►` (`AdminRadar.tsx` → `admin_radar_monitors_overview`, migration 495) — único lugar do painel com esse padrão hoje.
- **2 componentes com "carregar mais" falso** — o botão existe na UI mas só faz `slice`/expand client-side de um array já 100% carregado: `MovementList.tsx` (Financeiro, RPC sem `p_limit` nenhum) e `BusinessOverviewLive.tsx` (Dashboard, RPC já corta em 50 no SQL, botão só mostra/esconde os mesmos 50).
- **~13 pontos sem limite nenhum no backend** — risco real de crescimento ilimitado, sendo os 3 mais graves porque são plataforma inteira (não por-org): `AdminUsers.tsx` (lista de `profiles`), `AdminDashboard.tsx` (query de `organizations` pra KPI), `WhatsAppHealthGrid.tsx` (RPC `admin_whatsapp_health()`, uma linha por instância de toda a plataforma).
- **~8 pontos com `LIMIT` fixo no backend, sem controle nenhum pro usuário ver mais** — `AdminOrgs` (500), 2 listas em `AdminOrgDetail` (50/8), `AdminCampaigns` histórico (20), preview de auditoria no Dashboard (8), `ErrorFeed` (50), e os 3 painéis de custo (`AiUsagePanel`/`PlacesApiUsagePanel`/`BusinessOverviewLive`, 50 cada — a migration 490 já tinha corrigido isso uma vez, citando "bomba-relógio de performance").

Decisão do usuário: unificar tudo num único padrão técnico e visual — página numerada (mesmo estilo do `AdminRadar`, o único que já faz isso hoje) — executado em blocos sequenciais por tela, cada um com seu próprio ciclo de plano → implementação revisada → aplicação em produção.

## Componente compartilhado

`src/shared/ui/pagination-controls.tsx` — extraído do JSX inline que já existe em `AdminRadar.tsx` (linhas 177-195), sem mudança de comportamento nem de estilo visual, só virando reutilizável:

```tsx
// Controle de paginacao por pagina numerada (◄ Pagina N de M ►), extraido do
// padrao que ja existia so no AdminRadar (unico lugar do painel admin com
// pagina numerada de verdade antes desta unificacao). Usado agora em todas
// as listas/tabelas do painel superadmin -- ver
// docs/superpowers/specs/2026-09-17-paginacao-unificada-admin-design.md.
import { CaretLeft, CaretRight } from '@phosphor-icons/react'

interface Props {
  page: number
  totalPages: number
  onPageChange: (page: number) => void
}

export function PaginationControls({ page, totalPages, onPageChange }: Props) {
  if (totalPages <= 1) return null
  return (
    <div className="px-3 py-3 border-t flex items-center justify-center gap-3">
      <button
        onClick={() => onPageChange(Math.max(1, page - 1))}
        disabled={page === 1}
        className="p-1.5 rounded-md border disabled:opacity-40 hover:bg-muted"
      >
        <CaretLeft size={14} />
      </button>
      <span className="text-[11px] text-muted-foreground">Página {page} de {totalPages}</span>
      <button
        onClick={() => onPageChange(Math.min(totalPages, page + 1))}
        disabled={page === totalPages}
        className="p-1.5 rounded-md border disabled:opacity-40 hover:bg-muted"
      >
        <CaretRight size={14} />
      </button>
    </div>
  )
}
```

## Convenção técnica única

### RPCs (fonte de dado é uma função Postgres)

Todas passam a ter a assinatura `(..., p_page integer DEFAULT 1, p_page_size integer DEFAULT N)`, mesmo padrão de `admin_radar_monitors_overview` (migration 495):

```sql
-- Dentro do RETURN QUERY:
SELECT ..., count(*) OVER() AS total_count
FROM ...
ORDER BY ...
LIMIT p_page_size OFFSET (p_page - 1) * p_page_size;
```

Frontend: `useState(1)` pra `page` (nunca `limit` crescente), `queryKey` inclui `page`, `totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))`, renderiza `<PaginationControls page={page} totalPages={totalPages} onPageChange={setPage} />` no lugar do botão "Carregar mais".

**RPCs que precisam ser convertidas de `p_limit`/`p_offset` pra esse formato** (Bloco 1): `admin_org_margin`, `admin_invoices_list`. Ambas são `CREATE OR REPLACE FUNCTION` de funções já em produção — aplicar a mesma disciplina já documentada no CLAUDE.md pra esse tipo de mudança (colar o corpo todo, não resumir; dry-run; teste real pós-aplicação, não só revisão de código — este mesmo bloco já teve um bug real de `bigint`/`integer` descoberto só no teste ao vivo).

### Leitura direta de tabela via RLS (Bloco 2)

Troca `.limit(limit)` (que cresce a cada "carregar mais") por `.range(offset, offset + pageSize - 1)` fixo por página:

```ts
const offset = (page - 1) * PAGE_SIZE
const { data, count } = await supabase.from('tabela')
  .select('*', { count: 'exact' })
  .range(offset, offset + PAGE_SIZE - 1)
```

## Roteiro de execução (blocos sequenciais, cada um com plano+revisão+deploy próprios)

0. **Fundação** — cria `PaginationControls`, refatora `AdminRadar.tsx` pra usá-lo (zero mudança de RPC, prova o design).
1. **Financeiro** — `MarginTable` (RPC `admin_org_margin`: `p_limit/p_offset` → `p_page/p_page_size`), `InvoiceListModal` (RPC `admin_invoices_list`: mesma conversão), `MovementList` (RPC `admin_revenue_movements` ganha `p_page/p_page_size` de verdade — hoje não pagina nada, só finge).
2. **Auditoria/Conteúdo** — `AdminAudit`, `AdminBlog`, `TransactionalSendLogModal` (leitura direta → `.range()`).
3. **Sistema** — `ErrorFeed` (LIMIT 50 fixo), `AiUsagePanel`/`PlacesApiUsagePanel` (subquery `per_org`, LIMIT 50 fixo no SQL da migration 490), `WhatsAppHealthGrid` (sem limite nenhum — o mais arriscado desta leva, cresce com toda instância WhatsApp da plataforma).
4. **Usuários/Organizações** — `AdminUsers` (sem limite, risco real — cresce com todo usuário da plataforma), `AdminOrgs` (LIMIT 500 fixo).
5. **Detalhe de Organização** — as 6 listas dentro de `AdminOrgDetail.tsx` (usuários da org, instâncias WA, contas de e-mail, reembolsos, audit log da org, quota de IA) — risco de volume baixo (são por-org), mas ganham o padrão por consistência.
6. **Dashboard** — query de `organizations` em `AdminDashboard.tsx` pra KPI (sem limite — precisa virar RPC agregada, já que hoje traz a tabela inteira só pra calcular 2 números no cliente), `BusinessOverviewLive` (remove a "paginação falsa", RPC ganha `p_page/p_page_size` de verdade).
7. **Campanhas de plataforma** — `AdminCampaigns` templates (sem limite) e histórico de envios (LIMIT 20 fixo).

## Fora de escopo

- "Últimas ações" (preview de 8 itens no Dashboard, com link "Ver tudo →" pra `/admin/audit`) continua como teaser fixo — não é uma tela de listagem, é um preview intencionalmente curto.
- `CronHealthTable`/RPC `admin_cron_health()` — bounded pelo número fixo de jobs do `pg_cron`, não cresce com dado de negócio. Sem paginação necessária; pode ganhar o componente por pura consistência visual se algum bloco futuro decidir, mas não é prioridade.
