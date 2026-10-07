// Testes do webhook da Meta com BSUID (Tasks 10-12 do plano
// docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md).
//
// Mesmo handler REAL de index.ts e mesmo backend falso do golden por telefone
// (golden_harness.ts). Dois grupos:
//  1. PROVA DE NÃO-REGRESSÃO (regra de ouro do spec §2b): com o interruptor
//     BSUID_SUPPORT desligado -- ou ligado mas com payload SÓ de telefone -- a
//     sequência de chamadas é IDÊNTICA ao snapshot do caminho por telefone.
//     Telefone + BSUID com o interruptor ligado = o mesmo snapshot MAIS apenas
//     as adições previstas (colunas de contato na mensagem + vínculo no fim).
//  2. Comportamento NOVO (só com o interruptor ligado): mensagem só com BSUID
//     acha o lead pela tabela de identidades, "PARAR" descadastra, desconhecido
//     continua descartado (sem criar lead) e nada de BSUID/username/wamid vai
//     para o log.
//
// Como rodar (mesma linha do CI):
//   deno test --config supabase/functions/deno.json --no-check --allow-env \
//     --allow-read=supabase/functions supabase/functions/meta-whatsapp-webhook/golden_bsuid_path.test.ts

import { assert, assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import {
  BASE_TABLES, PHONE, assertGolden, fieldPayload, messagesPayload, readGolden, runWebhook, textMessage,
  type RecordedCall, type Scenario,
} from './golden_harness.ts'
import {
  BSUID, IDENTITIES, MESSAGES, PARENT_BSUID, SECRETS, USERNAME, WAMID,
  bsuidTest, find, noSecretIn, plain, runCapturingLogs, withFlags, withoutBsuidAdditions,
} from './bsuid_test_support.ts'


// ─── Payloads ───

const CONTACT_PHONE_AND_BSUID = {
  profile: { name: 'Lead Golden', username: USERNAME }, wa_id: PHONE, user_id: BSUID, parent_user_id: PARENT_BSUID,
}
const CONTACT_BSUID_ONLY = { profile: { name: 'Lead Golden', username: USERNAME }, user_id: BSUID, parent_user_id: PARENT_BSUID }

function phoneAndBsuidPayload(body = 'Olá, tenho interesse'): unknown {
  return messagesPayload({
    contacts: [CONTACT_PHONE_AND_BSUID],
    messages: [textMessage(body, { from_user_id: BSUID, from_parent_user_id: PARENT_BSUID })],
  })
}

function bsuidOnlyPayload(body: string): unknown {
  return messagesPayload({
    contacts: [CONTACT_BSUID_ONLY],
    messages: [{
      id: WAMID, timestamp: '1791396000', type: 'text', text: { body },
      from_user_id: BSUID, from_parent_user_id: PARENT_BSUID,
    }],
  })
}

const KNOWN_IDENTITY: Scenario = {
  tables: { ...BASE_TABLES, lead_whatsapp_identities: [{ lead_id: 'lead-1' }] },
}

// ─── 1. Não-regressão: o caminho por telefone fica exatamente como hoje ───

bsuidTest('interruptor DESLIGADO + payload com telefone e BSUID = snapshot de hoje, byte a byte', async () => {
  const expected = await readGolden('inbound_texto_lead_conhecido')
  await withFlags({}, async () => {
    const { status, calls } = await runWebhook(phoneAndBsuidPayload(), { tables: BASE_TABLES })
    assertEquals(status, 200)
    assertEquals(plain(calls), expected)
  })
})

bsuidTest('interruptor LIGADO + payload SÓ de telefone = snapshot de hoje, nenhuma chamada a mais', async () => {
  const expected = await readGolden('inbound_texto_lead_conhecido')
  await withFlags({ support: 'on' }, async () => {
    const { status, calls } = await runWebhook(
      messagesPayload({ contacts: [{ profile: { name: 'Lead Golden' }, wa_id: PHONE }], messages: [textMessage('Olá, tenho interesse')] }),
      { tables: BASE_TABLES },
    )
    assertEquals(status, 200)
    assertEquals(plain(calls), expected)
  })
})

bsuidTest('interruptor LIGADO + telefone e BSUID: snapshot de hoje + só as adições previstas (colunas de contato e vínculo no fim)', async () => {
  const expected = await readGolden('inbound_texto_lead_conhecido')
  await withFlags({ support: 'on' }, async () => {
    const { status, calls, logs } = await runCapturingLogs(phoneAndBsuidPayload(), { tables: BASE_TABLES })
    assertEquals(status, 200)

    // Tirando as adições previstas, é EXATAMENTE o caminho por telefone de hoje.
    assertEquals(plain(withoutBsuidAdditions(calls)), expected)

    // A mensagem ganha as colunas de contato; o telefone continua gravado.
    const saved = find(calls, 'POST', MESSAGES)!.body as Record<string, unknown>
    assertEquals(saved.phone, PHONE)
    assertEquals(saved.contact_bsuid, BSUID)
    assertEquals(saved.contact_parent_bsuid, PARENT_BSUID)

    // Vínculo: 1 leitura + 1 inserção, DEPOIS do trigger-processor e ANTES do "marcar como lida".
    const identityCalls = calls.filter(c => c.target.startsWith(IDENTITIES))
    assertEquals(identityCalls.map(c => c.method), ['GET', 'POST'])
    const idx = (pred: (c: RecordedCall) => boolean) => calls.findIndex(pred)
    const triggerIdx = idx(c => c.target.startsWith('/functions/v1/trigger-processor'))
    const linkIdx = idx(c => c.target.startsWith(IDENTITIES))
    const readIdx = idx(c => c.target.startsWith('/rest/v1/rpc/get_meta_token'))
    assert(triggerIdx >= 0 && linkIdx > triggerIdx, 'o vínculo roda depois de processar a mensagem')
    assert(readIdx > linkIdx, 'o vínculo roda antes do "marcar como lida"')

    const insert = identityCalls[1].body as Record<string, unknown>
    assertEquals(insert.org_id, 'org-1')
    assertEquals(insert.lead_id, 'lead-1')
    assertEquals(insert.bsuid, BSUID)
    assertEquals(insert.parent_bsuid, PARENT_BSUID)
    assertEquals(insert.username, USERNAME)
    assertEquals(insert.waba_id, 'WABA-1')
    assertEquals(insert.linked_via, 'inbound')

    noSecretIn(logs)
  })
})

bsuidTest('interruptor LIGADO + telefone e BSUID já vinculado e recente: nenhuma escrita de identidade', async () => {
  await withFlags({ support: 'on' }, async () => {
    const recent = new Date('2026-10-07T17:30:00.000Z').toISOString() // 30 min antes do instante fixo (18:00Z)
    const { calls } = await runWebhook(phoneAndBsuidPayload(), {
      tables: {
        ...BASE_TABLES,
        lead_whatsapp_identities: [{ id: 'idn-1', lead_id: 'lead-1', parent_bsuid: PARENT_BSUID, username: USERNAME, last_seen_at: recent }],
      },
    })
    const identityCalls = calls.filter(c => c.target.startsWith(IDENTITIES))
    assertEquals(identityCalls.map(c => c.method), ['GET'])
  })
})

// ─── 2. Mensagem SÓ com BSUID (sem `from`) ───

bsuidTest('BSUID-only de lead conhecido: segue o fluxo normal gravando contact_bsuid e SEM telefone', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { status, calls, logs } = await runCapturingLogs(bsuidOnlyPayload('Olá, tenho interesse'), KNOWN_IDENTITY)
    assertEquals(status, 200)

    // O lead foi achado pela identidade (e NÃO por telefone).
    assert(calls.some(c => c.target.startsWith(IDENTITIES) && c.method === 'GET'), 'consulta a tabela de identidades')
    assertEquals(calls.some(c => c.target.includes('phone_digits=')), false, 'sem telefone não há busca por telefone')

    const saved = find(calls, 'POST', MESSAGES)!.body as Record<string, unknown>
    assertEquals(saved.lead_id, 'lead-1')
    assertEquals(saved.contact_bsuid, BSUID)
    assertEquals(saved.contact_parent_bsuid, PARENT_BSUID)
    assertEquals('phone' in saved, false, 'a coluna phone nem é enviada (fica NULL)')

    // Histórico recente filtrado pelo BSUID, não por telefone.
    const history = calls.find(c => c.method === 'GET' && c.target.startsWith(MESSAGES) && c.target.includes('direction,body,sent_at'))!
    // Lead resolvido pela identidade => histórico por lead_id (pega TAMBÉM as mensagens
    // enviadas por telefone, que não têm contact_bsuid) -- achado MEDIUM da Task 30.
    assert(history.target.includes('lead_id=eq.lead-1'))
    assertEquals(history.target.includes('contact_bsuid=eq.'), false)
    assertEquals(history.target.includes('phone=eq.'), false)

    // A automação de "mensagem recebida" é disparada para o lead certo.
    const trigger = find(calls, 'POST', '/functions/v1/trigger-processor')!.body as Record<string, unknown>
    assertEquals(trigger.event, 'message_received')
    assertEquals(trigger.lead_id, 'lead-1')

    // Sem telefone achando o lead não há vínculo a gravar (a identidade já existe).
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES) && c.method !== 'GET'), false)
    noSecretIn(logs)
  })
})

