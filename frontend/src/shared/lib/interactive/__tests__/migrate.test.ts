import { describe, it, expect } from 'vitest'
import { switchKind } from '../migrate'
import type { InteractiveMessage } from '../types'

describe('switchKind', () => {
  it('title e footer sempre sobrevivem à troca de tipo', () => {
    const value: InteractiveMessage = {
      v: 1, kind: 'reply', title: 'Meu título', footer: 'Meu rodapé',
      buttons: [{ kind: 'reply', label: 'A', id: 'a' }],
    }
    const { next } = switchKind(value, 'list', {})
    expect(next.title).toBe('Meu título')
    expect(next.footer).toBe('Meu rodapé')
  })

  it('reply → cta carrega os labels dos botões', () => {
    const value: InteractiveMessage = {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'Quero saber mais', id: 'a' },
        { kind: 'reply', label: 'Não, obrigado', id: 'b' },
      ],
    }
    const { next } = switchKind(value, 'cta', {})
    expect(next.kind).toBe('cta')
    expect(next.buttons?.map(b => b.label)).toEqual(['Quero saber mais', 'Não, obrigado'])
  })

  it('reply → list: cada botão vira uma linha', () => {
    const value: InteractiveMessage = {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'Confirmar', id: 'opt_confirm' },
        { kind: 'reply', label: 'Cancelar', id: 'opt_cancel' },
      ],
    }
    const { next } = switchKind(value, 'list', {})
    expect(next.kind).toBe('list')
    const rows = next.list?.sections.flatMap(s => s.rows) ?? []
    expect(rows.map(r => r.title)).toEqual(['Confirmar', 'Cancelar'])
  })

  it('reply → list → reply com 3 labels é round-trip (labels preservados)', () => {
    const original: InteractiveMessage = {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'A', id: 'a' },
        { kind: 'reply', label: 'B', id: 'b' },
        { kind: 'reply', label: 'C', id: 'c' },
      ],
    }
    const toList = switchKind(original, 'list', {})
    const backToReply = switchKind(toList.next, 'reply', toList.stash)
    expect(backToReply.next.buttons?.map(b => b.label)).toEqual(['A', 'B', 'C'])
    expect(backToReply.loss).toBeUndefined()
  })

  it('list → reply com 5 linhas trunca pra 3 e reporta loss', () => {
    const value: InteractiveMessage = {
      v: 1, kind: 'list',
      list: {
        buttonText: 'Ver',
        sections: [{ title: 'Tudo', rows: [
          { title: 'Um', rowId: 'r1' }, { title: 'Dois', rowId: 'r2' }, { title: 'Três', rowId: 'r3' },
          { title: 'Quatro', rowId: 'r4' }, { title: 'Cinco', rowId: 'r5' },
        ] }],
      },
    }
    const { next, loss } = switchKind(value, 'reply', {})
    expect(next.buttons?.length).toBe(3)
    expect(loss?.count).toBe(2)
  })

  it('par genérico (ex.: list → poll) guarda a forma antiga no stash e restaura ao voltar', () => {
    const listValue: InteractiveMessage = {
      v: 1, kind: 'list',
      list: { buttonText: 'Ver', sections: [{ title: 'S', rows: [{ title: 'Item', rowId: 'i1' }] }] },
    }
    const toPoll = switchKind(listValue, 'poll', {})
    expect(toPoll.next.kind).toBe('poll')
    expect(toPoll.stash.list).toEqual(listValue)

    const backToList = switchKind(toPoll.next, 'list', toPoll.stash)
    expect(backToList.next).toEqual(listValue)
  })

  it('valor inicial null usa makeEmpty() do tipo de destino', () => {
    const { next } = switchKind(null, 'reply', {})
    expect(next.kind).toBe('reply')
    expect(next.buttons?.length).toBeGreaterThan(0)
  })

  it('list → cta → list: título editado DEPOIS do stash não pode ser descartado (achado HIGH 2026-10-02)', () => {
    const listValue: InteractiveMessage = {
      v: 1, kind: 'list', title: 'Título original',
      list: { buttonText: 'Ver', sections: [{ title: 'S', rows: [{ title: 'Item', rowId: 'i1' }] }] },
    }
    // list → cta: guarda listValue (com 'Título original') no stash['list'].
    const toCta = switchKind(listValue, 'cta', {})
    expect(toCta.stash.list?.title).toBe('Título original')

    // Usuário edita o título ENQUANTO está em 'cta' — stash['list'] continua com o valor antigo.
    const ctaEdited: InteractiveMessage = { ...toCta.next, title: 'Título editado em cta' }

    // Volta pra 'list': título atual (de ctaEdited) deve sobreviver, não o congelado no stash.
    const backToList = switchKind(ctaEdited, 'list', toCta.stash)
    expect(backToList.next.title).toBe('Título editado em cta')
    expect(backToList.next.kind).toBe('list')
  })
})
