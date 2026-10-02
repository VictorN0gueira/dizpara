import { describe, expect, it } from 'vitest'
import type { WebhookDelivery } from '../../lib/apiSchemas'
import { CodeBlock } from '../CodeBlock'
import { DeliveryRow } from '../webhooks/DeliveryRow'
import { DocBlocks, InlineText } from '../reference/DocBlocks'
import { buttonByLabel, mount, page } from './domTestUtils'

describe('conteúdo sempre como texto escapado', () => {
  const HOSTILE = '<img src=x onerror="alert(1)"><script>alert(2)</script>'

  it('CodeBlock exibe payload com HTML como texto, sem criar elementos', () => {
    mount(<CodeBlock title="Payload" code={HOSTILE} />)
    expect(page().querySelector('img')).toBeNull()
    expect(page().querySelector('script')).toBeNull()
    expect(page().querySelector('pre')?.textContent).toBe(HOSTILE)
  })

  it('InlineText entende `código` e **negrito**, mas HTML vira texto', () => {
    mount(<p><InlineText text={`Use \`GET /me\` e **cuidado** ${HOSTILE}`} /></p>)
    expect(page().querySelector('code')?.textContent).toBe('GET /me')
    expect(page().querySelector('strong')?.textContent).toBe('cuidado')
    expect(page().querySelector('img')).toBeNull()
    expect(page().textContent).toContain('<script>alert(2)</script>')
  })

  it('DocBlocks renderiza tabela, passos e callout sem dangerouslySetInnerHTML', () => {
    mount(
      <DocBlocks
        blocks={[
          { type: 'table', headers: ['A', 'B'], rows: [['`x`', HOSTILE]] },
          { type: 'steps', items: ['primeiro', 'segundo'] },
          { type: 'callout', tone: 'warning', text: HOSTILE },
        ]}
      />,
    )
    expect(page().querySelectorAll('tbody tr')).toHaveLength(1)
    expect(page().querySelectorAll('ol li')).toHaveLength(2)
    expect(page().querySelector('img')).toBeNull()
    expect(page().querySelector('script')).toBeNull()
  })

  it('links externos usam rel noopener noreferrer (nenhum link é criado pelo conteúdo)', () => {
    mount(<DocBlocks blocks={[{ type: 'p', text: 'veja <a href="https://evil.test">aqui</a>' }]} />)
    expect(page().querySelector('a')).toBeNull()
  })
})

const DELIVERY: WebhookDelivery = {
  id: 'd1', endpoint_id: 'e1', event_type: 'lead.created', status: 'delivered', attempts: 1, max_attempts: 6,
  next_retry_at: null, last_attempt_at: '2026-10-02T12:00:00+00:00', response_code: 200, response_snippet: 'ok',
  last_error: null, created_at: '2026-10-02T12:00:00+00:00', delivered_at: '2026-10-02T12:00:01+00:00',
}

function renderRow(delivery: WebhookDelivery) {
  mount(<ul><DeliveryRow delivery={delivery} onOpen={() => {}} onRedeliver={() => {}} isRedelivering={false} /></ul>)
}

describe('DeliveryRow', () => {
  it('mostra evento, status, tentativas n/max e HTTP', () => {
    renderRow(DELIVERY)
    const text = page().textContent ?? ''
    expect(text).toContain('Lead criado')
    expect(text).toContain('Entregue')
    expect(text).toContain('1/6')
    expect(text).toContain('200')
  })

  it('"Reenviar" existe para entregue e esgotada, mas não para pendente nem em andamento', () => {
    const query = 'button[aria-label^="Reenviar"]'
    renderRow({ ...DELIVERY, status: 'delivered' })
    expect(page().querySelector(query)).not.toBeNull()
    document.body.innerHTML = ''
    renderRow({ ...DELIVERY, status: 'exhausted', last_error: 'O endpoint respondeu HTTP 500.' })
    expect(page().querySelector(query)).not.toBeNull()
    expect(page().textContent).toContain('O endpoint respondeu HTTP 500.')
    document.body.innerHTML = ''
    renderRow({ ...DELIVERY, status: 'pending', next_retry_at: '2026-10-02T12:05:00+00:00' })
    expect(page().querySelector(query)).toBeNull()
    expect(page().textContent).toContain('Pendente')
    document.body.innerHTML = ''
    renderRow({ ...DELIVERY, status: 'delivering' })
    expect(page().querySelector(query)).toBeNull()
  })

  it('o botão de detalhe descreve o evento e o status para leitores de tela', () => {
    renderRow(DELIVERY)
    expect(buttonByLabel(page(), 'Ver detalhes da entrega do evento Lead criado, Entregue')).toBeDefined()
  })
})
