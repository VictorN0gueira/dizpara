import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { parseCommaList, sanitizeCodigoIbgeList } from './query-expansion.ts'

Deno.test('parseCommaList: separa por vírgula e remove espaços', () => {
  assertEquals(parseCommaList('São Paulo - SP, Campinas - SP', 10), ['São Paulo - SP', 'Campinas - SP'])
})

Deno.test('parseCommaList: entrada undefined vira lista vazia', () => {
  assertEquals(parseCommaList(undefined, 10), [])
})

Deno.test('parseCommaList: entrada vazia vira lista vazia', () => {
  assertEquals(parseCommaList('', 10), [])
})

Deno.test('parseCommaList: remove entradas vazias entre vírgulas consecutivas', () => {
  assertEquals(parseCommaList('São Paulo,, Campinas', 10), ['São Paulo', 'Campinas'])
})

Deno.test('parseCommaList: respeita o teto máximo de entradas', () => {
  const tenCities = Array.from({ length: 15 }, (_, i) => `Cidade ${i}`).join(',')
  assertEquals(parseCommaList(tenCities, 10).length, 10)
})

Deno.test('parseCommaList: lista com uma única cidade (ex: autocomplete sem raio) tem length 1', () => {
  // Confirma o comportamento que a Fase 3 depende: `location` com 1 cidade
  // continua caindo no modo single (multiCity = cities.length > 1), 2+
  // cidades (raio escolhido, Fase 4/5) caem no modo multi — sem precisar de
  // nenhuma mudança no loop principal de collect-leads.
  assertEquals(parseCommaList('Vitória - ES', 10).length, 1)
})

// Achado real de 3 revisores independentes (2026-10-16): codigoIbge do
// payload nunca era validado -- um payload malformado (ex: {length:1}, que
// não é array) fazia o loop de incremento lançar TypeError, caindo no catch
// externo que ESTORNA A RESERVA INTEIRA enquanto os leads já tinham sido
// inseridos -- fraude de cota real e repetível. sanitizeCodigoIbgeList
// garante que só chega ao loop um array de strings no formato real de
// código IBGE de município (7 dígitos, 1º dígito 1-5), sem duplicata, até
// o teto de 10 (mesmo teto de cidades do payload).
Deno.test('sanitizeCodigoIbgeList: aceita array válido de códigos de 7 dígitos', () => {
  assertEquals(sanitizeCodigoIbgeList(['3550308', '3205309'], 10), ['3550308', '3205309'])
})

Deno.test('sanitizeCodigoIbgeList: entrada que não é array vira lista vazia (nunca lança)', () => {
  assertEquals(sanitizeCodigoIbgeList({ length: 1 }, 10), [])
  assertEquals(sanitizeCodigoIbgeList('3550308', 10), [])
  assertEquals(sanitizeCodigoIbgeList(undefined, 10), [])
  assertEquals(sanitizeCodigoIbgeList(null, 10), [])
  assertEquals(sanitizeCodigoIbgeList(42, 10), [])
})

Deno.test('sanitizeCodigoIbgeList: filtra strings que não batem com o formato de 7 dígitos', () => {
  assertEquals(sanitizeCodigoIbgeList(['3550308', 'abc', '123', '99999999'], 10), ['3550308'])
})

Deno.test('sanitizeCodigoIbgeList: filtra código com 1º dígito fora de 1-5 (região inexistente)', () => {
  assertEquals(sanitizeCodigoIbgeList(['3550308', '6550308', '0550308'], 10), ['3550308'])
})

Deno.test('sanitizeCodigoIbgeList: remove duplicatas', () => {
  assertEquals(sanitizeCodigoIbgeList(['3550308', '3550308', '3205309'], 10), ['3550308', '3205309'])
})

Deno.test('sanitizeCodigoIbgeList: respeita o teto máximo (evita array gigante travando o worker)', () => {
  const many = Array.from({ length: 5000 }, (_, i) => String(1000000 + i))
  assertEquals(sanitizeCodigoIbgeList(many, 10).length, 10)
})

Deno.test('sanitizeCodigoIbgeList: array vazio continua vazio', () => {
  assertEquals(sanitizeCodigoIbgeList([], 10), [])
})
