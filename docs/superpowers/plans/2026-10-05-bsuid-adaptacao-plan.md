# Adaptação ao BSUID da Meta — Plano de Implementação

> **Para quem executa:** uma task por vez, nesta ordem (os arquivos se sobrepõem; nada de paralelismo). Cada task começa pelo teste golden de não-regressão (Task 2) e termina com ele verde. Ver a regra de ouro na §2b do spec.

**Goal:** o DizPara continua identificando, correlacionando e respondendo leads do WhatsApp oficial quando a Meta omite o telefone (BSUID), **sem mudar nada do que funciona hoje por telefone**.

**Architecture:** tabela lateral `lead_whatsapp_identities` + módulo novo `_shared/whatsapp/lead-identity.ts` chamado *ao lado* das cópias existentes de `findLead` (intactas); envio por BSUID via campo aditivo `recipientBsuid?` em `provider.ts`; todo código novo de runtime atrás de interruptores de ambiente desligados por padrão (`BSUID_SUPPORT`, `BSUID_CAPTURE_STATUSES`).

**Tech stack:** Deno (Edge Functions), Postgres/PostgREST, React/Vite, Vitest, `deno test`.

**Spec:** [2026-10-05-bsuid-adaptacao-design.md](../specs/2026-10-05-bsuid-adaptacao-design.md) (aprovado pelo dono em 2026-10-06).

## Global Constraints

- **Telefone presente ⇒ caminho de hoje, byte a byte.** BSUID só onde hoje a mensagem seria descartada ou o envio falharia.
- Mudanças **aditivas**; nenhuma refatoração das 5 cópias de `findLead`; `provider.ts` mantém `to` e o corpo atual; `window-check` mantém telefone → `lead_id` e só acrescenta BSUID em 3º; histórico de 72h da IA continua por `phone`; **Evolution (`whatsapp-webhook`) intocado**; `flow-processor` "sucesso sem destino" **não muda**.
- Tudo novo é best-effort em `try/catch` com timeout de 2 s, **depois** do processamento atual; falha só vira `console.warn` (sem BSUID/username em log persistente).
- Interruptores desligados por padrão; ligar só depois da prova ao vivo, `BSUID_CAPTURE_STATUSES` por último.
- Migrations: dry-run `BEGIN;`/`ROLLBACK;` antes de aplicar; `REVOKE ALL … FROM PUBLIC, anon, authenticated` explícito em tabela/função nova e conferência com `has_*_privilege`; funções reescritas partem da definição **viva** (`pg_get_functiondef`).
- Sempre `org_id` e `lgpd_erased_at IS NULL` em leituras novas de `leads`; checar `.error` do PostgREST em toda escrita.
- `committed` ≠ `deployed`: deploy só com OK do dono; auditoria por `md5sum` de **todo** `_shared` (CRLF normalizado); `deno.lock` nunca entra em commit; commit sempre com pathspec explícito.
- Horário de Brasília em qualquer texto para o cliente; comentários e commits em português.

## Review Focus (o que os testes das tasks não exercitam sozinhos)

1. **Regressão do caminho por telefone** (inbound, opt-out, automações, IA, janela de 24h, envio, campanhas) — coberta pelo golden da Task 2 e reaberta na Task 30.
2. **"PARAR" vindo só com BSUID** deve descadastrar e persistir (e nunca descadastrar o lead errado).
3. **Vazamento entre organizações**: BSUID de uma org nunca casa lead de outra.
4. **LGPD**: BSUID/username/mensagens por BSUID some em `erase_lead_data`, entra no export, não vai a log persistente.
5. **Interruptor desligado = produção de hoje**, inclusive custo (0 consultas novas).

## Estado

