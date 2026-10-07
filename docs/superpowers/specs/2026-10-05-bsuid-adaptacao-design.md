# Adaptação ao BSUID da Meta (IDs de usuário no escopo da empresa) — Design

Data: 2026-10-05 · Status: **spec para revisão do dono** (nenhum código nem produção foi alterado) · Análise de origem: workflow `wf_7cc93d6b-3a4` (145 agentes, 70 achados → 28 confirmados) + leitura integral da documentação oficial da Meta em 05/10/2026.

## 1. Objetivo

Fazer o DizPara continuar identificando, correlacionando e respondendo leads do WhatsApp oficial (Meta Cloud API) quando a Meta deixar de entregar o telefone do usuário (usuário com *username* + sem interação por telefone nos últimos 30 dias + fora da *contact book*). Hoje o sistema trata **telefone = identidade do lead** em ~25 pontos e não tem nenhum suporte a BSUID (grep em `supabase/functions` por `bsuid`, `from_user_id`, `user_id_update`, `user_preferences` devolve zero).

Suporte a BSUID é **obrigatório** para integrações diretas e parceiros (doc da Meta). Sem ele "não há recurso nem ação corretiva" para mensagens de quem adotar username.

## 2. Decisões do dono (2026-10-05)

| # | Decisão | Escolha |
|---|---|---|
| D1 | Escopo | **Completo**: receber/correlacionar **e** enviar para lead identificado só por BSUID |
| D2 | Armazenamento | **Tabela lateral** lead ↔ identificador (não colunas em `leads`) |
| D3 | Inbound de pessoa desconhecida | **Continuar não criando lead**; registrar log (deixa de ser descarte mudo) |
| D4 | Textos legais | **Nova versão de termos com re-aceite**: `2026-10d-accept` |

### Premissas que eu assumi (o dono pode vetar)

- **A1** `whatsapp_messages.phone` passa a ser nullable (nunca telefone sentinela — contaminaria `phone_digits`, buscas, exportação e UI). `leads.phone` **já é nullable** desde `001_initial.sql:95`.
- **A2** Precedência de destino: telefone válido > BSUID do mesmo WABA > BSUID pai. Nunca mandar os dois (a Meta dá precedência a `to`; um telefone velho venceria o BSUID certo).
- **A3** Templates `AUTHENTICATION` (one-tap/zero-tap/copy code) recusam BSUID (erro 131062): mapear para um `error_kind` permanente novo, sem pré-gate (o DizPara não suporta OTP hoje).
- **A4** Evolution/Baileys nunca terá BSUID: lead sem telefone válido em instância Evolution continua `missing_phone`.
- **A5** `username` do WhatsApp aparece só no detalhe do lead e no cabeçalho da conversa (somente leitura). **Não** entra em CSV, API pública nem webhooks de saída na v1 (YAGNI; cada exposição amplia o escopo LGPD).
- **A6** **Contact Book não é decisão de integração**: é hospedado pela Meta, "nenhum trabalho de integração", só alimenta webhooks (não respostas de API) e é ligado/desligado pelo cliente em Meta Business Suite › Configurações › Informações da empresa. Recomendar manter ligado e documentar na Ajuda.
- **A7** Parent BSUID (só para portfólios inscritos pela Meta): suportar nas colunas e na busca, sem exigir inscrição.

## 2b. Regra de ouro: funcionar das duas formas, sem mudar o que existe hoje

Requisito do dono (2026-10-05): o sistema continua funcionando **exatamente como hoje** para telefone, e fica **pronto** para BSUID. Tradução em regras de desenho:

