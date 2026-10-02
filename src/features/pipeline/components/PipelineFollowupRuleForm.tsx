import { useId, useState } from 'react'
import { Button } from '@/shared/ui/button'
import {
  FOLLOWUP_MESSAGE_MAX,
  validateFollowupRuleInput,
  type FollowupRuleInput,
} from './pipelineFollowupRules'

type Option = { id: string; label: string }

type Props = {
  initial: FollowupRuleInput
  isSaving: boolean
  emailConfigs: Option[]
  whatsappInstances: Option[]
  onSave: (input: FollowupRuleInput) => void
  onCancel: () => void
}

export function PipelineFollowupRuleForm({ initial, isSaving, emailConfigs, whatsappInstances, onSave, onCancel }: Props) {
  const [input, setInput] = useState<FollowupRuleInput>(initial)
  const baseId = useId()
  const messageId = `${baseId}-message`
  const delayId = `${baseId}-delay`
  const repeatId = `${baseId}-repeat`
  const maxAttemptsId = `${baseId}-max-attempts`
  const channelSelectId = `${baseId}-channel-target`
  const validationError = validateFollowupRuleInput(input)

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <span className="text-xs font-medium text-muted-foreground">Quando enviar</span>
        <div className="flex gap-2">
          <Button type="button" variant={input.trigger_type === 'immediate' ? 'default' : 'outline'} size="sm"
            aria-pressed={input.trigger_type === 'immediate'}
            onClick={() => setInput(prev => ({ ...prev, trigger_type: 'immediate', delay_hours: null, repeat_interval_hours: null }))}>
            Ao entrar no estágio
          </Button>
          <Button type="button" variant={input.trigger_type === 'inactivity' ? 'default' : 'outline'} size="sm"
            aria-pressed={input.trigger_type === 'inactivity'}
            onClick={() => setInput(prev => ({ ...prev, trigger_type: 'inactivity', delay_hours: prev.delay_hours ?? 24 }))}>
            Depois de X sem resposta
          </Button>
        </div>
      </div>

      {input.trigger_type === 'inactivity' && (
        <div className="space-y-1.5">
          <label htmlFor={delayId} className="text-xs font-medium text-muted-foreground">Prazo sem resposta (horas)</label>
          <input
            id={delayId}
            type="number" min={1}
            value={input.delay_hours ?? ''}
            onChange={e => setInput(prev => ({ ...prev, delay_hours: e.target.value === '' ? null : Number(e.target.value) }))}
            className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
          />
          <label htmlFor={repeatId} className="text-xs font-medium text-muted-foreground">Repetir a cada (horas, opcional)</label>
          <input
            id={repeatId}
            type="number" min={1}
            value={input.repeat_interval_hours ?? ''}
            onChange={e => setInput(prev => ({ ...prev, repeat_interval_hours: e.target.value === '' ? null : Number(e.target.value) }))}
            className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
          />
          <label htmlFor={maxAttemptsId} className="text-xs font-medium text-muted-foreground">Máximo de tentativas</label>
          <input
            id={maxAttemptsId}
            type="number" min={1}
            value={input.max_attempts}
            onChange={e => setInput(prev => ({ ...prev, max_attempts: Math.max(1, Number(e.target.value)) }))}
            className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
          />
        </div>
      )}

      <div className="space-y-1.5">
        <span className="text-xs font-medium text-muted-foreground">Canal</span>
        <div className="flex gap-2">
          <Button type="button" variant={input.channel_type === 'email' ? 'default' : 'outline'} size="sm"
            aria-pressed={input.channel_type === 'email'}
            onClick={() => setInput(prev => ({ ...prev, channel_type: 'email', instance_id: null }))}>
            E-mail
          </Button>
          <Button type="button" variant={input.channel_type === 'whatsapp' ? 'default' : 'outline'} size="sm"
            aria-pressed={input.channel_type === 'whatsapp'}
            onClick={() => setInput(prev => ({ ...prev, channel_type: 'whatsapp', email_config_id: null }))}>
            WhatsApp
          </Button>
        </div>
        <label htmlFor={channelSelectId} className="text-xs font-medium text-muted-foreground">
          {input.channel_type === 'email' ? 'Configuração de e-mail' : 'Conexão de WhatsApp'}
        </label>
        {input.channel_type === 'email' ? (
          <select
            id={channelSelectId}
            value={input.email_config_id ?? ''}
            onChange={e => setInput(prev => ({ ...prev, email_config_id: e.target.value || null }))}
            className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
          >
            <option value="">Selecione uma configuração</option>
            {emailConfigs.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        ) : (
          <select
            id={channelSelectId}
            value={input.instance_id ?? ''}
            onChange={e => setInput(prev => ({ ...prev, instance_id: e.target.value || null }))}
            className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
          >
            <option value="">Selecione uma conexão</option>
            {whatsappInstances.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        )}
      </div>

      <div className="space-y-1.5">
        <label htmlFor={messageId} className="text-xs font-medium text-muted-foreground">Mensagem</label>
        <textarea
          id={messageId}
          value={input.message_body}
          onChange={e => setInput(prev => ({ ...prev, message_body: e.target.value }))}
          rows={5}
          maxLength={FOLLOWUP_MESSAGE_MAX}
          placeholder="Ex.: Oi {nome}, tudo bem? Ainda tem interesse em avançar?"
          className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
        />
        {validationError && <p className="text-xs text-destructive">{validationError}</p>}
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={isSaving}>Cancelar</Button>
        <Button type="button" size="sm" onClick={() => onSave(input)} disabled={isSaving || validationError !== null}>
          Salvar
        </Button>
      </div>
    </div>
  )
}