bsuidTest('BSUID-only + "PARAR": descadastra o lead, grava a mensagem sem telefone, avisa a org e NÃO dispara automação', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls, logs } = await runCapturingLogs(bsuidOnlyPayload('PARAR'), KNOWN_IDENTITY)

    const patch = find(calls, 'PATCH', '/rest/v1/leads')!
    assertEquals((patch.body as Record<string, unknown>).unsubscribed_whatsapp, true)
    assertEquals((patch.body as Record<string, unknown>).unsubscribed_reason, 'opt_out')

    const saved = find(calls, 'POST', MESSAGES)!.body as Record<string, unknown>
    assertEquals(saved.lead_id, 'lead-1')
    assertEquals(saved.contact_bsuid, BSUID)
    assertEquals('phone' in saved, false)

    assert(find(calls, 'POST', '/rest/v1/notifications'), 'a org é avisada do descadastro')
    assertEquals(calls.some(c => c.target.startsWith('/functions/v1/trigger-processor')), false)
    noSecretIn(logs)
  })
})

bsuidTest('BSUID-only + pedido de parar em frase (detector): descadastra o lead', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls, logs } = await runCapturingLogs(bsuidOnlyPayload('Por favor me descadastra da lista'), KNOWN_IDENTITY)
    const patches = calls.filter(c => c.method === 'PATCH' && c.target.startsWith('/rest/v1/leads'))
    assert(patches.length > 0, 'o detector aplica o sinal ao lead achado pelo BSUID')
    assert(patches.some(p => (p.body as Record<string, unknown>).unsubscribed_whatsapp === true))
    noSecretIn(logs)
  })
})

