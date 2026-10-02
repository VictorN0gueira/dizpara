import { act, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { mount, page } from '../../components/__tests__/domTestUtils'
import { useEphemeralAction } from '../useEphemeralAction'

// Componente de teste: guarda o resultado só em estado local (como o modal faz com o segredo).
function Probe({ action, onSuccess }: { action: (n: number) => Promise<string>; onSuccess?: () => Promise<unknown> | void }) {
  const { run, isPending } = useEphemeralAction(action, onSuccess)
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  return (
    <div>
      <button type="button" id="go" onClick={() => { run(1).then(setResult).catch((e: Error) => setError(e.message)) }}>go</button>
      <span id="pending">{String(isPending)}</span>
      <span id="result">{result}</span>
      <span id="error">{error}</span>
    </div>
  )
}

const text = (id: string) => page().querySelector(`#${id}`)?.textContent
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

describe('useEphemeralAction', () => {
  it('devolve o resultado só pela promessa (vai para o estado local do chamador)', async () => {
    mount(<Probe action={async () => 'dzp_live_segredo'} />)
    ;(page().querySelector('#go') as HTMLButtonElement).click()
    await flush()
    expect(text('result')).toBe('dzp_live_segredo')
    expect(text('pending')).toBe('false')
  })

  it('chama onSuccess antes de resolver', async () => {
    const onSuccess = vi.fn()
    mount(<Probe action={async () => 'ok'} onSuccess={onSuccess} />)
    ;(page().querySelector('#go') as HTMLButtonElement).click()
    await flush()
    expect(onSuccess).toHaveBeenCalledTimes(1)
  })

  it('falha no onSuccess (ex.: refetch da lista) NÃO descarta o segredo já gerado', async () => {
    mount(<Probe action={async () => 'dzp_live_segredo'} onSuccess={async () => { throw new Error('refetch falhou') }} />)
    ;(page().querySelector('#go') as HTMLButtonElement).click()
    await flush()
    expect(text('result')).toBe('dzp_live_segredo')
    expect(text('error')).toBe('')
  })

  it('erro da ação rejeita e libera o estado pendente', async () => {
    mount(<Probe action={async () => { throw new Error('Limite de 2 token(s)') }} />)
    ;(page().querySelector('#go') as HTMLButtonElement).click()
    await flush()
    expect(text('error')).toBe('Limite de 2 token(s)')
    expect(text('pending')).toBe('false')
  })

  it('não reentra: um segundo disparo durante o primeiro é recusado', async () => {
    let release: (value: string) => void = () => {}
    const action = vi.fn(() => new Promise<string>((resolve) => { release = resolve }))
    mount(<Probe action={action} />)
    const go = page().querySelector('#go') as HTMLButtonElement
    go.click()
    await flush()
    expect(text('pending')).toBe('true')
    go.click()
    await flush()
    expect(action).toHaveBeenCalledTimes(1)
    expect(text('error')).toBe('Ação já em andamento.')
    release('depois')
    await flush()
    expect(text('result')).toBe('depois')
  })
})
