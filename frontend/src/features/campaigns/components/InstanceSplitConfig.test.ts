import { describe, it, expect } from 'vitest'
import { referenceWabaId, type WhatsAppInstance } from './InstanceSplitConfig'
import type { InstanceSplitEntry } from './InstanceSplitConfig'

// Bloco 6b-2 (Task 4): testa só a lógica nova (impedir split multi-instância
// de misturar WABAs diferentes em modo template/combinado) -- extraída como
// função pura pra não depender de montar @radix-ui/react-select num Portal
// em jsdom (sem precedente/polyfill neste projeto pra isso).

const instances: WhatsAppInstance[] = [
  { id: 'a', instance_name: 'A', phone_number: null, waba_id: 'WABA_1' },
  { id: 'b', instance_name: 'B', phone_number: null, waba_id: 'WABA_1' },
  { id: 'c', instance_name: 'C', phone_number: null, waba_id: 'WABA_2' },
]

function entry(id: string, instance_id: string): InstanceSplitEntry {
  return { id, instance_id, split_pct: 50 }
}

describe('referenceWabaId', () => {
  it('retorna undefined quando requireSameWaba=false (Evolution nunca trava)', () => {
    const entries = [entry('1', 'a'), entry('2', 'c')]
    expect(referenceWabaId(instances, entries, 1, false)).toBeUndefined()
  })

  it('retorna undefined quando nenhuma OUTRA entrada tem instância escolhida ainda', () => {
    const entries = [entry('1', ''), entry('2', '')]
    expect(referenceWabaId(instances, entries, 0, true)).toBeUndefined()
  })

  it('usa a WABA de outra entrada já escolhida como referência pra entrada atual', () => {
    const entries = [entry('1', 'a'), entry('2', '')]
    // entrada 1 (idx=1) ainda vazia -- referência vem da entrada 0 (WABA_1).
    expect(referenceWabaId(instances, entries, 1, true)).toBe('WABA_1')
  })

  it('uma instância de WABA diferente da já escolhida fica desabilitável (referência não bate)', () => {
    const entries = [entry('1', 'a'), entry('2', '')]
    const ref = referenceWabaId(instances, entries, 1, true)
    // 'c' é WABA_2, diferente da referência (WABA_1) -- deveria ficar disabled no map de options.
    const candidateC = instances.find(i => i.id === 'c')!
    expect(candidateC.waba_id).not.toBe(ref)
    // 'b' é WABA_1, igual à referência -- não deveria ficar disabled por este motivo.
    const candidateB = instances.find(i => i.id === 'b')!
    expect(candidateB.waba_id).toBe(ref)
  })

  it('não trava a própria entrada 0 contra si mesma quando é a única preenchida', () => {
    // Bug que a implementação literal do plano (referência fixa em value[0])
    // introduziria: ao reavaliar as opções da PRÓPRIA entrada 0, a referência
    // não pode vir da leitura atual da entrada 0 (senão ela nunca mais
    // conseguiria trocar de WABA sozinha). Só há 1 entrada preenchida (a
    // própria), então não há "outra entrada" -- undefined, sem travar nada.
    const entries = [entry('1', 'a')]
    expect(referenceWabaId(instances, entries, 0, true)).toBeUndefined()
  })

  it('entrada 0 fica travada quando OUTRA entrada já depende dela', () => {
    const entries = [entry('1', 'a'), entry('2', 'b')]
    // Reavaliando as opções da entrada 0: a entrada 1 (WABA_1, via 'b') é a
    // referência -- troca de entrada 0 pra uma instância WABA_2 ficaria
    // desabilitada.
    expect(referenceWabaId(instances, entries, 0, true)).toBe('WABA_1')
  })
})