bsuidTest('BSUID-only de contato DESCONHECIDO: descartado como sempre (nunca cria lead), com aviso sem PII', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { status, calls, logs } = await runCapturingLogs(bsuidOnlyPayload('Oi, quem é?'), { tables: { ...BASE_TABLES, lead_whatsapp_identities: [] } })
    assertEquals(status, 200)
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith(MESSAGES)), false, 'nada é gravado')
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith('/rest/v1/leads')), false, 'nunca cria lead')
    assertEquals(calls.some(c => c.target.startsWith('/functions/v1/trigger-processor')), false)
    assert(logs.some(l => l.includes('só com BSUID sem lead correspondente')), 'o descarte deixa de ser silencioso')
    noSecretIn(logs)
  })
})

bsuidTest('BSUID-only com o interruptor DESLIGADO: descartado e SEM nenhuma consulta de identidade', async () => {
  await withFlags({}, async () => {
    const { calls } = await runWebhook(bsuidOnlyPayload('PARAR'), KNOWN_IDENTITY)
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES)), false)
    assertEquals(calls.some(c => c.method === 'PATCH'), false)
  })
})

// ─── 3. Telefone que não acha lead, mas o BSUID acha (usuário trocou de número) ───

bsuidTest('telefone sem lead + BSUID conhecido: o lead é achado pela identidade e a mensagem grava o telefone novo', async () => {
  await withFlags({ support: 'on' }, async () => {
    const scenario: Scenario = {
      tables: { ...BASE_TABLES, lead_whatsapp_identities: [{ lead_id: 'lead-1' }] },
      // Só a busca POR TELEFONE (leads) volta vazia; a busca por id do lead segue achando.
      responders: [call => (call.target.startsWith('/rest/v1/leads') && call.target.includes('phone_digits=') ? [] : undefined)],
    }
    const { calls } = await runWebhook(phoneAndBsuidPayload(), scenario)

    const saved = find(calls, 'POST', MESSAGES)!.body as Record<string, unknown>
    assertEquals(saved.lead_id, 'lead-1')
    assertEquals(saved.phone, PHONE)
    assertEquals(saved.contact_bsuid, BSUID)
    // O telefone NÃO achou o lead, então não há vínculo oportunista a gravar.
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES) && c.method !== 'GET'), false)
    assert(find(calls, 'POST', '/functions/v1/trigger-processor'))
  })
})

