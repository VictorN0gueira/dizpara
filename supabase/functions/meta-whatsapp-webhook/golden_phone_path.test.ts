// Golden do caminho POR TELEFONE do webhook da Meta (Task 2 do plano BSUID).
//
// Cada cenário entrega um payload SÓ de telefone (o formato que sempre
// funcionou) ao handler real de index.ts e compara a sequência ordenada de
// chamadas de rede com o snapshot em golden/<cenário>.json. Qualquer task
// futura que altere esse caminho -- por menor que seja -- quebra um destes
// testes. Regerar um snapshot (UPDATE_GOLDEN=1, exige --allow-write) só é
// legítimo quando a MUDANÇA DE COMPORTAMENTO for intencional e aprovada.
//
// Como rodar (mesma linha do CI, sem rede):
//   deno test --config supabase/functions/deno.json --no-check --allow-env \
//     --allow-read=supabase/functions supabase/functions/meta-whatsapp-webhook/golden_phone_path.test.ts

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import {
  BASE_TABLES, PHONE, assertGolden, fieldPayload, messagesPayload, runWebhook, textMessage,
  type Scenario,
} from './golden_harness.ts'

function golden(name: string, payload: unknown, scenario: Scenario): void {
  Deno.test({
    name: `golden: ${name}`,
    // O handler agenda AbortSignal.timeout e timers de "marcar como lida";
    // o harness avança o relógio falso, mas o sanitizer do Deno não sabe disso.
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const { status, calls } = await runWebhook(payload, scenario)
      assertEquals(status, 200)
      await assertGolden(name, calls)
    },
  })
}

golden(
  'inbound_texto_lead_conhecido',
  messagesPayload({
    contacts: [{ profile: { name: 'Lead Golden' }, wa_id: '5581999990001' }],
    messages: [textMessage('Olá, tenho interesse')],
  }),
  { tables: BASE_TABLES },
)

const CONTACTS = [{ profile: { name: 'Lead Golden' }, wa_id: PHONE }]

// Linha de campaign_recipients no formato que as 2 consultas de campanha
// esperam (campanha simples, mesma instância).
function recipientRow(campaignType: string): Record<string, unknown> {
  return {
    id: 'rcp-1', sent_at: '2026-10-07T10:00:00.000Z', campaign_id: 'cmp-1', whatsapp_instance_id: 'inst-1',
    campaigns: { id: 'cmp-1', campaign_type: campaignType, whatsapp_instance_id: 'inst-1', interactive: null },
  }
}

golden(
  'inbound_lead_desconhecido',
  messagesPayload({ contacts: CONTACTS, messages: [textMessage('Oi, quem é?')] }),
  { tables: { ...BASE_TABLES, leads: [] } },
)

golden(
  'inbound_optout_palavra_exata',
  messagesPayload({ contacts: CONTACTS, messages: [textMessage('PARAR')] }),
  { tables: BASE_TABLES },
)

golden(
  'inbound_optout_detector_descadastra',
  messagesPayload({ contacts: CONTACTS, messages: [textMessage('Por favor me descadastra da lista')] }),
  { tables: BASE_TABLES },
)

golden(
  'inbound_optout_detector_pausa',
  messagesPayload({ contacts: CONTACTS, messages: [textMessage('cancela minha reunião amanhã')] }),
  { tables: BASE_TABLES },
)

golden(
  'inbound_lead_ja_descadastrado',
  messagesPayload({ contacts: CONTACTS, messages: [textMessage('Oi de novo')] }),
  { tables: { ...BASE_TABLES, leads: [{ id: 'lead-1', unsubscribed_whatsapp: true, name: 'Lead Golden', notes: null }] } },
)

golden(
  'inbound_resposta_a_campanha',
  messagesPayload({ contacts: CONTACTS, messages: [textMessage('Quero saber mais')] }),
  { tables: { ...BASE_TABLES, campaign_recipients: [recipientRow('prospecting')] } },
)

golden(
  'inbound_resposta_campanha_marketing',
  messagesPayload({ contacts: CONTACTS, messages: [textMessage('Quero saber mais')] }),
  { tables: { ...BASE_TABLES, campaign_recipients: [recipientRow('marketing')] } },
)

golden(
  'inbound_clique_de_botao',
  messagesPayload({
    contacts: CONTACTS,
    messages: [{
      from: PHONE, id: 'wamid.golden.in2', timestamp: '1791396000', type: 'interactive',
      context: { id: 'wamid.golden.out0' },
      interactive: { type: 'button_reply', button_reply: { id: 'btn-1', title: 'Quero saber mais' } },
    }],
  }),
  { tables: { ...BASE_TABLES, campaign_recipients: [recipientRow('prospecting')] } },
)

golden(
  'inbound_midia_imagem',
  messagesPayload({
    contacts: CONTACTS,
    messages: [{ from: PHONE, id: 'wamid.golden.in3', timestamp: '1791396000', type: 'image', image: { id: 'media-1', mime_type: 'image/jpeg' } }],
  }),
  { tables: BASE_TABLES },
)

golden(
  'status_entregue',
  messagesPayload({
    statuses: [{ id: 'wamid.golden.out1', status: 'delivered', timestamp: '1791396000', recipient_id: PHONE }],
  }),
  { tables: BASE_TABLES },
)

