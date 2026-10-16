import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { parseCommaList } from './query-expansion.ts'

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
