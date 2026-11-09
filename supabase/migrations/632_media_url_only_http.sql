-- 632: `media_url` de campanha, de passo de sequência e de template de plataforma só aceita http(s) (achado de segurança, 2026-11-09)
--
-- CAUSA RAIZ: nada no banco restringia `campaigns.media_url` (nem `campaign_steps`, nem `platform_campaign_templates`). A tela de detalhes da
-- campanha (CampaignDetail.tsx) usava o valor em `<a href={url}>`, e o React 18 NÃO bloqueia `javascript:` em `href` (só o 19 bloqueia),
-- enquanto o CSP do site tem `script-src 'unsafe-inline'`. Um membro da organização que cria campanha podia gravar
-- `javascript:...` como mídia e, quando o dono abrisse a campanha e clicasse em "Baixar", o script rodaria com a sessão do dono (escalada
-- de membro para dono dentro da mesma organização). Descoberto ao revisar uma captura de tela do dono mostrando "Baixar" para
-- `http://kong:8000/x.png` (mídia que o guard de mídia havia descartado).
--
-- FIX em camadas: (1) a tela passou a usar `safeHttpUrl` (src/shared/lib/safeUrl.ts) e o componente CampaignMediaPreview, que nunca põe
-- esquema diferente de http(s) em `href`/`src`; (2) esta migration impede que o dado ruim entre. A API pública já validava (automações:
-- isHttpUrl; campanhas: media_url nem é aceito), então o único caminho aberto era o PostgREST direto pela tela.
--
-- Estado vivo conferido em 2026-11-09 antes de escrever: 0 linhas com `media_url` preenchido nas três tabelas, então a regra não invalida
-- dado existente. O predicado aceita NULL e '' (a tela grava '' quando o usuário apaga o campo). `NOT VALID` + `VALIDATE` para não segurar
-- lock longo caso alguma instância de teste/instalação nova tenha dados.
--
-- Idempotente: pode ser reaplicada. Não toca `triggers.action_payload` (jsonb): lá a tela só mostra o valor num campo de texto, nunca em
-- `href`, e a API de automações já recusa o que não for http(s).

DO $$
DECLARE
  v_tabela text;
  v_nome   text;
BEGIN
  FOREACH v_tabela IN ARRAY ARRAY['campaigns', 'campaign_steps', 'platform_campaign_templates'] LOOP
    IF to_regclass('public.' || v_tabela) IS NULL THEN
      RAISE EXCEPTION 'migration 632: tabela public.% não existe (esperada em produção)', v_tabela;
    END IF;

    v_nome := v_tabela || '_media_url_http_chk';
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = v_nome AND conrelid = ('public.' || v_tabela)::regclass) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (media_url IS NULL OR media_url = '''' OR media_url ~* ''^https?://'') NOT VALID',
        v_tabela, v_nome
      );
    END IF;
    EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', v_tabela, v_nome);
  END LOOP;
END $$;
