-- 633: `leads.website` e `platform_campaign_templates.cta_url` só aceitam http(s) (achados de segurança, 2026-11-09, mesma classe da 632)
--
-- CAUSA RAIZ (leads.website): nada no banco restringia a coluna. A RLS de `leads` (migration 247, `leads_member_read_write`) deixa QUALQUER
-- membro da organização gravar em qualquer lead da org, direto pelo PostgREST, e o app usava o valor em `<a href={lead.website}>` (detalhe
-- do lead e linha da lista). O React 18 NÃO bloqueia `javascript:` em `href` e o CSP do site tem `script-src 'unsafe-inline'`: um membro
-- gravava `javascript:...` no site de um lead e, quando o dono ou um admin abrisse o lead e clicasse no site, o script rodaria com a
-- sessão dele (escalada de membro para dono dentro da mesma organização). O zod `z.string().url()` do formulário aceita `javascript:` e só
-- existe no cliente; a API pública já validava http(s) (`s.url`).
--
-- CAUSA RAIZ (platform_campaign_templates.cta_url): o link do botão do e-mail de campanha de plataforma vai em `<a href="...">` no e-mail
-- enviado aos leads (send-platform-campaign lê a coluna) e na prévia do admin (um `<iframe srcDoc>` que herda a origem do app). Só admin
-- de plataforma escreve nessa tabela, então não há escalada entre organizações; mesmo assim um `javascript:` ali é dado inválido que a
-- tela e o e-mail não devem carregar.
--
-- FIX em camadas: (1) a tela usa `safeHttpUrl` (src/shared/lib/safeUrl.ts) em LeadDetailModal e LeadRow, e a prévia da campanha de
-- plataforma ganhou `sandbox`; (2) o formulário do lead e a importação CSV/Sheets gravam só o que sai de `normalizeWebsiteInput` (http(s),
-- ou https:// acrescentado quando falta o esquema) e o formulário de template valida o link ao salvar; (3) esta migration impede que o dado
-- ruim entre por qualquer outro caminho (inclusive a Edge Function de envio, que lê `cta_url` do banco).
--
-- Estado vivo conferido em 2026-11-09 antes de escrever: leads, 508 com site, 0 sem `http(s)://` e 0 com esquema perigoso; `leads` é a
-- ÚNICA tabela do schema public com coluna `website`. Escritores conhecidos de `leads.website`: Google Places (collect-leads, sempre com
-- esquema), API (`s.url`), formulário e importação (normalizam), nó `update_field` do flow-processor (a allowlist não inclui `website`).
-- O predicado aceita NULL e '' (a tela grava null quando o campo fica vazio) e não aceita espaço antes do esquema: os escritores já
-- cortam as pontas.
--
-- `leads` é tabela quente: o ADD CONSTRAINT pede ACCESS EXCLUSIVE por um instante, então `lock_timeout` de 5 s faz a migration FALHAR (e
-- poder ser reaplicada) em vez de enfileirar todas as consultas atrás de uma transação longa. O ADD (`NOT VALID`) e o VALIDATE são
-- comandos SEPARADOS de propósito: dentro do mesmo bloco `DO` seria uma transação só, e o ACCESS EXCLUSIVE do ADD valeria até o fim da
-- validação (a 632 tem esse padrão; com a tabela pequena de então era irrelevante). Aplicada com psql sem `BEGIN`, cada comando confirma
-- sozinho e o VALIDATE roda só com SHARE UPDATE EXCLUSIVE, que não bloqueia leitura nem escrita.
--
-- Idempotente: pode ser reaplicada.

DO $$
DECLARE
  v_alvo text[];
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);

  -- cada alvo: tabela, coluna, nome da constraint
  FOREACH v_alvo SLICE 1 IN ARRAY ARRAY[
    ARRAY['leads', 'website', 'leads_website_http_chk'],
    ARRAY['platform_campaign_templates', 'cta_url', 'platform_campaign_templates_cta_url_http_chk']
  ] LOOP
    IF to_regclass('public.' || v_alvo[1]) IS NULL THEN
      RAISE EXCEPTION 'migration 633: tabela public.% não existe (esperada em produção)', v_alvo[1];
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = v_alvo[3] AND conrelid = ('public.' || v_alvo[1])::regclass) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (%I IS NULL OR %I = '''' OR %I ~* ''^https?://'') NOT VALID',
        v_alvo[1], v_alvo[3], v_alvo[2], v_alvo[2], v_alvo[2]
      );
    END IF;
  END LOOP;
END $$;

-- Fora do bloco acima (transação própria): valida o que já existia. Sem efeito se já estiver validada.
ALTER TABLE public.leads VALIDATE CONSTRAINT leads_website_http_chk;
ALTER TABLE public.platform_campaign_templates VALIDATE CONSTRAINT platform_campaign_templates_cta_url_http_chk;