1. **Telefone presente ⇒ o caminho executado é o de hoje, byte a byte.** O BSUID só entra onde hoje a mensagem seria **descartada** (sem `from`, ou lead não achado por telefone) ou o envio **falharia** (`missing_phone`/`invalid_phone`). Nenhum fluxo que hoje funciona passa a ter outro resultado.
2. **Mudanças aditivas.** Código novo entra como módulo novo chamado *além* do existente, nunca no lugar dele. Nada de refatorar as cópias de `findLead`, nada de trocar a assinatura de `sendViaMetaOfficial`, nada de reordenar consultas existentes.
3. **O canal Evolution (`whatsapp-webhook`, instâncias Evolution) não é tocado.** Evolution não tem BSUID.
4. **Tudo que for novo é best-effort e isolado**: captura de pares, upsert de identidade e logs ficam em `try/catch`; uma falha ali **nunca** altera, atrasa nem derruba o processamento atual da mensagem/status.
5. **Prova de não-regressão obrigatória**: testes "golden" que rodam o caminho por telefone antes e depois e comparam o resultado (mesmos lead achado, mesmo payload de envio, mesma ordem de consultas da janela de 24h).
6. **Interruptor de segurança (dark launch)**: todo código novo de runtime fica atrás de `BSUID_SUPPORT` (variável de ambiente das Edge Functions; **desligado por padrão**). Desligado, o comportamento em produção é idêntico ao de hoje: `findLeadByIdentity` devolve `null` sem consultar, `linkIdentity` e a captura de pares não fazem nada, o ramo BSUID do envio e o tratamento de `system` não rodam. O código vai para produção desligado, é provado ao vivo e só então é ligado; se algo estranho aparecer, desliga-se de novo (variável nova exige recriar o container: `up -d --no-deps functions`, não `restart`). O schema novo é aditivo e fica sempre ativo.
7. **Contabilidade de consultas — o que a "cascata" realmente custa.** A sequência BSUID → BSUID pai → telefone **não** é executada no caminho por telefone. Consultas novas por caminho (todas **depois** do processamento atual, em `try/catch` e com timeout curto, nunca antes do resultado de hoje):

| Caminho | Consultas novas |
|---|---|
| Inbound com telefone, **sem** BSUID no payload (hoje quase só payload antigo/sintético: a Meta manda o BSUID em todo webhook desde abril/2026) | **0** |
| Inbound com telefone **e** BSUID (**o caso real de hoje**) | +1 escrita (upsert da identidade) **depois** de todo o processamento atual, em `try/catch` com timeout de 2 s; falha ou timeout só gera `console.warn` e o resultado é o mesmo de hoje |
| Inbound **sem** telefone (hoje: descartado) | +1 ou +2 leituras (BSUID, BSUID pai); antes eram 0 e a mensagem se perdia |
| Status `delivered`/`read` com BSUID (**o caminho de maior volume**: 1 a 2 webhooks por mensagem de campanha) | +1 leitura em lote + inserts só das identidades ausentes, no máximo 20 pares por requisição, depois do handler atual. Por ser o único caminho que multiplica a carga, fica atrás de um **segundo interruptor** (`BSUID_CAPTURE_STATUSES`, desligado por padrão), ligado por último e só depois de medir a carga do banco com o primeiro interruptor já ligado |
| Envio com telefone válido | **0** |
| Envio sem telefone/inválido (hoje: falha imediata) | +1 leitura de identidade |
| Janela de 24h por telefone | **0** (BSUID só como 3º passo, quando não há telefone) |

### O que muda no comportamento de hoje (resposta curta: quase nada)

| Item | Mudança | Status |
|---|---|---|
| Fluxo por telefone (inbound, opt-out, automações, IA, janela 24h, envio, campanhas) | **Nenhuma** | garantido pelas regras 1-5 |
| Mensagem sem `from` | Deixa de ser descartada em silêncio: tenta BSUID; sem BSUID, descarta como hoje **mais um log** | capacidade nova (hoje é perda de dado) |
| Envio com telefone ausente/inválido **e** identidade BSUID ligada | Envia por BSUID em vez de falhar com `missing_phone`/`invalid_phone` | capacidade nova (só vale para quem tem identidade) |
| Schema | `whatsapp_messages.phone` aceita NULL; tabela e colunas novas | aditivo; as linhas atuais continuam com telefone |
| Mensagem `system` (ex.: troca de número do usuário) | **Hoje** cai no fluxo de inbound com corpo vazio (grava linha e chama `trigger-processor` `message_received`). Proposta: tratar como evento de identidade, não como resposta do lead | **única mudança de comportamento atual — precisa do OK do dono** (recomendo fazer: não é uma resposta do lead) |
| `flow-processor`: nó sem destino vira "sucesso" | **Não muda** nesta entrega (era uma sugestão de correção do workflow; fica como follow-up opcional, §9) | removido do escopo |
| Textos legais `2026-10d-accept` (re-aceite) | Afeta todos os usuários | decisão D4 do dono |

## 3. Fatos da Meta (documentação oficial, lida em 05/10/2026)

*A documentação diz "any changes are subject to change"; tratar como contrato provisório e capturar payload real antes de fixar o shape (lição do bug "Sincronizando 0%").*