bsuidTest('telefone sem lead + BSUID desconhecido: descartado como hoje (mesmo snapshot de lead desconhecido)', async () => {
  const expected = await readGolden('inbound_lead_desconhecido')
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(phoneAndBsuidPayload('Oi, quem é?'), {
      tables: { ...BASE_TABLES, leads: [], lead_whatsapp_identities: [] },
    })
    // Só a consulta extra à tabela de identidades; o resto é exatamente o descarte de hoje.
    assertEquals(
      plain(withoutBsuidAdditions(calls)).map(c => `${c.method} ${c.target}`),
      expected.map(c => `${c.method} ${c.target}`),
    )
  })
})

// ─── 4. Mensagem `system` (Task 13) ───
// Hoje (interruptor desligado) uma mensagem `system` cai no fluxo de inbound
// normal: grava uma linha vazia, pontua "respondeu" e dispara automação.
// O snapshot abaixo CONGELA esse comportamento -- a Task 13 só muda isso com o
// interruptor LIGADO; desligado, esta sequência tem de continuar idêntica.

const OLD_BSUID = 'US.99999999999999990001'

function systemPayload(over: { from?: string | null; type?: string } = {}): unknown {
  const from = over.from === undefined ? PHONE : over.from
  return messagesPayload({
    contacts: [{ profile: { name: 'Lead Golden' }, ...(from ? { wa_id: from } : {}), user_id: BSUID }],
    messages: [{
      ...(from ? { from } : {}),
      id: 'wamid.golden.sys1', timestamp: '1791396000', type: 'system',
      system: {
        body: `User Lead Golden changed from ${OLD_BSUID} to ${BSUID}`,
        ...(from ? { wa_id: from } : {}),
        user_id: BSUID, parent_user_id: PARENT_BSUID, type: over.type ?? 'user_changed_user_id',
      },
    }],
  })
}

bsuidTest('mensagem system com o interruptor DESLIGADO = comportamento de hoje (congelado)', async () => {
  await withFlags({}, async () => {
    const { status, calls } = await runWebhook(systemPayload(), { tables: BASE_TABLES })
    assertEquals(status, 200)
    await assertGolden('inbound_system_interruptor_desligado', calls)
  })
})

