// Testes de POST /campaigns (criação). Foco adicional desta rodada de revisão:
//   C1  -- id explícito (whatsapp_instance_id/email_config_id/whatsapp_template_id)
//          de OUTRA org nunca entra no payload da RPC (SECURITY DEFINER, não valida
//          org sozinha);
//   C-A -- template_bindings:null não vira o jsonb 'null' literal no banco (a RPC
//          usa NULLIF, migration 624) -- testado via leitura do texto da migration,
//          já que o mock da RPC nestes testes nunca exerceria a CHECK constraint real;
//   I1  -- work_hours omitido aplica o default 08:00-18:00; null explícito desliga;
//   I2  -- falha de papel/remetente ANTES de criar; falha de trava/Edge Function
//          DEPOIS de criar nunca esconde o id;
//   I3  -- dispatch:true exige Idempotency-Key;
//   I4  -- agendar (scheduled_at) exige o MESMO escopo que dispatch:true, sem
//          exigir papel owner/admin;
//   I5a -- work_hours invertido (start >= end) é recusado;
//   I5b -- validação de conteúdo pelo message_mode EFETIVO, não só pela presença
//          do template;
//   I-A -- destinatário sem o contato do canal (telefone/e-mail) ou com
//          status='descartado' é filtrado, pra lead_ids E group_id;
//   I-B -- group_id pagina além do teto de 1000 linhas do PostgREST;
//   I-C -- campaign_type default é 'prospecting' (nunca 'marketing');
//   I-D -- scheduled_at precisa ser uma data no futuro;
//   I-E -- dispatch:true também consome o orçamento de rate limit da classe 'send'.
//
// Rodar: deno test --allow-env --allow-read _shared/api/routes/campaigns-create.test.ts

import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { campaignCreateRoutes, previewAtRiskRecipients, resolveRecipientLeadIds } from './campaigns-create.ts'
import { compileRoutes } from '../router.ts'
import type { RouteDef } from '../types.ts'
import { callsOn, everyCallScopedToOrg, hasFilter, insertsCarryOrg, makeFakeSb, makeTestContext, TEST_ORG, TEST_USER } from '../test-utils.ts'
import { apiError, campaignRow, CID, IID, jsonResponse, thrownApiError, withEdge } from './campaigns-test-helpers.ts'

const LEAD_A = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const LEAD_B = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const GID = '10101010-1010-4101-8101-101010101010'
const TEMPLATE_ID = '20202020-2020-4202-8202-202020202020'
const EMAIL_CFG = '30303030-3030-4303-8303-303030303030'
const OTHER_ORG_IID = '40404040-4040-4404-8404-404040404040'

/** Data no futuro/passado RELATIVA a "agora" -- nunca um ISO fixo (achado I-D: um literal
 *  fixo como '2026-12-01T10:00:00Z' vira passado um dia e quebra o teste sozinho). */
const futureScheduledAt = (ms = 86_400_000) => new Date(Date.now() + ms).toISOString()
const pastScheduledAt = (ms = 86_400_000) => new Date(Date.now() - ms).toISOString()

/** Lead elegível por padrão nos dois canais (telefone e e-mail preenchidos, não descartado,
 *  sem radar pendente) -- achado I-A. Testes que querem simular inelegibilidade sobrescrevem
 *  `phone`/`email`/`status`/`radar_status` explicitamente. */
function leadRow(id: string, over: Record<string, unknown> = {}) {
  return { id, radar_status: null, status: 'novo', phone: '+5511999990000', email: 'lead@example.com', ...over }
}

/** Membro de grupo (join embedado `leads!inner(...)`) com o mesmo lead elegível por padrão. */
function memberRow(leadId: string, over: Record<string, unknown> = {}) {
  return { lead_id: leadId, leads: leadRow(leadId, over) }
}

/** `enforceRateLimit` (achado I-E) sempre passa: orçamento de ambas as classes com folga. */
const RATE_LIMIT_OK = {
  api_rate_limit_per_minute: { data: 100 },
  api_check_rate_limits: { data: [{ allowed: true, limited_by: null, limit_value: 100, remaining: 99, reset_in_seconds: 60 }] },
}

function route(method: string, path: string): RouteDef {
  const found = campaignCreateRoutes.find((r) => r.method === method && r.path === path)
  if (!found) throw new Error(`rota não encontrada: ${method} ${path}`)
  return found
}

/** Corpo mínimo válido de uma campanha de WhatsApp sem template (lead_ids + body_text). */
function waBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: 'Campanha Teste', channel: 'whatsapp', lead_ids: [LEAD_A], body_text: 'Oi {{nome}}', ...over }
}

function createCtx(fake: ReturnType<typeof makeFakeSb>, over: Parameters<typeof makeTestContext>[0] = {}) {
  return makeTestContext({ fake, method: 'POST', path: '/campaigns', scopes: ['campaigns:write'], ...over })
}

// ─── tabela de rotas ─────────────────────────────────────────────────────────

Deno.test('campaignCreateRoutes: compila, POST /campaigns com o escopo/classe/idempotência certos', () => {
  compileRoutes(campaignCreateRoutes)
  const create = route('POST', '/campaigns')
  assertEquals([create.scope, create.rateClass, create.idempotency], ['campaigns:write', 'write', 'optional'])
})

