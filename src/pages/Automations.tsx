import { useState, useEffect, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  Robot,
  Plus,
  Lightning,
  Play,
  Pause,
  Trash,
  WhatsappLogo,
  EnvelopeSimple,
  Tag,
  ArrowsClockwise,
  UserCirclePlus,
  Clock,
  CheckCircle,
  X,
  CircleNotch,
  Info,
  ChatCircle,
  PencilSimple,
} from '@phosphor-icons/react'
import { supabase, db } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { CustomSelect } from '@/components/ui/custom-select'
import { CustomCalendar } from '@/components/ui/custom-calendar'
import type { DbTrigger, TriggerEventType, TriggerActionType, DbWhatsAppInstance, DbEmailConfig } from '@/types/database'

// ── Configuração de eventos ────────────────────────────────────────────────────
const EVENT_CONFIG: Record<TriggerEventType, { label: string; desc: string; icon: React.ElementType; color: string }> = {
  lead_created:        { label: 'Novo lead',           desc: 'Quando um lead é capturado',              icon: UserCirclePlus, color: 'text-brand-blue' },
  lead_status_changed: { label: 'Status mudou',        desc: 'Quando o status de um lead muda',         icon: ArrowsClockwise, color: 'text-amber-500' },
  scheduled:           { label: 'Agendado',             desc: 'Em um horário fixo (requer cron)',        icon: Clock, color: 'text-purple-500' },
  message_received:    { label: 'Mensagem recebida',   desc: 'Quando um lead envia mensagem WhatsApp',  icon: ChatCircle, color: 'text-green-500' },
}

// ── Configuração de ações ─────────────────────────────────────────────────────
const ACTION_CONFIG: Record<TriggerActionType, { label: string; desc: string; icon: React.ElementType; color: string }> = {
  send_whatsapp: { label: 'Enviar WhatsApp', desc: 'Mensagem pelo WhatsApp',        icon: WhatsappLogo, color: 'text-green-500' },
  send_email:    { label: 'Enviar Email',    desc: 'Mensagem por email',             icon: EnvelopeSimple, color: 'text-brand-blue' },
  add_tag:       { label: 'Adicionar tag',   desc: 'Tag no lead automaticamente',    icon: Tag, color: 'text-brand-cyan' },
  change_status: { label: 'Mudar status',    desc: 'Atualizar status do lead',       icon: ArrowsClockwise, color: 'text-amber-500' },
}

const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: 'novo', label: 'Novo' },
  { value: 'em_contato', label: 'Em contato' },
  { value: 'convertido', label: 'Convertido' },
  { value: 'descartado', label: 'Descartado' },
]

// Radix Select não aceita string vazia como value — usa sentinel 'any'
const STATUS_ANY = [
  { value: 'any', label: 'Qualquer status' },
  ...STATUS_OPTIONS.map(s => ({ value: s.value, label: s.label })),
]

const STATUS_OPTS = STATUS_OPTIONS.map(s => ({ value: s.value, label: s.label }))

const REPEAT_OPTIONS = [
  { value: 'once', label: 'Não repetir (uma vez)' },
  { value: 'daily', label: 'Diariamente' },
  { value: 'weekly', label: 'Semanalmente' },
]

// Converte string vazia ↔ sentinel para o CustomSelect
function toSel(v: string | undefined, sentinel = 'any') { return v || sentinel }
function fromSel(v: string, sentinel = 'any') { return v === sentinel ? '' : v }

// ── Helpers para inserção de variáveis ────────────────────────────────────────
function insertVar(
  ref: React.RefObject<HTMLTextAreaElement | HTMLInputElement>,
  currentValue: string,
  variable: string,
  setValue: (v: string) => void,
) {
  const el = ref.current
  if (!el) { setValue(currentValue + variable); return }
  const start = el.selectionStart ?? currentValue.length
  const end = el.selectionEnd ?? currentValue.length
  const newValue = currentValue.slice(0, start) + variable + currentValue.slice(end)
  setValue(newValue)
  requestAnimationFrame(() => {
    el.focus()
    el.setSelectionRange(start + variable.length, start + variable.length)
  })
}

