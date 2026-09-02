-- Migration 457 — Contexto de negócio da organização para IA de qualificação
--
-- Ver docs/superpowers/specs/2026-09-02-business-context-ai-design.md.
--
-- Adiciona segmento/sub-segmento (com opção "outro" em texto livre) e uma
-- descrição livre do negócio em `organizations` — usados pelas 3 Edge
-- Functions de qualificação por IA (qualify-leads-manual,
-- classify-lead-responses, trigger-processor) para dar contexto real sobre
-- o ramo de atuação do cliente, em vez de um prompt genérico pra qualquer
-- segmento.
--
-- Por que em organizations e não em profiles (onde já existe profiles.niche
-- hoje): as 3 Edge Functions resolvem contexto por org_id, e o negócio
-- pertence à conta inteira, não a um usuário. profiles.niche é MANTIDO
-- (decisão do usuário) e passa a ser espelhado a cada edição pelas RPCs
-- abaixo — evita tocar em OnboardingChecklist.tsx/TeamSection.tsx agora
-- (OnboardingChecklist ganha uma chamada extra na Tarefa 9, mas continua
-- lendo/escrevendo profiles.niche como hoje).

-- ============================================================
-- 1. Novas colunas em organizations
-- ============================================================
alter table public.organizations
  add column business_segment text,
  add column business_segment_custom text,
  add column business_subsegment text,
  add column business_subsegment_custom text,
  add column business_description text;

alter table public.organizations
  add constraint business_segment_custom_length check (char_length(business_segment_custom) <= 60),
  add constraint business_subsegment_custom_length check (char_length(business_subsegment_custom) <= 60),
  add constraint business_description_length check (char_length(business_description) <= 300);

-- ============================================================
-- 2. Backfill: copia profiles.niche do dono pra organizations.business_segment
--    (sub-segmento e descrição não têm equivalente hoje — ficam NULL)
-- ============================================================
update public.organizations o
set business_segment = p.niche
from public.profiles p
where p.org_id = o.id
  and p.role = 'owner'
  and p.niche is not null;

-- ============================================================
-- 3. RPC completa — usada por Settings.tsx (formulário com os 5 campos).
--    Só o dono da organização pode chamar. Espelha o segmento em
--    profiles.niche do próprio dono (quem chama já foi confirmado owner).
-- ============================================================
create or replace function public.update_org_business_context(
  p_segment text,
  p_segment_custom text,
  p_subsegment text,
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
      business_subsegment = p_subsegment,
      business_subsegment_custom = p_subsegment_custom,
      business_description = p_description
  where id = v_org_id;

  update public.profiles
  set niche = p_segment
  where id = auth.uid();

  return jsonb_build_object('ok', true, 'org_id', v_org_id);
end;
$$;

grant execute on function public.update_org_business_context(text, text, text, text, text) to authenticated;

-- ============================================================
-- 4. RPC parcial — usada só pelo seletor do OnboardingChecklist (só
--    conhece o segmento, nunca sub-segmento/descrição). NÃO sobrescreve
--    os outros 4 campos — evita apagar dado já preenchido em Configurações
--    se o dono usar os dois seletores em momentos diferentes.
-- ============================================================
create or replace function public.update_org_business_segment(p_segment text)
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
    raise exception 'Apenas o dono da organizacao pode alterar o segmento';
  end if;

  update public.organizations
  set business_segment = p_segment
  where id = v_org_id;

  update public.profiles
  set niche = p_segment
  where id = auth.uid();

  return jsonb_build_object('ok', true, 'org_id', v_org_id);
end;
$$;

grant execute on function public.update_org_business_segment(text) to authenticated;