| Task | Situação |
|---|---|
| 1 | **Concluída (2026-10-07)** — ver resultado abaixo |
| 2 | **Concluída (2026-10-07)** — ver "Resultado da Task 2" |
| 3 | **Concluída (2026-10-07)** — `_shared/whatsapp/bsuid-flags.ts` + 5 testes (só o valor exato `on` liga; `BSUID_SUPPORT` desligado desliga tudo; falha ao ler o ambiente = desligado); `deno check` limpo |
| 4 | **Concluída (2026-10-07)** — ver "Resultado da Task 4" |
| 5 | **Concluída (2026-10-07)** — `supabase/migrations/602_whatsapp_lead_identities.sql` (escrita, dry-run OK, **NÃO aplicada**) |
| 6 | **Concluída (2026-10-07)** — `supabase/migrations/603_erase_lead_data_whatsapp_identities.sql` (escrita a partir da definição viva, dry-run OK, **NÃO aplicada**) |
| 7 | **Concluída (2026-10-07)** — `supabase/tests/whatsapp_lead_identities_test.sql` + dry-run em produção: **33 PASS, 0 FAIL, 0 SKIP**, nada persistiu |
| 8 | **Aguardando OK do dono** (aplicar 602 e 603 em produção) |
| 9 | **Concluída (2026-10-07)** — `_shared/whatsapp/lead-identity.ts` (`findLeadByIdentity` + `linkIdentity`) + testes; interruptor desligado = 0 consultas |
| 10 – 12 | **Concluídas (2026-10-07)** — ver "Resultado das Tasks 10-12" |
| 13 – 14 | **Concluídas (2026-10-07)** — ver "Resultado das Tasks 13-18" |
| 15 – 17 | **Concluídas (2026-10-07)** — ver "Resultado das Tasks 13-18" |
| 18 | **Concluída (2026-10-07)** — ver "Resultado das Tasks 13-18" |
| 19 – 20 | **Concluídas (2026-10-07)** — `window-check.ts` (`phone` aceita null, `bsuid?` como ÚLTIMO passo e SÓ sem telefone) e `record-outbound.ts` (`phone?` nulo, `bsuid?`/`parentBsuid?` gravados só quando informados; sem eles as chaves do INSERT são exatamente as de sempre — teste trava a lista) |
| 21 | **Concluída (2026-10-07)** — `provider.ts` (`to?` + `recipientBsuid?`; `to` definido, mesmo vazio, = corpo de hoje; só sem `to` vai `recipient_type: "individual"` + `recipient`; sem nenhum falha ANTES da rede, sem buscar o token) e `meta-dispatch.ts` (repassa nos 3 modos e na janela de 24h). Goldens do corpo por telefone intactos. |
| 22 | **Concluída (2026-10-07)** — `_shared/whatsapp/recipient-resolve.ts`: `resolveMetaRecipient` (telefone válido SEMPRE vence; sem BSUID_SUPPORT só o ramo de telefone; ignora identidade substituída; prefere a da MESMA WABA, senão a mais recente; se for de outra WABA e tiver BSUID pai, usa o pai; BSUID nunca passa por `normalizeBrazilianPhone`), `loadLeadIdentities`, `resolveBsuidFallback` (telefone válido ou interruptor desligado = null com ZERO consultas) e `resolveBsuidForPhonelessLead` (resolve a instância sozinho: só Meta; Evolution nunca recebe BSUID) |
| 23 | **Concluída (2026-10-07)** — `error_kind` **`bsuid_unsupported`** (erro 131062): `meta-errors.ts`, `send-errors.ts` (union + rótulo), `retry-policy.ts` (permanente) e os 3 espelhos do frontend (`database.ts`, `recipientErrorMeta.tsx`, `retryEligibility.ts`); `tsc -b` limpo; **teste de paridade novo** `src/shared/lib/errorKindParity.test.ts` (todo kind WhatsApp/e-mail do backend precisa existir no `RecipientErrorKind`; mutação provou que falha sem o espelho) |
| 24 | **Concluída (2026-10-07)** — `send-whatsapp/index.ts`, os DOIS laços (multi-instância e legado): só instância Meta + `BSUID_SUPPORT` ligado + lead sem telefone válido; as 3 guardas de telefone (`missing_phone`, `invalid_number`, `invalid_phone`) viram "e não há destinatário BSUID"; `to` vira `undefined` e vai `recipientBsuid`; `recordOutbound` com `phone: null` + `bsuid`. Diff de 49 linhas a mais/12 a menos; `deno check` = os mesmos 9 erros pré-existentes; boot do módulo OK. **Sem harness de teste ponta a ponta para `send-whatsapp` (3600 linhas, `Deno.serve` no escopo do módulo) — a revisão independente da Task 30 deve olhar este diff linha a linha.** |
| 25 | **Concluída (2026-10-07)** — `trigger-processor` e `flow-processor` juntos (regra do motor irmão). Descoberta: os DOIS paravam ANTES do ramo Meta quando `lead.phone` é vazio (`if (!lead.phone) return` / `hasDestination = !!lead.phone`), então um lead só-BSUID nunca chegaria ao envio — por isso o passo `resolveBsuidForPhonelessLead` (só Meta + identidade; interruptor desligado = `return`/`hasDestination` exatamente como hoje, sem consulta). No ramo Meta, telefone presente mas inválido também cai no BSUID. `waba_id` entra no `select` da instância. Type-check = baseline (56 e 95 erros pré-existentes). |
| 26 | **Concluída por decisão (2026-10-07), sem alteração de código** — mapeamento: a audiência exige `phone` em (a) `CampaignCreateModal.tsx` (UI, canal WhatsApp) e (b) `supabase/migrations/451_…` (materialização de campanhas agendadas, `l.phone IS NOT NULL`). **Ruling:** não alterar. Identidades só nascem de leads que JÁ têm telefone (D3 impede criar lead só-BSUID) e o telefone continua no CRM; reescrever uma função SQL grande por valor ~nulo seria risco sem ganho. O motor de envio já está pronto para o lead que chegar à fila sem telefone (ex.: telefone apagado depois). Custo se errado: um lead que perdeu o telefone não entra em audiências NOVAS (as campanhas que já o incluem enviam). Reabrir se o dono quiser. |
| 27 | **Concluída (2026-10-07)** — `DbWhatsAppMessage.phone` agora `string \| null` (+ `contact_bsuid?`/`contact_parent_bsuid?`); hook único `src/shared/hooks/useLeadWhatsappIdentity.ts` (chave `['lead-whatsapp-identity', leadId]`; **só** `username, superseded_at, last_seen_at` — o BSUID nunca chega ao navegador, travado por teste; falha da consulta = tela como antes); `LeadDetailModal`: linha `@username` nos contatos e a seção "Respostas de WhatsApp" + histórico passam a aparecer também para lead com identidade e SEM telefone (o botão "Responder no WhatsApp" continua exigindo telefone). **Auditoria de quem lê `whatsapp_messages.phone`:** frontend só tipo; Edge Functions leem por `lead_id` (`classify-lead-responses`, `qualify-leads-manual`, `advance-sequence`, follow-up) — nada depende de `phone` não nulo; o Evolution segue por telefone. `tsc -b` limpo; 7 testes novos. |
| 28 | **Concluída (2026-10-07)** — `export-user-data` passa a incluir `contact_bsuid`/`contact_parent_bsuid` nas mensagens e uma seção nova `whatsapp_identities` (nunca de outra org; não depende do interruptor), via `_shared/whatsapp/lgpd-export.ts`; **o export não regride**: sem a migration 602 a consulta de mensagens é refeita com as colunas de sempre e as identidades saem vazias. 6 testes novos; 0 erros de tipo; boot OK. **Ruling — `data-subject-request` NÃO é estendido para `username`:** é endpoint público cuja única posse confirmada é a do e-mail; aceitar match por username reabriria exatamente o ataque que a revisão 4.1 fechou para telefone (submeter o próprio e-mail + o identificador de um estranho). Limitação a documentar na Política (Task 29): titular que só é conhecido por username exerce o direito pelo canal do DPO/suporte; o `erase_lead_data` (603) já apaga as identidades quando o lead é apagado por e-mail ou telefone. Custo se errado: titular só-username precisa de um pedido manual. |
| 29 | **Rascunho pronto (2026-10-07), PUBLICAÇÃO aguardando OK do jurídico e do dono** — `docs/superpowers/plans/2026-10-05-bsuid-textos-legais-rascunho.md` (texto exato de Política §2/§5/§8/§9 e Ajuda, constantes e testes a atualizar no mesmo commit, 4 pontos para o jurídico, tabela de fato-checagem afirmação × evidência). **`TERMS_VERSION` NÃO foi alterado e nenhuma página foi editada.** |
| 30 | **Concluída (2026-10-07) — 3 revisões independentes, 0 CRITICAL e 0 HIGH nas três; todos os achados reais corrigidos com teste primeiro** (código: 1 MEDIUM + 7 LOW; banco: 2 MEDIUM + 9 LOW/INFO; segurança: 1 MEDIUM + 8 LOW). Detalhe e triagem abaixo. Suítes depois das correções: Deno **1909 verdes, 0 falhas**; `deno check` só com os 5 erros pré-existentes de `interactive-intent.ts`; **dry-run em produção das 602/603 corrigidas + teste SQL: 46 PASS, 0 FAIL, estado antes == depois**; guarda da 603 provada em produção (603 sozinha aborta com `aplique a 602 antes` e o hash de `erase_lead_data` não muda). |

