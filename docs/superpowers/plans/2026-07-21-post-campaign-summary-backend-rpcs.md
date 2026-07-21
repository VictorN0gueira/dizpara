# Resumo Pós-Campanha — Fase 1: Backend RPCs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Criar as duas RPCs e a coluna de banco necessárias para o resumo pós-campanha (comparação com a média/ranking de outras campanhas, sugestão de melhor horário de envio, e um campo de anotação livre) — sem nenhuma mudança de frontend nesta fase.

**Architecture:** Duas migrations de RPC seguindo exatamente o padrão já estabelecido por `campaign_error_breakdown` (migration 265: `LANGUAGE sql STABLE SECURITY DEFINER`, org-scoped via `my_org_id()`, cross-org sempre retorna vazio/nulo, nunca erro) + uma migration de coluna simples.

**Tech Stack:** PostgreSQL (migrations SQL), self-hosted Supabase (deploy manual via SSH).

## Global Constraints

- Todas as RPCs desta fase são **somente leitura** (exceto a coluna `notes`, que é só uma coluna nova sem RPC própria nesta fase) — nenhuma mudança de comportamento de envio/pausa, risco baixo.
- Nunca disparar campanha real para leads reais para testar — usar campanhas/dados de teste no org `1ebf2337-4e4e-4180-839b-3da2a7218f77`, removidos ao final.
- Deploy de migrations no self-hosted é 100% manual via SSH (runbook em `Acessos/Servidor VPS.md`) — confirmar com o usuário antes do deploy real.
- Toda RPC nova deve seguir o padrão exato de `campaign_error_breakdown` (migration 265): `SECURITY DEFINER` + `SET search_path = public` + `REVOKE ALL ... FROM PUBLIC` + `GRANT EXECUTE ... TO authenticated` + isolamento de org via `my_org_id()` numa CTE, nunca lançando exceção quando o `p_campaign_id`/dado pertence a outra org (retorna vazio/nulo em vez disso).

---

### Task 1: Migration — RPC `campaign_benchmark`

**Files:**
- Create: `supabase/migrations/266_campaign_benchmark_rpc.sql`

**Interfaces:**
- Produces: RPC `public.campaign_benchmark(p_campaign_id uuid) RETURNS jsonb`. Consumida pela Fase 3 (`CampaignSummaryCard.tsx`, ainda não implementada).

- [ ] **Step 1: Escrever a migration**

```sql
-- RPC: campaign_benchmark — compara uma campanha concluída com a média (e
-- ranking) das outras campanhas concluídas do mesmo canal na mesma org.
-- Agrega sobre `campaigns` (uma linha por campanha, já pré-agregada com
-- sent_count/failed_count/etc.), nunca sobre campaign_recipients — evita
-- full-scan pesado em orgs com muitos destinatários.

CREATE OR REPLACE FUNCTION public.campaign_benchmark(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH target AS (
    SELECT id, org_id, channel, sent_count, failed_count, total_recipients,
           open_count, click_count, started_at, completed_at
    FROM public.campaigns
    WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ),
  peers AS (
    SELECT c.*,
           CASE WHEN c.total_recipients > 0 THEN c.sent_count::numeric / c.total_recipients ELSE 0 END AS delivery_rate
    FROM public.campaigns c, target t
    WHERE c.org_id = t.org_id AND c.channel = t.channel
      AND c.status = 'concluida' AND c.total_recipients > 0
  ),
  ranked AS (
    SELECT id, RANK() OVER (ORDER BY delivery_rate DESC) AS rnk, COUNT(*) OVER () AS total
    FROM peers
  )
  SELECT jsonb_build_object(
    'sample_size',          (SELECT COUNT(*) FROM peers WHERE id <> p_campaign_id),
    'avg_delivery_rate',    (SELECT AVG(delivery_rate) FROM peers WHERE id <> p_campaign_id),
    'avg_failure_rate',     (SELECT AVG(failed_count::numeric / total_recipients) FROM peers WHERE id <> p_campaign_id),
    'avg_open_rate',        (SELECT AVG(open_count::numeric / sent_count) FROM peers WHERE id <> p_campaign_id AND sent_count > 0),
    'avg_click_rate',       (SELECT AVG(click_count::numeric / sent_count) FROM peers WHERE id <> p_campaign_id AND sent_count > 0),
    'avg_duration_seconds', (SELECT AVG(EXTRACT(EPOCH FROM (completed_at - started_at))) FROM peers WHERE id <> p_campaign_id AND completed_at IS NOT NULL AND started_at IS NOT NULL),
    'rank',                 (SELECT rnk FROM ranked WHERE id = p_campaign_id),
    'total_ranked',         (SELECT total FROM ranked WHERE id = p_campaign_id)
  );
$$;

REVOKE ALL ON FUNCTION public.campaign_benchmark(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campaign_benchmark(uuid) TO authenticated;

-- Índice parcial de suporte: só indexa campanhas concluídas (as únicas
-- relevantes como "peers"), mantém pequeno mesmo em orgs com muitas
-- campanhas em rascunho/erro/pausadas.
CREATE INDEX IF NOT EXISTS idx_campaigns_org_channel_status_completed
  ON public.campaigns (org_id, channel, status)
  WHERE status = 'concluida';
```

