# Teste ao vivo dos motores de envio do WhatsApp

Os três motores (`trigger-processor`, `flow-processor`, `send-whatsapp`) só rodam de verdade com dados reais no banco, então os testes
unitários não os exercitam de ponta a ponta. Este roteiro prova o envio real depois de um deploy que mexa em mídia, texto, link ou
carrossel. Provado ao vivo em 2026-11-09 (3 motores, 5 tipos de mensagem). Para o que a Evolution busca por conta própria, veja também
[canario-evolution-egress.md](canario-evolution-egress.md).

## Segurança: só a instância de teste e só o próprio número

- Instância de teste conectada pelo dono (`teste-zap`, perfil `livre`), org dona dela, e um lead de teste com o **número da própria
  instância** (conversa consigo mesmo). Nunca lead real.
- Pré-checagens (aborte se alguma falhar): nenhum fluxo ou automação ativa ouvindo `lead_created`/`tag_added` na org, nenhum webhook de
  saída na org (`api_webhook_endpoints`), nenhum lead com esse número (nada de descadastro a respeitar ou contornar).
- Tudo marcado com `ZZ-TESTE-MIDIA-<run>` no nome, criado numa transação, e apagado num `finally`.

## Fixture e disparo

| Motor | Fixture | Disparo (do servidor, com `curl` em `https://api.dizpara.com/functions/v1/...`) |
|-------|---------|----------------------------------------------------------------------------------|
| `trigger-processor` | linha em `triggers`: `event_type='tag_added'`, `conditions={"tag": "<tag exclusiva>"}`, `actions=[{action_type:'send_whatsapp', action_payload:{instance_id, message, media_type?, media_url?}}]` | `{event:'tag_added', lead_id, org_id, added_tag}` com `X-Internal-Token` |
| `flow-processor` | linha em `flow_automations`: nós `trigger_manual` + `action` (`resource:'whatsapp'`, `operation:'send_message'`, `payload`), 1 aresta, `trigger_types=['trigger_manual']` | `{flow_id, lead_id, org_id, triggered_by:'manual'}` com `X-Internal-Token` |
| `send-whatsapp` | `campaigns` (`channel='whatsapp'`, `status='enviando'`, `body_text`, `whatsapp_instance_id`, `work_hours_start='00:00'`, `work_hours_end='23:59'`) + 1 `campaign_recipients` `pendente` | `{campaign_id}` com `Authorization: Bearer <service key>` |

Os tokens vêm do ambiente do container de funções (`docker exec ... printenv INTERNAL_FUNCTION_TOKEN` / `SUPABASE_SERVICE_ROLE_KEY`) e
são usados **dentro do mesmo comando** no servidor: nunca imprima nem copie para a máquina local.

## Onde está a evidência

- **O que a Evolution entregou:** `POST /chat/findMessages/<instância>` com `where.key.remoteJid`: `messageType` (`imageMessage`,
  `documentMessage`, `interactiveMessage`, `conversation`). Ponha um marcador `[caso/motor]` no texto para casar cada mensagem.
- **Quem baixou a mídia:** log de acesso do nginx do front (`run=<run>` na query). User-Agent `DizPara-Media/1.0` é o nosso carregador.
- **Banco:** `campaign_events` (`media_dropped`), `campaign_recipients` (`status`, `interactive_kind`, `interactive_degraded`,
  `interactive_degraded_reason`), `whatsapp_instances.interactive_consec_degradations` (circuit breaker).

## Armadilhas já pagas

1. **00h–06h (Brasília) o envio é bloqueado** pela guarda anti-banimento, **exceto** instância no perfil `livre`. Sem isso o teste
   "passa" sem enviar nada.
2. **Carrossel só sai como carrossel em campanha `marketing` ou `sequence`** (o padrão é `prospecting` e cai em texto, em silêncio) e
   com `organizations.interactive_messages_enabled`. O primeiro veredito de carrossel "passou" com texto: confira `messageType` e
   `interactive_kind`, não só `status = enviado`.
3. **`findMessages` devolve `conversation` mesmo com o cartão de link ligado.** O sinal confiável do cartão é a Evolution **buscar** a
   URL (User-Agent `googlebot`). Use uma URL de HTML (o Cloudflare não faz cache de HTML; PNG é cacheado e esconde a busca) e olhe o log
   do nginx. Link em porta fora de 80/443 NÃO é buscado: é o guard desligando o cartão.