golden(
  'status_falhou',
  messagesPayload({
    statuses: [{
      id: 'wamid.golden.out1', status: 'failed', timestamp: '1791396000', recipient_id: PHONE,
      errors: [{ code: 131049, title: 'Mensagem não entregue', message: 'Mensagem não entregue' }],
    }],
  }),
  { tables: BASE_TABLES },
)

// ACHADO (2026-10-07): handle-echo.ts lê `value.messages`, mas a documentação
// da Meta (BSUID) descreve o echo em `value.message_echoes`. Com o formato
// documentado o handler HOJE não grava nada (só busca a instância). Este
// cenário congela esse comportamento atual; se um dia o handler passar a ler
// `message_echoes`, este golden quebra de propósito e deve ser regerado com
// aprovação -- é uma mudança de comportamento, não uma regressão.
golden(
  'coexistencia_echo_formato_documentado_hoje_ignorado',
  fieldPayload('smb_message_echoes', {
    message_echoes: [{ from: '15550001111', to: PHONE, id: 'wamid.golden.echo1', timestamp: '1791396000', type: 'text', text: { body: 'Resposta pelo app' } }],
  }),
  { tables: BASE_TABLES },
)

// Formato que handle-echo.ts efetivamente lê hoje (`messages`).
golden(
  'coexistencia_echo_formato_messages',
  fieldPayload('smb_message_echoes', {
    messages: [{ from: '15550001111', to: PHONE, id: 'wamid.golden.echo2', timestamp: '1791396000', type: 'text', text: { body: 'Resposta pelo app' } }],
  }),
  { tables: BASE_TABLES },
)

golden(
  'status_entregue_com_cobranca',
  messagesPayload({
    statuses: [{
      id: 'wamid.golden.out1', status: 'delivered', timestamp: '1791396000', recipient_id: PHONE,
      pricing: { billable: true, pricing_model: 'PMP', category: 'marketing' },
    }],
  }),
  { tables: BASE_TABLES },
)

golden(
  'status_lido',
  messagesPayload({
    statuses: [{ id: 'wamid.golden.out1', status: 'read', timestamp: '1791396000', recipient_id: PHONE }],
  }),
  { tables: BASE_TABLES },
)

golden(
  'coexistencia_contatos_sincronizados',
  fieldPayload('smb_app_state_sync', {
    state_sync: [{ type: 'contact', contact: { full_name: 'Lead Golden', first_name: 'Lead', phone_number: PHONE }, action: 'add', metadata: { timestamp: '1791396000' } }],
  }),
  { tables: BASE_TABLES },
)

golden(
  'coexistencia_historico',
  fieldPayload('history', {
    history: [{
      metadata: { phase: 0, chunk_order: 1, progress: 50 },
      threads: [{
        id: PHONE,
        messages: [{ from: PHONE, to: '15550001111', id: 'wamid.golden.h1', timestamp: '1791396000', type: 'text', text: { body: 'Mensagem antiga' }, history_context: { status: 'READ' } }],
      }],
    }],
  }),
  { tables: BASE_TABLES },
)

// ─── Mensagem SEM `from` (BSUID, Task 4) ───
// Hoje o handler ainda não resolve lead por BSUID: descarta, mas agora COM
// aviso. O snapshot congela que NADA é gravado nem consultado além da
// instância e do rate limit -- Task 10 (com BSUID_SUPPORT desligado) precisa
// continuar produzindo exatamente esta sequência.
const BSUID_SECRET = 'US.13491208655302741918'
const WAMID_SECRET = 'wamid.golden.nophone'
const USERNAME_SECRET = 'usernamegolden'

function noPhonePayload(withBsuid: boolean): unknown {
  return messagesPayload({
    contacts: [{ profile: { name: 'Lead Golden', username: USERNAME_SECRET }, user_id: BSUID_SECRET }],
    messages: [{
      id: WAMID_SECRET, timestamp: '1791396000', type: 'text', text: { body: 'PARAR' },
      ...(withBsuid ? { from_user_id: BSUID_SECRET } : {}),
    }],
  })
}

for (const withBsuid of [true, false]) {
  Deno.test({
    name: `golden: mensagem sem telefone (${withBsuid ? 'com' : 'sem'} BSUID) é descartada com aviso SEM PII`,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const warns: string[] = []
      const originalWarn = console.warn
      console.warn = (...args: unknown[]) => { warns.push(args.map(String).join(' ')) }
      let calls
      try {
        const result = await runWebhook(noPhonePayload(withBsuid), { tables: BASE_TABLES })
        assertEquals(result.status, 200)
        calls = result.calls
      } finally {
        console.warn = originalWarn
      }
      await assertGolden('inbound_sem_telefone_descartada', calls)

      const line = warns.find(w => w.includes('mensagem sem telefone'))
      assertEquals(line !== undefined, true, 'o descarte deve deixar de ser silencioso')
      assertEquals(line!.includes(`com_bsuid=${withBsuid}`), true)
      for (const secret of [BSUID_SECRET, WAMID_SECRET, USERNAME_SECRET]) {
        assertEquals(warns.join('\n').includes(secret), false, `o log não pode conter "${secret}"`)
      }
    },
  })
}
