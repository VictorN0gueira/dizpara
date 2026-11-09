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

## Limpeza

Apague por marcador, nesta ordem: `campaign_recipients`, `campaign_events`, `campaigns`, `flow_automation_runs`, `flow_automations`,
`triggers`, `whatsapp_messages` do lead, o lead. Depois confira 0 sobras e apague as notificações com o marcador. Ficam (auditoria):
linhas de `org_activity_log` do consumo de cota e o contador de vagas gasto.

## Resultado de 2026-11-09

Imagem, documento, mídia interna bloqueada (saiu só texto e gravou `media_dropped`), link com porta fora de 80/443 (cartão desligado, o
canário não recebeu GET), link público (a Evolution buscou a URL nos três motores), carrossel real (`interactiveMessage`) e carrossel com
imagem interna (degradou para texto com motivo e **sem** contar no circuit breaker): todos corretos nos motores que se aplicam.
