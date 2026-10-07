// Coexistência com BSUID: echo, contatos sincronizados e histórico (Tasks 15-17
// do plano docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md).
//
// Mesma estratégia de golden_bsuid_path.test.ts, agora para os 3 campos de
// coexistência:
//  - interruptor DESLIGADO (mesmo com BSUID no payload) = snapshot de hoje, byte a byte;
//  - interruptor LIGADO e payload SÓ de telefone = o mesmo snapshot, nenhuma chamada a mais;
//  - LIGADO com telefone + BSUID = snapshot + SÓ as adições previstas (colunas de
//    contato na mensagem e o vínculo BSUID <-> lead);
//  - LIGADO só com BSUID = lead achado pela tabela de identidades, sem telefone.
//
// Como rodar (mesma linha do CI):
//   deno test --config supabase/functions/deno.json --no-check --allow-env \
//     --allow-read=supabase/functions supabase/functions/meta-whatsapp-webhook/golden_bsuid_coexistence.test.ts

import { assert, assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { BASE_TABLES, PHONE, fieldPayload, readGolden, runWebhook, type Scenario } from './golden_harness.ts'
import {
  BSUID, IDENTITIES, MESSAGES, PARENT_BSUID, USERNAME,
  bsuidTest, find, noSecretIn, plain, runCapturingLogs, withFlags, withoutBsuidAdditions,
} from './bsuid_test_support.ts'

const KNOWN_BY_BSUID: Scenario['responders'] = [call =>
  call.target.startsWith(IDENTITIES) && call.method === 'GET' ? [{ lead_id: 'lead-1' }] : undefined]

// ─── echo (smb_message_echoes, formato `messages` que o handler lê hoje) ───

const ECHO_BASE = { from: '15550001111', id: 'wamid.golden.echo2', timestamp: '1791396000', type: 'text', text: { body: 'Resposta pelo app' } }

function echoPayload(extra: Record<string, unknown>, withPhone = true): unknown {
  return fieldPayload('smb_message_echoes', { messages: [{ ...ECHO_BASE, ...(withPhone ? { to: PHONE } : {}), ...extra }] })
}

bsuidTest('echo com o interruptor DESLIGADO e BSUID no payload = snapshot de hoje, byte a byte', async () => {
  const expected = await readGolden('coexistencia_echo_formato_messages')
  await withFlags({}, async () => {
    const { calls } = await runWebhook(echoPayload({ to_user_id: BSUID, to_parent_user_id: PARENT_BSUID }), { tables: BASE_TABLES })
    assertEquals(plain(calls), expected)
  })
})

bsuidTest('echo com o interruptor LIGADO e SÓ telefone = snapshot de hoje, nenhuma chamada a mais', async () => {
  const expected = await readGolden('coexistencia_echo_formato_messages')
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(echoPayload({}), { tables: BASE_TABLES })
    assertEquals(plain(calls), expected)
  })
})

bsuidTest('echo LIGADO com telefone e BSUID: snapshot de hoje + colunas de contato + vínculo (via coexistence)', async () => {
  const expected = await readGolden('coexistencia_echo_formato_messages')
  await withFlags({ support: 'on' }, async () => {
    const { calls, logs } = await runCapturingLogs(echoPayload({ to_user_id: BSUID, to_parent_user_id: PARENT_BSUID }), { tables: BASE_TABLES })
    assertEquals(plain(withoutBsuidAdditions(calls)), expected)

    const saved = find(calls, 'POST', MESSAGES)!.body as Record<string, unknown>
    assertEquals(saved.phone, PHONE)
    assertEquals(saved.contact_bsuid, BSUID)
    assertEquals(saved.contact_parent_bsuid, PARENT_BSUID)

    const insert = find(calls, 'POST', IDENTITIES)!.body as Record<string, unknown>
    assertEquals(insert.lead_id, 'lead-1')
    assertEquals(insert.bsuid, BSUID)
    assertEquals(insert.waba_id, 'WABA-1')
    assertEquals(insert.linked_via, 'coexistence')
    noSecretIn(logs)
  })
})

