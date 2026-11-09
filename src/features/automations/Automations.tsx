import { useState, useEffect, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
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
  PencilSimple,
  ClipboardText,
  TagChevron,
  Note,
  Globe,
  UsersThree,
  TrendUp,
  Minus,
  Sparkle,
  Lock,
  ShieldCheck,
  CaretDown,
  CaretUp,
  TestTube,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { getWaInstanceDisplayName } from '@/shared/lib/wa-instance-display'
import { fetchAllOrgTags } from '@/shared/lib/tags'
import { AUTOMATION_WHATSAPP_VARIABLES, AUTOMATION_EMAIL_VARIABLES, AUTOMATION_NOTE_VARIABLES } from '@/shared/lib/messageVariables'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { CustomSelect } from '@/shared/ui/custom-select'
import { CustomCalendar } from '@/shared/ui/custom-calendar'
import type { DbTrigger, TriggerAction, TriggerEventType, TriggerActionType, DbWhatsAppInstance, DbEmailConfig, DbWhatsappGroup, DbWhatsAppTemplate } from '@/shared/types/database'
import { AUTOMATION_TEMPLATES, type AutomationTemplate } from '@/shared/data/automationTemplates'
import { asWhatsAppActionPayload, type WhatsAppActionPayload } from '@/features/automations/lib/whatsappActionPayload'
// Bloco 8b (Fase 3): reusa o mesmo pipeline de template Meta que campanhas
// (Bloco 6b-1) e sequência (Bloco 8a) já usam -- nunca duplicar a lógica de
// parse/bindings/modo aqui.
import { parseTemplateComponents } from '@/shared/lib/whatsappTemplate/parse'
import { deriveBindingSlots, defaultBindings, validateBindings, type TemplateBindings } from '@/shared/lib/whatsappTemplate/bindings'
import { MetaModeSelector } from '@/features/campaigns/components/wizard/meta/MetaModeSelector'
import { TemplateBindingsForm } from '@/features/campaigns/components/wizard/meta/TemplateBindingsForm'
import FlowAutomationsList from '@/features/automations/components/flow-editor/FlowAutomationsList'
import { TestTriggerModal } from '@/features/automations/components/TestTriggerModal'
import { FlowEditor } from '@/features/automations/components/flow-editor/FlowEditor'
import { FlowVersionHistoryPanel } from '@/features/automations/components/flow-editor/FlowVersionHistoryPanel'
import type { FlowAutomation, FlowNode, FlowEdge } from '@/features/automations/components/flow-editor/types'

// ── Configuração de eventos ────────────────────────────────────────────────────
const EVENT_CONFIG: Record<TriggerEventType, { label: string; desc: string; icon: React.ElementType; color: string }> = {
  lead_created:        { label: 'Novo lead',              desc: 'Quando um lead é capturado',                       icon: UserCirclePlus, color: 'text-brand-blue' },
  lead_status_changed: { label: 'Status mudou',           desc: 'Quando o status de um lead muda',                  icon: ArrowsClockwise, color: 'text-amber-500' },
  scheduled:           { label: 'Agendado',               desc: 'Em um horário fixo (requer cron)',                 icon: Clock, color: 'text-purple-500' },
  form_submitted:      { label: 'Formulário enviado',     desc: 'Quando alguém preenche um formulário de captura',  icon: ClipboardText, color: 'text-teal-500' },
  tag_added:           { label: 'Tag adicionada',         desc: 'Quando uma tag específica é adicionada ao lead',   icon: TagChevron, color: 'text-cyan-500' },
  message_received:    { label: 'Mensagem recebida',      desc: 'Quando o lead responde uma mensagem de WhatsApp',  icon: WhatsappLogo,  color: 'text-green-500' },
}

// ── Configuração de ações ─────────────────────────────────────────────────────
export const ACTION_CONFIG: Record<TriggerActionType, { label: string; desc: string; icon: React.ElementType; color: string; plan?: string; onlyEvents?: TriggerEventType[] }> = {
  send_whatsapp:   { label: 'Enviar WhatsApp',    desc: 'Mensagem pelo WhatsApp',                       icon: WhatsappLogo,   color: 'text-green-500' },
  send_email:      { label: 'Enviar Email',       desc: 'Mensagem por email',                           icon: EnvelopeSimple, color: 'text-brand-blue' },
  add_tag:         { label: 'Adicionar tag',      desc: 'Tag no lead automaticamente',                  icon: Tag,            color: 'text-brand-cyan' },
  change_status:   { label: 'Mudar status',       desc: 'Atualizar status do lead',                     icon: ArrowsClockwise,color: 'text-amber-500' },
  remove_tag:      { label: 'Remover tag',        desc: 'Remove uma tag do lead',                       icon: Minus,          color: 'text-red-400' },
  add_note:        { label: 'Adicionar nota',     desc: 'Registra uma nota automática no lead',         icon: Note,           color: 'text-yellow-500' },
  send_webhook:    { label: 'Enviar webhook',     desc: 'POST para URL externa (Zapier, n8n, Make…)',   icon: Globe,          color: 'text-violet-500' },
  assign_to_group: { label: 'Adicionar ao grupo', desc: 'Coloca o lead em um grupo',                   icon: UsersThree,     color: 'text-brand-cyan' },
  update_score:    { label: 'Atualizar score',    desc: 'Define ou incrementa o score do lead (0–100)', icon: TrendUp,        color: 'text-lime-500' },
  ai_qualify_lead: {
    label: 'Qualificar por IA',
    desc: 'Analisa a resposta do WhatsApp com IA e qualifica leads com interesse genuíno',
    icon: Sparkle,
    color: 'text-violet-500',
    plan: 'pro',
    onlyEvents: ['message_received'],
  },
}

// Achado MEDIUM dos reviews: mesma classe de drift motor-clássico vs.
// motor-PLUS já documentada no CLAUDE.md (Fase 23.7) -- faltava 'vendido'
// aqui, já presente em LEAD_STATUSES (flow-editor/types.ts). O backend
// (trigger-processor) já aceita 'vendido' e qualquer estágio customizado
// (isAllowedLeadStatus) -- esta lista continua fixa nos 5 de sistema
// (estágios customizados ficam pra uma tarefa própria de UI dinâmica).
export const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: 'novo', label: 'Novo' },
  { value: 'em_contato', label: 'Em contato' },
  { value: 'qualificado', label: 'Qualificado' },
  { value: 'descartado', label: 'Descartado' },
  { value: 'vendido', label: 'Vendido' },
]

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

const SCORE_OPS = [
  { value: 'set',       label: 'Definir como (absoluto)' },
  { value: 'increment', label: 'Incrementar (+)' },
  { value: 'decrement', label: 'Decrementar (-)' },
]

function toSel(v: string | undefined, sentinel = 'any') { return v || sentinel }
function fromSel(v: string, sentinel = 'any') { return v === sentinel ? '' : v }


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