- **Formato**: `US.13491208655302741918` (ISO-3166 alpha-2 + `.` + até 128 alfanuméricos). Pai: `US.ENT.<…>`. Usar o valor inteiro, sem alterar nada.
- **Escopo**: único por par (portfólio de negócios, usuário). Número comercial de **outro** portfólio não consegue usar o BSUID.
- **Quando o telefone some**: só para quem **adotou username**, e não se (a) mandamos/ligamos para o telefone dele, (b) recebemos mensagem/ligação do telefone dele nos últimos 30 dias — avaliado **por número comercial** —, ou (c) ele está na contact book. Usernames de usuário estão em liberação gradual em 2026; **o BSUID aparece em todos os webhooks desde abril/2026, mesmo sem username**.
- **Webhooks de mensagem**: `contacts[].user_id`, `contacts[].parent_user_id?`, `contacts[].profile.username?` (**dentro de `profile`**), `contacts[].wa_id?` (opcional); `messages[].from?` (opcional), `from_user_id`, `from_parent_user_id?`.
- **Status** (`statuses[]`): `recipient_id?` (some se enviamos para BSUID e o telefone não pode ser incluído), `recipient_user_id` (sempre, exceto `failed` enviado para telefone), `recipient_parent_user_id?`; `contacts[]` com `wa_id?`, `user_id`, `profile.username?` (username só em delivered/read) — **omitido em `failed`**.
- **Mudança de número do usuário** (BSUID é regenerado): chega **de duas formas**: (1) `messages[].type = "system"` com `system.type = "user_changed_user_id"`, `system.user_id` (novo), `system.body = "User <nome> changed from <BSUID antigo> to <BSUID novo>"`; (2) campo assinável **`user_id_update`** com `user_id.previous/current` e `parent_user_id.previous/current`. O segundo exige assinar o campo no App Dashboard.
- **Envio**: corpo `{ messaging_product, recipient_type: "individual", recipient: "<BSUID>", … }` **sem** `to`. Com `to` e `recipient` juntos, vale `to`. Resposta: `contacts[0].input`, `wa_id` (omitido se enviado a BSUID), `user_id` (só se enviado a BSUID). Erro novo `131062` ("BSUID recipients are not supported for this message") para templates de autenticação.
- **Coexistência**: `history` (`threads[].id?`, `threads[].context.{wa_id?,user_id,parent_user_id?,username?}`, `messages[].from?/from_user_id`, `message_echoes[].to?/to_user_id`), `smb_message_echoes` (`contacts[]`, `message_echoes[].to?/to_user_id`), `smb_app_state_sync` (`state_sync[].contact.{phone_number?,user_id,parent_user_id?,username?}`).
- **Pedir telefone ao usuário**: botão `REQUEST_CONTACT_INFO` (templates utility/marketing e interativa `request_contact_info`); o telefone chega num webhook `contacts` (`origin: contact_request`). Disponível desde julho/2026.
- **Não tratado hoje e fora de escopo** (ver §9): campo `user_preferences` (preferência de mensagens de marketing do usuário, carrega BSUID).

## 4. Estado atual do código (confirmado)

| Ponto | Arquivo:linha | Problema |
|---|---|---|
| Descarte mudo | `meta-whatsapp-webhook/index.ts:292-293` | `const phone = msg.from; if (!phone) continue` — antes de `findLead` e de `applyOptOutSignal`; um "PARAR" sem `from` nunca descadastra |
| Tipos | `extract-meta.ts:34-50, 64-71`; `index.ts:106` | `MetaMessage.from: string`, `MetaStatus.recipient_id: string` obrigatórios; `contacts[]` sem `user_id`/`username` |
| Roteamento | `index.ts:701` | `routeChange` só trata `field === 'messages'`; `user_id_update` é descartado (e cai antes no gate de `phoneNumberId`) |
| Mensagem `system` | `extract-meta.ts:30-32,106-108` | tipo existe na união, mas **ninguém filtra**: cai no fluxo normal com corpo vazio (a verificar se grava linha e dispara automação) |
| `findLead` ×5 | `index.ts:731`, `handle-contact-sync.ts:100`, `handle-history-sync.ts:238`, `handle-echo.ts:102` (+ `whatsapp-webhook/index.ts:1022`) | só por `phone_digits`; cópias byte-a-byte |
| Schema | `014_whatsapp_messages.sql`, `389_…phone_digits…` | `whatsapp_messages.phone NOT NULL`; `leads.phone_digits` gerada só de `phone` |
| Envio | `_shared/whatsapp/provider.ts:43,88`; `meta-dispatch.ts:40,77` | `to: string` (telefone E.164); corpo `{ messaging_product, to }` |
| 3 motores | `send-whatsapp/index.ts:~1785,~1806,~2892`; `trigger-processor/index.ts:~970,~1050`; `flow-processor/index.ts:956,~1049` | gates por `lead.phone`, `normalizeBrazilianPhone`; no `flow-processor` a falta de destino vira "sucesso" silencioso |
| Outbound | `_shared/whatsapp/record-outbound.ts:42` | grava o destino em `phone` |
| LGPD | `086…`/`586_lgpd_erase_clears_form_source_id.sql`, `export-user-data/index.ts:154,214` | `erase_lead_data`, export e `data-subject-request` não conhecem BSUID |

