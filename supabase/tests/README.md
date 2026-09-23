# Testes SQL manuais

Scripts de regressão para políticas RLS/RPCs sensíveis que não rodam em CI — são
executados manualmente via `psql` contra o banco (local ou, com cuidado, produção),
dentro de uma transação com `ROLLBACK` no final.

- `team_security_test.sql` — cobre `update_member_role` e RPCs de gestão de equipe
  (bloqueio de escalonamento pra `owner`, isolamento entre orgs). Usa UUIDs fixos de
  uma org de teste; ajuste-os se essa org for removida.
- `wa_unrestricted_meta_gate_test.sql` — cobre `enforce_wa_unrestricted_mode_gate`
  (migration 529): chip `meta_official` nunca pode entrar em Modo Livre
  (`risk_profile='livre'`), mesmo com aceite de termo válido; chip `evolution`
  continua funcionando normalmente (com e sem aceite). Self-contido — cria sua
  própria org/instâncias efêmeras dentro da transação, só depende de 1 linha
  qualquer de `auth.users` (FK obrigatória de `terms_acceptances.user_id`).

Para rodar: abra uma transação (`BEGIN;`), cole o script, confira a tabela de
resultados (`_r` ou `_r2`, conforme o script), e sempre finalize com
`ROLLBACK;` (nunca `COMMIT`).
