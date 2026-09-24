# Spikes ao vivo — WhatsApp oficial Fase 3 (Bloco 0)

Registro dos testes contra a Graph API real (v21.0) na WABA de teste da org **DizPara Admin**, feitos antes de escrever código da Fase 3. Plano macro: `~/.claude/plans/eventual-toasting-diffie.md` (seção "Bloco 0"). IDs de WABA/número/negócio da Meta não são segredos; token e app secret nunca saíram do servidor.

Status: **em andamento** (S1, S5, S6 concluídos; S2, S3, S4-envio e formato do clique aguardando cartão na WABA de teste + janela de 24h aberta).

---

## S1 — Resumable Upload com token do cliente → `header_handle` → criar template rico ✅

- `POST /{META_APP_ID}/uploads?file_name&file_length&file_type` com `Authorization: Bearer <token do System User do CLIENTE>` → `{"id":"upload:..."}`. **Funciona com o token do cliente**; não precisa de app token nem de token do Tech Provider.
- `POST /{upload_id}` com `Authorization: OAuth <mesmo token>` + `file_offset: 0` + corpo binário → `{"h":"4:...:..."}` (~211 chars).
- `POST /{WABA}/message_templates` com `HEADER format=IMAGE example.header_handle=[h]` → aceito (`PENDING`). Criados: `dzp_spike_rico_img` (header imagem + body com `{{1}}` + footer + 2 QUICK_REPLY + URL dinâmica + COPY_CODE) e `dzp_spike_carrossel` (body + CAROUSEL com 2 cards imagem, cada um com QUICK_REPLY + URL dinâmica).

**Decisão:** o backend gera o handle no `submit`/`edit` com o próprio token do cliente (`get_meta_token`) + `META_APP_ID` (env já existente nas functions). Sem fallback necessário.

### Regras da Meta descobertas na criação (entram no `validateTemplateForSubmit`)
- **Variável não pode ser o primeiro nem o último token do corpo — pontuação depois dela NÃO conta como texto.** `"Confira as ofertas da semana, {{1}}!"` foi recusado (`error_subcode 2388299`, "Leading or Trailing Params Not Allowed"); `"... {{1}}! Aproveite enquanto durar."` passou. Regra de validação: remover pontuação/espaço do fim e do começo antes de checar se sobra `{{...}}` na borda.
- Nome duplicado no mesmo idioma: `error_subcode 2388024` ("Content in This Language Already Exists") — traduzir pra "Já existe um template com esse nome e idioma".

### Formato devolvido pelo GET (entra no parser e no sync)
- `example.header_handle` volta como **URL assinada do CDN** (`https://scontent.whatsapp.net/...&oe=<hex>`, validade ~30 dias), não como o handle enviado. Consequências: (a) template importado não tem handle reutilizável — editar header exige novo upload; (b) a URL serve pra miniatura/preview, mas expira e o domínio precisa estar no `img-src` do CSP (conferir no Bloco 3/4).
- `COPY_CODE`: enviamos `example: "BLACK20"` (string) sem `text`; a Meta devolve `text: "Copiar código da oferta"` (auto) e `example: ["BLACK20"]` (array). Parser aceita os dois.
- `parameter_format` vem em todo template (`POSITIONAL` quando não especificado).

## S5 — Sinal de pagamento/saúde da WABA ✅ (hipótese original REFUTADA)

- `GET /{WABA}?fields=primary_funding_id` → **erro 10**: "requires that the Business that owns this App is a Business Solution Provider". Tech Provider **não lê** `primary_funding_id`.
- `currency` é **omitido silenciosamente** da resposta (nem erro, nem valor).
- Liberados: `health_status`, `business_verification_status`, `account_review_status`, `ownership_type` (`CLIENT_OWNED`), `on_behalf_of_business_info`, `timezone_id`, `message_template_namespace`.
- **`health_status` (no número ou na WABA) é o sinal certo**: WABA de teste sem cartão devolve entidade `WABA` com `can_send_message: BLOCKED` e `errors[].error_code: 141006` ("There is an error with the payment method. This will block business initiated conversations."). Também aparecem `141010` (negócio não verificado → `LIMITED`) e `additional_info` sobre nome de exibição não aprovado.

**Decisão (substitui a do plano):** `deriveBillingStatus` lê `GET /{phone_number_id}?fields=health_status,quality_rating,messaging_limit_tier` e procura erro 141006 na entidade WABA (→ `missing`); `can_send_message` BLOCKED sem 141006 → `blocked`; LIMITED → `limited`; AVAILABLE → `ok`. Aviso de moeda BRL sai do escopo (campo não legível por Tech Provider) — vira só texto de ajuda no checklist ("cadastre em Real/BRL").

### Achado de dado desatualizado (entra no Bloco 5)
- A Meta informa `quality_rating: GREEN` e `messaging_limit_tier: TIER_250`, mas `whatsapp_instances` da conexão de teste tem `UNKNOWN`/vazio. O mesmo GET de saúde deve atualizar essas duas colunas (via service_role, protegidas pelo trigger novo da migration 532).

## S6 — Formato dos templates no GET ✅ (parcial)

- `fields=components,parameter_format,quality_score,rejected_reason,previous_category` funciona.
- **A Meta recategoriza sozinha**: os 2 templates antigos da org de teste foram criados como `UTILITY` e hoje são `MARKETING` (`previous_category: UTILITY`), mas o banco local ainda diz `UTILITY`. Confirma que o `sync` precisa atualizar `category` (custo estimado e regra de janela dependem disso).
- Pendente: teto de tamanho do payload de quick reply (vai no envio T1, payload de 200 chars).

## S2 / S3 / S4-envio / formato do clique — aguardando

Script pronto (`spike_sends.py`, modos `free` e `template`). Bloqueios:
1. WABA de teste com 141006 → envio de template (business-initiated) bloqueado até o usuário cadastrar cartão (em andamento, 2026-09-23).
2. Janela de 24h fechada (última mensagem recebida em 2026-09-21) → mensagem livre só depois de o usuário mandar uma mensagem pro número de teste.

Casos a rodar: F1 botões livres (com id de 250 chars), F2 lista, F3 cta_url, F4 carrossel livre com link, F5 carrossel livre com resposta rápida, F6/F7 imagem por link vs id; T1 template rico com header por `link` + payload de 200 chars, T2 header por `id`, T3 NAMED (`parameter_name`), T4 carrossel de template.