## 5. Design

### 5.1 Modelo de dados (migration única de schema; número = próximo livre, hoje 602)

**Tabela lateral** `lead_whatsapp_identities`:

```
id            uuid pk default gen_random_uuid()
org_id        uuid not null references organizations(id) on delete cascade
lead_id       uuid not null references leads(id) on delete cascade
waba_id       text                     -- WABA da instância onde o par foi visto (preferência de envio); nullable porque whatsapp_instances.waba_id é nullable (migration 515) — sem ele, o envio aceita qualquer identidade da org
bsuid         text not null
parent_bsuid  text
username      text
linked_via    text not null check (linked_via in ('inbound','status','contacts','coexistence','user_id_update','system_message'))
first_seen_at timestamptz not null default now()
last_seen_at  timestamptz not null default now()
superseded_at timestamptz              -- BSUID antigo após troca de número
unique (org_id, bsuid)
index  (lead_id)
index  (org_id, parent_bsuid) where parent_bsuid is not null
```

- **Quem escreve**: só `service_role` (Edge Functions). Policy de SELECT por `org_id = my_org_id()` (a UI lê o `username`). **Sem** policy de escrita para `authenticated`, então não precisa das 3 policies `payment_gate_*`; mas o `ALTER DEFAULT PRIVILEGES` do schema `public` concede `ALL` a `anon`/`authenticated` em tabela nova → **`REVOKE ALL … FROM PUBLIC, anon, authenticated` explícito + `GRANT SELECT … TO authenticated`**, e conferir com `has_table_privilege` nas 3 roles dentro do dry-run.
- `ON DELETE CASCADE` em `lead_id` **não cobre LGPD**: `erase_lead_data` anonimiza a linha de `leads`, não a apaga. A migration reescreve `erase_lead_data` (a partir da definição **viva** via `pg_get_functiondef`, nunca da 586 por cópia — 3ª instância documentada da armadilha do `CREATE OR REPLACE`) para `DELETE FROM lead_whatsapp_identities WHERE lead_id = …` e apagar as linhas de `whatsapp_messages` que carreguem esses BSUIDs mesmo com `lead_id` NULL (hoje essas linhas escapam do `DELETE` por `lead_id`).
- **`whatsapp_messages`**: `phone DROP NOT NULL`; `contact_bsuid text`, `contact_parent_bsuid text` (servem inbound e outbound); `CHECK (phone IS NOT NULL OR contact_bsuid IS NOT NULL)`; índice parcial `(instance_id, contact_bsuid, sent_at DESC) WHERE direction = 'inbound'`. Antes de relaxar, ler `pg_get_constraintdef` e os índices vivos que assumem `phone` (`idx_wa_messages_org_phone`, índice da 521).
- `leads.phone_digits` **não muda**.
- **Teste SQL obrigatório** (`supabase/tests/`): como `authenticated` (`SET LOCAL ROLE` + `request.jwt.claims`), (i) não lê identidade de outra org, (ii) não escreve, (iii) `erase_lead_data` zera identidades e mensagens por BSUID.

### 5.2 Resolução de lead por identidade — módulo **novo** `_shared/whatsapp/lead-identity.ts` (as cópias de `findLead` ficam intactas)

As 4 cópias de `findLead` do canal Meta (`index.ts:731`, `handle-contact-sync.ts:100`, `handle-history-sync.ts:238`, `handle-echo.ts:102`) e a do Evolution (`whatsapp-webhook/index.ts:1022`) **não são refatoradas nem consolidadas** (regra 2 da §2b; consolidar é um follow-up opcional, §9). O módulo novo expõe duas funções, chamadas *ao lado* do `findLead` existente:

- `findLeadByIdentity(supabase, { orgId, bsuid?, parentBsuid? }) → { id, unsubscribed_whatsapp } | null` — mesma forma de retorno do `findLead` de hoje, para encaixar sem mexer no resto do código.
- `linkIdentity(supabase, { orgId, leadId, wabaId, bsuid, parentBsuid?, username?, via })` — best-effort, **nunca lança**.

