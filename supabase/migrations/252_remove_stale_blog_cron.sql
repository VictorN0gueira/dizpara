-- Migration 252: remove cron job duplicado e morto de geração de blog post
--
-- 'dizpara-generate-blog-post' existia em DOBRO: jobid 20 (migration
-- 164/165) apontava direto pro projeto antigo do Supabase Cloud
-- (ekexwfgkvimblauzuybn.supabase.co) com token hardcoded — órfão desde a
-- migração para self-hosted. jobid 34 (migration 230, fix_self_hosted_urls)
-- é a versão correta, via trigger_blog_post() (URL dinâmica de
-- _system_config). O job antigo nunca foi removido quando o novo foi
-- criado — toda segunda-feira às 11h os dois disparavam juntos.

SELECT cron.unschedule(jobid)
FROM cron.job
WHERE jobname = 'dizpara-generate-blog-post'
  AND command LIKE '%ekexwfgkvimblauzuybn%';
