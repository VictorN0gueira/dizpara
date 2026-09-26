import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { resolveClickDeclaredIntent, asDeclaredIntent } from './resolve-click-intent.ts'
import type { MetaInteractiveReply, DizparaPayload } from './extract-meta.ts'

// ─── resolveClickDeclaredIntent (Bloco 7, Fase 3, Sub-tarefa 5.7) ───────────

Deno.test('resolveClickDeclaredIntent - clique de template com payload dzp1. resolve intent sem consultar originInteractiveJson', () => {
  const reply: MetaInteractiveReply = { kind: 'reply', id: 'dzp1.0.interessado', label: 'Tenho interesse' }
  const dizparaPayload: DizparaPayload = { index: 0, intent: 'interessado' }
  // originInteractiveJson propositalmente ERRADO/incompatível -- se a função
  // consultasse resolveButtonIntent aqui, o id 'dzp1.0.interessado' nunca
  // bateria com nenhum botão desse jsonb (formato de interativa livre, não
  // de template), e o resultado seria null -- o teste falharia se o código
  // caísse nesse caminho por engano.
  const wrongJson = { kind: 'reply', buttons: [{ kind: 'reply', id: 'outro_botao', intent: 'sem_interesse' }] }
  assertEquals(resolveClickDeclaredIntent(reply, dizparaPayload, wrongJson), 'interessado')
})

Deno.test('resolveClickDeclaredIntent - clique em interativa livre (sem dizparaPayload) resolve intent via resolveButtonIntent', () => {
  const reply: MetaInteractiveReply = { kind: 'reply', id: 'btn1', label: 'Sim' }
  const interactiveJson = { kind: 'reply', buttons: [{ kind: 'reply', id: 'btn1', intent: 'falar_humano' }] }
  assertEquals(resolveClickDeclaredIntent(reply, null, interactiveJson), 'falar_humano')
})

Deno.test('resolveClickDeclaredIntent - clique sem origem encontrada (originInteractiveJson null) retorna null sem lançar', () => {
  const reply: MetaInteractiveReply = { kind: 'reply', id: 'btn_desconhecido', label: 'Algo' }
  assertEquals(resolveClickDeclaredIntent(reply, null, null), null)
})

Deno.test('resolveClickDeclaredIntent - clique em LISTA nunca tem intent (só reply tem, mesma regra do jsonb)', () => {
  const reply: MetaInteractiveReply = { kind: 'list', id: 'row1', label: 'Opção A' }
  assertEquals(resolveClickDeclaredIntent(reply, null, { kind: 'list' }), null)
})

Deno.test('resolveClickDeclaredIntent - sem clique nenhum (null) retorna null', () => {
  assertEquals(resolveClickDeclaredIntent(null, null, null), null)
})

Deno.test('resolveClickDeclaredIntent - payload dzp1. com sentinela "-" (sem intent) cai pro resolveButtonIntent', () => {
  const reply: MetaInteractiveReply = { kind: 'reply', id: 'dzp1.2.-', label: 'Ver mais' }
  const dizparaPayload: DizparaPayload = { index: 2, intent: null }
  const interactiveJson = { kind: 'reply', buttons: [{ kind: 'reply', id: 'dzp1.2.-', intent: 'talvez' }] }
  assertEquals(resolveClickDeclaredIntent(reply, dizparaPayload, interactiveJson), 'talvez')
})

// ─── asDeclaredIntent ────────────────────────────────────────────────────────

Deno.test('asDeclaredIntent - valida os 5 valores conhecidos', () => {
  assertEquals(asDeclaredIntent('interessado'), 'interessado')
  assertEquals(asDeclaredIntent('sem_interesse'), 'sem_interesse')
  assertEquals(asDeclaredIntent('talvez'), 'talvez')
  assertEquals(asDeclaredIntent('falar_humano'), 'falar_humano')
  assertEquals(asDeclaredIntent('parar'), 'parar')
})

Deno.test('asDeclaredIntent - string desconhecida/null retorna null sem lançar (payload nao e fonte confiavel)', () => {
  assertEquals(asDeclaredIntent('qualquer_coisa'), null)
  assertEquals(asDeclaredIntent(null), null)
})