// ── Modal de criação / edição ─────────────────────────────────────────────────
function TriggerModal({ initial, prefill, onClose, onSuccess }: {
  initial?: DbTrigger
  prefill?: AutomationTemplate
  onClose: () => void
  onSuccess: () => void
}) {
  const { org, canUseWhatsApp } = useOrg()
  // 'inicial' tem 100 qualificações IA/semana (migration 099 — ai_quota_limit_for_plan)
  const isAiAllowed = ['inicial', 'pro', 'business'].includes(org?.plan ?? '')
  const isEdit = !!initial
  const [step, setStep] = useState(0)
  const [name, setName] = useState(initial?.name ?? prefill?.suggested_name ?? '')
  const [eventType, setEventType] = useState<TriggerEventType>(initial?.event_type ?? prefill?.event_type ?? 'lead_created')
  const [conditions, setConditions] = useState<Record<string, string>>(
    (initial?.conditions as Record<string, string>) ??
    (prefill?.conditions as Record<string, string>) ??
    {},
  )

  // Multi-action: lista ordenada de tipos de ação selecionados
  const [selectedActions, setSelectedActions] = useState<TriggerActionType[]>(() => {
    if ((initial?.actions?.length ?? 0) > 0) {
      return (initial!.actions as TriggerAction[]).map(a => a.action_type)
    }
    if (initial?.action_type) return [initial.action_type]
    if (prefill?.action_type) return [prefill.action_type]
    return ['add_tag']
  })

  // Payload por tipo de ação
  const [actionPayloads, setActionPayloads] = useState<Partial<Record<TriggerActionType, Record<string, string>>>>(() => {
    const map: Partial<Record<TriggerActionType, Record<string, string>>> = {}
    if ((initial?.actions?.length ?? 0) > 0) {
      for (const a of (initial!.actions as TriggerAction[])) {
        map[a.action_type] = a.action_payload as Record<string, string>
      }
    } else if (initial?.action_type) {
      map[initial.action_type] = (initial.action_payload as Record<string, string>) ?? {}
    } else if (prefill?.action_type) {
      map[prefill.action_type] = (prefill.action_payload as Record<string, string>) ?? {}
    }
    return map
  })

  // Ação expandida no step 2 (para configurar uma de cada vez)
  const [expandedAction, setExpandedAction] = useState<TriggerActionType | null>(null)

  const [loading, setLoading] = useState(false)
  const [waInstances, setWaInstances] = useState<DbWhatsAppInstance[]>([])
  // Fase 26.10: waInstances agora traz todas as instâncias (ver load acima);
  // esta é a lista restrita usada pra validação e pra oferecer NOVAS escolhas.
  const connectedWaInstances = waInstances.filter(i => i.status === 'connected')
  const [emailConfigs, setEmailConfigs] = useState<DbEmailConfig[]>([])
  const [groups, setGroups] = useState<{ id: string; name: string; color: string }[]>([])
  const [captureForms, setCaptureForms] = useState<{ id: string; title: string }[]>([])
  const [whatsappGroups, setWhatsappGroups] = useState<DbWhatsappGroup[]>([])

  function handleEventTypeChange(et: TriggerEventType) {
    setEventType(et)
    // Remove ações incompatíveis com o novo evento (ex: ai_qualify_lead fora de message_received)
    setSelectedActions(prev => prev.filter(at => {
      const cfg = ACTION_CONFIG[at]
      return !cfg.onlyEvents || cfg.onlyEvents.includes(et)
    }))
  }

  function toggleAction(at: TriggerActionType) {
    setSelectedActions(prev => {
      if (prev.includes(at)) {
        return prev.filter(a => a !== at)
      }
      return [...prev, at]
    })
  }

  function getPayload(at: TriggerActionType) {
    return actionPayloads[at] ?? {}
  }

  function setPayload(at: TriggerActionType, updater: (prev: Record<string, string>) => Record<string, string>) {
    setActionPayloads(prev => ({ ...prev, [at]: updater(prev[at] ?? {}) }))
  }

  // Bloco 8b (Fase 3): adaptador tipado só pro slot 'send_whatsapp' do mapa
  // compartilhado acima -- ver comentário em lib/whatsappActionPayload.ts
  // sobre por que o mapa inteiro não pôde virar WhatsAppActionPayload (os
  // outros 7 tipos de ação usam Record<string,string> de verdade, fora de
  // escopo deste bloco). message_mode/template_bindings nunca foram string,
  // então precisam desse cast pra serem lidos/escritos com o tipo real.
  function setWaPayload(at: TriggerActionType, updater: (prev: WhatsAppActionPayload) => WhatsAppActionPayload) {
    setPayload(at, prev => updater(asWhatsAppActionPayload(prev)) as unknown as Record<string, string>)
  }

  const { data: allOrgTags = [] } = useQuery<string[]>({
    queryKey: ['leads-tags', org?.id],
    queryFn: fetchAllOrgTags,
    enabled: !!org?.id,
  })

  // Bloco 8b (Fase 3): instância Meta escolhida na ação "Enviar WhatsApp" --
  // dita se o seletor de template aparece e se "Grupo" some do destino
  // (Cloud API não suporta grupos, já bloqueado no backend). Mesmo padrão de
  // selectedMetaInstanceId já usado em CampaignCreateModal.tsx.
  const waActionPayload = asWhatsAppActionPayload(actionPayloads.send_whatsapp)
  const selectedWaInstance = waInstances.find(i => i.id === waActionPayload.instance_id) ?? null
  const selectedMetaInstanceId = selectedWaInstance?.provider === 'meta_official' ? selectedWaInstance.id : undefined

  // Bloco 6b-1 (Fase 3): também traz templates 'pending' (não só 'approved')
  // -- mesmo raciocínio de CampaignCreateModal.tsx (usuário pode vincular um
  // template ainda em análise; o backend trata isso pausando o envio até
  // aprovar).
  const { data: selectableTemplates } = useQuery<DbWhatsAppTemplate[]>({
    queryKey: ['whatsapp-templates-selectable-automation', selectedMetaInstanceId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_templates')
        .select('*')
        .eq('org_id', org!.id)
        .eq('instance_id', selectedMetaInstanceId!)
        .in('status', ['approved', 'pending'])
        .order('name')
      if (error) throw error
      return (data ?? []) as DbWhatsAppTemplate[]
    },
    enabled: !!org?.id && !!selectedMetaInstanceId,
  })

  const waMessageRef = useRef<HTMLTextAreaElement>(null)
  const emailSubjectRef = useRef<HTMLInputElement>(null)
  const emailMessageRef = useRef<HTMLTextAreaElement>(null)
  const noteRef = useRef<HTMLTextAreaElement>(null)

  // Extraídos pra src/lib/messageVariables.ts (Fase 5 da feature de
  // interativas) — fonte única pra impedir drift entre as 4 listas de
  // variáveis que existiam soltas (CampaignCreateModal + estas 3 aqui).
  const waVars = AUTOMATION_WHATSAPP_VARIABLES
  const emailVars = AUTOMATION_EMAIL_VARIABLES
  const noteVars = AUTOMATION_NOTE_VARIABLES

  const steps = ['Evento', 'Ações', 'Configurar']

  useEffect(() => {
    const load = async () => {
      // Fase 26.10: busca TODAS as instâncias (não só 'connected') pra que a
      // instância já configurada num gatilho existente — se desconectada —
      // continue aparecendo no seletor em vez de o valor "desaparecer" e o
      // usuário achar que precisa escolher de novo. connectedWaInstances
      // (abaixo) segue sendo a fonte pra validação e pra oferecer NOVAS
      // escolhas.
      const [wa, emails, groups_, forms_] = await Promise.allSettled([
        // Bloco 8b (Fase 3): provider/waba_id/phone_number_id -- precisos pra
        // saber se a instância escolhida é Meta (gate de template/grupo) e
        // pra montar o phoneNumberId que o backend precisa no envio.
        supabase.from('whatsapp_instances').select('id,instance_name,phone_number,status,provider,waba_id,phone_number_id'),
        supabase.from('email_configs').select('id,name,from_email'),
        supabase.from('lead_groups').select('id,name,color').order('name'),
        supabase.from('capture_forms').select('id,title').eq('active', true).order('title'),
      ])
      if (wa.status === 'fulfilled') setWaInstances((wa.value.data ?? []) as DbWhatsAppInstance[])
      if (emails.status === 'fulfilled') setEmailConfigs((emails.value.data ?? []) as DbEmailConfig[])
      if (groups_.status === 'fulfilled') setGroups((groups_.value.data ?? []) as { id: string; name: string; color: string }[])
      if (forms_.status === 'fulfilled') setCaptureForms((forms_.value.data ?? []) as { id: string; title: string }[])
    }
    load()
  }, [])

  // Grupos de WhatsApp sincronizados para a instância escolhida na ação send_whatsapp.
  useEffect(() => {
    const instanceId = actionPayloads.send_whatsapp?.instance_id
    if (!instanceId || !org?.id) { setWhatsappGroups([]); return }
    let ignore = false
    supabase
      .from('whatsapp_groups')
      .select('*')
      .eq('org_id', org.id)
      .eq('instance_id', instanceId)
      .order('is_favorite', { ascending: false })
      .order('name')
      .then(({ data, error }) => {
        if (ignore) return
        if (error) { setWhatsappGroups([]); return }
        setWhatsappGroups((data ?? []) as DbWhatsappGroup[])
      })
    return () => { ignore = true }
  }, [actionPayloads.send_whatsapp?.instance_id, org?.id])

  // Quando avança para step 2, inicializa defaults para ações que precisam
  useEffect(() => {
    if (step !== 2) return
    for (const at of selectedActions) {
      if (at === 'change_status' && !getPayload(at).status) {
        setPayload(at, p => ({ ...p, status: 'em_contato' }))
      }
      if (at === 'update_score' && !getPayload(at).operation) {
        setPayload(at, p => ({ ...p, operation: 'increment', value: '10' }))
      }
    }
    // Expande primeira ação por padrão (ou se a que estava expandida foi removida)
    if ((expandedAction === null || !selectedActions.includes(expandedAction)) && selectedActions.length > 0) {
      setExpandedAction(selectedActions[0])
    }
  }, [step]) // eslint-disable-line react-hooks/exhaustive-deps

  async function handleSave() {
    if (!name.trim()) { toast.error('Dê um nome ao gatilho'); return }
    if (selectedActions.length === 0) { toast.error('Selecione pelo menos uma ação'); return }

    // Bloqueia salvamento se ai_qualify_lead selecionado sem plano adequado
    if (selectedActions.includes('ai_qualify_lead') && !isAiAllowed) {
      toast.error('Qualificação por IA disponível nos planos Starter, Pro e Business.')
      return
    }
    // Bloqueia salvamento se ai_qualify_lead usado com evento incompatível
    if (selectedActions.includes('ai_qualify_lead') && eventType !== 'message_received') {
      toast.error('Qualificação por IA só funciona com o evento "Mensagem recebida". A IA precisa de uma mensagem do WhatsApp para analisar.')
      return
    }

    // Validação por ação
    for (const at of selectedActions) {
      const p = getPayload(at)
      if (at === 'send_whatsapp') {
        const wp = asWhatsAppActionPayload(p)
        if (!p.instance_id) {
          toast.error(connectedWaInstances.length === 0
            ? 'Conecte uma instância WhatsApp em Conexões antes de criar este gatilho'
            : 'Selecione uma instância WhatsApp')
          return
        }
        // Achado real (2026-09-30, teste ao vivo): em modo 'template' o
        // textarea de mensagem livre é escondido de propósito (comentário
        // acima, ~linha 923) -- mas esta validação nunca foi atualizada pra
        // não exigir mais `message`, bloqueando o "Salvar gatilho" de toda
        // automação "Só template" com o toast genérico "Digite a mensagem
        // do WhatsApp", mesmo com o template e os bindings preenchidos.
        if (wp.message_mode === 'template') {
          if (!wp.whatsapp_template_id) { toast.error('Selecione um template aprovado da Meta'); return }
          // Achado real (2026-09-30, teste ao vivo): sem esta checagem, um
          // gatilho salva com sucesso mesmo com um slot dinâmico obrigatório
          // vazio (ex.: sufixo de URL do carrossel) -- só falha no disparo
          // de verdade, com erro cru da Meta ("Parâmetro #4 está vazio") sem
          // contexto nenhum pro usuário. Mesma validação já usada no wizard
          // de campanha (CampaignCreateModal.tsx) e por passo de sequência.
          const wpTemplate = selectableTemplates?.find(t => t.id === wp.whatsapp_template_id)
          if (wpTemplate && wp.template_bindings) {
            const parsed = parseTemplateComponents(wpTemplate.components as unknown[])
            const issues = validateBindings(parsed, wp.template_bindings, org!.id)
            if (issues.length > 0) {
              toast.error(`Configuração do template incompleta — ${issues[0].message}`)
              return
            }
          }
        } else if (!p.message?.trim()) {
          toast.error('Digite a mensagem do WhatsApp'); return
        }
        if (p.target === 'group' && !p.group_jid) {
          toast.error('Selecione um grupo de WhatsApp')
          return
        }
      }
      if (at === 'send_email') {
        if (!p.email_config_id) {
          toast.error(emailConfigs.length === 0
            ? 'Configure uma conta de email em Conexões antes de criar este gatilho'
            : 'Selecione uma conta de email')
          return
        }
        if (!p.subject?.trim()) { toast.error('Digite o assunto do email'); return }
        if (!p.message?.trim()) { toast.error('Digite o corpo do email'); return }
      }
      if ((at === 'add_tag' || at === 'remove_tag') && !p.tag?.trim()) {
        toast.error(`Ação "${ACTION_CONFIG[at].label}": informe o nome da tag`); return
      }
      if (at === 'add_note' && !p.note?.trim()) {
        toast.error('Digite o texto da nota'); return
      }
      if (at === 'send_webhook') {
        if (!p.url?.trim()) { toast.error('Digite a URL do webhook'); return }
        try { new URL(p.url) } catch { toast.error('URL do webhook inválida'); return }
      }
      if (at === 'assign_to_group' && !p.group_id) {
        toast.error('Selecione um grupo'); return
      }
      if (at === 'update_score') {
        if (!p.operation) { toast.error('Selecione a operação de score'); return }
        const v = parseInt(p.value ?? '', 10)
        if (isNaN(v) || v < 0 || v > 100) { toast.error('Valor do score deve ser entre 0 e 100'); return }
      }
    }

    if (eventType === 'scheduled' && !conditions.run_at) {
      toast.error('Selecione uma data e horário para o gatilho agendado'); return
    }

    // Normaliza skip_bulk_import: default 'true' para lead_created se não definido explicitamente
    const normalizedConditions = eventType === 'lead_created'
      ? { ...conditions, skip_bulk_import: conditions.skip_bulk_import ?? 'true' }
      : conditions

    // Constrói array de ações
    const actionsArr: TriggerAction[] = selectedActions.map(at => ({
      action_type: at,
      action_payload: getPayload(at),
    }))
    // Mantém action_type/action_payload com a 1ª ação para retrocompatibilidade
    const firstAction = actionsArr[0]

    setLoading(true)
    try {
      const payload = {
        name: name.trim(),
        event_type: eventType,
        action_type: firstAction.action_type,
        action_payload: firstAction.action_payload,
        actions: actionsArr,
        conditions: normalizedConditions,
      }

      if (isEdit) {
        const { error } = await supabase.from('triggers').update(payload).eq('id', initial!.id)
        if (error) throw error
        toast.success('Gatilho atualizado!')
      } else {
        const { error } = await supabase.from('triggers').insert({
          org_id: org!.id,
          ...payload,
          enabled: true,
        })
        if (error) throw error
        toast.success('Gatilho criado!')
      }
      onSuccess()
    } catch (err) {
      // Fase 26.13: migration 417 bloqueia via trigger BEFORE INSERT com
      // HINT 'plan_limit_exceeded:triggers' — mensagem amigável com CTA.
      const pgError = err as { hint?: string; message?: string }
      if (pgError?.hint === 'plan_limit_exceeded:triggers') {
        toast.error(`${pgError.message ?? 'Limite de gatilhos atingido'}. Faça upgrade em Faturamento pra criar mais.`)
      } else {
        toast.error(err instanceof Error ? err.message : 'Erro ao salvar')
      }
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

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4 min-h-[280px]">

          {/* ── Step 0: Evento ────────────────────────────────────── */}
          {step === 0 && (
            <>
              <p className="text-sm text-muted-foreground">Quando deve o gatilho ser acionado?</p>
              <div className="space-y-2">
                {(Object.entries(EVENT_CONFIG) as [TriggerEventType, typeof EVENT_CONFIG[TriggerEventType]][]).map(([key, cfg]) => {
                  const Icon = cfg.icon
                  const selected = eventType === key
                  return (
                    <button key={key} type="button" onClick={() => handleEventTypeChange(key)}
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

              {/* Condições específicas por evento */}
              {eventType === 'lead_status_changed' && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Status anterior (opcional)</Label>
                    <CustomSelect
                      value={toSel(conditions.from_status)}
                      onValueChange={v => setConditions(p => ({ ...p, from_status: fromSel(v) }))}
                      options={STATUS_ANY}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Novo status (opcional)</Label>
                    <CustomSelect
                      value={toSel(conditions.to_status)}
                      onValueChange={v => setConditions(p => ({ ...p, to_status: fromSel(v) }))}
                      options={STATUS_ANY}
                    />
                  </div>
                </div>
              )}

              {eventType === 'tag_added' && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Tag específica <span className="text-muted-foreground font-normal">(opcional — vazio = qualquer tag)</span></Label>
                    <CustomSelect
                      value={toSel(conditions.tag)}
                      onValueChange={v => setConditions(p => ({ ...p, tag: fromSel(v) }))}
                      options={[
                        { value: 'any', label: 'Qualquer tag adicionada' },
                        ...allOrgTags.map(t => ({ value: t, label: t })),
                      ]}
                    />
                    <p className="text-[10px] text-muted-foreground">
                      Este evento dispara quando outro gatilho executa a ação &ldquo;Adicionar tag&rdquo;.
                    </p>
                  </div>
                </div>
              )}

              {eventType === 'lead_created' && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-3 p-3 rounded-xl border bg-muted/30">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Info size={14} className="text-muted-foreground flex-shrink-0" weight="fill" />
                      <div>
                        <p className="text-xs font-semibold">Ignorar importações em lote</p>
                        <p className="text-[10px] text-muted-foreground">Evita disparar este gatilho para cada lead de uma importação CSV</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setConditions(p => ({
                        ...p,
                        skip_bulk_import: p.skip_bulk_import === 'false' ? 'true' : 'false',
                      }))}
                      className={[
                        'relative inline-flex h-5 w-9 flex-shrink-0 rounded-full border-2 border-transparent transition-colors duration-200',
                        (conditions.skip_bulk_import ?? 'true') !== 'false'
                          ? 'bg-brand-blue'
                          : 'bg-muted-foreground/30',
                      ].join(' ')}
                      role="switch"
                      aria-checked={(conditions.skip_bulk_import ?? 'true') !== 'false'}
                    >
                      <span
                        className={[
                          'pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transform transition duration-200',
                          (conditions.skip_bulk_import ?? 'true') !== 'false' ? 'translate-x-4' : 'translate-x-0',
                        ].join(' ')}
                      />
                    </button>
                  </div>
                </div>
              )}

              {eventType === 'form_submitted' && captureForms.length > 0 && (
                <div className="space-y-1.5">
                  <Label className="text-xs">Formulário específico <span className="text-muted-foreground font-normal">(opcional)</span></Label>
                  <CustomSelect
                    value={toSel(conditions.form_id)}
                    onValueChange={v => setConditions(p => ({ ...p, form_id: fromSel(v) }))}
                    options={[
                      { value: 'any', label: 'Qualquer formulário' },
                      ...captureForms.map(f => ({ value: f.id, label: f.title })),
                    ]}
                  />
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

              {/* Filtro global de tag (aplica em todos os eventos) */}
              {allOrgTags.length > 0 && eventType !== 'tag_added' && (
                <div className="space-y-1.5">
                  <Label className="text-xs">Filtrar por tag do lead <span className="text-muted-foreground font-normal">(opcional)</span></Label>
                  <CustomSelect
                    value={toSel(conditions.tag_contains)}
                    onValueChange={v => setConditions(p => ({ ...p, tag_contains: fromSel(v) }))}
                    options={[{ value: 'any', label: 'Qualquer tag' }, ...allOrgTags.map(t => ({ value: t, label: t }))]}
                  />
                  <p className="text-[10px] text-muted-foreground">
                    Só dispara se o lead já tiver essa tag. Útil para campanhas segmentadas.
                  </p>
                </div>
              )}
            </>
          )}

          {/* ── Step 1: Ações (multi-select) ──────────────────────── */}
          {step === 1 && (
            <>
              <p className="text-sm text-muted-foreground">Selecione uma ou mais ações que acontecerão quando o gatilho disparar.</p>
              {selectedActions.length > 0 && (
                <div className="flex items-center gap-2 px-3 py-2 bg-brand-blue/5 rounded-xl border border-brand-blue/20">
                  <Lightning size={13} className="text-brand-blue flex-shrink-0" weight="fill" />
                  <p className="text-xs text-brand-blue font-medium">
                    {selectedActions.length} ação{selectedActions.length !== 1 ? 'ões' : ''} selecionada{selectedActions.length !== 1 ? 's' : ''}
                  </p>
                </div>
              )}
              <div className="space-y-2">
                {(Object.entries(ACTION_CONFIG) as [TriggerActionType, typeof ACTION_CONFIG[TriggerActionType]][]).map(([key, cfg]) => {
                  const Icon = cfg.icon
                  const isSelected = selectedActions.includes(key)
                  const isPlanLocked = !!cfg.plan && !isAiAllowed
                  const isEventLocked = !!cfg.onlyEvents && !cfg.onlyEvents.includes(eventType)
                  const isLocked = isPlanLocked || isEventLocked
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        if (isPlanLocked) {
                          toast.error('Qualificação por IA disponível nos planos Starter, Pro e Business. Faça upgrade em Faturamento.')
                          return
                        }
                        if (isEventLocked) {
                          toast.error('Qualificação por IA só funciona com o evento "Mensagem recebida" — é preciso haver uma mensagem do WhatsApp para analisar.')
                          return
                        }
                        toggleAction(key)
                      }}
                      className={[
                        'w-full flex items-center gap-3 p-3.5 rounded-2xl border-2 text-left transition-all',
                        isLocked
                          ? 'border-border opacity-60 cursor-not-allowed'
                          : isSelected
                            ? 'border-brand-blue bg-brand-blue/5'
                            : 'border-border hover:border-muted-foreground/30',
                      ].join(' ')}
                    >
                      <div className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${isSelected && !isLocked ? 'bg-brand-blue' : 'bg-muted'}`}>
                        {isPlanLocked
                          ? <Lock size={18} className="text-muted-foreground" weight="fill" />
                          : isEventLocked
                            ? <Info size={18} className="text-muted-foreground" weight="fill" />
                            : <Icon size={18} className={isSelected ? 'text-white' : cfg.color} weight="fill" />
                        }
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-semibold">{cfg.label}</p>
                          {isPlanLocked && (
                            <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-violet-100 dark:bg-violet-900/40 text-violet-600 dark:text-violet-400">
                              PRO
                            </span>
                          )}
                          {isEventLocked && !isPlanLocked && (
                            <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-600 dark:text-amber-400">
                              WA only
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {isPlanLocked
                            ? 'Disponível nos planos Starter, Pro e Business'
                            : isEventLocked
                              ? 'Requer evento "Mensagem recebida" — a IA analisa a resposta do WhatsApp'
                              : cfg.desc}
                        </p>
                      </div>
                      {!isLocked && (
                        <div className={`w-5 h-5 rounded-md border-2 flex-shrink-0 flex items-center justify-center transition-all ${isSelected ? 'bg-brand-blue border-brand-blue' : 'border-muted-foreground/30'}`}>
                          {isSelected && <CheckCircle size={13} className="text-white" weight="bold" />}
                        </div>
                      )}
                    </button>
                  )
                })}
              </div>
            </>
          )}

          {/* ── Step 2: Configurar ações + Nome ───────────────────── */}
          {step === 2 && (
            <>
              <div className="space-y-1.5">
                <Label>Nome do gatilho *</Label>
                <Input value={name} onChange={e => setName(e.target.value)} placeholder="Ex: Boas-vindas para novo lead" autoFocus />
              </div>

              {/* Accordion de configuração por ação */}
              {selectedActions.map((at) => {
                const cfg = ACTION_CONFIG[at]
                const Icon = cfg.icon
                const isExpanded = expandedAction === at
                const p = getPayload(at)
                // Bloco 8b (Fase 3): leitura tipada do slot 'send_whatsapp' --
                // ver setWaPayload/asWhatsAppActionPayload acima. Computado
                // pra qualquer tipo de ação (é só um cast barato), então
                // fica fora do `if` pra não precisar de mais uma variável
                // condicional dentro deste .map().
                const wa = asWhatsAppActionPayload(p)
                const waInstanceForAction = waInstances.find(i => i.id === wa.instance_id) ?? null
                const isMetaWaInstance = waInstanceForAction?.provider === 'meta_official'
                const chosenWaTemplate = selectableTemplates?.find(t => t.id === wa.whatsapp_template_id) ?? null
                const chosenWaTemplateSlots = chosenWaTemplate
                  ? deriveBindingSlots(parseTemplateComponents(chosenWaTemplate.components as unknown[]))
                  : []
                return (
                  <div key={at} className="border rounded-2xl overflow-hidden">
                    {/* Header do accordion */}
                    <button
                      type="button"
                      onClick={() => setExpandedAction(isExpanded ? null : at)}
                      className="w-full flex items-center gap-3 px-4 py-3 bg-muted/30 hover:bg-muted/60 transition-colors text-left"
                    >
                      <div className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 bg-muted`}>
                        <Icon size={14} className={cfg.color} weight="fill" />
                      </div>
                      <p className="text-sm font-semibold flex-1">{cfg.label}</p>
                      <CheckCircle size={14} className={`flex-shrink-0 transition-colors ${isExpanded ? 'text-brand-blue' : 'text-muted-foreground/30'}`} weight="fill" />
                    </button>

                    {/* Conteúdo expandido */}
                    {isExpanded && (
                      <div className="px-4 py-4 space-y-3 border-t">

                        {/* WhatsApp */}
                        {at === 'send_whatsapp' && (
                          <>
                            <div className="space-y-1.5">
                              <Label className="text-xs">Instância WhatsApp</Label>
                              {connectedWaInstances.length === 0 && !p.instance_id ? (
                                <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
                                  Nenhuma instância conectada. Conecte uma em Conexões primeiro.
                                </p>
                              ) : (
                                <>
                                  <CustomSelect
                                    value={p.instance_id ?? ''}
                                    onValueChange={v => setPayload(at, prev => ({ ...prev, instance_id: v, group_jid: '', group_name: '' }))}
                                    placeholder="Selecione uma instância..."
                                    options={(() => {
                                      // Fase 26.10: se a instância já configurada estiver
                                      // desconectada, mantém ela visível na lista (com aviso)
                                      // em vez de deixar o valor "desaparecer" do seletor.
                                      const current = waInstances.find(i => i.id === p.instance_id && i.status !== 'connected')
                                      const base = connectedWaInstances.map(i => ({
                                        value: i.id,
                                        label: getWaInstanceDisplayName(i),
                                        sublabel: i.phone_number ? `+${i.phone_number}` : undefined,
                                      }))
                                      return current
                                        ? [{ value: current.id, label: `${getWaInstanceDisplayName(current)} — desconectado`, sublabel: current.phone_number ? `+${current.phone_number}` : undefined }, ...base]
                                        : base
                                    })()}
                                  />
                                  {waInstances.find(i => i.id === p.instance_id && i.status !== 'connected') && (
                                    <p className="text-xs text-destructive">
                                      Esta instância está desconectada — escolha outra ou reconecte-a em Conexões.
                                    </p>
                                  )}
                                </>
                              )}
                            </div>

                            {/* Bloco 8b (Fase 3): template Meta -- só quando a
                                instância escolhida é meta_official. Mesmo
                                padrão visual/estrutural do Bloco 8a (passo de
                                sequência) e 6b-1 (campanha simples): seletor
                                com sentinela '__none__', MetaModeSelector só
                                depois de um template escolhido, bindings só
                                depois de a seleção zerar os defaults. */}
                            {isMetaWaInstance && (
                              <div className="space-y-2 pt-2 border-t">
                                <Label className="text-xs">Template aprovado da Meta</Label>
                                <CustomSelect
                                  value={wa.whatsapp_template_id || '__none__'}
                                  onValueChange={v => {
                                    const tpl = v === '__none__' ? null : (selectableTemplates?.find(t => t.id === v) ?? null)
                                    if (!tpl) {
                                      setWaPayload(at, prev => ({ ...prev, whatsapp_template_id: undefined, message_mode: null, template_bindings: null }))
                                      return
                                    }
                                    const parsed = parseTemplateComponents(tpl.components as unknown[])
                                    setWaPayload(at, prev => ({ ...prev, whatsapp_template_id: tpl.id, message_mode: 'template', template_bindings: defaultBindings(parsed) }))
                                  }}
                                  placeholder="Sem template (texto livre)"
                                  options={[
                                    { value: '__none__', label: 'Sem template (texto livre)' },
                                    ...(selectableTemplates ?? []).map(t => ({
                                      value: t.id,
                                      label: t.name,
                                      sublabel: t.status === 'pending' ? 'Aguardando aprovação da Meta' : `${t.category} · ${t.language}`,
                                    })),
                                  ]}
                                />
                                {chosenWaTemplate && (
                                  <>
                                    <MetaModeSelector
                                      mode={wa.message_mode ?? 'template'}
                                      onChange={m => setWaPayload(at, prev => ({ ...prev, message_mode: m }))}
                                    />
                                    {wa.template_bindings && (
                                      <TemplateBindingsForm
                                        slots={chosenWaTemplateSlots}
                                        bindings={wa.template_bindings}
                                        onUpdate={partial => setWaPayload(at, prev => ({
                                          ...prev,
                                          template_bindings: prev.template_bindings ? { ...prev.template_bindings, ...partial } : (partial as TemplateBindings),
                                        }))}
                                      />
                                    )}
                                  </>
                                )}
                              </div>
                            )}

                            {canUseWhatsApp && (
                              <div className="space-y-1.5">
                                <Label className="text-xs">Destino</Label>
                                <div className="flex gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setPayload(at, prev => ({ ...prev, target: 'lead' }))}
                                    className={`flex-1 text-xs font-medium rounded-xl px-3 py-2 border transition-colors ${
                                      (p.target ?? 'lead') === 'lead' ? 'border-brand-blue bg-brand-blue/10 text-brand-blue' : 'border-input text-muted-foreground'
                                    }`}
                                  >
                                    Lead (telefone)
                                  </button>
                                  {/* Bloco 8b (Fase 3): grupos nunca existiram
                                      na API oficial da Meta (já bloqueado no
                                      backend, trigger-processor:
                                      actionSendWhatsApp) -- esconder aqui
                                      evita configurar uma combinação que só
                                      falharia silenciosamente no disparo. */}
                                  {!isMetaWaInstance && (
                                    <button
                                      type="button"
                                      onClick={() => setPayload(at, prev => ({ ...prev, target: 'group' }))}
                                      className={`flex-1 text-xs font-medium rounded-xl px-3 py-2 border transition-colors ${
                                        p.target === 'group' ? 'border-brand-blue bg-brand-blue/10 text-brand-blue' : 'border-input text-muted-foreground'
                                      }`}
                                    >
                                      Grupo de WhatsApp
                                    </button>
                                  )}
                                </div>
                                {p.target === 'group' && (
                                  <p className="text-[10px] text-muted-foreground">
                                    As variáveis ({'{nome}'}, {'{email}'}, etc.) continuam resolvendo pelo lead que disparou o gatilho.
                                  </p>
                                )}
                              </div>
                            )}

                            {p.target === 'group' && canUseWhatsApp && (
                              <div className="space-y-1.5">
                                <Label className="text-xs">Grupo</Label>
                                {!p.instance_id ? (
                                  <p className="text-xs text-muted-foreground">Selecione uma instância primeiro.</p>
                                ) : whatsappGroups.length === 0 ? (
                                  <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
                                    Nenhum grupo sincronizado para esta instância. Sincronize em Grupos WhatsApp primeiro.
                                  </p>
                                ) : (
                                  <CustomSelect
                                    value={p.group_jid ?? ''}
                                    onValueChange={v => {
                                      const g = whatsappGroups.find(g => g.group_jid === v)
                                      setPayload(at, prev => ({ ...prev, group_jid: v, group_name: g?.name ?? '' }))
                                    }}
                                    placeholder="Selecione um grupo..."
                                    options={whatsappGroups.map(g => ({ value: g.group_jid, label: g.name }))}
                                  />
                                )}
                              </div>
                            )}

                            {/* Bloco 8b (Fase 3): oculta a mensagem livre no
                                modo 'template' -- mesma lição do bug
                                isTemplateMode-vs-enum já corrigido no Bloco
                                6b-2/8a (esconder é mais seguro que só tornar
                                opcional). wa.message_mode fica undefined pra
                                instância Evolution/sem template escolhido, e
                                undefined !== 'template', então o textarea
                                continua aparecendo normalmente nesses casos. */}
                            {wa.message_mode !== 'template' && (
                              <div className="space-y-1.5">
                                <Label className="text-xs">Mensagem</Label>
                                <textarea
                                  ref={waMessageRef}
                                  rows={4}
                                  value={p.message ?? ''}
                                  onChange={e => setPayload(at, prev => ({ ...prev, message: e.target.value }))}
                                  placeholder="Olá {nome}, tudo bem?"
                                  className="w-full border border-input rounded-xl px-4 py-3 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 resize-none"
                                />
                                <VarChips vars={waVars} onInsert={v => setPayload(at, prev => ({ ...prev, message: (prev.message ?? '') + v }))} />
                              </div>
                            )}

                            <div className="space-y-1.5">
                              <Label className="text-xs">Mídia (opcional)</Label>
                              <CustomSelect
                                value={p.media_type || 'none'}
                                onValueChange={v => setPayload(at, prev => ({ ...prev, media_type: v === 'none' ? '' : v }))}
                                options={[
                                  { value: 'none', label: 'Nenhuma' },
                                  { value: 'image', label: 'Imagem' },
                                  { value: 'video', label: 'Vídeo' },
                                  { value: 'document', label: 'Documento' },
                                ]}
                              />
                              {!!p.media_type && (
                                <Input
                                  value={p.media_url ?? ''}
                                  onChange={e => setPayload(at, prev => ({ ...prev, media_url: e.target.value }))}
                                  placeholder="https://.../arquivo.jpg"
                                  type="url"
                                />
                              )}
                              {!!p.media_type && (
                                <p className="text-[10px] text-muted-foreground">
                                  Link público do arquivo (https, sem usuário e senha), com até 10 MB. Se o link não abrir ou devolver outra coisa que não o arquivo, a mensagem segue só com o texto.
                                </p>
                              )}
                            </div>

                            {p.target === 'group' && canUseWhatsApp && (
                              <label className="flex items-center gap-2 text-xs cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={p.mention_all === 'true'}
                                  onChange={e => setPayload(at, prev => ({ ...prev, mention_all: e.target.checked ? 'true' : 'false' }))}
                                />
                                Marcar @all (mencionar todos os participantes do grupo)
                              </label>
                            )}
                          </>
                        )}

                        {/* Email */}
                        {at === 'send_email' && (
                          <>
                            <div className="space-y-1.5">
                              <Label className="text-xs">Conta de email</Label>
                              {emailConfigs.length === 0 ? (
                                <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
                                  Nenhuma conta configurada. Configure em Conexões primeiro.
                                </p>
                              ) : (
                                <CustomSelect
                                  value={p.email_config_id ?? ''}
                                  onValueChange={v => setPayload(at, prev => ({ ...prev, email_config_id: v }))}
                                  placeholder="Selecione uma conta..."
                                  options={emailConfigs.map(c => ({ value: c.id, label: c.name, sublabel: c.from_email }))}
                                />
                              )}
                            </div>
                            <div className="space-y-1.5">
                              <Label className="text-xs">Assunto</Label>
                              <Input
                                ref={emailSubjectRef}
                                value={p.subject ?? ''}
                                onChange={e => setPayload(at, prev => ({ ...prev, subject: e.target.value }))}
                                placeholder="Olá {nome}, temos uma oferta para você"
                              />
                              <VarChips vars={emailVars} onInsert={v => setPayload(at, prev => ({ ...prev, subject: (prev.subject ?? '') + v }))} />
                            </div>
                            <div className="space-y-1.5">
                              <Label className="text-xs">Mensagem</Label>
                              <textarea
                                ref={emailMessageRef}
                                rows={4}
                                value={p.message ?? ''}
                                onChange={e => setPayload(at, prev => ({ ...prev, message: e.target.value }))}
                                placeholder="Olá {nome}, ..."
                                className="w-full border border-input rounded-xl px-4 py-3 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 resize-none"
                              />
                              <VarChips vars={emailVars} onInsert={v => setPayload(at, prev => ({ ...prev, message: (prev.message ?? '') + v }))} />
                            </div>
                          </>
                        )}

                        {/* Adicionar tag */}
                        {at === 'add_tag' && (
                          <div className="space-y-1.5">
                            <Label className="text-xs">Tag a adicionar</Label>
                            <Input value={p.tag ?? ''} onChange={e => setPayload(at, prev => ({ ...prev, tag: e.target.value }))} placeholder="Ex: lead-quente" />
                            <p className="text-[10px] text-muted-foreground">Também dispara o evento "Tag adicionada" para outros gatilhos encadeados.</p>
                          </div>
                        )}

                        {/* Remover tag */}
                        {at === 'remove_tag' && (
                          <div className="space-y-1.5">
                            <Label className="text-xs">Tag a remover</Label>
                            {allOrgTags.length > 0 ? (
                              <CustomSelect
                                value={p.tag ?? ''}
                                onValueChange={v => setPayload(at, prev => ({ ...prev, tag: v }))}
                                placeholder="Selecione a tag..."
                                options={allOrgTags.map(t => ({ value: t, label: t }))}
                              />
                            ) : (
                              <Input value={p.tag ?? ''} onChange={e => setPayload(at, prev => ({ ...prev, tag: e.target.value }))} placeholder="Ex: lead-frio" />
                            )}
                          </div>
                        )}

                        {/* Mudar status */}
                        {at === 'change_status' && (
                          <div className="space-y-1.5">
                            <Label className="text-xs">Novo status</Label>
                            <CustomSelect
                              value={p.status ?? 'em_contato'}
                              onValueChange={v => setPayload(at, prev => ({ ...prev, status: v }))}
                              options={STATUS_OPTS}
                            />
                          </div>
                        )}

                        {/* Adicionar nota */}
                        {at === 'add_note' && (
                          <div className="space-y-1.5">
                            <Label className="text-xs">Nota a registrar</Label>
                            <textarea
                              ref={noteRef}
                              rows={3}
                              value={p.note ?? ''}
                              onChange={e => setPayload(at, prev => ({ ...prev, note: e.target.value }))}
                              placeholder="Ex: Lead qualificado via formulário de campanha"
                              className="w-full border border-input rounded-xl px-4 py-3 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 resize-none"
                            />
                            <VarChips vars={noteVars} onInsert={v => setPayload(at, prev => ({ ...prev, note: (prev.note ?? '') + v }))} />
                            <p className="text-[10px] text-muted-foreground">A nota é adicionada com timestamp automático ao campo de notas do lead.</p>
                          </div>
                        )}

                        {/* Enviar webhook */}
                        {at === 'send_webhook' && (
                          <>
                            <div className="space-y-1.5">
                              <Label className="text-xs">URL do webhook *</Label>
                              <Input
                                value={p.url ?? ''}
                                onChange={e => setPayload(at, prev => ({ ...prev, url: e.target.value }))}
                                placeholder="https://hooks.zapier.com/hooks/catch/..."
                                type="url"
                              />
                            </div>
                            <div className="flex items-start gap-2 p-3 bg-violet-50 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-800 rounded-xl text-xs text-violet-700 dark:text-violet-400">
                              <Info size={13} className="flex-shrink-0 mt-0.5" weight="fill" />
                              <span>POST com dados do lead (nome, email, telefone, status, tags, score). Use com Zapier, n8n, Make, etc.</span>
                            </div>
                          </>
                        )}

                        {/* Adicionar ao grupo */}
                        {at === 'assign_to_group' && (
                          <div className="space-y-1.5">
                            <Label className="text-xs">Grupo de destino</Label>
                            {groups.length === 0 ? (
                              <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
                                Nenhum grupo criado. Crie grupos em Leads → Grupos primeiro.
                              </p>
                            ) : (
                              <CustomSelect
                                value={p.group_id ?? ''}
                                onValueChange={v => setPayload(at, prev => ({ ...prev, group_id: v }))}
                                placeholder="Selecione um grupo..."
                                options={groups.map(g => ({ value: g.id, label: g.name }))}
                              />
                            )}
                          </div>
                        )}

                        {/* Atualizar score */}
                        {at === 'update_score' && (
                          <div className="space-y-3">
                            <div className="space-y-1.5">
                              <Label className="text-xs">Operação</Label>
                              <CustomSelect
                                value={p.operation ?? 'increment'}
                                onValueChange={v => setPayload(at, prev => ({ ...prev, operation: v }))}
                                options={SCORE_OPS}
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label className="text-xs">{p.operation === 'set' ? 'Novo valor (0–100)' : 'Pontos (0–100)'}</Label>
                              <Input
                                type="number"
                                min={0}
                                max={100}
                                value={p.value ?? '10'}
                                onChange={e => setPayload(at, prev => ({ ...prev, value: e.target.value }))}
                                placeholder="10"
                              />
                              <p className="text-[10px] text-muted-foreground">
                                {p.operation === 'set' ? 'Define o score exatamente para este valor.'
                                  : p.operation === 'increment' ? 'Soma ao score atual (máximo 100).'
                                  : 'Subtrai do score atual (mínimo 0).'}
                              </p>
                            </div>
                          </div>
                        )}

                        {/* Qualificar por IA */}
                        {at === 'ai_qualify_lead' && (
                          <div className="flex items-start gap-2 p-3 bg-violet-50 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-800 rounded-xl text-xs text-violet-700 dark:text-violet-400">
                            <Info size={13} className="flex-shrink-0 mt-0.5" weight="fill" />
                            <span>
                              A IA analisa o histórico da conversa e qualifica automaticamente leads com interesse genuíno (confiança ≥ 80%). Bots, respostas automáticas e IAs corporativas são filtrados. Nenhuma configuração adicional necessária.
                            </span>
                          </div>
                        )}

                      </div>
                    )}
                  </div>
                )
              })}

              {eventType === 'scheduled' && (
                <div className="flex items-start gap-2 p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl text-xs text-amber-700 dark:text-amber-400">
                  <Info size={13} className="flex-shrink-0 mt-0.5" weight="fill" />
                  {/* Achado 17.5: a versão anterior instruía o usuário final a
                      "ativar pg_cron no Supabase Dashboard → Database →
                      Extensions" — detalhe de infra interna da própria
                      DizPara (o cliente nunca tem acesso a esse painel), sem
                      nenhuma ação real que ele pudesse tomar. A execução
                      agendada já roda automaticamente na plataforma. */}
                  <span>Gatilhos agendados rodam automaticamente, verificando as condições periodicamente.</span>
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
                  if (step === 1 && selectedActions.length === 0) {
                    toast.error('Selecione pelo menos uma ação'); return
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
  const { org, isAdmin, triggersLimit } = useOrg()
  // 'inicial' tem 100 qualificações IA/semana (migration 099)
  const isAiAllowed = ['inicial', 'pro', 'business'].includes(org?.plan ?? '')
  const qc = useQueryClient()
  const [modal, setModal] = useState<DbTrigger | 'new' | null>(null)
  const [testingTrigger, setTestingTrigger] = useState<DbTrigger | null>(null)
  const [prefillTemplate, setPrefillTemplate] = useState<AutomationTemplate | undefined>(undefined)
  const [showTemplates, setShowTemplates] = useState(true)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  // Tab: 'gatilhos' | 'fluxos'
  const [activeTab, setActiveTab] = useState<'gatilhos' | 'fluxos'>('gatilhos')
  // Fluxo sendo editado no canvas
  const [editingFlow, setEditingFlow] = useState<FlowAutomation | null>(null)
  const [isSavingFlow, setIsSavingFlow] = useState(false)
  const [showVersionHistory, setShowVersionHistory] = useState(false)
  const [restoreNonce, setRestoreNonce] = useState(0)
  const [searchParams, setSearchParams] = useSearchParams()

  // Restaura o editor de fluxo ao recarregar a página com ?flow=<id> na URL
  useEffect(() => {
    const flowId = searchParams.get('flow')
    if (!flowId || !org?.id || editingFlow?.id === flowId) return
    supabase
      .from('flow_automations')
      .select('*')
      .eq('id', flowId)
      .eq('org_id', org.id)
      .single()
      .then(({ data }) => {
        if (data) {
          setActiveTab('fluxos')
          setEditingFlow(data as unknown as FlowAutomation)
        } else {
          setSearchParams(prev => { prev.delete('flow'); return prev }, { replace: true })
        }
      })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org?.id])

  async function handleSaveFlow(nodes: FlowNode[], edges: FlowEdge[], triggerTypes: string[], viewport: FlowAutomation['viewport'], isManual = false) {
    if (!editingFlow) return
    setIsSavingFlow(true)
    try {
      const triggerType = triggerTypes[0] ?? null
      const triggerTypesValue = triggerTypes.length > 0 ? triggerTypes : null
      const { error } = await supabase
        .from('flow_automations')
        .update({ nodes, edges, viewport, trigger_type: triggerType, trigger_types: triggerTypesValue, updated_at: new Date().toISOString() } as never)
        .eq('id', editingFlow.id)
      if (error) throw error
      setEditingFlow(prev => prev ? { ...prev, nodes, edges, viewport, trigger_type: triggerType, trigger_types: triggerTypesValue } : null)
      qc.invalidateQueries({ queryKey: ['flow-automations', org?.id] })
      if (isManual) {
        const { data: { user } } = await supabase.auth.getUser()
        await supabase.from('flow_automation_versions').insert({
          flow_id: editingFlow.id,
          org_id: org!.id,
          created_by: user?.id ?? null,
          nodes,
          edges,
          viewport,
          trigger_type: triggerType,
          trigger_types: triggerTypesValue,
        } as never)
        qc.invalidateQueries({ queryKey: ['flow-versions', editingFlow.id] })
      }
      if (isManual) toast.success('Fluxo salvo!')
    } catch {
      toast.error('Erro ao salvar fluxo')
    } finally {
      setIsSavingFlow(false)
    }
  }

  async function handleRestoreVersion(version: { nodes: FlowNode[]; edges: FlowEdge[]; viewport: FlowAutomation['viewport']; trigger_type: string | null; trigger_types: string[] | null }) {
    if (!editingFlow) return
    await handleSaveFlow(version.nodes, version.edges, version.trigger_types ?? (version.trigger_type ? [version.trigger_type] : []), version.viewport, true)
    setShowVersionHistory(false)
    setRestoreNonce(n => n + 1)
    toast.success('Versão restaurada!')
  }

  async function handleOpenFlow(flow: FlowAutomation) {
    // Busca versão fresca validando ownership pela org do usuário autenticado
    const { data } = await supabase
      .from('flow_automations')
      .select('*')
      .eq('id', flow.id)
      .eq('org_id', org!.id)
      .single()
    const loaded = (data as unknown as FlowAutomation) ?? flow
    setEditingFlow(loaded)
    setSearchParams(prev => { prev.set('flow', flow.id); return prev }, { replace: true })
  }

  async function handleToggleEnableFlow(enabled: boolean) {
    if (!editingFlow) return
    const { error } = await supabase
      .from('flow_automations')
      .update({ enabled } as never)
      .eq('id', editingFlow.id)
    if (error) { toast.error('Erro ao alterar status'); return }
    setEditingFlow(prev => prev ? { ...prev, enabled } : null)
    qc.invalidateQueries({ queryKey: ['flow-automations', org?.id] })
  }

  function applyTemplate(tpl: AutomationTemplate) {
    if (tpl.plan_required && !isAiAllowed) {
      toast.error('Esta automação requer o plano Pro ou superior. Faça upgrade em Faturamento.')
      return
    }
    setPrefillTemplate(tpl)
    setModal('new')
  }

  const { data: triggers, isLoading } = useQuery<DbTrigger[]>({
    queryKey: ['triggers', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('triggers').select('*').eq('org_id', org!.id).order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as DbTrigger[]
    },
    enabled: !!org?.id,
  })
  // Fase 26.13: limite por plano (migration 417) não conta gatilhos is_system
  // (seedados pela plataforma) — o contador/gate na UI segue a mesma regra.
  // Migration 455: gatilhos de onboarding (is_seed_default) também ficam de
  // fora — são fornecidos pela plataforma, só não são is_system pra
  // continuarem editáveis/excluíveis pelo usuário.
  const userTriggersCount = (triggers ?? []).filter(t => !t.is_system && !t.is_seed_default).length
  const isAtTriggerLimit = userTriggersCount >= triggersLimit

  const toggleMutation = useMutation({
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      const { error } = await supabase.from('triggers').update({ enabled }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['triggers'] }),
    onError: () => toast.error('Erro ao atualizar gatilho'),
  })

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('triggers').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['triggers'] })
      toast.success('Gatilho removido')
    },
    onError: () => toast.error('Erro ao remover gatilho'),
  })

  const pauseSystemMutation = useMutation({
    mutationFn: async ({ id, paused }: { id: string; paused: boolean }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { error } = await (supabase.rpc as any)('set_system_trigger_paused', {
        p_trigger_id: id,
        p_paused: paused,
      })
      if (error) throw error
    },
    onSuccess: (_, { paused }) => {
      qc.invalidateQueries({ queryKey: ['triggers'] })
      toast.success(paused ? 'Qualificador pausado — tokens não serão consumidos.' : 'Qualificador reativado.')
    },
    onError: () => toast.error('Erro ao alterar estado do qualificador'),
  })

  const { data: aiQuota } = useQuery<{ count: number; limit: number; pct: number; resets_in: number } | null>({
    queryKey: ['ai-quota', org?.id],
    queryFn: async () => {
      const { data } = await supabase.rpc('get_my_ai_quota')
      return (data as { count: number; limit: number; pct: number; resets_in: number } | null) ?? null
    },
    enabled: !!org?.id && isAiAllowed,
    staleTime: 60_000,
  })

  // Canvas de edição de fluxo (tela inteira)
  if (editingFlow) {
    return (
      <div className="fixed inset-0 z-40 bg-background flex flex-col" style={{ top: 0, left: 0 }}>
        <FlowEditor
          key={`${editingFlow.id}-${restoreNonce}`}
          flow={editingFlow}
          onSave={handleSaveFlow}
          onToggleEnable={handleToggleEnableFlow}
          onBack={() => {
            setEditingFlow(null)
            setSearchParams(prev => { prev.delete('flow'); return prev }, { replace: true })
          }}
          isSaving={isSavingFlow}
          onOpenHistory={() => setShowVersionHistory(true)}
        />
        {showVersionHistory && (
          <FlowVersionHistoryPanel
            flowId={editingFlow.id}
            onClose={() => setShowVersionHistory(false)}
            onRestore={handleRestoreVersion}
          />
        )}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {modal && (
        <TriggerModal
          initial={modal === 'new' ? undefined : modal}
          prefill={modal === 'new' ? prefillTemplate : undefined}
          onClose={() => { setModal(null); setPrefillTemplate(undefined) }}
          onSuccess={() => { qc.invalidateQueries({ queryKey: ['triggers'] }); setModal(null); setPrefillTemplate(undefined) }}
        />
      )}

      {testingTrigger && org?.id && (
        <TestTriggerModal
          trigger={testingTrigger}
          orgId={org.id}
          onClose={() => setTestingTrigger(null)}
        />
      )}

      {/* Modal de confirmação de deleção */}
      {confirmDeleteId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => setConfirmDeleteId(null)} />
          <div className="relative bg-card rounded-2xl shadow-2xl max-w-sm w-full p-6 animate-scale-in">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-red-100 dark:bg-red-900/40">
                <Trash size={18} weight="fill" className="text-red-500" />
              </div>
              <h3 className="font-bold text-foreground">Remover gatilho?</h3>
            </div>
            <p className="text-sm text-muted-foreground mb-6">
              Esta ação é irreversível. O gatilho será excluído permanentemente.
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => setConfirmDeleteId(null)}
                className="flex-1 h-10 rounded-xl border border-border text-sm font-bold hover:bg-muted transition-colors"
              >
                Cancelar
              </button>
              <button
                onClick={() => { deleteMutation.mutate(confirmDeleteId); setConfirmDeleteId(null) }}
                disabled={deleteMutation.isPending}
                className="flex-1 h-10 rounded-xl text-sm font-bold text-white transition-all disabled:opacity-60"
                style={{ background: 'linear-gradient(135deg, #dc2626, #b91c1c)' }}
              >
                {deleteMutation.isPending ? 'Removendo...' : 'Sim, remover'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tab switcher */}
      <div className="flex gap-1 border-b border-border">
        <button
          type="button"
          onClick={() => setActiveTab('gatilhos')}
          className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors -mb-px ${
            activeTab === 'gatilhos'
              ? 'border-brand-blue text-brand-blue'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          }`}
        >
          Gatilhos
        </button>
        {isAdmin && (
          <button
            type="button"
            onClick={() => setActiveTab('fluxos')}
            className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors -mb-px flex items-center gap-1.5 ${
              activeTab === 'fluxos'
                ? 'border-amber-500 text-amber-600'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            Fluxos PLUS
            <span className="text-xs text-amber-500">✨</span>
          </button>
        )}
      </div>

      {/* Conteúdo da tab Fluxos PLUS */}
      {activeTab === 'fluxos' && isAdmin && org?.id && (
        <FlowAutomationsList onEditFlow={handleOpenFlow} />
      )}

      {/* Conteúdo da tab Gatilhos (existente) — só renderiza quando ativa */}
      {activeTab === 'gatilhos' && (<>

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold">Automações</h2>
          <p className="text-sm text-muted-foreground mt-1">
            {triggers?.length ?? 0} gatilho{(triggers?.length ?? 0) !== 1 ? 's' : ''} configurado{(triggers?.length ?? 0) !== 1 ? 's' : ''}
            {' '}· {userTriggersCount}/{triggersLimit} do plano
          </p>
        </div>
        <Button
          onClick={() => { setPrefillTemplate(undefined); setModal('new') }}
          className="btn-shimmer"
          disabled={isAtTriggerLimit}
          title={isAtTriggerLimit ? `Limite de ${triggersLimit} gatilho(s) atingido para o seu plano` : undefined}
        >
          <Plus size={16} /> Novo gatilho
        </Button>
      </div>
      {isAtTriggerLimit && (
        <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
          Limite de {triggersLimit} gatilho{triggersLimit !== 1 ? 's' : ''} atingido para o seu plano.{' '}
          {isAdmin ? 'Faça upgrade em Faturamento pra criar mais.' : 'Peça ao administrador pra fazer upgrade.'}
        </p>
      )}

      {/* Explicação rápida */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {[
          { icon: Lightning, color: 'text-brand-blue', bg: 'bg-brand-blue/10', title: 'Evento', desc: '6 tipos: novo lead, status, formulário, mensagem WA, tag adicionada ou horário.' },
          { icon: ArrowsClockwise, color: 'text-brand-cyan', bg: 'bg-brand-cyan/10', title: 'Condição', desc: 'Filtros opcionais: tag, status, formulário específico ou tag adicionada.' },
          { icon: CheckCircle, color: 'text-green-500', bg: 'bg-green-100 dark:bg-green-950/40', title: 'Múltiplas ações', desc: 'Combine ações: WA + tag + nota + status + score tudo no mesmo gatilho.' },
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

      {/* Galeria de templates */}
      <div className="rounded-2xl border bg-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowTemplates(v => !v)}
          className="w-full flex items-center justify-between px-5 py-4 hover:bg-muted/40 transition-colors text-left"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-brand-blue/10 flex items-center justify-center flex-shrink-0">
              <Lightning size={14} className="text-brand-blue" weight="fill" />
            </div>
            <div>
              <p className="text-sm font-semibold">Templates rápidos</p>
              <p className="text-xs text-muted-foreground">Comece em 1 clique — pré-configura o formulário para você</p>
            </div>
          </div>
          {showTemplates
            ? <CaretUp size={14} className="text-muted-foreground flex-shrink-0" />
            : <CaretDown size={14} className="text-muted-foreground flex-shrink-0" />
          }
        </button>

        {showTemplates && (
          <div className="px-5 pb-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
              {AUTOMATION_TEMPLATES.map(tpl => {
                const isLocked = !!tpl.plan_required && !isAiAllowed
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    className={[
                      'relative flex flex-col gap-2 p-4 rounded-2xl border-2 text-left transition-all group',
                      isLocked
                        ? 'border-border opacity-60 cursor-not-allowed'
                        : 'border-border hover:border-brand-blue/40 hover:bg-muted/30 active:scale-[0.98]',
                    ].join(' ')}
                  >
                    {/* Badge */}
                    {tpl.badge && (
                      <span className={[
                        'absolute top-3 right-3 text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full',
                        tpl.badge === 'Pro'
                          ? 'bg-violet-100 dark:bg-violet-900/40 text-violet-600 dark:text-violet-400'
                          : 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-400',
                      ].join(' ')}>
                        {tpl.badge}
                      </span>
                    )}

                    {/* Ícone */}
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 text-xl ${tpl.bgColor}`}>
                      {isLocked ? <Lock size={18} className="text-muted-foreground" weight="fill" /> : tpl.icon}
                    </div>

                    {/* Texto */}
                    <div className="space-y-0.5 pr-6">
                      <p className="text-sm font-semibold leading-tight">{tpl.name}</p>
                      <p className="text-[11px] text-muted-foreground leading-snug">{tpl.description}</p>
                    </div>

                    {/* Hover hint */}
                    {!isLocked && (
                      <p className="text-[10px] text-brand-blue font-semibold opacity-0 group-hover:opacity-100 transition-opacity">
                        Usar template →
                      </p>
                    )}
                    {isLocked && (
                      <p className="text-[10px] text-muted-foreground font-semibold">
                        Requer plano Pro
                      </p>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {/* Lista de gatilhos */}
      {isLoading ? (
        <div className="flex justify-center py-16"><CircleNotch size={28} className="animate-spin text-muted-foreground/40" /></div>
      ) : triggers?.length === 0 ? (
        <div className="text-center py-20 border-2 border-dashed rounded-3xl">
          <Robot size={40} className="mx-auto mb-3 text-muted-foreground/30" weight="duotone" />
          <p className="font-semibold text-muted-foreground">Nenhum gatilho criado</p>
          <p className="text-sm text-muted-foreground/60 mt-1">Crie seu primeiro gatilho para automatizar ações com leads.</p>
          <Button onClick={() => { setPrefillTemplate(undefined); setModal('new') }} className="mt-4 btn-shimmer"><Plus size={14} /> Criar primeiro gatilho</Button>
        </div>
      ) : (
        <div className="space-y-3">
          {triggers?.map(trigger => {
            const evtCfg = EVENT_CONFIG[trigger.event_type]
            if (!evtCfg) return null
            // Sistema AI qualifier: ocultar completamente para plano basico
            const isSystemAi = trigger.is_system && (trigger.action_type === 'ai_qualify_lead' || (trigger.actions as TriggerAction[])?.some(a => a.action_type === 'ai_qualify_lead'))
            if (isSystemAi && !isAiAllowed) return null
            const EvtIcon = evtCfg.icon

            // Resolve ações para exibição: multi-action array ou ação única legada
            const displayActions: TriggerAction[] = (trigger.actions as TriggerAction[])?.length > 0
              ? (trigger.actions as TriggerAction[])
              : trigger.action_type ? [{ action_type: trigger.action_type, action_payload: trigger.action_payload }] : []
            const firstActCfg = displayActions[0] ? ACTION_CONFIG[displayActions[0].action_type] : null

            return (
              <div key={trigger.id} className={`flex items-center gap-4 p-4 rounded-2xl border bg-card transition-all ${(!trigger.enabled || trigger.paused_by_admin) ? 'opacity-50' : ''}`}>
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <div className="w-8 h-8 rounded-xl bg-muted flex items-center justify-center flex-shrink-0">
                    <EvtIcon size={16} className={evtCfg.color} weight="fill" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{trigger.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {evtCfg.label} → {displayActions.map(a => ACTION_CONFIG[a.action_type]?.label ?? a.action_type).join(', ')}
                    </p>
                  </div>
                </div>

                <div className="hidden md:flex items-center gap-1 flex-shrink-0">
                  {displayActions.slice(0, 3).map((a, i) => {
                    const aCfg = ACTION_CONFIG[a.action_type]
                    if (!aCfg) return null
                    const AIcon = aCfg.icon
                    return (
                      <div key={i} className="flex items-center gap-1 px-2 py-1 rounded-lg bg-muted text-xs font-semibold text-muted-foreground">
                        <AIcon size={11} className={aCfg.color} weight="fill" />
                        {displayActions.length === 1 && <span>{aCfg.label}</span>}
                      </div>
                    )
                  })}
                  {displayActions.length > 3 && (
                    <div className="px-2 py-1 rounded-lg bg-muted text-xs text-muted-foreground">+{displayActions.length - 3}</div>
                  )}
                  {firstActCfg && displayActions.length === 0 && (
                    <div className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-muted text-xs font-semibold text-muted-foreground">
                      {firstActCfg.label}
                    </div>
                  )}
                </div>

                <div className="hidden sm:block text-xs text-muted-foreground text-center min-w-[60px]">
                  <p className="font-bold text-sm">{trigger.run_count}</p>
                  <p>execuções</p>
                </div>

                <div className="flex items-center gap-1.5 flex-shrink-0">
                  {/* Fase 26.13: testar sempre é seguro (nunca executa ação
                      real) — disponível pra gatilhos de sistema e do usuário */}
                  <button
                    onClick={() => setTestingTrigger(trigger)}
                    className="p-2 rounded-xl text-muted-foreground hover:text-brand-blue hover:bg-brand-blue/10 transition-colors"
                    title="Testar gatilho com um lead (simulado, sem executar ações reais)"
                  >
                    <TestTube size={15} />
                  </button>
                  {trigger.is_system ? (
                    // Gatilho de sistema: apenas admin pode pausar/retomar
                    <>
                      {/* Quota semanal — visível para admin no qualificador de IA */}
                      {isAdmin && isAiAllowed && displayActions.some(a => a.action_type === 'ai_qualify_lead') && aiQuota && (
                        <span
                          className={[
                            'hidden sm:flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold cursor-default',
                            aiQuota.pct >= 100
                              ? 'bg-red-100 dark:bg-red-950/40 text-red-600 dark:text-red-400'
                              : aiQuota.pct >= 80
                                ? 'bg-amber-100 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400'
                                : 'bg-muted text-muted-foreground',
                          ].join(' ')}
                          title={`${aiQuota.count} de ${aiQuota.limit} qualificações usadas esta semana. Renova em ${aiQuota.resets_in} dia${aiQuota.resets_in !== 1 ? 's' : ''}.`}
                        >
                          <Sparkle size={11} weight="fill" />
                          {aiQuota.count}/{aiQuota.limit}
                        </span>
                      )}

                      {/* Botão pausar/retomar — somente admin */}
                      {isAdmin && (
                        <button
                          onClick={() => pauseSystemMutation.mutate({ id: trigger.id, paused: !trigger.paused_by_admin })}
                          disabled={pauseSystemMutation.isPending}
                          className={[
                            'p-2 rounded-xl transition-colors disabled:opacity-40',
                            trigger.paused_by_admin
                              ? 'text-amber-500 hover:bg-amber-100 dark:hover:bg-amber-950/40'
                              : 'text-green-600 hover:bg-green-100 dark:hover:bg-green-950/40',
                          ].join(' ')}
                          title={trigger.paused_by_admin ? 'Retomar qualificador' : 'Pausar qualificador'}
                        >
                          {trigger.paused_by_admin
                            ? <Play size={15} weight="fill" />
                            : <Pause size={15} weight="fill" />
                          }
                        </button>
                      )}

                      <span
                        className="flex items-center gap-1 px-2 py-1 rounded-lg bg-muted text-[11px] font-semibold text-muted-foreground cursor-default"
                        title="Automação padrão do sistema — não pode ser editada ou excluída"
                      >
                        <ShieldCheck size={11} weight="fill" /> Sistema
                      </span>
                    </>
                  ) : (
                    // Gatilho do usuário: toggle + editar + excluir
                    <>
                      {(() => {
                        const hasAiAction = displayActions.some(a => a.action_type === 'ai_qualify_lead')
                        const isAiLocked = hasAiAction && !isAiAllowed
                        return (
                          <button
                            onClick={() => {
                              if (isAiLocked) {
                                toast.error('Qualificação por IA disponível nos planos Inicial, Pro e Business.')
                                return
                              }
                              toggleMutation.mutate({ id: trigger.id, enabled: !trigger.enabled })
                            }}
                            className={`p-2 rounded-xl transition-colors ${
                              isAiLocked
                                ? 'text-muted-foreground/40 cursor-not-allowed'
                                : trigger.enabled
                                  ? 'text-green-600 hover:bg-green-100 dark:hover:bg-green-950/40'
                                  : 'text-muted-foreground hover:bg-muted'
                            }`}
                            title={isAiLocked ? 'Disponível no plano Pro' : trigger.enabled ? 'Pausar' : 'Ativar'}
                          >
                            {isAiLocked ? <Lock size={15} weight="fill" /> : trigger.enabled ? <Pause size={15} weight="fill" /> : <Play size={15} weight="fill" />}
                          </button>
                        )
                      })()}
                      <button
                        onClick={() => setModal(trigger)}
                        className="p-2 rounded-xl text-muted-foreground hover:text-brand-blue hover:bg-brand-blue/10 transition-colors"
                        title="Editar"
                      >
                        <PencilSimple size={15} />
                      </button>
                      <button
                        onClick={() => setConfirmDeleteId(trigger.id)}
                        className="p-2 rounded-xl text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                        title="Remover"
                      >
                        <Trash size={15} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
      </>)}
    </div>
  )
}