Uso em cada ponto de entrada (precedência = telefone, como hoje):

```
lead = phone ? await findLead(phone)            // caminho de hoje, inalterado
             : null
if (!lead && (bsuid || parentBsuid))
  lead = await findLeadByIdentity(...)          // só onde hoje a mensagem seria descartada
if (lead && bsuid) await linkIdentity(...)      // vínculo oportunista, try/catch
```

Regras:
- Sempre `org_id`; sempre `lgpd_erased_at IS NULL` (um BSUID preservado reaproveitaria lead anonimizado); BSUID de outra org nunca casa. Busca por `(org_id, bsuid)` e depois `(org_id, parent_bsuid)`.
- **Telefone presente sempre vence** (como hoje). Se o telefone achar o lead A e o BSUID já estiver ligado ao lead B, mantém A e registra `console.warn` `identity_conflict` (sem PII); a identidade não é movida.
- `linkIdentity`: `INSERT … ON CONFLICT (org_id, bsuid) DO UPDATE SET last_seen_at/username`; **checar `.error`** (`data` e `error` do PostgREST são mutuamente exclusivos) e tratar `23505`; falha só vira `console.warn`.
- Nunca sobrescrever `leads.phone`/`name` automaticamente.

### 5.3 Captura ansiosa de pares (a principal mitigação)

O descarte só acontece quando **ainda não temos o BSUID do lead e o telefone já sumiu**. Então ligamos pares **enquanto o telefone ainda vem**:
- `statuses` `delivered`/`read` de nossos próprios envios (campanhas): `contacts[].user_id` + `recipient_id` → lead pelo telefone → upsert da identidade. Lote por requisição: deduplicar em memória, consultar identidades existentes por `bsuid IN (…)` e inserir só as ausentes (evita amplificação de escrita; `MAX_ITEMS_PER_CHANGE=80` já limita).
- Inbound com `from` **e** `from_user_id`; `contacts` webhook (`origin: contact_request`); `smb_app_state_sync` (`phone_number` + `user_id` de **todos** os contatos do app do cliente) e `history`/`smb_message_echoes` (`context`/`contacts[]`).

### 5.4 Webhook inbound Meta (`meta-whatsapp-webhook`)

- `handleMessages`: o `if (!phone) continue` (linha 294) passa a registrar um aviso e continuar descartando (Task 4, **feita**); com a Task 10 e o interruptor ligado, só descarta quando não há `from` **nem** `from_user_id`/`from_parent_user_id` — sem nenhuma pista, o resultado é o mesmo de hoje (descarta) **mais um log**. **O log nunca leva `wamid`, BSUID nem username**: o `wamid` do WhatsApp embute o telefone do usuário em base64, o dado que a Meta ocultou. Com `from`, **nada muda**. Sem `from` mas com BSUID, segue o mesmo pipeline com o lead resolvido por `findLeadByIdentity` (§5.2). Dedup por `wamid` (`whatsapp_webhook_dedup`) continua independente de `from`. Sem lead (D3): `console.warn` com `wamid` (**nunca BSUID/username em log persistente**), sem criar lead.
- Pontos do pipeline que usam `phone` e precisam de um valor quando ele é nulo — **só** nesse caso novo; com `phone` presente continuam idênticos: histórico de 72h da IA (linha ~625, `.eq('phone', phone)` fica como está; sem `phone`, filtra por `contact_bsuid`), INSERT em `whatsapp_messages` (grava `phone` quando existe e `contact_bsuid`/`contact_parent_bsuid` sempre que vierem), guarda anti-flood (já usa `lead_id`).
- **Mensagem `system`** *(única mudança do comportamento atual — depende do OK do dono, ver §2b)*: hoje uma mensagem `type: "system"` que traga `from` entra no pipeline como se fosse resposta do lead (corpo vazio, grava linha, chama `trigger-processor` `message_received`). Proposta: ramo no topo do loop (`type === 'system'` → `handleSystemMessage`): `user_changed_user_id` atualiza a identidade; demais tipos são ignorados com log; **nunca** viram inbound/automação/IA. Antes de decidir, o plano inclui medir em produção quantas linhas de `whatsapp_messages` inbound com corpo vazio e tipo `system` já existem.
- **`user_id_update`**: tratar **antes** do gate `if (!phoneNumberId) continue` (como `account-update.ts`, resolvendo instância por `entry.id`/`metadata`); idempotente em relação ao system message (mesma `unique (org_id, bsuid)`): marca `superseded_at` no BSUID anterior e cria/atualiza o atual (e o pai). Sem lead pelo BSUID anterior e com `wa_id` → lead por telefone; senão log.
- INSERT em `whatsapp_messages` grava `contact_bsuid`/`contact_parent_bsuid`; `phone` pode ser NULL.
- `handle-statuses` (correlaciona por `wamid`, não muda) + captura de §5.3; `handle-echo` (`to_user_id`), `handle-history-sync` (`thread.id`/`context`, `from_user_id`, `to_user_id`; distinguir telefone de BSUID pelo formato `^[A-Z]{2}\.`), `handle-contact-sync` (campo `contact.phone_number`; contato só com BSUID é vinculado se o lead já existe, senão pulado com log; `whatsapp_synced_contacts.phone NOT NULL` fica como está na v1).
- **Opt-out**: `applyOptOutSignal` já opera por `lead_id`; basta o lead ser resolvido por BSUID. O caminho BSUID-only precisa dos mesmos guardas do detector (palavra inteira, rodapé do sistema removido, teto de 2000 caracteres, `.error` checado).