// Serializa o payload com chaves ordenadas — para comparar gatilhos ignorando ordem das chaves
function normalizePayload(p: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(p).sort().reduce((acc, k) => { acc[k] = p[k]; return acc }, {} as Record<string, unknown>),
  )
}

function VarChips({ vars, onInsert }: { vars: string[]; onInsert: (v: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {vars.map(v => (
        <button
          key={v}
          type="button"
          onClick={() => onInsert(v)}
          className="px-2 py-0.5 rounded-lg bg-brand-blue/10 hover:bg-brand-blue/20 active:scale-95 text-brand-blue text-[11px] font-mono border border-brand-blue/20 transition-all"
        >
          {v}
        </button>
      ))}
    </div>
  )
}

// ── Formulário de criação / edição ────────────────────────────────────────────
function TriggerModal({ initial, onClose, onSuccess }: {
  initial?: DbTrigger
  onClose: () => void
  onSuccess: () => void
}) {
  const { org } = useOrg()
  const isEdit = !!initial
  const [step, setStep] = useState(0)
  const [name, setName] = useState(initial?.name ?? '')
  const [eventType, setEventType] = useState<TriggerEventType>(initial?.event_type ?? 'lead_created')
  const [actionType, setActionType] = useState<TriggerActionType>(initial?.action_type ?? 'add_tag')
  const [actionPayload, setActionPayload] = useState<Record<string, string>>(
    (initial?.action_payload as Record<string, string>) ?? {},
  )
  const [conditions, setConditions] = useState<Record<string, string>>(
    (initial?.conditions as Record<string, string>) ?? {},
  )
  const [loading, setLoading] = useState(false)
  const [waInstances, setWaInstances] = useState<DbWhatsAppInstance[]>([])
  const [emailConfigs, setEmailConfigs] = useState<DbEmailConfig[]>([])

  // Tags da org — alimenta o filtro "tag_contains" das condições
  const { data: allOrgTags = [] } = useQuery<string[]>({
    queryKey: ['leads-tags', org?.id],
    queryFn: async () => {
      const { data } = await supabase.from('leads').select('tags').not('tags', 'eq', '{}')
      const set = new Set<string>()
      for (const row of (data ?? []) as { tags: string[] }[]) {
        for (const t of row.tags ?? []) set.add(t)
      }
      return Array.from(set).sort()
    },
    enabled: !!org?.id,
  })

  const waMessageRef = useRef<HTMLTextAreaElement>(null)
  const emailSubjectRef = useRef<HTMLInputElement>(null)
  const emailMessageRef = useRef<HTMLTextAreaElement>(null)

  const waVars = ['{nome}', '{email}', '{telefone}', ...(eventType === 'message_received' ? ['{mensagem}'] : [])]
  const emailVars = ['{nome}', '{email}']

  const steps = ['Evento', 'Ação', 'Configurar']

  useEffect(() => {
    supabase.from('whatsapp_instances').select('id,instance_name,phone_number,status').eq('status', 'connected')
      .then(({ data }) => setWaInstances((data ?? []) as DbWhatsAppInstance[]))
    supabase.from('email_configs').select('id,name,from_email')
      .then(({ data }) => setEmailConfigs((data ?? []) as DbEmailConfig[]))
  }, [])

  // Garante que change_status sempre tem um valor padrão ao entrar no step 3
  useEffect(() => {
    if (step === 2 && actionType === 'change_status' && !actionPayload.status) {
      setActionPayload(p => ({ ...p, status: 'em_contato' }))
    }
  }, [step, actionType]) // eslint-disable-line react-hooks/exhaustive-deps

  async function handleSave() {
    if (!name.trim()) { toast.error('Dê um nome ao gatilho'); return }
    if (actionType === 'send_whatsapp') {
      if (!actionPayload.instance_id) {
        toast.error(waInstances.length === 0
          ? 'Conecte uma instância WhatsApp em Conexões antes de criar este gatilho'
          : 'Selecione uma instância WhatsApp')
        return
      }
      if (!actionPayload.message?.trim()) { toast.error('Digite a mensagem do WhatsApp'); return }
    }
    if (actionType === 'send_email') {
      if (!actionPayload.email_config_id) {
        toast.error(emailConfigs.length === 0
          ? 'Configure uma conta de email em Conexões antes de criar este gatilho'
          : 'Selecione uma conta de email')
        return
      }
      if (!actionPayload.subject?.trim()) { toast.error('Digite o assunto do email'); return }
      if (!actionPayload.message?.trim()) { toast.error('Digite o corpo do email'); return }
    }
    if (actionType === 'add_tag' && !actionPayload.tag?.trim()) {
      toast.error('Digite o nome da tag'); return
    }
    setLoading(true)
    try {
      // Bloqueia gatilho duplicado — mesmo evento + ação + configuração idêntica
      const { data: existing } = await supabase
        .from('triggers')
        .select('id, action_payload')
        .eq('org_id', org!.id)
        .eq('event_type', eventType)
        .eq('action_type', actionType)
      const existingRows = (existing ?? []) as { id: string; action_payload: Record<string, unknown> | null }[]
      const normalized = normalizePayload(actionPayload)
      const dup = existingRows.find(t =>
        t.id !== initial?.id &&
        normalizePayload(t.action_payload ?? {}) === normalized,
      )
      if (dup) {
        toast.error('Já existe um gatilho idêntico — mesmo evento, ação e configuração.')
        setLoading(false)
        return
      }

      if (isEdit) {
        const { error } = await db.from('triggers').update({
          name: name.trim(),
          event_type: eventType,
          action_type: actionType,
          action_payload: actionPayload,
          conditions,
        }).eq('id', initial!.id)
        if (error) throw error
        toast.success('Gatilho atualizado!')
      } else {
        const { error } = await db.from('triggers').insert({
          org_id: org!.id,
          name: name.trim(),
          event_type: eventType,
          action_type: actionType,
          action_payload: actionPayload,
          conditions,
          enabled: true,
        })
        if (error) throw error
        toast.success('Gatilho criado!')
      }
      onSuccess()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao salvar')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg bg-card rounded-3xl shadow-2xl overflow-hidden animate-scale-in max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex-shrink-0 flex items-center justify-between px-6 pt-5 pb-4 border-b">
          <div>
            <h3 className="font-bold">{isEdit ? 'Editar gatilho' : 'Novo gatilho'}</h3>
            <p className="text-xs text-muted-foreground mt-0.5">Etapa {step + 1} de {steps.length}</p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground transition-colors"><X size={16} /></button>
        </div>

        {/* Steps indicator */}
        <div className="flex-shrink-0 flex px-6 pt-4 gap-2">
          {steps.map((_, i) => (
            <div key={i} className={`flex-1 h-1 rounded-full transition-all ${i <= step ? 'bg-brand-blue' : 'bg-muted'}`} />
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4 min-h-[260px]">

          {/* Step 0: Evento */}
          {step === 0 && (
            <>
              <p className="text-sm text-muted-foreground">Quando deve o gatilho ser acionado?</p>
              <div className="space-y-2">
                {(Object.entries(EVENT_CONFIG) as [TriggerEventType, typeof EVENT_CONFIG[TriggerEventType]][]).map(([key, cfg]) => {
                  const Icon = cfg.icon
                  const selected = eventType === key
                  return (
                    <button key={key} type="button" onClick={() => setEventType(key)}
                      className={`w-full flex items-center gap-3 p-3.5 rounded-2xl border-2 text-left transition-all ${selected ? 'border-brand-blue bg-brand-blue/5' : 'border-border hover:border-muted-foreground/30'}`}
                    >
                      <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${selected ? 'bg-brand-blue' : 'bg-muted'}`}>
                        <Icon size={18} className={selected ? 'text-white' : 'text-muted-foreground'} weight="fill" />
                      </div>
                      <div>
                        <p className="text-sm font-semibold">{cfg.label}</p>
                        <p className="text-xs text-muted-foreground">{cfg.desc}</p>
                      </div>
                      {selected && <CheckCircle size={18} className="ml-auto text-brand-blue" weight="fill" />}
                    </button>
                  )
                })}
              </div>
              {eventType === 'lead_status_changed' && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Status anterior (opcional — vazio = qualquer)</Label>
                    <CustomSelect
                      value={toSel(conditions.from_status)}
                      onValueChange={v => setConditions(p => ({ ...p, from_status: fromSel(v) }))}
                      options={STATUS_ANY}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Novo status (opcional — vazio = qualquer)</Label>
                    <CustomSelect
                      value={toSel(conditions.to_status)}
                      onValueChange={v => setConditions(p => ({ ...p, to_status: fromSel(v) }))}
                      options={STATUS_ANY}
                    />
                  </div>
                </div>
              )}

              {allOrgTags.length > 0 && (
                <div className="space-y-1.5">
                  <Label className="text-xs">Filtrar por tag <span className="text-muted-foreground font-normal">(opcional)</span></Label>
                  <CustomSelect
                    value={toSel(conditions.tag_contains)}
                    onValueChange={v => setConditions(p => ({ ...p, tag_contains: fromSel(v) }))}
                    options={[{ value: 'any', label: 'Qualquer tag' }, ...allOrgTags.map(t => ({ value: t, label: t }))]}
                  />
                  <p className="text-[10px] text-muted-foreground">
                    O gatilho só dispara se o lead tiver essa tag. Útil para campanhas segmentadas.
                  </p>
                </div>
              )}

              {eventType === 'scheduled' && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Quando executar *</Label>
                    <CustomCalendar
                      withTime
                      value={conditions.run_at ?? ''}
                      onChange={v => setConditions(p => ({ ...p, run_at: v }))}
                      placeholder="Selecionar data e horário"
                      minDate={new Date()}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Repetir</Label>
                    <CustomSelect
                      value={toSel(conditions.repeat, 'once')}
                      onValueChange={v => setConditions(p => ({ ...p, repeat: fromSel(v, 'once') }))}
                      options={REPEAT_OPTIONS}
                    />
                  </div>
                </div>
              )}
            </>
          )}

          {/* Step 1: Ação */}
          {step === 1 && (
            <>
              <p className="text-sm text-muted-foreground">O que deve acontecer quando o gatilho for acionado?</p>
              <div className="space-y-2">
                {(Object.entries(ACTION_CONFIG) as [TriggerActionType, typeof ACTION_CONFIG[TriggerActionType]][]).map(([key, cfg]) => {
                  const Icon = cfg.icon
                  const selected = actionType === key
                  return (
                    <button key={key} type="button" onClick={() => { if (key !== actionType) { setActionType(key); setActionPayload({}) } }}
                      className={`w-full flex items-center gap-3 p-3.5 rounded-2xl border-2 text-left transition-all ${selected ? 'border-brand-blue bg-brand-blue/5' : 'border-border hover:border-muted-foreground/30'}`}
                    >
                      <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${selected ? 'bg-brand-blue' : 'bg-muted'}`}>
                        <Icon size={18} className={selected ? 'text-white' : cfg.color} weight="fill" />
                      </div>
                      <div>
                        <p className="text-sm font-semibold">{cfg.label}</p>
                        <p className="text-xs text-muted-foreground">{cfg.desc}</p>
                      </div>
                      {selected && <CheckCircle size={18} className="ml-auto text-brand-blue" weight="fill" />}
                    </button>
                  )
                })}
              </div>
            </>
          )}

          {/* Step 2: Configurar + Nome */}
          {step === 2 && (
            <>
              <div className="space-y-1.5">
                <Label>Nome do gatilho *</Label>
                <Input value={name} onChange={e => setName(e.target.value)} placeholder="Ex: Boas-vindas para novo lead" autoFocus />
              </div>

              {actionType === 'send_whatsapp' && (
                <>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Instância WhatsApp</Label>
                    {waInstances.length === 0 ? (
                      <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
                        Nenhuma instância conectada. Conecte uma em Conexões primeiro.
                      </p>
                    ) : (
                      <CustomSelect
                        value={actionPayload.instance_id ?? ''}
                        onValueChange={v => setActionPayload(p => ({ ...p, instance_id: v }))}
                        placeholder="Selecione uma instância..."
                        options={waInstances.map(i => ({
                          value: i.id,
                          label: i.instance_name,
                          sublabel: i.phone_number ? `+${i.phone_number}` : undefined,
                        }))}
                      />
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Mensagem</Label>
                    <textarea
                      ref={waMessageRef}
                      rows={4}
                      value={actionPayload.message ?? ''}
                      onChange={e => setActionPayload(p => ({ ...p, message: e.target.value }))}
                      placeholder={eventType === 'message_received' ? `Olá {nome}, recebi sua mensagem: "{mensagem}". Em breve retorno!` : `Olá {nome}, tudo bem? Vi que você tem interesse em...`}
                      className="w-full border border-input rounded-xl px-4 py-3 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 resize-none"
                    />
                    <VarChips
                      vars={waVars}
                      onInsert={v => insertVar(waMessageRef as React.RefObject<HTMLTextAreaElement | HTMLInputElement>, actionPayload.message ?? '', v, msg => setActionPayload(p => ({ ...p, message: msg })))}
                    />
                  </div>
                  <div className="flex items-start gap-2 p-3 bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 rounded-xl text-xs text-blue-700 dark:text-blue-400">
                    <Info size={13} className="flex-shrink-0 mt-0.5" weight="fill" />
                    <span>O gatilho envia a mensagem automaticamente. Para ver as respostas dos leads, ative o módulo de Inbox quando disponível.</span>
                  </div>
                </>
              )}

              {actionType === 'send_email' && (
                <>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Conta de email</Label>
                    {emailConfigs.length === 0 ? (
                      <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
                        Nenhuma conta de email configurada. Configure em Conexões primeiro.
                      </p>
                    ) : (
                      <CustomSelect
                        value={actionPayload.email_config_id ?? ''}
                        onValueChange={v => setActionPayload(p => ({ ...p, email_config_id: v }))}
                        placeholder="Selecione uma conta..."
                        options={emailConfigs.map(c => ({
                          value: c.id,
                          label: c.name,
                          sublabel: c.from_email,
                        }))}
                      />
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Assunto</Label>
                    <Input
                      ref={emailSubjectRef}
                      value={actionPayload.subject ?? ''}
                      onChange={e => setActionPayload(p => ({ ...p, subject: e.target.value }))}
                      placeholder={`Olá {nome}, temos uma oferta para você`}
                    />
                    <VarChips
                      vars={emailVars}
                      onInsert={v => insertVar(emailSubjectRef as React.RefObject<HTMLTextAreaElement | HTMLInputElement>, actionPayload.subject ?? '', v, s => setActionPayload(p => ({ ...p, subject: s })))}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Mensagem</Label>
                    <textarea
                      ref={emailMessageRef}
                      rows={4}
                      value={actionPayload.message ?? ''}
                      onChange={e => setActionPayload(p => ({ ...p, message: e.target.value }))}
                      placeholder={`Olá {nome}, ...`}
                      className="w-full border border-input rounded-xl px-4 py-3 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 resize-none"
                    />
                    <VarChips
                      vars={emailVars}
                      onInsert={v => insertVar(emailMessageRef as React.RefObject<HTMLTextAreaElement | HTMLInputElement>, actionPayload.message ?? '', v, msg => setActionPayload(p => ({ ...p, message: msg })))}
                    />
                  </div>
                </>
              )}

              {actionType === 'add_tag' && (
                <div className="space-y-1.5">
                  <Label className="text-xs">Tag a adicionar</Label>
                  <Input value={actionPayload.tag ?? ''} onChange={e => setActionPayload(p => ({ ...p, tag: e.target.value }))} placeholder="Ex: lead-quente" />
                </div>
              )}

              {actionType === 'change_status' && (
                <div className="space-y-1.5">
                  <Label className="text-xs">Novo status</Label>
                  <CustomSelect
                    value={actionPayload.status ?? 'em_contato'}
                    onValueChange={v => setActionPayload(p => ({ ...p, status: v }))}
                    options={STATUS_OPTS}
                  />
                </div>
              )}

              {eventType === 'scheduled' && (
                <div className="flex items-start gap-2 p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl text-xs text-amber-700 dark:text-amber-400">
                  <Info size={13} className="flex-shrink-0 mt-0.5" weight="fill" />
                  <span>Gatilhos agendados requerem pg_cron ativado no Supabase. Configure via Dashboard → Database → Extensions.</span>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex-shrink-0 border-t px-6 py-4 flex justify-between">
          <Button variant="ghost" onClick={onClose} className="text-muted-foreground">Cancelar</Button>
          <div className="flex gap-2">
            {step > 0 && <Button variant="outline" onClick={() => setStep(s => s - 1)}>← Voltar</Button>}
            {step < steps.length - 1
              ? <Button onClick={() => {
                  if (step === 0 && eventType === 'scheduled' && !conditions.run_at) {
                    toast.error('Selecione uma data e horário para o gatilho agendado'); return
                  }
                  setStep(s => s + 1)
                }} className="btn-shimmer">Próximo →</Button>
              : <Button onClick={handleSave} disabled={loading} className="btn-shimmer">
                  {loading ? <CircleNotch size={14} className="animate-spin mr-1" /> : null}
                  {isEdit ? 'Salvar alterações' : 'Salvar gatilho'}
                </Button>
            }
          </div>
        </div>
      </div>
    </div>
  )
}

// ── Página principal ──────────────────────────────────────────────────────────
export default function AutomationsPage() {
  const { org } = useOrg()
  const qc = useQueryClient()
  // null = fechado · 'new' = criar · DbTrigger = editar
  const [modal, setModal] = useState<DbTrigger | 'new' | null>(null)

  const { data: triggers, isLoading } = useQuery<DbTrigger[]>({
    queryKey: ['triggers', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('triggers').select('*').order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as DbTrigger[]
    },
    enabled: !!org?.id,
  })

  const toggleMutation = useMutation({
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      const { error } = await db.from('triggers').update({ enabled }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['triggers'] }),
    onError: () => toast.error('Erro ao atualizar gatilho'),
  })

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await db.from('triggers').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['triggers'] })
      toast.success('Gatilho removido')
    },
    onError: () => toast.error('Erro ao remover gatilho'),
  })

  return (
    <div className="space-y-6">
      {modal && (
        <TriggerModal
          initial={modal === 'new' ? undefined : modal}
          onClose={() => setModal(null)}
          onSuccess={() => { qc.invalidateQueries({ queryKey: ['triggers'] }); setModal(null) }}
        />
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold">Automações</h2>
          <p className="text-sm text-muted-foreground mt-1">
            {triggers?.length ?? 0} gatilho{(triggers?.length ?? 0) !== 1 ? 's' : ''} configurado{(triggers?.length ?? 0) !== 1 ? 's' : ''}
          </p>
        </div>
        <Button onClick={() => setModal('new')} className="btn-shimmer">
          <Plus size={16} /> Novo gatilho
        </Button>
      </div>

      {/* Explicação rápida */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {[
          { icon: Lightning, color: 'text-brand-blue', bg: 'bg-brand-blue/10', title: 'Evento', desc: 'O que aciona o gatilho: novo lead, mudança de status ou agendamento.' },
          { icon: ArrowsClockwise, color: 'text-brand-cyan', bg: 'bg-brand-cyan/10', title: 'Condição', desc: 'Filtros opcionais: qual status, categoria de lead, cidade etc.' },
          { icon: CheckCircle, color: 'text-green-500', bg: 'bg-green-100 dark:bg-green-950/40', title: 'Ação', desc: 'O que acontece: enviar mensagem, adicionar tag ou mudar status.' },
        ].map(({ icon: Icon, color, bg, title, desc }) => (
          <div key={title} className="p-4 rounded-2xl border bg-card flex items-start gap-3">
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${bg}`}>
              <Icon size={18} className={color} weight="fill" />
            </div>
            <div>
              <p className="text-sm font-semibold">{title}</p>
              <p className="text-xs text-muted-foreground mt-0.5">{desc}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Lista de gatilhos */}
      {isLoading ? (
        <div className="flex justify-center py-16"><CircleNotch size={28} className="animate-spin text-muted-foreground/40" /></div>
      ) : triggers?.length === 0 ? (
        <div className="text-center py-20 border-2 border-dashed rounded-3xl">
          <Robot size={40} className="mx-auto mb-3 text-muted-foreground/30" weight="duotone" />
          <p className="font-semibold text-muted-foreground">Nenhum gatilho criado</p>
          <p className="text-sm text-muted-foreground/60 mt-1">Crie seu primeiro gatilho para automatizar ações com leads.</p>
          <Button onClick={() => setModal('new')} className="mt-4 btn-shimmer"><Plus size={14} /> Criar primeiro gatilho</Button>
        </div>
      ) : (
        <div className="space-y-3">
          {triggers?.map(trigger => {
            const evtCfg = EVENT_CONFIG[trigger.event_type]
            const actCfg = ACTION_CONFIG[trigger.action_type]
            const EvtIcon = evtCfg.icon
            const ActIcon = actCfg.icon
            return (
              <div key={trigger.id} className={`flex items-center gap-4 p-4 rounded-2xl border bg-card transition-all ${!trigger.enabled ? 'opacity-50' : ''}`}>
                {/* Evento */}
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <div className="w-8 h-8 rounded-xl bg-muted flex items-center justify-center flex-shrink-0">
                    <EvtIcon size={16} className={evtCfg.color} weight="fill" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{trigger.name}</p>
                    <p className="text-xs text-muted-foreground">{evtCfg.label} → {actCfg.label}</p>
                  </div>
                </div>

                {/* Ação badge */}
                <div className="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-muted text-xs font-semibold text-muted-foreground">
                  <ActIcon size={12} className={actCfg.color} weight="fill" />
                  {actCfg.label}
                </div>

                {/* Run count */}
                <div className="hidden sm:block text-xs text-muted-foreground text-center min-w-[60px]">
                  <p className="font-bold text-sm">{trigger.run_count}</p>
                  <p>execuções</p>
                </div>

                {/* Actions */}
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  <button
                    onClick={() => toggleMutation.mutate({ id: trigger.id, enabled: !trigger.enabled })}
                    className={`p-2 rounded-xl transition-colors ${trigger.enabled ? 'text-green-600 hover:bg-green-100 dark:hover:bg-green-950/40' : 'text-muted-foreground hover:bg-muted'}`}
                    title={trigger.enabled ? 'Pausar' : 'Ativar'}
                  >
                    {trigger.enabled ? <Pause size={15} weight="fill" /> : <Play size={15} weight="fill" />}
                  </button>
                  <button
                    onClick={() => setModal(trigger)}
                    className="p-2 rounded-xl text-muted-foreground hover:text-brand-blue hover:bg-brand-blue/10 transition-colors"
                    title="Editar"
                  >
                    <PencilSimple size={15} />
                  </button>
                  <button
                    onClick={() => deleteMutation.mutate(trigger.id)}
                    className="p-2 rounded-xl text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                    title="Remover"
                  >
                    <Trash size={15} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
