import { describe, it, expect } from 'vitest'
import { validateInteractive, hasErrors } from '../validate'
import type { InteractiveMessage } from '../types'

// Mesma tabela de casos de supabase/functions/_shared/interactive-validate.test.ts
// (Deno) — é isso que prova que o espelho não derivou.

describe('validateInteractive', () => {
  it('rejeita versão desconhecida', () => {
    const msg = { v: 2, kind: 'reply' } as unknown as InteractiveMessage
    const issues = validateInteractive(msg)
    expect(hasErrors(issues)).toBe(true)
    expect(issues[0].path).toBe('v')
  })

  it('reply válido com 3 botões passa', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'reply', title: 'Confirme',
      buttons: [
        { kind: 'reply', label: '✅ Confirmar', id: 'opt_confirm' },
        { kind: 'reply', label: '❌ Cancelar', id: 'opt_cancel' },
        { kind: 'reply', label: '🤔 Talvez', id: 'opt_maybe' },
      ],
    }
    expect(hasErrors(validateInteractive(msg))).toBe(false)
  })

  it('reply com 4 botões é rejeitado (máx. 3)', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'A', id: 'a' },
        { kind: 'reply', label: 'B', id: 'b' },
        { kind: 'reply', label: 'C', id: 'c' },
        { kind: 'reply', label: 'D', id: 'd' },
      ],
    }
    expect(hasErrors(validateInteractive(msg))).toBe(true)
  })

  it('reply com id duplicado é rejeitado', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'A', id: 'dup' },
        { kind: 'reply', label: 'B', id: 'dup' },
      ],
    }
    expect(validateInteractive(msg).some(i => i.message.includes('duplicado'))).toBe(true)
  })

  it('cta com 3 botões é rejeitado (máx. 2 — limite real da Evolution)', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'cta',
      buttons: [
        { kind: 'url', label: 'A', url: 'https://a.com' },
        { kind: 'url', label: 'B', url: 'https://b.com' },
        { kind: 'copy', label: 'C', copyCode: 'x' },
      ],
    }
    expect(hasErrors(validateInteractive(msg))).toBe(true)
  })

  it('cta rejeita javascript: como URL', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'cta',
      buttons: [{ kind: 'url', label: 'A', url: 'javascript:alert(1)' }],
    }
    expect(hasErrors(validateInteractive(msg))).toBe(true)
  })

  it('pix com chave random válida (UUID) passa', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'pix', title: 'Pagamento',
      buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'Empresa', keyType: 'random', key: '123e4567-e89b-12d3-a456-426614174000' }],
    }
    expect(hasErrors(validateInteractive(msg))).toBe(false)
  })

  it('pix com CPF inválido é rejeitado', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'pix',
      buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'Empresa', keyType: 'cpf', key: '123' }],
    }
    expect(hasErrors(validateInteractive(msg))).toBe(true)
  })

  // Fase 24.7 (ALTO): chave PIX tipo telefone sem DDI (+55) é rejeitada pelo
  // DICT — o validador tinha que exigir o código do país.
  it('pix com telefone SEM DDI (só DDD+número) é rejeitado', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'pix',
      buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'Empresa', keyType: 'phone', key: '11999999999' }],
    }
    expect(hasErrors(validateInteractive(msg))).toBe(true)
  })

  it('pix com telefone COM DDI (+55) passa', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'pix', title: 'Pagamento',
      buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'Empresa', keyType: 'phone', key: '+5511999999999' }],
    }
    expect(hasErrors(validateInteractive(msg))).toBe(false)
  })

  it('rejeita PIX sem nome do favorecido (paridade com o backend)', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'pix', buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: '', keyType: 'cpf', key: '123' }] }
    const issues = validateInteractive(msg)
    expect(issues.some(i => i.path === 'buttons[0].merchantName' && i.message.includes('obrigatório'))).toBe(true)
  })

  it('list com mais de 10 linhas na mesma seção é rejeitada', () => {
    const rows = Array.from({ length: 11 }, (_, i) => ({ title: `Item ${i}`, rowId: `r${i}` }))
    const msg: InteractiveMessage = {
      v: 1, kind: 'list',
      list: { buttonText: 'Ver', sections: [{ title: 'Tudo', rows }] },
    }
    expect(hasErrors(validateInteractive(msg))).toBe(true)
  })

  it('rejeita list com buttonText vazio (achado MEDIUM 2026-10-02)', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'list', title: 'Opções',
      list: { buttonText: '', sections: [{ title: 'Tudo', rows: [{ title: 'Item', rowId: 'r1' }] }] },
    }
    const issues = validateInteractive(msg)
    expect(issues.some(i => i.path === 'list.buttonText' && i.message.includes('obrigatório'))).toBe(true)
  })

  it('rejeita list com buttonText só espaços', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'list', title: 'Opções',
      list: { buttonText: '   ', sections: [{ title: 'Tudo', rows: [{ title: 'Item', rowId: 'r1' }] }] },
    }
    const issues = validateInteractive(msg)
    expect(issues.some(i => i.path === 'list.buttonText' && i.message.includes('obrigatório'))).toBe(true)
  })

  it('carousel com 11 cards é rejeitado (máx. 10)', () => {
    const cards = Array.from({ length: 11 }, (_, i) => ({
      body: `Card ${i}`, imageUrl: 'https://x.com/img.jpg', buttons: [],
    }))
    const msg: InteractiveMessage = { v: 1, kind: 'carousel', carousel: { cards } }
    expect(hasErrors(validateInteractive(msg))).toBe(true)
  })

  it('poll com 1 opção é rejeitada (mín. 2)', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'poll',
      poll: { question: 'Q?', options: [{ id: 'a', text: 'Única' }], selectableCount: 1 },
    }
    expect(hasErrors(validateInteractive(msg))).toBe(true)
  })

  it('location fora do range de latitude/longitude é rejeitada', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: 200, longitude: -46 } }
    expect(hasErrors(validateInteractive(msg))).toBe(true)
  })

  // Fase 24.5 (MÉDIO): (0,0) é o Golfo da Guiné — valor default do editor
  // quando o usuário nunca preencheu (ou limpou o campo, Number('') → 0).
  it('location (0,0) é rejeitada — valor default, não localização real', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: 0, longitude: 0 } }
    expect(hasErrors(validateInteractive(msg))).toBe(true)
  })

  it('location com NaN é rejeitada', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: NaN, longitude: -46 } }
    expect(hasErrors(validateInteractive(msg))).toBe(true)
  })

  it('location real dentro do range e diferente de (0,0) passa', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: -8.05, longitude: -34.9 } }
    expect(hasErrors(validateInteractive(msg))).toBe(false)
  })

  // Achado real do dono (2026-10-02, captura de WhatsApp real em produção):
  // reply/list/cta/pix sem title renderizavam "**"/"undefined" literal na
  // mensagem (Evolution funde title+description incondicionalmente).
  it('reply sem title é rejeitado (achado real 2026-10-02)', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'reply',
      buttons: [{ kind: 'reply', label: 'Confirmar', id: 'a' }],
    }
    const paths = validateInteractive(msg).filter(i => i.severity === 'error').map(i => i.path)
    expect(paths).toContain('title')
  })

  it('title só com espaços em branco é rejeitado (trim)', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'reply', title: '   ',
      buttons: [{ kind: 'reply', label: 'Confirmar', id: 'a' }],
    }
    const paths = validateInteractive(msg).filter(i => i.severity === 'error').map(i => i.path)
    expect(paths).toContain('title')
  })

  it('carousel sem title passa (title não é usado neste kind)', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'carousel',
      carousel: { cards: [{ body: 'Card', imageUrl: 'https://x.com/a.jpg', buttons: [{ kind: 'reply', label: 'Ver', id: 'a' }] }] },
    }
    const paths = validateInteractive(msg).filter(i => i.severity === 'error').map(i => i.path)
    expect(paths).not.toContain('title')
  })

  it('path aponta pro campo exato que falhou (pro editor indexar o erro)', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'cta',
      buttons: [
        { kind: 'url', label: 'A', url: 'https://a.com' },
        { kind: 'url', label: 'B', url: 'url-invalida' },
      ],
    }
    const paths = validateInteractive(msg).filter(i => i.severity === 'error').map(i => i.path)
    expect(paths).toContain('buttons[1].url')
  })
})