// ─── caminho feliz e defaults ────────────────────────────────────────────────

Deno.test('POST /campaigns: cria rascunho de WhatsApp com defaults (auto-seleciona instância única conectada; work_hours default 08:00-18:00; campaign_type default prospecting)', async () => {
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [leadRow(LEAD_A)] }],
      whatsapp_instances: [{ data: [{ id: IID }] }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx, audits } = createCtx(fake, { body: waBody() })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  const data = res.data as Record<string, unknown>
  assertEquals(data.id, CID)
  assertEquals(data.status, 'rascunho')
  assertEquals(data.skipped_at_risk, { count: 0, lead_ids: [] })

  const createCall = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!
  assertEquals(createCall.args, {
    p_org_id: TEST_ORG,
    p_actor_id: TEST_USER,
    p_campaign: {
      name: 'Campanha Teste',
      channel: 'whatsapp',
      // I-C (ruling): default é 'prospecting' (igual à tela), NUNCA 'marketing' -- campanhas
      // 'marketing' desligam toda automação/IA na resposta.
      campaign_type: 'prospecting',
      subject: null,
      body_text: 'Oi {{nome}}',
      scheduled_at: null,
      whatsapp_instance_id: IID,
      email_config_id: null,
      whatsapp_template_id: null,
      message_mode: 'free',
      // C-A: este mock nunca exerceria a CHECK constraint real (template_bindings IS NULL OR
      // jsonb_typeof(...)='object') -- é só o shape TS-side que está sendo conferido aqui. A
      // proteção de verdade contra o jsonb 'null' literal violar essa CHECK é NULLIF na RPC
      // (migration 624), coberta pelo teste de texto da migration mais abaixo.
      template_bindings: null,
      daily_limit: 100,
      send_speed: 'medio',
      random_interval: true,
      send_optout_footer: true,
      // I1: nenhum dos dois mencionado -> default 08:00-18:00 (janela ligada), não NULL.
      work_hours_start: '08:00',
      work_hours_end: '18:00',
      end_at: null,
    },
    p_lead_ids: [LEAD_A],
  })
  assertEquals(audits.length, 1)
  assertEquals(audits[0].action, 'campaign_created')
  assertEquals(audits[0].metadata?.recipient_count, 1)
  assert(everyCallScopedToOrg(fake, TEST_ORG))
  assert(insertsCarryOrg(fake, TEST_ORG))
})

Deno.test('POST /campaigns: e-mail -- campos específicos de WhatsApp (template/message_mode/bindings) nunca entram no payload, mesmo se enviados (M3)', async () => {
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [leadRow(LEAD_A)] }],
      email_configs: [{ data: [{ id: EMAIL_CFG }] }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx } = createCtx(fake, {
    body: {
      name: 'X', channel: 'email', lead_ids: [LEAD_A], subject: 'Assunto', body_text: 'Oi',
      whatsapp_template_id: TEMPLATE_ID, message_mode: 'template', template_bindings: { nome: 'x' },
    },
  })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  const payload = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!.args.p_campaign as Record<string, unknown>
  assertEquals(payload.whatsapp_template_id, null)
  assertEquals(payload.message_mode, null)
  assertEquals(payload.template_bindings, null)
  // Nenhuma checagem de org em whatsapp_templates acontece pra canal e-mail.
  assertEquals(callsOn(fake, 'whatsapp_templates').length, 0)
})

// ─── conteúdo obrigatório (I5b: pelo modo EFETIVO) ───────────────────────────

Deno.test('POST /campaigns: whatsapp sem template e sem body_text -> 400 invalid_request', async () => {
  const { ctx } = createCtx(makeFakeSb(), { body: { name: 'X', channel: 'whatsapp', lead_ids: [LEAD_A] } })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
})

Deno.test('POST /campaigns: e-mail exige subject e body_text -> 400 invalid_request', async () => {
  const { ctx: semSubject } = createCtx(makeFakeSb(), {
    body: { name: 'X', channel: 'email', lead_ids: [LEAD_A], body_text: 'Oi' },
  })
  assertEquals((await apiError(() => route('POST', '/campaigns').handler(semSubject))).status, 400)

  const { ctx: semBody } = createCtx(makeFakeSb(), {
    body: { name: 'X', channel: 'email', lead_ids: [LEAD_A], subject: 'Assunto' },
  })
  assertEquals((await apiError(() => route('POST', '/campaigns').handler(semBody))).status, 400)
})

Deno.test('POST /campaigns: whatsapp COM template (modo efetivo "template") dispensa body_text', async () => {
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [leadRow(LEAD_A)] }],
      whatsapp_instances: [{ data: { id: IID } }],
      whatsapp_templates: [{ data: { id: TEMPLATE_ID } }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx } = createCtx(fake, {
    body: waBody({ body_text: undefined, whatsapp_instance_id: IID, whatsapp_template_id: TEMPLATE_ID }),
  })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  const payload = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!.args.p_campaign as Record<string, unknown>
  assertEquals(payload.message_mode, 'template')
  assertEquals(payload.whatsapp_template_id, TEMPLATE_ID)
})

