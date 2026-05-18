-- Controle de campanha: pausar, retomar, reiniciar.
-- RPCs atômicas com isolamento por org (my_org_id). Pausar/retomar muda só
-- o status; reiniciar zera tudo (recipients voltam pra 'pendente', contadores
-- a zero, timestamps limpos) — usuário aperta "Disparar" depois pra começar.

-- ─── pause_campaign ──────────────────────────────────────────────────────────
-- Aceita só campanhas em 'enviando' (faz sentido pausar enquanto roda).
create or replace function public.pause_campaign(p_id uuid)
returns text                       -- novo status, ou erro
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
  v_org_id uuid := public.my_org_id();
begin
  if v_org_id is null then
    raise exception 'Sem organização ativa' using errcode = 'check_violation';
  end if;

  select status into v_status from public.campaigns
  where id = p_id and org_id = v_org_id;

  if v_status is null then
    raise exception 'Campanha não encontrada' using errcode = 'no_data_found';
  end if;
  if v_status not in ('enviando', 'agendada') then
    raise exception 'Só é possível pausar campanhas em andamento (status atual: %)', v_status
      using errcode = 'check_violation';
  end if;

  update public.campaigns
  set status = 'pausada',
      updated_at = now()
  where id = p_id and org_id = v_org_id;

  return 'pausada';
end;
$$;

-- ─── resume_campaign ─────────────────────────────────────────────────────────
-- Retorna ao status 'enviando'. O caller deve, em seguida, disparar a Edge
-- Function send-email/send-whatsapp pra processar os recipients pendentes que
-- ficaram parados na pausa.
create or replace function public.resume_campaign(p_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
  v_org_id uuid := public.my_org_id();
begin
  if v_org_id is null then
    raise exception 'Sem organização ativa' using errcode = 'check_violation';
  end if;

  select status into v_status from public.campaigns
  where id = p_id and org_id = v_org_id;

  if v_status is null then
    raise exception 'Campanha não encontrada' using errcode = 'no_data_found';
  end if;
  if v_status <> 'pausada' then
    raise exception 'Só é possível retomar campanhas pausadas (status atual: %)', v_status
      using errcode = 'check_violation';
  end if;

  update public.campaigns
  set status = 'enviando',
      updated_at = now()
  where id = p_id and org_id = v_org_id;

  return 'enviando';
end;
$$;

-- ─── restart_campaign ────────────────────────────────────────────────────────
-- Reset completo: recipients voltam pra 'pendente', contadores a zero,
-- started_at/completed_at limpos, sent_today=0. Status vai pra 'rascunho'
-- (usuário precisa apertar "Disparar" pra começar de novo).
create or replace function public.restart_campaign(p_id uuid)
returns int                        -- número de recipients resetados
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
  v_org_id uuid := public.my_org_id();
  v_reset_count int;
begin
  if v_org_id is null then
    raise exception 'Sem organização ativa' using errcode = 'check_violation';
  end if;

  select status into v_status from public.campaigns
  where id = p_id and org_id = v_org_id;

  if v_status is null then
    raise exception 'Campanha não encontrada' using errcode = 'no_data_found';
  end if;
  -- Não permite reiniciar enquanto roda — pause antes
  if v_status = 'enviando' then
    raise exception 'Pause a campanha antes de reiniciar' using errcode = 'check_violation';
  end if;

  -- Reseta TODOS os recipients (não só os falhos)
  update public.campaign_recipients
  set status = 'pendente',
      sent_at = null,
      error_msg = null
  where campaign_id = p_id;
  get diagnostics v_reset_count = row_count;

  -- Reseta a campanha. O trigger campaigns_update_counts já vai zerar
  -- sent_count/failed_count via cascata dos updates acima, mas garantimos
  -- aqui explicitamente pra evitar race com o trigger.
  update public.campaigns
  set status = 'rascunho',
      sent_count = 0,
      failed_count = 0,
      started_at = null,
      completed_at = null,
      sent_today = coalesce(sent_today, 0) - coalesce(sent_today, 0),  -- zera mantendo coluna
      updated_at = now()
  where id = p_id and org_id = v_org_id;

  return v_reset_count;
end;
$$;

-- Permissões: somente authenticated (a função filtra por org via my_org_id())
revoke all on function public.pause_campaign(uuid)   from public, anon;
revoke all on function public.resume_campaign(uuid)  from public, anon;
revoke all on function public.restart_campaign(uuid) from public, anon;
grant execute on function public.pause_campaign(uuid)   to authenticated;
grant execute on function public.resume_campaign(uuid)  to authenticated;
grant execute on function public.restart_campaign(uuid) to authenticated;
