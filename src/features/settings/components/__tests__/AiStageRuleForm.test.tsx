import { describe, it, expect, vi } from 'vitest'
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { AiStageRuleForm } from '../AiStageRuleForm'
import { DEFAULT_AI_STAGE_RULE_INPUT, type AiStageRuleInput } from '../aiStageRules'

// Mesmo padrão de InteractiveComposer.test.tsx: @testing-library/react não é
// dependência deste projeto -- monta via react-dom/client + act e interage
// com eventos nativos.
function renderForm(props: Partial<ComponentProps<typeof AiStageRuleForm>> = {}) {
  const onSave = vi.fn()
  const onReset = vi.fn()
  const onCancel = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <AiStageRuleForm
        stageLabel="Em Contato"
        initial={{ ...DEFAULT_AI_STAGE_RULE_INPUT }}
        isDefault
        isSaving={false}
        onSave={onSave}
        onReset={onReset}
        onCancel={onCancel}
        {...props}
      />,
    )
  })
  return { container, onSave, onReset, onCancel }
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

// Setter nativo: atribuir el.value direto pula o rastreador de valor do
// React e o onChange nunca dispara.
function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  act(() => {
    setter?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function buttonByText(container: Element, text: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes(text))
  if (!btn) throw new Error(`Botão "${text}" não encontrado`)
  return btn as HTMLButtonElement
}

describe('AiStageRuleForm', () => {
  it('renderiza as 4 capacidades ligadas por padrão', () => {
    const { container } = renderForm()
    const switches = Array.from(container.querySelectorAll('button[role="switch"]'))
    expect(switches.length).toBe(4)
    expect(switches.every(s => s.getAttribute('aria-checked') === 'true')).toBe(true)
  })

  it('desligar "Editar dados do lead" e salvar envia can_edit_lead=false', () => {
    const { container, onSave } = renderForm()
    const editSwitch = container.querySelector('button[aria-label="Editar dados do lead"]')
    expect(editSwitch).not.toBeNull()
    click(editSwitch as Element)
    click(buttonByText(container, 'Salvar regra'))
    expect(onSave).toHaveBeenCalledTimes(1)
    const saved = onSave.mock.calls[0][0] as AiStageRuleInput
    expect(saved.can_edit_lead).toBe(false)
    expect(saved.can_move_stage).toBe(true)
  })

  it('digitar a instrução atualiza o contador e vai junto no salvar', () => {
    const { container, onSave } = renderForm()
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    typeInto(textarea, 'Mova para Proposta se pedir orçamento')
    expect(container.textContent).toContain('37/500')
    click(buttonByText(container, 'Salvar regra'))
    expect((onSave.mock.calls[0][0] as AiStageRuleInput).instructions).toBe('Mova para Proposta se pedir orçamento')
  })

  it('instrução acima de 500 caracteres desabilita o salvar', () => {
    const { container } = renderForm()
    typeInto(container.querySelector('textarea') as HTMLTextAreaElement, 'x'.repeat(501))
    expect(buttonByText(container, 'Salvar regra').disabled).toBe(true)
  })

  it('"Restaurar padrão" só aparece quando o estágio já tem regra salva', () => {
    const { container: semRegra } = renderForm({ isDefault: true })
    expect(semRegra.textContent).not.toContain('Restaurar padrão')
    const { container, onReset } = renderForm({ isDefault: false })
    click(buttonByText(container, 'Restaurar padrão'))
    expect(onReset).toHaveBeenCalledTimes(1)
  })
})
