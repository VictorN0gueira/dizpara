import { useId, useState } from 'react'
import { Button } from '@/shared/ui/button'
import { CustomSelect } from '@/shared/ui/custom-select'
import {
  FOLLOWUP_MESSAGE_MAX,
  validateFollowupRuleInput,
  type FollowupRuleInput,
} from './pipelineFollowupRules'

type Option = { id: string; label: string }
type WhatsappInstanceOption = Option & { provider: string }
type TemplateOption = Option & { instance_id: string; status: string }

// Radix Select reserva value="" pro placeholder interno -- sentinela
// '__none__' pra representar "nada selecionado", mesmo padrão já usado em
// Leads.tsx/Radar.tsx/CampaignCreateModal.tsx/FlowConfigPanel.tsx.
const NONE = '__none__'

type Props = {
  initial: FollowupRuleInput
  isSaving: boolean
  emailConfigs: Option[]
  whatsappInstances: WhatsappInstanceOption[]
  templates: TemplateOption[]
  onSave: (input: FollowupRuleInput) => void
  onCancel: () => void
}

export function PipelineFollowupRuleForm({ initial, isSaving, emailConfigs, whatsappInstances, templates, onSave, onCancel }: Props) {
  const [input, setInput] = useState<FollowupRuleInput>(initial)
  const baseId = useId()
  const messageId = `${baseId}-message`
  const delayId = `${baseId}-delay`
  const repeatId = `${baseId}-repeat`
  const maxAttemptsId = `${baseId}-max-attempts`

  const selectedInstance = whatsappInstances.find(i => i.id === input.instance_id)
  const isMetaInstance = input.channel_type === 'whatsapp' && selectedInstance?.provider === 'meta_official'
  const templatesForInstance = templates.filter(t => t.instance_id === input.instance_id)
  const validationError = validateFollowupRuleInput(input, isMetaInstance)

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
            onClick={() => setInput(prev => ({ ...prev, channel_type: 'email', instance_id: null, whatsapp_template_id: null }))}>
            E-mail
          </Button>
          <Button type="button" variant={input.channel_type === 'whatsapp' ? 'default' : 'outline'} size="sm"
            aria-pressed={input.channel_type === 'whatsapp'}
            onClick={() => setInput(prev => ({ ...prev, channel_type: 'whatsapp', email_config_id: null }))}>
            WhatsApp
          </Button>
        </div>

        {input.channel_type === 'email' ? (
          <div className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Configuração de e-mail</span>
            <CustomSelect
              value={input.email_config_id ?? NONE}
              onValueChange={v => setInput(prev => ({ ...prev, email_config_id: v === NONE ? null : v }))}
              placeholder="Selecione uma configuração"
              options={[
                { value: NONE, label: 'Selecione uma configuração', disabled: true },
                ...emailConfigs.map(c => ({ value: c.id, label: c.label })),
              ]}
            />
          </div>
        ) : (
          <>
            <div className="space-y-1">
              <span className="text-xs font-medium text-muted-foreground">API e conexão de WhatsApp</span>
              <CustomSelect
                value={input.instance_id ?? NONE}
                onValueChange={v => setInput(prev => ({
                  ...prev,
                  instance_id: v === NONE ? null : v,
                  // Trocar de instância pode sair de uma Meta pra uma não-oficial
                  // (ou vice-versa) -- o template só faz sentido pra Meta.
                  whatsapp_template_id: whatsappInstances.find(i => i.id === v)?.provider === 'meta_official' ? prev.whatsapp_template_id : null,
                }))}
                placeholder="Selecione uma conexão"
                options={[
                  { value: NONE, label: 'Selecione uma conexão', disabled: true },
                  ...whatsappInstances.map(i => ({
                    value: i.id,
                    label: i.label,
                    sublabel: i.provider === 'meta_official' ? 'API oficial (Meta)' : 'API não-oficial',
                  })),
                ]}
              />
            </div>

            {isMetaInstance && (
              <div className="rounded-xl border p-3 space-y-2">
                <p className="text-xs font-semibold">
                  Template aprovado{input.trigger_type === 'immediate' && ' (opcional)'}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {input.trigger_type === 'inactivity'
                    ? 'A API oficial (Meta) só entrega texto livre a leads que responderam nas últimas 24h. Um follow-up por inatividade dispara sempre FORA dessa janela — por isso é obrigatório um template aprovado aqui.'
                    : 'Sem template, esta mensagem só é entregue se o lead respondeu nas últimas 24h (o sistema verifica isso no momento do envio) — fora dessa janela, o envio falha sem custo. Com um template aprovado, a entrega funciona a qualquer hora.'}
                </p>
                <p className="text-[11px] text-amber-700 dark:text-amber-500">
                  Desde 1º/out/2026 a Meta cobra por mensagem de atendimento e por template dentro da cota grátis de 1.000/mês por WABA (você paga direto à Meta, sem repasse da DizPara) — acompanhe o consumo em Conexões. Isso é separado do limite de envios mensais do seu plano DizPara.
                </p>
                <CustomSelect
                  value={input.whatsapp_template_id ?? NONE}
                  onValueChange={v => setInput(prev => ({ ...prev, whatsapp_template_id: v === NONE ? null : v }))}
                  placeholder="Selecione um template"
                  options={[
                    { value: NONE, label: 'Sem template (texto livre)' },
                    ...templatesForInstance.map(t => ({
                      value: t.id,
                      label: t.label,
                      sublabel: t.status === 'pending' ? 'Em análise pela Meta' : undefined,
                    })),
                  ]}
                />
              </div>
            )}
          </>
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
        {isMetaInstance && input.whatsapp_template_id && (
          <p className="text-[11px] text-muted-foreground">
            Com um template escolhido, o texto enviado é o do template aprovado — esta mensagem fica só como anotação interna.
          </p>
        )}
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
