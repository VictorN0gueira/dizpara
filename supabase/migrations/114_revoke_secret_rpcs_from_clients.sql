-- SECURITY (crítico): get_smtp_password e get_evolution_key retornam o segredo do
-- vault (senha SMTP / chave Evolution) recebendo só o id, SEM checar ownership.
-- delete_operator_account deleta uma conta por user_id. As três estavam executáveis
-- por anon (SEM login) e authenticated via /rest/v1/rpc/. Um atacante com um id válido
-- (ou outra org logada) extrairia segredos ou deletaria contas.
--
-- A migration 037 assumiu que "my_org_id() retorna null pra anon" protegia — mas estas
-- NÃO usam my_org_id(): pegam o id direto. Logo o gate de 037 não cobria.
--
-- Só edge functions com service_role devem chamá-las (delete-account, send-email,
-- test-smtp, trigger-processor). O frontend NUNCA chama direto (confirmado por grep).
-- Revogamos de anon, authenticated e public; service_role mantém grant explícito.

revoke execute on function public.get_smtp_password(uuid) from anon, authenticated, public;
revoke execute on function public.get_evolution_key(uuid) from anon, authenticated, public;
revoke execute on function public.delete_operator_account(uuid) from anon, authenticated, public;

grant execute on function public.get_smtp_password(uuid) to service_role;
grant execute on function public.get_evolution_key(uuid) to service_role;
grant execute on function public.delete_operator_account(uuid) to service_role;
