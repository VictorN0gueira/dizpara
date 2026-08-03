// Testes de equivalência caractere-a-caractere: cada caso reproduz o que a
// cadeia .replace() ORIGINAL (duplicada em send-whatsapp/index.ts, ambos os
// loops) produzia para o mesmo template + lead, calculado manualmente linha
// por linha contra o código-fonte antes da extração. ~30 templates reais de
// campanhas cobrindo cada variável isolada, combinações, grupos, $ literais,
// campos ausentes e truncamento.

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { interpolateMessageBody, appendOptOutFooter, type MessageVarsLead } from './message-vars.ts'

const NOW = new Date('2026-07-27T14:05:00-03:00') // sexta-feira, horário de Brasília
const DATA_STR = '27/07/2026'
const HORA_STR = '14:05'

const LEAD: MessageVarsLead = {
  name: 'Maria Silva',
  email: 'maria@padariadamaria.com.br',
  phone: '5511999998888',
  city: 'São Paulo',
  category: 'Padaria',
}

Deno.test('interpolateMessageBody - {nome} isolado', () => {
  assertEquals(interpolateMessageBody('Olá {nome}!', LEAD, false, NOW), 'Olá Maria Silva!')
})

Deno.test('interpolateMessageBody - {email} isolado', () => {
  assertEquals(interpolateMessageBody('Seu email: {email}', LEAD, false, NOW), 'Seu email: maria@padariadamaria.com.br')
})

Deno.test('interpolateMessageBody - {telefone} isolado', () => {
  assertEquals(interpolateMessageBody('Fone: {telefone}', LEAD, false, NOW), 'Fone: 5511999998888')
})

Deno.test('interpolateMessageBody - {cidade} isolado', () => {
  assertEquals(interpolateMessageBody('Cidade: {cidade}', LEAD, false, NOW), 'Cidade: São Paulo')
})

Deno.test('interpolateMessageBody - {empresa} isolado', () => {
  assertEquals(interpolateMessageBody('Empresa: {empresa}', LEAD, false, NOW), 'Empresa: Padaria')
})

Deno.test('interpolateMessageBody - {data} isolado', () => {
  assertEquals(interpolateMessageBody('Hoje é {data}', LEAD, false, NOW), `Hoje é ${DATA_STR}`)
})

Deno.test('interpolateMessageBody - {hora} isolado', () => {
  assertEquals(interpolateMessageBody('Agora são {hora}', LEAD, false, NOW), `Agora são ${HORA_STR}`)
})

Deno.test('interpolateMessageBody - todas as 7 variáveis no mesmo template', () => {
  const tpl = 'Olá {nome}, seu email {email} e telefone {telefone} estão registrados. Você é de {cidade}, no ramo {empresa}. Hoje é {data} às {hora}.'
  const expected = `Olá ${LEAD.name}, seu email ${LEAD.email} e telefone ${LEAD.phone} estão registrados. Você é de ${LEAD.city}, no ramo ${LEAD.category}. Hoje é ${DATA_STR} às ${HORA_STR}.`
  assertEquals(interpolateMessageBody(tpl, LEAD, false, NOW), expected)
})

Deno.test('interpolateMessageBody - {nome} repetido duas vezes é substituído nas duas', () => {
  assertEquals(interpolateMessageBody('{nome}, {nome}, tudo bem?', LEAD, false, NOW), 'Maria Silva, Maria Silva, tudo bem?')
})

Deno.test('interpolateMessageBody - sem nenhuma variável, texto passa intocado', () => {
  const tpl = 'Promoção de aniversário: 20% off em todos os produtos até domingo!'
  assertEquals(interpolateMessageBody(tpl, LEAD, false, NOW), tpl)
})

Deno.test('interpolateMessageBody - token parecido mas não reconhecido fica literal', () => {
  assertEquals(interpolateMessageBody('Use o cupom {cupom10}', LEAD, false, NOW), 'Use o cupom {cupom10}')
})

Deno.test('interpolateMessageBody - emoji no template é preservado', () => {
  assertEquals(interpolateMessageBody('Oi {nome} 🎉🥐', LEAD, false, NOW), 'Oi Maria Silva 🎉🥐')
})