bsuidTest('echo LIGADO só com BSUID (sem `to`): acha o lead pela identidade e grava a mensagem sem telefone', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls, logs } = await runCapturingLogs(
      echoPayload({ to_user_id: BSUID, to_parent_user_id: PARENT_BSUID }, false), { tables: BASE_TABLES, responders: KNOWN_BY_BSUID })
    assertEquals(calls.some(c => c.target.includes('phone_digits=')), false)
    const saved = find(calls, 'POST', MESSAGES)!.body as Record<string, unknown>
    assertEquals(saved.lead_id, 'lead-1')
    assertEquals(saved.direction, 'outbound')
    assertEquals(saved.contact_bsuid, BSUID)
    assertEquals('phone' in saved, false)
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES) && c.method !== 'GET'), false)
    noSecretIn(logs)
  })
})

bsuidTest('echo só com BSUID e interruptor DESLIGADO: descartado como hoje, sem consulta de identidade', async () => {
  await withFlags({}, async () => {
    const { calls } = await runWebhook(echoPayload({ to_user_id: BSUID }, false), { tables: BASE_TABLES, responders: KNOWN_BY_BSUID })
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES)), false)
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith(MESSAGES)), false)
  })
})

// ─── contatos sincronizados (smb_app_state_sync) ───

function contactSyncPayload(contact: Record<string, unknown>): unknown {
  return fieldPayload('smb_app_state_sync', {
    state_sync: [{ type: 'contact', contact: { full_name: 'Lead Golden', first_name: 'Lead', ...contact }, action: 'add', metadata: { timestamp: '1791396000' } }],
  })
}

bsuidTest('contatos com o interruptor DESLIGADO e BSUID no payload = snapshot de hoje, byte a byte', async () => {
  const expected = await readGolden('coexistencia_contatos_sincronizados')
  await withFlags({}, async () => {
    const { calls } = await runWebhook(
      contactSyncPayload({ phone_number: PHONE, user_id: BSUID, parent_user_id: PARENT_BSUID, username: USERNAME }), { tables: BASE_TABLES })
    assertEquals(plain(calls), expected)
  })
})

bsuidTest('contatos LIGADO e SÓ telefone = snapshot de hoje, nenhuma chamada a mais', async () => {
  const expected = await readGolden('coexistencia_contatos_sincronizados')
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(contactSyncPayload({ phone_number: PHONE }), { tables: BASE_TABLES })
    assertEquals(plain(calls), expected)
  })
})

bsuidTest('contatos LIGADO com telefone e BSUID: snapshot de hoje + vínculo (via contacts) com username', async () => {
  const expected = await readGolden('coexistencia_contatos_sincronizados')
  await withFlags({ support: 'on' }, async () => {
    const { calls, logs } = await runCapturingLogs(
      contactSyncPayload({ phone_number: PHONE, user_id: BSUID, parent_user_id: PARENT_BSUID, username: USERNAME }), { tables: BASE_TABLES })
    assertEquals(plain(withoutBsuidAdditions(calls)), expected)
    const insert = find(calls, 'POST', IDENTITIES)!.body as Record<string, unknown>
    assertEquals(insert.lead_id, 'lead-1')
    assertEquals(insert.bsuid, BSUID)
    assertEquals(insert.parent_bsuid, PARENT_BSUID)
    assertEquals(insert.username, USERNAME)
    assertEquals(insert.linked_via, 'contacts')
    noSecretIn(logs)
  })
})

bsuidTest('contatos LIGADO: contato só com BSUID (sem telefone) segue pulado e nada é gravado', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls, logs } = await runCapturingLogs(contactSyncPayload({ user_id: BSUID, username: USERNAME }), { tables: BASE_TABLES })
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES)), false)
    assertEquals(calls.some(c => c.target.startsWith('/rest/v1/whatsapp_synced_contacts')), false)
    noSecretIn(logs)
  })
})

bsuidTest('contatos LIGADO: telefone que NÃO acha lead não grava vínculo (nunca cria lead)', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(contactSyncPayload({ phone_number: PHONE, user_id: BSUID }), { tables: { ...BASE_TABLES, leads: [] } })
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES)), false)
  })
})

// ─── histórico (history) ───

const HISTORY_MSG = {
  from: PHONE, to: '15550001111', id: 'wamid.golden.h1', timestamp: '1791396000', type: 'text',
  text: { body: 'Mensagem antiga' }, history_context: { status: 'READ' },
}

function historyPayload(thread: Record<string, unknown>): unknown {
  return fieldPayload('history', { history: [{ metadata: { phase: 0, chunk_order: 1, progress: 50 }, threads: [thread] }] })
}