### 5.5 Janela de 24h e registro outbound

- `window-check.ts` (`isWithin24hWindow`): **a ordem de hoje não muda** — (1) por `phone` (indexado), (2) fallback por `lead_id` (Bloco 2b). Acrescenta-se um **terceiro passo, só quando o destino é BSUID** (sem telefone): `(instance_id, contact_bsuid)` inbound. A assinatura ganha um parâmetro **opcional** no fim (`bsuid?`); chamadores atuais continuam iguais. Nunca `.eq('phone', bsuid)`. Testar o caso "zero linhas" (o fail-open cobre erro de query, não ausência) e provar com teste golden que a sequência de consultas por telefone é a mesma de hoje.
- `record-outbound.ts`: parâmetros novos **opcionais** (`bsuid?`, `parentBsuid?`) gravados em `contact_bsuid`/`contact_parent_bsuid`; o campo `phone` e o comportamento atual ficam como estão; **nunca** BSUID em `phone`.

### 5.6 Envio (3 motores, na mesma tarefa)

- `_shared/whatsapp/recipient-resolve.ts`: `resolveMetaRecipient(lead, identities, instance) → { kind: 'phone'|'bsuid'|'parent_bsuid', value } | null`. Telefone válido (via `normalizeBrazilianPhone`) vence (A2); telefone ausente **ou inválido** + identidade com `waba_id` da instância → BSUID; senão BSUID pai; senão `null` (→ `missing_phone`). BSUID nunca passa por `normalizeBrazilianPhone`.
- `provider.ts` (**aditivo**): `MetaSendParams` mantém `to` (telefone) e ganha `recipientBsuid?: string`; **exatamente um** dos dois vem preenchido. Com `to`, o corpo da requisição é **idêntico ao de hoje** (`{ messaging_product, to }`); com `recipientBsuid`, o corpo é `{ messaging_product, recipient_type: 'individual', recipient }` **sem `to`**. `to` deixa de ser obrigatório no tipo, mas todo chamador atual continua passando `to` e não muda. `meta-dispatch.ts` repassa o campo novo até `sendTemplate`/`sendFree`/`isWithin24hWindow`.
- Call sites: só os **pontos onde o destino é decidido** ganham um ramo novo — telefone válido segue o caminho de hoje; telefone ausente/inválido **e** identidade ligada segue o ramo BSUID; sem nenhum dos dois, o resultado é o de hoje (`missing_phone`, `invalid_phone`, `return` silencioso). São: `send-whatsapp` (**dois loops**), `trigger-processor` (`if (!lead.phone) return` ~970) e `flow-processor` (`hasDestination` 956). **O comportamento do `flow-processor` quando não há destino não muda** (continua registrando como hoje). Motor irmão: aplicar `trigger-processor` e `flow-processor` juntos.
- Erros: `131062` → `error_kind` permanente novo em `_shared/send-errors.ts` **e** nos 3 espelhos (`RecipientErrorKind` em `src/shared/types/database.ts`, `META` em `recipientErrorMeta.tsx`, `retryEligibility.ts`), tipando os `Set` como `Set<RecipientErrorKind>` para o compilador pegar drift.
- **Audiência de campanha**: mapear (a verificar no plano) os filtros/contagens que exigem `phone` no wizard e nas RPCs de recipients, para que lead com identidade BSUID e instância Meta entre na audiência.
- Freio diário de aquecimento (`get_instance_sent_today`): independente do identificador (`campaign_recipients` + `transactional_send_log`); manter `instance_id` no `logTransactionalSend`.