**Correções aplicadas na Task 30 (o que mudou, por revisor):**
- **Webhook (`index.ts`, `handle-echo`, `handle-contact-sync`, `handle-history-sync`):** (1) o histórico de 72h da IA passa a filtrar por `lead_id` quando o lead NÃO foi achado pelo telefone (com telefone achando o lead, `phone` byte a byte como antes; testes cobrem os dois casos); (2) `sanitizeBsuid` (3–160 caracteres) valida TODO identificador antes de gravar em `whatsapp_messages`: valor fora do padrão vira `null` e a mensagem é gravada normalmente (antes o CHECK da 602 derrubaria o INSERT depois do dedup e a mensagem sumiria); (3) sem telefone o contato só é aceito com `from_user_id`/`to_user_id` VÁLIDO (BSUID pai sozinho é descartado com o aviso de sempre); (4) vínculos coletados e gravados no fim por `linkIdentities` com **orçamento total de 4 s**, e nos syncs de contatos e histórico **depois** do `completed` do log (não reintroduz o "Sincronizando 0%"); (5) **"PARAR" de contato só-BSUID NÃO identificado** (par ainda não capturado) agora avisa a org por notificação sem nenhum dado pessoal (`unidentified-stop-request.ts`; só nível `optout`, só texto, só com o interruptor ligado) — antes sumia em silêncio e o lead seguia contactável por telefone.
- **`lead-identity.ts`:** o `23505` agora relê `(org_id, bsuid)` e só devolve "ligado" se o vencedor for o MESMO lead (senão conflito); `log-redact.ts` redige BSUID/username **sempre** (a Meta já os manda em todo webhook, então os dumps já os gravavam hoje).
- **Migration 602:** `SET lock_timeout='3s'`/`RESET`; `ENABLE RLS` + `REVOKE` logo depois do `CREATE TABLE`; `DROP POLICY IF EXISTS` (idempotente); **`GRANT SELECT` por coluna sem `bsuid`/`parent_bsuid`** (o BSUID não chega ao navegador por imposição do banco, não por convenção do hook); trigger `BEFORE INSERT` `lead_whatsapp_identities_guard` (identidade só na MESMA org do lead e nunca para lead anonimizado); `NOTIFY pgrst, 'reload schema'`; comentários corrigidos (policy herda a RLS de `leads`, em que todo membro lê todos os leads; "aplicar com `ON_ERROR_STOP`"). **Migration 603:** guarda de pré-requisito (aborta sem a 602), `DELETE` de mensagens por BSUID só se o lead TEM identidades, `REVOKE`/`GRANT` reafirmados e checagem do estado final absoluto. **Runbook** (`deploy-backend-vps.md`): migration com verificação interna exige `psql -v ON_ERROR_STOP=1`, sem `BEGIN`/`COMMIT` no arquivo, fora do horário dos crons.
- **Teste SQL:** 46 casos (eram 33): B (grant por coluna), G (guarda do trigger), X (erase cruzado e em lead sem identidades), D (exclusão de org inteira com identidades e mensagem só-BSUID), S (RLS de mensagem só-BSUID: owner vê, member não); os casos de RLS passaram a filtrar por `username` porque `authenticated` não lê mais `bsuid`.

**Achados do revisor de SEGURANÇA (0 CRITICAL, 0 HIGH, 1 MEDIUM, 8 LOW):** MEDIUM = o "PARAR" não identificado (corrigido acima). LOW corrigidos: BSUID implausível/pai sozinho derrubando INSERT (= DB1/código 3), orçamento dos vínculos (e `completed` do sync atrás do laço), corrida que recria identidade de lead anonimizado (trigger), redação de log só com a flag ligada, grant de coluna, `NOTIFY pgrst`. **Não alterados, com motivo:** (a) FK composta `(lead_id, org_id) → leads(id, org_id)` exigiria `UNIQUE (id, org_id)` na tabela quente `leads`; o mesmo ganho de integridade saiu pelo trigger, sem tocar em `leads`; (b) janela de 24h com BSUID pai (inalcançável: os motores sempre passam `leadId`); (c) **`handle-statuses.ts:107,113` já loga o `wamid`, que embute o telefone em base64** — pré-existente, fora do escopo desta entrega; **follow-up de privacidade para o dono**: trocar o `wamid` por prefixo truncado nesses logs.
**Decisões que continuam do dono:** (1) `OR is_platform_admin()` na policy da 602 deixa o admin de plataforma ler username e `lead_id` de todos os tenants (o BSUID já não); nenhuma tela admin usa a tabela, então pode sair por minimização — **não alterei**; (2) ligar `BSUID_CAPTURE_STATUSES` mais cedo? O revisor de segurança notou que, enquanto os pares não são capturados, um contato que adotar username e pedir "PARAR" só pode ser avisado à org (não descadastrado): o aviso cobre o buraco, mas a cobertura de pares só sobe com a captura ligada.

**Decisões tomadas em 2026-10-07 (o dono delegou: "tome as melhores decisões por mim"):** (1) `OR is_platform_admin()` **removido** da policy da 602 (menor privilégio; nenhuma tela admin lê a tabela; R4 do teste agora exige 0 linhas). Ensaio em produção refeito: 46 PASS, estado antes == depois. (2) `BSUID_CAPTURE_STATUSES`: liga **depois** de `BSUID_SUPPORT` e de medir o custo do caminho básico, ainda na mesma janela de ativação (os pares só sobem com ela ligada). (3) `wamid` no log de erro de `handle-statuses.ts` truncado (6 últimos caracteres), por conter o telefone em base64. (4) Task 29 (textos legais, `2026-10d-accept`) **NÃO publicada**: continua dependendo do OK do jurídico, porque o bump força o re-aceite de todos os clientes, inclusive a cliente real; a delegação do dono não cobre a revisão jurídica.

**Triagem do revisor de código (conferida no código antes de aceitar):**
1. **[MEDIUM] ACEITO — corrigir.** O histórico de 72h entregue à IA (`index.ts` `contactFilter`) filtra por `contact_bsuid` quando não há telefone e por `phone` (o telefone NOVO) quando o lead foi achado só pela identidade: perde a mensagem de campanha enviada POR TELEFONE (que não grava `contact_bsuid`) e o `trigger-processor` usa esse histórico injetado (`hasRecentCampaign`). Correção: quando o lead NÃO foi achado pelo telefone (`!leadByPhone`), filtrar por `lead_id` (já resolvido, escopado por org+instância); com telefone achando o lead, o filtro `phone` de hoje fica byte a byte.
2. **[LOW] ACEITO.** `doLink` devolve `true` em 23505 sem conferir de quem é o BSUID vencedor → reler `(org_id, bsuid)` e só devolver `true` se `lead_id` for o mesmo (senão conflito = `false`).
3. **[LOW] ACEITO.** BSUID pai SOZINHO, sem telefone, viola o CHECK `whatsapp_messages_contact_present_check` (a mensagem seria perdida pelo `inErr` → `continue`). Meta sempre manda `from_user_id`; correção: o caminho sem telefone exige `from_user_id` (webhook) / `to_user_id` (echo); pai sozinho é descartado com o aviso de sempre. NÃO mudar o CHECK da 602 (já passou dry-run). Ajustar o teste de `recordOutbound` que blessava "só o pai" sem telefone.
4. **[LOW] ACEITO.** Comentário da 602 diz "membro só vê o que é seu"; a policy `leads_member_read_write` deixa o membro ler todos os leads da org → corrigir o TEXTO antes de aplicar (comentário imutável depois).
5. **[LOW] ACEITO.** A redação de BSUID/username nos dumps de payload cru só valia com `BSUID_SUPPORT=on`, mas a Meta já manda esses campos em todo payload desde março/2026 → o log persistente já os grava HOJE. Passa a redigir SEMPRE (só muda o texto do log; nenhuma chamada de rede muda).
6. **[LOW] ACEITO.** Descarga dos vínculos pendentes no fim de `handleMessages` sem orçamento total → teto de tempo total como o da captura por status.
7. **[LOW] ACEITO (runbook).** Com `BSUID_SUPPORT=on` e a 602 NÃO aplicada, todo inbound com `from_user_id` tenta gravar `contact_bsuid` e o INSERT falha (mensagem perdida): o interruptor deixa de ser rede de proteção. **Checagem obrigatória antes da Task 32:** `SELECT 1 FROM information_schema.columns WHERE table_name='whatsapp_messages' AND column_name='contact_bsuid'` e a tabela `lead_whatsapp_identities` existirem. Lembrete de deploy: 13 módulos `_shared` novos/alterados são importados por 5 funções — subir só o `index.ts` derruba a função (incidente do `admin-actions`); comparar `md5sum` de todos antes.
8. **[LOW] NÃO CORRIGIR (inalcançável hoje).** O passo BSUID da janela de 24h pode receber o BSUID pai (a linha guarda o BSUID próprio), mas os 3 motores sempre passam `leadId` e o passo por `lead_id` vem antes. Fica registrado; reabrir se um chamador futuro chamar sem `leadId`.