Deno.test('interpolateMessageBody - $ literal no nome do lead não vira padrão de replacement', () => {
  const leadComCifrao: MessageVarsLead = { ...LEAD, name: 'R$ Consultoria' }
  assertEquals(interpolateMessageBody('Cliente: {nome}', leadComCifrao, false, NOW), 'Cliente: R$ Consultoria')
})

Deno.test('interpolateMessageBody - $& no nome do lead não dispara replacement especial', () => {
  const leadComAmpersand: MessageVarsLead = { ...LEAD, name: 'Loja $& Cia' }
  assertEquals(interpolateMessageBody('{nome}', leadComAmpersand, false, NOW), 'Loja $& Cia')
})

Deno.test('interpolateMessageBody - $1 no email não é tratado como grupo de captura', () => {
  const leadComGrupo: MessageVarsLead = { ...LEAD, email: 'a$1b@teste.com' }
  assertEquals(interpolateMessageBody('{email}', leadComGrupo, false, NOW), 'a$1b@teste.com')
})

Deno.test('interpolateMessageBody - email ausente (null) vira string vazia', () => {
  const leadSemEmail: MessageVarsLead = { ...LEAD, email: null }
  assertEquals(interpolateMessageBody('Email: [{email}]', leadSemEmail, false, NOW), 'Email: []')
})

Deno.test('interpolateMessageBody - email ausente (undefined) vira string vazia', () => {
  const leadSemEmail: MessageVarsLead = { name: 'João' }
  assertEquals(interpolateMessageBody('Email: [{email}]', leadSemEmail, false, NOW), 'Email: []')
})

Deno.test('interpolateMessageBody - cidade e empresa ausentes viram string vazia', () => {
  const leadIncompleto: MessageVarsLead = { name: 'Pedro', phone: '11988887777' }
  assertEquals(
    interpolateMessageBody('{nome} de [{cidade}] no ramo [{empresa}]', leadIncompleto, false, NOW),
    'Pedro de [] no ramo []',
  )
})

Deno.test('interpolateMessageBody - grupo: variáveis de lead ficam literais', () => {
  const tpl = 'Olá {nome}, hoje é {data} às {hora}'
  assertEquals(interpolateMessageBody(tpl, LEAD, true, NOW), `Olá {nome}, hoje é ${DATA_STR} às ${HORA_STR}`)
})

Deno.test('interpolateMessageBody - grupo: lead null não quebra (nem é usado)', () => {
  const tpl = 'Bom dia grupo! Hoje é {data}'
  assertEquals(interpolateMessageBody(tpl, null, true, NOW), `Bom dia grupo! Hoje é ${DATA_STR}`)
})

Deno.test('interpolateMessageBody - grupo: {email}/{telefone}/{cidade}/{empresa} todos ficam literais', () => {
  const tpl = '{nome} {email} {telefone} {cidade} {empresa} {data} {hora}'
  assertEquals(interpolateMessageBody(tpl, LEAD, true, NOW), `{nome} {email} {telefone} {cidade} {empresa} ${DATA_STR} ${HORA_STR}`)
})

Deno.test('interpolateMessageBody - now default (sem 4º argumento) usa Date atual', () => {
  const antes = new Date()
  const resultado = interpolateMessageBody('{data}', LEAD, false)
  const depois = new Date()
  const esperadoAntes = antes.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
  const esperadoDepois = depois.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
  // aceita qualquer um dos dois caso o teste rode virando o dia (janela de milissegundos)
  assertEquals(resultado === esperadoAntes || resultado === esperadoDepois, true)
})

Deno.test('interpolateMessageBody - body <= 3800 chars não é truncado', () => {
  const tpl = 'x'.repeat(3800)
  assertEquals(interpolateMessageBody(tpl, LEAD, false, NOW), tpl)
})

Deno.test('interpolateMessageBody - body com exatamente 3801 chars é truncado com reticências', () => {
  const tpl = 'x'.repeat(3801)
  const resultado = interpolateMessageBody(tpl, LEAD, false, NOW)
  assertEquals(resultado, 'x'.repeat(3800) + '…')
  assertEquals(resultado.length, 3801)
})

