# Design: Histórico de Atividades da Org (Admin-only)

**Data:** 2026-06-09
**Feature:** Log de atividades por organização, visível apenas para roles `owner` e `admin` na aba de Configurações.

---

## Contexto

O sistema não possui histórico de ações por org. Admins não têm como saber quem disparou uma campanha, quantos leads foram importados em determinada data, ou quando o plano foi renovado. Este recurso resolve isso com um log imutável, paginado, filtrável e com retenção automática de 90 dias.

---

## Regras de Negócio

| Regra | Decisão |
|---|---|
| Quem pode ver | Apenas `owner` e `admin` da org — `member` não vê nem a aba |
| Escopo | Apenas a própria org — nenhum vazamento entre orgs |
| Retroativo | Não — eventos registrados a partir do deploy da feature |
| Retenção | 90 dias — cron apaga automaticamente |
| Imutabilidade | Nenhum usuário pode inserir, editar ou apagar eventos |
| Actor ausente | Eventos de sistema (cron, webhook Stripe) registram `actor_id = NULL` |

---

## Arquitetura

### 1. Banco de Dados — Migration `170_org_activity_log.sql`

**Tabela `org_activity_log`:**

```sql
CREATE TABLE public.org_activity_log (
  id          uuid        DEFAULT gen_random_uuid() PRIMARY KEY,
  org_id      uuid        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  actor_id    uuid        REFERENCES public.profiles(id) ON DELETE SET NULL,
  event_type  text        NOT NULL,
  entity_name text,
  metadata    jsonb       NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ON public.org_activity_log (org_id, created_at DESC);
CREATE INDEX ON public.org_activity_log (org_id, event_type);
CREATE INDEX ON public.org_activity_log (org_id, actor_id);
```

**Event types:**

| Categoria | event_type |
|---|---|
| Campanhas | `campaign_created` `campaign_sent` `campaign_deleted` |
| Leads | `leads_imported` `lead_deleted` `leads_bulk_deleted` |
| Formulários | `form_created` `form_deleted` `form_submitted` |
| Plano | `plan_purchased` `extra_leads_purchased` `extra_ai_purchased` |
| Equipe | `member_invited` `member_removed` `member_role_changed` |

**RLS:**
```sql
-- Ninguém (authenticated) pode INSERT/UPDATE/DELETE
-- SELECT: apenas owner/admin da própria org
ALTER TABLE public.org_activity_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "admin_select_own_org" ON public.org_activity_log
  FOR SELECT TO authenticated
  USING (
    org_id = my_org_id()
    AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND org_id = public.org_activity_log.org_id
        AND role IN ('owner', 'admin')
    )
  );
-- Sem policy de INSERT/UPDATE/DELETE → service_role acessa diretamente
```

**RPC de escrita `log_org_event()`** — SECURITY DEFINER, sem GRANT para authenticated:
```sql
CREATE FUNCTION public.log_org_event(
  p_org_id      uuid,
  p_actor_id    uuid,
  p_event_type  text,
  p_entity_name text DEFAULT NULL,
  p_metadata    jsonb DEFAULT '{}'
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.org_activity_log (org_id, actor_id, event_type, entity_name, metadata)
  VALUES (p_org_id, p_actor_id, p_event_type, p_entity_name, p_metadata);
END;
$$;
REVOKE ALL ON FUNCTION public.log_org_event FROM PUBLIC;
REVOKE ALL ON FUNCTION public.log_org_event FROM authenticated;
-- Apenas service_role chama esta função
```