**Triagem do revisor de banco (0 CRITICAL, 0 HIGH, 2 MEDIUM, 9 LOW/INFO; sem acesso ao banco vivo):**
- **DB1 [MEDIUM] ACEITO.** Os CHECKs novos de `whatsapp_messages` (`contact_bsuid_len` 3–160, `contact_present_check`) podem rejeitar mensagem REAL (formato do BSUID é "provisório"): com `BSUID_SUPPORT` ligado TODO inbound com telefone E BSUID carrega `contact_bsuid`, o INSERT falharia (23514) e a mensagem sumiria sem retentativa (o dedup já foi gravado) — viola a regra de ouro. **Correção em código:** um único `sanitizeBsuid` (mesma régua de `isPlausibleId`) aplicado a TODO valor gravado em `whatsapp_messages` (webhook, echo, histórico): identificador implausível vira `null`, nunca derruba o INSERT; e o caminho sem telefone exige um `from_user_id`/`to_user_id` plausível (cobre também o "só pai" do achado 3 do revisor de código). O CHECK da 602 fica como defesa.
- **DB2 [MEDIUM] ACEITO.** (a) A 603 depende da 602 sem guarda: `CREATE OR REPLACE` de plpgsql passa sem a tabela e depois TODA chamada de `erase_lead_data` falha (quebra o direito de apagamento e o cron `anonymize_inactive_leads`, que chama a função em laço sem handler). → `DO` de guarda no topo da 603 (`RAISE EXCEPTION` se a tabela ou as colunas não existirem). (b) O runbook aplica com `cat arquivo | psql` SEM `ON_ERROR_STOP`: **602 e 603 só podem ser aplicadas com `psql -v ON_ERROR_STOP=1`** (não colocar `BEGIN`/`COMMIT` dentro do arquivo: no dry-run o `COMMIT` commitaria de verdade; não usar `\set` dentro do arquivo). O comentário "aborta sozinha" da 602 será corrigido para refletir isso.
- **DB3 [LOW] ACEITO.** 602 não é idempotente (`CREATE POLICY` sem `DROP POLICY IF EXISTS`); mover `ENABLE ROW LEVEL SECURITY` e o `REVOKE` para logo depois do `CREATE TABLE` (hoje, no apply em autocommit, `anon`/`authenticated` têm `ALL` por alguns statements numa tabela vazia e sem RLS).
- **DB4 [LOW] ACEITO.** `SET lock_timeout = '3s'` no topo da 602 e `RESET` no fim (a proteção do dry-run manual não estava no arquivo); aplicar fora do horário dos crons. `NOT VALID`+`VALIDATE` descartado (455 linhas).
- **DB5 [LOW] ACEITO.** A 603 só compara o ACL antes × depois: se o ACL vivo já estivesse errado, preservaria o erro (a função é SECURITY DEFINER e aceita `p_requesting_org_id` arbitrário). → `REVOKE ALL … FROM PUBLIC, anon, authenticated; GRANT EXECUTE … TO service_role` explícitos (como a 586) e checagem do estado FINAL absoluto.
- **DB6 [LOW] ACEITO.** O `DELETE` novo de mensagens varre a org inteira a cada `erase_lead_data` (a anonimização automática chama até 2000×/dia, quase todos sem identidade) → só executa se o lead tiver identidades (`IF EXISTS`), `v_identity_msgs_deleted := 0` por padrão.
- **DB7 [LOW] ACEITO.** `NOTIFY pgrst, 'reload schema'` no fim da 602 (metade das migrations recentes tem; sem ele o PostgREST pode devolver PGRST204/205 e a mensagem se perder como no DB1).
- **DB8 [LOW] ACEITO (com decisão registrada).** `bsuid`/`parent_bsuid` ficavam legíveis por qualquer membro via PostgREST (`GRANT SELECT` de tabela inteira); "o BSUID nunca vai para o navegador" era só convenção do hook. → trocar por `GRANT SELECT (colunas permitidas)` por coluna (sem `bsuid`/`parent_bsuid`); como o `REVOKE ALL` já tira os grants de coluna, a armadilha do CLAUDE.md não se aplica aqui. Ajustar a verificação final e o teste (`has_column_privilege`). **Fica para decisão do dono (não alterado):** a cláusula `OR is_platform_admin()` da policy deixa o admin de plataforma ler BSUID/username de todos os tenants; nenhuma tela admin usa a tabela, então pode ser removida por minimização.
- **DB9 [LOW] ACEITO.** Nada no banco impede inserir identidade para lead com `lgpd_erased_at` preenchido (corrida mínima ou chamador futuro); o `erase_lead_data` não roda duas vezes. → trigger `BEFORE INSERT` na tabela que rejeita lead anonimizado (zero ida extra ao banco; `BEFORE INSERT` não atrapalha o cascade de exclusão de org) + teste SQL.
- **DB10 [INFO] NÃO ALTERAR.** `(SELECT my_org_id())` na policy e índices adicionais: sem leitura em massa hoje.
- **DB11 [LOW] ACEITO.** Lacunas do teste SQL: exclusão de org inteira com identidades e mensagens só-BSUID presentes; `erase_lead_data` cruzado (lead da org B pedido pela org A → `ok:false`, mensagens da B intactas); lead sem identidades → `identity_messages_deleted = 0`; RLS de mensagem só-BSUID (`lead_id` NULL) para owner/admin × member.
- **Não verificável sem o banco vivo (checar no dry-run de produção):** definição e ACL vivos de `erase_lead_data`; objetos de `whatsapp_messages` criados fora das migrations; se o event trigger `pgrst_ddl_watch` dispara neste self-hosted; EXPLAIN do DELETE da 603; transações longas na hora do apply; role que aplica (`postgres` no runbook × `supabase_admin` no CLAUDE.md).
| 31 | **Pendente — OK do dono** (aplicar 602/603 [Task 8] e subir código com os interruptores DESLIGADOS) |
| 32 | **Pendente — OK do dono** (prova ao vivo e ativação; `BSUID_SUPPORT` e depois `BSUID_CAPTURE_STATUSES`) |
| 33 | **Parcial (2026-10-07)** — feito: `CLAUDE.md` (lição nova), `docs/ARQUITETURA.md` (seção BSUID), `docs/ENV.md` (`BSUID_SUPPORT`, `BSUID_CAPTURE_STATUSES`), `docs/api/webhooks.md` (`message.phone`/`lead.phone` podem ser `null`), runbook (`ON_ERROR_STOP`), memória. **Falta, só depois da ativação (Task 32):** frase no `README.md` (capacidade ainda não está no ar), `docker-compose.dizpara-secrets.yml` do servidor com as 2 variáveis, e o dono assinar o campo `user_id_update` no App Dashboard da Meta. |