4. **`Connection Closed` da Evolution durante a campanha** faz o `send-whatsapp` marcar a instância `disconnected`, pausar a campanha e
   criar a notificação "pode ter sido restringido pela Meta" para a org. Foi transitório (a instância voltou a `open`), mas a
   notificação fica: apague a do teste (o corpo tem o marcador) e confira a instância.
5. **Cada campanha de teste gasta 1 vaga da cota de campanhas WhatsApp, e ela não volta** (anti-fraude). 10 campanhas consumiram 10 de
   250. Reutilize campanhas só onde o caso exige.
6. **Não mande dezenas de mensagens seguidas para o mesmo número.** Foram ~35 em ~30 minutos e houve 1 `Connection Closed`
   transitório; trate como sinal de que o limite do número de teste está perto.
7. **Nome de coluna chutado vira erro silencioso no relatório.** Leia o esquema (`information_schema.columns`) antes: `triggers.enabled`
   (não `is_active`), `flow_automations.enabled`, `flow_automation_runs` não tem `created_at`.
8. **Veredito que passa à toa não prova nada.** Cada caso precisa de um critério que falharia se o código estivesse errado (o tipo da
   mensagem, o evento gravado, o contador do breaker, o GET que NÃO pode acontecer).

## Casos a mais, provados em 2026-11-09 (vídeo, arquivo grande, JSON, sequência, grupo e Meta oficial)

Cada um com critério que falharia se o código estivesse errado. Todos passaram.

| Caso | Como montar | O que prova |
|------|-------------|-------------|
| Vídeo (`media_type: video`) | URL pública de um MP4 pequeno, nos 3 motores | `videoMessage` entregue |
| Arquivo grande | campanha `document` com um `.dat` de 100 MB | evento `media_dropped` com `reason=too_large`, destinatário `enviado`, só texto (`conversation`) |
| JSON como imagem | campanha `image` apontando para `https://api.github.com/` | `media_dropped` com `reason=content_type`, só texto |
| Sequência | campanha `campaign_type='sequence'` + 1 linha em `campaign_steps` (`channel`, `body_text`, `media_url`, `media_type`, `whatsapp_instance_id`, `delay_hours=0`) + destinatário com `step_id`; chamar `send-whatsapp` com `{campaign_id, step_id}` | `imageMessage` do PASSO entregue |
| Grupo | destinatário `recipient_type='wa_group'` + `group_jid` (e `lead_id` nulo, o CHECK exige um ou outro) | `imageMessage` dentro do grupo |
| Meta oficial | instância `meta_official`, lead com o número da `teste-zap`, imagem pública | a `teste-zap` RECEBE `imageMessage` do número da Meta pelos 3 motores; anexo interno sai só texto com `media_dropped` |

**Grupo: use sempre um grupo de tamanho 1** (só o número da instância de teste), achado por `GET /group/fetchAllGroups/<instância>?getParticipants=false` filtrando `size == 1`: ninguém além do dono recebe nada. O dono autorizou o grupo "Comercial - VN One" como reserva caso não exista um; não foi preciso usar.

### Armadilhas novas deste lote

9. **Mensagens vindas do número da Meta chegam à `teste-zap` sob um identificador `@lid`, não sob o número.** `findMessages` filtrando `remoteJid = <número>@s.whatsapp.net` não as enxerga e o roteiro mostra "falhou" com o código certo. Busque SEM filtro de `remoteJid` e case pelo marcador `[caso/motor]` no texto.
10. **A Meta só aceita mensagem livre dentro da janela de 24h, e a janela se abre porque a `teste-zap` ESCREVE ao número da Meta.** O webhook da Meta grava essa entrada (`direction='inbound'`) em ~3 s e o `window-check` a enxerga. Nas rodadas B, C e D desta data a janela foi real. Na rodada A a mensagem (03:59:44) nunca chegou ao webhook: nenhum registro em `whatsapp_webhook_dedup` e nenhuma linha de log, a Meta não chamou. É 1 entrega perdida em 4, causa na borda da Meta, não do código; se acontecer, repita o envio da abertura em vez de simular. Conferir: `select claimed_at from whatsapp_webhook_dedup where external_id like 'wamid.%' order by 1 desc`.
11. **O motor não manda duas campanhas ao mesmo lead e instância no mesmo dia (`deduped_today`).** Um caso "anexo bloqueado" na MESMA rodada de um caso "imagem" fica `pendente` com a resposta `{"sent":0,"deduped":1}` e parece falha do guard. Um lead novo por caso.
12. **O guard decide antes do dedupe:** o evento `media_dropped` foi gravado mesmo na campanha deduplicada. Para provar o descarte, olhe também o que a Evolution/Meta entregou, não só o evento.
13. **Cada rodada de teste gasta cota que não volta.** Esta bateria elevou "Campanhas WA" da org DizPara Admin de 13 para 22 de 250. Planeje poucas campanhas e reaproveite o lead.
14. **A limpeza apaga as mensagens do lead de teste** (inclusive a entrada real da Meta): para depurar depois, copie o que precisa antes do `finally`.

