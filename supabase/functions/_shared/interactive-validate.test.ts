import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { validateInteractive, hasErrors } from './interactive-validate.ts'
import type { InteractiveMessage } from './interactive-types.ts'

function errorPaths(msg: InteractiveMessage): string[] {
  return validateInteractive(msg).filter(i => i.severity === 'error').map(i => i.path)
}

Deno.test('validateInteractive - rejeita versão desconhecida', () => {
  const msg = { v: 2, kind: 'reply' } as unknown as InteractiveMessage
  const issues = validateInteractive(msg)
  assertEquals(hasErrors(issues), true)
  assertEquals(issues[0].path, 'v')
})

Deno.test('validateInteractive - reply válido com 3 botões passa', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply', title: 'Confirme',
    buttons: [
      { kind: 'reply', label: '✅ Confirmar', id: 'opt_confirm' },
      { kind: 'reply', label: '❌ Cancelar', id: 'opt_cancel' },
      { kind: 'reply', label: '🤔 Talvez', id: 'opt_maybe' },
    ],
  }
  assertEquals(hasErrors(validateInteractive(msg)), false)
})

Deno.test('validateInteractive - contagem de caracteres é em CODE POINTS, não .length', () => {
  // "✅ Confirmar" tem 11 code points (emoji conta 1) — mas .length de string
  // conta unidades UTF-16, e o emoji ✅ (U+2705) está no BMP então .length
  // já bate aqui. O ponto do teste é confirmar que a função usa [...str].length
  // e não a métrica errada de qualquer forma.
  const label = '✅ Confirmar' // 11 code points
  assertEquals([...label].length, 11)
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply', title: 'Confirme',
    buttons: [{ kind: 'reply', label, id: 'a' }],
  }
  assertEquals(hasErrors(validateInteractive(msg)), false)
})

Deno.test('validateInteractive - reply com 4 botões é rejeitado (máx. 3)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [
      { kind: 'reply', label: 'A', id: 'a' },
      { kind: 'reply', label: 'B', id: 'b' },
      { kind: 'reply', label: 'C', id: 'c' },
      { kind: 'reply', label: 'D', id: 'd' },
    ],
  }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

Deno.test('validateInteractive - reply com id duplicado é rejeitado', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [
      { kind: 'reply', label: 'A', id: 'dup' },
      { kind: 'reply', label: 'B', id: 'dup' },
    ],
  }
  const issues = validateInteractive(msg)
  assertEquals(issues.some(i => i.message.includes('duplicado')), true)
})

Deno.test('validateInteractive - cta com 3 botões é rejeitado (máx. 2 — limite real da Evolution)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'cta',
    buttons: [
      { kind: 'url', label: 'A', url: 'https://a.com' },
      { kind: 'url', label: 'B', url: 'https://b.com' },
      { kind: 'copy', label: 'C', copyCode: 'x' },
    ],
  }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

Deno.test('validateInteractive - cta com URL sem protocolo é rejeitado', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'cta',
    buttons: [{ kind: 'url', label: 'A', url: 'example.com' }],
  }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

Deno.test('validateInteractive - cta rejeita javascript: como URL', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'cta',
    buttons: [{ kind: 'url', label: 'A', url: 'javascript:alert(1)' }],
  }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

Deno.test('validateInteractive - pix com chave random válida (UUID) passa', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'pix', title: 'Pagamento',
    buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'Empresa', keyType: 'random', key: '123e4567-e89b-12d3-a456-426614174000' }],
  }
  assertEquals(hasErrors(validateInteractive(msg)), false)
})

Deno.test('validateInteractive - pix com CPF inválido é rejeitado', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'pix',
    buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'Empresa', keyType: 'cpf', key: '123' }],
  }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

// Fase 24.7 (ALTO): chave PIX tipo telefone sem DDI (+55) é rejeitada pelo
// DICT — o validador tinha que exigir o código do país.
Deno.test('validateInteractive - pix com telefone SEM DDI (só DDD+número) é rejeitado', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'pix',
    buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'Empresa', keyType: 'phone', key: '11999999999' }],
  }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

Deno.test('validateInteractive - pix com telefone COM DDI (+55) passa', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'pix', title: 'Pagamento',
    buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'Empresa', keyType: 'phone', key: '+5511999999999' }],
  }
  assertEquals(hasErrors(validateInteractive(msg)), false)
})

Deno.test('validateInteractive - list com mais de 10 linhas na mesma seção é rejeitada', () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({ title: `Item ${i}`, rowId: `r${i}` }))
  const msg: InteractiveMessage = {
    v: 1, kind: 'list',
    list: { buttonText: 'Ver', sections: [{ title: 'Tudo', rows }] },
  }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

Deno.test('validateInteractive - rejeita list com buttonText vazio (achado MEDIUM 2026-10-02)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'list', title: 'Opções',
    list: { buttonText: '', sections: [{ title: 'Tudo', rows: [{ title: 'Item', rowId: 'r1' }] }] },
  }
  const issues = validateInteractive(msg)
  assertEquals(issues.some(i => i.path === 'list.buttonText' && i.message.includes('obrigatório')), true)
})