**Resultado das Tasks 13-18 (mensagem `system`, `user_id_update`, coexistência, captura por status — tudo atrás de `BSUID_SUPPORT`, captura por status também atrás de `BSUID_CAPTURE_STATUSES`):**
- **Task 13 (única mudança de comportamento do caminho atual, só com o interruptor LIGADO):** hoje uma mensagem `system` vira inbound normal (provado pelo snapshot novo `inbound_system_interruptor_desligado`: grava linha vazia, `increment_lead_score`, `trigger-processor`, marca como lida). Ligado, `handleSystemMessage` (`handle-system-message.ts`) trata só `user_changed_user_id` (liga o BSUID novo e marca o antigo `superseded_at`), ignora os outros tipos com log, e **nunca** grava mensagem, cria lead, pontua ou dispara automação. O BSUID antigo vem do `from_user_id` ou do corpo ("changed from X to Y") — o corpo carrega o NOME do usuário, então só vale o trecho ancorado no FIM cujo destino é exatamente o `user_id` novo (nome forjado não consegue apontar para o lead de outra pessoa; teste de mutação provou que a âncora é o que protege).
- **Task 14:** `handleUserIdUpdate` (`handle-user-id-update.ts`) antes do gate de `phoneNumberId`, só com o interruptor ligado (desligado = trata como qualquer campo desconhecido, provado por teste diferencial); idempotente; teto de 80 itens; sem dump de payload no log. **O dono precisa assinar o campo `user_id_update` no App Dashboard** (a mensagem `system` cobre o mesmo evento sem assinatura).
- **Núcleo comum `_shared/whatsapp/bsuid-rotation.ts` (`rotateBsuid`):** BSUID ANTERIOR primeiro (é a chave direta da rotação; o telefone é justamente o que mudou), depois os telefones que a própria Meta mandou; liga o novo e só então marca o anterior como substituído (escopado por org E lead). `supersedeIdentity` (novo em `lead-identity.ts`) idem.
- **Tasks 15-17:** `handle-echo.ts` (`to_user_id`), `handle-contact-sync.ts` (`contact.user_id`/`username`), `handle-history-sync.ts` (`context.user_id`, `from_user_id`/`to_user_id`, `id` em formato de BSUID via `looksLikeBsuid`) ganham: colunas de contato na mensagem, vínculo do par quando o TELEFONE achou o lead (via `coexistence`/`contacts`; tetos de 200 e 100 vínculos por entrega) e caminho só-BSUID (lead pela identidade, mensagem sem telefone). Contato só com BSUID no sync de contatos segue pulado (`whatsapp_synced_contacts.phone` NOT NULL). Os 3 dumps de payload cru passam por `stringifyForLog` (`log-redact.ts`): ligado, BSUID/username viram "[redigido]"; desligado é byte a byte o `JSON.stringify(...).slice(...)` de hoje.
- **Task 18:** `captureStatusPairs` (`capture-status-pairs.ts`) depois do `handleStatuses`: `delivered`/`read` com telefone E BSUID, dedup por BSUID, máx. 20 pares, 1 leitura em lote, só os ausentes consultam o telefone e gravam (via `status`), teto de 4 s. Nunca cria lead.
- **Provas:** para cada campo (mensagem, echo, contatos, histórico, status): interruptor desligado + BSUID no payload = snapshot de hoje byte a byte; ligado + só telefone = o mesmo snapshot sem nenhuma chamada a mais; ligado + telefone e BSUID = snapshot + só as adições previstas. Testes novos: `golden_bsuid_path.test.ts` (25), `golden_bsuid_coexistence.test.ts` (16), `handle-system-message` (15), `handle-user-id-update` (11), `capture-status-pairs` (10), `bsuid-rotation` (7), `lead-identity` (25), `log-redact` (4). Mutações provaram sensibilidade (âncora do parser; interruptor do echo). Suíte Deno completa: **1813 passam, 0 falham** (antes da Task 18; reexecutada abaixo). `deno check`: só os 5 erros pré-existentes de `interactive-intent.ts`. Lint: só a convenção `https:` do projeto e 2 achados pré-existentes de `account-update.ts`.
- **Pendente de decisão do dono (achado fora de escopo, ainda NÃO alterado):** `handle-echo.ts` lê `value.messages`, mas a documentação da Meta descreve o echo em `value.message_echoes`; com o formato documentado o handler hoje não grava nada (congelado no snapshot `coexistencia_echo_formato_documentado_hoje_ignorado`). Passar a ler `message_echoes` mudaria o comportamento atual (começaria a gravar as mensagens enviadas pelo celular do cliente) — só com OK explícito.

**Resultado das Tasks 10-12 (webhook `handleMessages` com BSUID, atrás de `BSUID_SUPPORT`):** `index.ts` ganhou resolução de lead em cascata **só onde hoje a mensagem seria descartada** (sem `from`, ou telefone que não acha lead): telefone presente ⇒ `findLead` por telefone, exatamente como antes; só se falhar (ou não houver telefone) consulta `findLeadByIdentity` (BSUID → BSUID pai). As colunas `contact_bsuid`/`contact_parent_bsuid` entram nos 6 INSERTs de `whatsapp_messages` por *spread* (`{}` com o interruptor desligado ou sem BSUID ⇒ **nenhuma chave nova**), o histórico de 72h da IA continua filtrando por `phone` e só sem telefone filtra pelo BSUID, e o vínculo BSUID↔lead é gravado **depois** de processar todas as mensagens (best-effort, 2 s, nunca atrasa nem altera o processamento). "PARAR" por BSUID passa pelas mesmas 3 camadas de opt-out (Task 12 — sem código novo, o teste prova). **Provas (11 testes novos em `golden_bsuid_path.test.ts`, mais `responders`/`readGolden` no harness):** (1) interruptor desligado + payload com telefone e BSUID = snapshot `inbound_texto_lead_conhecido` **byte a byte**; (2) interruptor ligado + payload só de telefone = o mesmo snapshot, **zero chamadas a mais**; (3) ligado + telefone e BSUID = o mesmo snapshot **mais apenas** as colunas de contato e 1 leitura + 1 inserção de identidade, depois do `trigger-processor` e antes do "marcar como lida"; (4) vínculo recente já existente ⇒ só 1 leitura, nenhuma escrita; (5) BSUID-only de lead conhecido segue o fluxo normal sem `phone` e com histórico por BSUID; (6) BSUID-only "PARAR" e frase de parar descadastram; (7) BSUID-only desconhecido é descartado, nunca cria lead, com aviso **sem PII**; (8) interruptor desligado + BSUID-only = descarte de hoje sem nenhuma consulta de identidade; (9) telefone sem lead + BSUID conhecido acha o lead pela identidade; (10) telefone sem lead + BSUID desconhecido = descarte de hoje. Os 20 goldens anteriores seguem passando **sem regerar nada**. Suíte Deno completa: **1745 passam, 0 falham**. `deno check`: só os 5 erros pré-existentes de `interactive-intent.ts`.

