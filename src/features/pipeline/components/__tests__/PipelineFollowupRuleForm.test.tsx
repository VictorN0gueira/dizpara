import { describe, it, expect, vi } from 'vitest'
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { PipelineFollowupRuleForm } from '../PipelineFollowupRuleForm'
import { DEFAULT_FOLLOWUP_RULE_INPUT, type FollowupRuleInput } from '../pipelineFollowupRules'

const EMAIL_CONFIGS = [{ id: 'cfg-1', label: 'Principal' }]
const WA_INSTANCES = [{ id: 'inst-1', label: 'Conta oficial' }]

function renderForm(props: Partial<ComponentProps<typeof PipelineFollowupRuleForm>> = {}) {
  const onSave = vi.fn()
  const onCancel = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <PipelineFollowupRuleForm
        initial={{ ...DEFAULT_FOLLOWUP_RULE_INPUT }}
        isSaving={false}
        emailConfigs={EMAIL_CONFIGS}
        whatsappInstances={WA_INSTANCES}
        onSave={onSave}
        onCancel={onCancel}
        {...props}
      />,
    )
  })
  return { container, onSave, onCancel }
}

function click(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
}

function buttonByText(container: Element, text: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes(text))
  if (!btn) throw new Error(`Botão "${text}" não encontrado`)
  return btn as HTMLButtonElement
}

describe('PipelineFollowupRuleForm', () => {
  it('padrão immediate não mostra campo de prazo', () => {
    const { container } = renderForm()
    expect(container.textContent).not.toContain('Prazo sem resposta')
  })

  it('trocar pra inactivity mostra o campo de prazo', () => {
    const { container } = renderForm({ initial: { ...DEFAULT_FOLLOWUP_RULE_INPUT, trigger_type: 'inactivity', delay_hours: 24 } })
    expect(container.textContent).toContain('Prazo sem resposta')
  })

  it('salvar sem mensagem fica desabilitado', () => {
    const { container } = renderForm()
    expect(buttonByText(container, 'Salvar').disabled).toBe(true)
  })

  it('Fix 11: grupo "Quando enviar" expõe aria-pressed pra opção selecionada', () => {
    const { container } = renderForm()
    const immediateBtn = buttonByText(container, 'Ao entrar no estágio')
    const inactivityBtn = buttonByText(container, 'Depois de X sem resposta')
    expect(immediateBtn.getAttribute('aria-pressed')).toBe('true') // default é immediate
    expect(inactivityBtn.getAttribute('aria-pressed')).toBe('false')
  })

  it('Fix 11: grupo "Canal" expõe aria-pressed pra opção selecionada', () => {
    const { container } = renderForm()
    const emailBtn = buttonByText(container, 'E-mail')
    const whatsappBtn = buttonByText(container, 'WhatsApp')
    expect(emailBtn.getAttribute('aria-pressed')).toBe('true') // default é email
    expect(whatsappBtn.getAttribute('aria-pressed')).toBe('false')
  })

  it('preencher mensagem e salvar chama onSave com o input válido', () => {
    const { container, onSave } = renderForm({
      initial: { ...DEFAULT_FOLLOWUP_RULE_INPUT, email_config_id: 'cfg-1', message_body: 'Olá {nome}' },
    })
    click(buttonByText(container, 'Salvar'))
    expect(onSave).toHaveBeenCalledTimes(1)
    const saved = onSave.mock.calls[0][0] as FollowupRuleInput
    expect(saved.message_body).toBe('Olá {nome}')
  })
})