Deno.test('validateInteractive - rejeita list com buttonText só espaços', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'list', title: 'Opções',
    list: { buttonText: '   ', sections: [{ title: 'Tudo', rows: [{ title: 'Item', rowId: 'r1' }] }] },
  }
  const issues = validateInteractive(msg)
  assertEquals(issues.some(i => i.path === 'list.buttonText' && i.message.includes('obrigatório')), true)
})

Deno.test('validateInteractive - list com rowId duplicado entre seções é rejeitada', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'list',
    list: {
      buttonText: 'Ver',
      sections: [
        { title: 'A', rows: [{ title: 'X', rowId: 'dup' }] },
        { title: 'B', rows: [{ title: 'Y', rowId: 'dup' }] },
      ],
    },
  }
  const issues = validateInteractive(msg)
  assertEquals(issues.some(i => i.message.includes('duplicado')), true)
})

Deno.test('validateInteractive - carousel com 11 cards é rejeitado (máx. 10)', () => {
  const cards = Array.from({ length: 11 }, (_, i) => ({
    body: `Card ${i}`, imageUrl: 'https://x.com/img.jpg', buttons: [],
  }))
  const msg: InteractiveMessage = { v: 1, kind: 'carousel', carousel: { cards } }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

Deno.test('validateInteractive - carousel com imageUrl inválida é rejeitado', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [{ body: 'X', imageUrl: 'not-a-url', buttons: [] }] },
  }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

Deno.test('validateInteractive - poll com 1 opção é rejeitada (mín. 2)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'poll',
    poll: { question: 'Q?', options: [{ id: 'a', text: 'Única' }], selectableCount: 1 },
  }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

Deno.test('validateInteractive - poll com 13 opções é rejeitada (máx. 12)', () => {
  const options = Array.from({ length: 13 }, (_, i) => ({ id: `o${i}`, text: `Opção ${i}` }))
  const msg: InteractiveMessage = {
    v: 1, kind: 'poll',
    poll: { question: 'Q?', options, selectableCount: 1 },
  }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

Deno.test('validateInteractive - poll com opções duplicadas é rejeitada', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'poll',
    poll: { question: 'Q?', options: [{ id: 'a', text: 'Manhã' }, { id: 'b', text: 'manhã' }], selectableCount: 1 },
  }
  const issues = validateInteractive(msg)
  assertEquals(issues.some(i => i.message.includes('duplicada')), true)
})

Deno.test('validateInteractive - location fora do range de latitude/longitude é rejeitada', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: 200, longitude: -46 } }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

// Fase 24.5 (MÉDIO): (0,0) é o Golfo da Guiné — valor default do editor
// quando o usuário nunca preencheu (ou limpou o campo, Number('') → 0).
// NaN também passava antes: NaN < -90 e NaN > 90 são ambos false.
Deno.test('validateInteractive - location (0,0) é rejeitada — valor default, não localização real', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: 0, longitude: 0 } }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

Deno.test('validateInteractive - location com NaN é rejeitada', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: NaN, longitude: -46 } }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

Deno.test('validateInteractive - location real dentro do range e diferente de (0,0) passa', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: -8.05, longitude: -34.9 } }
  assertEquals(hasErrors(validateInteractive(msg)), false)
})

Deno.test('validateInteractive - contact com telefone inválido é rejeitado', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'contact',
    contact: { contacts: [{ fullName: 'Fulano', phone: '123' }] },
  }
  assertEquals(hasErrors(validateInteractive(msg)), true)
})

// Achado real do dono (2026-10-02, captura de WhatsApp real em produção):
// reply/list/cta/pix sem title renderizavam "**"/"undefined" literal na
// mensagem (Evolution funde title+description incondicionalmente). Título
// virou obrigatório pra esses 4 kinds -- carousel/poll/location/contact não
// usam title no builder, continuam sem exigir.
Deno.test('validateInteractive - reply sem title é rejeitado (achado real 2026-10-02)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [{ kind: 'reply', label: 'Confirmar', id: 'a' }],
  }
  assertEquals(errorPaths(msg).includes('title'), true)
})

Deno.test('validateInteractive - title só com espaços em branco é rejeitado (trim)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply', title: '   ',
    buttons: [{ kind: 'reply', label: 'Confirmar', id: 'a' }],
  }
  assertEquals(errorPaths(msg).includes('title'), true)
})

Deno.test('validateInteractive - carousel sem title passa (title não é usado neste kind)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [{ body: 'Card', imageUrl: 'https://x.com/a.jpg', buttons: [{ kind: 'reply', label: 'Ver', id: 'a' }] }] },
  }
  assertEquals(errorPaths(msg).includes('title'), false)
})

Deno.test('validateInteractive - path aponta pro campo exato que falhou (pro editor indexar o erro)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'cta',
    buttons: [
      { kind: 'url', label: 'A', url: 'https://a.com' },
      { kind: 'url', label: 'B', url: 'url-invalida' },
    ],
  }
  const paths = errorPaths(msg)
  assertEquals(paths.includes('buttons[1].url'), true)
})