bsuidTest('mensagem system com o interruptor LIGADO: atualiza a identidade e NÃO é tratada como conversa', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { status, calls, logs } = await runCapturingLogs(systemPayload(), { tables: BASE_TABLES })
    assertEquals(status, 200)

    // Não é conversa: nada de mensagem gravada, pontuação, automação ou "marcar como lida".
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith(MESSAGES)), false)
    assertEquals(calls.some(c => c.target.includes('increment_lead_score')), false)
    assertEquals(calls.some(c => c.target.startsWith('/functions/v1/trigger-processor')), false)
    assertEquals(calls.some(c => c.target.includes('get_meta_token')), false)

    // Liga o BSUID novo ao lead achado pelo telefone...
    const insert = find(calls, 'POST', IDENTITIES)!.body as Record<string, unknown>
    assertEquals(insert.lead_id, 'lead-1')
    assertEquals(insert.bsuid, BSUID)
    assertEquals(insert.parent_bsuid, PARENT_BSUID)
    assertEquals(insert.linked_via, 'system_message')
    // ...e marca o antigo (lido do corpo) como substituído, escopado por org E lead.
    const supersede = find(calls, 'PATCH', IDENTITIES)!
    assert(typeof (supersede.body as Record<string, unknown>).superseded_at === 'string')
    for (const part of ['org_id=eq.org-1', 'lead_id=eq.lead-1', `bsuid=eq.${OLD_BSUID}`, 'superseded_at=is.null']) {
      assert(supersede.target.includes(part), `o filtro deve conter ${part}`)
    }
    for (const secret of [...SECRETS, OLD_BSUID, 'wamid.golden.sys1']) assertEquals(logs.join('\n').includes(secret), false, `o log não pode conter "${secret}"`)
  })
})

bsuidTest('mensagem system sem telefone: acha o lead pelo BSUID ANTIGO e liga o novo', async () => {
  await withFlags({ support: 'on' }, async () => {
    const scenario: Scenario = {
      tables: BASE_TABLES,
      responders: [call =>
        call.target.startsWith(IDENTITIES) && call.method === 'GET' && call.target.includes(`&bsuid=eq.${OLD_BSUID}`)
          ? [{ id: 'idn-old', lead_id: 'lead-1' }]
          : undefined],
    }
    const { calls } = await runWebhook(systemPayload({ from: null }), scenario)
    assertEquals(calls.some(c => c.target.includes('phone_digits=')), false, 'sem telefone não há busca por telefone')
    const insert = find(calls, 'POST', IDENTITIES)!.body as Record<string, unknown>
    assertEquals(insert.lead_id, 'lead-1')
    assertEquals(insert.bsuid, BSUID)
    assert(find(calls, 'PATCH', IDENTITIES), 'o BSUID antigo é marcado como substituído')
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith(MESSAGES)), false)
  })
})

bsuidTest('mensagem system de OUTRO tipo com o interruptor ligado: ignorada, nada é gravado', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(systemPayload({ type: 'user_changed_number' }), { tables: BASE_TABLES })
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES)), false)
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith(MESSAGES)), false)
    assertEquals(calls.some(c => c.target.startsWith('/functions/v1/trigger-processor')), false)
  })
})

bsuidTest('mensagem system de contato desconhecido: nunca cria lead', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(systemPayload(), { tables: { ...BASE_TABLES, leads: [] } })
    assertEquals(calls.some(c => c.method === 'POST' && (c.target.startsWith('/rest/v1/leads') || c.target.startsWith(IDENTITIES))), false)
  })
})

// ─── 5. Campo `user_id_update` (Task 14) ───

function userIdUpdatePayload(field = 'user_id_update'): unknown {
  return fieldPayload(field, {
    contacts: [{ profile: { name: 'Lead Golden' }, wa_id: PHONE }],
    user_id_update: [{
      wa_id: PHONE, detail: 'User id for Lead Golden has been updated.',
      user_id: { previous: OLD_BSUID, current: BSUID },
      parent_user_id: { previous: 'US.ENT.OLDPARENT00001', current: PARENT_BSUID },
      timestamp: '1791396000',
    }],
  })
}

bsuidTest('user_id_update com o interruptor DESLIGADO = trata como qualquer campo desconhecido (como hoje)', async () => {
  await withFlags({}, async () => {
    const real = await runWebhook(userIdUpdatePayload('user_id_update'), { tables: BASE_TABLES })
    const unknown = await runWebhook(userIdUpdatePayload('campo_desconhecido_qualquer'), { tables: BASE_TABLES })
    assertEquals(plain(real.calls), plain(unknown.calls))
    assertEquals(real.calls.some(c => c.target.startsWith(IDENTITIES)), false)
  })
})

