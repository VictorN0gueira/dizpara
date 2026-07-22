-- Migration 270: Grupos de WhatsApp como destinatário de campanha
--
-- Fase 1 do projeto "campanhas para grupos de WhatsApp". Introduz:
--   1) public.whatsapp_groups — catálogo de grupos sincronizados da Evolution API
--      por instância (nome, foto, contagem de participantes, flags de anúncio/favorito).
--   2) campaign_recipients passa a ser polimórfico: cada linha representa um
--      destinatário do tipo 'lead' (comportamento atual, lead_id obrigatório) OU
--      'wa_group' (novo, group_jid obrigatório, sem lead_id).
--
-- Verificado antes desta migration: a RPC claim_campaign_recipients (definição
-- vigente em 222_faster_stuck_recovery.sql, overload de 6 parâmetros) retorna
-- TABLE(id uuid, lead_id uuid) sem NOT NULL e sem join em leads; nenhum WHERE
-- dela depende de lead_id. Portanto ela funciona sem alteração com lead_id NULL
-- (recipients do tipo 'wa_group'). Não foi alterada nesta migration.
--
-- Também verificado: nenhum trigger, view ou FK existente sobre
-- campaign_recipients depende de lead_id ser NOT NULL (067, 076, 131 revisados).
-- O índice único (campaign_id, lead_id) continua válido — NULLs não colidem
-- entre si em índices únicos do Postgres.

-- ============================================================
-- 1) whatsapp_groups — catálogo de grupos sincronizados
-- ============================================================
create table if not exists public.whatsapp_groups (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references public.organizations(id) on delete cascade,
  instance_id       uuid not null references public.whatsapp_instances(id) on delete cascade,
  group_jid         text not null,
  name              text not null,
  picture_url       text,
  participant_count integer,
  is_announce       boolean not null default false,
  is_favorite       boolean not null default false,
  last_synced_at    timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (instance_id, group_jid)
);

create index if not exists idx_whatsapp_groups_org_id on public.whatsapp_groups(org_id);

alter table public.whatsapp_groups enable row level security;

create policy "isolamento_org" on public.whatsapp_groups
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

create trigger touch_whatsapp_groups_updated_at
  before update on public.whatsapp_groups
  for each row execute function public.touch_updated_at();

-- ============================================================
-- 2) campaign_recipients — destinatário polimórfico (lead ou grupo)
-- ============================================================
alter table public.campaign_recipients alter column lead_id drop not null;

alter table public.campaign_recipients
  add column recipient_type text not null default 'lead',
  add column group_jid text,
  add column group_name text;

alter table public.campaign_recipients
  add constraint campaign_recipients_recipient_type_chk check (recipient_type in ('lead', 'wa_group'));

alter table public.campaign_recipients
  add constraint campaign_recipients_target_chk check (
    (recipient_type = 'lead' and lead_id is not null and group_jid is null)
    or
    (recipient_type = 'wa_group' and group_jid is not null and lead_id is null)
  );

-- Dedup para destinatários do tipo grupo: os índices únicos existentes sobre
-- campaign_recipients (campaign_recipients_dedup, uq_campaign_recipients_root,
-- uq_campaign_recipients_step) todos usam lead_id, que é sempre NULL em linhas
-- 'wa_group' — NULL nunca colide com NULL num índice único do Postgres, então
-- nada impedia inserir o mesmo grupo duas vezes na mesma campanha. Índice
-- parcial fecha essa lacuna sem afetar recipients do tipo 'lead'.
create unique index if not exists idx_campaign_recipients_group_dedup
  on public.campaign_recipients (campaign_id, group_jid)
  where group_jid is not null;
