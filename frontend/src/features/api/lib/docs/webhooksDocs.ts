import type { DocSection } from '../apiDocs.types'
import { API_WEBHOOK_EVENT_DEFS, buildEnvelopeExample } from '../apiWebhookEvents'
import { WEBHOOK_SIGNATURE_TOLERANCE_SECONDS } from '../apiConstants'
import { VERIFY_LANGUAGES, VERIFY_SAMPLES } from '../webhookVerifySamples'

const ENVELOPE_JSON = JSON.stringify(buildEnvelopeExample(API_WEBHOOK_EVENT_DEFS[0]), null, 2)

const HEADERS_EXAMPLE = `POST /seu-endpoint HTTP/1.1
Content-Type: application/json
User-Agent: DizPara-Webhooks/1.0
X-DizPara-Event: lead.created
X-DizPara-Delivery: 0b6c2f1e-8d3a-4c57-9a10-6f4e2d8b7c93
X-DizPara-Signature: t=1790949792,v1=3c1f0e...`

export const WEBHOOKS_SECTION: DocSection = {
  id: 'webhooks',
  title: 'Webhooks',
  summary: 'Eventos de saída, envelope, assinatura HMAC, retentativas e desativação automática',
  keywords: ['webhook', 'evento', 'assinatura', 'hmac', 'x-dizpara-signature', 'retry', 'tentativas', 'whsec'],
  blocks: [
    {
      type: 'p',
      text: 'Em vez de consultar a API o tempo todo, registre um endpoint na aba **Webhooks** e o DizPara envia um `POST` para a sua URL sempre que algo acontece. A URL precisa ser **HTTPS** e pública.',
    },
    {
      type: 'table',
      headers: ['Evento', 'Quando acontece'],
      rows: API_WEBHOOK_EVENT_DEFS.map((event) => [`\`${event.id}\``, event.description]),
    },
    { type: 'h3', text: 'Envelope' },
    {
      type: 'p',
      text: 'Todo evento chega no mesmo envelope. O campo `id` (`evt_...`) identifica o evento e **não muda nas retentativas**: use-o para ignorar entregas repetidas.',
    },
    { type: 'code', language: 'json', title: 'Corpo do POST (evento lead.created)', code: ENVELOPE_JSON },
    { type: 'h3', text: 'Headers' },
    { type: 'code', language: 'http', code: HEADERS_EXAMPLE },
    { type: 'h3', text: 'Verificar a assinatura' },
    {
      type: 'p',
      text: 'Cada endpoint tem um segredo `whsec_...`, mostrado uma única vez ao registrar (ou ao girar o segredo). O header `X-DizPara-Signature` prova que a chamada veio do DizPara e que o corpo não foi alterado.',
    },
    {
      type: 'steps',
      items: [
        'Leia o corpo **bruto** da requisição, exatamente como chegou, antes de converter para JSON.',
        'Separe o header em `t` (timestamp em segundos) e `v1` (assinatura em hexadecimal).',
        'Calcule `HMAC-SHA256` com o segredo sobre o texto `t` + `.` + corpo bruto e converta para hexadecimal.',
        'Compare com `v1` em tempo constante (nunca com `==`).',
        `Recuse se a diferença entre agora e \`t\` passar de ${WEBHOOK_SIGNATURE_TOLERANCE_SECONDS / 60} minutos: isso impede que alguém reenvie uma captura antiga.`,
      ],
    },
    {
      type: 'tabs',
      tabs: VERIFY_LANGUAGES.map((lang) => ({
        label: lang.label,
        blocks: [{ type: 'code' as const, language: lang.id === 'node' ? ('javascript' as const) : lang.id, code: VERIFY_SAMPLES[lang.id] }],
      })),
    },
    { type: 'h3', text: 'Respostas, tentativas e desativação' },
    {
      type: 'list',
      items: [
        'Responda **2xx em até 10 segundos**. Qualquer outra resposta, redirecionamento (que não é seguido) ou demora conta como falha.',
        'Falhou? O DizPara tenta de novo com espera crescente: 30 s, 2 min, 8 min, 32 min e cerca de 2 h (no máximo 6 h entre tentativas), até **6 tentativas** no total. Depois a entrega fica **Esgotada** e pode ser reenviada manualmente.',
        'Após **30 falhas seguidas** (sem nenhum sucesso na última hora), o endpoint é **desativado automaticamente** e você é avisado na aba Webhooks. Corrija o problema e use **Reativar**.',
        'URLs que apontam para endereços privados ou internos, ou que respondem com redirecionamento, esgotam na hora (não são retentadas).',
        'As entregas são processadas em lotes a cada cerca de 30 segundos. O botão **Enviar teste** dispara um evento `webhook.ping` para você validar a URL e a assinatura.',
      ],
    },
    {
      type: 'callout',
      tone: 'tip',
      text: 'Processe o evento depois de responder. Devolva 200 logo e faça o trabalho pesado em segundo plano, assim a entrega não estoura os 10 segundos.',
    },
    { type: 'h3', text: 'Quem pode receber dados de pessoas' },
    {
      type: 'list',
      items: [
        'Os eventos `lead.created`, `lead.updated`, `lead.status_changed`, `message.received` e `form.submitted` levam dados de pessoas e exigem que **quem criou o endpoint** tenha a permissão **Exportar leads** (a mesma da exportação na tela). Sem ela o cadastro é recusado; se for retirada depois, o endpoint deixa de receber esses eventos, inclusive os que já estavam na fila.',
        'Quem altera a **URL** ou os **eventos** de um endpoint passa a ser o responsável por ele, e a permissão dessa pessoa é a que vale.',
        'O histórico de entregas desses eventos só mostra o conteúdo (`payload`) e o trecho da resposta a quem também tem **Exportar leads**; reenviar exige a permissão de quem reenvia e de quem criou o endpoint.',
        '`campaign.completed` só leva contagens e não exige nada.',
      ],
    },
  ],
}