bsuidTest('histórico com o interruptor DESLIGADO e BSUID no payload = snapshot de hoje, byte a byte', async () => {
  const expected = await readGolden('coexistencia_historico')
  await withFlags({}, async () => {
    const { calls } = await runWebhook(
      historyPayload({
        id: PHONE, context: { wa_id: PHONE, user_id: BSUID, parent_user_id: PARENT_BSUID, username: USERNAME },
        messages: [{ ...HISTORY_MSG, from_user_id: BSUID }],
      }),
      { tables: BASE_TABLES })
    assertEquals(plain(calls), expected)
  })
})

bsuidTest('histórico LIGADO e SÓ telefone = snapshot de hoje, nenhuma chamada a mais', async () => {
  const expected = await readGolden('coexistencia_historico')
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(historyPayload({ id: PHONE, messages: [HISTORY_MSG] }), { tables: BASE_TABLES })
    assertEquals(plain(calls), expected)
  })
})

bsuidTest('histórico LIGADO com telefone e BSUID: snapshot de hoje + colunas de contato + 1 vínculo por conversa', async () => {
  const expected = await readGolden('coexistencia_historico')
  await withFlags({ support: 'on' }, async () => {
    // Uma mensagem: tirando as adições previstas, é exatamente a sequência de hoje.
    const single = await runWebhook(
      historyPayload({ id: PHONE, context: { wa_id: PHONE, user_id: BSUID }, messages: [HISTORY_MSG] }), { tables: BASE_TABLES })
    assertEquals(plain(withoutBsuidAdditions(single.calls)), expected)

    // Duas mensagens na mesma conversa: as duas ganham as colunas, mas o vínculo é UM só.
    const { calls, logs } = await runCapturingLogs(
      historyPayload({
        id: PHONE, context: { wa_id: PHONE, user_id: BSUID, parent_user_id: PARENT_BSUID, username: USERNAME },
        messages: [HISTORY_MSG, { ...HISTORY_MSG, id: 'wamid.golden.h2' }],
      }),
      { tables: BASE_TABLES })
    const inserts = calls.filter(c => c.method === 'POST' && c.target.startsWith(MESSAGES))
    assertEquals(inserts.length, 2)
    for (const m of inserts) {
      assertEquals((m.body as Record<string, unknown>).phone, PHONE)
      assertEquals((m.body as Record<string, unknown>).contact_bsuid, BSUID)
    }
    const linkCalls = calls.filter(c => c.target.startsWith(IDENTITIES))
    assertEquals(linkCalls.map(c => c.method), ['GET', 'POST'], 'um único vínculo por conversa')
    const insert = linkCalls[1].body as Record<string, unknown>
    assertEquals(insert.bsuid, BSUID)
    assertEquals(insert.username, USERNAME)
    assertEquals(insert.linked_via, 'coexistence')
    noSecretIn(logs)
  })
})

bsuidTest('histórico LIGADO: conversa sem `id` (só context.user_id) acha o lead pela identidade e grava sem telefone', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(
      historyPayload({
        context: { user_id: BSUID, parent_user_id: PARENT_BSUID },
        messages: [{ id: 'wamid.golden.h3', timestamp: '1791396000', type: 'text', text: { body: 'Oi' }, from_user_id: BSUID, history_context: { status: 'READ' } }],
      }),
      { tables: BASE_TABLES, responders: KNOWN_BY_BSUID })
    const saved = find(calls, 'POST', MESSAGES)!.body as Record<string, unknown>
    assertEquals(saved.lead_id, 'lead-1')
    assertEquals(saved.direction, 'inbound')
    assertEquals(saved.contact_bsuid, BSUID)
    assertEquals(saved.contact_parent_bsuid, PARENT_BSUID)
    assertEquals('phone' in saved, false)
    assertEquals(calls.some(c => c.target.includes('phone_digits=')), false)
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES) && c.method !== 'GET'), false)
  })
})

bsuidTest('histórico LIGADO: `id` no formato de BSUID é tratado como BSUID, nunca como telefone', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(
      historyPayload({
        id: BSUID,
        messages: [{ id: 'wamid.golden.h4', from_user_id: BSUID, timestamp: '1791396000', type: 'text', text: { body: 'Oi' }, history_context: { status: 'READ' } }],
      }),
      { tables: BASE_TABLES, responders: KNOWN_BY_BSUID })
    assertEquals(calls.some(c => c.target.includes('phone_digits=')), false)
    const saved = find(calls, 'POST', MESSAGES)!.body as Record<string, unknown>
    assertEquals(saved.contact_bsuid, BSUID)
    assertEquals('phone' in saved, false)
  })
})