**Resultado das Tasks 5-7 (schema + dry-run):**
- **602** (aditiva): tabela `lead_whatsapp_identities` (UNIQUE `(org_id, bsuid)`, CHECKs de tamanho, índices por `lead_id` e por `(org_id, parent_bsuid)`; RLS com policy `lead_whatsapp_identities_read_via_lead` que herda a visibilidade de `leads` — hoje `leads_member_read_write` deixa o member ler todos os leads da org; `REVOKE ALL … FROM PUBLIC, anon, authenticated`, `GRANT SELECT` ao `authenticated`, `SELECT/INSERT/UPDATE` ao `service_role`); `whatsapp_messages.phone` aceita NULL + `contact_bsuid`/`contact_parent_bsuid` + CHECK `phone IS NOT NULL OR contact_bsuid IS NOT NULL` + CHECK de tamanho + índice parcial inbound. A migration **aborta sozinha** se algum privilégio de escrita sobreviver para PUBLIC/anon/authenticated. Estado vivo conferido antes: `whatsapp_messages` tem 455 linhas (o `ALTER` é instantâneo), nenhuma view depende de `phone`, nenhum trigger/função existente lê `whatsapp_messages.phone` como NOT NULL.
- **603**: `erase_lead_data(uuid, uuid)` reescrita a partir de `pg_get_functiondef` **vivo** (113 linhas); diff contra a definição viva = **25 linhas acrescentadas, 0 removidas/alteradas**; a migration confere o `EXECUTE` das 4 roles antes e depois (só `service_role` executa). Acrescenta: apagar mensagens que carregam o BSUID do lead (inclusive `lead_id` NULL e pelo BSUID pai quando a mensagem não tem BSUID próprio) e as identidades, e duas chaves novas no jsonb de retorno (`identity_messages_deleted`, `identities_deleted`).
- **Dry-run em produção** (transação com `ROLLBACK`, `lock_timeout` 3 s, 0,4 s no total): estado antes == depois (tabela inexistente, `phone` ainda NOT NULL, hash da função idêntico).
- **Lição do próprio teste:** a conta de teste `55d5c7d9…` é **admin de plataforma**; com ela o isolamento entre orgs "falhava" (a policy a deixa ler tudo de propósito). A fixture foi corrigida para usuários efêmeros não-admin e a conta real só entra no caso documentado R4. Também: a premissa "member só vê leads atribuídos" estava errada (a policy de `leads` deixa o member ler todos os da org); o teste agora afirma o invariante real (identidade visível ⇔ lead visível).
- **Achado para a documentação (Task 33):** o trigger `trg_api_webhooks_message_received` (já robusto: `EXCEPTION WHEN OTHERS`) monta `'phone', NEW.phone` — para uma mensagem só com BSUID o evento `message.received` da API sai com `"phone": null`. A doc da API precisa dizer que `phone` pode ser `null`.
- **Risco operacional do apply (Task 8):** `ALTER TABLE whatsapp_messages` e a criação das FKs pegam locks curtos (`whatsapp_messages`, `leads`, `organizations`); no dry-run levou 0,4 s. Aplicar com `lock_timeout` e fora de rajada de campanha.

**Resultado da Task 4 (tipos honestos + aviso no descarte):** diff de produção de **25 linhas a mais / 4 a menos** em 2 arquivos (`extract-meta.ts`: `MetaMessage.from?`, `from_user_id?`, `from_parent_user_id?`, `MetaStatus.recipient_id?`, `recipient_user_id?`, `recipient_parent_user_id?`; `index.ts`: tipo de `contacts[]` com `profile.username?`/`user_id?`/`parent_user_id?` e o `if (!phone) continue` virou aviso + `continue`). **Única mudança de runtime**: o descarte por `from` ausente continua descartando, mas agora com `console.warn` com instância, tipo e `com_bsuid=true|false`. **O aviso NÃO leva wamid, BSUID nem username**: o `wamid` do WhatsApp embute o telefone do usuário em base64 (o exemplo da documentação decodifica para um número) — logá-lo escreveria justamente o dado que a Meta ocultou. Teste (2 variações, com e sem BSUID) confere que nenhum dos três valores aparece no log. **Prova de não-regressão:** os 18 snapshots de telefone da Task 2 ficaram **byte a byte idênticos** (comparados com a cópia tirada antes da Task 4); novo snapshot `inbound_sem_telefone_descartada` congela que, sem `from`, só se consulta a instância e o rate limit (nada é gravado) — a Task 10 com o interruptor desligado precisa reproduzir exatamente isso. Suíte Deno completa: **1716 passam, 0 falham**. `deno check` (com tipos): os mesmos 5 erros que já existiam **antes** da task em `_shared/interactive-intent.ts` (supabase-js tipado como `never`; o CI usa `--no-check`, por isso ninguém vê) e nenhum erro novo.

**Resultado da Task 2 (golden de não-regressão):** 29 testes novos, todos verdes no código atual, antes de qualquer mudança.
- `meta-whatsapp-webhook/golden_harness.ts` + `golden_phone_path.test.ts` + `golden/*.json`: **18 cenários só de telefone** executando o handler **real** de `index.ts` (sem refatorá-lo; `Deno.serve` capturado, `fetch` falso que grava a sequência ordenada de chamadas, `FakeTime` fixo em 2026-10-07 15:00 BRT, `Math.random` fixo). Cenários: texto de lead conhecido/desconhecido/já descadastrado, opt-out por palavra exata e por detector (descadastra e pausa), resposta a campanha normal e `marketing`, clique de botão, mídia, status entregue/lido/falhou/com cobrança, echo (2 formatos), contatos sincronizados, histórico.
- `_shared/whatsapp/provider-body-golden.test.ts` (7): **corpo inteiro** + URL + cabeçalhos do envio por telefone (texto, mídia, documento, template, interativa) e garantia de que `recipient`/`recipient_type` **não** aparecem.
- `_shared/whatsapp/window-check-golden.test.ts` (4): **cadeia exata de filtros** das consultas da janela de 24h (telefone → `lead_id`, nunca o 2º se o 1º achou, fail-open).
- **Prova de sensibilidade (teste de mutação numa CÓPIA em scratchpad; o classificador bloqueou editar o `index.ts` real e isso foi respeitado):** sem mutação 18/18; com `status 'delivered' → 'pending'` no INSERT canônico falharam exatamente os 6 cenários que passam por ele e os outros 12 seguiram passando.
- Suíte Deno completa com leitura irrestrita: **1709 passam, 0 falham** (1680 antigos + 29).
- **Como rodar:** `deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read=supabase/functions supabase/functions/meta-whatsapp-webhook/golden_phone_path.test.ts`. Regerar um snapshot (`UPDATE_GOLDEN=1` + `--allow-write=supabase/functions/meta-whatsapp-webhook/golden`) só é legítimo para uma mudança de comportamento **aprovada**.

**Lacunas conhecidas do golden (a cobrir quando a task correspondente tocar o ponto):** áudio com transcrição (precisa de Graph + OpenAI falsos), tipos `location`/`contacts`/`list_reply`, vários itens num mesmo payload, `account_update`/`message_template_status_update` (não serão tocados), campanhas de **sequência** (consulta por `campaign_steps`).