bsuidTest('user_id_update com o interruptor LIGADO: liga o BSUID novo ao lead do BSUID anterior, sem rate limit nem mensagem', async () => {
  await withFlags({ support: 'on' }, async () => {
    const scenario: Scenario = {
      tables: BASE_TABLES,
      responders: [call =>
        call.target.startsWith(IDENTITIES) && call.method === 'GET' && call.target.includes(`&bsuid=eq.${OLD_BSUID}`)
          ? [{ id: 'idn-old', lead_id: 'lead-1' }]
          : undefined],
    }
    const { status, calls, logs } = await runCapturingLogs(userIdUpdatePayload(), scenario)
    assertEquals(status, 200)

    const insert = find(calls, 'POST', IDENTITIES)!.body as Record<string, unknown>
    assertEquals(insert.lead_id, 'lead-1')
    assertEquals(insert.bsuid, BSUID)
    assertEquals(insert.parent_bsuid, PARENT_BSUID)
    assertEquals(insert.linked_via, 'user_id_update')
    assertEquals(insert.waba_id, 'WABA-1')
    assert(find(calls, 'PATCH', IDENTITIES), 'o BSUID anterior é marcado como substituído')

    assertEquals(calls.some(c => c.target.includes('check_webhook_rate_limit')), false, 'interceptado antes do rate limit')
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith(MESSAGES)), false)
    assertEquals(calls.some(c => c.target.startsWith('/functions/v1/trigger-processor')), false)
    for (const secret of [BSUID, OLD_BSUID, PARENT_BSUID, PHONE]) assertEquals(logs.join(String.fromCharCode(10)).includes(secret), false, `o log não pode conter "${secret}"`)
  })
})

bsuidTest('user_id_update com o interruptor LIGADO e instância desconhecida: nada é gravado', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { status, calls } = await runWebhook(userIdUpdatePayload(), { tables: { ...BASE_TABLES, whatsapp_instances: [] } })
    assertEquals(status, 200)
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES)), false)
  })
})

// ─── 6. Captura de pares pelos status (Task 18) ───

function statusPayload(extra: Record<string, unknown> = {}, status = 'delivered'): unknown {
  return messagesPayload({
    statuses: [{ id: 'wamid.golden.out1', status, timestamp: '1791396000', recipient_id: PHONE, ...extra }],
  })
}
const WITH_PAIR = { recipient_user_id: BSUID, recipient_parent_user_id: PARENT_BSUID }

bsuidTest('status com os DOIS interruptores desligados e BSUID no payload = snapshot de hoje, byte a byte', async () => {
  const expected = await readGolden('status_entregue')
  await withFlags({}, async () => {
    const { calls } = await runWebhook(statusPayload(WITH_PAIR), { tables: BASE_TABLES })
    assertEquals(plain(calls), expected)
  })
})

bsuidTest('status com SUPPORT ligado e CAPTURE desligado = snapshot de hoje (captura é o interruptor próprio)', async () => {
  const expected = await readGolden('status_entregue')
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(statusPayload(WITH_PAIR), { tables: BASE_TABLES })
    assertEquals(plain(calls), expected)
  })
})

bsuidTest('status com CAPTURE ligado e SUPPORT desligado = snapshot de hoje (CAPTURE depende de SUPPORT)', async () => {
  const expected = await readGolden('status_entregue')
  await withFlags({ statuses: 'on' }, async () => {
    const { calls } = await runWebhook(statusPayload(WITH_PAIR), { tables: BASE_TABLES })
    assertEquals(plain(calls), expected)
  })
})

bsuidTest('status LIGADO sem BSUID no payload (ou sent) = snapshot de hoje, nenhuma chamada a mais', async () => {
  await withFlags({ support: 'on', statuses: 'on' }, async () => {
    assertEquals(plain((await runWebhook(statusPayload(), { tables: BASE_TABLES })).calls), await readGolden('status_entregue'))
    const sent = await runWebhook(statusPayload(WITH_PAIR, 'sent'), { tables: BASE_TABLES })
    assertEquals(sent.calls.some(c => c.target.startsWith(IDENTITIES)), false)
  })
})

