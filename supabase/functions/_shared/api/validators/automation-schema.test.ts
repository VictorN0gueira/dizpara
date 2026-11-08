// Testes do validador compartilhado de condition/payload das automações clássicas
// (tabela `triggers`). Ver task-0-findings.md (§1-4, §9) pro contrato exato de cada
// forma -- todo valor/nome de campo usado aqui vem de lá, não foi inventado.

import { assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { ApiError } from '../types.ts'
import {
  isActionAllowedForEvent,
  MAX_TRIGGER_ACTIONS,
  validateTriggerActions,
  validateTriggerCondition,
  validateTriggerPayload,
  type TriggerActionType,
  type TriggerEventType,
} from './automation-schema.ts'

const EVENT_TYPES: TriggerEventType[] = [
  'lead_created', 'lead_status_changed', 'scheduled', 'form_submitted', 'tag_added', 'message_received',
]

const ACTION_TYPES: TriggerActionType[] = [
  'send_whatsapp', 'send_email', 'add_tag', 'change_status', 'remove_tag',
  'add_note', 'send_webhook', 'assign_to_group', 'update_score', 'ai_qualify_lead',
]

const UUID_A = '11111111-1111-4111-8111-111111111111'
const UUID_B = '22222222-2222-4222-8222-222222222222'

function errorOf(fn: () => unknown): ApiError {
  return assertThrows(fn, ApiError) as ApiError
}

// ─── isActionAllowedForEvent ────────────────────────────────────────────────

Deno.test('isActionAllowedForEvent - ai_qualify_lead só é permitido para message_received', () => {
  assertEquals(isActionAllowedForEvent('message_received', 'ai_qualify_lead'), true)
  assertEquals(isActionAllowedForEvent('lead_created', 'ai_qualify_lead'), false)
})

Deno.test('isActionAllowedForEvent - toda outra combinação ação/evento é permitida', () => {
  for (const eventType of EVENT_TYPES) {
    for (const actionType of ACTION_TYPES) {
      if (actionType === 'ai_qualify_lead') continue // já coberto acima (restrição real)
      assertEquals(isActionAllowedForEvent(eventType, actionType), true, `${actionType} em ${eventType} deveria ser permitido`)
    }
  }
  // ai_qualify_lead continua bloqueado pros 5 outros eventos (só message_received libera).
  for (const eventType of EVENT_TYPES) {
    if (eventType === 'message_received') continue
    assertEquals(isActionAllowedForEvent(eventType, 'ai_qualify_lead'), false)
  }
})

// ─── validateTriggerCondition — lead_created ────────────────────────────────

Deno.test('validateTriggerCondition(lead_created) - objeto vazio é válido', () => {
  assertEquals(validateTriggerCondition('lead_created', {}), {})
})

Deno.test('validateTriggerCondition(lead_created) - skip_bulk_import como string válida + tag_contains', () => {
  const out = validateTriggerCondition('lead_created', { skip_bulk_import: 'true', tag_contains: 'vip' })
  assertEquals(out, { skip_bulk_import: 'true', tag_contains: 'vip' })
  assertEquals(validateTriggerCondition('lead_created', { skip_bulk_import: 'false' }), { skip_bulk_import: 'false' })
})

Deno.test('validateTriggerCondition(lead_created) - skip_bulk_import BOOLEANO é rejeitado (nunca coagido)', () => {
  const err = errorOf(() => validateTriggerCondition('lead_created', { skip_bulk_import: true }))
  assertEquals(err.status, 400)
})

Deno.test('validateTriggerCondition(lead_created) - campo desconhecido é rejeitado', () => {
  errorOf(() => validateTriggerCondition('lead_created', { foo: 'bar' }))
})

// ─── validateTriggerCondition — lead_status_changed ─────────────────────────

Deno.test('validateTriggerCondition(lead_status_changed) - from/to vazios ("qualquer") são válidos', () => {
  assertEquals(
    validateTriggerCondition('lead_status_changed', { from_status: '', to_status: '' }),
    { from_status: '', to_status: '' },
  )
})

Deno.test('validateTriggerCondition(lead_status_changed) - um dos 5 STATUS_OPTIONS é válido', () => {
  assertEquals(
    validateTriggerCondition('lead_status_changed', { from_status: 'novo', to_status: 'qualificado' }),
    { from_status: 'novo', to_status: 'qualificado' },
  )
})

Deno.test('validateTriggerCondition(lead_status_changed) - status fora da lista é rejeitado', () => {
  errorOf(() => validateTriggerCondition('lead_status_changed', { from_status: 'inexistente' }))
})

// ─── validateTriggerCondition — scheduled ───────────────────────────────────

Deno.test('validateTriggerCondition(scheduled) - run_at no formato "YYYY-MM-DDTHH:mm" (sem fuso) é válido', () => {
  const out = validateTriggerCondition('scheduled', { run_at: '2026-10-25T14:30' })
  assertEquals(typeof out.run_at, 'string')
})

Deno.test('validateTriggerCondition(scheduled) - run_at ausente é rejeitado (obrigatório)', () => {
  errorOf(() => validateTriggerCondition('scheduled', {}))
})

Deno.test('validateTriggerCondition(scheduled) - repeat aceita once/daily/weekly, rejeita qualquer outro valor, e é opcional', () => {
  for (const repeat of ['once', 'daily', 'weekly']) {
    const out = validateTriggerCondition('scheduled', { run_at: '2026-10-25T14:30', repeat })
    assertEquals(out.repeat, repeat)
  }
  errorOf(() => validateTriggerCondition('scheduled', { run_at: '2026-10-25T14:30', repeat: 'monthly' }))
  // Ausente: não lança, e a normalização pra 'once' NÃO é responsabilidade deste validador (Task 4/5).
  const withoutRepeat = validateTriggerCondition('scheduled', { run_at: '2026-10-25T14:30' })
  assertEquals('repeat' in withoutRepeat, false)
})

Deno.test('validateTriggerCondition(scheduled) - aceita last_fired/scheduled_failed_lead_ids gravados pelo worker (Ruling R10)', () => {
  const out = validateTriggerCondition('scheduled', {
    run_at: '2026-10-25T14:30',
    last_fired: '2026-10-20T03:00:00Z',
    scheduled_failed_lead_ids: [UUID_A, UUID_B],
  })
  assertEquals(typeof out.last_fired, 'string')
  assertEquals(out.scheduled_failed_lead_ids, [UUID_A, UUID_B])
})

Deno.test('validateTriggerCondition(scheduled) - tag_contains também é aceito (não é exclusivo de tag_added)', () => {
  const out = validateTriggerCondition('scheduled', { run_at: '2026-10-25T14:30', tag_contains: 'vip' })
  assertEquals(out.tag_contains, 'vip')
})

// ─── validateTriggerCondition — form_submitted ──────────────────────────────

Deno.test('validateTriggerCondition(form_submitted) - form_id ausente ("qualquer formulário") é válido', () => {
  assertEquals(validateTriggerCondition('form_submitted', {}), {})
})

Deno.test('validateTriggerCondition(form_submitted) - form_id como string é válido, sem checagem de existência', () => {
  assertEquals(validateTriggerCondition('form_submitted', { form_id: UUID_A }), { form_id: UUID_A })
})

Deno.test('validateTriggerCondition(form_submitted) - form_id não-string é rejeitado', () => {
  errorOf(() => validateTriggerCondition('form_submitted', { form_id: 123 }))
})

// ─── validateTriggerCondition — tag_added ───────────────────────────────────

Deno.test('validateTriggerCondition(tag_added) - tag ausente ("qualquer tag") é válido', () => {
  assertEquals(validateTriggerCondition('tag_added', {}), {})
})

Deno.test('validateTriggerCondition(tag_added) - tag como string livre é válida', () => {
  assertEquals(validateTriggerCondition('tag_added', { tag: 'promoção' }), { tag: 'promoção' })
})

Deno.test('validateTriggerCondition(tag_added) - tag_contains é rejeitado (o único evento que NÃO recebe o filtro global)', () => {
  errorOf(() => validateTriggerCondition('tag_added', { tag_contains: 'vip' }))
})

// ─── validateTriggerCondition — message_received ────────────────────────────

Deno.test('validateTriggerCondition(message_received) - sem bloco específico, só tag_contains global', () => {
  assertEquals(validateTriggerCondition('message_received', {}), {})
  assertEquals(validateTriggerCondition('message_received', { tag_contains: 'vip' }), { tag_contains: 'vip' })
})

Deno.test('validateTriggerCondition(message_received) - campo desconhecido é rejeitado', () => {
  errorOf(() => validateTriggerCondition('message_received', { foo: 'bar' }))
})

// ─── validateTriggerPayload — send_whatsapp ─────────────────────────────────

Deno.test('validateTriggerPayload(send_whatsapp) - mensagem livre válida (sem message_mode)', () => {
  const out = validateTriggerPayload('send_whatsapp', { instance_id: UUID_A, message: 'Olá {{nome}}' })
  assertEquals(out.instance_id, UUID_A)
  assertEquals(out.message, 'Olá {{nome}}')
})

Deno.test('validateTriggerPayload(send_whatsapp) - instance_id ausente é rejeitado (sempre obrigatório)', () => {
  errorOf(() => validateTriggerPayload('send_whatsapp', { message: 'oi' }))
})

Deno.test('validateTriggerPayload(send_whatsapp) - message_mode="template" SEM whatsapp_template_id é rejeitado', () => {
  errorOf(() => validateTriggerPayload('send_whatsapp', { instance_id: UUID_A, message_mode: 'template' }))
})

Deno.test('validateTriggerPayload(send_whatsapp) - message_mode="template" COM whatsapp_template_id é válido mesmo sem message', () => {
  const out = validateTriggerPayload('send_whatsapp', {
    instance_id: UUID_A, message_mode: 'template', whatsapp_template_id: UUID_B,
  })
  assertEquals(out.whatsapp_template_id, UUID_B)
})

Deno.test('validateTriggerPayload(send_whatsapp) - message_mode ausente SEM message é rejeitado', () => {
  errorOf(() => validateTriggerPayload('send_whatsapp', { instance_id: UUID_A }))
})

Deno.test('validateTriggerPayload(send_whatsapp) - message_mode="combined" SEM message é rejeitado (checagem estrita, não o resolver)', () => {
  errorOf(() => validateTriggerPayload('send_whatsapp', { instance_id: UUID_A, message_mode: 'combined', whatsapp_template_id: UUID_B }))
})

Deno.test('validateTriggerPayload(send_whatsapp) - target="group" SEM group_jid é rejeitado', () => {
  errorOf(() => validateTriggerPayload('send_whatsapp', { instance_id: UUID_A, message: 'oi', target: 'group' }))
})

Deno.test('validateTriggerPayload(send_whatsapp) - target="group" COM group_jid é válido', () => {
  const out = validateTriggerPayload('send_whatsapp', {
    instance_id: UUID_A, message: 'oi', target: 'group', group_jid: '123@g.us',
  })
  assertEquals(out.group_jid, '123@g.us')
})

Deno.test('validateTriggerPayload(send_whatsapp) - mention_all como string "true"/"false" é válido, booleano é rejeitado', () => {
  const out = validateTriggerPayload('send_whatsapp', { instance_id: UUID_A, message: 'oi', mention_all: 'true' })
  assertEquals(out.mention_all, 'true')
  errorOf(() => validateTriggerPayload('send_whatsapp', { instance_id: UUID_A, message: 'oi', mention_all: true }))
})

Deno.test('validateTriggerPayload(send_whatsapp) - template_bindings estruturalmente válido é aceito', () => {
  const out = validateTriggerPayload('send_whatsapp', {
    instance_id: UUID_A,
    message_mode: 'template',
    whatsapp_template_id: UUID_B,
    template_bindings: {
      v: 1,
      body: { '1': { src: 'lead', field: 'nome' }, '2': { src: 'fixed', value: 'DizPara' } },
      header: { media: { src: 'template_default' } },
      buttons: { '0': { type: 'URL', suffix: { src: 'fixed', value: 'promo' } } },
      cards: [{ header: { src: 'storage', path: 'org/1.png', mime: 'image/png' }, body: { '1': { src: 'lead', field: 'cidade', fallback: '-' } } }],
    },
  })
  assertEquals((out.template_bindings as { v: number }).v, 1)
})

Deno.test('validateTriggerPayload(send_whatsapp) - template_bindings com "src" errado é rejeitado', () => {
  errorOf(() => validateTriggerPayload('send_whatsapp', {
    instance_id: UUID_A,
    message: 'oi',
    template_bindings: { v: 1, body: { '1': { src: 'nao_existe' } } },
  }))
})

Deno.test('validateTriggerPayload(send_whatsapp) - template_bindings sem o discriminante "v" é rejeitado', () => {
  errorOf(() => validateTriggerPayload('send_whatsapp', {
    instance_id: UUID_A,
    message: 'oi',
    template_bindings: { body: { '1': { src: 'fixed', value: 'x' } } },
  }))
})

Deno.test('validateTriggerPayload(send_whatsapp) - template_bindings nulo é aceito (ausência explícita)', () => {
  const out = validateTriggerPayload('send_whatsapp', { instance_id: UUID_A, message: 'oi', template_bindings: null })
  assertEquals(out.template_bindings, null)
})

// ─── validateTriggerPayload — send_email ────────────────────────────────────

Deno.test('validateTriggerPayload(send_email) - válido com os 3 campos', () => {
  const out = validateTriggerPayload('send_email', { email_config_id: UUID_A, subject: 'Oi', message: 'Corpo' })
  assertEquals(out, { email_config_id: UUID_A, subject: 'Oi', message: 'Corpo' })
})

Deno.test('validateTriggerPayload(send_email) - subject ausente é rejeitado', () => {
  errorOf(() => validateTriggerPayload('send_email', { email_config_id: UUID_A, message: 'Corpo' }))
})

// ─── validateTriggerPayload — add_tag / remove_tag ──────────────────────────

Deno.test('validateTriggerPayload(add_tag/remove_tag) - tag não-vazia é válida, vazia é rejeitada', () => {
  assertEquals(validateTriggerPayload('add_tag', { tag: 'vip' }), { tag: 'vip' })
  assertEquals(validateTriggerPayload('remove_tag', { tag: 'vip' }), { tag: 'vip' })
  errorOf(() => validateTriggerPayload('add_tag', { tag: '' }))
  errorOf(() => validateTriggerPayload('remove_tag', {}))
})

// ─── validateTriggerPayload — add_note ──────────────────────────────────────

Deno.test('validateTriggerPayload(add_note) - note não-vazia é válida, ausente é rejeitada', () => {
  assertEquals(validateTriggerPayload('add_note', { note: 'Ligar amanhã' }), { note: 'Ligar amanhã' })
  errorOf(() => validateTriggerPayload('add_note', {}))
})

// ─── validateTriggerPayload — send_webhook ──────────────────────────────────

Deno.test('validateTriggerPayload(send_webhook) - URL http(s) válida é aceita, texto inválido é rejeitado', () => {
  assertEquals(validateTriggerPayload('send_webhook', { url: 'https://exemplo.com/hook' }), { url: 'https://exemplo.com/hook' })
  errorOf(() => validateTriggerPayload('send_webhook', { url: 'não é url' }))
})

// ─── validateTriggerPayload — assign_to_group ───────────────────────────────

Deno.test('validateTriggerPayload(assign_to_group) - group_id não-vazio é válido, ausente é rejeitado', () => {
  assertEquals(validateTriggerPayload('assign_to_group', { group_id: UUID_A }), { group_id: UUID_A })
  errorOf(() => validateTriggerPayload('assign_to_group', {}))
})

// ─── validateTriggerPayload — update_score ──────────────────────────────────

Deno.test('validateTriggerPayload(update_score) - operation+value (string 0-100) válidos', () => {
  for (const operation of ['set', 'increment', 'decrement']) {
    assertEquals(validateTriggerPayload('update_score', { operation, value: '50' }), { operation, value: '50' })
  }
  assertEquals(validateTriggerPayload('update_score', { operation: 'set', value: '0' }), { operation: 'set', value: '0' })
  assertEquals(validateTriggerPayload('update_score', { operation: 'set', value: '100' }), { operation: 'set', value: '100' })
})

Deno.test('validateTriggerPayload(update_score) - value fora de [0,100] ou não-numérico é rejeitado', () => {
  errorOf(() => validateTriggerPayload('update_score', { operation: 'set', value: '101' }))
  errorOf(() => validateTriggerPayload('update_score', { operation: 'set', value: '-1' }))
  errorOf(() => validateTriggerPayload('update_score', { operation: 'set', value: 'abc' }))
})

Deno.test('validateTriggerPayload(update_score) - value como NÚMERO (não string) é rejeitado -- o payload real é sempre string', () => {
  errorOf(() => validateTriggerPayload('update_score', { operation: 'set', value: 50 }))
})

Deno.test('validateTriggerPayload(update_score) - operation fora de set/increment/decrement é rejeitado', () => {
  errorOf(() => validateTriggerPayload('update_score', { operation: 'multiply', value: '50' }))
})

// ─── validateTriggerPayload — change_status ─────────────────────────────────

Deno.test('validateTriggerPayload(change_status) - um dos 5 STATUS_OPTIONS é válido', () => {
  assertEquals(validateTriggerPayload('change_status', { status: 'em_contato' }), { status: 'em_contato' })
})

Deno.test('validateTriggerPayload(change_status) - status AUSENTE é rejeitado (API não tem wizard pra default implícito)', () => {
  errorOf(() => validateTriggerPayload('change_status', {}))
})

Deno.test('validateTriggerPayload(change_status) - status fora da lista é rejeitado', () => {
  errorOf(() => validateTriggerPayload('change_status', { status: 'inexistente' }))
})

// ─── validateTriggerPayload — ai_qualify_lead ───────────────────────────────

Deno.test('validateTriggerPayload(ai_qualify_lead) - objeto vazio é válido', () => {
  assertEquals(validateTriggerPayload('ai_qualify_lead', {}), {})
})

Deno.test('validateTriggerPayload(ai_qualify_lead) - qualquer chave é rejeitada (fail-closed)', () => {
  errorOf(() => validateTriggerPayload('ai_qualify_lead', { foo: 'bar' }))
})

// ─── validateTriggerActions ──────────────────────────────────────────────────

Deno.test('validateTriggerActions - array vazio é rejeitado (precisa de ao menos 1 ação)', () => {
  const err = errorOf(() => validateTriggerActions('lead_created', []))
  assertEquals(err.status, 400)
})

Deno.test('validateTriggerActions - não-array é rejeitado', () => {
  errorOf(() => validateTriggerActions('lead_created', { action_type: 'add_tag', action_payload: { tag: 'x' } }))
})

Deno.test('validateTriggerActions - 2+ ações válidas são normalizadas e devolvidas todas', () => {
  const out = validateTriggerActions('lead_created', [
    { action_type: 'add_tag', action_payload: { tag: 'vip' } },
    { action_type: 'add_note', action_payload: { note: 'Oi' } },
  ])
  assertEquals(out.length, 2)
  assertEquals(out[0], { action_type: 'add_tag', action_payload: { tag: 'vip' } })
  assertEquals(out[1], { action_type: 'add_note', action_payload: { note: 'Oi' } })
})

Deno.test('validateTriggerActions - uma ação inválida no meio de válidas derruba o array inteiro (sem sucesso parcial)', () => {
  errorOf(() => validateTriggerActions('lead_created', [
    { action_type: 'add_tag', action_payload: { tag: 'vip' } },
    { action_type: 'add_tag', action_payload: { tag: '' } }, // tag vazia -> inválida
  ]))
})

Deno.test('validateTriggerActions - ação não permitida pro evento (onlyEvents) é rejeitada dentro do array', () => {
  errorOf(() => validateTriggerActions('lead_created', [
    { action_type: 'ai_qualify_lead', action_payload: {} },
  ]))
  // No evento certo, passa:
  const out = validateTriggerActions('message_received', [{ action_type: 'ai_qualify_lead', action_payload: {} }])
  assertEquals(out, [{ action_type: 'ai_qualify_lead', action_payload: {} }])
})

Deno.test('validateTriggerActions - action_type inválido é rejeitado', () => {
  errorOf(() => validateTriggerActions('lead_created', [{ action_type: 'voar', action_payload: {} }]))
})

Deno.test('validateTriggerActions - campo desconhecido no item do array é rejeitado (whitelist)', () => {
  errorOf(() => validateTriggerActions('lead_created', [
    { action_type: 'add_tag', action_payload: { tag: 'vip' }, extra: 'nope' },
  ]))
})

Deno.test('validateTriggerActions - teto de ações por automação: 20 passam, 21 -> 400 apontando "actions"', () => {
  const acao = { action_type: 'add_tag', action_payload: { tag: 'vip' } }
  assertEquals(validateTriggerActions('lead_created', Array.from({ length: MAX_TRIGGER_ACTIONS }, () => acao)).length, MAX_TRIGGER_ACTIONS)
  const err = errorOf(() => validateTriggerActions('lead_created', Array.from({ length: MAX_TRIGGER_ACTIONS + 1 }, () => acao)))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
  assertEquals(err.details, { field: 'actions' })
  assertEquals(MAX_TRIGGER_ACTIONS, 20)
})
