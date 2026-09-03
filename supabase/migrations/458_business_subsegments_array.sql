-- Migration 458 — Especialidade múltipla (business_subsegment vira array)
--
-- Ver docs/superpowers/specs/2026-09-02-multi-specialty-tech-segment-design.md.
--
-- organizations.business_subsegment (text, valor único) vira
-- business_subsegments (text[]) — usuário pode marcar mais de uma
-- especialidade dentro do segmento escolhido. business_subsegment_custom
-- continua texto único (só um campo de "Outro" livre por vez, mesmo com
-- "outro" misturado a especialidades fixas no array).

-- ============================================================
-- 1. Nova coluna array + backfill do valor único existente + remoção da antiga
-- ============================================================
alter table public.organizations
  add column business_subsegments text[];

update public.organizations
set business_subsegments = array[business_subsegment]
where business_subsegment is not null;

alter table public.organizations
  drop column business_subsegment;

-- ============================================================
-- 2. RPC update_org_business_context: p_subsegment (text) -> p_subsegments (text[])
--
-- CREATE OR REPLACE não permite mudar o tipo de um parâmetro — precisa
-- DROP explícito da assinatura antiga primeiro, senão o Postgres cria uma
-- SEGUNDA função sobrecarregada (mesmo nome, assinatura diferente) e o
-- PostgREST passa a recusar a chamada com erro de overload ambíguo
-- (PGRST203) — já aconteceu de verdade neste projeto antes.
-- ============================================================
drop function if exists public.update_org_business_context(text, text, text, text, text);

create or replace function public.update_org_business_context(
  p_segment text,
  p_segment_custom text,
  p_subsegments text[],
  p_subsegment_custom text,
  p_description text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id uuid;
begin
  v_org_id := public.my_org_id();
  if v_org_id is null then
    raise exception 'Sem organizacao ativa';
  end if;

  if not exists (
    select 1 from public.profiles
    where id = auth.uid() and org_id = v_org_id and role = 'owner'
  ) then
    raise exception 'Apenas o dono da organizacao pode alterar o segmento e a descricao do negocio';
  end if;

  if p_segment_custom is not null and length(p_segment_custom) > 60 then
    raise exception 'Segmento customizado deve ter no maximo 60 caracteres' using errcode = 'check_violation';
  end if;
  if p_subsegment_custom is not null and length(p_subsegment_custom) > 60 then
    raise exception 'Sub-segmento customizado deve ter no maximo 60 caracteres' using errcode = 'check_violation';
  end if;
  if p_description is not null and length(p_description) > 300 then
    raise exception 'Descricao do negocio deve ter no maximo 300 caracteres' using errcode = 'check_violation';
  end if;

  update public.organizations
  set business_segment = p_segment,
      business_segment_custom = p_segment_custom,
      business_subsegments = p_subsegments,
      business_subsegment_custom = p_subsegment_custom,
      business_description = p_description
  where id = v_org_id;

  update public.profiles
  set niche = p_segment
  where id = auth.uid();

  return jsonb_build_object('ok', true, 'org_id', v_org_id);
end;
$$;

grant execute on function public.update_org_business_context(text, text, text[], text, text) to authenticated;
