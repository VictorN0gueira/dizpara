# Spikes ao vivo — WhatsApp oficial Fase 3 (Bloco 0)

Registro dos testes contra a Graph API real (v21.0) na WABA de teste da org **DizPara Admin**, feitos antes de escrever código da Fase 3. Plano macro: `~/.claude/plans/eventual-toasting-diffie.md` (seção "Bloco 0"). IDs de WABA/número/negócio da Meta não são segredos; token e app secret nunca saíram do servidor.

Status: **CONCLUÍDO** (2026-09-25) — todos os envios reais confirmados (livre + template, header por link e por id, carrossel dos dois tipos). Único item que não fechou: NAMED no envio real (template NAMED da WABA antiga não existe mais; formato documentado, não retestado). Formato do webhook de clique segue pendente (nenhum clique testado ao vivo ainda) — não bloqueia o Bloco 1.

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

## S2 / S4-livre — mensagem livre ✅ (2026-09-24, instância reconectada via coexistência)

Todos os 7 casos aceitos pela Graph API (200, `wamid` devolvido) pra `+55 81 8445-1243`:
- **F1** botões de resposta livres (3), incluindo 1 com `id` de 250 chars (`dzp1.0.` + 243 chars) — aceito sem erro. Teto real de `id` ainda não confirmado (pode truncar/rejeitar só acima de 256).
- **F2** lista (2 seções, 3 linhas) — aceita.
- **F3** `cta_url` livre — aceita.
- **F4** carrossel livre 2 cards com botão `cta_url` (link) — aceito.
- **F5** carrossel livre 2 cards com botão `quick_reply` — aceito.
- **F6** imagem por `link` — aceita.
- **F7** imagem por `id` (upload via `POST /{phone_number_id}/media`, `media_id_len=16`) — aceita.

**Pendente**: confirmar entrega/renderização real no aparelho (pedir pro usuário conferir o WhatsApp) e capturar o payload do webhook ao clicar em cada tipo de botão (formato `interactive.button_reply.id` / `list_reply.id` / carrossel — nenhum clique ainda testado ao vivo).

## S1-template / S4-template / S6 (teto de payload) — ✅ confirmado (2026-09-25)

**Achado extra (2026-09-24)**: a reconexão via coexistência criou uma **WABA nova** (`28186340344359347`, mesmo negócio "Head 7") — templates não migram entre WABAs mesmo sendo o mesmo negócio/número. Os 2 templates de spike + os 2 antigos (`teste_bloco_c_final`/`teste_validacao_01`) tiveram que ser recriados do zero na WABA nova (confirma a decisão do plano: template pertence à WABA, não ao número/instância).

**Cartão cadastrado e confirmado** (print do usuário: MasterCard ****0376, padrão, moeda "Real brasileiro BRL", negócio "Head 7" correto). `GET /{phone_number_id}?fields=health_status` continuou reportando `141006` por quase 24h — **health_status NÃO é confiável como sinal em tempo real**: um envio de template real funcionou horas antes do GET parar de reportar o erro. `deriveBillingStatus` (Bloco 5) deve tratar isso como um sinal com atraso (cache/preview), nunca bloquear o envio só por causa dele — o gate de "bloqueio suave" deve ser uma confirmação/aviso, nunca um bloqueio duro baseado em `health_status`.

**Templates aprovados em ~19h** (submetidos 2026-09-24 01:32, aprovados antes de 2026-09-25). Testes de envio real (`spike_sends.py`, modo `template`), todos contra `dzp_spike_rico_img`/`dzp_spike_carrossel`, `+55 81 8445-1243`:
- **T1** header por `link` + `body {{1}}` + 2 QUICK_REPLY (payload `dzp1.0.` + 113 chars = 120) + URL dinâmica + COPY_CODE → **aceito** (`message_status: accepted`).
- **T1 (1ª tentativa, payload de 200 chars)** → rejeitado: `#132005 "Translated text too long"`, `"the quick reply button payload length (200) exceeds limit (128)"`. **Teto real confirmado: 128 chars**, não 256 como o design do payload `dzp1.<idx>.<intent>` já respeitava por precaução (nenhuma mudança de design necessária, só confirma o limite).
- **T2** header por `id` (`POST /{phone_number_id}/media`) → **aceito**.
- **T4** carrossel de template (2 cards, header `id`, QUICK_REPLY + URL por card) → **aceito**.
- **T3** NAMED (`parameter_name`) → falhou só porque `teste_bloco_c_final` (o único template NAMED que existia) pertencia à WABA antiga e não foi recriado — **não é um teste de envio NAMED de verdade, gap aceito** (formato documentado pela Meta, sintaxe usada em `buildTemplateSendComponents` já reflete `parameter_name`; se quiser fechar 100%, recriar um template NAMED na WABA nova antes do Bloco 2).

**Decisão final**: `resolveMedia`/envio de header aceita tanto `link` quanto `id` sem diferença de comportamento — Bloco 2 pode implementar qualquer um (preferir `id` por já ter cache de 30 dias e não depender de URL externa acessível pela Meta). Payload de quick reply em template **hard-limit 128 chars** — adicionar essa constante em `template-send.ts`/validação.
