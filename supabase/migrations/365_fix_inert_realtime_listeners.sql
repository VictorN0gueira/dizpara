-- Ultimate Code Review — Fase 2.15 (MÉDIO): 7 listeners de Realtime inertes.
--
-- O frontend já assina postgres_changes para estas 7 tabelas, mas nenhuma
-- delas nunca foi adicionada à publicação supabase_realtime — os listeners
-- existem e não têm erro nenhum, só nunca recebem evento algum:
--   - campaign_steps, campaign_events   (CampaignDetail.tsx)
--   - profiles, organizations, subscriptions (OrgContext.tsx — o poll de
--     45s no mesmo arquivo existe justamente "porque o postgres_changes se
--     perde"; com a publicação corrigida, mudança de role/suspensão de org/
--     status de assinatura passam a propagar ao vivo, sem esperar o poll)
--   - whatsapp_instances, email_configs (AdminOrgDetail.tsx, painel SuperAdmin)
--
-- Sem REPLICA IDENTITY FULL — nenhum destes casos de uso precisa do valor
-- ANTES da mudança (são todos "algo mudou, refetch", não diff de campos), e
-- deixar no padrão (só chave primária) é a opção mais conservadora quanto a
-- DELETE (evita reabrir a mesma discussão do achado 2.14 para estas tabelas
-- sem necessidade real).

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'campaign_steps'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.campaign_steps;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'campaign_events'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.campaign_events;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'profiles'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.profiles;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'organizations'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.organizations;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'subscriptions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.subscriptions;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'whatsapp_instances'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.whatsapp_instances;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'email_configs'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.email_configs;
  END IF;
END $$;
