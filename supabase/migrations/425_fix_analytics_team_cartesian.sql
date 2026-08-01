-- Achado 27.14 (Ultimate Code Review, MÉDIO): get_analytics_team (migration
-- 173) fazia LEFT JOIN leads + LEFT JOIN campaigns direto na tabela profiles
-- — produto cartesiano por membro (4.000 leads × 120 campanhas = 480 mil
-- linhas geradas só pra produzir 2 inteiros por linha de profiles, antes do
-- GROUP BY/COUNT DISTINCT colapsar). Fix: pré-agrega leads e campaigns em
-- subqueries por dono ANTES de juntar com profiles — O(leads)+O(campaigns)
-- em vez de O(leads×campaigns) por membro.
--
-- Único caller real: AnalyticsTab.tsx (aba "Equipe").

CREATE OR REPLACE FUNCTION public.get_analytics_team(
  p_start timestamptz,
  p_end   timestamptz
) RETURNS TABLE(
  user_id           uuid,
  member_name       text,
  leads_assigned    bigint,
  campaigns_created bigint
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_org  uuid;
  v_role text;
BEGIN
  SELECT org_id, role INTO v_org, v_role FROM profiles WHERE id = auth.uid();
  IF v_org IS NULL THEN RAISE EXCEPTION 'Perfil não encontrado'; END IF;
  IF v_role NOT IN ('owner', 'admin') THEN RAISE EXCEPTION 'Permissão negada'; END IF;

  RETURN QUERY
  SELECT
    p.id                            AS user_id,
    p.name                          AS member_name,
    COALESCE(lc.cnt, 0::bigint)     AS leads_assigned,
    COALESCE(cc.cnt, 0::bigint)     AS campaigns_created
  FROM profiles p
  LEFT JOIN (
    SELECT l.assigned_to, COUNT(*) AS cnt
    FROM leads l
    WHERE l.org_id = v_org AND l.created_at >= p_start AND l.created_at <= p_end
    GROUP BY l.assigned_to
  ) lc ON lc.assigned_to = p.id
  LEFT JOIN (
    SELECT c.created_by, COUNT(*) AS cnt
    FROM campaigns c
    WHERE c.org_id = v_org AND c.created_at >= p_start AND c.created_at <= p_end
    GROUP BY c.created_by
  ) cc ON cc.created_by = p.id
  WHERE p.org_id = v_org
  ORDER BY COALESCE(lc.cnt, 0::bigint) DESC;
END;
$$;
