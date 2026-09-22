// supabase/functions/_shared/whatsapp/tier-cap.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/assert/mod.ts'
import { getTierDailyCap } from './tier-cap.ts'

Deno.test('getTierDailyCap — TIER_50 retorna 50', () => {
  assertEquals(getTierDailyCap('TIER_50'), 50)
})

Deno.test('getTierDailyCap — TIER_250 retorna 250', () => {
  assertEquals(getTierDailyCap('TIER_250'), 250)
})

Deno.test('getTierDailyCap — TIER_1K retorna 1000', () => {
  assertEquals(getTierDailyCap('TIER_1K'), 1000)
})

Deno.test('getTierDailyCap — TIER_10K retorna 10000', () => {
  assertEquals(getTierDailyCap('TIER_10K'), 10000)
})

Deno.test('getTierDailyCap — TIER_100K retorna 100000', () => {
  assertEquals(getTierDailyCap('TIER_100K'), 100000)
})

Deno.test('getTierDailyCap — TIER_UNLIMITED retorna Infinity', () => {
  assertEquals(getTierDailyCap('TIER_UNLIMITED'), Infinity)
})

Deno.test('getTierDailyCap — null cai no padrao TIER_250 (250)', () => {
  assertEquals(getTierDailyCap(null), 250)
})

Deno.test('getTierDailyCap — undefined cai no padrao TIER_250 (250)', () => {
  assertEquals(getTierDailyCap(undefined), 250)
})

Deno.test('getTierDailyCap — tier desconhecido cai no padrao TIER_250 (250), nunca Infinity', () => {
  assertEquals(getTierDailyCap('TIER_QUE_NAO_EXISTE'), 250)
})
