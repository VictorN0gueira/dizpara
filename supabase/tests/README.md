# Testes SQL manuais

Scripts de regressão para políticas RLS/RPCs sensíveis que não rodam em CI — são
executados manualmente via `psql` contra o banco (local ou, com cuidado, produção),
dentro de uma transação com `ROLLBACK` no final.

- `team_security_test.sql` — cobre `update_member_role` e RPCs de gestão de equipe
  (bloqueio de escalonamento pra `owner`, isolamento entre orgs). Usa UUIDs fixos de
  uma org de teste; ajuste-os se essa org for removida.

Para rodar: abra uma transação (`BEGIN;`), cole o script, confira a tabela `_r`
com os resultados, e sempre finalize com `ROLLBACK;` (nunca `COMMIT`).