Deno.test('POST /campaigns (I5b): message_mode:"template" sem whatsapp_template_id -> 400', async () => {
  const { ctx } = createCtx(makeFakeSb(), {
    body: waBody({ whatsapp_instance_id: IID, message_mode: 'template', whatsapp_template_id: undefined }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
})

Deno.test('POST /campaigns (I5b): message_mode:"free" com whatsapp_template_id setado mas sem body_text -> 400 (antes passava, pois só a presença do template era checada)', async () => {
  const fake = makeFakeSb()
  const { ctx } = createCtx(fake, {
    body: waBody({ whatsapp_instance_id: IID, whatsapp_template_id: TEMPLATE_ID, message_mode: 'free', body_text: undefined }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
  // Falhou na validação de conteúdo, ANTES de qualquer consulta (inclusive a checagem de org do template).
  assertEquals(callsOn(fake, 'whatsapp_templates').length, 0)
})

// ─── janela de horário (I1 + I5a) ────────────────────────────────────────────

Deno.test('POST /campaigns: work_hours_start sem work_hours_end -> 400 invalid_request (e vice-versa)', async () => {
  const { ctx: semEnd } = createCtx(makeFakeSb(), {
    body: waBody({ whatsapp_instance_id: IID, work_hours_start: '08:00' }),
  })
  assertEquals((await apiError(() => route('POST', '/campaigns').handler(semEnd))).status, 400)

  const { ctx: semStart } = createCtx(makeFakeSb(), {
    body: waBody({ whatsapp_instance_id: IID, work_hours_end: '18:00' }),
  })
  assertEquals((await apiError(() => route('POST', '/campaigns').handler(semStart))).status, 400)
})

Deno.test('POST /campaigns (I1): ambos omitidos -> aplica o default 08:00-18:00 (janela ligada)', async () => {
  const fake = makeFakeSb({
    tables: { leads: [{ data: [leadRow(LEAD_A)] }] },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx } = createCtx(fake, { body: waBody({ whatsapp_instance_id: IID }) })
  await route('POST', '/campaigns').handler(ctx)
  const payload = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!.args.p_campaign as Record<string, unknown>
  assertEquals([payload.work_hours_start, payload.work_hours_end], ['08:00', '18:00'])
})

Deno.test('POST /campaigns (I1): ambos null explícito -> sem janela (NULL/NULL no banco)', async () => {
  const fake = makeFakeSb({
    tables: { leads: [{ data: [leadRow(LEAD_A)] }] },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx } = createCtx(fake, { body: waBody({ whatsapp_instance_id: IID, work_hours_start: null, work_hours_end: null }) })
  await route('POST', '/campaigns').handler(ctx)
  const payload = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!.args.p_campaign as Record<string, unknown>
  assertEquals([payload.work_hours_start, payload.work_hours_end], [null, null])
})

Deno.test('POST /campaigns: work_hours_start e work_hours_end os dois presentes e válidos -> gravados como enviados', async () => {
  const fake = makeFakeSb({
    tables: { leads: [{ data: [leadRow(LEAD_A)] }] },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx } = createCtx(fake, { body: waBody({ whatsapp_instance_id: IID, work_hours_start: '09:00', work_hours_end: '17:00' }) })
  await route('POST', '/campaigns').handler(ctx)
  const payload = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!.args.p_campaign as Record<string, unknown>
  assertEquals([payload.work_hours_start, payload.work_hours_end], ['09:00', '17:00'])
})

Deno.test('POST /campaigns (I5a): work_hours_start >= work_hours_end -> 400 (isWithinWorkHours nunca seria true, campanha presa reagendando pra sempre)', async () => {
  for (const [start, end] of [['18:00', '08:00'], ['12:00', '12:00']]) {
    const { ctx } = createCtx(makeFakeSb(), {
      body: waBody({ whatsapp_instance_id: IID, work_hours_start: start, work_hours_end: end }),
    })
    const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
    assertEquals([err.status, err.code], [400, 'invalid_request'], `${start}-${end}`)
  }
})

// ─── scheduled_at no futuro (I-D) ─────────────────────────────────────────────

Deno.test('POST /campaigns (I-D): scheduled_at no passado ou igual a "agora" -> 400, NADA é criado', async () => {
  for (const scheduledAt of [pastScheduledAt(), new Date().toISOString()]) {
    const fake = makeFakeSb()
    const { ctx } = createCtx(fake, {
      scopes: ['campaigns:write', 'campaigns:send'],
      body: waBody({ whatsapp_instance_id: IID, scheduled_at: scheduledAt }),
    })
    const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
    assertEquals([err.status, err.code], [400, 'invalid_request'], scheduledAt)
    assertEquals(fake.calls.length, 0)
    assertEquals(fake.rpcCalls.length, 0)
  }
})

// ─── dispatch:true e scheduled_at (I2, I3, I4, I-E) ──────────────────────────

Deno.test('POST /campaigns: dispatch=true com scheduled_at preenchido -> 400 invalid_request', async () => {
  const { ctx } = createCtx(makeFakeSb(), {
    scopes: ['campaigns:write', 'campaigns:send'],
    idempotencyKey: 'idem-1',
    body: waBody({ whatsapp_instance_id: IID, dispatch: true, scheduled_at: futureScheduledAt() }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
})

Deno.test('POST /campaigns: dispatch=true sem escopo campaigns:send -> 403 insufficient_scope, NADA é criado', async () => {
  const fake = makeFakeSb()
  const { ctx } = createCtx(fake, {
    scopes: ['campaigns:write'],
    idempotencyKey: 'idem-1',
    body: waBody({ whatsapp_instance_id: IID, dispatch: true }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [403, 'insufficient_scope'])
  assertEquals(fake.calls.length, 0)
  assertEquals(fake.rpcCalls.length, 0)
})

Deno.test('POST /campaigns (I3): dispatch=true sem Idempotency-Key -> 400 idempotency_key_required, NADA é criado', async () => {
  const fake = makeFakeSb()
  const { ctx } = createCtx(fake, {
    scopes: ['campaigns:write', 'campaigns:send'],
    idempotencyKey: null,
    body: waBody({ whatsapp_instance_id: IID, dispatch: true }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [400, 'idempotency_key_required'])
  assertEquals(fake.calls.length, 0)
  assertEquals(fake.rpcCalls.length, 0)
})

Deno.test('POST /campaigns (I-E): dispatch=true com a classe send do rate limit esgotada -> 429, NADA é criado (write sozinho não é o freio de throughput de envio)', async () => {
  const fake = makeFakeSb({
    rpc: {
      api_rate_limit_per_minute: { data: 100 },
      api_check_rate_limits: { data: [{ allowed: false, limited_by: 'token', limit_value: 50, remaining: 0, reset_in_seconds: 42 }] },
    },
  })
  const { ctx } = createCtx(fake, {
    scopes: ['campaigns:write', 'campaigns:send'],
    idempotencyKey: 'idem-1',
    body: waBody({ whatsapp_instance_id: IID, dispatch: true }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [429, 'rate_limited'])
  assertEquals(fake.calls.length, 0)
  assertEquals(fake.rpcCalls.filter((c) => c.name === 'api_create_campaign').length, 0)
})

Deno.test('POST /campaigns (I4): scheduled_at preenchido sem escopo campaigns:send -> 403, NADA é criado', async () => {
  const fake = makeFakeSb()
  const { ctx } = createCtx(fake, {
    scopes: ['campaigns:write'],
    body: waBody({ whatsapp_instance_id: IID, scheduled_at: futureScheduledAt() }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [403, 'insufficient_scope'])
  assertEquals(fake.calls.length, 0)
  assertEquals(fake.rpcCalls.length, 0)
})

Deno.test('POST /campaigns: scheduled_at preenchido com escopo certo -> status agendada (I4: NÃO exige papel owner/admin -- um member com o escopo consegue agendar)', async () => {
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [leadRow(LEAD_A)] }],
      whatsapp_instances: [{ data: { id: IID } }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'agendada', total_recipients: 1 } },
    },
  })
  const scheduledAt = futureScheduledAt()
  const { ctx } = createCtx(fake, {
    scopes: ['campaigns:write', 'campaigns:send'],
    body: waBody({ whatsapp_instance_id: IID, scheduled_at: scheduledAt }),
  })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  assertEquals((res.data as Record<string, unknown>).status, 'agendada')
  // Nenhuma checagem de papel (profiles) acontece pra agendar sem dispatch -- só pra dispatch:true.
  assertEquals(callsOn(fake, 'profiles').length, 0)
  const payload = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!.args.p_campaign as Record<string, unknown>
  assertEquals(payload.scheduled_at, new Date(scheduledAt).toISOString())
})

Deno.test('POST /campaigns (I2): dispatch=true com escopo e papel certos -> chama performDispatch (fetch mockado), resposta 202', async () => {
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [leadRow(LEAD_A)] }],
      whatsapp_instances: [
        { data: { id: IID } }, // C1: checagem de org do id explícito
        { data: { id: IID, status: 'connected' } }, // I2: assertSendReady, ANTES de criar
      ],
      campaigns: [
        { data: campaignRow({ total_recipients: 1 }) },
        { data: null },
        { data: { status: 'enviando', pause_reason: null, sent_count: 0, failed_count: 0, total_recipients: 1 } },
      ],
      profiles: [{ data: { role: 'owner' } }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
      check_rate_limit: { data: true },
      ...RATE_LIMIT_OK,
    },
  })
  const { ctx, audits } = createCtx(fake, {
    scopes: ['campaigns:write', 'campaigns:send'],
    idempotencyKey: 'idem-create-dispatch-1',
    body: waBody({ whatsapp_instance_id: IID, dispatch: true }),
  })
  await withEdge(() => jsonResponse({ sent: 1 }), async (calls) => {
    const res = await route('POST', '/campaigns').handler(ctx)
    assertEquals(res.status, 202)
    assertEquals(calls.length, 1)
    assertEquals(calls[0].body, { campaign_id: CID })
    const data = res.data as Record<string, unknown>
    assertEquals(data.id, CID)
    assertEquals((data.skipped_at_risk as Record<string, unknown>).count, 0)
  })
  assertEquals(audits.map((a) => a.action), ['campaign_created', 'campaign_dispatched'])
  assert(everyCallScopedToOrg(fake, TEST_ORG))
})

Deno.test('POST /campaigns (I2): dispatch=true mas membro comum (não owner/admin) -> 403 ANTES de criar (requireOwnerOrAdmin roda ANTES do RPC agora)', async () => {
  const fake = makeFakeSb({
    tables: {
      whatsapp_instances: [{ data: { id: IID } }], // C1, roda antes do papel
      profiles: [{ data: { role: 'member' } }],
    },
    rpc: { ...RATE_LIMIT_OK },
  })
  const { ctx, audits } = createCtx(fake, {
    scopes: ['campaigns:write', 'campaigns:send'],
    idempotencyKey: 'idem-1',
    body: waBody({ whatsapp_instance_id: IID, dispatch: true }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals(err.status, 403)
  // I2: diferente do comportamento antigo, NADA é criado quando o papel falha.
  assertEquals(fake.rpcCalls.filter((c) => c.name === 'api_create_campaign').length, 0)
  assertEquals(audits.length, 0)
})

Deno.test('POST /campaigns (I2): campanha JÁ criada, mas a trava anti-corrida falha DEPOIS -> 201 com dispatch.failed_to_start e o id (nunca esconde a criação)', async () => {
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [leadRow(LEAD_A)] }],
      whatsapp_instances: [{ data: { id: IID } }, { data: { id: IID, status: 'connected' } }],
      campaigns: [{ data: campaignRow({ total_recipients: 1 }) }],
      profiles: [{ data: { role: 'owner' } }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
      // A trava foi tomada por outra requisição concorrente na mesma janela.
      check_rate_limit: { data: false },
      ...RATE_LIMIT_OK,
    },
  })
  const { ctx, audits } = createCtx(fake, {
    scopes: ['campaigns:write', 'campaigns:send'],
    idempotencyKey: 'idem-create-dispatch-lock-fail',
    body: waBody({ whatsapp_instance_id: IID, dispatch: true }),
  })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  const data = res.data as Record<string, unknown>
  assertEquals(data.id, CID)
  const dispatch = data.dispatch as { state: string; error: { code: string } }
  assertEquals(dispatch.state, 'failed_to_start')
  assertEquals(dispatch.error.code, 'conflict')
  // A criação ACONTECEU (não foi escondida pela falha do disparo).
  assertEquals(fake.rpcCalls.some((c) => c.name === 'api_create_campaign'), true)
  assertEquals(audits.map((a) => a.action), ['campaign_created'])
})

// ─── destinatários: lead_ids | group_id (I-A, I-B) ───────────────────────────

Deno.test('POST /campaigns: group_id resolve para 0 leads -> 422 unprocessable, NADA é criado', async () => {
  const fake = makeFakeSb({
    tables: {
      whatsapp_instances: [{ data: { id: IID } }],
      lead_groups: [{ data: { id: GID } }],
      lead_group_members: [{ data: [] }],
    },
  })
  const { ctx } = createCtx(fake, {
    body: { name: 'X', channel: 'whatsapp', group_id: GID, body_text: 'Oi', whatsapp_instance_id: IID },
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [422, 'unprocessable'])
  assertEquals(fake.rpcCalls.length, 0)
})

Deno.test('POST /campaigns: group_id com membros cria a campanha (fonte alternativa a lead_ids)', async () => {
  const fake = makeFakeSb({
    tables: {
      whatsapp_instances: [{ data: { id: IID } }],
      lead_groups: [{ data: { id: GID } }],
      lead_group_members: [{ data: [memberRow(LEAD_A), memberRow(LEAD_B)] }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 2 } },
    },
  })
  const { ctx } = createCtx(fake, {
    body: { name: 'X', channel: 'whatsapp', group_id: GID, body_text: 'Oi', whatsapp_instance_id: IID },
  })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  const createCall = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!
  assertEquals((createCall.args.p_lead_ids as string[]).sort(), [LEAD_A, LEAD_B].sort())
})

Deno.test('POST /campaigns (I-A): lead_ids com status descartado ou sem o contato do canal é filtrado (campanha fantasma)', async () => {
  const noPhone = 'aaaa1111-1111-4111-8111-111111111111'
  const descartado = 'bbbb2222-2222-4222-8222-222222222222'
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [
        leadRow(LEAD_A), // elegível
        leadRow(noPhone, { phone: null }), // sem telefone -- canal é whatsapp
        leadRow(descartado, { status: 'descartado' }),
      ] }],
      whatsapp_instances: [{ data: { id: IID } }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx } = createCtx(fake, {
    body: waBody({ whatsapp_instance_id: IID, lead_ids: [LEAD_A, noPhone, descartado] }),
  })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  const createCall = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!
  assertEquals(createCall.args.p_lead_ids, [LEAD_A])
})

Deno.test('POST /campaigns (I-A): lead_ids só com leads inelegíveis (sem contato/descartado) -> 422, NADA é criado (evita a cota ser gasta sem entregar nada)', async () => {
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [leadRow(LEAD_A, { phone: '' })] }],
      whatsapp_instances: [{ data: { id: IID } }],
    },
  })
  const { ctx } = createCtx(fake, { body: waBody({ whatsapp_instance_id: IID }) })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [422, 'unprocessable'])
  assertEquals(fake.rpcCalls.length, 0)
})

Deno.test('POST /campaigns (I-A): e-mail filtra lead sem e-mail (mesma regra, canal diferente)', async () => {
  const semEmail = 'cccc3333-3333-4333-8333-333333333333'
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [leadRow(LEAD_A), leadRow(semEmail, { email: null })] }],
      email_configs: [{ data: [{ id: EMAIL_CFG }] }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx } = createCtx(fake, {
    body: { name: 'X', channel: 'email', lead_ids: [LEAD_A, semEmail], subject: 'Assunto', body_text: 'Oi' },
  })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  const createCall = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!
  assertEquals(createCall.args.p_lead_ids, [LEAD_A])
})