**Achados da Task 2 (fora do escopo desta entrega, NÃO corrigidos):**
1. `handle-echo.ts` lê `value.messages`, mas a documentação atual da Meta descreve o echo em `value.message_echoes`; com o formato documentado o handler hoje **não grava nada**. Congelado como está (cenário `coexistencia_echo_formato_documentado_hoje_ignorado`); a Task 15 precisa decidir isso com o dono antes de tocar o handler.
2. O `ci.yml` roda `deno test --allow-read=supabase/functions`, mas 7 testes antigos leem `supabase/migrations`, `src/` e `docs/`; com essa flag eles falham com `NotCapable`. O CI está desativado, então ninguém viu.

**Resultado da Task 1 (somente leitura):** 1 instância Meta (`waba_id` preenchido) + 2 Evolution; 6 inbound Meta em 14 dias; 0 linhas Meta com corpo vazio em todo o histórico (nenhuma mensagem `system` jamais gravada); 38 de 705 leads sem telefone; logs não registram o descarte por `from` ausente (a perda não é provável nem refutável por log — a Task 4 passa a gerar a evidência). Raio de ação pequeno ⇒ o rollout em produção é de baixo volume.

---

## Bloco A — Rede de segurança (não muda comportamento)

### Task 1: Sondagem somente-leitura de produção — **feita**
Entrega: números acima. Sem alteração de código ou dados.

### Task 2: Testes golden do caminho por telefone
**Files:** Create `supabase/functions/meta-whatsapp-webhook/golden_phone_path.test.ts` (+ fixtures em `golden/`), `supabase/functions/_shared/whatsapp/golden_send_path.test.ts`.
**Como:** `index.ts` chama `Deno.serve` no escopo do módulo e `handleMessages` não é exportado — **sem refatorar**, o teste captura o handler real (`Deno.serve` stubado antes do `import()` dinâmico) e o invoca com `Request` assinado (HMAC com segredo de teste), com `fetch` global stubado que **grava a sequência ordenada** `(método, caminho+query, corpo)` das chamadas ao PostgREST e às funções. O snapshot dessa sequência para payloads **só de telefone** (texto, mídia, clique de botão, opt-out, status, echo) é o golden. `sendViaMetaOfficial` com `to` tem o corpo da requisição congelado; `isWithin24hWindow` por telefone tem a ordem de consultas congelada.
**Aceite:** os testes passam **no código atual, antes de qualquer mudança**; com `BSUID_SUPPORT` ausente continuam passando em todas as tasks seguintes; com `BSUID_SUPPORT=on` e payload com BSUID, a única diferença permitida é a escrita best-effort acrescentada ao fim.

### Task 3: Interruptores
**Files:** Create `supabase/functions/_shared/whatsapp/bsuid-flags.ts` + teste. **Interface:** `bsuidSupportEnabled(): boolean`, `bsuidCaptureStatusesEnabled(): boolean` — `Deno.env.get(...) === 'on'` (qualquer outro valor = desligado). Nada no compose do servidor ainda (variável ausente = desligado).
**Aceite:** teste cobre ausente / vazio / `off` / `on`.

### Task 4: Tipos honestos e `console.warn` no descarte
**Files:** Modify `meta-whatsapp-webhook/extract-meta.ts` (`MetaMessage.from?`, `from_user_id?`, `from_parent_user_id?`; `MetaStatus.recipient_id?`, `recipient_user_id?`), `index.ts:106` (`contacts[]` com `profile.username?`, `user_id?`, `parent_user_id?`; `wa_id?`), `index.ts:294` (`if (!phone) { console.warn(instância, tipo, com_bsuid); continue }` — **sem wamid/BSUID/username no log**; a distinção "sem nenhuma pista" × "só BSUID" só entra na Task 10, atrás do interruptor).
**Aceite:** `pnpm build`/`tsc -b` + `deno check` limpos e **corrigidos todos os call sites que o compilador apontar sem mudar a lógica**; golden verde; sem `from` e sem BSUID o resultado é o mesmo de hoje + 1 `console.warn` sem PII.

## Bloco B — Schema (aditivo)

### Task 5: Migration 602 — tabela lateral e colunas
**Files:** Create `supabase/migrations/602_whatsapp_lead_identities.sql`. `lead_whatsapp_identities` (DDL do spec §5.1, `waba_id` nullable), `whatsapp_messages.phone DROP NOT NULL`, `contact_bsuid`, `contact_parent_bsuid`, `CHECK (phone IS NOT NULL OR contact_bsuid IS NOT NULL)`, índice parcial inbound. Policy de SELECT por `org_id = my_org_id()`; `REVOKE ALL … FROM PUBLIC, anon, authenticated` + `GRANT SELECT … TO authenticated`.
**Antes de escrever:** ler `pg_get_constraintdef`/índices vivos de `whatsapp_messages` (idx `idx_wa_messages_org_phone`, índice da 521).

### Task 6: Migration 603 — `erase_lead_data`
**Files:** Create `supabase/migrations/603_erase_lead_data_whatsapp_identities.sql`. Reescreve a função **partindo de `pg_get_functiondef` vivo** e acrescenta apenas: apagar `lead_whatsapp_identities` do lead e as linhas de `whatsapp_messages` com esses BSUIDs (inclusive `lead_id` NULL). Nada do corpo existente é removido.
**Aceite:** diff linha a linha contra a definição viva mostra só acréscimos.

### Task 7: Testes SQL e dry-run
**Files:** Create `supabase/tests/whatsapp_lead_identities_test.sql`. Como `authenticated` (`SET LOCAL ROLE` + `request.jwt.claims`): não lê identidade de outra org, não escreve; `erase_lead_data` zera identidades e mensagens por BSUID; `has_table_privilege` nas 3 roles. Dry-run `BEGIN;`/`ROLLBACK;` das duas migrations no servidor.

### Task 8: Aplicar em produção — **OK do dono**
Backup de schema, aplicar 602 e 603, reconferir privilégios ao vivo. Schema aditivo: o código atual continua funcionando antes e depois.

## Bloco C — Identidade e webhook (tudo atrás de `BSUID_SUPPORT`)

### Task 9: `lead-identity.ts`
**Files:** Create `_shared/whatsapp/lead-identity.ts` + teste. `findLeadByIdentity(supabase, {orgId, bsuid?, parentBsuid?})` (mesma forma de retorno do `findLead`: `{id, unsubscribed_whatsapp}`; `org_id` + `lgpd_erased_at IS NULL`; devolve `null` sem consultar se o interruptor estiver desligado) e `linkIdentity(...)` (best-effort, nunca lança, trata `23505`, checa `.error`).
**Aceite:** org errada não casa; lead anonimizado não casa; conflito mantém o lead do telefone.

### Task 10: Mensagem sem `from`
`index.ts` `handleMessages`: resolve por `findLeadByIdentity` só quando `!phone`; grava `contact_bsuid`/`contact_parent_bsuid` (e `phone` nulo). Pipeline seguinte inalterado; histórico de 72h sem `phone` filtra por `contact_bsuid`.

### Task 11: Vínculo do par depois do processamento
Quando há telefone **e** BSUID: `linkIdentity` no fim da iteração, `try/catch`, timeout 2 s. **Aceite:** golden prova que a sequência anterior fica idêntica e a escrita é a última.