**RPC de leitura `get_org_activity_log()`** — SECURITY DEFINER com dupla verificação de role:
```sql
CREATE FUNCTION public.get_org_activity_log(
  p_limit       int  DEFAULT 50,
  p_offset      int  DEFAULT 0,
  p_event_type  text DEFAULT NULL,
  p_actor_id    uuid DEFAULT NULL,
  p_from        timestamptz DEFAULT NULL,
  p_to          timestamptz DEFAULT NULL
) RETURNS TABLE (
  id          uuid,
  event_type  text,
  entity_name text,
  metadata    jsonb,
  created_at  timestamptz,
  actor_id    uuid,
  actor_name  text,
  actor_role  text,
  total_count bigint
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org_id uuid := my_org_id();
  v_role   text;
BEGIN
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();
  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Acesso negado';
  END IF;

  RETURN QUERY
  SELECT
    l.id, l.event_type, l.entity_name, l.metadata, l.created_at,
    l.actor_id,
    p.full_name AS actor_name,
    p.role      AS actor_role,
    COUNT(*) OVER () AS total_count
  FROM public.org_activity_log l
  LEFT JOIN public.profiles p ON p.id = l.actor_id
  WHERE l.org_id = v_org_id
    AND (p_event_type IS NULL OR l.event_type = p_event_type)
    AND (p_actor_id   IS NULL OR l.actor_id   = p_actor_id)
    AND (p_from       IS NULL OR l.created_at >= p_from)
    AND (p_to         IS NULL OR l.created_at <= p_to)
  ORDER BY l.created_at DESC
  LIMIT  p_limit
  OFFSET p_offset;
END;
$$;
REVOKE ALL ON FUNCTION public.get_org_activity_log FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_org_activity_log TO authenticated;
```

**Cron de retenção (pg_cron):**
```sql
SELECT cron.schedule(
  'cleanup-org-activity-log',
  '0 3 * * *',
  $$DELETE FROM public.org_activity_log WHERE created_at < NOW() - INTERVAL '90 days'$$
);
```

---

### 2. Captura de Eventos

Cada evento é registrado no ponto mais próximo da ação real, sempre via `service_role`.

| Evento | Ponto de captura | Mecanismo |
|---|---|---|
| `campaign_created` | Tabela `campaigns` | DB trigger `AFTER INSERT` |
| `campaign_sent` | `trigger-processor` Edge Function | Após status → `sent` |
| `campaign_deleted` | Tabela `campaigns` | DB trigger `BEFORE DELETE` (captura nome antes) |
| `leads_imported` | `collect-leads` Edge Function | Após insert em lote — loga contagem |
| `lead_deleted` | Tabela `leads` | DB trigger `BEFORE DELETE` |
| `leads_bulk_deleted` | RPC de bulk delete | Loga contagem total |
| `form_created` | Tabela `capture_forms` | DB trigger `AFTER INSERT` |
| `form_deleted` | Tabela `capture_forms` | DB trigger `BEFORE DELETE` |
| `form_submitted` | `submit-capture-form` Edge Function | Após inserção confirmada |
| `plan_purchased` | `stripe-webhook` | `checkout.session.completed` — purpose `subscription` |
| `extra_leads_purchased` | `stripe-webhook` | purpose `lead_topup` |
| `extra_ai_purchased` | `stripe-webhook` | purpose `ai_topup` |
| `member_invited` | `invite-member` Edge Function | Após criar convite |
| `member_removed` | RPC `remove_org_member` | No momento da remoção |
| `member_role_changed` | RPC `update_member_role` | Loga role_anterior → role_novo |

**Segurança dos triggers:**
- Todos com `SECURITY DEFINER` e `SET search_path = public`
- `actor_id = auth.uid()` nos triggers — `NULL` para eventos de sistema (cron, webhook)
- Falha no log **não deve bloquear** a operação principal — `BEGIN/EXCEPTION` absorve erro do log

---

### 3. Frontend — `src/pages/Settings.tsx` + `src/components/features/settings/ActivityLogSection.tsx`

**Visibilidade:** Aba "Histórico" renderizada apenas quando `isAdmin` (owner + admin).

**Componente `ActivityLogSection`:**

- Busca via `supabase.rpc('get_org_activity_log', { p_limit: 50, p_offset })` com React Query
- Filtros em estado local + sincronizados com URL params (`?type=&actor=&from=&to=`)
- Paginação: 50 itens/página, controles anterior/próximo, "Página X de Y"

**Filtros:**
- **Tipo**: todas as categorias (Todos / Campanhas / Leads / Formulários / Plano / Equipe)
- **Período**: Hoje / 7 dias / 30 dias / 90 dias / Personalizado (date picker range)
- **Usuário**: membros da org + "Sistema" (actor_id IS NULL)
- Combinam via AND

**Tabela — colunas:**

| Coluna | Conteúdo |
|---|---|
| Evento | Badge colorido por categoria + descrição legível do event_type |
| Quem | Avatar + nome do actor; se NULL → ícone engrenagem + "Sistema" |
| Detalhes | Metadados relevantes: contagem, plano, role anterior→novo |
| Data | Formato relativo ("há 2h", "ontem") + tooltip com data/hora exata |

