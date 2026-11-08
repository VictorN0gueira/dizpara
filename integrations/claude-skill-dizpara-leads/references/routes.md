# Rotas da API pública do DizPara (gerado de docs/api/openapi.json — não edite à mão)

Base: `https://api.dizpara.com/v1` · Auth: `Authorization: Bearer $DIZPARA_TOKEN` · `*` = obrigatório · **IDEM** = exige o header `Idempotency-Key` (rota que gasta cota).

| Rota | O que faz | Escopo | Query/params | Corpo (JSON) |
|---|---|---|---|---|
| `GET /analytics/summary` | Métricas agregadas de campanhas, leads por dia/estado e distribuição de score (mesma contagem de leads de GET /leads) | analytics:read | — | — |
| `GET /automations` | Lista as automações clássicas (gatilho+ação) da organização, paginado por cursor | automations:read | `limit`, `cursor` | — |
| `POST /automations` | Cria uma automação clássica (gatilho+ação) -- bloqueia ai_qualify_lead habilitado no plano Básico | automations:write | — | `name`*, `event_type`*, `conditions`, `actions`*, `enabled` |
| `GET /automations/{id}` | Detalhe de uma automação clássica (condições, ações e o espelho legado action_type/action_payload) | automations:read | `id`* | — |
| `PATCH /automations/{id}` | Edita uma automação clássica (nome, condições, ações, event_type ou enabled) -- is_system é somente leitura | automations:write | `id`* | `name`, `event_type`, `conditions`, `actions`, `enabled` |
| `DELETE /automations/{id}` | Exclui uma automação clássica -- is_system não pode ser excluída pela API | automations:write | `id`* | — |
| `GET /campaigns` | Lista as campanhas da organização (filtros: status, channel, campaign_type) | campaigns:read | `status`, `channel`, `campaign_type`, `limit`, `cursor` | — |
| `POST /campaigns` | Cria uma campanha de WhatsApp ou e-mail como rascunho ou agendada | campaigns:write | — | `name`*, `channel`*, `lead_ids`, `group_id`, `campaign_type`, `whatsapp_instance_id`, `email_config_id`, `whatsapp_template_id`, `message_mode`, `template_bindings`, `subject`, `body_text`, `send_speed`, `daily_limit`, `random_interval`, `send_optout_footer`, `work_hours_start`, `work_hours_end`, `end_at`, `scheduled_at`, `dispatch` |
| `GET /campaigns/{id}` | Detalhe de uma campanha, com conteúdo da mensagem e estatísticas de destinatários | campaigns:read | `id`* | — |
| `POST /campaigns/{id}/dispatch` **IDEM** | Dispara uma campanha em rascunho (consome a cota de campanhas do plano, como no app) | campaigns:send | `id`* | — |
| `POST /campaigns/{id}/pause` | Pausa uma campanha em envio ou agendada | campaigns:send | `id`* | — |
| `GET /campaigns/{id}/recipients` | Destinatários de uma campanha, paginados (filtros: status, step_id). | campaigns:read | `id`*, `status`, `step_id`, `limit`, `cursor` | — |
| `POST /campaigns/{id}/restart` | Reinicia do zero uma campanha concluída, pausada ou com erro (volta a rascunho; irreversível) | campaigns:send | `id`* | — |
| `POST /campaigns/{id}/resume` | Retoma uma campanha pausada de onde parou | campaigns:send | `id`* | — |
| `GET /email-configs` | Lista as conexões de e-mail (SMTP) da organização, sem credenciais | email:read | — | — |
| `GET /email-configs/{id}` | Detalhe de uma conexão de e-mail (host, porta, remetente), sem credenciais | email:read | `id`* | — |
| `GET /forms` | Lista os formulários de captura da organização (filtro opcional active) | forms:read | `active`, `limit`, `cursor` | — |
| `POST /forms` | Cria um formulário de captura (respeita o limite de formulários do plano) | forms:write | — | `title`*, `slug`, `fields`, `subtitle`, `description`, `theme_color`, `background_color`, `button_text`, `confirmation_message`, `redirect_url`, `layout`, `active` |
| `GET /forms/{id}` | Detalhe de um formulário, com campos e contador de envios | forms:read | `id`* | — |
| `PATCH /forms/{id}` | Altera um formulário (título, slug, campos, aparência, ativo) | forms:write | `id`* | `title`, `slug`, `fields`, `subtitle`, `description`, `theme_color`, `background_color`, `button_text`, `confirmation_message`, `redirect_url`, `layout`, `active` |
| `DELETE /forms/{id}` | Exclui um formulário (owner/admin); os leads já capturados são mantidos | forms:write | `id`* | — |
| `GET /forms/{id}/submissions` | Respostas recebidas por um formulário (os leads gerados), mais recentes primeiro. | forms:read | `id`*, `limit`, `cursor` | — |
| `POST /forms/{id}/submissions` | Envia uma resposta ao formulário como se fosse o visitante (pelo mesmo caminho do formulário público) | forms:submit | `id`* | `fields`*, `consent_given`*, `consent_notice_version` |
| `GET /groups` | Lista os grupos de leads da organização, com a contagem de membros | groups:read | `q`, `limit`, `cursor` | — |
| `POST /groups` | Cria um grupo de leads (nome único por organização) | groups:write | — | `name`*, `description`, `color`, `icon` |
| `GET /groups/{id}` | Detalhe de um grupo de leads (inclui a contagem de membros) | groups:read | `id`* | — |
| `PATCH /groups/{id}` | Altera nome, descrição, cor ou ícone de um grupo de leads | groups:write | `id`* | `name`, `description`, `color`, `icon` |
| `DELETE /groups/{id}` | Exclui um grupo de leads (os leads não são apagados, só saem do grupo) | groups:write | `id`* | — |
| `GET /groups/{id}/members` | Leads de um grupo (mais recentemente adicionados primeiro), paginado por cursor. | groups:read | `id`*, `limit`, `cursor` | — |
| `POST /groups/{id}/members` | Adiciona leads a um grupo (até 200 por chamada; quem já está no grupo é ignorado) | groups:write | `id`* | `lead_ids`* |
| `DELETE /groups/{id}/members/{lead_id}` | Remove um lead de um grupo (o lead continua existindo) | groups:write | `id`*, `lead_id`* | — |
| `GET /leads` | Lista os leads da organização (paginação por cursor, com filtros). | leads:read | `limit`, `cursor`, `status`, `tag`, `source`, `q`, `assigned_to`, `is_favorite`, `whatsapp_valid`, `created_after`, `created_before` | — |
| `POST /leads` | Cria um lead manualmente (conta na base de leads do plano; bloqueia duplicata por telefone/site) | leads:write | — | `name`*, `email`, `phone`, `category`, `address`, `city`, `state`, `website`, `rating`, `cnpj`, `status`, `tags`, `notes`, `custom_fields`, `assigned_to` |
| `POST /leads/search` **IDEM** | Busca leads no Google Maps e os salva na base (consome a cota mensal de captura, igual à tela de Busca) | leads:capture | — | `query`*, `location`*, `max_results` |
| `GET /leads/{id}` | Detalhe de um lead | leads:read | `id`* | — |
| `PATCH /leads/{id}` | Atualiza parcialmente um lead (só os campos enviados; custom_fields faz merge) | leads:write | `id`* | `name`, `email`, `phone`, `category`, `address`, `city`, `state`, `website`, `rating`, `cnpj`, `status`, `tags`, `notes`, `custom_fields`, `assigned_to`, `is_favorite` |
| `DELETE /leads/{id}` | Exclui definitivamente um lead (devolve a vaga na base do plano) | leads:delete | `id`* | — |
| `POST /leads/{id}/notes` | Acrescenta uma nota (com data e hora) ao lead, sem apagar as anteriores | leads:write | `id`* | `text`* |
| `POST /leads/{id}/score` | Ajusta o score do lead: define um valor, aumenta ou diminui (sempre entre 0 e 100) | leads:write | `id`* | `operation`*, `delta`* |
| `PUT /leads/{id}/stage` | Move o lead para outra etapa do funil ({ "status": "..." }), como arrastar no Kanban | pipeline:write | `id`* | `status`* |
| `POST /leads/{id}/tags` | Adiciona uma tag ({ "tag": "..." }) ou várias ({ "tags": [...] }) ao lead | leads:write | `id`* | `tag`, `tags` |
| `PUT /leads/{id}/tags` | Substitui TODAS as tags do lead pela lista enviada ({ "tags": [...] }) | leads:write | `id`* | `tags`* |
| `DELETE /leads/{id}/tags/{tag}` | Remove uma tag do lead | leads:write | `id`*, `tag`* | — |
| `GET /me` | Dados do token, da organização, cotas restantes e limites de uso | — | — | — |
| `GET /pipeline/stages` | Etapas do funil da organização (sistema + customizadas), na ordem do Kanban | pipeline:read | — | — |
| `GET /pipeline/summary` | Quantidade de leads em cada etapa do funil (mesma contagem de GET /leads?status=; não conta leads anonimizados por LGPD) | pipeline:read | — | — |
| `GET /smart-lists` | Lista as smart lists da organização (mais recentes primeiro) | smartlists:read | `limit`, `cursor` | — |
| `POST /smart-lists` | Cria uma smart list (bloqueado no plano Básico) | smartlists:write | — | `name`*, `color`, `filters` |
| `GET /smart-lists/{id}` | Detalhe de uma smart list: regras e quantidade de leads que casam hoje | smartlists:read | `id`* | — |
| `PATCH /smart-lists/{id}` | Altera nome, cor ou filtros de uma smart list (bloqueado no plano Básico) | smartlists:write | `id`* | `name`, `color`, `filters` |
| `DELETE /smart-lists/{id}` | Exclui uma smart list (apenas proprietários e administradores) | smartlists:write | `id`* | — |
| `GET /smart-lists/{id}/leads` | Leads que casam com as regras da smart list (mais recentes primeiro, paginado). | smartlists:read | `id`*, `limit`, `cursor` | — |
| `GET /tags` | Lista as tags da organização (registry + tags em uso nos leads) com a contagem de leads | tags:read | — | — |
| `POST /tags` | Cadastra uma tag na organização (nome de 1 a 50 caracteres, sem duplicar maiúsculas/minúsculas) | tags:write | — | `name`* |
| `DELETE /tags/{id}` | Remove a tag da organização inteira (leads, automações e smart lists); aceita o UUID do cadastro ou o nome exato | tags:write | `id`* | — |
| `GET /templates` | Lista os templates de WhatsApp oficial (filtros: status, category, instance_id) | templates:read | `status`, `category`, `instance_id`, `limit`, `cursor` | — |
| `GET /templates/{id}` | Detalhe de um template de WhatsApp oficial, com componentes e variáveis | templates:read | `id`* | — |
| `GET /webhooks/deliveries/{id}` | Detalhe de uma entrega, incluindo o payload enviado | webhooks:manage | `id`* | — |
| `POST /webhooks/deliveries/{id}/redeliver` | Reenvia uma entrega já concluída ou esgotada (mesmo evento, nova tentativa) | webhooks:manage | `id`* | — |
| `GET /webhooks/endpoints` | Lista os endpoints de webhook da organização | webhooks:manage | — | — |
| `POST /webhooks/endpoints` | Registra um endpoint de webhook (o segredo de assinatura é mostrado UMA vez) | webhooks:manage | — | `name`*, `url`*, `events`* |
| `PATCH /webhooks/endpoints/{id}` | Altera nome, URL, eventos ou pausa/reativa um endpoint | webhooks:manage | `id`* | `name`, `url`, `events`, `status` |
| `DELETE /webhooks/endpoints/{id}` | Remove um endpoint (e apaga o segredo e o histórico de entregas) | webhooks:manage | `id`* | — |
| `GET /webhooks/endpoints/{id}/deliveries` | Histórico de entregas de um endpoint (mais recentes primeiro) | webhooks:manage | `id`*, `limit`, `cursor` | — |
| `POST /webhooks/endpoints/{id}/ping` | Envia um evento de teste (webhook.ping) para o endpoint | webhooks:manage | `id`* | — |
| `POST /webhooks/endpoints/{id}/rotate-secret` | Gera um novo segredo de assinatura (o anterior deixa de valer; o novo aparece UMA vez) | webhooks:manage | `id`* | — |
| `GET /whatsapp/instances` | Lista as conexões de WhatsApp da organização (filtros: provider, status), sem credenciais | whatsapp:read | `provider`, `status` | — |
| `GET /whatsapp/instances/{id}` | Detalhe de uma conexão de WhatsApp (status, qualidade, limites), sem credenciais | whatsapp:read | `id`* | — |
