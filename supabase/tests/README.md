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

- `terms_acceptance_monotonic_test.sql` — cobre `record_terms_acceptance` (migrations 589 e 601): o
  perfil só AVANÇA (aba velha não desfaz o aceite novo), ordenação `COLLATE "C"` das versões
  (`2026-10 < 2026-10b < 2026-11`), versão FORJADA ou mal formada recusada (`9999-99-accept`, mês 13,
  sufixo de dia, 2 meses à frente; o próximo mês segue aceito) e os controles negativos (UPDATE direto
  de `terms_version`/`accepted_terms_at` como `authenticated` é bloqueado PELO TRIGGER — a mensagem é
  conferida —, em transação própria, com controle positivo de uma coluna livre). Usa só a conta de
  teste (`55d5c7d9…`, org "DizPara Admin"); já traz seus próprios `BEGIN`/`ROLLBACK`. Todos os
  resultados saem por `SELECT` (stdout). Para testar uma migration nova antes de aplicar: abra um
  `BEGIN;`, cole a migration e depois este arquivo a partir do primeiro `BEGIN;` — o `ROLLBACK`
  dele desfaz tudo (o dry-run da 601 foi feito assim, com os privilégios das 4 roles conferidos).

- `whatsapp_lead_identities_test.sql` — cobre as migrations 602 e 603 (BSUID): privilégios da tabela
  `lead_whatsapp_identities` (só `service_role` escreve; `anon`/PUBLIC nem leem), isolamento por org e herança da
  visibilidade de `leads` (R1-R6), `whatsapp_messages` aceitando mensagem sem telefone **só com BSUID** e continuando a
  aceitar a de sempre (M1-M4), e `erase_lead_data` apagando identidades e mensagens por BSUID (inclusive `lead_id`
  NULL e BSUID pai) sem tocar vizinho nem outra org (E1-E9). **Self-contido**: orgs, usuários, leads e mensagens
  efêmeros (nada na org real). ATENÇÃO: a conta de teste `55d5c7d9…` é **admin de plataforma**, então NÃO serve para
  provar isolamento entre orgs (a policy a deixa ler tudo de propósito) — o teste usa usuários efêmeros não-admin e
  só usa a conta real no R4. Para o dry-run das migrations: `BEGIN;`, cole a 602, a 603 e este arquivo a partir do
  primeiro `CREATE TEMP TABLE`; o `ROLLBACK` dele desfaz tudo (o dry-run da 602/603 foi feito assim: 33 PASS).

- `terms_notices_test.sql` — cobre a migration 604 (prova do aviso de mudança dos Termos/Política): privilégios
  (`anon`/`authenticated` nada; `service_role` lê/insere/atualiza), RLS ligada, a **reserva antes de enviar** (índice
  único parcial em `sending`/`sent`: 2ª reserva dá 23505, `failed` libera nova reserva, falhas se repetem), `version`
  mal formada recusada, FK `ON DELETE CASCADE` e `authenticated` barrado com 42501 (P1, R1, U1-U4, V1, C1, A1).
  Usa só a conta de teste e termina em `ROLLBACK`; para o dry-run da migration, cole a 604 e depois este arquivo sem o
  primeiro `BEGIN;` dentro de uma transação (9 PASS).

Para rodar: abra uma transação (`BEGIN;`), cole o script, confira a tabela de
resultados (`_r` ou `_r2`, conforme o script), e sempre finalize com
`ROLLBACK;` (nunca `COMMIT`).