**Alcance honesto de D1:** com D3 (não criar lead a partir de inbound) e leads nascendo de Maps/CSV/formulário/API, o envio só por BSUID alcança: lead com telefone ausente/inválido que já tem BSUID ligado, e lead que trocou de número. É pouco hoje, mas é o que o dono decidiu e evita o "silent success". Por isso a **ingestão pode ir antes do envio** (correção da síntese do workflow, que pedia as duas juntas): sem lead criado por inbound, nenhuma identidade nasce sem telefone prévio.

### 5.7 Frontend

`DbLead.phone` já é `string | null`. Mostrar `@username` (somente leitura) em `LeadDetailModal` e no cabeçalho da conversa/inbox, via hook único `useLeadWhatsappIdentity(leadId)` (chave de query única, sem duplicar `queryFn`). **Verificar** telas que agrupam/exibem por `phone` (inbox/conversas, `LeadContactInfo`, `LeadRow`) para não quebrar com `phone` nulo. Sem nova origem de lead, sem env `VITE_*`, sem mudança de CSP.

### 5.8 LGPD, API e textos legais

- BSUID e username são dado pessoal (LGPD art. 5º I). Retenção: igual à do lead (cascade na org; apagado em `erase_lead_data`).
- `export-user-data` (`leads` ~154, `whatsapp_messages` ~214): incluir identidades e as colunas novas. `data-subject-request` (titular por e-mail/telefone): estender para `username` (normalizado em minúsculas) — ler a função antes; se virar escopo grande, tratar como follow-up e **documentar a limitação** na Política.
- API pública e webhooks de saída: **contrato inalterado** (A5); `lead.phone` já pode ser `null` — conferir a documentação da API.
- **Textos legais** (`TERMS_VERSION = 2026-10d-accept`, **letra, nunca sufixo de dia**; servidor `COLLATE "C"`): Política (dados tratados: BSUID e username do WhatsApp; Meta já é subprocessadora) e Ajuda; `TERMS_PUBLISHED_AT`, `TERMS_CHANGES` e as datas de Termos/Política/LGPD **no mesmo commit**; atualizar `termsVersion.test.ts`, `terms_acceptance_monotonic_test.sql`, `e2e/prod/terms-gate-layout.spec.ts`. Fato-checagem linha a linha contra o código por agente e **OK do jurídico antes de publicar**. Se as Tasks 8-11/13 (preferências de notificação) saírem antes, elas usam a `10d` e esta passa a `10e` (e vice-versa).

## 6. Fases e ordem de deploy

| Fase | Entrega | Observação |
|---|---|---|
| **0** | Tipos honestos (`from?`, `recipient_id?`, campos novos) + `console.warn` com `wamid` no descarte + consulta read-only aos logs de produção + medir as linhas `system` já gravadas. **O filtro de `system` só entra com o OK do dono** (§2b) | Hotfix barato, sem schema e sem mudar comportamento. O compilador (`pnpm build`/`tsc -b`, `deno check`) lista o resto dos pontos cegos |
| **1** | Migration (§5.1) com `erase_lead_data` reescrita da definição **viva** | Dry-run `BEGIN;`/`ROLLBACK;` + testes SQL como `authenticated` |
| **2** | Módulo novo `lead-identity.ts` + captura ansiosa (§5.2-5.3) | **Aditivo**: as 5 cópias de `findLead` não são tocadas |
| **3** | Webhook: inbound, `system`, `user_id_update`, echo/history/contact-sync, opt-out BSUID-only | Depois: o dono **assina o campo `user_id_update`** no App Dashboard |
| **4** | Janela de 24h + `record-outbound` | |
| **5** | Envio nos 3 motores + audiência + `error_kind` | Mesma tarefa para os 3 motores |
| **6** | Frontend | Verificar o deploy pelo conteúdo do chunk lazy |
| **7** | LGPD (export, titular) + textos legais + `2026-10d-accept` | Jurídico antes de publicar |
| **8** | Verificação ao vivo e deploy final | `committed` ≠ `deployed`; auditoria por `md5sum` de **todo** `_shared` |

**Ordem de deploy**: migration → `_shared` + Edge Functions (`meta-whatsapp-webhook`, `send-whatsapp`, `trigger-processor`, `flow-processor`) → assinatura do campo na Meta → frontend. Sem env nova (nenhum `ARG`/`ENV`, nenhum `up -d --no-deps functions` por env).

## 7. Riscos e armadilhas do CLAUDE.md que se aplicam