export const SECURITY_SECTION: DocSection = {
  id: 'boas-praticas-de-seguranca',
  title: 'Boas práticas de segurança',
  summary: 'Como proteger tokens, segredos e a sua integração',
  keywords: ['seguranca', 'token', 'segredo', 'rotacao', 'escopo', 'minimo privilegio', 'vazamento', 'revogar'],
  blocks: [
    {
      type: 'list',
      items: [
        '**Menor privilégio.** Crie um token por integração e marque só os escopos de que ela precisa. Para só consultar dados, use o atalho **Somente leitura**.',
        '**Defina validade.** Prefira 30 dias ou 1 ano a "sem expiração" e renove na data. Um token esquecido é uma porta aberta.',
        '**Guarde em cofre.** Use variáveis de ambiente ou o gerenciador de segredos da sua ferramenta (credenciais do N8N, conexões do Make). Nunca em código, repositório, planilha ou chat.',
        '**Nunca no navegador.** Chamadas com token devem sair do seu servidor ou automação, não de um site ou app público, onde qualquer visitante veria o token.',
        '**Revogue ao menor sinal de vazamento.** Em Tokens, **Revogar** corta o acesso na hora e fica registrado no histórico de atividades. Depois crie outro.',
        '**Confira a assinatura dos webhooks** e a data (`t`) antes de confiar no corpo, e guarde o segredo `whsec_` como qualquer outra credencial. Suspeita de vazamento: use **Girar segredo**.',
        '**Trate 429 com espera.** Respeite `Retry-After` e use `Idempotency-Key` nas rotas que gastam cota para retentar sem duplicar.',
        '**Cuidado com dados pessoais.** Leads e mensagens têm dados de terceiros (LGPD): registre só o necessário e não repasse a quem não precisa.',
      ],
    },
  ],
}