bsuidTest('status LIGADO com par novo: o snapshot de hoje vem PRIMEIRO, depois só a captura (leitura em lote, telefone, vínculo)', async () => {
  const expected = await readGolden('status_entregue')
  await withFlags({ support: 'on', statuses: 'on' }, async () => {
    const { calls, logs } = await runCapturingLogs(statusPayload(WITH_PAIR), { tables: BASE_TABLES })
    assertEquals(plain(calls.slice(0, expected.length)), expected)
    const extras = calls.slice(expected.length)
    assertEquals(extras.map(c => `${c.method} ${c.target.split('?')[0]}`), [
      `GET ${IDENTITIES}`, 'GET /rest/v1/leads', `GET ${IDENTITIES}`, `POST ${IDENTITIES}`,
    ])
    const insert = extras[3].body as Record<string, unknown>
    assertEquals(insert.lead_id, 'lead-1')
    assertEquals(insert.bsuid, BSUID)
    assertEquals(insert.parent_bsuid, PARENT_BSUID)
    assertEquals(insert.linked_via, 'status')
    assertEquals(insert.waba_id, 'WABA-1')
    noSecretIn(logs)
  })
})

bsuidTest('status LIGADO com par já conhecido: só 1 leitura em lote (nenhuma busca por telefone nem escrita)', async () => {
  const expected = await readGolden('status_entregue')
  await withFlags({ support: 'on', statuses: 'on' }, async () => {
    const { calls } = await runWebhook(statusPayload(WITH_PAIR), {
      tables: BASE_TABLES,
      responders: [call => (call.target.startsWith(IDENTITIES) && call.method === 'GET' ? [{ bsuid: BSUID }] : undefined)],
    })
    assertEquals(plain(calls.slice(0, expected.length)), expected)
    assertEquals(calls.slice(expected.length).map(c => `${c.method} ${c.target.split('?')[0]}`), [`GET ${IDENTITIES}`])
  })
})

// ─── 7. Correções da revisão independente (Task 30) ───

bsuidTest('histórico de 72h: telefone que NÃO achou o lead mas o BSUID achou => filtra por lead_id (não pelo telefone novo)', async () => {
  await withFlags({ support: 'on' }, async () => {
    const scenario: Scenario = {
      tables: { ...BASE_TABLES, lead_whatsapp_identities: [{ lead_id: 'lead-1' }] },
      responders: [call => (call.target.startsWith('/rest/v1/leads') && call.target.includes('phone_digits=') ? [] : undefined)],
    }
    const { calls } = await runWebhook(phoneAndBsuidPayload(), scenario)
    const history = calls.find(c => c.method === 'GET' && c.target.startsWith(MESSAGES) && c.target.includes('direction,body,sent_at'))!
    assert(history.target.includes('lead_id=eq.lead-1'))
    assertEquals(history.target.includes('phone=eq.'), false)
  })
})

bsuidTest('histórico de 72h: telefone que ACHOU o lead continua filtrando por phone (byte a byte como hoje, com ou sem BSUID)', async () => {
  for (const flags of [{}, { support: 'on' as const }]) {
    await withFlags(flags, async () => {
      const { calls } = await runWebhook(phoneAndBsuidPayload(), { tables: BASE_TABLES })
      const history = calls.find(c => c.method === 'GET' && c.target.startsWith(MESSAGES) && c.target.includes('direction,body,sent_at'))!
      assert(history.target.includes(`phone=eq.${PHONE}`))
      assertEquals(history.target.includes('lead_id=eq.'), false)
    })
  }
})

const LONG_BSUID = 'US.' + 'x'.repeat(200)

function bsuidOnlyPayloadWith(msg: Record<string, unknown>): unknown {
  return messagesPayload({
    contacts: [CONTACT_BSUID_ONLY],
    messages: [{ id: WAMID, timestamp: '1791396000', type: 'text', text: { body: 'Olá' }, ...msg }],
  })
}

bsuidTest('só o BSUID PAI, sem telefone nem from_user_id: descartado com aviso (o CHECK da 602 exige phone OU contact_bsuid) -- nada gravado', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { status, calls, logs } = await runCapturingLogs(bsuidOnlyPayloadWith({ from_parent_user_id: PARENT_BSUID }), KNOWN_IDENTITY)
    assertEquals(status, 200)
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith(MESSAGES)), false)
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES)), false)
    assert(logs.some(l => l.includes('mensagem sem telefone (from ausente) descartada')))
    noSecretIn(logs)
  })
})