**Cores dos badges por categoria:**
- Verde: campanhas
- Azul: leads e formulários
- Roxo: plano/pagamento
- Laranja: equipe

**Banner de retenção** (topo da seção):
> "Os eventos são mantidos por 90 dias. Eventos anteriores a [data calculada] são removidos automaticamente."

**Estado vazio:**
> "Nenhuma atividade registrada ainda. Os eventos aparecerão aqui conforme a equipe usar a plataforma."

**Estado de erro:** mensagem inline sem quebrar o layout.

---

## Segurança — Checklist

| Vetor | Proteção |
|---|---|
| Member vendo log de outro | RLS bloqueia no banco + SECURITY DEFINER verifica role |
| Org A vendo log de Org B | `my_org_id() = org_id` no RLS — isolamento absoluto |
| Usuário inserindo evento falso | Sem policy de INSERT para authenticated — impossível via API |
| Spoofing de actor_id | `actor_id` sempre vem de `auth.uid()` no servidor, nunca do cliente |
| Falha no log quebrando operação | `BEGIN/EXCEPTION` nos triggers absorve erro silenciosamente |
| Retenção ignorada | pg_cron diário às 03:00 — não depende de ação manual |
| Paginação sem limite | `p_limit` hardcap em 100 dentro da RPC, mesmo se cliente pedir mais |

---

## Metadata por Evento

| event_type | entity_name | metadata |
|---|---|---|
| `campaign_created` | Nome da campanha | `{ channel: "email\|whatsapp" }` |
| `campaign_sent` | Nome da campanha | `{ recipients: 340, channel: "email" }` |
| `campaign_deleted` | Nome da campanha | `{}` |
| `leads_imported` | "X leads importados" | `{ count: 42, source: "csv\|form\|manual" }` |
| `lead_deleted` | Nome/email do lead | `{}` |
| `leads_bulk_deleted` | "X leads excluídos" | `{ count: 15 }` |
| `form_created` | Nome do formulário | `{}` |
| `form_deleted` | Nome do formulário | `{}` |
| `form_submitted` | Nome do formulário | `{ lead_name: "João Silva" }` |
| `plan_purchased` | Nome do plano | `{ plan: "pro", previous_plan: "inicial", amount_cents: 19900 }` |
| `extra_leads_purchased` | "X leads extras" | `{ count: 500, amount_cents: 9900 }` |
| `extra_ai_purchased` | "X qualificações IA" | `{ count: 100, amount_cents: 2900 }` |
| `member_invited` | Email convidado | `{ role: "admin\|member" }` |
| `member_removed` | Nome do membro | `{ role: "admin\|member" }` |
| `member_role_changed` | Nome do membro | `{ from: "member", to: "admin" }` |

---

## Ordem de Implementação

1. Migration `170_org_activity_log.sql` — tabela + RLS + RPCs + cron
2. DB triggers para campanhas, leads e formulários
3. Chamadas de log nas Edge Functions (`trigger-processor`, `collect-leads`, `submit-capture-form`, `stripe-webhook`, `invite-member`)
4. RPCs `remove_org_member` e `update_member_role` com log embutido
5. Componente `ActivityLogSection.tsx`
6. Integração na `Settings.tsx` (nova aba)
7. QA: testes de RLS por role, isolamento entre orgs, paginação, filtros, retenção

---

## Testes QA

| Cenário | Resultado esperado |
|---|---|
| Member tenta acessar a aba | Aba não aparece na UI |
| Member chama RPC diretamente | `RAISE EXCEPTION 'Acesso negado'` |
| Admin da Org A tenta ver log da Org B via p_offset | Retorna vazio — RLS filtra por `my_org_id()` |
| Disparo de campanha | Evento `campaign_sent` aparece com nome e contagem |
| Stripe webhook `lead_topup` | Evento `extra_leads_purchased` com quantidade |
| Evento com actor_id NULL (cron) | Exibe "Sistema" com ícone de engrenagem |
| Paginação: 51 eventos, página 2 | Exibe evento 51 corretamente |
| Filtro por tipo "Equipe" | Apenas eventos member_* aparecem |
| Filtro por usuário "Sistema" | Apenas eventos com actor_id NULL |
| Inserção direta via REST API | 403 — sem policy de INSERT |
| Evento com 91 dias | Removido pelo cron — não aparece |
