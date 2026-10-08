# Aviso de mudança dos Termos/Política (30 dias antes da vigência)

> A seção 10 da Política de Privacidade promete avisar por e-mail **30 dias antes** de uma mudança relevante. Este runbook é o procedimento que cumpre essa promessa. Credenciais, IP e tokens **nunca** entram aqui: só placeholders (`<ip-do-kong>`, `<token>`).
>
> Peças: `TERMS_RELEASE` (`src/shared/lib/termsVersion.ts`) · `termsGateState` (`src/shared/lib/termsGate.ts`) · `TermsGate` (modo bloqueante/opcional) · `TermsNoticeBanner` · tabela `terms_notices` (migration 604) · Edge Function `send-terms-notice` · e-mail `terms_update_notice`.

## Registro de envio

- **`2026-10e-accept` (enriquecimento de leads pelo site, `relevante`, vigência 12/11/2026):** enviado em 08/10/2026 por ordem expressa do dono ("Os emails estao aprovados sim, pode enviar, mas apenas para usuarios que estiver com a opcao marcada"), com `only_marketing_opt_in: true`. Resultado: 2 elegíveis, **2 `sent`** (com `message_id`), 0 falhas; repetir a chamada deu 0 elegíveis. As três variáveis da trava (seção 7) ficaram LIGADAS no servidor para esta versão e esta vigência.

## Estado de partida (2026-10-07)

A versão publicada (`2026-10d-accept`) entrou como **`informativa`** (`TERMS_RELEASE.kind`): vigência = publicação, nenhum aviso, nada muda para ninguém. **Nenhuma etapa abaixo é executada sem ordem expressa do dono.**

## 1. Classifique a mudança

Marque **`relevante`** se QUALQUER item for verdadeiro; senão, `informativa`:

- nova ESPÉCIE de dado pessoal tratado;
- nova FINALIDADE para dados já tratados;
- novo SUBPROCESSADOR (quem recebe dado);
- REDUZ um direito do titular ou do cliente;
- AUMENTA prazo de retenção.

`informativa` = correção de texto, esclarecimento, dado de contato, acréscimo que não muda nada do acima. Na dúvida, `relevante` (custa 30 dias; errar para o outro lado descumpre a seção 10).

## 2. Prepare a versão

1. Texto novo em `Termos.tsx` / `Privacidade.tsx` / `LGPD.tsx` / `Ajuda.tsx` (fato-checado contra o código, ver CLAUDE.md) e as datas de "Última atualização".
2. `TERMS_VERSION`: **letra**, nunca dia (`2026-10e-accept`, não `2026-10-07-accept` — a comparação é por texto bit a bit e `'0'` ordena antes de `'a'`). `termsVersion.test.ts` quebra se a nova não for estritamente maior que a anterior.
3. `TERMS_CHANGES`: um item `{ since: '<nova versão>', text: '…' }` por mudança, em linguagem de cliente.
4. `TERMS_RELEASE`: `kind: 'relevante'`, `publishedAt` = hoje, `effectiveAt` = **data prevista do envio + 30 dias + 1 dia de folga** (o servidor recusa vigência a menos de 30 dias do momento da chamada, limite inclusivo), e **`inForceVersion` = o `TERMS_VERSION` que está em vigor ANTES desta publicação**. Sem ele certo, o aviso libera quem deve o aceite do texto em vigor: só quem aceitou `inForceVersion` recebe o aviso não bloqueante antes da vigência; quem está atrás continua no modal (`termsGateState`, testado).
5. Texto do e-mail (`termsUpdateNoticeTemplate`): **revisado por advogado humano** antes do envio real.

## 3. Ordem de execução (cada passo só depois do anterior)