bsuidTest('histórico LIGADO: conversa de desconhecido (sem lead por telefone nem por BSUID) é descartada como hoje', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(
      historyPayload({ id: PHONE, context: { user_id: BSUID }, messages: [HISTORY_MSG] }),
      { tables: { ...BASE_TABLES, leads: [], lead_whatsapp_identities: [] } })
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith(MESSAGES)), false)
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith(IDENTITIES)), false)
  })
})

// ─── Correções da revisão independente (Task 30) ───

const LONG_BSUID = 'US.' + 'x'.repeat(200)
const SYNC_LOG = '/rest/v1/whatsapp_history_sync_log'

bsuidTest('echo LIGADO só com o BSUID PAI (sem `to` nem `to_user_id`): descartado (o CHECK da 602 exigiria phone OU contact_bsuid) -- nada gravado', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(echoPayload({ to_parent_user_id: PARENT_BSUID }, false), { tables: BASE_TABLES, responders: KNOWN_BY_BSUID })
    assertEquals(calls.some(c => c.method === 'POST' && c.target.startsWith(MESSAGES)), false)
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES)), false)
  })
})

bsuidTest('echo LIGADO com telefone e BSUID IMPLAUSÍVEL: a mensagem É gravada, sem as colunas de BSUID e sem vínculo', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(echoPayload({ to_user_id: LONG_BSUID, to_parent_user_id: LONG_BSUID }), { tables: BASE_TABLES })
    const saved = find(calls, 'POST', MESSAGES)!.body as Record<string, unknown>
    assertEquals(saved.phone, PHONE)
    assertEquals('contact_bsuid' in saved, false)
    assertEquals('contact_parent_bsuid' in saved, false)
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES)), false)
  })
})

bsuidTest('contatos LIGADO: o vínculo BSUID é gravado DEPOIS do `completed` do log de sync (nunca atrasa a conclusão)', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(contactSyncPayload({ phone_number: PHONE, user_id: BSUID }), { tables: BASE_TABLES })
    const completedIdx = calls.findIndex(c => c.method === 'PATCH' && c.target.startsWith(SYNC_LOG))
    const linkIdx = calls.findIndex(c => c.method === 'POST' && c.target.startsWith(IDENTITIES))
    assert(completedIdx >= 0 && linkIdx >= 0, 'os dois acontecem')
    assert(completedIdx < linkIdx, `o completed (${completedIdx}) vem antes do vínculo (${linkIdx})`)
  })
})

bsuidTest('contatos LIGADO com BSUID implausível: nenhum vínculo (o contato segue gravado como sempre)', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(contactSyncPayload({ phone_number: PHONE, user_id: LONG_BSUID }), { tables: BASE_TABLES })
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES)), false)
    assert(calls.some(c => c.method === 'POST' && c.target.startsWith('/rest/v1/whatsapp_synced_contacts')))
  })
})

bsuidTest('histórico LIGADO: o vínculo BSUID é gravado DEPOIS do progresso do sync (nunca atrasa o `completed`)', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(
      historyPayload({ id: PHONE, context: { wa_id: PHONE, user_id: BSUID }, messages: [HISTORY_MSG] }), { tables: BASE_TABLES })
    const progressIdx = calls.findIndex(c => c.method === 'POST' && c.target.startsWith(SYNC_LOG))
    const linkIdx = calls.findIndex(c => c.method === 'POST' && c.target.startsWith(IDENTITIES))
    assert(progressIdx >= 0 && linkIdx >= 0, 'os dois acontecem')
    assert(progressIdx < linkIdx, `o progresso (${progressIdx}) vem antes do vínculo (${linkIdx})`)
  })
})

bsuidTest('histórico LIGADO com BSUID implausível: a mensagem É gravada (por telefone), sem colunas de BSUID nem vínculo', async () => {
  await withFlags({ support: 'on' }, async () => {
    const { calls } = await runWebhook(
      historyPayload({ id: PHONE, context: { user_id: LONG_BSUID, parent_user_id: LONG_BSUID }, messages: [HISTORY_MSG] }), { tables: BASE_TABLES })
    const saved = find(calls, 'POST', MESSAGES)!.body as Record<string, unknown>
    assertEquals(saved.phone, PHONE)
    assertEquals('contact_bsuid' in saved, false)
    assertEquals(calls.some(c => c.target.startsWith(IDENTITIES)), false)
  })
})