Deno.test('interpolateMessageBody - truncamento acontece DEPOIS da interpolação (variável pode empurrar pro limite)', () => {
  const tpl = '{nome} ' + 'x'.repeat(3800)
  const resultado = interpolateMessageBody(tpl, LEAD, false, NOW)
  const expectedBeforeTrunc = `${LEAD.name} ${'x'.repeat(3800)}`
  assertEquals(resultado, expectedBeforeTrunc.slice(0, 3800) + '…')
})

Deno.test('interpolateMessageBody - template real: confirmação de agendamento', () => {
  const tpl = 'Olá {nome}! Confirmando seu horário para {data} às {hora}. Qualquer dúvida, responda esta mensagem. — {empresa}'
  const expected = `Olá ${LEAD.name}! Confirmando seu horário para ${DATA_STR} às ${HORA_STR}. Qualquer dúvida, responda esta mensagem. — ${LEAD.category}`
  assertEquals(interpolateMessageBody(tpl, LEAD, false, NOW), expected)
})

Deno.test('interpolateMessageBody - template real: reengajamento com quebras de linha', () => {
  const tpl = 'Oi {nome}! 👋\n\nFaz tempo que não nos falamos.\nSomos a equipe de {empresa} em {cidade}.\n\nQualquer coisa, chama no {telefone}!'
  const expected = `Oi ${LEAD.name}! 👋\n\nFaz tempo que não nos falamos.\nSomos a equipe de ${LEAD.category} em ${LEAD.city}.\n\nQualquer coisa, chama no ${LEAD.phone}!`
  assertEquals(interpolateMessageBody(tpl, LEAD, false, NOW), expected)
})

Deno.test('interpolateMessageBody - template real: aviso de manutenção pra grupo', () => {
  const tpl = 'Atenção grupo! Manutenção programada para {data} às {hora}. Sistema pode ficar indisponível por até 2h.'
  const expected = `Atenção grupo! Manutenção programada para ${DATA_STR} às ${HORA_STR}. Sistema pode ficar indisponível por até 2h.`
  assertEquals(interpolateMessageBody(tpl, null, true, NOW), expected)
})

Deno.test('interpolateMessageBody - nome com aspas e caracteres especiais de regex não quebra', () => {
  const leadEspecial: MessageVarsLead = { ...LEAD, name: 'José (Padaria "Pão Quente")' }
  assertEquals(interpolateMessageBody('{nome}', leadEspecial, false, NOW), 'José (Padaria "Pão Quente")')
})

Deno.test('interpolateMessageBody - string vazia como corpo retorna string vazia', () => {
  assertEquals(interpolateMessageBody('', LEAD, false, NOW), '')
})

Deno.test('interpolateMessageBody - função é pura: mesma entrada sempre produz a mesma saída', () => {
  const tpl = 'Olá {nome}, hoje é {data}'
  const r1 = interpolateMessageBody(tpl, LEAD, false, NOW)
  const r2 = interpolateMessageBody(tpl, LEAD, false, NOW)
  assertEquals(r1, r2)
})

const OPT_OUT_FOOTER_TEXT = '\n\n_Para não receber mais mensagens, responda PARAR._'

Deno.test('appendOptOutFooter - individual + shouldSend=true anexa o rodapé', () => {
  assertEquals(appendOptOutFooter('Olá!', false, true), `Olá!${OPT_OUT_FOOTER_TEXT}`)
})

Deno.test('appendOptOutFooter - individual + shouldSend=false NÃO anexa o rodapé', () => {
  assertEquals(appendOptOutFooter('Olá!', false, false), 'Olá!')
})

Deno.test('appendOptOutFooter - grupo + shouldSend=true ainda NÃO anexa (grupo nunca recebe)', () => {
  assertEquals(appendOptOutFooter('Bom dia grupo!', true, true), 'Bom dia grupo!')
})

Deno.test('appendOptOutFooter - grupo + shouldSend=false NÃO anexa', () => {
  assertEquals(appendOptOutFooter('Bom dia grupo!', true, false), 'Bom dia grupo!')
})