## Testes E2E que DISPARAM de verdade (suíte `e2e/prod`, provados em 2026-11-09)

A suíte pulava 14 testes por falta de pré-condição; ao rodá-los apareceram quatro coisas que valem registro.

| Teste | Como rodar | O que precisa estar certo antes |
|-------|-----------|--------------------------------|
| `api-visibility` (11) | `API_E2E_TOKEN=<token efêmero> pnpm exec playwright test e2e/prod/api-visibility.spec.ts --project=prod` | Token com os escopos que o spec usa: `leads:read/write/delete`, `pipeline:read/write`, `groups:read/write`, `forms:read/write`. Sem `pipeline:write` o `PUT /leads/:id/stage` devolve `403 insufficient_scope` (o gateway está certo, o token é que estava curto). Revogue o token no fim. |
| Disparar desabilitado enquanto envia | `campaigns.spec.ts -g "desabilitado enquanto"` | Existir uma campanha `enviando` na org. Crie uma de e-mail com 0 destinatários (nada pode sair). |
| Disparar rascunho | `E2E_DISPATCH_DRAFT_ID=<id do rascunho> ... campaigns.spec.ts -g "disparar uma campanha rascunho"` | **O teste DISPARA a campanha de verdade.** Antes ele clicava em Disparar no primeiro rascunho da lista (a org de produção tinha 3, de 1 destinatário cada), então só não causou estrago por ser sempre pulado. Use um rascunho controlado: 1 destinatário, o número da `teste-zap`, e confira antes que nenhum lead tem esse número. O botão SOME depois do clique: asserção com `isEnabled()` trava até o timeout, use `isDisabled({ timeout })` num `toPass`. |
| Envio real com template Meta | `E2E_WHATSAPP_REAL_SEND=confirm ... whatsapp-meta.spec.ts -g "Envio real"` | Lead `Victor - Teste` com o número da `teste-zap` (não existe mais; crie e apague). **Gera custo real** (MARKETING, ~US$ 0,06) e gasta 1 vaga. Com `billing_status = limited` o produto abre "Restrição detectada na conexão Meta" (nas DUAS etapas, criar e disparar) e o teste confirma "Continuar mesmo assim". O app **não** navega para o detalhe depois de criar: abra pelo link da lista. |

Efeitos que ficam: 1 linha de custo em `whatsapp_official_usage_log` e 1 vaga de campanha por disparo (não voltam). `Campanhas WA` foi de 22 para 25 nesta bateria.

### E-mail da plataforma: o provedor SMTP pode recusar tudo e o painel de cron não mostra

Em 2026-11-09 o envio real de campanha de plataforma (`send-platform-campaign`, audiência de 1 perfil) respondeu `ok` com `success_count: 0`. Causa: `554 5.7.1 Outbound sending is disabled for this account`, devolvido pelo SMTP da Hostinger **depois do `DATA`** (login, `MAIL FROM` e `RCPT TO` externo dão `250`, então só o envio de verdade revela). A conta é a mesma de TODOS os e-mails do sistema (Edge Functions e GoTrue: cadastro, recuperação de senha, convite, cobrança). Diagnóstico sem enviar nada: sessão `smtplib` do host até `RCPT TO`; uma sonda mínima ao admin confirma se persiste. A tela mostrava toast verde de sucesso para falha total; agora é erro (`platformCampaignSend.ts`).

## Limpeza

Apague por marcador, nesta ordem: `campaign_recipients`, `campaign_events`, `campaigns`, `flow_automation_runs`, `flow_automations`,
`triggers`, `whatsapp_messages` do lead, o lead. Depois confira 0 sobras e apague as notificações com o marcador. Ficam (auditoria):
linhas de `org_activity_log` do consumo de cota e o contador de vagas gasto.

## Resultado de 2026-11-09

Imagem, documento, mídia interna bloqueada (saiu só texto e gravou `media_dropped`), link com porta fora de 80/443 (cartão desligado, o
canário não recebeu GET), link público (a Evolution buscou a URL nos três motores), carrossel real (`interactiveMessage`) e carrossel com
imagem interna (degradou para texto com motivo e **sem** contar no circuit breaker): todos corretos nos motores que se aplicam.