### Task 12: "PARAR" só com BSUID
Teste ponta a ponta: sem `from`, lead ligado por BSUID, texto "PARAR" ⇒ `unsubscribed_whatsapp = true`, nota em horário de Brasília, notificação; com o detector novo (palavra inteira, rodapé removido, teto 2000, `.error` checado).

### Task 13: Mensagem `system` — **única mudança de comportamento atual (aprovada no spec)**
Ramo no topo do loop: `type === 'system'` ⇒ `handleSystemMessage` (`user_changed_user_id` atualiza identidade; demais ignorados com log), **somente com `BSUID_SUPPORT` ligado**. Desligado, nada muda.

### Task 14: `user_id_update`
Handler antes do gate de `phoneNumberId` (padrão de `account-update.ts`); idempotente com a Task 13; marca `superseded_at` no BSUID anterior. Fixtures da doc da Meta.

### Tasks 15–17: Coexistência
15 `handle-echo.ts` (`to_user_id`), 16 `handle-history-sync.ts` (`threads[].context`, `from_user_id`, `to_user_id`; distinguir telefone × BSUID pelo formato `^[A-Z]{2}\.`), 17 `handle-contact-sync.ts` (`contact.phone_number` + `user_id`; vincula se o lead existe, senão pula com log). Só acrescentam; os caminhos por telefone ficam iguais (golden).

### Task 18: Captura de pares pelos status — atrás de `BSUID_CAPTURE_STATUSES`
Depois do `handleStatuses` atual: pares de `delivered`/`read`, deduplicados em memória, 1 leitura em lote, máximo 20 pares por requisição, só insere os ausentes. Falha ⇒ `console.warn`.

## Bloco D — Janela de 24h e registro de envio

### Task 19: `window-check`
Parâmetro opcional `bsuid?` no fim; ordem atual (telefone → `lead_id`) intacta; BSUID como 3º passo só quando não há telefone. Teste "zero linhas".

### Task 20: `record-outbound`
Parâmetros opcionais `bsuid?`/`parentBsuid?` gravados nas colunas novas; `phone` e o comportamento atual intactos.

## Bloco E — Envio

### Task 21: `provider.ts` + `meta-dispatch.ts`
`MetaSendParams`: `to?` + `recipientBsuid?` (exatamente um). Com `to`, corpo **idêntico** ao de hoje (golden). Com BSUID: `{ messaging_product, recipient_type:'individual', recipient }`, sem `to`.

### Task 22: `recipient-resolve.ts`
`resolveMetaRecipient(lead, identities, instance)`: telefone válido vence; ausente/inválido + identidade (mesmo `waba_id`, senão qualquer da org) ⇒ BSUID; senão BSUID pai; senão `null` (resultado de hoje). Nunca passa BSUID por `normalizeBrazilianPhone`. Com interruptor desligado devolve só o ramo de telefone.

### Task 23: `error_kind` do erro 131062
`_shared/send-errors.ts` + os 3 espelhos (`RecipientErrorKind`, `recipientErrorMeta.tsx`, `retryEligibility.ts`) na mesma task; tipar os `Set` como `Set<RecipientErrorKind>`.

### Task 24: `send-whatsapp`
Os **dois loops**; ramo BSUID só quando telefone ausente/inválido e identidade existe; demais resultados (`missing_phone`, `invalid_phone`) como hoje.

### Task 25: `trigger-processor` e `flow-processor` juntos
Mesmo ramo; `flow-processor` sem destino continua registrando como hoje.

### Task 26: Audiência de campanha
Mapear primeiro (grep nos filtros/RPCs que exigem `phone`); só alterar se lead com identidade deve entrar; contagens atuais intactas.

## Bloco F — Frontend, LGPD e textos legais

### Task 27: Frontend
`useLeadWhatsappIdentity(leadId)` (chave única), `@username` no `LeadDetailModal` e no cabeçalho da conversa; auditoria das telas que agrupam/exibem por `phone` com valor nulo.

### Task 28: LGPD
`export-user-data` (identidades e colunas novas) e `data-subject-request` (busca por username, se couber; senão limitação documentada).

### Task 29: Textos legais `2026-10d-accept` — **jurídico antes de publicar**
Política, Ajuda, Termos; `TERMS_VERSION`, `TERMS_PUBLISHED_AT`, `TERMS_CHANGES` e datas no mesmo commit; atualizar `termsVersion.test.ts`, `terms_acceptance_monotonic_test.sql`, `e2e/prod/terms-gate-layout.spec.ts`; fato-checagem por agente contra o código.

## Bloco G — Fechamento e deploy

### Task 30: Revisão independente
`security-reviewer` + `code-reviewer` sobre o diff completo; suíte Deno completa, Vitest, `pnpm build`, ESLint; golden reaberto.

### Task 31: Deploy com interruptores desligados — **OK do dono**
**Antes de tudo (Task 8):** aplicar 602 e depois 603 com `psql -v ON_ERROR_STOP=1`, fora do horário dos crons; reconferir ao vivo `has_table_privilege`/`has_column_privilege` (authenticated NÃO lê `bsuid`) e `has_function_privilege` das 4 roles em `erase_lead_data`; rodar o teste SQL; confirmar que o `NOTIFY pgrst` recarregou o schema (a coluna `contact_bsuid` aparece no PostgREST). **13 módulos `_shared` novos/alterados são importados por 5 funções (webhook, send-whatsapp, trigger-processor, flow-processor, export-user-data): subir só o `index.ts` derruba a função (incidente do `admin-actions`) — comparar `md5sum` (CRLF normalizado) de TODO `_shared/whatsapp/*` e `_shared/send-errors.ts`/`retry-policy.ts` antes de subir.** Auditoria por hash de todo `_shared`, subir na ordem (migration já aplicada → `_shared` + funções → frontend), boot-health das 4 funções com baseline anterior; guardar cópia das versões anteriores para rollback.

### Task 32: Prova ao vivo e ativação — **OK do dono**
**Pré-condição obrigatória antes de ligar `BSUID_SUPPORT`:** `SELECT 1 FROM information_schema.columns WHERE table_name='whatsapp_messages' AND column_name='contact_bsuid'` e `to_regclass('public.lead_whatsapp_identities')` existirem — com o interruptor ligado e a 602 ausente todo inbound com `from_user_id` tenta gravar `contact_bsuid` e a mensagem se perde. **Medir** (não só ligar): número de identidades ligadas por dia, inbound só-BSUID descartados (log `sem lead correspondente`), notificações de PARAR não identificado, e o custo novo com a flag ligada (telefone que não acha lead faz +1 ou +2 leituras de identidade). Payload sintético assinado (com e sem `from`) pela rede interna; ligar `BSUID_SUPPORT` (adicionar a variável ao compose e `up -d --no-deps functions`, `restart` não relê env); medir; só então `BSUID_CAPTURE_STATUSES`. Registrar o que não pôde ser exercitado ao vivo.

### Task 33: Documentação
`CLAUDE.md` (lições reais), `docs/ARQUITETURA.md`, docs da API (`phone` pode ser `null`), memória; o dono assina o campo `user_id_update` no App Dashboard da Meta.