`CREATE OR REPLACE` perde lógica (reescrever `erase_lead_data` da definição viva) · `REVOKE` por coluna é no-op e `REVOKE … FROM PUBLIC` sem `anon, authenticated` também (revogar nas 3 roles e conferir com `has_*_privilege`) · `data`/`error` do PostgREST são exclusivos (checar `.error` em todo upsert de identidade) · motores irmãos (`trigger-processor`/`flow-processor`) · `error_kind` com 3 espelhos · drift de `_shared` e arquivo "mesmo nome, versão antiga" (hash de conteúdo, CRLF normalizado) · deploy do webhook externo exige `verify_jwt=false` e HMAC intacto · `lgpd_erased_at IS NULL` em toda leitura nova de `leads` · `now()` é o início da transação (usar `clock_timestamp()` se ordenar/paginar por `created_at`) · trigger em tabela quente precisa de custo O(1) (não há trigger novo previsto) · fuso de Brasília em qualquer texto/nota para o cliente · `2 revisores independentes` (`security-reviewer` + `code-reviewer`) sobre o diff antes de publicar, pois a mudança toca identidade, opt-out, cota e LGPD.

## 8. Verificação

- **Não-regressão (golden) — obrigatório, roda antes de qualquer outra coisa**: com payloads **só de telefone** (inbound texto/mídia/clique/opt-out, status, echo, history, contact-sync), o antes e o depois produzem o mesmo lead, as mesmas linhas gravadas em `whatsapp_messages`, a mesma chamada ao `trigger-processor` e a mesma sequência de consultas da janela de 24h; e `sendViaMetaOfficial` com `to` gera o **mesmo corpo** de requisição de hoje. Falha de `linkIdentity`/captura de pares (erro simulado) **não** altera o resultado do processamento.
- **Deno**: fixtures sintéticas com os formatos da §3 (inbound BSUID-only com e sem `from`, status com/sem `recipient_id`, `failed` sem `contacts`, `user_id_update`, `system user_changed_user_id`, `history`/`smb_message_echoes`/`smb_app_state_sync` com BSUID); `resolveLead` (cascata, conflito, org errada, lead anonimizado); `resolveMetaRecipient` (telefone, BSUID, telefone inválido+BSUID, nada); `provider` (`to` × `recipient`, nunca ambos); `window-check` (zero linhas); mapeamento do `131062`. Suíte Deno completa e `pnpm build`/`tsc -b` limpos (`tsc --noEmit -p .` é no-op).
- **SQL**: testes do §5.1 + dry-run da migration.
- **Ao vivo**: payload sintético **assinado com HMAC** entregue ao webhook pela rede interna (Kong), com e sem `from`; captura ansiosa conferida numa campanha de teste do dono; envio por BSUID só com lead que **não** pediu para parar (o lead de teste do dono fez opt-out em 2026-09-28 — não contornar). O que não puder ser exercitado ao vivo é documentado como tal.

## 9. Fora de escopo (follow-ups conscientes)

1. **Webhook `user_preferences`** (usuário desliga mensagens de marketing; carrega BSUID): hoje não assinado nem tratado. Candidato forte a sinal de opt-out de marketing — decidir à parte.
2. **Botão `REQUEST_CONTACT_INFO`** para obter o telefone de quem adotou username (e preencher `leads.phone` vazio quando `origin = contact_request`).
3. **Telefone possivelmente desatualizado** quando o usuário troca de número: avisar a org na UI (hoje só registramos a troca).
4. Business username (reserva a partir de 29/06/2026), inscrição em parent BSUID, `whatsapp_synced_contacts` com `phone` nulo, `username` em CSV/API.
5. **Consolidar as 5 cópias de `findLead`** num módulo único (hoje intocadas, por causa da regra de ouro §2b) — refatoração à parte, só com os testes golden já no lugar.
6. **`flow-processor` registra "sucesso" quando o nó não tem destino** (achado do workflow, comportamento atual, fora desta entrega): trocar por `skipped` com motivo explícito é uma correção separada.

## 10. Pendências não-código (dono / Meta)

1. **Antes de implementar**: ler os logs reais de produção (`tail` direto no `*-json.log`, nunca `docker logs`) atrás de payload com `from_user_id` sem `from`. Se aparecer, o lead/PARAR perdido já existe e a Fase 0 sobe como hotfix isolado.
2. Depois do deploy do handler: assinar o campo **`user_id_update`** em *App Dashboard › WhatsApp › Webhooks*.
3. Orientar clientes a manter o **Contact Book** da Meta ligado.
4. Validação jurídica do texto e decisão final sobre o re-aceite (D4 já decidido).
