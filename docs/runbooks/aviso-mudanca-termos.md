# Aviso de mudança dos Termos/Política (30 dias antes da vigência)

> A seção 10 da Política de Privacidade promete avisar por e-mail **30 dias antes** de uma mudança relevante. Este runbook é o procedimento que cumpre essa promessa. Credenciais, IP e tokens **nunca** entram aqui: só placeholders (`<ip-do-kong>`, `<token>`).
>
> Peças: `TERMS_RELEASE` (`src/shared/lib/termsVersion.ts`) · `termsGateState` (`src/shared/lib/termsGate.ts`) · `TermsGate` (modo bloqueante/opcional) · `TermsNoticeBanner` · tabela `terms_notices` (migration 604) · Edge Function `send-terms-notice` · e-mail `terms_update_notice`.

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
2. **Deploy do backend**: `_shared` primeiro (`transactional-templates.ts`, `terms-notice-run.ts`), depois `send-transactional-email` e `send-terms-notice`, com `md5` CRLF-normalizado contra o servidor (ver `deploy-backend-vps.md`). Migration 604 já está aplicada.
3. **`dry_run`** (seção 4): só conta e devolve e-mails MASCARADOS; não reserva, não envia, não grava.
4. **`test_recipient`**: UMA mensagem `[TESTE]` ao endereço **do dono** (nunca de cliente). Confira o render no cliente de e-mail.
5. **Envio real**: sem `dry_run` nem `test_recipient`. Só funciona com `TERMS_NOTICE_TEXT_APPROVED=yes` no container (seção 7); sem ele a função devolve **412**.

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
- Respostas esperadas de erro: `403` (token ausente/errado), `422` (vigência < 30 dias, versão fora de `AAAA-MM[letra]-accept`, `changes` vazio), `412` (texto não aprovado), `429` (limite 20/h; falha fechada), `503` (ambiente incompleto).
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
- Cada chamada processa até ~50 s (o runtime mata aos 60 s). Resposta com `pending > 0` = chame de novo.
- A tabela some com a conta (`ON DELETE CASCADE`), por desenho: o direito de exclusão não é bloqueado.

## 7. Trava de aprovação do texto

`TERMS_NOTICE_TEXT_APPROVED` **não é definida por padrão** e só é ligada (`=yes`, com `up -d --no-deps functions` — `restart` não relê env) depois do OK por escrito do **advogado humano** ao texto do e-mail e à classificação `relevante`. A revisão de uma ferramenta de IA jurídica **não** substitui essa aprovação. `dry_run` e `test_recipient` funcionam sem a trava de propósito (não tocam em cliente).