bsuidTest('BSUID implausível (200 caracteres) COM telefone: a mensagem É gravada normalmente, só sem as colunas de BSUID (nunca perde a mensagem por causa do identificador)', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(
      messagesPayload({ contacts: [{ profile: { name: 'Lead Golden' }, wa_id: PHONE }], messages: [textMessage('Olá, tenho interesse', { from_user_id: LONG_BSUID, from_parent_user_id: LONG_BSUID })] }),
      { tables: BASE_TABLES },
    )
    const saved = find(calls, 'POST', MESSAGES)!.body as Record<string, unknown>
    assertEquals(saved.phone, PHONE)
    assertEquals('contact_bsuid' in saved, false)
    assertEquals('contact_parent_bsuid' in saved, false)
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES)), false)
    assert(find(calls, 'POST', '/functions/v1/trigger-processor'), 'a automação continua')
  })
})

bsuidTest('BSUID implausível SEM telefone: descartado com aviso, nada gravado', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(bsuidOnlyPayloadWith({ from_user_id: LONG_BSUID }), KNOWN_IDENTITY)
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith(MESSAGES)), false)
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES)), false)
  })
})

// "PARAR" de quem NÃO conseguimos identificar (sem telefone e par ainda não capturado): hoje some em silêncio e o
// lead continua contactável por telefone -- agora a org é AVISADA, sem nenhum dado pessoal na notificação.
const NO_IDENTITY: Scenario = { tables: { ...BASE_TABLES, lead_whatsapp_identities: [] } }

bsuidTest('"PARAR" de contato só-BSUID NÃO identificado: avisa a org por notificação (sem BSUID/username/wamid) e não grava mensagem nem cria lead', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls, logs } = await runCapturingLogs(bsuidOnlyPayload('PARAR'), NO_IDENTITY)
    const notification = find(calls, 'POST', '/rest/v1/notifications')!
    assert(notification, 'a org precisa ser avisada')
    const body = notification.body as Record<string, unknown>
    assertEquals(body.org_id, 'org-1')
    assertEquals(body.category, 'leads')
    const text = JSON.stringify(body)
    for (const secret of SECRETS) assertEquals(text.includes(secret), false, `a notificação não pode conter "${secret}"`)
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith(MESSAGES)), false)
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith('/rest/v1/leads')), false)
    noSecretIn(logs)
  })
})

bsuidTest('pedido de parar em frase, de contato só-BSUID NÃO identificado: também avisa a org', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(bsuidOnlyPayload('Por favor me descadastra da lista'), NO_IDENTITY)
    assert(find(calls, 'POST', '/rest/v1/notifications'))
  })
})

bsuidTest('texto comum (ou só PAUSA) de contato só-BSUID NÃO identificado: nenhuma notificação, descartado como antes', async () => {
  await withFlags({ support: 'on' }, async () => {
    for (const text of ['Oi, quem é?', 'cancela minha reunião amanhã']) {
      const { calls } = await runWebhook(bsuidOnlyPayload(text), NO_IDENTITY)
      assertEquals(calls.some(c => c.target.startsWith('/rest/v1/notifications')), false, text)
    }
  })
})

bsuidTest('"PARAR" só-BSUID com o interruptor DESLIGADO: sem notificação (comportamento de hoje)', async () => {
  await withFlags({}, async () => {
    const { calls } = await runWebhook(bsuidOnlyPayload('PARAR'), NO_IDENTITY)
    assertEquals(calls.some(c => c.target.startsWith('/rest/v1/notifications')), false)
  })
})

bsuidTest('mensagem estruturada (clique de botão) só-BSUID não identificada: nenhuma notificação', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(
      messagesPayload({
        contacts: [CONTACT_BSUID_ONLY],
        messages: [{ id: WAMID, timestamp: '1791396000', type: 'interactive', from_user_id: BSUID, interactive: { type: 'button_reply', button_reply: { id: 'btn-1', title: 'Parar' } } }],
      }), NO_IDENTITY)
    assertEquals(calls.some(c => c.target.startsWith('/rest/v1/notifications')), false)
  })
})
