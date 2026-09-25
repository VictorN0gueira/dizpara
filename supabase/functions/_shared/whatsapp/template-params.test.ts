// supabase/functions/_shared/whatsapp/template-params.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import {
  buildNamedParameters, buildPositionalParameters,
  extractPositionalPlaceholderNumbers, validateTemplateParameters,
} from './template-params.ts'
import type { MessageVarsLead } from '../message-vars.ts'

const lead: MessageVarsLead = { name: 'João Silva', email: 'joao@example.com', phone: '81999999999', city: 'Recife', category: 'Padaria' }

Deno.test('buildNamedParameters - monta um objeto por variavel com parameter_name', () => {
  const result = buildNamedParameters(['nome', 'empresa'], lead)
  assertEquals(result, [
    { type: 'text', parameter_name: 'nome', text: 'João Silva' },
    { type: 'text', parameter_name: 'empresa', text: 'Padaria' },
  ])
})

Deno.test('buildPositionalParameters - array na ordem exata, sem parameter_name', () => {
  const result = buildPositionalParameters(['nome', 'cidade'], lead)
  assertEquals(result, [
    { type: 'text', text: 'João Silva' },
    { type: 'text', text: 'Recife' },
  ])
})

Deno.test('buildNamedParameters - variavel sem valor no lead usa espaco como fallback (Meta rejeita vazio)', () => {
  const leadSemEmail: MessageVarsLead = { name: 'João', email: null }
  const result = buildNamedParameters(['email'], leadSemEmail)
  assertEquals(result, [{ type: 'text', parameter_name: 'email', text: ' ' }])
})

Deno.test('buildPositionalParameters - variavel desconhecida (fora do vocabulario) tambem usa fallback', () => {
  const result = buildPositionalParameters(['variavel_que_nao_existe'], lead)
  assertEquals(result, [{ type: 'text', text: ' ' }])
})

Deno.test('extractPositionalPlaceholderNumbers - ordena numericamente, nao lexicograficamente', () => {
  const text = 'Olá {{1}}, seu pedido {{10}} chegou no dia {{2}}'
  assertEquals(extractPositionalPlaceholderNumbers(text), [1, 2, 10])
})

Deno.test('extractPositionalPlaceholderNumbers - remove duplicatas', () => {
  const text = '{{1}} e {{1}} de novo, depois {{2}}'
  assertEquals(extractPositionalPlaceholderNumbers(text), [1, 2])
})

Deno.test('extractPositionalPlaceholderNumbers - texto sem placeholder retorna array vazio', () => {
  assertEquals(extractPositionalPlaceholderNumbers('Olá, tudo bem?'), [])
})

Deno.test('validateTemplateParameters - aprova parametros validos', () => {
  const result = validateTemplateParameters([{ type: 'text', parameter_name: 'nome', text: 'João' }])
  assertEquals(result, { valid: true, errors: [] })
})

Deno.test('validateTemplateParameters - rejeita parametro vazio', () => {
  const result = validateTemplateParameters([{ type: 'text', parameter_name: 'nome', text: '' }])
  assertEquals(result.valid, false)
  assertEquals(result.errors.length, 1)
})

Deno.test('validateTemplateParameters - rejeita parametro so com espacos', () => {
  const result = validateTemplateParameters([{ type: 'text', text: '   ' }])
  assertEquals(result.valid, false)
})

Deno.test('validateTemplateParameters - rejeita newline', () => {
  const result = validateTemplateParameters([{ type: 'text', text: 'linha1\nlinha2' }])
  assertEquals(result.valid, false)
})

Deno.test('validateTemplateParameters - rejeita tab', () => {
  const result = validateTemplateParameters([{ type: 'text', text: 'a\tb' }])
  assertEquals(result.valid, false)
})

Deno.test('validateTemplateParameters - rejeita 4 ou mais espacos seguidos', () => {
  const result = validateTemplateParameters([{ type: 'text', text: 'muito    espaço' }])
  assertEquals(result.valid, false)
})

Deno.test('validateTemplateParameters - aceita ate 3 espacos seguidos', () => {
  const result = validateTemplateParameters([{ type: 'text', text: 'ok   aqui' }])
  assertEquals(result.valid, true)
})

Deno.test('validateTemplateParameters - acumula todos os erros de varios parametros', () => {
  const result = validateTemplateParameters([
    { type: 'text', parameter_name: 'a', text: '' },
    { type: 'text', parameter_name: 'b', text: 'linha\nquebrada' },
  ])
  assertEquals(result.valid, false)
  assertEquals(result.errors.length, 2)
})

// Fase 3 (Bloco 2a): parâmetro de mídia/payload/cupom não tem `.text` --
// validateTemplateParameters não pode mais assumir que todo elemento é
// {type:'text'} (ver template-send.ts, que gera esses 3 tipos pra botões
// dinâmicos e header de mídia).
Deno.test('validateTemplateParameters - parametro de midia (sem .text) nao lanca e e ignorado pela validacao de texto', () => {
  const result = validateTemplateParameters([{ type: 'image', image: { id: 'media123' } }])
  assertEquals(result.valid, true)
})

Deno.test('validateTemplateParameters - parametro de payload (sem .text) nao lanca', () => {
  const result = validateTemplateParameters([{ type: 'payload', payload: 'dzp1.0.interessado' }])
  assertEquals(result.valid, true)
})

Deno.test('validateTemplateParameters - parametro de cupom (coupon_code, sem .text) nao lanca', () => {
  const result = validateTemplateParameters([{ type: 'coupon_code', coupon_code: 'BLACK20' }])
  assertEquals(result.valid, true)
})

Deno.test('validateTemplateParameters - mistura de texto valido + midia: so o de texto e validado', () => {
  const result = validateTemplateParameters([{ type: 'text', text: 'Maria' }, { type: 'image', image: { id: 'x' } }])
  assertEquals(result.valid, true)
})

Deno.test('validateTemplateParameters - texto vazio em meio a parametros de midia ainda e pego', () => {
  const result = validateTemplateParameters([{ type: 'image', image: { id: 'x' } }, { type: 'text', text: '' }])
  assertEquals(result.valid, false)
})