- [ ] **Step 2: Verificar contra o schema real**

Confirmar via Read que `src/types/database.ts` (interface `DbCampaign`) tem de fato as colunas usadas: `org_id`, `channel`, `status`, `sent_count`, `failed_count`, `total_recipients`, `open_count`, `click_count`, `started_at`, `completed_at` — já confirmadas nesta sessão de planejamento (linhas 210-243), mas releia antes de aplicar. Confirmar também que `my_org_id()` é o nome real da função usada em `265_campaign_error_breakdown_rpc.sql` (já confirmado: linha 19 desse arquivo).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/266_campaign_benchmark_rpc.sql
git commit -m "feat(campaign-summary): RPC campaign_benchmark (media e ranking entre campanhas do mesmo canal)"
```

---

### Task 2: Migration — RPC `channel_best_send_hour`

**Files:**
- Create: `supabase/migrations/267_channel_best_send_hour_rpc.sql`

**Interfaces:**
- Produces: RPC `public.channel_best_send_hour(p_channel text) RETURNS jsonb`. Consumida pela Fase 3, só para `channel = 'whatsapp'`.

- [ ] **Step 1: Escrever a migration**

```sql
-- RPC: channel_best_send_hour — sugere o horário do dia (0-23, hora local
-- do servidor) com maior taxa de resposta nas últimas 90 dias, para o canal
-- informado. Só faz sentido para WhatsApp (usa replied_at; email usa
-- open_count/click_count agregados, não tem sinal de resposta por horário).
-- Janela de 90 dias + HAVING COUNT(*) >= 10 limitam o custo (nunca escaneia
-- todo o histórico) e evitam sugerir horário com base em amostra pequena.