1. **Deploy do frontend** com a nova versão (banner e "Em vigor a partir de" passam a aparecer; o modal só bloqueia a partir de `effectiveAt`). Verifique pelo chunk (string literal nova), não pelo hash do `index`.
2. **Deploy do backend**: `_shared` primeiro, depois `send-transactional-email` e `send-terms-notice`, com `md5` CRLF-normalizado contra o servidor (ver `deploy-backend-vps.md`). **Não confie numa lista fixa de módulos**: rode `grep -n "_shared/" send-transactional-email/index.ts send-terms-notice/index.ts _shared/terms-notice-run.ts _shared/transactional-templates.ts` e compare o `md5` de CADA import (e dos imports deles). Subir só o `index.ts` com um `_shared` novo faltando derruba a função inteira (`Module not found`) — e `send-transactional-email` é a função de TODO e-mail transacional (renovação, pagamento recusado, LGPD). Hoje a lista inclui, além dos óbvios, `_shared/mask-email.ts` e `_shared/api/timestamps.ts`. Migration 604 já está aplicada.
3. **`dry_run`** (seção 4): só conta e devolve e-mails MASCARADOS; não reserva, não envia, não grava.
4. **`test_recipient`**: UMA mensagem `[TESTE]` ao endereço **do dono** (nunca de cliente). Confira o render no cliente de e-mail.
5. **Envio real**: sem `dry_run` nem `test_recipient`. Só funciona com `TERMS_NOTICE_TEXT_APPROVED=yes` **e** com `TERMS_NOTICE_VERSION` e `TERMS_NOTICE_EFFECTIVE_AT` no container, iguais ao corpo da chamada (seção 7); sem eles, ou com versão/vigência diferentes, a função devolve **412**. Isso impede a 2ª onda por erro de digitação na versão (a deduplicação é por usuário **e versão**) e e-mail com data diferente da do gate.

## 4. Como chamar (rede interna do Kong, sem Cloudflare)

O Cloudflare devolve `403 1010` para clientes programáticos e a função só aceita chamada servidor-a-servidor (`X-Internal-Token`). Rode no servidor, lendo o token **de dentro do container** e **sem imprimir** nada secreto:

```bash
KONG_IP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' <container-do-kong>)
TOKEN=$(docker exec <container-functions> printenv INTERNAL_FUNCTION_TOKEN)
# o token entra por stdin (-K -), não pela linha de comando (apareceria no `ps`)
printf 'header = "X-Internal-Token: %s"\n' "$TOKEN" | curl -sS -K - \
  -H 'Content-Type: application/json' \
  -d '{"version":"<AAAA-MM[letra]-accept>","effective_at":"<ISO com -03:00>","changes":["<item 1>","<item 2>"],"dry_run":true}' \
  "http://$KONG_IP:8000/functions/v1/send-terms-notice"
unset TOKEN
```

- `dry_run: true` → `{ eligible, pending, masked: ["j***@dominio.com", …] }`.
- `test_recipient: "dono@…"` (sem `dry_run`) → `{ ok: true }`.
- Envio real: o mesmo corpo sem `dry_run`/`test_recipient`.
- `only_marketing_opt_in: true` (booleano; texto/número/`null` dão 422): só avisa quem tem `profiles.email_marketing_opt_in = true` ("Novidades e promoções" em Configurações → Comunicações por e-mail). `false`, nulo ou coluna não lida ficam de FORA. Vale também no `dry_run`, então a contagem prévia é a real. **Atenção ao efeito:** quem desmarcou a opção NÃO recebe o e-mail de 30 dias (continua vendo o banner no app antes da vigência e o modal depois); a seção 10 da Política promete o aviso por e-mail, então usar o filtro é uma escolha do dono, não o padrão. O padrão sem o campo continua sendo "todos que precisam".
- Respostas esperadas de erro: `403` (token ausente/errado), `422` (vigência < 30 dias, versão fora de `AAAA-MM[letra]-accept`, `changes` vazio), `412` (texto não aprovado, ou versão/vigência diferentes das aprovadas no ambiente), `429` (limite 20/h; falha fechada), `503` (ambiente incompleto, ou `test_recipient` que o SMTP não aceitou). `effective_at` precisa ser ISO **com fuso** e uma data que exista no calendário (`2026-11-10T00:00:00-03:00`); sem fuso ou `2026-11-31` dão 422.
- Não cole o JSON de resposta com e-mails em ticket/chat: `masked` já é a forma segura.

## 5. Regra de produto: funcionalidade só liga na vigência

