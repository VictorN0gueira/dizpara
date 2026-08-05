import { assertEquals } from 'https://deno.land/std@0.203.0/assert/mod.ts'
import { findStaleConnected, partitionByEvoPresence } from './wa-connection-check.ts'

const inst = (id: string, name: string) => ({ id, org_id: 'org-1', instance_name: name, status: 'connected' })

const pruneInst = (id: string, name: string, notFoundSince: string | null = null) => ({
  id, org_id: 'org-1', instance_name: name, evolution_not_found_since: notFoundSince,
})

Deno.test('findStaleConnected: mantém instância que a Evolution diz que está open', () => {
  const result = findStaleConnected(
    [inst('a', 'wpp-1')],
    [{ name: 'wpp-1', connectionStatus: 'open' }],
  )
  assertEquals(result, [])
})

Deno.test('findStaleConnected: sinaliza instância com connectionStatus close', () => {
  const result = findStaleConnected(
    [inst('a', 'wpp-1')],
    [{ name: 'wpp-1', connectionStatus: 'close' }],
  )
  assertEquals(result.map((i) => i.id), ['a'])
})

Deno.test('findStaleConnected: sinaliza instância ausente da resposta da Evolution', () => {
  const result = findStaleConnected(
    [inst('a', 'wpp-1')],
    [{ name: 'wpp-outra', connectionStatus: 'open' }],
  )
  assertEquals(result.map((i) => i.id), ['a'])
})

Deno.test('findStaleConnected: é case-insensitive no connectionStatus', () => {
  const result = findStaleConnected(
    [inst('a', 'wpp-1')],
    [{ name: 'wpp-1', connectionStatus: 'OPEN' }],
  )
  assertEquals(result, [])
})

Deno.test('findStaleConnected: processa múltiplas instâncias independentemente', () => {
  const result = findStaleConnected(
    [inst('a', 'wpp-1'), inst('b', 'wpp-2'), inst('c', 'wpp-3')],
    [
      { name: 'wpp-1', connectionStatus: 'open' },
      { name: 'wpp-2', connectionStatus: 'close' },
      { name: 'wpp-3', connectionStatus: 'connecting' },
    ],
  )
  assertEquals(result.map((i) => i.id).sort(), ['b', 'c'])
})

Deno.test('partitionByEvoPresence: instância presente na Evolution vai pra "present" independente do connectionStatus', () => {
  const result = partitionByEvoPresence(
    [pruneInst('a', 'wpp-1')],
    [{ name: 'wpp-1', connectionStatus: 'close' }],
  )
  assertEquals(result.present.map((i) => i.id), ['a'])
  assertEquals(result.missing, [])
})

Deno.test('partitionByEvoPresence: instância ausente da lista da Evolution vai pra "missing"', () => {
  const result = partitionByEvoPresence(
    [pruneInst('a', 'wpp-1')],
    [{ name: 'wpp-outra', connectionStatus: 'open' }],
  )
  assertEquals(result.missing.map((i) => i.id), ['a'])
  assertEquals(result.present, [])
})

Deno.test('partitionByEvoPresence: lista vazia da Evolution marca todas como missing', () => {
  const result = partitionByEvoPresence(
    [pruneInst('a', 'wpp-1'), pruneInst('b', 'wpp-2')],
    [],
  )
  assertEquals(result.missing.map((i) => i.id).sort(), ['a', 'b'])
  assertEquals(result.present, [])
})

Deno.test('partitionByEvoPresence: processa múltiplas instâncias independentemente', () => {
  const result = partitionByEvoPresence(
    [pruneInst('a', 'wpp-1'), pruneInst('b', 'wpp-2'), pruneInst('c', 'wpp-3')],
    [{ name: 'wpp-1', connectionStatus: 'close' }, { name: 'wpp-3', connectionStatus: 'open' }],
  )
  assertEquals(result.present.map((i) => i.id).sort(), ['a', 'c'])
  assertEquals(result.missing.map((i) => i.id), ['b'])
})

Deno.test('partitionByEvoPresence: ignora entradas da Evolution sem "name"', () => {
  const result = partitionByEvoPresence(
    [pruneInst('a', 'wpp-1')],
    [{ connectionStatus: 'open' }],
  )
  assertEquals(result.missing.map((i) => i.id), ['a'])
})
