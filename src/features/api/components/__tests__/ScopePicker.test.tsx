import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { API_SCOPE_IDS } from '../../lib/apiScopes'
import { ScopePicker } from '../tokens/ScopePicker'
import { buttonByText, click, mount, page } from './domTestUtils'

const ALL = new Set(API_SCOPE_IDS)
const MEMBER = new Set(['leads:read', 'leads:write', 'leads:capture', 'forms:submit', 'groups:read', 'tags:read', 'org:read'])

function checkboxFor(scope: string): HTMLInputElement {
  const row = Array.from(page().querySelectorAll('code')).find((code) => code.textContent === scope)
  const input = row?.closest('div.flex.items-start')?.querySelector('input[type="checkbox"]')
  if (!input) throw new Error(`Checkbox de ${scope} não encontrado`)
  return input as HTMLInputElement
}

function Harness({ grantable, onChange }: { grantable: ReadonlySet<string>; onChange?: (next: string[]) => void }) {
  const [value, setValue] = useState<string[]>([])
  return (
    <ScopePicker
      value={value}
      grantable={grantable}
      onChange={(next) => {
        setValue(next)
        onChange?.(next)
      }}
    />
  )
}

describe('ScopePicker', () => {
  it('agrupa por recurso e mostra rótulo, id e descrição de cada escopo', () => {
    mount(<Harness grantable={ALL} />)
    for (const group of ['Leads', 'Campanhas', 'Formulários', 'Pipeline', 'Webhooks']) {
      expect(page().textContent).toContain(group)
    }
    expect(page().querySelectorAll('input[type="checkbox"]')).toHaveLength(API_SCOPE_IDS.length)
    expect(page().textContent).toContain('Disparar e controlar campanhas')
    expect(page().textContent).toContain('campaigns:send')
  })

  it('marca visualmente os escopos que consomem cota do plano', () => {
    mount(<Harness grantable={ALL} />)
    const badges = Array.from(page().querySelectorAll('span')).filter((el) => el.textContent === 'consome cota do plano')
    expect(badges).toHaveLength(4) // captura, campanhas, leads:write e forms:submit
  })

  it('escopo que o usuário não pode conceder fica desabilitado e explicado', () => {
    mount(<Harness grantable={MEMBER} />)
    const locked = checkboxFor('leads:delete')
    expect(locked.disabled).toBe(true)
    expect(page().textContent).toContain('Seu perfil não pode conceder este escopo')
    expect(checkboxFor('leads:read').disabled).toBe(false)
  })

  it('clicar num escopo desabilitado não altera a seleção', () => {
    const onChange = vi.fn()
    mount(<Harness grantable={MEMBER} onChange={onChange} />)
    click(checkboxFor('webhooks:manage'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('marca e desmarca um escopo concedível', () => {
    const onChange = vi.fn()
    mount(<Harness grantable={ALL} onChange={onChange} />)
    click(checkboxFor('leads:read'))
    expect(onChange).toHaveBeenLastCalledWith(['leads:read'])
    expect(checkboxFor('leads:read').checked).toBe(true)
    click(checkboxFor('leads:read'))
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  it('atalho "Somente leitura" marca só os escopos de leitura', () => {
    const onChange = vi.fn()
    mount(<Harness grantable={ALL} onChange={onChange} />)
    click(buttonByText(page(), 'Somente leitura'))
    const selected = onChange.mock.calls.at(-1)?.[0] as string[]
    expect(selected.length).toBeGreaterThan(0)
    expect(selected.every((id) => id.endsWith(':read'))).toBe(true)
  })

  it('atalho "Selecionar tudo permitido" respeita o que o perfil pode conceder', () => {
    const onChange = vi.fn()
    mount(<Harness grantable={MEMBER} onChange={onChange} />)
    click(buttonByText(page(), 'Selecionar tudo permitido'))
    expect((onChange.mock.calls.at(-1)?.[0] as string[]).sort()).toEqual([...MEMBER].sort())
  })

  it('"Limpar" zera a seleção', () => {
    const onChange = vi.fn()
    mount(<Harness grantable={ALL} onChange={onChange} />)
    click(buttonByText(page(), 'Leitura e escrita'))
    click(buttonByText(page(), 'Limpar'))
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  it('avisa que o token poderá consumir cota quando um escopo de cota é marcado', () => {
    mount(<Harness grantable={ALL} />)
    expect(page().textContent).not.toContain('poderá consumir cota do plano')
    click(checkboxFor('campaigns:send'))
    expect(page().textContent).toContain('poderá consumir cota do plano')
  })

  it('o atalho ativo fica com aria-pressed=true', () => {
    mount(<Harness grantable={ALL} />)
    click(buttonByText(page(), 'Somente leitura'))
    expect(buttonByText(page(), 'Somente leitura').getAttribute('aria-pressed')).toBe('true')
    expect(buttonByText(page(), 'Leitura e escrita').getAttribute('aria-pressed')).toBe('false')
  })
})