CREATE OR REPLACE FUNCTION public.channel_best_send_hour(p_channel text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH scoped AS (
    SELECT cr.sent_at, cr.replied_at
    FROM public.campaign_recipients cr
    JOIN public.campaigns c ON c.id = cr.campaign_id
    WHERE c.org_id = public.my_org_id() AND c.channel = p_channel
      AND cr.sent_at IS NOT NULL AND cr.sent_at > now() - interval '90 days'
  ),
  by_hour AS (
    SELECT EXTRACT(HOUR FROM sent_at) AS hour,
           COUNT(*) AS total,
           COUNT(replied_at) AS replied
    FROM scoped
    GROUP BY 1
    HAVING COUNT(*) >= 10
  )
  SELECT jsonb_build_object(
    'best_hour',   (SELECT hour FROM by_hour ORDER BY (replied::numeric / total) DESC LIMIT 1),
    'reply_rate',  (SELECT ROUND((replied::numeric / total) * 100, 1) FROM by_hour ORDER BY (replied::numeric / total) DESC LIMIT 1),
    'sample_size', (SELECT total FROM by_hour ORDER BY (replied::numeric / total) DESC LIMIT 1)
  );
$$;

REVOKE ALL ON FUNCTION public.channel_best_send_hour(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.channel_best_send_hour(text) TO authenticated;
```

- [ ] **Step 2: Verificar contra o schema real**

Confirmar via grep que `campaign_recipients` tem as colunas `sent_at` e `replied_at` (já confirmadas nesta sessão: `sent_at` existe desde o início do projeto, `replied_at` foi adicionada na migration `262_engagement_sentinel.sql`). Confirmar que `campaigns.channel` aceita o literal `'whatsapp'` (já usado em várias migrations anteriores, ex. `075_campaign_type.sql`).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/267_channel_best_send_hour_rpc.sql
git commit -m "feat(campaign-summary): RPC channel_best_send_hour (sugestao de horario com maior taxa de resposta)"
```

---

### Task 3: Migration — coluna `campaigns.notes`

**Files:**
- Create: `supabase/migrations/268_campaign_notes.sql`

**Interfaces:**
- Produces: coluna `public.campaigns.notes text` (nullable). Consumida pela Fase 2 (tipo TS) e Fase 3 (campo de anotação livre no `CampaignSummaryCard`).

- [ ] **Step 1: Escrever a migration**

```sql
-- Campo de anotação livre por campanha — permite ao usuário registrar
-- aprendizados pós-campanha ("lista antiga, resposta baixa por isso").
-- Sem RLS nova: a policy de UPDATE em campaigns já existente (mesma usada
-- por pausar/retomar/reiniciar) cobre a escrita, já org-scoped.

ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS notes text;
```

- [ ] **Step 2: Confirmar que não precisa de RLS nova**

Ler a policy de UPDATE existente em `campaigns` (grep por `CREATE POLICY.*campaigns` ou `ALTER POLICY.*campaigns` nas migrations, ex. `035_lock_organizations_writes.sql`/outras que tocam `campaigns`) e confirmar que ela já é `USING/WITH CHECK (org_id = my_org_id())` sem lista fechada de colunas (policies de RLS no Postgres não restringem por coluna, só por linha) — ou seja, adicionar uma coluna nova nunca exige nova policy, só documentar essa confirmação no relatório.

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/268_campaign_notes.sql
git commit -m "feat(campaign-summary): coluna campaigns.notes (anotacao livre pos-campanha)"
```

---

### Task 4: Revisão + deploy guiado

**Files:**
- Nenhum arquivo novo — revisão dos diffs das Tasks 1-3 + deploy manual via SSH.

- [ ] **Step 1: Dispatch de revisor database-reviewer (sonnet)**

Pontos a confirmar nas 3 migrations: (a) sintaxe SQL válida; (b) as duas RPCs seguem exatamente o padrão de `campaign_error_breakdown` (SECURITY DEFINER + search_path + REVOKE/GRANT + isolamento de org via CTE que nunca lança erro pra dado de outra org); (c) `campaign_benchmark` não conta a própria campanha nas médias (`WHERE id <> p_campaign_id` em cada subquery de agregação) mas conta ela no cálculo de `rank`; (d) `channel_best_send_hour` realmente limita a janela a 90 dias e exige amostra mínima de 10 por hora antes de considerar aquele bucket.

- [ ] **Step 2: Confirmar com o usuário antes de aplicar em produção**

Deploy real de 2 RPCs + 1 coluna nova em produção — pedir confirmação explícita.

- [ ] **Step 3: Aplicar via SSH**

Mesmo padrão já usado nesta sessão (SFTP dos 3 arquivos `.sql` + `docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres` para cada um, em ordem 266→267→268).

- [ ] **Step 4: Verificação funcional com dados de teste**

Via SQL direto (org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`):

```sql
-- Confirmar que as funções existem
SELECT proname FROM pg_proc WHERE proname IN ('campaign_benchmark', 'channel_best_send_hour');

-- Confirmar a coluna notes
SELECT column_name FROM information_schema.columns WHERE table_name = 'campaigns' AND column_name = 'notes';

-- Criar 2 campanhas WhatsApp de teste concluídas (para ter sample_size >= 1) e testar o benchmark
INSERT INTO campaigns (org_id, name, channel, status, total_recipients, sent_count, failed_count, started_at, completed_at)
VALUES
  ('1ebf2337-4e4e-4180-839b-3da2a7218f77', 'TESTE BENCHMARK A', 'whatsapp', 'concluida', 10, 9, 1, now() - interval '2 hours', now() - interval '1 hour'),
  ('1ebf2337-4e4e-4180-839b-3da2a7218f77', 'TESTE BENCHMARK B', 'whatsapp', 'concluida', 10, 10, 0, now() - interval '2 hours', now() - interval '1 hour 30 minutes');

SELECT campaign_benchmark(id) FROM campaigns WHERE org_id = '1ebf2337-4e4e-4180-839b-3da2a7218f77' AND name = 'TESTE BENCHMARK A';
-- Esperado: sample_size=1, avg_delivery_rate=1.0 (campanha B tem 100% entrega), rank=2, total_ranked=2

-- Testar cross-org: usar um id de campanha que não existe/não pertence à org (simulando via psql direto, que não tem JWT real)
SELECT campaign_benchmark('00000000-0000-0000-0000-000000000000'::uuid);
-- Esperado: sample_size=0, avg_delivery_rate=null, rank=null (nunca erro)

-- Limpar
DELETE FROM campaigns WHERE org_id = '1ebf2337-4e4e-4180-839b-3da2a7218f77' AND name LIKE 'TESTE BENCHMARK%';
```

**Nota sobre `channel_best_send_hour`**: como exige `HAVING COUNT(*) >= 10` por hora, testar de verdade exigiria 10+ destinatários com `sent_at` na mesma hora — mais trabalhoso de simular via 2 campanhas de teste pequenas. Verificação mínima aceitável nesta fase: confirmar que a função existe e retorna `{best_hour: null, reply_rate: null, sample_size: null}` (histórico insuficiente) sem erro, contra a org de teste real (que não deve ter esse volume). Teste com volume real fica para a Fase 3 (quando integrado ao frontend, mais fácil observar o comportamento end-to-end).

- [ ] **Step 5: Registrar no ledger**

```
## Resumo Pós-Campanha — Fase 1 (Backend RPCs)
Task 1: complete (commit <hash>, review database-reviewer Approved) - RPC campaign_benchmark (media + ranking)
Task 2: complete (commit <hash>, review database-reviewer Approved) - RPC channel_best_send_hour
Task 3: complete (commit <hash>, review database-reviewer Approved) - coluna campaigns.notes
Task 4: complete - deploy via SSH, verificado com dados de teste (benchmark: sample_size/rank corretos; cross-org retorna nulo sem erro; channel_best_send_hour existe e retorna null com historico insuficiente, sem erro)
FASE 1: 4/4 tasks completas.
```

## Self-Review

**Cobertura do plano aprovado:** seções 1, 2 e 3 da "Decisão de arquitetura" do plano aprovado (`campaign_benchmark`, `channel_best_send_hour`, `campaigns.notes`) — todas cobertas, código SQL idêntico ao aprovado.

**Placeholders:** nenhum — SQL completo e real em cada task, com números de migration confirmados livres (266-268, última existente é 265) antes de escrever.

**Consistência:** ambas as RPCs seguem o mesmo padrão exato (`LANGUAGE sql STABLE SECURITY DEFINER`, `SET search_path = public`, `REVOKE ALL ... FROM PUBLIC`, `GRANT EXECUTE ... TO authenticated`, isolamento via `my_org_id()`) já estabelecido por `campaign_error_breakdown` — nenhuma divergência de convenção entre as duas.