Deno.test('POST /campaigns (I-A): group_id com membro descartado ou sem telefone é filtrado -- não é mais "todo membro vira destinatário"', async () => {
  const semTelefone = 'dddd4444-4444-4444-8444-444444444444'
  const descartado = 'eeee5555-5555-4555-8555-555555555555'
  const fake = makeFakeSb({
    tables: {
      whatsapp_instances: [{ data: { id: IID } }],
      lead_groups: [{ data: { id: GID } }],
      lead_group_members: [{ data: [
        memberRow(LEAD_A),
        memberRow(semTelefone, { phone: null }),
        memberRow(descartado, { status: 'descartado' }),
      ] }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx } = createCtx(fake, {
    body: { name: 'X', channel: 'whatsapp', group_id: GID, body_text: 'Oi', whatsapp_instance_id: IID },
  })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  const createCall = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!
  assertEquals(createCall.args.p_lead_ids, [LEAD_A])
})

// ─── whitelist e enum ─────────────────────────────────────────────────────────

Deno.test('POST /campaigns: campo desconhecido (ex. media_url) -> 400 invalid_request (whitelist)', async () => {
  const { ctx } = createCtx(makeFakeSb(), {
    body: waBody({ whatsapp_instance_id: IID, media_url: 'https://storage.interno/arquivo.png' }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
})

Deno.test('POST /campaigns: campaign_type sequence -> 400 invalid_request (enum não aceita)', async () => {
  const { ctx } = createCtx(makeFakeSb(), {
    body: waBody({ whatsapp_instance_id: IID, campaign_type: 'sequence' }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
})

// ─── auto-seleção de remetente (sem id explícito) ────────────────────────────

Deno.test('POST /campaigns: whatsapp_instance_id omitido com 0 ou 2+ conexões -> 400 (sem auto-seleção)', async () => {
  const SECOND_IID = 'ecececec-ecec-4ece-8ece-ecececececec'
  for (const instances of [[], [{ id: IID }, { id: SECOND_IID }]]) {
    const fake = makeFakeSb({ tables: { whatsapp_instances: [{ data: instances }] } })
    const { ctx } = createCtx(fake, { body: waBody() })
    const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
    assertEquals([err.status, err.code], [400, 'invalid_request'], JSON.stringify(instances))
  }
})

Deno.test('POST /campaigns: e-mail auto-seleciona email_config_id único; 0 ou 2+ -> 400', async () => {
  const fake = makeFakeSb({
    tables: { leads: [{ data: [leadRow(LEAD_A)] }] , email_configs: [{ data: [{ id: EMAIL_CFG }] }] },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx } = createCtx(fake, {
    body: { name: 'X', channel: 'email', lead_ids: [LEAD_A], subject: 'Assunto', body_text: 'Oi' },
  })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  const payload = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!.args.p_campaign as Record<string, unknown>
  assertEquals(payload.email_config_id, EMAIL_CFG)
  assertEquals(payload.whatsapp_instance_id, null)

  const fakeZero = makeFakeSb({ tables: { email_configs: [{ data: [] }] } })
  const { ctx: ctxZero } = createCtx(fakeZero, {
    body: { name: 'X', channel: 'email', lead_ids: [LEAD_A], subject: 'Assunto', body_text: 'Oi' },
  })
  assertEquals((await apiError(() => route('POST', '/campaigns').handler(ctxZero))).status, 400)
})

// ─── C1: id explícito de OUTRA org nunca entra no payload da RPC ─────────────

Deno.test('POST /campaigns (C1): whatsapp_instance_id explícito de outra org -> 404, NADA é criado', async () => {
  // A consulta de checagem de org (eq id + eq org_id) não acha nada -- id existe, mas é de outra org.
  const fake = makeFakeSb({ tables: { whatsapp_instances: [{ data: null }] } })
  const { ctx } = createCtx(fake, { body: waBody({ whatsapp_instance_id: OTHER_ORG_IID }) })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [404, 'not_found'])
  assertEquals(fake.rpcCalls.length, 0)
  const [call] = callsOn(fake, 'whatsapp_instances')
  assert(hasFilter(call, 'eq', 'id', OTHER_ORG_IID))
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
})

Deno.test('POST /campaigns (C1): email_config_id explícito de outra org -> 404, NADA é criado', async () => {
  const fake = makeFakeSb({ tables: { email_configs: [{ data: null }] } })
  const { ctx } = createCtx(fake, {
    body: { name: 'X', channel: 'email', lead_ids: [LEAD_A], subject: 'Assunto', body_text: 'Oi', email_config_id: EMAIL_CFG },
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [404, 'not_found'])
  assertEquals(fake.rpcCalls.length, 0)
})

Deno.test('POST /campaigns (C1): whatsapp_template_id explícito de outra org -> 404, NADA é criado (nem a instância chega a ser resolvida)', async () => {
  const fake = makeFakeSb({ tables: { whatsapp_templates: [{ data: null }] } })
  const { ctx } = createCtx(fake, { body: waBody({ whatsapp_instance_id: IID, whatsapp_template_id: TEMPLATE_ID }) })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [404, 'not_found'])
  assertEquals(fake.rpcCalls.length, 0)
  assertEquals(callsOn(fake, 'whatsapp_instances').length, 0)
})

// ─── C-A: migration 624 nunca grava o jsonb 'null' literal num campo nullable ─

Deno.test('migration 624 (C-A): toda extração p_campaign->\'campo\' usa NULLIF(..., \'null\'::jsonb) -- senão o jsonb \'null\' literal (nunca SQL NULL) viola o CHECK da coluna', async () => {
  const sql = await Deno.readTextFile(new URL('../../../../migrations/624_api_create_campaign.sql', import.meta.url))
  const code = sql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
  // `->` preserva o jsonb 'null' literal (diferente de `->>`, que já devolve SQL NULL pra json
  // null) -- toda extração assim tem que estar protegida, senão um payload com aquele campo
  // explicitamente null (o TS sempre manda isso pra e-mail/texto livre/sem bindings) vira 23514.
  const matches = [...code.matchAll(/p_campaign->'(\w+)'/g)]
  assert(matches.length > 0, 'nenhuma extração p_campaign->\'...\' encontrada -- o teste ficou obsoleto ou a RPC foi reescrita só com ->>?')
  for (const m of matches) {
    const field = m[1]
    const before = code.slice(Math.max(0, m.index! - 'NULLIF('.length), m.index!)
    const after = code.slice(m.index! + m[0].length, m.index! + m[0].length + 20)
    assert(before === 'NULLIF(', `p_campaign->'${field}' precedido por "${before}" (esperava "NULLIF(") -- campo jsonb desprotegido contra o 'null' literal (achado C-A)`)
    assert(/^\s*,\s*'null'::jsonb\)/.test(after), `p_campaign->'${field}': NULLIF não fecha com , 'null'::jsonb) -- texto seguinte: "${after}"`)
  }
})

// ─── resolveRecipientLeadIds / previewAtRiskRecipients ───────────────────────

Deno.test('resolveRecipientLeadIds: lead_ids direto, dedupe e minúsculas', async () => {
  const fake = makeFakeSb({ tables: { leads: [{ data: [leadRow(LEAD_A)] }] } })
  const { ctx } = makeTestContext({ fake })
  const result = await resolveRecipientLeadIds(ctx, { lead_ids: [LEAD_A.toUpperCase(), LEAD_A], channel: 'whatsapp' })
  assertEquals(result, [LEAD_A])
  const [call] = callsOn(fake, 'leads')
  // hasFilter compara args por ===; array literal novo nunca bate com a referência passada à chamada
  // real -- por isso o op 'in' é conferido por valor (assertEquals) em vez de hasFilter aqui.
  assertEquals(call.ops.find((o) => o.op === 'in')?.args, ['id', [LEAD_A]])
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  assert(hasFilter(call, 'is', 'lgpd_erased_at', null))
})

Deno.test('resolveRecipientLeadIds: lead inexistente/de outra org, oportunidade de Radar não aceita, descartado ou sem contato do canal é filtrado, sem lançar por id', async () => {
  const radarPendente = LEAD_B
  const descartado = 'ffff6666-6666-4666-8666-666666666666'
  const semTelefone = 'aaaa7777-7777-4777-8777-777777777777'
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [
        leadRow(LEAD_A),
        leadRow(radarPendente, { radar_status: 'pendente' }),
        leadRow(descartado, { status: 'descartado' }),
        leadRow(semTelefone, { phone: null }),
      ] }],
    },
  })
  const { ctx } = makeTestContext({ fake })
  // Um 5º id (GID) nem aparece na resposta (outra org/inexistente).
  const result = await resolveRecipientLeadIds(ctx, { lead_ids: [LEAD_A, radarPendente, descartado, semTelefone, GID], channel: 'whatsapp' })
  assertEquals(result, [LEAD_A])
})

Deno.test('resolveRecipientLeadIds: nem lead_ids nem group_id -> errors.invalid', async () => {
  const { ctx } = makeTestContext({ fake: makeFakeSb() })
  const err = await thrownApiError(() => resolveRecipientLeadIds(ctx, { channel: 'whatsapp' }))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
})

Deno.test('resolveRecipientLeadIds: lead_ids E group_id juntos -> errors.invalid', async () => {
  const { ctx } = makeTestContext({ fake: makeFakeSb() })
  const err = await thrownApiError(() => resolveRecipientLeadIds(ctx, { lead_ids: [LEAD_A], group_id: GID, channel: 'whatsapp' }))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
})

Deno.test('resolveRecipientLeadIds: group_id de outra org -> errors.notFound', async () => {
  const fake = makeFakeSb({ tables: { lead_groups: [{ data: null }] } })
  const { ctx } = makeTestContext({ fake })
  const err = await thrownApiError(() => resolveRecipientLeadIds(ctx, { group_id: GID, channel: 'whatsapp' }))
  assertEquals([err.status, err.code], [404, 'not_found'])
  const [call] = callsOn(fake, 'lead_groups')
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  assert(hasFilter(call, 'eq', 'id', GID))
})

Deno.test('resolveRecipientLeadIds: group_id existente mas sem membros -> errors.unprocessable', async () => {
  const fake = makeFakeSb({
    tables: { lead_groups: [{ data: { id: GID } }], lead_group_members: [{ data: [] }] },
  })
  const { ctx } = makeTestContext({ fake })
  const err = await thrownApiError(() => resolveRecipientLeadIds(ctx, { group_id: GID, channel: 'whatsapp' }))
  assertEquals([err.status, err.code], [422, 'unprocessable'])
})

Deno.test('resolveRecipientLeadIds: group_id resolve membros elegíveis (mesmo filtro de GET /groups/:id/members + I-A), paginado em lotes de 1', async () => {
  const fake = makeFakeSb({
    tables: {
      lead_groups: [{ data: { id: GID } }],
      lead_group_members: [{ data: [memberRow(LEAD_A), memberRow(LEAD_B)] }],
    },
  })
  const { ctx } = makeTestContext({ fake })
  const result = await resolveRecipientLeadIds(ctx, { group_id: GID, channel: 'whatsapp' })
  assertEquals([...result].sort(), [LEAD_A, LEAD_B].sort())
  const [call] = callsOn(fake, 'lead_group_members')
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  assert(hasFilter(call, 'eq', 'group_id', GID))
  assert(hasFilter(call, 'eq', 'leads.org_id', TEST_ORG))
  assert(hasFilter(call, 'is', 'leads.lgpd_erased_at', null))
  // I-B: paginado por .range() -- a 1ª página pede [0, GROUP_MEMBER_PAGE_SIZE-1].
  assert(hasFilter(call, 'range', 0, 999))
})

Deno.test('resolveRecipientLeadIds (I-B): group_id com mais de 1000 membros pagina além do teto do PostgREST (PGRST_DB_MAX_ROWS)', async () => {
  const page1 = Array.from({ length: 1000 }, (_, i) => memberRow(`pagina1-membro-${i}`))
  const page2 = [memberRow(LEAD_B)]
  const fake = makeFakeSb({
    tables: {
      lead_groups: [{ data: { id: GID } }],
      lead_group_members: [{ data: page1 }, { data: page2 }],
    },
  })
  const { ctx } = makeTestContext({ fake })
  const result = await resolveRecipientLeadIds(ctx, { group_id: GID, channel: 'whatsapp' })
  assertEquals(result.length, 1001)
  assert(result.includes(LEAD_B))
  const calls = callsOn(fake, 'lead_group_members')
  assertEquals(calls.length, 2, 'esperava 2 chamadas paginadas (1000 + 1 membros)')
  assert(hasFilter(calls[0], 'range', 0, 999))
  assert(hasFilter(calls[1], 'range', 1000, 1999))
})

Deno.test('previewAtRiskRecipients: devolve contagem total e lead_ids capados em 50', async () => {
  const many = Array.from({ length: 60 }, (_, i) => `lead-${i}`)
  const fake = makeFakeSb({ rpc: { get_at_risk_recipient_ids: { data: many } } })
  const { ctx } = makeTestContext({ fake })
  const result = await previewAtRiskRecipients(ctx, many, 'whatsapp')
  assertEquals(result.count, 60)
  assertEquals(result.lead_ids.length, 50)
  assertEquals(result.lead_ids, many.slice(0, 50))
  assertEquals(fake.rpcCalls[0], {
    name: 'get_at_risk_recipient_ids',
    args: { p_lead_ids: many, p_channel: 'whatsapp' },
  })
})

Deno.test('previewAtRiskRecipients: RPC sem dados -> count 0; erro da RPC -> nunca lança, devolve vazio', async () => {
  const empty = makeFakeSb({ rpc: { get_at_risk_recipient_ids: { data: null } } })
  const { ctx: ctxEmpty } = makeTestContext({ fake: empty })
  assertEquals(await previewAtRiskRecipients(ctxEmpty, [LEAD_A], 'email'), { count: 0, lead_ids: [] })

  const failing = makeFakeSb({ rpc: { get_at_risk_recipient_ids: { error: { message: 'db down' } } } })
  const { ctx: ctxFailing } = makeTestContext({ fake: failing })
  assertEquals(await previewAtRiskRecipients(ctxFailing, [LEAD_A], 'email'), { count: 0, lead_ids: [] })
})