O aviso promete que a mudança vale **a partir de `effectiveAt`**. Qualquer funcionalidade que dependa do texto novo (nova coleta, novo subprocessador, nova finalidade) **só pode ser ligada nessa data** — nunca na publicação do texto. Feature-flag/env de ligação entra no checklist de deploy da data de vigência. O relógio do gate no navegador é UX, não segurança: quem decide é o servidor (aceite monotônico, migrations 589/601).

## 6. Prova e reenvio

Uma linha por (usuário, versão) em `terms_notices` (só `service_role`, ver migration 604):

```sql
SELECT status, count(*) FROM public.terms_notices WHERE version = '<versão>' GROUP BY 1;   -- sent / sending / failed
SELECT user_id, error, sent_at FROM public.terms_notices WHERE version = '<versão>' AND status = 'failed';
```

- `sent` = SMTP aceitou (`message_id` guardado). Dedup: índice único parcial em `sending`/`sent`, então rodar de novo **não** manda 2 e-mails à mesma pessoa.
- `failed` (sem e-mail, SMTP): repita o envio real — só as pendentes e as `failed` são tentadas.
- `sending` há mais de 10 min = a chamada que reservou caiu. **O envio real resolve essas reservas antes de listar quem falta** (o `dry_run` NÃO mexe nelas e por isso não as conta): se `transactional_send_log` mostra o e-mail como enviado, a linha vira `sent` e **não reenvia**; se não mostra, vira `failed` ("reserva expirada") e a pessoa volta à fila na mesma chamada; se o log/auth estiver indisponível, a reserva fica como está (`staleUnresolved` na resposta) e a próxima chamada tenta de novo. Nunca reenvia no escuro.
- `dry_run` precisa ser booleano de verdade (`true`/`false`): `"true"` (texto) devolve 422 em vez de virar envio real.
- Cada chamada processa até ~50 s (o runtime mata aos 60 s). **"Terminou" = `pending`, `failed`, `sendUnresolved`, `staleUnresolved` e `inFlight` todos 0** — nunca só "a resposta veio zerada". `inFlight` conta reservas `sending` ainda não vencidas (de outra chamada, ou de envio ambíguo): a pessoa fora de `eligible` por estar em `sending` NÃO foi avisada ainda. Se `inFlight` ou `sendUnresolved` for > 0, **espere mais de 10 min e chame de novo** (a reserva vence e a rotina de vencidas decide pelo log).
- **Envio ambíguo** (timeout, queda de conexão ou 5xx sem o JSON da própria função): o chamador desiste aos 20 s, mas o e-mail pode sair até ~60 s. Por isso a reserva NÃO vira `failed` na hora: fica `sending` (`sendUnresolved`) e só a rotina de vencidas, 10 min depois, decide (log mostra envio → `sent`; não mostra → volta à fila). Risco residual conhecido: `logTransactionalSend` nunca lança; se o INSERT do log falhar depois de o SMTP aceitar, a rotina reenvia (e-mail em dobro) — confira `platform_error_log` por `[logTransactionalSend]` antes de repetir.
- A tabela some com a conta (`ON DELETE CASCADE`), por desenho: o direito de exclusão não é bloqueado.

## 7. Trava de aprovação do texto

`TERMS_NOTICE_TEXT_APPROVED`, `TERMS_NOTICE_VERSION` e `TERMS_NOTICE_EFFECTIVE_AT` **não são definidas por padrão**. As três entram juntas (`=yes`, a versão `AAAA-MM[letra]-accept` e a vigência ISO com fuso, **copiadas literalmente de `TERMS_VERSION`/`TERMS_RELEASE.effectiveAt` do bundle publicado**; a versão segue o mês da PUBLICAÇÃO, não o da vigência — a migration 601 recusa aceite de mês além do próximo), cada uma no `.env` **e** no `docker-compose.dizpara-secrets.yml` (`NOME: ${NOME:-}`; sem o compose chega vazia ao container e a função devolve 412), e só são ligadas com `up -d --no-deps functions` (`restart` não relê env; confira com `printenv NOME` olhando só o comprimento) depois do OK por escrito do **advogado humano** ao texto do e-mail e à classificação `relevante`. A revisão de uma ferramenta de IA jurídica **não** substitui essa aprovação. `dry_run` e `test_recipient` funcionam sem a trava de propósito (não tocam em cliente).
