import { useRef, useState, useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  X,
  EnvelopeSimple,
  WhatsappLogo,
  Users,
  UsersThree,
  CircleNotch,
  MegaphoneSimple,
  CalendarBlank,
  Tag,
  Check,
  PaperPlaneTilt,
  Clock,
  Image,
  FileText,
  Paperclip,
  VideoCamera,
  Gauge,
  Lightning,
  Timer,
  Prohibit,
  SunHorizon,
  Plus,
  Shuffle,
  FunnelSimple,
  Warning,
  ArrowsDownUp,
  Trash,
  ShieldCheck,
  ShieldWarning,
  ChatsCircle,
  At,
  Repeat,
  QrCode,
  SealCheck,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { MessageTemplatesModal } from './MessageTemplates'
import { InstanceHealthBadge } from '@/features/whatsapp/components/InstanceHealthBadge'
import { AiMessageGenerator } from './AiMessageGenerator'
import { CampaignContactHealth } from './CampaignContactHealth'
import { useOrg } from '@/app/providers/OrgContext'
import { getWarmupState, MATURE_DAILY_CAP } from '@/shared/lib/warmup'
import { canUseOfficialWhatsApp } from '@/shared/lib/planFeatures'
import { resolvePrice } from '@/shared/lib/whatsappConversationPrice'
import { extractTemplateBodyText, extractTemplateExampleValues, resolveTemplatePreviewText } from '@/shared/lib/whatsappTemplatePreview'
import { formatMessagingLimitTier } from '@/shared/lib/messagingLimitTier'
import { CAMPAIGN_BODY_VARIABLES, VAR_TO_COLUMN } from '@/shared/lib/messageVariables'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { CustomCalendar } from '@/shared/ui/custom-calendar'
import { CustomSelect } from '@/shared/ui/custom-select'
import { LeadScoreBadge } from '@/features/leads/components/LeadScoreBadge'
import { LeadQualitySignals } from '@/features/leads/components/LeadQualitySignals'
import type { DbEmailConfig, DbWhatsAppInstance, DbLead, DbWhatsappGroup, CampaignChannel, SendSpeed, CampaignType, StepDelayCondition, InstanceLimitAction, SmartListDefinition, DbWhatsAppConversationPrice, DbWhatsAppTemplate } from '@/shared/types/database'
import { InstanceSplitConfig, type InstanceSplitEntry } from './InstanceSplitConfig'
import { useAutoEnrichLeadData } from '@/shared/hooks/useAutoEnrichLeadData'
import { PhoneFrame } from '@/features/campaigns/components/preview/PhoneFrame'
import { MessagePreview } from '@/features/campaigns/components/preview/MessagePreview'
import { fromPlainText, fromTemplate, fromInteractive } from '@/features/campaigns/components/preview/previewAdapters'
import { useSampleLead } from '@/features/campaigns/components/preview/useSampleLead'
import { useTemplateMediaPreviewUrls } from '@/features/campaigns/components/preview/useTemplateMediaPreviewUrls'
import { parseTemplateComponents } from '@/shared/lib/whatsappTemplate/parse'
import { deriveBindingSlots, validateBindings, defaultBindings, type TemplateBindings } from '@/shared/lib/whatsappTemplate/bindings'
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import { useMetaMessageState } from '@/features/campaigns/lib/useMetaMessageState'
import { buildMetaMessagePayload } from '@/features/campaigns/lib/buildMetaMessagePayload'
import { TemplateBindingsForm } from '@/features/campaigns/components/wizard/meta/TemplateBindingsForm'
import { MetaModeSelector } from '@/features/campaigns/components/wizard/meta/MetaModeSelector'
import { MetaCostEstimate } from '@/features/campaigns/components/wizard/meta/MetaCostEstimate'
import { WindowSplitSummary } from '@/features/campaigns/components/wizard/meta/WindowSplitSummary'
import { computeMetaCostEstimate } from '@/features/campaigns/lib/computeMetaCostEstimate'
import { interpolateVars } from '@/shared/lib/messageVars'
import { MediaUploadSection } from '@/features/campaigns/components/MediaUploadSection'
import { SectorTemplatesModal } from '@/features/campaigns/components/SectorTemplatesModal'
// Bloco 6b-2 (Task 2): os 2 blocos quase-duplicados de "Mensagem interativa"
// (campanha simples + por passo de sequência) agora usam o composer único
// abaixo -- InteractiveKindPicker/ButtonsEditor/ListEditor/CtaEditor/
// PixEditor/PollEditor/LocationEditor/ContactEditor/CarouselEditor saíram
// daqui porque InteractiveComposer já os importa internamente.
import { InteractiveComposer } from '@/features/campaigns/components/wizard/meta/InteractiveComposer'
import { evaluateInteractiveGate, campaignTypeAllowsInteractive } from '@/shared/lib/interactiveGate'
import { RecurrenceEditor } from './RecurrenceEditor'
import { RecurrenceQuotaForecast } from './RecurrenceQuotaForecast'
import { AudienceContractBanner } from './AudienceContractBanner'
import { defaultsFromAnchor, type RecurrenceRule } from '@/shared/lib/recurrence'
import { isUnrestricted } from '@/shared/lib/riskProfile'
import { getWaInstanceDisplayName } from '@/shared/lib/wa-instance-display'
import { fetchLeadsContactedToday } from '@/shared/lib/leadsContactedToday'
import { switchKind, type InteractiveStash } from '@/shared/lib/interactive/migrate'
import { normalizeForPersist, parseStoredInteractive } from '@/shared/lib/interactive/normalize'
import { validateInteractive, hasErrors } from '@/shared/lib/interactive/validate'
import type { InteractiveMessage, InteractiveKind } from '@/shared/lib/interactive/types'

// ── Sequence step definition ──────────────────────────────────────────────────
export interface SequenceStep {
  id: string
  channel: CampaignChannel
  body_text: string
  subject: string
  email_config_id: string
  whatsapp_instance_id: string
  // Fase 2, Bloco 4: vinculo passo->template aprovado da Meta (espelha
  // DbCampaignStep.whatsapp_template_id) -- opcional pq só se aplica quando
  // o passo usa uma instância provider='meta_official'.
  whatsapp_template_id?: string
  // Bloco 8a (Fase 3): modo de envio e bindings do template, por PASSO --
  // espelha DbCampaignStep.message_mode/template_bindings (migration 531).
  // Só se aplica quando o passo usa uma instância provider='meta_official'.
  message_mode?: 'template' | 'free' | 'combined' | null
  template_bindings?: TemplateBindings | null
  delay_hours: number
  delay_condition: StepDelayCondition
  media_url?: string
  media_type?: string
  instance_split_entries?: InstanceSplitEntry[]
  instance_limit_action?: InstanceLimitAction
  // Botões/lista deste step (Fase 12 da feature de interativas) — mesma
  // regra da campanha simples: null = texto puro, comportamento idêntico ao
  // de antes. O gate de campaignType já é satisfeito (sequence sempre
  // permite), o gate de maturidade do chip é reavaliado por step.
  interactive?: InteractiveMessage | null
}

const schema = z.object({
  name: z.string().trim().min(2, 'Mínimo 2 caracteres'),
  channel: z.enum(['email', 'whatsapp']),
  subject: z.string().optional(),
  // Achado real (relatado pelo usuário, 2026-07-31): quando a campanha tem
  // mensagem interativa configurada, o texto simples vira a legenda/corpo
  // do card interativo pra reply/list/cta/pix/carousel (description/body no
  // payload da Evolution — ver interactive-build.ts) — só poll/location/
  // contact realmente descartam esse texto. Em nenhum dos casos faz sentido
  // BLOQUEAR o salvamento por falta de texto, então a obrigatoriedade sai
  // do schema e vira checagem condicional em onSubmit/no avanço de etapa
  // (skip quando há interactiveMsg).
  body_text: z.string().trim().optional(),
  email_config_id: z.string().optional(),
  whatsapp_instance_id: z.string().optional(),
  // Fase 2, Bloco 4: vinculo campanha->template aprovado da Meta -- opcional
  // pq só se aplica ao canal WhatsApp Meta (texto livre continua válido pra
  // Evolution/e-mail e pro próprio Meta dentro da janela de 24h).
  whatsapp_template_id: z.string().optional(),
  scheduled_at: z.string().optional(),
})

type FormData = z.infer<typeof schema>

export interface CampaignPrefill {
  id?: string
  name?: string
  channel?: CampaignChannel
  subject?: string
  body_text?: string
  body_variants?: string[]
  email_config_id?: string
  whatsapp_instance_id?: string
  // Fase 2, Bloco 4: espelha DbCampaign.whatsapp_template_id -- usa `| null`
  // (diferente de whatsapp_instance_id acima) pq precisa distinguir "campanha
  // existente sem template" (null explícito, vindo do banco) de "prefill não
  // trouxe o campo" (undefined, ex. duplicar campanha), mesmo padrão já usado
  // por daily_limit/end_at/interactive nesta interface.
  whatsapp_template_id?: string | null
  scheduled_at?: string
  send_speed?: SendSpeed
  daily_limit?: number | null
  random_interval?: boolean
  work_hours_start?: string | null
  work_hours_end?: string | null
  send_optout_footer?: boolean
  end_at?: string | null
  campaign_type?: CampaignType
  // Achado 16.4: sem esses dois, o modal de edição sempre reiniciava o A/B
  // pros defaults (20%/24h), sobrescrevendo silenciosamente o valor real ao
  // salvar sem o usuário tocar nesses campos.
  ab_test_sample_pct?: number
  ab_test_eval_hours?: number
  // Achado 16.4: "Duplicar campanha" não carregava mídia nem anti-ban
  // (send_speed/daily_limit/random_interval/work_hours) — a campanha nova
  // saía sempre com os defaults do zod schema, silenciosamente diferente
  // da original que o usuário pediu pra copiar.
  media_url?: string
  media_type?: string
  // Botões/lista da campanha — nível campanha, um conjunto só (não por
  // variante). null/undefined = campanha de texto puro, comportamento
  // idêntico ao de antes desta feature existir.
  interactive?: InteractiveMessage | null
  initialLeadIds?: string[]
  existingSteps?: SequenceStep[]
  // Pré-seleciona grupo(s) de WhatsApp como destinatário e já abre no modo
  // "Disparar para grupos de WhatsApp" — usado pelo botão "Disparar" nas
  // telas de Grupos WhatsApp (lista e detalhe). Requer campaign_type='marketing'.
  initialWaGroups?: { id: string; jid: string; name: string }[]
  // Tarefa 14 (campanhas recorrentes): reservado para uma tarefa futura de
  // EDIÇÃO de uma recorrência (`campaign_schedules`) através deste mesmo
  // modal. Nenhuma tela hoje abre o modal preenchendo este campo — ele existe
  // só para o modal já reconhecer `sendMode: 'recurring'` quando essa tela
  // existir, sem precisar tocar de novo neste arquivo.
  schedule?: { id: string }
}

// Tri-estado de envio (Tarefa 14): substitui o antigo `scheduleMode` booleano
// como fonte de verdade do card escolhido no Step 3. `scheduleMode` continua
// existindo como valor DERIVADO (ver declaração de estado abaixo) para não
// exigir tocar nos ~12 usos já existentes dele no arquivo.
type SendMode = 'now' | 'once' | 'recurring'

// Extraído pra src/lib/messageVariables.ts (Fase 5 da feature de interativas) —
// fonte única compartilhada com _shared/message-vars.ts, pra impedir drift
// entre o que o composer oferece e o que o envio sabe interpolar.
const VARIABLES = CAMPAIGN_BODY_VARIABLES

// Ultimate Code Review Fase 1.2 (CRÍTICO): o bucket `campaign-media` deixou
// de ser público (migration 355) — qualquer pessoa sem login lia
// /storage/v1/object/public/campaign-media/<org_id>/<arquivo>, inclusive
// propostas comerciais em PDF/DOCX anexadas a campanhas. Com o bucket
// privado, `getPublicUrl()` devolve uma URL que sempre 400 — trocado por
// `createSignedUrl()` nos 4 pontos de upload deste arquivo. TTL de 10 anos
// espelha exatamente o padrão já em produção para `lead-photos`
// (collect-leads/index.ts, PHOTO_SIGNED_URL_TTL_SECONDS) — sem esse prazo
// longo, mídia de campanha enviada há meses pararia de carregar no preview
// e na Evolution API sem nenhum mecanismo de renovação hoje.
const CAMPAIGN_MEDIA_SIGNED_URL_TTL_SECONDS = 315_360_000

async function signCampaignMediaUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from('campaign-media')
    .createSignedUrl(path, CAMPAIGN_MEDIA_SIGNED_URL_TTL_SECONDS)
  if (error || !data?.signedUrl) {
    throw new Error(`Erro ao gerar link da mídia: ${error?.message ?? 'signedUrl ausente'}`)
  }
  return data.signedUrl
}

// Fase 9 da auditoria (achado crítico do Calendário): `new Date(iso).toISOString().slice(0,16)`
// sempre devolve a hora em UTC, mas <input type="datetime-local"> (e o
// CustomCalendar) tratam essa string como hora LOCAL — um scheduled_at de
// 09:00 BRT salvo no banco (12:00 UTC) reabria no modal mostrando "12:00",
// e salvar de novo sem notar empurrava o agendamento +3h a cada edição.
// Usa os getters locais do Date (mesmo padrão já corrigido em 6 Edge
// Functions no incidente de timezone desta auditoria) em vez de toISOString.
function toLocalDatetimeValue(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const STEPS = [
  { title: 'Canal', subtitle: 'Tipo de disparo', icon: MegaphoneSimple },
  { title: 'Mensagem', subtitle: 'Texto e mídia', icon: EnvelopeSimple },
  { title: 'Destinatários', subtitle: 'Selecionar leads', icon: Users },
  { title: 'Agendamento', subtitle: 'Data e hora do envio', icon: CalendarBlank },
]

// ── Tipo auxiliar para grupos com membros ─────────────────────────────────────
interface GroupWithMemberIds {
  id: string
  name: string
  color: string
  icon: string
  description: string | null
  lead_group_members: { lead_id: string }[]
}

// ── Main modal ────────────────────────────────────────────────────────────────
export function CampaignCreateModal({
  onClose,
  onSuccess,
  prefill,
  fullScreen,
}: {
  onClose: () => void
  onSuccess: () => void
  prefill?: CampaignPrefill
  // Abre o modal ocupando quase toda a viewport em vez do diálogo centralizado
  // padrão — usado quando o disparo já vem com contexto definido (ex: botão
  // "Disparar" de um grupo específico), pra dar mais espaço de trabalho.
  fullScreen?: boolean
}) {
  const {
    org, canUseWhatsApp, plan, profile, isAdmin,
    campaignSchedulesLimit, whatsappCampaignsRemaining, effectiveWhatsappCampaignLimit,
  } = useOrg()
  const [step, setStep] = useState(0)
  const { confirm, dialog: closeConfirmDialog } = useAlertDialog()
  const [channel, setChannel] = useState<CampaignChannel>(
    prefill?.channel === 'whatsapp' ? 'whatsapp' : 'email'
  )
  // Fase 2, Bloco 4: distingue Evolution de Meta sem tocar o schema
  // persistido -- channel continua só 'email'|'whatsapp' no banco (nunca
  // renomear), waProvider é estado PURO de wizard, nunca serializado no
  // payload de criação da campanha. null quando channel='email' ou quando
  // nenhum dos 2 cards de WhatsApp foi escolhido ainda. Ao editar uma
  // campanha existente (prefill.channel==='whatsapp'), o provider real só é
  // conhecido depois que a query whatsappInstances carrega (efeito
  // dedicado logo abaixo, perto da declaração de providerInstances) --
  // resolver aqui no useState inicial não é possível.
  const [waProvider, setWaProvider] = useState<'evolution' | 'meta_official' | null>(null)
  // Bloco 6b-1 (Fase 3): estado unificado de modo/template/bindings da
  // mensagem Meta -- sincronizado com `chosenTemplate` (derivado de
  // react-hook-form, ver efeito logo após a declaração de `chosenTemplate`
  // mais abaixo) em vez de duplicar o controle de qual template está
  // selecionado. `data.whatsapp_template_id` do submit deixa de ser lido
  // pelos 3 pontos de gravação a partir da Task 7 -- `buildMetaMessagePayload`
  // usa `metaMessageState.template` diretamente.
  const metaMessageState = useMetaMessageState()
  const [isSequence, setIsSequence] = useState(prefill?.campaign_type === 'sequence')
  const [sequenceSteps, setSequenceSteps] = useState<SequenceStep[]>(
    prefill?.existingSteps && prefill.existingSteps.length > 0
      ? prefill.existingSteps
      : [
          {
            id: crypto.randomUUID(),
            channel: 'email',
            body_text: '',
            subject: '',
            email_config_id: '',
            whatsapp_instance_id: '',
            delay_hours: 0,
            delay_condition: 'always',
          },
          {
            id: crypto.randomUUID(),
            channel: 'whatsapp',
            body_text: '',
            subject: '',
            email_config_id: '',
            whatsapp_instance_id: '',
            delay_hours: 24,
            delay_condition: 'if_not_replied',
          },
        ]
  )
  const [campaignType, setCampaignType] = useState<CampaignType>(prefill?.campaign_type ?? 'prospecting')
  const [selectedLeads, setSelectedLeads] = useState<Set<string>>(
    () => new Set(prefill?.initialLeadIds ?? [])
  )
  // Rastreia quais ids de selectedLeads vieram de seleção manual (aba "Leads"),
  // separado de quais vieram só por pertencer a um grupo selecionado — sem isso,
  // desmarcar um grupo removia até leads que o usuário tinha marcado manualmente
  // e que por coincidência também eram membros daquele grupo.
  const [manualLeadIds, setManualLeadIds] = useState<Set<string>>(
    () => new Set(prefill?.initialLeadIds ?? [])
  )
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(new Set())
  // Grupos de WhatsApp selecionados como destinatário, chaveados pelo id da linha
  // whatsapp_groups (não pelo jid) — guarda jid+name para persistir em campaign_recipients.
  const [selectedWaGroups, setSelectedWaGroups] = useState<Map<string, { jid: string; name: string }>>(
    () => new Map((prefill?.initialWaGroups ?? []).map(g => [g.id, { jid: g.jid, name: g.name }]))
  )
  const [mentionAllGroups, setMentionAllGroups] = useState(false)
  const [recipientMode, setRecipientMode] = useState<'leads' | 'groups' | 'smart_list' | 'whatsapp_groups'>(
    prefill?.initialWaGroups?.length ? 'whatsapp_groups' : 'leads'
  )
  const [smartListId, setSmartListId] = useState<string>('')
  // Guarda o SmartListDefinition (filtros) da smart list selecionada, não só
  // o array de leads resolvidos -- necessário pra recorrência (Tarefa 14),
  // que precisa persistir os FILTROS (audience_filters) pra re-resolver a
  // cada ocorrência, não a lista de IDs congelada de agora.
  const [selectedSmartListFilters, setSelectedSmartListFilters] = useState<SmartListDefinition | null>(null)
  const [smartListLoading, setSmartListLoading] = useState(false)
  const [loading, setLoading] = useState(false)
  const [isStepping, setIsStepping] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [leadSearch, setLeadSearch] = useState('')
  const [leadTagFilter, setLeadTagFilter] = useState<string>('todos')
  const [sendMode, setSendMode] = useState<SendMode>(
    prefill?.schedule ? 'recurring' : prefill?.scheduled_at ? 'once' : 'now'
  )
  // scheduleMode é DERIVADO, não substituído -- os ~12 usos existentes (aviso
  // de conflito, cálculo de status, resumo, guard de submit, label do botão)
  // continuam corretos sem tocar em nenhum deles.
  const scheduleMode = sendMode !== 'now'
  const isRecurring = sendMode === 'recurring'

  const [scheduledAt, setScheduledAt] = useState(
    prefill?.scheduled_at ? toLocalDatetimeValue(prefill.scheduled_at) : ''
  )

  const [recurrenceRule, setRecurrenceRule] = useState<RecurrenceRule>(() =>
    defaultsFromAnchor('monthly', new Date(Date.now() + 24 * 60 * 60_000))
  )
  const [recurrenceEndsAt, setRecurrenceEndsAt] = useState<string | null>(null)
  const [recurrenceMaxOccurrences, setRecurrenceMaxOccurrences] = useState<number | null>(null)

  // Achado real na verificação ao vivo: recurrenceRule nascia de
  // Date.now()+24h no mount e só resincronizava com a data escolhida no
  // calendário se o usuário clicasse numa aba de frequência -- como
  // "Mensal" já vem pré-selecionada, o fluxo normal (escolher a data e
  // seguir) nunca disparava o setFreq, então a prévia mostrava dia/hora
  // da montagem do componente, não da data de fato escolhida. Resincroniza
  // sempre que a âncora muda, preservando a frequência já selecionada.
  useEffect(() => {
    if (!isRecurring || !scheduledAt) return
    setRecurrenceRule((prev) => defaultsFromAnchor(prev.freq, new Date(scheduledAt)))
    // só a âncora (scheduledAt) deve disparar a resincronização; recurrenceRule.freq é lido via updater function, não precisa estar na dep array (eslint-disable antigo removido -- lint confirma que a dep array já está completa sem ele)
  }, [isRecurring, scheduledAt])

  // Anti-ban settings
  const [sendSpeed, setSendSpeed] = useState<SendSpeed>(prefill?.send_speed ?? 'medio')
  // Defaults mais seguros: limite diário e intervalo aleatório ativos por padrão
  // em campanha nova (sem prefill) — reduz o risco de banimento sem exigir que
  // o usuário conheça as boas práticas anti-ban de antemão.
  const [dailyLimitEnabled, setDailyLimitEnabled] = useState(prefill ? prefill.daily_limit != null : true)
  const [dailyLimit, setDailyLimit] = useState(prefill?.daily_limit ?? 100)
  const [randomInterval, setRandomInterval] = useState(prefill?.random_interval ?? true)
  const [sendOptOutFooter, setSendOptOutFooter] = useState(prefill?.send_optout_footer ?? true)
  const [workHoursEnabled, setWorkHoursEnabled] = useState(prefill ? prefill.work_hours_start != null : true)
  const [workHoursStart, setWorkHoursStart] = useState(prefill?.work_hours_start ?? '08:00')
  const [workHoursEnd, setWorkHoursEnd] = useState(prefill?.work_hours_end ?? '18:00')
  const [endAtEnabled, setEndAtEnabled] = useState(prefill?.end_at != null)
  const [endAt, setEndAt] = useState(prefill?.end_at ? toLocalDatetimeValue(prefill.end_at) : '')

  const [antiBanApplied, setAntiBanApplied] = useState(false)

  // Multi-instance split state
  const [instanceSplitEntries, setInstanceSplitEntries] = useState<InstanceSplitEntry[]>([])
  const [instanceLimitAction, setInstanceLimitAction] = useState<InstanceLimitAction>('wait')

  const [showTemplates, setShowTemplates] = useState(false)
  const [showAiGenerator, setShowAiGenerator] = useState(false)
  const [showSectorTemplates, setShowSectorTemplates] = useState(false)

  // Modais dos steps de sequência: qual step + qual tipo de modal está aberto
  const [seqStepActiveModal, setSeqStepActiveModal] = useState<{ stepIdx: number; type: 'templates' | 'sector' | 'ai' } | null>(null)
  const seqStepRefs = useRef<(HTMLTextAreaElement | null)[]>([])

  const isEditing = !!prefill?.id

  // Carregar configuração de instâncias existente ao abrir modal em modo edição
  useEffect(() => {
    if (!isEditing || !prefill?.id) return
    let cancelled = false
    supabase
      .from('campaign_instance_configs')
      .select('id, instance_id, split_pct, on_limit_action')
      .eq('campaign_id', prefill.id)
      .is('step_id', null)
      .order('sort_order', { ascending: true })
      .then(({ data }) => {
        if (cancelled) return
        const rows = data as Array<{ id: string; instance_id: string; split_pct: number; on_limit_action: string }> | null
        if (rows && rows.length >= 2) {
          setInstanceSplitEntries(
            rows.map(cfg => ({
              id: cfg.id,
              instance_id: cfg.instance_id,
              split_pct: cfg.split_pct,
            }))
          )
          setInstanceLimitAction((rows[0].on_limit_action as InstanceLimitAction) ?? 'wait')
        }
      })
    return () => { cancelled = true }
  }, [isEditing, prefill?.id])

  // Variantes de mensagem A/B/C
  const [variantBodies, setVariantBodies] = useState<string[]>(
    prefill?.body_variants && prefill.body_variants.length > 0
      ? prefill.body_variants
      : [prefill?.body_text ?? '']
  )
  const [activeVariant, setActiveVariant] = useState(0)
  const [abTestSamplePct, setAbTestSamplePct] = useState(prefill?.ab_test_sample_pct ?? 20)
  const [abTestEvalHours, setAbTestEvalHours] = useState(prefill?.ab_test_eval_hours ?? 24)
  const variantRefs = useRef<(HTMLTextAreaElement | null)[]>([null, null, null])

  // Interativa (Fase 10 da feature de interativas) — nível campanha, um
  // conjunto só (não por variante, decisão travada do plano). `interactiveStash`
  // guarda a forma anterior ao trocar de tipo no picker (switchKind), pra não
  // perder conteúdo já preenchido se o usuário voltar pro tipo anterior.
  const [interactiveMsg, setInteractiveMsg] = useState<InteractiveMessage | null>(
    () => parseStoredInteractive(prefill?.interactive ?? null)
  )
  const [interactiveStash, setInteractiveStash] = useState<InteractiveStash>({})

  // Bug real (relatado pelo usuário, 2026-08-02): "Mensagem interativa" é
  // recurso exclusivo do WhatsApp (Meta não tem esse conceito em e-mail),
  // mas o estado ficava preso em memória se o usuário montasse uma
  // interativa com channel='whatsapp' e depois trocasse pra 'email' — a
  // seção some da tela (fix abaixo em interactiveAllowedForCampaignType),
  // mas sem isto o valor não-nulo continuava sendo salvo/validado.
  useEffect(() => {
    if (channel !== 'whatsapp' && interactiveMsg) {
      setInteractiveStash(prev => ({ ...prev, [interactiveMsg.kind]: interactiveMsg }))
      setInteractiveMsg(null)
    }
  }, [channel, interactiveMsg])

  function handleSelectInteractiveKind(kind: InteractiveKind | null) {
    if (kind === null) {
      if (interactiveMsg) {
        setInteractiveStash(prev => ({ ...prev, [interactiveMsg.kind]: interactiveMsg }))
      }
      setInteractiveMsg(null)
      return
    }
    const { next, stash } = switchKind(interactiveMsg, kind, interactiveStash)
    setInteractiveMsg(next)
    setInteractiveStash(stash)
  }

  // Media state
  const [mediaFile, setMediaFile] = useState<File | null>(null)
  const [mediaPreviewUrl, setMediaPreviewUrl] = useState<string | null>(null)
  const [mediaType, setMediaType] = useState<string | null>(null)
  const [isUploading, setIsUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Per-step media files for sequence steps (index → file+preview+type)
  const [seqStepMedia, setSeqStepMedia] = useState<Record<number, { file: File; preview: string; type: string } | null>>({})

  function handleStepMediaSelect(stepIdx: number, e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 50 * 1024 * 1024) { setError('Arquivo muito grande. Máximo: 50 MB.'); return }
    const preview = URL.createObjectURL(file)
    const type = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : 'document'
    setSeqStepMedia(prev => {
      if (prev[stepIdx]?.preview) URL.revokeObjectURL(prev[stepIdx]!.preview)
      return { ...prev, [stepIdx]: { file, preview, type } }
    })
    e.target.value = ''
  }

  function handleStepMediaRemove(stepIdx: number) {
    setSeqStepMedia(prev => {
      if (prev[stepIdx]?.preview) URL.revokeObjectURL(prev[stepIdx]!.preview)
      const next = { ...prev }
      delete next[stepIdx]
      return next
    })
  }

  // Bloco 8a (Fase 3): equivalente por-passo de useMetaMessageState
  // (Bloco 6b-1) -- sem hook, porque não dá pra chamar hook dentro de um
  // .map() por step (violaria as regras de hooks do React). selectStepTemplate
  // zera/inicializa message_mode e bindings ao trocar de template, mesmo
  // raciocínio de useMetaMessageState.selectTemplate.
  function selectStepTemplate(idx: number, tpl: DbWhatsAppTemplate | null) {
    setSequenceSteps(prev => prev.map((s, i) => {
      if (i !== idx) return s
      if (!tpl) return { ...s, whatsapp_template_id: undefined, message_mode: null, template_bindings: null }
      const parsed = parseTemplateComponents(tpl.components as unknown[])
      return { ...s, whatsapp_template_id: tpl.id, message_mode: 'template', template_bindings: defaultBindings(parsed) }
    }))
  }

  function setStepMode(idx: number, mode: MessageMode) {
    setSequenceSteps(prev => prev.map((s, i) => i === idx ? { ...s, message_mode: mode } : s))
  }

  function updateStepBindings(idx: number, partial: Partial<TemplateBindings>) {
    setSequenceSteps(prev => prev.map((s, i) => i === idx ? { ...s, template_bindings: s.template_bindings ? { ...s.template_bindings, ...partial } : (partial as TemplateBindings) } : s))
  }

  // Achado 16.3: com deps `[]`, essa closure de cleanup capturava
  // mediaPreviewUrl/seqStepMedia do MOMENTO DO MOUNT (null/{}) pra sempre —
  // qualquer blob URL selecionado depois nunca era revogado no unmount real,
  // só os intermediários (via o revoke dentro dos próprios setState acima).
  // Refs mantidos em sincronia a cada render resolvem sem precisar colocar
  // os valores no array de deps (o que rodaria o cleanup a cada mudança,
  // não só no unmount).
  const mediaPreviewUrlRef = useRef(mediaPreviewUrl)
  mediaPreviewUrlRef.current = mediaPreviewUrl
  const seqStepMediaRef = useRef(seqStepMedia)
  seqStepMediaRef.current = seqStepMedia

  useEffect(() => {
    return () => {
      if (mediaPreviewUrlRef.current) URL.revokeObjectURL(mediaPreviewUrlRef.current)
      Object.values(seqStepMediaRef.current).forEach(m => { if (m?.preview) URL.revokeObjectURL(m.preview) })
    }
  }, [])

  const isDuplicate = !!prefill?.name && !isEditing

  // Achado 16.3: clicar no backdrop (ou no X) fechava o modal na hora,
  // mesmo depois do usuário ter avançado por várias etapas do wizard —
  // sem nenhum confirm(), o progresso de uma sequência de 4 etapas some
  // com um clique acidental fora do modal.
  function handleRequestClose() {
    if (step > 0) {
      confirm({
        title: 'Sair agora?',
        description: 'O progresso desta campanha será descartado.',
        confirmLabel: 'Sair mesmo assim',
        cancelLabel: 'Continuar editando',
        onConfirm: onClose,
      })
      return
    }
    onClose()
  }

  const { register, handleSubmit, formState: { errors }, watch, control, setValue, trigger, setError: setFieldError } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      channel: prefill?.channel ?? 'email',
      name: prefill?.name ?? '',
      subject: prefill?.subject ?? '',
      body_text: prefill?.body_text ?? '',
      email_config_id: prefill?.email_config_id ?? '',
      whatsapp_instance_id: prefill?.whatsapp_instance_id ?? '',
      // Fase 2, Bloco 4 (fix pós-revisão): faltava aqui -- sem isso,
      // `watch('whatsapp_template_id')` ficava sempre undefined ao
      // editar/duplicar uma campanha Meta com template já vinculado, e a
      // regra de persistência do onSubmit gravava `null` de volta,
      // apagando o vínculo silenciosamente a cada edição.
      whatsapp_template_id: prefill?.whatsapp_template_id ?? '',
    },
  })

  const { data: emailConfigs } = useQuery<DbEmailConfig[]>({
    queryKey: ['email-configs', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('email_configs').select('id, name, from_name, from_email, is_verified').eq('is_verified', true)
      if (error) throw error
      return (data ?? []) as DbEmailConfig[]
    },
    enabled: !!org?.id,
  })

  // Chave própria (NÃO 'whatsapp-instances') — essa query filtra por status='connected',
  // enquanto Connections.tsx/WhatsAppGroups.tsx buscam todas as instâncias sem filtro.
  // Compartilhar a mesma chave fazia o cache de uma sobrescrever o da outra (quem
  // buscasse por último "vencia"), fazendo conexões desconectadas sumirem da tela de
  // Conexões por até staleTime (60s) depois de abrir este modal.
  const { data: whatsappInstances } = useQuery<DbWhatsAppInstance[]>({
    queryKey: ['whatsapp-instances-connected', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('whatsapp_instances').select('*').eq('status', 'connected').eq('org_id', org!.id)
      if (error) throw error
      return (data ?? []) as DbWhatsAppInstance[]
    },
    enabled: !!org?.id && canUseWhatsApp,
  })

  // Fase 2, Bloco 4: toda leitura de instância WhatsApp no wizard passa a
  // usar esta lista FILTRADA por waProvider, nunca whatsappInstances cru
  // -- evita misturar Evolution e Meta no mesmo seletor/auto-seleção.
  const providerInstances = useMemo(
    () => (whatsappInstances ?? []).filter(i => i.provider === waProvider),
    [whatsappInstances, waProvider],
  )
  const hasEvolutionInstance = useMemo(
    () => (whatsappInstances ?? []).some(i => i.provider === 'evolution'),
    [whatsappInstances],
  )
  const hasMetaInstance = useMemo(
    () => (whatsappInstances ?? []).some(i => i.provider === 'meta_official'),
    [whatsappInstances],
  )

  // Fase 2, Bloco 4 (Step 7): ao editar uma campanha WhatsApp simples
  // existente (prefill.channel==='whatsapp'), waProvider precisa refletir o
  // provider REAL da instância já vinculada -- mas essa instância só é
  // conhecida depois que a query whatsappInstances (assíncrona) carrega, o
  // que acontece bem depois do useState inicial de waProvider (Step 2,
  // sempre null no mount). Por isso este é um useEffect SEPARADO, não algo
  // resolvido junto no useState. Usa um ref (não um valor derivado de
  // waProvider) pra rodar só uma vez: se resolvesse com base em
  // `waProvider === null`, escolher o card "Email" depois (que também seta
  // waProvider de volta pra null, de propósito) faria este efeito reagir de
  // novo e reverter a escolha do usuário pro provider antigo da campanha.
  // Sequência (isSequence) fica fora deste escopo: campaigns.whatsapp_instance_id
  // sempre é null para campanha_type='sequence' (cada passo tem a sua
  // própria instância), então prefill.whatsapp_instance_id nunca populado
  // nesse caso -- resolver o provider por-step de uma sequência existente
  // fica como limitação conhecida (mesma nota já documentada na Task 3).
  const prefillProviderResolvedRef = useRef(false)
  useEffect(() => {
    if (prefillProviderResolvedRef.current) return
    if (prefill?.channel !== 'whatsapp' || !prefill?.whatsapp_instance_id) return
    if (!whatsappInstances) return
    const inst = whatsappInstances.find(i => i.id === prefill.whatsapp_instance_id)
    if (inst) {
      setWaProvider(inst.provider)
      prefillProviderResolvedRef.current = true
    }
  }, [whatsappInstances, prefill?.channel, prefill?.whatsapp_instance_id])

  // Fase 2, Bloco 4 (Task 5): todos os preços BR de uma vez (mesmo padrão
  // de WhatsAppTemplates.tsx:79-87) -- resolvido client-side pela categoria
  // REAL do template escolhido via resolvePrice(), em vez de fixar
  // MARKETING no .eq() do servidor. Isso substitui a estimativa antiga
  // "assume MARKETING sempre", que ficou desatualizada desde que o Bloco 2
  // implementou o vínculo campanha↔template de verdade (Task 4 deste
  // bloco). Tabela é de preço público (não por-org), RLS libera SELECT pra
  // todo authenticated — mesmo padrão já usado em Connections.tsx.
  const { data: conversationPrices } = useQuery<DbWhatsAppConversationPrice[]>({
    queryKey: ['whatsapp-conversation-prices'],
    queryFn: async () => {
      const { data, error } = await supabase.from('whatsapp_conversation_prices').select('*').eq('country', 'BR')
      if (error) throw error
      return data ?? []
    },
    enabled: !!org?.id && canUseWhatsApp,
    staleTime: 10 * 60_000,
  })

  // Fase 9 da auditoria: nada avisava sobre 2 campanhas agendadas pra mesma
  // instância no mesmo horário — decisão do usuário (2026-07-30): aviso não-
  // bloqueante, sem impedir a criação (a cota/warmup por instância já convive
  // bem com isso, é só sinal pro usuário revisar se foi intencional).
  const { data: scheduledCampaignsForConflict } = useQuery<{ id: string; name: string; scheduled_at: string; whatsapp_instance_id: string | null; email_config_id: string | null; channel: CampaignChannel }[]>({
    queryKey: ['campaigns-schedule-conflict-check', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaigns')
        .select('id, name, scheduled_at, whatsapp_instance_id, email_config_id, channel')
        .eq('org_id', org!.id)
        .eq('status', 'agendada')
        .not('scheduled_at', 'is', null)
      if (error) throw error
      return (data ?? []) as { id: string; name: string; scheduled_at: string; whatsapp_instance_id: string | null; email_config_id: string | null; channel: CampaignChannel }[]
    },
    enabled: !!org?.id && scheduleMode,
  })

  // Tarefa 14 (campanhas recorrentes): contagem de recorrências ATIVAS da org
  // (enabled=true), pra desabilitar o card "Repetir" quando o limite do plano
  // já foi atingido — mesmo cálculo do trigger de enforcement no backend
  // (migration 452), só que aqui é feedback antecipado na UI.
  const { data: activeSchedulesCount } = useQuery({
    queryKey: ['campaign-schedules-count', org?.id],
    queryFn: async () => {
      const { count } = await supabase
        .from('campaign_schedules')
        .select('id', { count: 'exact', head: true })
        .eq('org_id', org!.id)
        .eq('enabled', true)
      return count ?? 0
    },
    enabled: !!org?.id && step === 3,
    staleTime: 60_000,
  })

  // Reservado pra uma futura tela de EDIÇÃO de recorrência via este modal —
  // nenhuma tela hoje chama este modal com `prefill.schedule`, então isto é
  // sempre false no momento (scheduleLimitReached sempre considera o limite).
  const isEditingSchedule = Boolean(prefill?.schedule?.id)
  const scheduleLimitReached =
    !isEditingSchedule &&
    activeSchedulesCount !== undefined &&
    activeSchedulesCount >= campaignSchedulesLimit

  // Bug real achado ao vivo (Task 13 Step 3, 2026-09-30, teste de sequência
  // multicanal com WhatsApp/Meta): `channel` é o state do modo campanha
  // SIMPLES (sempre 'email' por padrão) e nunca é atualizado quando
  // `isSequence=true` -- todo código que decide "qual contato (email/phone)
  // este destinatário precisa ter" tem que resolver o canal EFETIVO, que em
  // sequência vem do 1º passo (mesmo padrão já usado em `channel: isSequence
  // ? (sequenceSteps[0]?.channel ?? 'email') : data.channel` no submit,
  // mais abaixo). Usar `channel` puro nesses pontos desabilitava/filtrava
  // errado leads só-WhatsApp numa sequência que começa por WhatsApp.
  const recipientChannel: CampaignChannel = isSequence ? (sequenceSteps[0]?.channel ?? 'email') : channel

  // Fase 9 da auditoria: o aviso de opt-out (Fase 8.6, abaixo) só existia no
  // modo "Leads" — nos modos Grupos/Smart List, os leads resolvidos vêm de
  // fora do array `leads` carregado (pode passar de milhares), então usa a
  // RPC get_at_risk_recipient_ids (via POST, sem risco de URL longa) em vez
  // de reusar `displayLeads` como o modo Leads faz.
  const { data: groupOrSmartListAtRiskIds = [] } = useQuery<string[]>({
    queryKey: ['campaign-at-risk-recipients', recipientChannel, Array.from(selectedLeads).sort().join(',')],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_at_risk_recipient_ids' as never, {
        p_lead_ids: Array.from(selectedLeads),
        p_channel: recipientChannel,
      } as never)
      if (error) throw error
      return (data ?? []) as unknown as string[]
    },
    enabled: recipientMode !== 'leads' && selectedLeads.size > 0,
  })

  // Warmup state — derivado após watch e whatsappInstances estarem disponíveis
  const _watchedInstanceId = useWatch({ control, name: 'whatsapp_instance_id' })
  const _selectedInstanceId = _watchedInstanceId ?? ''
  const selectedInstance = whatsappInstances?.find(i => i.id === _selectedInstanceId) ?? null

  // Fase 2, Bloco 4 (Task 4): templates aprovados da instância Meta escolhida
  // -- só aparecem os que já passaram pela aprovação da Meta (status
  // 'approved'); um pausado/rejeitado depois de configurado já cai pro
  // fallback de texto livre no backend (Bloco 2), então nem faz sentido
  // oferecer aqui. Escopo desta task: só campanha SIMPLES (waProvider só
  // existe nesse contexto) -- um seletor por-step pra sequência ficou como
  // follow-up explícito (ver nota no payload de submit, mais abaixo).
  //
  // Fase 2, Bloco 4 (Task 5, fix pós-revisão): NÃO gatear por `waProvider`
  // aqui -- em modo edição/duplicação, `waProvider` só resolve depois de um
  // useEffect assíncrono (acima, espera `whatsappInstances` carregar e casar
  // com `prefill.whatsapp_instance_id`). Enquanto isso não resolve,
  // `selectedMetaInstanceId` ficava `undefined`, a query de templates abaixo
  // ficava desabilitada, e o bloco de custo (mais abaixo) mostrava "sem
  // template" mesmo a campanha já tendo um template pago vinculado -- achado
  // real (HIGH) da revisão do commit 2de8d80. Deriva direto de
  // `selectedInstance` (já calculado acima a partir de `_watchedInstanceId` +
  // `whatsappInstances`), sem depender do efeito separado de `waProvider`.
  const selectedMetaInstanceId = selectedInstance?.provider === 'meta_official' ? selectedInstance.id : undefined
  // Achado real (2026-09-30, teste ao vivo de sequência com template de
  // carrossel): o comentário original acima ("follow-up explícito" nunca
  // fechado) avisava que esta query só cobria campanha SIMPLES -- o seletor
  // de template por-passo (Bloco 8a, `stepChosenTemplate`/`selectStepTemplate`
  // mais abaixo) já existia na UI, mas `selectableTemplates` nunca incluía a
  // instância de NENHUM passo de sequência, só `selectedMetaInstanceId`
  // (campo de instância única, que não existe/não é preenchido em modo
  // sequência). Resultado: o dropdown de template de qualquer passo de
  // sequência só mostrava "Sem template (texto livre)", mesmo com uma
  // instância Meta real selecionada naquele passo. Fix: juntar a instância
  // única (se houver) com as instâncias Meta de todos os passos de WhatsApp
  // da sequência antes de consultar.
  const sequenceMetaInstanceIds = sequenceSteps
    .filter(s => s.channel === 'whatsapp' && s.whatsapp_instance_id)
    .map(s => whatsappInstances?.find(i => i.id === s.whatsapp_instance_id))
    .filter((i): i is NonNullable<typeof i> => i?.provider === 'meta_official')
    .map(i => i.id)
  const metaInstanceIds = Array.from(new Set([
    ...(selectedMetaInstanceId ? [selectedMetaInstanceId] : []),
    ...sequenceMetaInstanceIds,
  ])).sort()
  // Bloco 6b-1 (Fase 3): também traz templates 'pending' (não só 'approved')
  // -- o usuário PODE escolher um template ainda em análise da Meta, o
  // Bloco 6a já trata isso no backend com o gate `template_pending`
  // (pausando a campanha até aprovar). Renomeado approvedTemplates ->
  // selectableTemplates pra refletir que agora inclui pendentes.
  const { data: selectableTemplates } = useQuery<DbWhatsAppTemplate[]>({
    queryKey: ['whatsapp-templates-selectable', metaInstanceIds.join(',')],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_templates')
        .select('*')
        .eq('org_id', org!.id)
        .in('instance_id', metaInstanceIds)
        .in('status', ['approved', 'pending'])
        .order('name')
      if (error) throw error
      return (data ?? []) as DbWhatsAppTemplate[]
    },
    enabled: !!org?.id && metaInstanceIds.length > 0,
  })

  // Visibilidade do cooldown anti-ban (lead_instance_contacted) — os 3 modos
  // de seleção relevantes (leads/smart_list/groups) convergem pro mesmo
  // estado `selectedLeads`; whatsapp_groups fica de fora (grupo não é lead,
  // essa regra não se aplica). Debounce de 400ms pra não disparar uma RPC a
  // cada clique enquanto o usuário monta a seleção.
  const [debouncedLeadIds, setDebouncedLeadIds] = useState<string[]>([])
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedLeadIds(recipientMode === 'whatsapp_groups' ? [] : Array.from(selectedLeads))
    }, 400)
    return () => clearTimeout(timer)
  }, [selectedLeads, recipientMode])

  const { data: contactedTodaySet } = useQuery({
    queryKey: ['leads-contacted-today', selectedInstance?.id, debouncedLeadIds],
    queryFn: () => fetchLeadsContactedToday(supabase, debouncedLeadIds, selectedInstance!.id),
    enabled: channel === 'whatsapp' && !!selectedInstance?.id && debouncedLeadIds.length > 0,
  })
  const contactedTodayCount = contactedTodaySet?.size ?? 0

  // Instância usada pra filtrar/exibir grupos de WhatsApp: campanha simples usa
  // o campo único whatsapp_instance_id (_selectedInstanceId); sequência não tem
  // instância no nível da campanha — cada step WhatsApp escolhe a sua, então usa
  // a do primeiro step de WhatsApp configurado (a validação em goNext() garante
  // que todos os steps de WhatsApp usam a MESMA instância quando há grupo).
  const groupsInstanceId = isSequence
    ? (sequenceSteps.find(s => s.channel === 'whatsapp')?.whatsapp_instance_id || '')
    : _selectedInstanceId

  // Bloco F (Task 3): detecta se ALGUM destinatário desta campanha vai ser
  // enviado via instância meta_official (API oficial da Meta) — cobre tanto
  // campanha simples (instância única ou split multi-instância) quanto
  // sequência (cada passo de WhatsApp pode ter sua própria instância/split).
  // Só decide se mostra o aviso de custo estimado no passo de revisão.
  const metaOfficialInstanceIds = new Set(
    (whatsappInstances ?? []).filter(i => i.provider === 'meta_official').map(i => i.id)
  )
  const usesMetaOfficialInstance = isSequence
    ? sequenceSteps.some(s =>
        s.channel === 'whatsapp' && (
          metaOfficialInstanceIds.has(s.whatsapp_instance_id) ||
          (s.instance_split_entries ?? []).some(e => metaOfficialInstanceIds.has(e.instance_id))
        )
      )
    : channel === 'whatsapp' && (
        instanceSplitEntries.length >= 2
          ? instanceSplitEntries.some(e => metaOfficialInstanceIds.has(e.instance_id))
          : metaOfficialInstanceIds.has(_selectedInstanceId)
      )

  // Kill-switch (Bloco E) -- reusa a mesma detecção acima (cobre split e
  // sequência) pra impedir a CRIAÇÃO da campanha, não só avisar. Achado ao
  // vivo (teste de validação, 2026-09-21): sem isso, o usuário conseguia
  // criar a campanha normalmente e só descobria o bloqueio depois, pelo
  // destinatário falho com error_kind='meta_org_blocked'.
  const blockedByOfficialKillSwitch = usesMetaOfficialInstance && !!org?.official_whatsapp_blocked

  // Grupo de WhatsApp: disponível em campanha simples de marketing (sem split) ou
  // em qualquer sequência (campaignType não existe/é ignorado em sequência —
  // persiste sempre 'sequence', então não faz sentido exigi-lo aqui). Não exige
  // ainda ter um passo de WhatsApp configurado — essa e a regra de "mesma
  // instância em todo passo, sem split" são validadas no goNext() do Step 1,
  // quando os passos já existem; aqui é só a decisão inicial de intenção.
  // Bug real (relatado pelo usuário, 2026-07-30): a condição só exigia
  // campaignType==='marketing' no ramo NÃO-sequência — em sequência, grupos
  // ficavam disponíveis mesmo com objetivo "Prospecção" selecionado, violando
  // a mesma regra de negócio documentada abaixo (grupo nunca vira lead/Kanban/
  // qualificação por IA — Prospecção faz exatamente isso).
  // Fase 2, Bloco 4: instância meta_official (Cloud API) não suporta grupo --
  // antes o bloqueio só acontecia reativamente em goNext(), deixando a aba
  // "Grupos WhatsApp" visível e clicável até o usuário tentar avançar. Em
  // sequência, waProvider reflete só o card escolhido na Etapa 0 (que é
  // null quando isSequence, já que os 3 cards só existem pra campanha
  // simples e todos chamam setIsSequence(false)) -- então esta checagem é
  // inofensiva pra sequência (null !== 'meta_official' é sempre true) e só
  // some a UI de fato pra campanha simples com o card Meta selecionado. A
  // validação reativa de goNext() continua como rede de segurança pro caso
  // de sequência com instância Meta escolhida por passo.
  const groupModeAvailable = canUseWhatsApp && campaignType === 'marketing' && waProvider !== 'meta_official' && (
    isSequence || (channel === 'whatsapp' && instanceSplitEntries.length < 2)
  )
  // Achado real (relatado pelo usuário, 2026-07-31): esta tela sempre calculava
  // o cronograma de aquecimento a partir de connected_at, ignorando o
  // risk_profile — um chip em Modo Livre continuava aparecendo travado em
  // "Dia 1 de 10, máx 15/dia" mesmo com as proteções desligadas de verdade no
  // backend (Fase 3.4 do plano Anti-ban v3). `warmup` vira null pra 'livre',
  // o que já esconde o banner de aquecimento e o rótulo de teto sugerido.
  // Fase 2, Bloco 3: instância meta_official não tem aquecimento de verdade
  // (Cloud API, não WhatsApp Web) -- warmup null aqui já esconde o banner
  // de aquecimento, o rótulo "limitado pelo aquecimento" e o bloqueio de
  // velocidade por warmup mais abaixo, sem precisar tocar em cada um.
  const warmup = (channel === 'whatsapp' && selectedInstance?.connected_at != null && selectedInstance.risk_profile !== 'livre' && selectedInstance?.provider !== 'meta_official')
    ? getWarmupState(selectedInstance.connected_at)
    : null
  const warmupEndDateLabel = (warmup?.isWarmup && selectedInstance?.connected_at)
    ? (() => {
        const d = new Date(selectedInstance.connected_at)
        d.setDate(d.getDate() + 21)
        return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long' })
      })()
    : null

  // Gate de interativa (Fase 10) — só marketing/sequence, chip maduro, E a
  // org com a feature flag ligada (achado real: antes desta correção, o
  // composer nunca checava `organizations.interactive_messages_enabled` —
  // só o backend checava, no envio. Resultado: qualquer org via o seletor de
  // tipos, montava botões, salvava, enviava... e degradava pra texto puro em
  // silêncio no servidor, sem nenhum aviso em lugar nenhum da UI. A flag é
  // pra ser um rollout controlado — sem este check, ela nunca controlava a
  // UI, só o envio). Em modo multi-instância (várias conexões dividindo a
  // campanha) não há um "selectedInstance" único pra avaliar aqui — o gate
  // real por chip roda no envio (send-whatsapp/index.ts, por config), então
  // a UI fica permissiva nesse caso (o backend protege de qualquer forma) e
  // só bloqueia quando dá pra saber com certeza que o chip está imaturo.
  // Bug real (relatado pelo usuário, 2026-08-02): faltava o channel ===
  // 'whatsapp' aqui — "Mensagem interativa" (botões/lista/PIX/carrossel/
  // enquete/localização/contato) é exclusivo do WhatsApp, mas o gate só
  // olhava campaignType, deixando a seção aparecer também em campanhas de
  // e-mail (marketing/sequência não-WhatsApp).
  // Fase 2, Bloco 4 (revertido nesta task -- mensagens interativas LIVRES
  // liberadas pro canal Meta, ver interactiveGate/interactivePickerDisabled
  // mais abaixo, depois de within24hSetWizard): esta variável também é
  // usada em modo sequência (gate do composer geral, não por-step), onde
  // waProvider é sempre null, então não precisa de checagem de provider
  // aqui -- o gate por-step real pra sequência usa stepInstance?.provider
  // (ver o IIFE do InteractiveComposer por passo, mais abaixo).
  const interactiveAllowedForCampaignType = channel === 'whatsapp' && campaignTypeAllowsInteractive(campaignType) && org?.interactive_messages_enabled === true
  // interactiveGate/interactivePickerDisabled (gate de MATURIDADE de chip +
  // janela de 24h pra Meta) precisam de within24hSetWizard, calculado mais
  // abaixo -- ver a declaração completa logo depois dele.

  // Sincroniza whatsapp_instance_id e instanceSplitEntries com a lista carregada via useQuery.
  // O CustomSelect exibe o primeiro item visualmente mas nunca chama onValueChange automaticamente,
  // então o campo do form e o estado splitEntries ficam vazios até o usuário interagir.
  //
  // Fase 2, Bloco 4: usa providerInstances (filtrada por waProvider) em vez
  // de whatsappInstances cru, e a condição virou `!currentBelongsToProvider`
  // em vez de `!currentId` -- INTENCIONAL: ao trocar de card na Etapa 0
  // (Evolution -> Meta ou vice-versa), a instância já selecionada pertence
  // ao provider ERRADO e precisa ser TROCADA, não só preenchida se vazia.
  // Sem essa mudança, trocar de card manteria a instância do card anterior
  // selecionada silenciosamente.
  useEffect(() => {
    if (!providerInstances.length) return
    const currentId = _watchedInstanceId
    const currentBelongsToProvider = providerInstances.some(i => i.id === currentId)
    if (providerInstances.length === 1) {
      if (!currentBelongsToProvider) setValue('whatsapp_instance_id', providerInstances[0].id)
    } else {
      // Multi-instância: inicializa com a primeira instância se ainda não há seleção do provider certo
      if (!currentBelongsToProvider && instanceSplitEntries.length === 0) {
        const firstId = providerInstances[0].id
        setValue('whatsapp_instance_id', firstId)
        setInstanceSplitEntries([{ id: crypto.randomUUID(), instance_id: firstId, split_pct: 100 }])
      }
    }
  }, [providerInstances, _watchedInstanceId, instanceSplitEntries.length, setValue])

  // Grupos de WhatsApp pertencem a UMA instância específica (a que é membro do
  // grupo na Evolution API) — não fazem sentido se o usuário trocar de instância
  // depois de selecionar (ex: voltou pro Step 1, mudou a instância, avançou de
  // novo) nem em conjunto com split multi-instância (≥2 conexões), já que a
  // Evolution só consegue postar num grupo pela sessão que é membro dele. Limpa
  // a seleção nesses dois casos para nunca persistir group_jid de uma instância
  // com whatsapp_instance_id de outra, ou com split ativo.
  const prevInstanceIdRef = useRef(_selectedInstanceId)
  useEffect(() => {
    if (prevInstanceIdRef.current !== _selectedInstanceId) {
      prevInstanceIdRef.current = _selectedInstanceId
      setSelectedWaGroups(new Map())
    }
  }, [_selectedInstanceId])

  useEffect(() => {
    if (instanceSplitEntries.length >= 2) {
      setSelectedWaGroups(new Map())
      setRecipientMode(prev => prev === 'whatsapp_groups' ? 'leads' : prev)
    }
  }, [instanceSplitEntries.length])

  // Grupo de WhatsApp só é permitido em campanhas 'marketing' (só envia, sem
  // automação) — 'prospecting' qualifica o lead e move no Kanban, e grupo
  // nunca pode virar lead/Kanban/qualificação por IA (restrição de negócio).
  // Limpa a seleção se o usuário mudar de objetivo depois de já ter escolhido
  // grupos (Step 0 é decidido antes do Step 2, mas o usuário pode voltar).
  // Bug real (relatado pelo usuário, 2026-07-30): a exceção "!isSequence"
  // abaixo deixava a seleção de grupo intocada ao trocar pra Prospecção EM
  // sequência — groupModeAvailable escondia o toggle, mas o estado ficava
  // preso em memória (recipientMode ainda 'whatsapp_groups'), então a
  // campanha continuava mirando grupos apesar do toggle sumir da tela.
  // A regra vale igual pra sequência e não-sequência — sem exceção.
  useEffect(() => {
    if (campaignType !== 'marketing') {
      setSelectedWaGroups(new Map())
      setRecipientMode(prev => prev === 'whatsapp_groups' ? 'leads' : prev)
    }
  }, [campaignType])

  // Auto-clamp de velocidade: functional update evita closure stale
  useEffect(() => {
    if (!warmup?.isWarmup) return
    const order: SendSpeed[] = ['lento', 'medio', 'rapido']
    setSendSpeed(prev =>
      order.indexOf(prev) > order.indexOf(warmup.maxSpeed) ? warmup.maxSpeed : prev
    )
  }, [warmup?.maxSpeed, warmup?.isWarmup])

  // Auto-clamp de limite diário: re-clampa quando a instância muda e o teto de aquecimento baixa
  useEffect(() => {
    if (!warmup?.isWarmup || !dailyLimitEnabled) return
    setDailyLimit(prev => Math.min(prev, warmup.maxPerDay))
  }, [warmup?.isWarmup, warmup?.maxPerDay, dailyLimitEnabled])

  // Chave estável dos canais da sequência — evita inline computation como dependência de useEffect
  const channelsKey = useMemo(
    () => sequenceSteps.map(s => s.channel).join(','),
    [sequenceSteps]
  )

  // Reseta condições de avanço inválidas quando o canal de um step anterior muda.
  // Mantido fora do render para evitar setState dentro de IIFE (React warning + loop infinito).
  useEffect(() => {
    setSequenceSteps(prev => prev.map((s, idx) => {
      if (idx === 0) return s
      const prevChannel = prev[idx - 1]?.channel ?? 'email'
      const valid = ['always', ...(prevChannel === 'email' ? ['if_not_opened', 'if_not_clicked'] : []), ...(prevChannel === 'whatsapp' ? ['if_not_replied'] : [])]
      return valid.includes(s.delay_condition) ? s : { ...s, delay_condition: 'always' as const }
    }))
  }, [channelsKey])

  const { data: leads } = useQuery<DbLead[]>({
    queryKey: ['leads-all', org?.id, leadSearch],
    queryFn: async () => {
      // Oportunidades do Radar ainda pendentes ou recusadas não são leads de
      // verdade — nunca devem poder ser selecionadas pra receber uma campanha.
      let q = supabase.from('leads').select('*').neq('status', 'descartado')
        .or('radar_status.is.null,radar_status.eq.aceito').order('name').limit(500)
      if (leadSearch.trim()) q = q.ilike('name', `%${leadSearch.trim()}%`)
      const { data, error } = await q
      if (error) throw error
      return (data ?? []) as DbLead[]
    },
    enabled: step === 2 && !!org?.id,
  })

  // Enriquece email e CNPJ via RDAP para leads .br sem esses dados, em background.
  // Garante que leads mostrados aqui tenham email mesmo sem passar pela tela de leads.
  useAutoEnrichLeadData(step === 2 ? leads : undefined)

  const { data: smartLists } = useQuery<{ id: string; name: string; color: string; filters: import('@/shared/types/database').SmartListDefinition }[]>({
    queryKey: ['smart-lists-modal', org?.id],
    queryFn: async () => {
      // Achado 17.1: descartar `error` transformava uma falha real (rede/RLS)
      // em "nenhuma smart list" — indistinguível de uma org sem smart lists.
      const { data, error } = await supabase.from('smart_lists').select('id, name, color, filters').eq('org_id', org!.id).order('name')
      if (error) throw error
      return (data ?? []) as { id: string; name: string; color: string; filters: import('@/shared/types/database').SmartListDefinition }[]
    },
    enabled: step === 2 && !!org?.id,
  })

  const { data: leadGroups } = useQuery<GroupWithMemberIds[]>({
    queryKey: ['lead-groups-campaign', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('lead_groups')
        .select('id, name, color, icon, description, lead_group_members(lead_id)')
        .eq('org_id', org!.id)
        .order('name')
      if (error) throw error
      return (data ?? []) as unknown as GroupWithMemberIds[]
    },
    enabled: step === 2 && !!org?.id,
  })

  // Grupos de WhatsApp sincronizados para a instância escolhida no Step 1.
  const { data: waGroups } = useQuery<DbWhatsappGroup[]>({
    queryKey: ['campaign-wa-groups', org?.id, groupsInstanceId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_groups')
        .select('*')
        .eq('org_id', org!.id)
        .eq('instance_id', groupsInstanceId)
        .order('is_favorite', { ascending: false })
        .order('name')
      if (error) throw error
      return (data ?? []) as DbWhatsappGroup[]
    },
    enabled: step === 2 && !!org?.id && !!groupsInstanceId,
  })

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const MAX_MEDIA_SIZE = 50 * 1024 * 1024 // 50 MB
    if (file.size > MAX_MEDIA_SIZE) {
      setError(`Arquivo muito grande (${(file.size / 1024 / 1024).toFixed(1)} MB). Máximo: 50 MB.`)
      return
    }
    setMediaFile(file)
    if (file.type.startsWith('image/')) setMediaType('image')
    else if (file.type.startsWith('video/')) setMediaType('video')
    else setMediaType('document')
    setMediaPreviewUrl(prev => {
      if (prev) URL.revokeObjectURL(prev)
      return URL.createObjectURL(file)
    })
  }

  function handleRemoveMedia() {
    setMediaPreviewUrl(prev => {
      if (prev) URL.revokeObjectURL(prev)
      return null
    })
    setMediaFile(null)
    setMediaType(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  // Upload por card do carrossel (Fase 13) — imediato, independente por
  // índice. Ver comentário em CarouselEditor.tsx: isso substitui o desenho
  // original do plano (lote via Promise.all no submit) porque
  // validateInteractive já exige imageUrl válido pra liberar salvar.
  async function uploadCarouselImage(file: File, cardIndex: number): Promise<string> {
    const MAX_MEDIA_SIZE = 50 * 1024 * 1024
    if (file.size > MAX_MEDIA_SIZE) {
      throw new Error(`Imagem muito grande (${(file.size / 1024 / 1024).toFixed(1)} MB). Máximo: 50 MB.`)
    }
    // Fase 29.4: accept="image/*" no <input> é só dica de UI, não bloqueia
    // nada — sem esta checagem, o contentType declarado (controlado pelo
    // cliente) subia pro bucket junto com bytes arbitrários. O bucket já
    // tem allowed_mime_types no banco (defesa real), mas isso só rejeita
    // depois do upload tentar; validar aqui dá feedback imediato e correto
    // pro card de carrossel, que só faz sentido receber imagem mesmo.
    const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      throw new Error('Formato de imagem não suportado. Use JPEG, PNG, GIF ou WebP.')
    }
    const ext = file.name.split('.').pop() ?? 'bin'
    const path = `${org!.id}/carousel-card-${cardIndex}-${Date.now()}.${ext}`
    const { error: uploadErr } = await supabase.storage
      .from('campaign-media')
      .upload(path, file, { contentType: file.type, upsert: false })
    if (uploadErr) throw new Error(`Erro ao enviar imagem: ${uploadErr.message}`)
    return signCampaignMediaUrl(path)
  }

  function toggleLead(id: string) {
    setSelectedLeads(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setManualLeadIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // Tags presentes nos leads carregados — alimenta o filtro de tag do picker
  const availableLeadTags = useMemo(() => {
    if (!leads) return []
    const set = new Set<string>()
    leads.forEach(l => l.tags?.forEach(t => t && set.add(t)))
    return Array.from(set).sort()
  }, [leads])

  // Lista exibida após aplicar o filtro de tag, com leads que têm contato primeiro
  const displayLeads = useMemo(() => {
    if (!leads) return []
    const filtered = leadTagFilter === 'todos' ? leads : leads.filter(l => l.tags?.includes(leadTagFilter))
    return [...filtered].sort((a, b) => {
      const aHas = recipientChannel === 'email' ? !!a.email : !!a.phone
      const bHas = recipientChannel === 'email' ? !!b.email : !!b.phone
      if (aHas === bHas) return 0
      return aHas ? -1 : 1
    })
  }, [leads, leadTagFilter, recipientChannel])

  // Só relevante pro canal Meta oficial -- Evolution não tem janela de 24h.
  // Usa a RPC instance-scoped (migration 526), filtrada pela conexão que vai
  // EFETIVAMENTE disparar -- diferente da RPC org-wide usada em Leads.tsx/
  // Kanban, aqui precisa ser exata: a janela da Meta é por par
  // instância+telefone, um lead pode ter respondido pra OUTRO número da
  // mesma org e mesmo assim falhar aqui.
  const { data: within24hDataWizard } = useQuery<{ lead_id: string; last_reply_at: string }[]>({
    queryKey: ['leads-last-whatsapp-reply-instance', selectedMetaInstanceId, displayLeads.map(l => l.id).join(',')],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_leads_last_whatsapp_reply_by_instance' as never, {
        p_lead_ids: displayLeads.map(l => l.id),
        p_instance_id: selectedMetaInstanceId,
      } as never)
      if (error) throw error
      return (data ?? []) as { lead_id: string; last_reply_at: string }[]
    },
    enabled: waProvider === 'meta_official' && !!selectedMetaInstanceId && displayLeads.length > 0,
  })
  const within24hSetWizard = useMemo(() => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000
    return new Set(
      (within24hDataWizard ?? [])
        .filter(r => new Date(r.last_reply_at).getTime() >= cutoff)
        .map(r => r.lead_id),
    )
  }, [within24hDataWizard])

  // Gate de interativa, parte 2 (ver interactiveAllowedForCampaignType mais
  // acima) -- precisa ficar DEPOIS de within24hSetWizard porque o caso Meta
  // usa esse cálculo em vez de evaluateInteractiveGate.
  //
  // Reabertura pro canal Meta (mensagens interativas LIVRES: reply/list/cta/
  // carousel, confirmadas ao vivo nos spikes F1-F5 -- ver
  // docs/superpowers/specs/2026-09-23-meta-fase3-spikes.md): evaluateInteractiveGate
  // é 100% um conceito Evolution (maturidade/aquecimento do chip via
  // connected_at) -- a Meta não tem aquecimento, o bloqueio real dela é de
  // TIER (já tratado em eligibility.ts/meta_quality_red etc., em outro
  // lugar) e a restrição real de mensagem LIVRE é a janela de 24h (CSW).
  // Reusa within24hSetWizard (já calculado acima pro mesmo
  // selectedMetaInstanceId usado pelos badges "dentro de 24h" da lista de
  // leads, Step 2) como sinal de UI -- autoridade final continua sendo a
  // checagem em tempo de ENVIO (isWithin24hWindow/dispatchMetaMessage no
  // backend, resolveMetaInteractive), isto aqui é só pra não deixar o
  // usuário configurar uma interativa que vai falhar pra 100% dos
  // selecionados.
  const isMetaInteractiveInstance = channel === 'whatsapp' && selectedInstance?.provider === 'meta_official'
  const interactiveGate = (channel === 'whatsapp' && selectedInstance?.connected_at && !isMetaInteractiveInstance)
    ? evaluateInteractiveGate(selectedInstance.connected_at, new Date(), isUnrestricted(selectedInstance.risk_profile))
    : null
  const interactivePickerDisabled = !interactiveAllowedForCampaignType || (
    isMetaInteractiveInstance ? within24hSetWizard.size === 0 : interactiveGate?.allowed === false
  )

  // ── Aviso de variáveis sem dados ─────────────────────────────────────────────
  // Detecta quais variáveis ({empresa}, {cidade}, etc.) o template usa e verifica
  // quantos destinatários selecionados estão sem o dado preenchido — leads manuais
  // ou do Google Maps que vieram incompletos deixariam a variável vazia na mensagem.
  // Mapeia a variável → coluna do banco + rótulo amigável.
  // Fase 3 (Bloco 2a): VAR_TO_COLUMN foi extraído pra src/shared/lib/messageVariables.ts
  // (agora importado acima) pra ser reusado por template-bindings.ts.

  const subjectValue = watch('subject') ?? ''
  const usedTemplateVars = useMemo(() => {
    const text = [subjectValue, ...variantBodies].join(' ').toLowerCase()
    return Object.keys(VAR_TO_COLUMN).filter(v => text.includes(`{${v}}`))
  }, [subjectValue, variantBodies])

  // Conta destinatários sem dado, em chunks (cobre seleção via picker, Smart List ou grupo).
  // Limitado a 1500 leads para não disparar muitas queries; acima disso o aviso é omitido.
  const selectedIdsKey = useMemo(() => [...selectedLeads].sort().join(','), [selectedLeads])
  const { data: missingVarCounts } = useQuery<Record<string, number>>({
    queryKey: ['campaign-missing-vars', org?.id, selectedIdsKey, usedTemplateVars.join(',')],
    enabled: step === 3 && !isEditing && selectedLeads.size > 0 && selectedLeads.size <= 1500 && usedTemplateVars.length > 0,
    staleTime: 30_000,
    queryFn: async () => {
      const ids = [...selectedLeads]
      const cols = Array.from(new Set(usedTemplateVars.map(v => VAR_TO_COLUMN[v].col)))
      const counts: Record<string, number> = {}
      usedTemplateVars.forEach(v => { counts[v] = 0 })
      const CHUNK = 300
      for (let i = 0; i < ids.length; i += CHUNK) {
        const slice = ids.slice(i, i + CHUNK)
        const { data, error } = await supabase
          .from('leads')
          .select(['id', ...cols].join(','))
          .in('id', slice)
        if (error) throw error
        for (const row of (data ?? []) as unknown as Record<string, unknown>[]) {
          for (const v of usedTemplateVars) {
            const val = row[VAR_TO_COLUMN[v].col]
            if (val == null || String(val).trim() === '') counts[v]++
          }
        }
      }
      return counts
    },
  })

  function toggleAll() {
    // Só opera em leads que têm o contato necessário para o canal da campanha
    const contactLeads = displayLeads.filter(l => recipientChannel === 'email' ? !!l.email : !!l.phone)
    const allSelected = contactLeads.length > 0 && contactLeads.every(l => selectedLeads.has(l.id))
    if (allSelected) {
      const next = new Set(selectedLeads)
      contactLeads.forEach(l => next.delete(l.id))
      setSelectedLeads(next)
      setManualLeadIds(prev => {
        const nextManual = new Set(prev)
        contactLeads.forEach(l => nextManual.delete(l.id))
        return nextManual
      })
    } else {
      const next = new Set(selectedLeads)
      contactLeads.forEach(l => next.add(l.id))
      setSelectedLeads(next)
      setManualLeadIds(prev => {
        const nextManual = new Set(prev)
        contactLeads.forEach(l => nextManual.add(l.id))
        return nextManual
      })
    }
  }

  async function toggleGroup(group: GroupWithMemberIds) {
    const allMemberIds = group.lead_group_members.map(m => m.lead_id)

    if (selectedGroups.has(group.id)) {
      // Remover grupo: nenhum contato novo entra, então não precisa da
      // resolução assíncrona abaixo — só decide o que sai da seleção.
      setSelectedGroups(prev => {
        const next = new Set(prev)
        next.delete(group.id)
        // Remove leads que pertencem SOMENTE a este grupo
        const otherGroupLeadIds = new Set(
          (leadGroups ?? [])
            .filter(g => next.has(g.id))
            .flatMap(g => g.lead_group_members.map(m => m.lead_id))
        )
        setSelectedLeads(prev2 => {
          const next2 = new Set(prev2)
          for (const id of allMemberIds) {
            // Não remove um lead que também foi selecionado manualmente na aba
            // "Leads" — sem esse cheque, desmarcar o grupo apagava a seleção
            // manual de qualquer lead que por coincidência também fosse membro.
            if (!otherGroupLeadIds.has(id) && !manualLeadIds.has(id)) next2.delete(id)
          }
          return next2
        })
        return next
      })
      return
    }

    // Adicionar grupo: só inclui quem tem o contato do canal. `leads` (aba
    // "Leads") é limitado a 500 registros — um membro fora desse recorte
    // antes entrava incondicionalmente ("inclui para não perder"), driblando
    // o filtro. Busca o contato direto pra quem não está no mapa carregado,
    // em vez de assumir que tem contato válido.
    const leadsById = new Map((leads ?? []).map(l => [l.id, l]))
    const missingIds = allMemberIds.filter(id => !leadsById.has(id))
    let extraContactById = new Map<string, { email: string | null; phone: string | null }>()
    if (missingIds.length > 0) {
      const { data, error } = await supabase.from('leads').select('id, email, phone').in('id', missingIds)
      if (error) console.error('[CampaignCreateModal] falha ao buscar contato de membros de grupo:', error.message)
      extraContactById = new Map((data ?? []).map(l => [l.id, l]))
    }
    const groupLeadIds = allMemberIds.filter(id => {
      const lead = leadsById.get(id) ?? extraContactById.get(id)
      return recipientChannel === 'email' ? !!lead?.email : !!lead?.phone
    })

    setSelectedGroups(prev => new Set(prev).add(group.id))
    setSelectedLeads(prev2 => {
      const next2 = new Set(prev2)
      for (const id of groupLeadIds) next2.add(id)
      return next2
    })
  }

  function toggleWaGroup(group: DbWhatsappGroup) {
    setSelectedWaGroups(prev => {
      const next = new Map(prev)
      if (next.has(group.id)) next.delete(group.id)
      else next.set(group.id, { jid: group.group_jid, name: group.name })
      return next
    })
  }

  function updateVariant(idx: number, value: string) {
    setVariantBodies(prev => { const next = [...prev]; next[idx] = value; return next })
    if (idx === 0) setValue('body_text', value)
  }

  function insertVariable(tag: string) {
    const idx = activeVariant
    const el = variantRefs.current[idx]
    const current = variantBodies[idx] ?? ''
    if (!el) { updateVariant(idx, current + tag); return }
    const start = el.selectionStart ?? 0
    const end = el.selectionEnd ?? 0
    updateVariant(idx, current.slice(0, start) + tag + current.slice(end))
    setTimeout(() => { el.focus(); el.setSelectionRange(start + tag.length, start + tag.length) }, 0)
  }

  function insertVariableToStep(stepIdx: number, tag: string) {
    const el = seqStepRefs.current[stepIdx]
    const current = sequenceSteps[stepIdx]?.body_text ?? ''
    if (!el) {
      setSequenceSteps(prev => prev.map((s, i) => i === stepIdx ? { ...s, body_text: current + tag } : s))
      return
    }
    const start = el.selectionStart ?? 0
    const end = el.selectionEnd ?? 0
    const newText = current.slice(0, start) + tag + current.slice(end)
    setSequenceSteps(prev => prev.map((s, i) => i === stepIdx ? { ...s, body_text: newText } : s))
    setTimeout(() => { el.focus(); el.setSelectionRange(start + tag.length, start + tag.length) }, 0)
  }

  async function goNext() {
    if (isStepping) return
    setIsStepping(true)
    try {
    setError(null)
    if (step === 0) {
      setStep(1)
    } else if (step === 1) {
      if (isSequence) {
        const ok = await trigger(['name'])
        if (!ok) return
        if (sequenceSteps.length === 0) {
          setError('Adicione pelo menos 1 passo à sequência.')
          return
        }
        // Validate each step
        for (let i = 0; i < sequenceSteps.length; i++) {
          const s = sequenceSteps[i]
          // Mesma regra do topo do formulário: mensagem interativa usa o
          // texto como legenda do card, não como mensagem principal — só
          // bloqueia por falta de texto quando o passo NÃO tem interativa.
          // Bloco 8a (Fase 3): mesmo raciocínio de `isTemplateMode` no ramo
          // não-sequência (goNext, mais abaixo) -- em modo 'template' puro o
          // body_text nunca é enviado (nem lido pelo backend), então exigir
          // texto aqui bloquearia o avanço à toa pra todo step Meta em modo
          // template. Sem essa exceção, a UI da Task 3 ficaria inutilizável
          // no caso mais comum (template puro, sem texto livre nenhum).
          if (!(s.channel === 'whatsapp' && (s.interactive || s.message_mode === 'template')) && !s.body_text.trim()) {
            setError(`Passo ${i + 1} está sem mensagem.`)
            return
          }
          if (s.channel === 'email' && !s.email_config_id) {
            setError(`Passo ${i + 1} (Email): selecione uma conta de email.`)
            return
          }
          if (s.channel === 'email' && !s.subject.trim()) {
            setError(`Passo ${i + 1} (Email): preencha o assunto do email.`)
            return
          }
          // Achado 16.1: essa checagem exigia a instância ESCALAR mesmo num
          // passo legitimamente multi-instância — onde whatsapp_instance_id
          // é null por design (o split vive em instance_split_entries). Sem
          // o `&& < 2`, era IMPOSSÍVEL salvar a edição de qualquer sequência
          // multi-instância: a validação bloqueava antes mesmo de chegar no
          // save que reinsere campaign_instance_configs.
          if (s.channel === 'whatsapp' && !s.whatsapp_instance_id && (s.instance_split_entries?.length ?? 0) < 2) {
            setError(`Passo ${i + 1} (WhatsApp): selecione uma instância WhatsApp.`)
            return
          }
          if (s.channel === 'whatsapp' && (s.instance_split_entries?.length ?? 0) >= 2) {
            const hasEmpty = (s.instance_split_entries ?? []).some(e => !e.instance_id)
            if (hasEmpty) {
              setError(`Passo ${i + 1} (WhatsApp): selecione conexão em todas as entradas de split.`)
              return
            }
            const total = (s.instance_split_entries ?? []).reduce((a, e) => a + e.split_pct, 0)
            if (total !== 100) {
              setError(`Passo ${i + 1} (WhatsApp): soma dos % deve ser 100%. Atual: ${total}%`)
              return
            }
          }
          // Bloco 8a (Fase 3): valida bindings de template por PASSO -- mesma
          // ideia da validação de campanha simples (Bloco 6b-2, mais abaixo),
          // agora que cada step tem seu próprio message_mode/template_bindings
          // (Task 1/2/3). Só relevante quando há template escolhido em modo
          // não-'free' (sem template não há bindings pra validar).
          if (s.whatsapp_template_id && s.message_mode && s.message_mode !== 'free' && s.template_bindings) {
            const stepTemplate = selectableTemplates?.find(t => t.id === s.whatsapp_template_id)
            if (stepTemplate) {
              const parsed = parseTemplateComponents(stepTemplate.components as unknown[])
              const issues = validateBindings(parsed, s.template_bindings, org!.id)
              if (issues.length > 0) {
                setError(`Passo ${i + 1}: configuração do template incompleta — ${issues[0].message}`)
                return
              }
            }
          }
        }
        // Grupo de WhatsApp só pertence a UMA instância específica (a que é
        // membro dele na Evolution) — todo passo de WhatsApp da sequência
        // precisa usar essa mesma instância, sem split multi-instância.
        if (recipientMode === 'whatsapp_groups') {
          const whatsappSteps = sequenceSteps.filter(s => s.channel === 'whatsapp')
          if (whatsappSteps.length === 0) {
            setError('Uma sequência para grupos de WhatsApp precisa de pelo menos 1 passo de WhatsApp.')
            return
          }
          const hasSplitStep = whatsappSteps.some(s => (s.instance_split_entries?.length ?? 0) >= 2)
          if (hasSplitStep) {
            setError('Campanhas de grupo não podem usar split multi-instância em nenhum passo — um grupo só pertence a uma conexão específica.')
            return
          }
          const distinctInstances = new Set(whatsappSteps.map(s => s.whatsapp_instance_id))
          if (distinctInstances.size > 1) {
            setError('Para campanhas de grupo, todos os passos de WhatsApp da sequência precisam usar a mesma instância — a que é membro dos grupos selecionados.')
            return
          }
          // WhatsApp API Oficial (Bloco B): grupos nunca funcionam com Meta —
          // bloqueia aqui em vez de deixar o usuário descobrir só quando
          // TODOS os destinatários voltarem "falhou".
          const metaStep = whatsappSteps.find(s => whatsappInstances?.find(i => i.id === s.whatsapp_instance_id)?.provider === 'meta_official')
          if (metaStep) {
            setError('Grupos de WhatsApp não funcionam com a API oficial da Meta — escolha uma conexão Evolution para esta sequência ou desligue "Disparar para grupos".')
            return
          }
        }
        // Bloco 8a (Fase 3): validação de bindings de template por passo já
        // acontece dentro do loop "Validate each step" acima -- fecha o
        // follow-up que o Bloco 6b-2 tinha deixado explícito aqui (na época,
        // SequenceStep não tinha message_mode/template_bindings próprios).
        setStep(isEditing ? 3 : 2)
      } else {
        const fields: (keyof FormData)[] = ['name', 'body_text']
        if (channel === 'email') fields.push('email_config_id', 'subject')
        else fields.push('whatsapp_instance_id')
        const ok = await trigger(fields)
        if (!ok) return
        // Validação manual de campos obrigatórios por canal (z.string().optional() passa string vazia)
        // Mensagem interativa (WhatsApp) usa o texto como legenda do card, não
        // como mensagem principal — só bloqueia por falta de texto quando NÃO
        // há interativa configurada (achado real, 2026-07-31). Mesmo raciocínio
        // pra template Meta selecionado (isTemplateMode): a textarea de texto
        // livre fica escondida nesse modo (ver bloco !isTemplateMode mais abaixo),
        // então body_text vazio é esperado e não deve bloquear o avanço --
        // body_text nunca é usado em modo template (nem enviado pelo backend,
        // nem exibido em CampaignDetail.tsx, que lê o texto do template a
        // partir de whatsapp_template_id).
        if (!(channel === 'whatsapp' && (interactiveMsg || isTemplateMode)) && !watch('body_text')?.trim()) {
          setFieldError('body_text', { message: 'Mensagem obrigatória' })
          return
        }
        if (channel === 'whatsapp' && !watch('whatsapp_instance_id')) {
          setFieldError('whatsapp_instance_id', { message: 'Selecione uma instância do WhatsApp' })
          return
        }
        // WhatsApp API Oficial (Bloco B): mesmo bloqueio do ramo de sequência
        // acima — cobre tanto instância única quanto split multi-instância.
        if (channel === 'whatsapp' && recipientMode === 'whatsapp_groups') {
          const candidateInstanceIds = instanceSplitEntries.length >= 2
            ? instanceSplitEntries.map(e => e.instance_id)
            : [watch('whatsapp_instance_id')]
          const hasMetaInstance = candidateInstanceIds.some(id =>
            whatsappInstances?.find(i => i.id === id)?.provider === 'meta_official'
          )
          if (hasMetaInstance) {
            setError('Grupos de WhatsApp não funcionam com a API oficial da Meta — escolha uma conexão Evolution ou desligue "Disparar para grupos".')
            return
          }
        }
        if (channel === 'email' && !watch('email_config_id')) {
          setFieldError('email_config_id', { message: 'Selecione uma configuração de email' })
          return
        }
        if (channel === 'email' && !watch('subject')?.trim()) {
          setFieldError('subject', { message: 'Assunto é obrigatório para campanhas de email' })
          return
        }
        if (channel === 'whatsapp' && instanceSplitEntries.length >= 2) {
          const hasEmpty = instanceSplitEntries.some(e => !e.instance_id)
          if (hasEmpty) {
            setError('Selecione uma conexão WhatsApp para todas as entradas de split.')
            return
          }
          const total = instanceSplitEntries.reduce((a, e) => a + e.split_pct, 0)
          if (total !== 100) {
            setError(`A soma dos percentuais deve ser 100%. Atual: ${total}%`)
            return
          }
        }
        // Bloco 6b-2 (Task 3): até aqui, bindings de template incompletos (ex.:
        // variável de corpo sem nenhum binding definido) só eram descobertos no
        // BACKEND (Bloco 6a, error_kind='template_invalid'), por destinatário,
        // com a campanha já criada. Valida aqui pra bloquear o avanço de etapa
        // antes disso -- só relevante quando HÁ template escolhido (sem
        // template não há bindings pra validar).
        if (waProvider === 'meta_official' && metaMessageState.template && metaMessageState.bindings) {
          const parsedForValidation = parseTemplateComponents((metaMessageState.template.components as unknown[]) ?? [])
          const issues = validateBindings(parsedForValidation, metaMessageState.bindings, org!.id)
          if (issues.length > 0) {
            setError(`Configuração do template incompleta: ${issues[0].message}`)
            return
          }
        }
        // In edit mode skip recipient step (recipients are already saved)
        setStep(isEditing ? 3 : 2)
      }
    } else if (step === 2) {
      if (selectedLeads.size === 0 && selectedWaGroups.size === 0) { setError('Selecione pelo menos 1 destinatário'); return }
      // Tarefa 14 (campanhas recorrentes): público misto (seleção manual +
      // grupo/smart list ao mesmo tempo) fica ambíguo numa recorrência — o
      // schedule só persiste UM audience_kind (Tarefa 4), então precisa que o
      // usuário escolha um dos dois antes de avançar.
      if (isRecurring && recipientMode !== 'leads' && manualLeadIds.size > 0) {
        setError('Numa recorrência, misturar seleção manual com grupos/Smart List fica ambíguo. Escolha um dos dois no passo de Destinatários.')
        return
      }
      setStep(3)
    } else {
      // Bloco 6b-3 (Task 4): avisa ANTES de criar/agendar quando a campanha
      // teria custo real (payableCount > 0) e a WABA não tem pagamento
      // confirmado -- sem isso, a campanha só descobriria o problema depois,
      // no envio de verdade (Bloco 6a, pausa automática 'meta_billing').
      // Só se aplica quando há template no NÍVEL DA CAMPANHA
      // (metaMessageState.template) -- sequência usa template por PASSO
      // (sequenceSteps[i].whatsapp_template_id), fora do escopo deste bloco
      // (ver comentário na validação de bindings acima, linha ~1519), então
      // esta checagem naturalmente não dispara para isSequence===true.
      if (waProvider === 'meta_official' && selectedInstance && metaMessageState.template) {
        const category = metaMessageState.template.category
        const outsideCount = selectedLeads.size - [...selectedLeads].filter(id => within24hSetWizard.has(id)).length
        const { payableCount } = computeMetaCostEstimate({
          mode: metaMessageState.mode, category, recipientCount: selectedLeads.size, outsideWindowCount: outsideCount, priceUsd: 0,
        })
        if (payableCount > 0 && selectedInstance.billing_status !== 'ok') {
          // Achado de honestidade 2026-09-30: billing_status só é
          // literalmente sobre pagamento em 'missing' (erro 141006
          // confirmado) -- 'blocked'/'limited'/'unknown' podem ser outra
          // causa (qualidade, política, ainda não verificado). Título/texto
          // não devem afirmar "pagamento" com certeza fora do caso 'missing'.
          const isPaymentConfirmedMissing = selectedInstance.billing_status === 'missing'
          confirm({
            title: isPaymentConfirmedMissing ? 'Pagamento não configurado na Meta' : 'Restrição detectada na conexão Meta',
            description: isPaymentConfirmedMissing
              ? `Esta campanha enviaria pelo menos ${payableCount} mensagem(ns) paga(s), mas o pagamento não está configurado no WhatsApp Manager da Meta para esta conexão. Os envios pagos vão falhar (a campanha pausa automaticamente até você configurar). Deseja continuar mesmo assim?`
              : `Esta campanha enviaria pelo menos ${payableCount} mensagem(ns) paga(s), mas a Meta sinalizou uma restrição nesta conexão (pagamento, qualidade ou outro motivo — confira no WhatsApp Manager). Se for pagamento, os envios pagos falham até você configurar. Deseja continuar mesmo assim?`,
            confirmLabel: 'Continuar mesmo assim',
            variant: 'default',
            onConfirm: () => {
              if (isSequence) setValue('body_text', '_')
              handleSubmit(onSubmit)()
            },
          })
          return
        }
      }
      // Sequences don't use the form's body_text — set a placeholder to pass Zod min(1)
      if (isSequence) setValue('body_text', '_')
      handleSubmit(onSubmit)()
    }
    } finally {
      setIsStepping(false)
    }
  }

  function goBack() {
    setError(null)
    // In edit mode skip recipient step going backwards
    if (step === 3 && isEditing) { setStep(1); return }
    setStep(s => Math.max(0, s - 1))
  }

  async function onSubmit(data: FormData) {
    setLoading(true)
    setError(null)
    try {
      // Validate scheduled date is in the future
      if (scheduleMode && scheduledAt) {
        if (new Date(scheduledAt) <= new Date()) {
          setError('A data de agendamento deve ser no futuro.')
          setLoading(false)
          return
        }
      }

      // Validate work hours window
      if (workHoursEnabled && workHoursStart >= workHoursEnd) {
        setError('O horário de término deve ser posterior ao horário de início.')
        setLoading(false)
        return
      }

      // Validação da interativa (Fase 10) — passada de EDIÇÃO, bloqueia salvar.
      // Nunca deveria disparar na prática (o picker já limita o que dá pra
      // digitar), mas é a rede de segurança contra RLS permissivo (campaigns é
      // FOR ALL por org, sem validação de coluna — ver arquitetura do plano).
      if (!isSequence && interactiveMsg) {
        const issues = validateInteractive(interactiveMsg)
        if (hasErrors(issues)) {
          setError(`Mensagem interativa inválida: ${issues.find(i => i.severity === 'error')?.message ?? 'erro desconhecido'}`)
          setLoading(false)
          return
        }
      }
      if (isSequence) {
        for (let stepIdx = 0; stepIdx < sequenceSteps.length; stepIdx++) {
          const stepInteractive = sequenceSteps[stepIdx].interactive
          if (!stepInteractive) continue
          const issues = validateInteractive(stepInteractive)
          if (hasErrors(issues)) {
            setError(`Passo ${stepIdx + 1}: mensagem interativa inválida — ${issues.find(i => i.severity === 'error')?.message ?? 'erro desconhecido'}`)
            setLoading(false)
            return
          }
        }
      }

      // Upload media if selected
      let uploadedMediaUrl: string | null = null
      let uploadedMediaType: string | null = null

      if (mediaFile && mediaType) {
        setIsUploading(true)
        try {
          const ext = mediaFile.name.split('.').pop() ?? 'bin'
          const path = `${org!.id}/${Date.now()}.${ext}`
          const { error: uploadErr } = await supabase.storage
            .from('campaign-media')
            .upload(path, mediaFile, { contentType: mediaFile.type, upsert: false })
          if (uploadErr) throw new Error(`Erro ao enviar mídia: ${uploadErr.message}`)
          uploadedMediaUrl = await signCampaignMediaUrl(path)
          uploadedMediaType = mediaType
        } finally {
          setIsUploading(false)
        }
      }

      const status = scheduleMode && scheduledAt ? 'agendada' : 'rascunho'
      const antiBanPayload = {
        send_speed: sendSpeed,
        daily_limit: dailyLimitEnabled ? dailyLimit : null,
        random_interval: randomInterval,
        work_hours_start: workHoursEnabled ? workHoursStart : null,
        work_hours_end: workHoursEnabled ? workHoursEnd : null,
        end_at: endAtEnabled && endAt ? new Date(endAt).toISOString() : null,
        send_optout_footer: sendOptOutFooter,
      }

      // Tarefa 14 (campanhas recorrentes): em vez de criar a campanha
      // diretamente, grava a REGRA + o TEMPLATE em campaign_schedules — o
      // cron (create-campaign-occurrences) materializa cada ocorrência via
      // create_campaign_schedule_occurrence (migration 451). Fica depois do
      // upload de mídia acima (não "no topo do handler") de propósito: assim
      // reaproveita a mesma validação de data futura/horário de trabalho e o
      // mesmo upload de mídia de campanha simples que o fluxo não-recorrente
      // já faz, em vez de duplicar ou pular essa lógica.
      if (isRecurring) {
        // Upload de mídia por passo (sequência) — mesmo padrão do bloco de
        // inserção não-recorrente logo abaixo. Sem isto, um arquivo anexado a
        // um passo específico da sequência seria perdido: não há um novo
        // "submit" a cada ocorrência que faria esse upload depois.
        const stepMediaUrls: Record<number, { url: string; type: string }> = {}
        if (isSequence) {
          for (const [idxStr, media] of Object.entries(seqStepMedia)) {
            const idx = Number(idxStr)
            if (!media?.file) continue
            const ext = media.file.name.split('.').pop() ?? 'bin'
            const path = `${org!.id}/schedule-step-${idx}-${Date.now()}.${ext}`
            const { error: uploadErr } = await supabase.storage
              .from('campaign-media')
              .upload(path, media.file, { contentType: media.file.type, upsert: false })
            if (uploadErr) throw new Error(`Erro ao enviar mídia do passo ${idx + 1}: ${uploadErr.message}`)
            const signedUrl = await signCampaignMediaUrl(path)
            stepMediaUrls[idx] = { url: signedUrl, type: media.type }
          }
        }

        // audience_kind: só whatsapp_groups e smart_list (com os FILTROS
        // capturados) têm re-resolução dinâmica no schema atual (migrations
        // 449/451). "Por grupo" (recipientMode='groups') permite selecionar
        // VÁRIOS grupos na UI, mas campaign_schedules só guarda UM
        // audience_lead_group_id — por isso cai no mesmo fallback 'manual'
        // que "Leads individuais", congelando a seleção já resolvida agora
        // (não reavalia os grupos a cada disparo).
        const audiencePayload =
          recipientMode === 'whatsapp_groups'
            ? { audience_kind: 'whatsapp_groups' as const, audience_wa_groups: Array.from(selectedWaGroups.values()) }
            : recipientMode === 'smart_list' && smartListId && selectedSmartListFilters
              ? { audience_kind: 'smart_list' as const, audience_smart_list_id: smartListId, audience_filters: selectedSmartListFilters as unknown as Record<string, unknown> }
              : { audience_kind: 'manual' as const, audience_lead_ids: Array.from(selectedLeads) }

        // starts_on: pega o dia LOCAL direto da string -- scheduledAt já vem
        // no formato local "YYYY-MM-DDTHH:mm" (ver toLocalDatetimeValue no
        // topo do arquivo). NUNCA via new Date(...).toISOString(), que
        // converte pra UTC e pode empurrar a data pro dia seguinte/anterior
        // perto da meia-noite -- mesma classe de bug que esta função já evita
        // em todo o resto do arquivo.
        const startsOn = scheduledAt.slice(0, 10)

        const { error: scheduleErr } = await supabase.from('campaign_schedules').insert({
          org_id: org!.id,
          created_by: profile?.id ?? null,
          // is_favorite (regra de smart list) é POR USUÁRIO e o cron roda sem
          // usuário logado -- grava o criador aqui pra a RPC de materialização
          // conseguir reavaliar esse filtro depois (ver migration 451).
          favorites_user_id: profile?.id ?? null,
          name: data.name,
          freq: recurrenceRule.freq,
          interval_n: recurrenceRule.intervalN,
          by_weekday: recurrenceRule.byWeekday ?? null,
          by_monthday: recurrenceRule.byMonthday ?? null,
          at_time: recurrenceRule.atTime,
          starts_on: startsOn,
          ends_at: recurrenceEndsAt,
          max_occurrences: recurrenceMaxOccurrences,
          channel: isSequence ? (sequenceSteps[0]?.channel ?? 'email') : channel,
          campaign_type: isSequence ? 'sequence' : campaignType,
          whatsapp_instance_id: (isSequence || instanceSplitEntries.length >= 2) ? null : (data.whatsapp_instance_id || null),
          email_config_id: isSequence ? null : (data.email_config_id || null),
          campaign_template: {
            subject: isSequence ? null : (data.subject || null),
            // Achado real (HIGH, revisão do commit 1a9c9d5): em modo template
            // (isTemplateMode) o texto REAL enviado vem do template vinculado,
            // nunca de body_text -- gravar o texto livre obsoleto aqui reaparecia
            // depois como se fosse o texto enviado de fato (mesmo ajuste nos
            // outros 2 pontos de INSERT/UPDATE de campanha abaixo, e no gate de
            // CampaignDetail.tsx).
            // Bug real achado ao vivo (Bloco 6b-2, 2026-09-25): usar
            // isTemplateMode aqui zerava body_text também em modo 'combined'
            // (isTemplateMode só significa "tem template escolhido", não
            // "modo é exclusivamente template") -- só o modo 'template' puro
            // deve descartar o texto livre, já que em 'combined' ele é
            // realmente enviado pra leads dentro da janela de 24h.
            body_text: (isSequence || metaMessageState.mode === 'template') ? null : variantBodies[0],
            body_variants: (!isSequence && variantBodies.length > 1) ? variantBodies.map(body => ({ body })) : null,
            // Também nunca persiste interativa em canal Meta oficial -- a Cloud API não
            // tem esse tipo de mensagem e send-whatsapp/index.ts já ignora isso na prática,
            // mas evita resíduo cosmético no banco (achado LOW, Bloco 4).
            interactive: (isSequence || channel !== 'whatsapp' || waProvider === 'meta_official') ? null : normalizeForPersist(interactiveMsg),
            media_url: isSequence ? null : (uploadedMediaUrl ?? null),
            media_type: isSequence ? null : (uploadedMediaType ?? null),
            // Bloco 6a (Fase 3): faltava aqui -- só os pontos de UPDATE/INSERT
            // de campanha avulsa (mais abaixo neste arquivo) gravavam
            // whatsapp_template_id; a recorrência (campaign_schedules) nunca
            // gravava (bug real, campanha recorrente perdia o vínculo de
            // template a cada ocorrência materializada).
            // Bloco 6b-1: os 3 pontos de gravação (este, UPDATE e INSERT mais
            // abaixo) agora usam buildMetaMessagePayload -- calcula
            // whatsapp_template_id/message_mode/template_bindings UMA vez a
            // partir de metaMessageState, eliminando os ternários
            // quase-idênticos que já causaram 3 achados HIGH de divergência
            // real entre os 3 pontos (ver plano macro da Fase 3).
            ...buildMetaMessagePayload({ isSequence, waProvider, state: metaMessageState }),
            send_speed: sendSpeed,
            daily_limit: dailyLimitEnabled ? dailyLimit : null,
            random_interval: randomInterval,
            work_hours_start: workHoursEnabled ? workHoursStart : null,
            work_hours_end: workHoursEnabled ? workHoursEnd : null,
            send_optout_footer: sendOptOutFooter,
            mention_all_groups: mentionAllGroups,
            ab_test_sample_pct: variantBodies.length >= 2 ? abTestSamplePct : 20,
            ab_test_eval_hours: variantBodies.length >= 2 ? abTestEvalHours : 24,
          },
          steps_template: isSequence
            ? sequenceSteps.map((s, idx) => ({
                step_order: idx + 1,
                channel: s.channel,
                subject: s.subject || null,
                body_text: s.body_text,
                email_config_id: s.email_config_id || null,
                whatsapp_instance_id: (s.instance_split_entries?.length ?? 0) >= 2 ? null : (s.whatsapp_instance_id || null),
                delay_hours: idx === 0 ? 0 : s.delay_hours,
                delay_condition: idx === 0 ? 'always' : s.delay_condition,
                media_url: stepMediaUrls[idx]?.url ?? s.media_url ?? null,
                media_type: stepMediaUrls[idx]?.type ?? s.media_type ?? null,
                interactive: (s.channel === 'whatsapp' && recipientMode !== 'whatsapp_groups') ? normalizeForPersist(s.interactive ?? null) : null,
                // Bloco 8a (Fase 3): grava no JSON do schedule -- GAP CONHECIDO
                // (fora de escopo deste bloco, frontend-only): a RPC
                // create_campaign_schedule_occurrence (migration 451) que lê
                // este steps_template e materializa campaign_steps a cada
                // ocorrência NÃO seleciona whatsapp_template_id/message_mode/
                // template_bindings no INSERT (confirmado lendo o SQL vivo da
                // migration -- nenhuma migration posterior recriou a função).
                // Ou seja: uma sequência RECORRENTE com passo Meta+template
                // grava esses 3 campos aqui corretamente, mas cada ocorrência
                // materializada perde essa config silenciosamente até uma
                // migration futura atualizar a função. Requer follow-up de
                // backend (fora do escopo "frontend puro" deste bloco).
                whatsapp_template_id: s.whatsapp_template_id || null,
                message_mode: s.message_mode ?? null,
                // Cast: DbCampaignStep.template_bindings é `Record<string,
                // unknown> | null` (coluna jsonb genérica), TemplateBindings
                // é uma interface concreta sem index signature -- mesmo
                // padrão de cast já usado em buildMetaMessagePayload.ts.
                template_bindings: (s.template_bindings as unknown as Record<string, unknown>) ?? null,
              }))
            : [],
          instance_configs_template: (!isSequence && instanceSplitEntries.length >= 2)
            ? instanceSplitEntries.map((entry, sortIdx) => ({
                instance_id: entry.instance_id,
                split_pct: entry.split_pct,
                sort_order: sortIdx,
                on_limit_action: instanceLimitAction,
              }))
            : [],
          ...audiencePayload,
        })

        if (scheduleErr) throw scheduleErr
        toast.success('Recorrência criada', { description: `Primeiro disparo em ${new Date(scheduledAt).toLocaleString('pt-BR')}.` })
        onSuccess()
        return
      }

      if (isEditing && prefill?.id) {
        // UPDATE existing campaign (do not touch recipients)
        const updatePayload: Record<string, unknown> = {
          name: data.name,
          subject: data.subject || null,
          // body_text obsoleto em modo template -- ver comentário no INSERT de
          // campaign_schedules acima (achado HIGH, revisão do commit 1a9c9d5).
          // Bug real achado ao vivo (Bloco 6b-2, 2026-09-25): mesmo fix dos
          // outros 2 pontos -- isTemplateMode zerava o texto livre também em
          // modo 'combined', onde ele é realmente enviado.
          body_text: (isSequence || metaMessageState.mode === 'template') ? null : variantBodies[0],
          body_variants: (!isSequence && variantBodies.length > 1) ? variantBodies.map(body => ({ body })) : null,
          // Também nunca persiste interativa em canal Meta oficial -- a Cloud API não
          // tem esse tipo de mensagem e send-whatsapp/index.ts já ignora isso na prática,
          // mas evita resíduo cosmético no banco (achado LOW, Bloco 4).
          interactive: (isSequence || channel !== 'whatsapp' || waProvider === 'meta_official') ? null : normalizeForPersist(interactiveMsg),
          email_config_id: isSequence ? null : (data.email_config_id || null),
          whatsapp_instance_id: isSequence ? null : (data.whatsapp_instance_id || null),
          // Fase 2, Bloco 4 (Task 4): nunca persistir um template Meta se o
          // canal final não for Meta -- cobre o caso do usuário escolher um
          // template e depois trocar de canal/provider antes de salvar.
          // Bloco 6b-1: whatsapp_template_id/message_mode/template_bindings
          // calculados juntos por buildMetaMessagePayload -- ver comentário
          // equivalente no INSERT de campaign_schedules acima.
          ...buildMetaMessagePayload({ isSequence, waProvider, state: metaMessageState }),
          status,
          scheduled_at: scheduleMode && scheduledAt ? new Date(scheduledAt).toISOString() : null,
          campaign_type: isSequence ? 'sequence' : campaignType,
          ab_test_sample_pct: variantBodies.length >= 2 ? abTestSamplePct : 20,
          ab_test_eval_hours: variantBodies.length >= 2 ? abTestEvalHours : 24,
          ...antiBanPayload,
        }
        // Only overwrite media if a new file was selected
        if (mediaFile) {
          updatePayload.media_url = uploadedMediaUrl
          updatePayload.media_type = uploadedMediaType
        }
        const { error: campErr } = await supabase
          .from('campaigns')
          .update(updatePayload)
          .eq('id', prefill.id)
        if (campErr) throw campErr

        // Sincronizar campaign_instance_configs: validar antes de deletar (BUG-309)
        if (instanceSplitEntries.length >= 2) {
          if (instanceSplitEntries.some(e => !e.instance_id)) {
            setError('Selecione uma conexão WhatsApp para todas as entradas.')
            setLoading(false)
            return
          }
          const total = instanceSplitEntries.reduce((a, e) => a + e.split_pct, 0)
          if (total !== 100) {
            setError('A soma dos percentuais deve ser 100%.')
            setLoading(false)
            return
          }
        }

        // Sincronizar campaign_instance_configs em modo edição.
        // Em modo multi-instância (≥2): usa RPC atômica que faz DELETE+INSERT+assign
        // em uma transação. assign_recipients_to_instances é REVOKED de authenticated,
        // então não pode ser chamada diretamente — a SECURITY DEFINER cuida disso.
        // Em modo single-instância: apenas deletar (whatsapp_instance_id escalar é usado).
        if (instanceSplitEntries.length >= 2) {
          const { error: configEditErr } = await supabase.rpc('update_campaign_instance_split', {
            p_campaign_id: prefill!.id,
            p_entries: instanceSplitEntries.map((entry, sortIdx) => ({
              instance_id: entry.instance_id,
              split_pct: entry.split_pct,
              sort_order: sortIdx,
            })),
            p_on_limit_action: instanceLimitAction,
            p_step_id: null,
          })
          if (configEditErr) throw configEditErr
        } else {
          // Modo single-instância — limpar configs multi se existirem
          const { error: deleteErr } = await supabase.from('campaign_instance_configs')
            .delete()
            .eq('campaign_id', prefill!.id)
            .is('step_id', null)
          if (deleteErr) throw deleteErr
        }

        // Para sequências em edição: substituir os steps existentes
        if (isSequence && sequenceSteps.length > 0) {
          // Upload de novas mídias de step
          const stepMediaUrls: Record<number, { url: string; type: string }> = {}
          for (const [idxStr, media] of Object.entries(seqStepMedia)) {
            const idx = Number(idxStr)
            if (!media?.file) continue
            const ext = media.file.name.split('.').pop() ?? 'bin'
            const path = `${org!.id}/step-${idx}-${Date.now()}.${ext}`
            const { error: uploadErr } = await supabase.storage
              .from('campaign-media')
              .upload(path, media.file, { contentType: media.file.type, upsert: false })
            if (uploadErr) throw new Error(`Erro ao enviar mídia do step ${idx + 1}: ${uploadErr.message}`)
            const signedUrl = await signCampaignMediaUrl(path)
            stepMediaUrls[idx] = { url: signedUrl, type: media.type }
          }

          // Monta o novo conjunto de steps — preserva media_url existente se não houver novo upload
          //
          // Bloco 8a (Fase 3): whatsapp_template_id/message_mode/
          // template_bindings agora são persistidos por passo aqui -- fecha o
          // follow-up que a Fase 2/Bloco 4 tinha deixado explícito (seletor de
          // template só existia pra campanha simples até este bloco).
          const stepsToUpsert = sequenceSteps.map((s, idx) => ({
            campaign_id: prefill.id!,
            org_id: org!.id,
            step_order: idx + 1,
            channel: s.channel,
            subject: s.subject || null,
            body_text: s.body_text,
            email_config_id: s.email_config_id || null,
            whatsapp_instance_id: s.whatsapp_instance_id || null,
            delay_hours: idx === 0 ? 0 : s.delay_hours,
            delay_condition: (idx === 0 ? 'always' : s.delay_condition) as import('@/shared/types/database').StepDelayCondition,
            status: 'pending' as import('@/shared/types/database').CampaignStepStatus,
            media_url: stepMediaUrls[idx]?.url ?? s.media_url ?? null,
            media_type: stepMediaUrls[idx]?.type ?? s.media_type ?? null,
            // Bug real (relatado pelo usuário, 2026-07-30): sem o check de
            // recipientMode, um step com botões já configurados ANTES de
            // ligar "Disparar para grupos" persistia esses dados mesmo com a
            // UI escondida — mensagem interativa nunca renderiza em grupo.
            interactive: (s.channel === 'whatsapp' && recipientMode !== 'whatsapp_groups') ? normalizeForPersist(s.interactive ?? null) : null,
            whatsapp_template_id: s.whatsapp_template_id || null,
            message_mode: s.message_mode ?? null,
            // Cast: DbCampaignStep.template_bindings é `Record<string,
            // unknown> | null` (coluna jsonb genérica), TemplateBindings é
            // uma interface concreta sem index signature -- mesmo padrão de
            // cast já usado em buildMetaMessagePayload.ts.
            template_bindings: (s.template_bindings as unknown as Record<string, unknown>) ?? null,
          }))

          // Delete steps antigos e re-insere — limpo e simples para rascunho/pausada.
          // Com ON DELETE CASCADE (migration 131), step recipients são deletados junto.
          const { error: delErr } = await supabase
            .from('campaign_steps')
            .delete()
            .eq('campaign_id', prefill.id!)
          if (delErr) throw delErr

          const { data: insertedSteps, error: stepsErr } = await supabase
            .from('campaign_steps')
            .insert(stepsToUpsert)
            .select('id, step_order')
          if (stepsErr) throw stepsErr

          // Re-inserir campaign_instance_configs dos steps (ON DELETE CASCADE removeu junto com os steps antigos)
          for (let sIdx = 0; sIdx < sequenceSteps.length; sIdx++) {
            const s = sequenceSteps[sIdx]
            const isStepMulti = (s.instance_split_entries?.length ?? 0) >= 2
            if (!isStepMulti) continue
            const stepRow = (insertedSteps as Array<{ id: string; step_order: number }> ?? []).find(r => r.step_order === sIdx + 1)
            if (!stepRow) continue
            const stepConfigRows = (s.instance_split_entries ?? []).map((entry, sortIdx) => ({
              campaign_id: prefill.id!,
              step_id: stepRow.id,
              instance_id: entry.instance_id,
              split_pct: entry.split_pct,
              sort_order: sortIdx,
              on_limit_action: s.instance_limit_action ?? 'wait',
            }))
            const { error: stepConfigErr } = await supabase.from('campaign_instance_configs').insert(stepConfigRows)
            if (stepConfigErr) throw stepConfigErr
          }

          // Resetar contadores da campanha: step recipients foram excluídos em cascata
          // e os contadores de progresso não refletem mais nenhum envio real.
          await supabase.from('campaigns').update({
            sent_count: 0,
            failed_count: 0,
            sent_today: 0,
            started_at: null,
            completed_at: null,
          }).eq('id', prefill.id!)
        }
      } else {
        // INSERT new campaign
        const firstStep = isSequence ? sequenceSteps[0] : null
        const { data: campaign, error: campErr } = await supabase
          .from('campaigns')
          .insert({
            org_id: org!.id,
            name: data.name,
            channel: isSequence ? (firstStep?.channel ?? 'email') : data.channel,
            subject: isSequence ? null : (data.subject || null),
            // body_text obsoleto em modo template -- ver comentário no INSERT de
            // campaign_schedules acima (achado HIGH, revisão do commit 1a9c9d5).
            // Bug real achado ao vivo (Bloco 6b-2, 2026-09-25): usar
            // isTemplateMode aqui zerava body_text também em modo 'combined'
            // (isTemplateMode só significa "tem template escolhido", não
            // "modo é exclusivamente template") -- só o modo 'template' puro
            // deve descartar o texto livre, já que em 'combined' ele é
            // realmente enviado pra leads dentro da janela de 24h.
            body_text: (isSequence || metaMessageState.mode === 'template') ? null : variantBodies[0],
            body_variants: (!isSequence && variantBodies.length > 1) ? variantBodies.map(body => ({ body })) : null,
            // Também nunca persiste interativa em canal Meta oficial -- a Cloud API não
            // tem esse tipo de mensagem e send-whatsapp/index.ts já ignora isso na prática,
            // mas evita resíduo cosmético no banco (achado LOW, Bloco 4).
            interactive: (isSequence || channel !== 'whatsapp' || waProvider === 'meta_official') ? null : normalizeForPersist(interactiveMsg),
            email_config_id: isSequence ? null : (data.email_config_id || null),
            whatsapp_instance_id: isSequence ? null : (data.whatsapp_instance_id || null),
            // Fase 2, Bloco 4 (Task 4): nunca persistir um template Meta se o
            // canal final não for Meta -- cobre o caso do usuário escolher um
            // template e depois trocar de canal/provider antes de salvar.
            // Bloco 6b-1: whatsapp_template_id/message_mode/template_bindings
            // calculados juntos por buildMetaMessagePayload -- ver comentário
            // equivalente no INSERT de campaign_schedules acima.
            ...buildMetaMessagePayload({ isSequence, waProvider, state: metaMessageState }),
            total_recipients: selectedLeads.size + selectedWaGroups.size,
            status,
            scheduled_at: scheduleMode && scheduledAt ? new Date(scheduledAt).toISOString() : null,
            // Achado 16.4: duplicar campanha sem trocar a mídia perdia o
            // anexo — uploadedMediaUrl só é setado quando um arquivo NOVO é
            // selecionado nesta sessão. Cai pro media_url do prefill (a
            // campanha original) quando não há upload novo.
            media_url: isSequence ? null : (uploadedMediaUrl ?? prefill?.media_url ?? null),
            media_type: isSequence ? null : (uploadedMediaType ?? prefill?.media_type ?? null),
            campaign_type: isSequence ? 'sequence' : campaignType,
            ab_test_sample_pct: variantBodies.length >= 2 ? abTestSamplePct : 20,
            ab_test_eval_hours: variantBodies.length >= 2 ? abTestEvalHours : 24,
            mention_all_groups: mentionAllGroups,
            created_by: profile?.id ?? null,
            ...antiBanPayload,
          })
          .select()
          .single()

        if (campErr) throw campErr
        const campaignId = (campaign as { id: string }).id

        // Insert campaign_steps for sequence campaigns
        if (isSequence && sequenceSteps.length > 0) {
          // Upload per-step media files before building the insert payload
          const stepMediaUrls: Record<number, { url: string; type: string }> = {}
          for (const [idxStr, media] of Object.entries(seqStepMedia)) {
            const idx = Number(idxStr)
            if (!media?.file) continue
            const ext = media.file.name.split('.').pop() ?? 'bin'
            const path = `${org!.id}/step-${idx}-${Date.now()}.${ext}`
            const { error: uploadErr } = await supabase.storage
              .from('campaign-media')
              .upload(path, media.file, { contentType: media.file.type, upsert: false })
            if (uploadErr) throw new Error(`Erro ao enviar mídia do step ${idx + 1}: ${uploadErr.message}`)
            const signedUrl = await signCampaignMediaUrl(path)
            stepMediaUrls[idx] = { url: signedUrl, type: media.type }
          }

          // Pre-validate multi-instance entries before any DB writes
          for (let stepIdx = 0; stepIdx < sequenceSteps.length; stepIdx++) {
            const s = sequenceSteps[stepIdx]
            if ((s.instance_split_entries?.length ?? 0) < 2) continue
            if ((s.instance_split_entries ?? []).some(e => !e.instance_id)) {
              setError(`Step ${stepIdx + 1}: selecione uma conexão WhatsApp para todas as entradas de split.`)
              setLoading(false)
              return
            }
            const totalPct = (s.instance_split_entries ?? []).reduce((acc, e) => acc + e.split_pct, 0)
            if (totalPct !== 100) {
              setError(`Step ${stepIdx + 1}: a soma dos percentuais deve ser 100%. Atual: ${totalPct}%`)
              setLoading(false)
              return
            }
          }

          // Bulk insert all steps atomically
          //
          // Bloco 8a (Fase 3): mesma nota do path de UPDATE acima --
          // whatsapp_template_id/message_mode/template_bindings agora são
          // persistidos por passo aqui também.
          const stepPayloads = sequenceSteps.map((s, stepIdx) => ({
            campaign_id: campaignId,
            org_id: org!.id,
            step_order: stepIdx + 1,
            channel: s.channel,
            subject: s.subject || null,
            body_text: s.body_text,
            email_config_id: s.email_config_id || null,
            whatsapp_instance_id: (s.instance_split_entries?.length ?? 0) >= 2 ? null : (s.whatsapp_instance_id || null),
            delay_hours: stepIdx === 0 ? 0 : s.delay_hours,
            delay_condition: (stepIdx === 0 ? 'always' : s.delay_condition) as import('@/shared/types/database').StepDelayCondition,
            status: 'pending' as import('@/shared/types/database').CampaignStepStatus,
            media_url: stepMediaUrls[stepIdx]?.url ?? null,
            media_type: stepMediaUrls[stepIdx]?.type ?? null,
            // Bug real (relatado pelo usuário, 2026-07-30): sem o check de
            // recipientMode, um step com botões já configurados ANTES de
            // ligar "Disparar para grupos" persistia esses dados mesmo com a
            // UI escondida — mensagem interativa nunca renderiza em grupo.
            interactive: (s.channel === 'whatsapp' && recipientMode !== 'whatsapp_groups') ? normalizeForPersist(s.interactive ?? null) : null,
            whatsapp_template_id: s.whatsapp_template_id || null,
            message_mode: s.message_mode ?? null,
            // Cast: DbCampaignStep.template_bindings é `Record<string,
            // unknown> | null` (coluna jsonb genérica), TemplateBindings é
            // uma interface concreta sem index signature -- mesmo padrão de
            // cast já usado em buildMetaMessagePayload.ts.
            template_bindings: (s.template_bindings as unknown as Record<string, unknown>) ?? null,
          }))

          const { data: insertedSteps, error: stepsErr } = await supabase
            .from('campaign_steps')
            .insert(stepPayloads)
            .select('id, step_order')
          if (stepsErr) throw stepsErr

          // Insert campaign_instance_configs for multi-instance steps
          for (let stepIdx = 0; stepIdx < sequenceSteps.length; stepIdx++) {
            const s = sequenceSteps[stepIdx]
            if ((s.instance_split_entries?.length ?? 0) < 2) continue
            const stepRow = (insertedSteps ?? []).find(r => r.step_order === stepIdx + 1)
            if (!stepRow) continue
            const stepConfigRows = (s.instance_split_entries ?? []).map((entry, sortIdx) => ({
              campaign_id: campaignId,
              step_id: stepRow.id,
              instance_id: entry.instance_id,
              split_pct: entry.split_pct,
              sort_order: sortIdx,
              on_limit_action: s.instance_limit_action ?? 'wait',
            }))
            const { error: stepConfigErr } = await supabase
              .from('campaign_instance_configs')
              .insert(stepConfigRows)
            if (stepConfigErr) throw stepConfigErr
          }
        }

        const recipients = Array.from(selectedLeads).map((lead_id: string) => ({
          campaign_id: campaignId,
          lead_id,
          status: 'pendente' as import('@/shared/types/database').RecipientStatus,
        }))
        if (recipients.length > 0) {
          const { error: recipErr } = await supabase.from('campaign_recipients').insert(recipients)
          if (recipErr) throw recipErr
        }

        if (selectedWaGroups.size > 0) {
          const groupRecipients = Array.from(selectedWaGroups.values()).map(g => ({
            campaign_id: campaignId,
            recipient_type: 'wa_group' as const,
            group_jid: g.jid,
            group_name: g.name,
            lead_id: null,
            status: 'pendente' as import('@/shared/types/database').RecipientStatus,
          }))
          const { error: groupRecipErr } = await supabase.from('campaign_recipients').insert(groupRecipients)
          if (groupRecipErr) throw groupRecipErr
        }

        // Multi-instância: criar campaign_instance_configs quando ≥2 instâncias (campanha simples)
        const isMultiInstanceMode = instanceSplitEntries.length >= 2

        if (isMultiInstanceMode && campaign) {
          const hasEmptyInstance = instanceSplitEntries.some(e => !e.instance_id)
          if (hasEmptyInstance) {
            setError('Selecione uma conexão WhatsApp para todas as entradas de split.')
            setLoading(false)
            return
          }

          const totalPct = instanceSplitEntries.reduce((acc, e) => acc + e.split_pct, 0)
          if (totalPct !== 100) {
            setError(`A soma dos percentuais deve ser 100%. Atual: ${totalPct}%`)
            setLoading(false)
            return
          }

          const configRows = instanceSplitEntries.map((entry, sortIdx) => ({
            campaign_id: campaign.id,
            step_id: null,
            instance_id: entry.instance_id,
            split_pct: entry.split_pct,
            sort_order: sortIdx,
            on_limit_action: instanceLimitAction,
          }))

          const { error: configErr } = await supabase
            .from('campaign_instance_configs')
            .insert(configRows)

          if (configErr) {
            setError('Erro ao salvar configuração de conexões.')
            setLoading(false)
            return
          }

          // Em modo multi-instância, limpar whatsapp_instance_id da campanha
          const { error: clearCampaignErr } = await supabase.from('campaigns').update({ whatsapp_instance_id: null }).eq('id', campaign.id)
          if (clearCampaignErr) throw clearCampaignErr
        }
      }
      onSuccess()
    } catch (err) {
      const msg = err instanceof Error ? err.message : (err as { message?: string })?.message ?? String(err)
      setError(msg)
    } finally {
      setLoading(false)
    }
  }

  const nameValue = watch('name')
  const activeBody = variantBodies[activeVariant] ?? ''
  register('body_text') // rastreado via setValue em updateVariant

  // Fase pos-Bloco 8 (2026-09-23): com template selecionado, o backend
  // DESCARTA o texto livre (`send-whatsapp/index.ts`:
  // `text: metaTemplateParamMulti ? undefined : body`) -- a Meta so aceita a
  // redacao exata que aprovou. Manter a textarea visivel nesse modo fazia a
  // tela prometer uma personalizacao que nunca era enviada, e o preview do
  // celular mostrava justamente o texto descartado.
  //
  // Achado real (HIGH) da revisão do commit 1a9c9d5: gatear por `waProvider`
  // aqui reintroduz a MESMA armadilha de timing já documentada e corrigida
  // acima (ver comentário de `selectedMetaInstanceId`, ~linha 744) -- em modo
  // edição/duplicação, `waProvider` só resolve depois do useEffect
  // assíncrono, então havia uma janela em que `chosenTemplate` já tinha
  // resolvido (via `selectableTemplates`) mas `waProvider` ainda não: a
  // textarea de texto livre reaparecia, o preview do celular voltava a
  // mostrar texto obsoleto, e clicar "Avançar" nessa janela com body_text
  // vazio bloqueava com "Mensagem obrigatória" indevidamente. Usa
  // `selectedMetaInstanceId` (derivado SINCRONAMENTE de `selectedInstance`),
  // pelo mesmo motivo que a query de templates acima já usa.
  const chosenTemplate = selectableTemplates?.find(t => t.id === watch('whatsapp_template_id'))
  const isTemplateMode = !!selectedMetaInstanceId && !!chosenTemplate
  // Bloco 6b-1: sincroniza o hook de modo/bindings com `chosenTemplate`
  // (fonte de verdade continua sendo react-hook-form, igual a todo o resto
  // do arquivo -- ver comentário na declaração de `metaMessageState` acima).
  // Guard por id evita rodar defaultBindings() de novo (e apagar edições de
  // binding que o usuário já fez) em re-renders onde `chosenTemplate` é o
  // mesmo objeto, só a referência de `selectableTemplates` mudou (refetch).
  useEffect(() => {
    if ((chosenTemplate?.id ?? null) !== (metaMessageState.template?.id ?? null)) {
      metaMessageState.selectTemplate(chosenTemplate ?? null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenTemplate?.id])
  const templateBindingSlots = useMemo(
    () => (chosenTemplate ? deriveBindingSlots(parseTemplateComponents(chosenTemplate.components as unknown[])) : []),
    [chosenTemplate],
  )
  const templatePreviewText = chosenTemplate
    ? resolveTemplatePreviewText(
        extractTemplateBodyText(chosenTemplate.components),
        chosenTemplate.variable_map ?? [],
        extractTemplateExampleValues(chosenTemplate.components),
      )
    : ''

  const { lead: previewLead } = useSampleLead()

  // Bloco 6b-2 (Task 5): previewMessage virou 2 mensagens memoizadas
  // separadas -- freePreviewMessage (texto/mídia/interativa livre) e
  // templatePreviewMessage (o template escolhido, se houver) -- pra
  // viabilizar as abas do preview em modo 'combined' (Passo 2). Nos modos
  // 'template'/'free' puros, `previewMessage` abaixo mantém o comportamento
  // de sempre (1 preview só, sem abas).
  const freePreviewMessage = useMemo(() => {
    const resolvedBody = interpolateVars(activeBody, previewLead, false, new Date())
    // Achado real do mapeamento (Bloco 3): antes desta mudança, uma
    // interativa configurada (interactiveMsg) NUNCA aparecia no preview do
    // canal único -- só o texto de fallback. Religado aqui.
    if (interactiveAllowedForCampaignType && interactiveMsg) {
      return fromInteractive(interactiveMsg, resolvedBody)
    }
    return fromPlainText(resolvedBody, mediaPreviewUrl && mediaType ? { url: mediaPreviewUrl, type: mediaType as 'image' | 'video' | 'document' | 'audio' } : undefined)
  }, [interactiveAllowedForCampaignType, interactiveMsg, activeBody, previewLead, mediaPreviewUrl, mediaType])

  // Achado real (2026-09-30): fromTemplate() cai no exampleHandle cru da
  // Meta quando nenhum override de URL é passado -- pra um template
  // aprovado, esse handle é um token opaco da Resumable Upload API, nunca
  // uma URL de imagem carregável (mesmo bug do preview em CampaignDetail).
  const { headerUrl: chosenTemplateHeaderUrl, cardsUrls: chosenTemplateCardsUrls } = useTemplateMediaPreviewUrls(chosenTemplate?.media_assets)

  const templatePreviewMessage = useMemo(() => {
    if (!chosenTemplate) return null
    const parsed = parseTemplateComponents((chosenTemplate.components as unknown[]) ?? [])
    return fromTemplate(parsed, templatePreviewText, chosenTemplateHeaderUrl, chosenTemplateCardsUrls)
  }, [chosenTemplate, templatePreviewText, chosenTemplateHeaderUrl, chosenTemplateCardsUrls])

  // Preview único (comportamento pré-existente, preservado 1:1) -- com
  // template escolhido, mostra só o template, em qualquer modo.
  const previewMessage = isTemplateMode && templatePreviewMessage ? templatePreviewMessage : freePreviewMessage

  // Bloco 6b-2 (Task 5): aba ativa do preview em modo 'combined' -- só é lida
  // quando `metaMessageState.mode === 'combined'` (ver painel de preview mais
  // abaixo), mas o hook precisa ficar incondicional no topo do componente.
  const [combinedPreviewTab, setCombinedPreviewTab] = useState<'free' | 'template'>('free')

  const channelColor = channel === 'email' ? 'text-brand-blue' : 'text-green-500'
  const StepIcon = STEPS[step].icon

  // Fase 9 da auditoria: campanha agendada pra mesma instância/config no
  // mesmo horário de outra já agendada — janela de 30min pra considerar
  // "mesmo horário". Só aviso, não bloqueia (decisão do usuário).
  const scheduleConflict = (() => {
    if (!scheduleMode || !scheduledAt || !scheduledCampaignsForConflict) return null
    const targetTime = new Date(scheduledAt).getTime()
    const targetKey = channel === 'whatsapp' ? _selectedInstanceId : (watch('email_config_id') ?? '')
    if (!targetKey) return null
    const WINDOW_MS = 30 * 60_000
    return scheduledCampaignsForConflict.find(c => {
      if (c.id === prefill?.id) return false
      if (c.channel !== channel) return false
      const cKey = channel === 'whatsapp' ? c.whatsapp_instance_id : c.email_config_id
      if (cKey !== targetKey) return false
      return Math.abs(new Date(c.scheduled_at).getTime() - targetTime) <= WINDOW_MS
    }) ?? null
  })()

  // Wider modal quando step 1 + whatsapp (acomoda o preview do celular) OU no
  // step 0 (Canal) -- os 3 cards de canal + o aviso da Meta (bem mais longo
  // que os outros dois) ficavam espremidos no limite estreito de 780px.
  const showPhonePreview = step === 1 && channel === 'whatsapp'
  const modalMaxW = fullScreen ? 'max-w-none' : ((showPhonePreview || step === 0) ? 'max-w-[980px]' : 'max-w-[780px]')
  const modalHeight = fullScreen ? 'h-[calc(100%-2rem)]' : 'max-h-[90dvh]'

  // Fase 2, Bloco 4: Etapa 0 passa de 2 pra 3 cards -- email, WhatsApp Web
  // (Evolution) e WhatsApp Meta (API oficial), cada um habilitado por
  // CONEXÃO real (não só plano). Estrutura de dados explícita em vez de um
  // .map genérico sobre um array de canais, porque cada card tem regra de
  // habilitação, mensagem de indisponibilidade e efeito colateral (qual
  // provider/estado limpar) diferentes.
  const channelCards = [
    {
      key: 'email' as const,
      label: 'Email',
      description: 'Via SMTP — Gmail e outros provedores',
      icon: EnvelopeSimple,
      available: (emailConfigs?.length ?? 0) > 0,
      unavailableReason: 'Configure uma conta de e-mail verificada em Conexões.',
      selected: !isSequence && channel === 'email',
      onSelect: () => { setChannel('email'); setValue('channel', 'email'); setWaProvider(null); setIsSequence(false) },
      warning: undefined as string | undefined,
    },
    {
      key: 'evolution' as const,
      label: 'WhatsApp API Web',
      description: 'Conecte qualquer WhatsApp via QR code',
      icon: QrCode,
      available: canUseWhatsApp && hasEvolutionInstance,
      unavailableReason: !canUseWhatsApp ? 'Plano Starter+' : 'Conecte um WhatsApp em Conexões.',
      selected: !isSequence && channel === 'whatsapp' && waProvider === 'evolution',
      onSelect: () => { setChannel('whatsapp'); setValue('channel', 'whatsapp'); setWaProvider('evolution'); setIsSequence(false) },
      warning: undefined as string | undefined,
    },
    {
      key: 'meta_official' as const,
      label: 'WhatsApp API Meta',
      description: 'Número oficial verificado pela Meta',
      icon: SealCheck,
      available: canUseOfficialWhatsApp(plan) && hasMetaInstance,
      unavailableReason: !canUseOfficialWhatsApp(plan) ? 'Disponível a partir do plano Starter' : 'Conecte o WhatsApp oficial da Meta em Conexões.',
      selected: !isSequence && channel === 'whatsapp' && waProvider === 'meta_official',
      onSelect: () => { setChannel('whatsapp'); setValue('channel', 'whatsapp'); setWaProvider('meta_official'); setIsSequence(false) },
      warning: 'Sem suporte a grupos. Fora da janela de 24h, exige template aprovado. Cobrança por mensagem pela Meta.' as string | undefined,
    },
  ]
  // Cores por card -- email/evolution reusam exatamente as cores já em
  // produção (brand-blue/green-500) pra zero regressão visual; meta_official
  // ganha uma cor nova (indigo) pra não ser confundido com o card Evolution.
  const channelCardColors: Record<(typeof channelCards)[number]['key'], { border: string; bg: string; shadow: string; iconBg: string }> = {
    email: { border: 'border-brand-blue', bg: 'bg-brand-blue/5', shadow: 'shadow-brand-blue/10', iconBg: 'bg-brand-blue' },
    evolution: { border: 'border-green-500', bg: 'bg-green-50 dark:bg-green-950/20', shadow: 'shadow-green-500/10', iconBg: 'bg-green-500' },
    meta_official: { border: 'border-indigo-500', bg: 'bg-indigo-50 dark:bg-indigo-950/20', shadow: 'shadow-indigo-500/10', iconBg: 'bg-indigo-500' },
  }

  return (
    <>
    {closeConfirmDialog}
    {showTemplates && (
      <MessageTemplatesModal
        channel={channel}
        onSelect={body => updateVariant(activeVariant, body)}
        onClose={() => setShowTemplates(false)}
      />
    )}
    {showAiGenerator && (
      <AiMessageGenerator
        channel={channel}
        onUse={(body, interactive) => {
          updateVariant(activeVariant, body)
          // Fase 11: preset de intenção escolhido substitui a interativa atual,
          // mesma semântica de "sobrescreve tudo" do SectorTemplatesModal.
          if (interactiveAllowedForCampaignType && interactive) {
            setInteractiveStash(prev => (interactiveMsg ? { ...prev, [interactiveMsg.kind]: interactiveMsg } : prev))
            setInteractiveMsg(interactive)
          }
        }}
        onClose={() => setShowAiGenerator(false)}
      />
    )}
    {showSectorTemplates && (
      <SectorTemplatesModal
        channel={channel}
        interactiveLocked={interactivePickerDisabled}
        onSelect={(tpl) => {
          updateVariant(activeVariant, tpl.body)
          if (tpl.subject && channel === 'email') setValue('subject', tpl.subject)
          // Fase 11: template com botões/lista prontos substitui a interativa
          // atual (mesma semântica de "template sobrescreve tudo" já usada
          // pro corpo/assunto) — mesmo se o chip ainda não é maduro pra
          // enviar, o usuário pode montar agora e o gate impede só o envio.
          if (interactiveAllowedForCampaignType) {
            if (tpl.interactive) {
              setInteractiveStash(prev => (interactiveMsg ? { ...prev, [interactiveMsg.kind]: interactiveMsg } : prev))
              setInteractiveMsg(tpl.interactive)
            } else {
              setInteractiveMsg(null)
            }
          }
          setShowSectorTemplates(false)
        }}
        onClose={() => setShowSectorTemplates(false)}
      />
    )}
    {/* Modais para steps de sequência multicanal */}
    {seqStepActiveModal?.type === 'templates' && (
      <MessageTemplatesModal
        channel={sequenceSteps[seqStepActiveModal.stepIdx]?.channel ?? 'email'}
        onSelect={body => {
          setSequenceSteps(prev => prev.map((s, i) => i === seqStepActiveModal!.stepIdx ? { ...s, body_text: body } : s))
          setSeqStepActiveModal(null)
        }}
        onClose={() => setSeqStepActiveModal(null)}
      />
    )}
    {seqStepActiveModal?.type === 'sector' && (
      <SectorTemplatesModal
        channel={sequenceSteps[seqStepActiveModal.stepIdx]?.channel ?? 'email'}
        onSelect={(tpl) => {
          const si = seqStepActiveModal!.stepIdx
          setSequenceSteps(prev => prev.map((s, i) => {
            if (i !== si) return s
            return { ...s, body_text: tpl.body, ...(tpl.subject && s.channel === 'email' ? { subject: tpl.subject } : {}) }
          }))
          setSeqStepActiveModal(null)
        }}
        onClose={() => setSeqStepActiveModal(null)}
      />
    )}
    {seqStepActiveModal?.type === 'ai' && (
      <AiMessageGenerator
        channel={sequenceSteps[seqStepActiveModal.stepIdx]?.channel ?? 'email'}
        onUse={body => {
          setSequenceSteps(prev => prev.map((s, i) => i === seqStepActiveModal!.stepIdx ? { ...s, body_text: body } : s))
          setSeqStepActiveModal(null)
        }}
        onClose={() => setSeqStepActiveModal(null)}
      />
    )}
    {createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" data-testid="campaign-modal">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={handleRequestClose} />

      <div className={`relative flex w-[calc(100%-2rem)] ${modalMaxW} ${modalHeight} rounded-3xl shadow-2xl overflow-hidden animate-scale-in transition-all duration-300`}>

        {/* ── Left Panel ── */}
        <div
          className="hidden sm:flex w-56 flex-shrink-0 flex-col p-6"
          style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}
        >
          {/* Preview icon */}
          <div className="flex flex-col items-center gap-2 mb-8 pt-2">
            <div className={`w-16 h-16 rounded-2xl flex items-center justify-center ${
              channel === 'email' ? 'bg-brand-blue/20' : 'bg-green-500/20'
            } transition-colors duration-300`}>
              {channel === 'email'
                ? <EnvelopeSimple size={30} className="text-brand-blue" weight="fill" />
                : <WhatsappLogo size={30} className="text-green-400" weight="fill" />
              }
            </div>
            <p className="text-white font-bold text-sm text-center mt-1 leading-snug break-words w-full px-1">
              {nameValue?.trim() || (isEditing ? 'Editar campanha' : isDuplicate ? 'Duplicar campanha' : 'Nova campanha')}
            </p>
            <p className="text-white/40 text-[11px] text-center">{STEPS[step].subtitle}</p>
          </div>

          {/* Steps list */}
          <div className="flex flex-col gap-4 flex-1">
            {STEPS.map((s, i) => {
              const done = i < step
              const active = i === step
              return (
                <div key={i} className="flex items-start gap-3">
                  <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-black flex-shrink-0 mt-0.5 transition-all duration-300 ${
                    done ? 'bg-brand-cyan text-[#050540]' :
                    active ? 'bg-white text-[#0A0A93]' :
                    'bg-white/10 text-white/30'
                  }`}>
                    {done ? <Check size={12} weight="bold" /> : i + 1}
                  </div>
                  <div>
                    <p className={`text-sm font-semibold transition-colors duration-300 ${
                      active ? 'text-white' : done ? 'text-white/60' : 'text-white/25'
                    }`}>{s.title}</p>
                    <p className={`text-[10px] transition-colors duration-300 ${
                      active ? 'text-white/50' : 'text-white/20'
                    }`}>{s.subtitle}</p>
                  </div>
                </div>
              )
            })}
          </div>

          {/* Progress */}
          <div className="mt-6">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[9px] font-black text-white/30 uppercase tracking-widest">Progresso</span>
              <span className="text-[10px] text-white/50 font-semibold">Etapa {step + 1} de {STEPS.length}</span>
            </div>
            <div className="h-1 bg-white/10 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-500 ease-out"
                style={{
                  width: `${((step + 1) / STEPS.length) * 100}%`,
                  background: 'linear-gradient(90deg, #008BFE, #09C0E0)',
                }}
              />
            </div>
          </div>
        </div>

        {/* ── Right Panel ── */}
        <div className="flex-1 flex flex-col bg-card min-w-0">
          {/* Header */}
          <div className="flex items-center justify-between px-4 sm:px-7 pt-5 sm:pt-6 pb-4 sm:pb-5 border-b flex-shrink-0">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <div className={`w-5 h-5 rounded-md flex items-center justify-center ${
                  channel === 'email' ? 'bg-brand-blue/10' : 'bg-green-100 dark:bg-green-950/40'
                }`}>
                  <StepIcon size={12} className={channelColor} weight="fill" />
                </div>
                <span className="text-[10px] font-black text-muted-foreground uppercase tracking-widest">
                  {isEditing ? 'Editar campanha' : isDuplicate ? 'Duplicar campanha' : 'Nova campanha'} · Etapa {step + 1}/{STEPS.length}
                </span>
              </div>
              <h3 className="text-lg font-bold">{STEPS[step].title}</h3>
            </div>
            <button
              onClick={handleRequestClose}
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            >
              <X size={17} />
            </button>
          </div>

          {/* Content area — flex-row when whatsapp preview is active */}
          <div className="flex-1 flex min-h-0">
            {/* Scrollable form content */}
            <div className="flex-1 overflow-y-auto px-4 sm:px-7 py-5 space-y-4">

              {/* ── Step 0: Canal ── */}
              {step === 0 && (
                <>
                  <p className="text-sm text-muted-foreground">
                    Escolha como quer se comunicar com seus leads.
                  </p>
                  <div className="grid grid-cols-3 gap-3 mt-2">
                    {channelCards.map(card => {
                      const colors = channelCardColors[card.key]
                      const Icon = card.icon
                      return (
                        <button
                          key={card.key}
                          type="button"
                          disabled={!card.available}
                          title={!card.available ? card.unavailableReason : undefined}
                          onClick={card.onSelect}
                          className={[
                            'p-5 rounded-2xl border-2 text-left transition-all flex flex-col gap-3 group relative',
                            card.selected
                              ? `${colors.border} ${colors.bg} shadow-lg ${colors.shadow}`
                              : card.available
                                ? 'border-border hover:border-muted-foreground/30 hover:bg-muted/20'
                                : 'border-border opacity-40 cursor-not-allowed',
                          ].join(' ')}
                        >
                          {card.selected && (
                            <div className={`absolute top-3 right-3 w-5 h-5 rounded-full flex items-center justify-center ${colors.iconBg}`}>
                              <Check size={11} className="text-white" weight="bold" />
                            </div>
                          )}
                          <div className={`w-12 h-12 rounded-xl flex items-center justify-center transition-colors ${
                            card.selected ? colors.iconBg : 'bg-muted'
                          }`}>
                            <Icon size={22} className={card.selected ? 'text-white' : 'text-muted-foreground'} weight="fill" />
                          </div>
                          <div>
                            <p className="font-bold text-sm">{card.label}</p>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {card.description}
                            </p>
                            {!card.available && (
                              <p className="text-[11px] text-amber-600 mt-1 font-semibold">{card.unavailableReason}</p>
                            )}
                            {card.available && card.warning && (
                              <p className="text-[11px] text-amber-600 mt-1">{card.warning}</p>
                            )}
                          </div>
                        </button>
                      )
                    })}
                  </div>

                  {/* Sequência Multicanal — requer plano Pro ou Business */}
                  {(() => {
                    const canUseSequence = plan === 'pro' || plan === 'business'
                    return (
                      <button
                        type="button"
                        disabled={!canUseSequence}
                        onClick={() => { if (canUseSequence) { setIsSequence(true); setValue('channel', 'email') } }}
                        className={[
                          'w-full p-4 rounded-2xl border-2 text-left transition-all flex items-center gap-4 relative mt-0',
                          isSequence
                            ? 'border-purple-500 bg-purple-50 dark:bg-purple-950/20 shadow-lg shadow-purple-500/10'
                            : canUseSequence
                              ? 'border-border hover:border-muted-foreground/30 hover:bg-muted/20'
                              : 'border-border opacity-40 cursor-not-allowed',
                        ].join(' ')}
                      >
                        {isSequence && (
                          <div className="absolute top-3 right-3 w-5 h-5 rounded-full bg-purple-500 flex items-center justify-center">
                            <Check size={11} className="text-white" weight="bold" />
                          </div>
                        )}
                        <div className={`w-12 h-12 rounded-xl flex items-center justify-center flex-shrink-0 transition-colors ${isSequence ? 'bg-purple-500' : 'bg-muted'}`}>
                          <ArrowsDownUp size={22} className={isSequence ? 'text-white' : 'text-muted-foreground'} weight="fill" />
                        </div>
                        <div>
                          <p className="font-bold text-sm">Sequência Multicanal</p>
                          <p className="text-xs text-muted-foreground mt-0.5">Email → WhatsApp em cadência automática com condições de avanço</p>
                          {!canUseSequence && (
                            <p className="text-[11px] text-amber-600 mt-1 font-semibold">Plano Pro+</p>
                          )}
                        </div>
                      </button>
                    )
                  })()}

                  {/* Campaign type selector */}
                  <div className="mt-5">
                    <p className="text-sm font-medium mb-2">Objetivo da campanha</p>
                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => setCampaignType('prospecting')}
                        className={[
                          'p-4 rounded-2xl border-2 text-left transition-all flex flex-col gap-2 relative',
                          campaignType === 'prospecting'
                            ? 'border-brand-cyan bg-brand-cyan/5 shadow-md shadow-brand-cyan/10'
                            : 'border-border hover:border-muted-foreground/30 hover:bg-muted/20',
                        ].join(' ')}
                      >
                        {campaignType === 'prospecting' && (
                          <div className="absolute top-3 right-3 w-4 h-4 rounded-full flex items-center justify-center bg-brand-cyan">
                            <Check size={9} className="text-white" weight="bold" />
                          </div>
                        )}
                        <div className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors ${campaignType === 'prospecting' ? 'bg-brand-cyan' : 'bg-muted'}`}>
                          <FunnelSimple size={18} className={campaignType === 'prospecting' ? 'text-white' : 'text-muted-foreground'} weight="fill" />
                        </div>
                        <div>
                          <p className="font-bold text-xs">Prospecção</p>
                          <p className="text-[11px] text-muted-foreground mt-0.5">Qualifica leads e move no Kanban</p>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setCampaignType('marketing')}
                        className={[
                          'p-4 rounded-2xl border-2 text-left transition-all flex flex-col gap-2 relative',
                          campaignType === 'marketing'
                            ? 'border-brand-blue bg-brand-blue/5 shadow-md shadow-brand-blue/10'
                            : 'border-border hover:border-muted-foreground/30 hover:bg-muted/20',
                        ].join(' ')}
                      >
                        {campaignType === 'marketing' && (
                          <div className="absolute top-3 right-3 w-4 h-4 rounded-full flex items-center justify-center bg-brand-blue">
                            <Check size={9} className="text-white" weight="bold" />
                          </div>
                        )}
                        <div className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors ${campaignType === 'marketing' ? 'bg-brand-blue' : 'bg-muted'}`}>
                          <MegaphoneSimple size={18} className={campaignType === 'marketing' ? 'text-white' : 'text-muted-foreground'} weight="fill" />
                        </div>
                        <div>
                          <p className="font-bold text-xs">Marketing / Broadcast</p>
                          <p className="text-[11px] text-muted-foreground mt-0.5">Só envia. Sem automações.</p>
                        </div>
                      </button>
                    </div>
                  </div>

                  {/* Grupos de WhatsApp: decidido aqui (não na etapa de Destinatários) pra
                      já desabilitar as variáveis de lead na etapa de Mensagem, evitando
                      que o usuário insira {nome}/{email}/etc antes de saber que não
                      funcionam em grupo. */}
                  {groupModeAvailable && (
                    <div className="mt-3 p-3.5 rounded-2xl border-2 border-border flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-lg bg-brand-blue/10 flex items-center justify-center flex-shrink-0">
                          <ChatsCircle size={16} className="text-brand-blue" />
                        </div>
                        <div>
                          <p className="font-bold text-xs">Disparar para grupos de WhatsApp</p>
                          <p className="text-[11px] text-muted-foreground mt-0.5">Em vez de leads individuais — variáveis de lead ({'{nome}'}, {'{email}'}...) ficam indisponíveis na mensagem</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setRecipientMode(v => v === 'whatsapp_groups' ? 'leads' : 'whatsapp_groups')}
                        className={`w-10 h-5.5 rounded-full transition-all flex items-center px-0.5 flex-shrink-0 ${recipientMode === 'whatsapp_groups' ? 'bg-brand-blue' : 'bg-muted-foreground/20'}`}
                        style={{ height: 22 }}
                      >
                        <div className={`w-4 h-4 rounded-full bg-background shadow-sm transition-transform ${recipientMode === 'whatsapp_groups' ? 'translate-x-4' : 'translate-x-0'}`} />
                      </button>
                    </div>
                  )}
                </>
              )}

              {/* ── Step 1: Mensagem ── */}
              {step === 1 && (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="name">Nome da campanha *</Label>
                    <Input id="name" {...register('name')} placeholder="Ex: Sequência Prospecção B2B" />
                    {errors.name && <p className="text-xs text-destructive">{errors.name.message}</p>}
                  </div>

                  {/* ── Sequence Builder ── */}
                  {isSequence && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <p className="text-sm font-semibold flex items-center gap-1.5">
                          <ArrowsDownUp size={14} className="text-purple-500" />
                          Passos da sequência
                        </p>
                        <button
                          type="button"
                          onClick={() => setSequenceSteps(prev => [
                            ...prev,
                            {
                              id: crypto.randomUUID(),
                              channel: 'email',
                              body_text: '',
                              subject: '',
                              email_config_id: prev[0]?.email_config_id ?? '',
                              whatsapp_instance_id: prev[0]?.whatsapp_instance_id ?? '',
                              delay_hours: 24,
                              delay_condition: 'always',
                            },
                          ])}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-950/30 border border-dashed border-purple-300 dark:border-purple-800 transition-all"
                        >
                          <Plus size={11} /> Adicionar passo
                        </button>
                      </div>

                      {sequenceSteps.map((seqStep, idx) => (
                        <div
                          key={seqStep.id}
                          className="rounded-2xl border-2 border-border p-4 space-y-3 relative"
                        >
                          {/* Step header */}
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <div className="w-6 h-6 rounded-full bg-purple-500 text-white text-xs font-black flex items-center justify-center flex-shrink-0">
                                {idx + 1}
                              </div>
                              <p className="text-xs font-bold text-muted-foreground uppercase tracking-wide">
                                Passo {idx + 1}
                              </p>
                            </div>
                            {idx > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  // Reindexar seqStepMedia ao remover step para evitar índices deslocados
                                  setSeqStepMedia(prev => {
                                    const next: typeof prev = {}
                                    Object.entries(prev).forEach(([k, v]) => {
                                      const ki = Number(k)
                                      if (ki < idx) next[ki] = v
                                      else if (ki > idx) next[ki - 1] = v
                                      // ki === idx: descarta a mídia do step removido
                                    })
                                    return next
                                  })
                                  setSequenceSteps(prev => prev.filter((_, i) => i !== idx))
                                }}
                                className="p-1 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
                              >
                                <Trash size={13} />
                              </button>
                            )}
                          </div>

                          {/* Channel toggle */}
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => setSequenceSteps(prev => prev.map((s, i) => i === idx ? { ...s, channel: 'email' } : s))}
                              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                                seqStep.channel === 'email'
                                  ? 'bg-brand-blue text-white shadow-sm'
                                  : 'bg-muted text-muted-foreground hover:bg-muted/80'
                              }`}
                            >
                              <EnvelopeSimple size={12} weight="fill" /> Email
                            </button>
                            <button
                              type="button"
                              onClick={() => setSequenceSteps(prev => prev.map((s, i) => i === idx ? { ...s, channel: 'whatsapp' } : s))}
                              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                                seqStep.channel === 'whatsapp'
                                  ? 'bg-green-500 text-white shadow-sm'
                                  : 'bg-muted text-muted-foreground hover:bg-muted/80'
                              }`}
                            >
                              <WhatsappLogo size={12} weight="fill" /> WhatsApp
                            </button>
                          </div>

                          {/* Config do canal */}
                          {seqStep.channel === 'email' && (
                            <>
                              <div className="space-y-1">
                                <Label className="text-xs">Conta de email</Label>
                                <CustomSelect
                                  value={seqStep.email_config_id}
                                  onValueChange={v => setSequenceSteps(prev => prev.map((s, i) => i === idx ? { ...s, email_config_id: v } : s))}
                                  placeholder="Selecione uma conta..."
                                  options={(emailConfigs ?? []).map(c => ({ value: c.id, label: c.name, sublabel: c.from_email }))}
                                />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-xs">Assunto</Label>
                                <Input
                                  value={seqStep.subject}
                                  onChange={e => setSequenceSteps(prev => prev.map((s, i) => i === idx ? { ...s, subject: e.target.value } : s))}
                                  placeholder="Assunto do email..."
                                  className="text-sm h-8"
                                />
                              </div>
                            </>
                          )}

                          {seqStep.channel === 'whatsapp' && (
                            <div className="space-y-1">
                              {/* Fix pós-revisão (achado CRITICAL): sequência NÃO tem o
                                  conceito de card/waProvider da Etapa 0 -- esse mecanismo
                                  só existe pra campanha simples (não-sequência). waProvider
                                  fica sempre null durante qualquer sessão de sequência (o
                                  botão "Sequência Multicanal" e o toggle de canal por-step
                                  nunca o setam, e o efeito de resolução via prefill sai cedo
                                  porque campaigns.whatsapp_instance_id é sempre null quando
                                  campaign_type='sequence'). Filtrar por providerInstances
                                  aqui (i => i.provider === null) NUNCA casava com nenhuma
                                  instância real -- o seletor por-step ficava sempre vazio,
                                  quebrando qualquer sequência com passo de WhatsApp (nova ou
                                  existente). Volta a usar whatsappInstances cru, igual ao
                                  comportamento de antes deste bloco: cada step de sequência
                                  continua vendo Evolution + Meta juntas no seu próprio
                                  seletor -- misturar providers entre steps DIFERENTES de uma
                                  mesma sequência não é o problema que este bloco resolve; a
                                  validação reativa em goNext() já bloqueia a combinação
                                  realmente incompatível (Meta + grupos). */}
                              <Label className="text-xs">
                                {(whatsappInstances?.length ?? 0) > 1 ? 'Conexões WhatsApp' : 'Instância WhatsApp'}
                              </Label>
                              {(whatsappInstances?.length ?? 0) <= 1 ? (
                                <CustomSelect
                                  value={seqStep.whatsapp_instance_id}
                                  onValueChange={v =>
                                    setSequenceSteps(prev =>
                                      prev.map((s, i) => (i === idx ? { ...s, whatsapp_instance_id: v } : s))
                                    )
                                  }
                                  placeholder="Selecione uma instância..."
                                  options={(whatsappInstances ?? []).map(inst => ({
                                    value: inst.id,
                                    label: getWaInstanceDisplayName(inst),
                                    sublabel: (inst.provider === 'meta_official' ? inst.display_phone_number : inst.phone_number) ?? undefined,
                                    // Kill-switch (Bloco E) -- desabilita a instância oficial
                                    // aqui em vez de deixar o usuário só descobrir depois pelo
                                    // destinatário falho (error_kind='meta_org_blocked').
                                    disabled: inst.provider === 'meta_official' && !!org?.official_whatsapp_blocked,
                                  }))}
                                />
                              ) : (
                                <InstanceSplitConfig
                                  instances={whatsappInstances ?? []}
                                  value={
                                    seqStep.instance_split_entries && seqStep.instance_split_entries.length > 0
                                      ? seqStep.instance_split_entries
                                      : [{ id: crypto.randomUUID(), instance_id: seqStep.whatsapp_instance_id, split_pct: 100 }]
                                  }
                                  onChange={entries =>
                                    setSequenceSteps(prev =>
                                      prev.map((s, i) =>
                                        i === idx
                                          ? {
                                              ...s,
                                              instance_split_entries: entries,
                                              whatsapp_instance_id: entries[0]?.instance_id ?? s.whatsapp_instance_id,
                                            }
                                          : s
                                      )
                                    )
                                  }
                                  onLimitAction={seqStep.instance_limit_action ?? 'wait'}
                                  onLimitActionChange={action =>
                                    setSequenceSteps(prev =>
                                      prev.map((s, i) =>
                                        i === idx ? { ...s, instance_limit_action: action } : s
                                      )
                                    )
                                  }
                                  disabled={loading}
                                  officialWhatsAppBlocked={!!org?.official_whatsapp_blocked}
                                />
                              )}
                            </div>
                          )}

                          {/* Mensagem */}
                          <div className="space-y-1">
                            <div className="flex items-center justify-between">
                              <Label className="text-xs">Mensagem *</Label>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setSeqStepActiveModal({ stepIdx: idx, type: 'templates' })}
                                  className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors"
                                >
                                  <Lightning size={11} weight="fill" /> Templates
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setSeqStepActiveModal({ stepIdx: idx, type: 'sector' })}
                                  className="flex items-center gap-1 text-[11px] font-semibold text-muted-foreground hover:text-foreground transition-colors"
                                >
                                  <FunnelSimple size={11} weight="fill" /> Setor
                                </button>
                                {['pro', 'business'].includes(plan) && (
                                  <button
                                    type="button"
                                    onClick={() => setSeqStepActiveModal({ stepIdx: idx, type: 'ai' })}
                                    className="flex items-center gap-1 text-[11px] font-semibold text-brand-cyan hover:text-brand-cyan/80 transition-colors"
                                  >
                                    ✦ IA
                                  </button>
                                )}
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-1 p-2 bg-muted/40 rounded-lg border border-dashed">
                              <span className="text-[10px] text-muted-foreground flex items-center gap-1 w-full mb-0.5">
                                <Tag size={10} /> Variáveis:
                              </span>
                              {VARIABLES.map(v => {
                                const disabledForGroup = !!v.leadOnly && recipientMode === 'whatsapp_groups'
                                return (
                                  <button
                                    key={v.tag}
                                    type="button"
                                    disabled={disabledForGroup}
                                    title={disabledForGroup ? 'Não funciona em grupos de WhatsApp — o grupo tem vários participantes, sem um lead único associado' : v.desc}
                                    onClick={() => insertVariableToStep(idx, v.tag)}
                                    className={[
                                      'inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-mono font-medium transition-colors border',
                                      disabledForGroup
                                        ? 'bg-muted text-muted-foreground/50 border-border cursor-not-allowed line-through'
                                        : 'bg-purple-500/10 text-purple-600 dark:text-purple-400 hover:bg-purple-500/20 border-purple-300/30 dark:border-purple-700/30',
                                    ].join(' ')}
                                  >
                                    {v.tag}
                                  </button>
                                )
                              })}
                            </div>
                            <textarea
                              ref={el => { seqStepRefs.current[idx] = el }}
                              value={seqStep.body_text}
                              onChange={e => setSequenceSteps(prev => prev.map((s, i) => i === idx ? { ...s, body_text: e.target.value } : s))}
                              rows={3}
                              placeholder={`Olá {nome},\n\nSua mensagem aqui...`}
                              className="w-full border border-input rounded-xl px-3 py-2 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-purple-500/30 focus:border-purple-500 resize-none font-mono transition-colors"
                            />
                          </div>

                          {/* Delay e condição — somente do passo 2 em diante */}
                          {idx > 0 && (
                            <div className="flex gap-3 pt-2 border-t items-end">
                              <div className="space-y-1 w-28 flex-shrink-0">
                                <Label className="text-xs text-muted-foreground">Aguardar (horas)</Label>
                                <Input
                                  type="number"
                                  min={0}
                                  max={8760}
                                  value={seqStep.delay_hours}
                                  onChange={e => setSequenceSteps(prev => prev.map((s, i) => i === idx ? { ...s, delay_hours: Math.max(0, Number(e.target.value)) } : s))}
                                  className="text-sm h-8"
                                />
                              </div>
                              <div className="space-y-1 flex-1">
                                <Label className="text-xs text-muted-foreground">Condição de avanço</Label>
                                {/* Filtrar condições pelo canal do step ANTERIOR */}
                                {(() => {
                                  const prevChannel = sequenceSteps[idx - 1]?.channel ?? 'email'
                                  const condOptions = [
                                    { value: 'always', label: 'Sempre' },
                                    ...(prevChannel === 'email' ? [
                                      { value: 'if_not_opened', label: 'Não abriu email' },
                                      { value: 'if_not_clicked', label: 'Não clicou email' },
                                    ] : []),
                                    ...(prevChannel === 'whatsapp' ? [
                                      { value: 'if_not_replied', label: 'Não respondeu (WA)' },
                                    ] : []),
                                  ]
                                  // Se condição atual não é válida para o canal, exibir 'always' como fallback
                                  // (o useEffect acima persiste o reset quando o canal muda)
                                  const currentValid = condOptions.some(o => o.value === seqStep.delay_condition)
                                  return (
                                    <CustomSelect
                                      size="sm"
                                      value={currentValid ? seqStep.delay_condition : 'always'}
                                      onValueChange={v => setSequenceSteps(prev => prev.map((s, i) => i === idx ? { ...s, delay_condition: v as StepDelayCondition } : s))}
                                      options={condOptions}
                                    />
                                  )
                                })()}
                              </div>
                            </div>
                          )}

                          {/* Mídia — para steps WhatsApp E Email */}
                          {(seqStep.channel === 'whatsapp' || seqStep.channel === 'email') && (
                            <div className="pt-2 border-t">
                              <input
                                type="file"
                                accept={seqStep.channel === 'email' ? 'image/*,application/pdf,.doc,.docx' : 'image/*,video/mp4,video/quicktime,application/pdf,.doc,.docx'}
                                className="hidden"
                                id={`step-media-${idx}`}
                                onChange={e => handleStepMediaSelect(idx, e)}
                              />
                              {!seqStepMedia[idx] ? (
                                <button
                                  type="button"
                                  onClick={() => (document.getElementById(`step-media-${idx}`) as HTMLInputElement)?.click()}
                                  className={`w-full border border-dashed border-border rounded-lg p-2.5 flex items-center gap-2 text-muted-foreground transition-all text-xs group ${
                                    seqStep.channel === 'whatsapp'
                                      ? 'hover:border-green-500/40 hover:bg-green-500/5'
                                      : 'hover:border-brand-blue/40 hover:bg-brand-blue/5'
                                  }`}
                                >
                                  <Paperclip size={12} className={`flex-shrink-0 ${seqStep.channel === 'whatsapp' ? 'group-hover:text-green-600' : 'group-hover:text-brand-blue'}`} />
                                  <span className={seqStep.channel === 'whatsapp' ? 'group-hover:text-green-700' : 'group-hover:text-brand-blue'}>
                                    {seqStep.channel === 'email' ? 'Anexar arquivo ao email (opcional)' : 'Anexar mídia ao step (opcional)'}
                                  </span>
                                </button>
                              ) : (
                                <div className="flex items-center gap-2 p-2 rounded-lg border bg-muted/30 text-xs">
                                  {seqStepMedia[idx]!.type === 'image'
                                    ? <Image size={14} className="text-green-600 flex-shrink-0" />
                                    : seqStepMedia[idx]!.type === 'video'
                                      ? <VideoCamera size={14} className="text-green-600 flex-shrink-0" />
                                      : <FileText size={14} className="text-green-600 flex-shrink-0" />
                                  }
                                  <span className="flex-1 truncate font-medium">{seqStepMedia[idx]!.file.name}</span>
                                  <button
                                    type="button"
                                    onClick={() => handleStepMediaRemove(idx)}
                                    className="text-muted-foreground hover:text-destructive transition-colors flex-shrink-0"
                                  >
                                    <X size={12} />
                                  </button>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Bloco 8a (Fase 3): template Meta por passo -- picker + modo +
                              bindings. Divergência deliberada do plano original: o plano
                              sugeria inserir este bloco DENTRO do IIFE da mensagem interativa
                              abaixo (que só renderiza quando
                              `org?.interactive_messages_enabled === true`), mas essa flag é
                              do rollout de mensagens interativas -- não tem nada a ver com
                              configurar um template Meta. Aninhar ali esconderia o seletor de
                              template inteiro pra qualquer org sem essa flag ligada (inclusive
                              orgs que só usam template, nunca interativa). Por isso este é um
                              bloco IRMÃO, independente, mesmo padrão do nível-campanha (ver
                              `waProvider === 'meta_official' && selectedMetaInstanceId` mais
                              acima nesse mesmo arquivo). */}
                          {seqStep.channel === 'whatsapp' && (() => {
                            const stepInstance = whatsappInstances?.find(i => i.id === seqStep.whatsapp_instance_id) ?? null
                            if (stepInstance?.provider !== 'meta_official') return null
                            const stepMode = seqStep.message_mode ?? 'template'
                            const stepChosenTemplate = selectableTemplates?.find(t => t.id === seqStep.whatsapp_template_id) ?? null
                            return (
                              <div className="space-y-2 pt-2 border-t">
                                <Label className="text-xs">Template aprovado da Meta</Label>
                                <CustomSelect
                                  value={seqStep.whatsapp_template_id || '__none__'}
                                  onValueChange={v => selectStepTemplate(idx, v === '__none__' ? null : (selectableTemplates?.find(t => t.id === v) ?? null))}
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
                                {stepChosenTemplate && (() => {
                                  const parsed = parseTemplateComponents(stepChosenTemplate.components as unknown[])
                                  const slots = deriveBindingSlots(parsed)
                                  return (
                                    <>
                                      <MetaModeSelector mode={stepMode} onChange={m => setStepMode(idx, m)} />
                                      {seqStep.template_bindings && (
                                        <TemplateBindingsForm
                                          slots={slots}
                                          bindings={seqStep.template_bindings}
                                          onUpdate={partial => updateStepBindings(idx, partial)}
                                        />
                                      )}
                                    </>
                                  )
                                })()}
                              </div>
                            )
                          })()}

                          {/* ── Mensagem interativa por step (Fase 12) — reusa send-whatsapp já
                               wireado na Fase 7 (sequenceStep.interactive). Igual à campanha
                               simples, gateada pela flag da org (ver comentário em
                               interactiveAllowedForCampaignType acima) — sequência sempre
                               "permite" pelo tipo, então sem este check o composer de step
                               nunca respeitava a flag de rollout. Bug real (relatado pelo
                               usuário, 2026-07-30): faltava o mesmo `recipientMode !==
                               'whatsapp_groups'` que a versão não-sequência já tem (ver
                               abaixo) — mensagens interativas NUNCA renderizam em grupo
                               (limitação do WhatsApp), mas o composer oferecia mesmo assim
                               quando "Disparar para grupos" estava ligado. ── */}
                          {seqStep.channel === 'whatsapp' && org?.interactive_messages_enabled === true && recipientMode !== 'whatsapp_groups' && (() => {
                            const stepInstance = whatsappInstances?.find(i => i.id === seqStep.whatsapp_instance_id) ?? null
                            // Fase 2, Bloco 4 (reabertura nesta task): a checagem certa pra
                            // sequência é o provider DESTE passo específico (cada step pode ter
                            // uma instância diferente), não o card global da Etapa 0 -- igual
                            // já era antes, só que agora libera em vez de `return null`.
                            const stepIsMeta = stepInstance?.provider === 'meta_official'
                            // Meta não tem aquecimento (evaluateInteractiveGate não se aplica,
                            // é 100% Evolution) -- a restrição real é a janela de 24h.
                            // ATENÇÃO -- aproximação conhecida: within24hSetWizard é calculado
                            // pro instance GLOBAL da Etapa 0 (selectedMetaInstanceId), não por
                            // STEP -- um cálculo exato por-step exigiria uma query useQuery NOVA
                            // dentro deste .map() de steps, o que violaria Rules of Hooks (hooks
                            // não podem rodar dentro de loop/condicional). Serve como sinal
                            // direcional (há leads selecionados dentro de ALGUMA janela de 24h?),
                            // não uma garantia precisa pro número específico deste step -- a
                            // autoridade real continua sendo a checagem em tempo de ENVIO
                            // (isWithin24hWindow/resolveMetaInteractive no backend).
                            const stepGate = (!stepIsMeta && stepInstance?.connected_at)
                              ? evaluateInteractiveGate(stepInstance.connected_at, new Date(), isUnrestricted(stepInstance.risk_profile))
                              : null
                            const stepPickerDisabled = stepIsMeta ? within24hSetWizard.size === 0 : stepGate?.allowed === false
                            return (
                              <div className="pt-2 border-t">
                                <InteractiveComposer
                                  value={seqStep.interactive ?? null}
                                  onChange={next => setSequenceSteps(prev => prev.map((s, i) => i === idx ? { ...s, interactive: next } : s))}
                                  disabled={stepPickerDisabled}
                                  gateReason={stepIsMeta ? 'outside_24h_window' : stepGate?.reason}
                                  gateDayNumber={stepGate?.dayNumber}
                                  onUploadCarouselImage={uploadCarouselImage}
                                  provider={stepInstance?.provider === 'meta_official' ? 'meta_official' : 'evolution'}
                                />
                              </div>
                            )
                          })()}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* ── Single channel message (email or whatsapp) ── */}
                  {!isSequence && channel === 'email' && (
                    <>
                      <div className="space-y-1.5">
                        <Label>Conta de email *</Label>
                        <CustomSelect
                          value={watch('email_config_id') ?? ''}
                          onValueChange={v => setValue('email_config_id', v, { shouldValidate: true })}
                          placeholder="Selecione uma conta de email..."
                          options={(emailConfigs ?? []).map(c => ({
                            value: c.id,
                            label: c.name,
                            sublabel: c.from_email,
                          }))}
                        />
                        {emailConfigs?.length === 0 && (
                          <p className="text-xs text-amber-600">Nenhuma conta verificada. Configure em Conexões.</p>
                        )}
                        {errors.email_config_id && (
                          <p className="text-xs text-destructive">{errors.email_config_id.message}</p>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="subject">Assunto do email *</Label>
                        <Input id="subject" {...register('subject')} placeholder="Ex: Oferta especial para você!" />
                      </div>
                    </>
                  )}

                  {!isSequence && channel === 'whatsapp' && (
                    <div className="space-y-1.5">
                      <Label>
                        {(providerInstances?.length ?? 0) > 1 ? 'Conexões WhatsApp *' : 'Instância WhatsApp *'}
                      </Label>

                      {(providerInstances?.length ?? 0) <= 1 ? (
                        <>
                          <div className="flex items-center gap-2">
                            <div className="flex-1">
                              <CustomSelect
                                value={watch('whatsapp_instance_id') ?? ''}
                                onValueChange={v => {
                                  setValue('whatsapp_instance_id', v, { shouldValidate: true })
                                  setInstanceSplitEntries([{ id: crypto.randomUUID(), instance_id: v, split_pct: 100 }])
                                  // Fase 2, Bloco 4 (fix pós-revisão): trocar de instância
                                  // invalida qualquer template já escolhido -- templates são
                                  // por-WABA (instância), um template da instância A não
                                  // existe na B. Sem isso, o dropdown mostrava o placeholder
                                  // (sem opção com aquele id na lista nova) mas o payload de
                                  // submit ainda carregava o id antigo por baixo.
                                  setValue('whatsapp_template_id', undefined)
                                }}
                                placeholder="Selecione uma instância..."
                                options={(providerInstances ?? []).map(i => ({
                                  value: i.id,
                                  label: getWaInstanceDisplayName(i),
                                  sublabel: (i.provider === 'meta_official' ? i.display_phone_number : i.phone_number) ?? undefined,
                                  // Kill-switch (Bloco E) -- ver comentário na mesma opção
                                  // do seletor de sequência, acima neste arquivo.
                                  disabled: i.provider === 'meta_official' && !!org?.official_whatsapp_blocked,
                                }))}
                              />
                            </div>
                            {selectedInstance && (
                              <InstanceHealthBadge
                                instanceId={selectedInstance.id}
                                instanceName={getWaInstanceDisplayName(selectedInstance)}
                                riskProfile={selectedInstance.risk_profile}
                                throttleReason={selectedInstance.throttle_reason}
                                throttleUntil={selectedInstance.throttle_until}
                              />
                            )}
                          </div>
                          {providerInstances?.length === 0 && (
                            <p className="text-xs text-amber-600">Nenhuma instância conectada. Configure em Conexões.</p>
                          )}
                          {selectedInstance?.provider === 'meta_official' && org?.official_whatsapp_blocked && (
                            <p className="text-xs text-destructive">
                              Canal oficial bloqueado administrativamente
                              {org.official_whatsapp_blocked_reason ? ` (${org.official_whatsapp_blocked_reason})` : ''} — escolha outra conexão ou contate o suporte.
                            </p>
                          )}
                          {errors.whatsapp_instance_id && (
                            <p className="text-xs text-destructive">{errors.whatsapp_instance_id.message}</p>
                          )}
                        </>
                      ) : (
                        <InstanceSplitConfig
                          instances={providerInstances ?? []}
                          value={
                            instanceSplitEntries.length > 0
                              ? instanceSplitEntries
                              : [{ id: crypto.randomUUID(), instance_id: providerInstances?.[0]?.id ?? '', split_pct: 100 }]
                          }
                          onChange={entries => {
                            setInstanceSplitEntries(entries)
                            setValue('whatsapp_instance_id', entries[0]?.instance_id ?? '', { shouldValidate: true })
                            // Fase 2, Bloco 4 (fix pós-revisão): mesmo raciocínio do
                            // seletor single-instância acima -- template é por-instância.
                            setValue('whatsapp_template_id', undefined)
                          }}
                          onLimitAction={instanceLimitAction}
                          onLimitActionChange={setInstanceLimitAction}
                          disabled={loading}
                          officialWhatsAppBlocked={!!org?.official_whatsapp_blocked}
                          // Bloco 6b-2 (Task 4): só campanha simples (waProvider só existe
                          // aqui, sequência sempre null) -- em modo 'free' a Evolution/Meta
                          // sem template não tem restrição de WABA, então não precisa travar.
                          requireSameWaba={waProvider === 'meta_official' && metaMessageState.mode !== 'free'}
                        />
                      )}
                    </div>
                  )}

                  {!isSequence && (
                  <>
                  {/* Fase pos-Bloco 8 (2026-09-23): todo o editor de texto livre
                      (variantes, variáveis, textarea, aviso anti-ban) some em
                      modo template -- ver isTemplateMode acima. Texto livre e
                      template eram EXCLUDENTES no backend antigo
                      (`text: metaTemplateParamMulti ? undefined : body`).
                      Bug real achado ao vivo (Bloco 6b-2, verificação visual
                      pós-merge, 2026-09-25): `isTemplateMode` (`!!chosenTemplate`)
                      continua `true` em modo 'combined', então esta condição
                      escondia a textarea mesmo quando o modo COMBINADO precisa
                      dela pro lado "mensagem livre" (dispatchMetaMessage,
                      Bloco 6a, manda o texto livre de verdade quando o lead
                      está dentro da janela de 24h). Corrigido pra usar o modo
                      de verdade -- só esconde a textarea quando o modo é
                      EXCLUSIVAMENTE 'template' (mesma condição já usada pro
                      gate de MediaUploadSection, Bloco 6b-1). */}
                  {metaMessageState.mode !== 'template' && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="body_text">Mensagem *</Label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setShowTemplates(true)}
                          className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors"
                        >
                          <Lightning size={11} weight="fill" /> Templates
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowSectorTemplates(true)}
                          className="flex items-center gap-1 text-[11px] font-semibold text-muted-foreground hover:text-foreground transition-colors"
                        >
                          <FunnelSimple size={11} weight="fill" /> Setor
                        </button>
                        {/* Gerar com IA — exclusivo dos planos Pro e Business */}
                        {['pro', 'business'].includes(plan) && (
                          <button
                            type="button"
                            onClick={() => setShowAiGenerator(true)}
                            className="flex items-center gap-1 text-[11px] font-semibold text-brand-cyan hover:text-brand-cyan/80 transition-colors"
                          >
                            ✦ IA
                          </button>
                        )}
                        <span className="text-[10px] text-muted-foreground">{activeBody.length} caracteres</span>
                      </div>
                    </div>

                    {/* ── Tabs de variantes (email + WhatsApp) ── */}
                    {(channel === 'whatsapp' || channel === 'email') && (
                      <div className="flex items-center gap-1.5">
                        <Shuffle size={11} className="text-muted-foreground flex-shrink-0" />
                        {variantBodies.map((_, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => setActiveVariant(i)}
                            className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                              activeVariant === i
                                ? 'bg-brand-blue text-white shadow-sm'
                                : 'bg-muted text-muted-foreground hover:bg-muted/80'
                            }`}
                          >
                            {String.fromCharCode(65 + i)}
                          </button>
                        ))}
                        {variantBodies.length < 3 && (
                          <button
                            type="button"
                            onClick={() => {
                              setVariantBodies(prev => [...prev, ''])
                              setActiveVariant(variantBodies.length)
                            }}
                            className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-muted-foreground hover:text-brand-blue hover:bg-brand-blue/5 border border-dashed border-border hover:border-brand-blue/40 transition-all"
                          >
                            <Plus size={9} /> Variante
                          </button>
                        )}
                        {variantBodies.length > 1 && (
                          <button
                            type="button"
                            onClick={() => {
                              const newVariants = variantBodies.filter((_, i) => i !== activeVariant)
                              setVariantBodies(newVariants)
                              setActiveVariant(Math.max(0, activeVariant - 1))
                              setValue('body_text', newVariants[0] ?? '')
                            }}
                            className="ml-auto text-[10px] text-destructive/60 hover:text-destructive transition-colors"
                          >
                            Remover {String.fromCharCode(65 + activeVariant)}
                          </button>
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-1 p-2.5 bg-muted/40 rounded-xl border border-dashed">
                      <span className="text-[10px] text-muted-foreground flex items-center gap-1 w-full mb-1">
                        <Tag size={10} /> Clique para inserir variáveis na mensagem:
                      </span>
                      {VARIABLES.map(v => {
                        const disabledForGroup = !!v.leadOnly && recipientMode === 'whatsapp_groups'
                        return (
                          <button
                            key={v.tag}
                            type="button"
                            disabled={disabledForGroup}
                            title={disabledForGroup ? 'Não funciona em grupos de WhatsApp — o grupo tem vários participantes, sem um lead único associado' : v.desc}
                            onClick={() => insertVariable(v.tag)}
                            className={[
                              'inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-mono font-medium transition-colors border',
                              disabledForGroup
                                ? 'bg-muted text-muted-foreground/50 border-border cursor-not-allowed line-through'
                                : 'bg-brand-blue/10 text-brand-blue hover:bg-brand-blue/20 border-brand-blue/20',
                            ].join(' ')}
                          >
                            {v.tag}
                          </button>
                        )
                      })}
                    </div>

                    <textarea
                      id="body_text"
                      ref={el => { variantRefs.current[activeVariant] = el }}
                      value={activeBody}
                      onChange={e => updateVariant(activeVariant, e.target.value)}
                      rows={channel === 'whatsapp' ? 5 : 7}
                      placeholder={`Olá {nome},\n\nTemos uma oferta especial para você!\n\nAbraços,\nEquipe`}
                      className="w-full border border-input rounded-xl px-4 py-3 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue resize-none font-mono transition-colors"
                    />
                    {errors.body_text && activeVariant === 0 && (
                      <p className="text-xs text-destructive">{errors.body_text.message}</p>
                    )}
                    {variantBodies.length > 1 && (
                      <p className="text-[10px] text-muted-foreground flex items-center gap-1">
                        <Shuffle size={9} />
                        {channel === 'email'
                          ? `${variantBodies.length} variantes — os primeiros ${abTestSamplePct}% recebem variantes; o restante recebe a vencedora após ${abTestEvalHours}h.`
                          : `${variantBodies.length} variantes — o sistema sorteia uma por destinatário automaticamente`}
                      </p>
                    )}
                    {variantBodies.length >= 2 && channel === 'email' && (
                      <div className="mt-4 p-4 rounded-xl border border-dashed border-purple-500/30 bg-purple-500/5 space-y-3">
                        <span className="text-xs font-bold text-purple-600 dark:text-purple-400 uppercase tracking-wide">
                          Configuração do Teste A/B
                        </span>
                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <Label className="text-xs text-muted-foreground">Tamanho da amostra (%)</Label>
                            <div className="flex items-center gap-2">
                              <input type="range" min={10} max={50} step={5} value={abTestSamplePct}
                                onChange={e => setAbTestSamplePct(Number(e.target.value))}
                                className="flex-1 h-1.5 accent-purple-500" />
                              <span className="text-sm font-semibold w-10 text-right">{abTestSamplePct}%</span>
                            </div>
                            <p className="text-xs text-muted-foreground">{abTestSamplePct}% do público recebe variantes; o restante recebe o vencedor.</p>
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs text-muted-foreground">Avaliar vencedor após (horas)</Label>
                            <div className="flex items-center gap-2">
                              <input type="range" min={1} max={72} step={1} value={abTestEvalHours}
                                onChange={e => setAbTestEvalHours(Number(e.target.value))}
                                className="flex-1 h-1.5 accent-purple-500" />
                              <span className="text-sm font-semibold w-10 text-right">{abTestEvalHours}h</span>
                            </div>
                            <p className="text-xs text-muted-foreground">Após {abTestEvalHours}h, a variante com maior taxa de abertura vence.</p>
                          </div>
                        </div>
                      </div>
                    )}
                    {channel === 'whatsapp' && variantBodies.length === 1 && (
                      <div className="flex items-start gap-2 rounded-xl border border-amber-300/70 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800/50 px-3 py-2.5 mt-1">
                        <Warning size={14} weight="fill" className="text-amber-500 flex-shrink-0 mt-0.5" />
                        <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">
                          <strong>Reduza o risco de bloqueio:</strong> disparar a <strong>mesma</strong> mensagem para muitos contatos é o padrão que a Meta detecta como spam. Toque em <strong>“+ Variante”</strong> acima e crie 1-2 versões do texto — o sistema sorteia uma por contato, deixando o envio mais natural.
                        </p>
                      </div>
                    )}
                  </div>
                  )}

                  {/* Fase 2, Bloco 4 (Task 4): seletor de template aprovado --
                      só campanha simples com canal Meta selecionado e
                      instância já escolhida. Até agora a única forma de
                      vincular campanha↔template era via SQL direto (Bloco 2
                      só entregou schema/backend, não UI). */}
                  {waProvider === 'meta_official' && selectedMetaInstanceId && (
                    <div className="rounded-2xl border p-4 space-y-3">
                      <p className="text-xs font-semibold flex items-center gap-1.5">
                        <FileText size={12} /> Template aprovado (opcional)
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Sem template, a mensagem só é entregue a leads que responderam nas últimas 24h — fora dessa janela, o envio falha sem custo. Com um template aprovado, a mensagem é entregue a qualquer hora, com custo por mensagem cobrado pela Meta.
                      </p>
                      {isTemplateMode && (
                        <div className="flex items-start gap-2 rounded-xl border border-indigo-300/70 bg-indigo-50 dark:bg-indigo-950/20 dark:border-indigo-800/50 px-3 py-2.5">
                          <SealCheck size={14} weight="fill" className="text-indigo-500 flex-shrink-0 mt-0.5" />
                          <p className="text-[11px] leading-relaxed text-indigo-800 dark:text-indigo-300">
                            Esta campanha vai enviar <strong>exatamente o texto do template aprovado</strong> abaixo — a Meta
                            só aceita a redação que ela mesma aprovou. As variáveis do template são preenchidas automaticamente
                            com os dados de cada lead. Para escrever uma mensagem livre, selecione <strong>&quot;Sem template&quot;</strong>
                            (nesse caso, a entrega só acontece dentro de 24h da última resposta do lead).
                          </p>
                        </div>
                      )}
                      <CustomSelect
                        // Achado ao vivo (verificação da Task 2, 2026-09-23): o
                        // Radix Select usado pelo CustomSelect não aceita
                        // SelectItem com value="" (é o valor reservado pra "sem
                        // seleção"), então sem um item real pra "Sem template" a
                        // lista só continha os templates aprovados -- depois de
                        // escolher um, não existia NENHUMA forma de voltar pra
                        // texto livre pela própria tela (confirmado testando no
                        // navegador: o dropdown reaberto só mostrava os 2
                        // templates, sem opção de limpar). Sentinela '__none__'
                        // é o mesmo padrão já usado em Leads.tsx/Radar.tsx/
                        // TestTriggerModal.tsx/FlowConfigPanel.tsx pra resolver
                        // exatamente isso.
                        value={watch('whatsapp_template_id') || '__none__'}
                        onValueChange={v => {
                          const nextId = v === '__none__' ? undefined : v
                          setValue('whatsapp_template_id', nextId)
                          // Texto livre e template são excludentes (mesmo raciocínio
                          // do isTemplateMode acima) -- ao ESCOLHER um template
                          // (nextId definido), mensagem interativa (Meta não renderiza
                          // botões/lista fora de texto livre) e variantes de teste
                          // A/B (Meta só aceita 1 redação fixa por template) deixam
                          // de fazer sentido. Só limpa ao SELECIONAR um template real,
                          // nunca ao voltar pra "Sem template" -- aí o usuário reganha
                          // a tela de texto livre como estava, sem perder o que tinha
                          // digitado.
                          //
                          // Achado real (HIGH, revisão do commit 1a9c9d5): este bloco só
                          // zerava body_text quando havia MAIS DE UMA variante -- no caso
                          // comum (variante única), o texto livre digitado antes de escolher
                          // o template sobrevivia intacto (só ficava escondido, já que a
                          // textarea some em isTemplateMode) e era gravado no submit como se
                          // fosse o texto de fato enviado. Agora zera sempre que um template
                          // é selecionado, independente de quantas variantes existiam.
                          if (nextId) {
                            if (interactiveMsg) handleSelectInteractiveKind(null)
                            setVariantBodies([''])
                            setActiveVariant(0)
                            setValue('body_text', '')
                          }
                        }}
                        placeholder="Sem template (texto livre)"
                        options={[
                          { value: '__none__', label: 'Sem template (texto livre)' },
                          ...(selectableTemplates ?? []).map(t => ({
                            value: t.id,
                            label: t.name,
                            // Bloco 6b-1: template 'pending' também é escolhível (o
                            // Bloco 6a já pausa a campanha via gate `template_pending`
                            // até aprovar) -- selo visual distingue do aprovado, sem
                            // bloquear a escolha.
                            sublabel: t.status === 'pending' ? 'Aguardando aprovação da Meta' : `${t.category} · ${t.language}`,
                          })),
                        ]}
                      />
                      {/* Bloco 6b-1: modo de envio (template/livre/combinado) -- só faz
                          sentido escolher DEPOIS de já ter um template, sem template só
                          existe o modo 'free' implícito (nada pra selecionar). */}
                      {chosenTemplate && (
                        <MetaModeSelector mode={metaMessageState.mode} onChange={metaMessageState.setMode} />
                      )}
                      {chosenTemplate && (
                        <div className="rounded-xl bg-muted/30 p-3 text-xs space-y-2">
                          {/* Bloco 6b-2 (Task 5, revisado): rótulo só aparece em modo
                              'combined' (nos modos 'template'/'free' puros só 1 das 2
                              seções existe, rotular seria ruído). Sem numeração "1."/"2." de
                              propósito -- esta seção fica ANINHADA no mesmo card do seletor
                              de template (acima), enquanto a seção "Mensagem livre" é
                              renderizada depois, FORA desse card -- numerar implicaria uma
                              ordem de leitura de cima pra baixo que o layout real não segue
                              (reordenar o DOM pra bater com os números exigiria separar o
                              seletor de template do corpo do card, fora do escopo desta
                              task). O nome descritivo já deixa claro o papel de cada seção
                              sem prometer uma ordem visual. */}
                          {metaMessageState.mode === 'combined' && (
                            <p className="text-xs font-semibold text-foreground">
                              Template <span className="font-normal text-muted-foreground">(usado fora da janela de 24h)</span>
                            </p>
                          )}
                          <p className="font-mono whitespace-pre-wrap">{extractTemplateBodyText(chosenTemplate.components)}</p>
                          {/* Bloco 6b-1 (Fase 3): a legenda somente-leitura (que só listava
                              "{{1}} = nome") virou um formulário real -- cada slot dinâmico do
                              template (variável de corpo, mídia de header, sufixo de botão,
                              cupom) agora tem "campo do lead" ou "valor fixo" escolhível, em
                              vez de um vocabulário fixo implícito. Gerado a partir de
                              deriveBindingSlots (bindings.ts, Bloco 2a) -- nunca hardcoda quais
                              slots existem. Só renderiza quando `bindings` já sincronizou (ver
                              efeito acima da declaração de `templateBindingSlots`) pra nunca
                              passar `undefined` pro formulário. */}
                          {metaMessageState.bindings && (
                            <TemplateBindingsForm
                              slots={templateBindingSlots}
                              bindings={metaMessageState.bindings}
                              onUpdate={metaMessageState.updateBindings}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Bloco 6b-2 (Task 5, revisado): mesmo raciocínio do rótulo "Template"
                      acima -- sem numeração (ver comentário lá pra detalhe completo). */}
                  {metaMessageState.mode === 'combined' && (
                    <p className="text-xs font-semibold text-foreground pt-2">
                      Mensagem livre <span className="font-normal text-muted-foreground">(usada dentro da janela de 24h)</span>
                    </p>
                  )}
                  {/* Bloco 6b-1: mídia solta só faz sentido nos modos que mandam texto
                      livre -- no modo 'template' puro a mídia vem do próprio template,
                      resolvida no backend (template-send-media.ts, Bloco 6a). Pra canal
                      Evolution ou Meta sem template escolhido, metaMessageState.mode
                      sempre resolve pra 'free' (nunca 'template'), então esta gate não
                      muda nada do comportamento existente fora do fluxo Meta+template. */}
                  {metaMessageState.mode !== 'template' && (
                    <MediaUploadSection
                      mediaFile={mediaFile}
                      mediaPreviewUrl={mediaPreviewUrl}
                      mediaType={mediaType}
                      onSelect={handleFileSelect}
                      onRemove={handleRemoveMedia}
                      fileInputRef={fileInputRef as React.RefObject<HTMLInputElement>}
                    />
                  )}

                  {/* ── Mensagem interativa (Fase 10) — só marketing/sequence, nunca prospecting ──
                      Também nunca em grupos de WhatsApp: confirmado em teste real de produção
                      (2026-07-27) que o WhatsApp não renderiza botões/lista/etc dentro de um
                      grupo — a Evolution retorna sucesso, mas nada aparece pros participantes.
                      O backend já degrada pra texto por segurança (ver send-whatsapp/index.ts),
                      mas a opção nem deve aparecer aqui — oferecer algo que não funciona como
                      anunciado é pior que não oferecer. */}
                  {interactiveAllowedForCampaignType && !isSequence && recipientMode !== 'whatsapp_groups' && (
                    <InteractiveComposer
                      value={interactiveMsg}
                      onChange={setInteractiveMsg}
                      disabled={interactivePickerDisabled}
                      gateReason={isMetaInteractiveInstance ? 'outside_24h_window' : interactiveGate?.reason}
                      gateDayNumber={interactiveGate?.dayNumber}
                      onUploadCarouselImage={uploadCarouselImage}
                      provider={waProvider ?? 'evolution'}
                    />
                  )}
                  </>
                  )}
                </>
              )}

              {/* ── Step 2: Destinatários ── */}
              {step === 2 && (
                <>
                  {/* Seletor de modo */}
                  <div className="flex gap-1 p-1 bg-muted/50 rounded-xl border border-border/50">
                    <button
                      type="button"
                      onClick={() => setRecipientMode('leads')}
                      className={[
                        'flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-semibold transition-all',
                        recipientMode === 'leads'
                          ? 'bg-card shadow-sm text-foreground'
                          : 'text-muted-foreground hover:text-foreground',
                      ].join(' ')}
                    >
                      <Users size={13} /> Leads individuais
                    </button>
                    <button
                      type="button"
                      onClick={() => setRecipientMode('groups')}
                      className={[
                        'flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-semibold transition-all',
                        recipientMode === 'groups'
                          ? 'bg-card shadow-sm text-foreground'
                          : 'text-muted-foreground hover:text-foreground',
                      ].join(' ')}
                    >
                      <UsersThree size={13} /> Por grupo
                    </button>
                    <button
                      type="button"
                      onClick={() => setRecipientMode('smart_list')}
                      className={[
                        'flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-semibold transition-all',
                        recipientMode === 'smart_list'
                          ? 'bg-card shadow-sm text-foreground'
                          : 'text-muted-foreground hover:text-foreground',
                      ].join(' ')}
                    >
                      <FunnelSimple size={13} /> Smart list
                    </button>
                    {groupModeAvailable && (
                      <button
                        type="button"
                        onClick={() => setRecipientMode('whatsapp_groups')}
                        className={[
                          'flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-semibold transition-all',
                          recipientMode === 'whatsapp_groups'
                            ? 'bg-card shadow-sm text-foreground'
                            : 'text-muted-foreground hover:text-foreground',
                        ].join(' ')}
                      >
                        <ChatsCircle size={13} /> Grupos WhatsApp
                      </button>
                    )}
                  </div>

                  {/* Tarefa 14: contrato de público (dinâmico vs. fixo) — deixa
                      explícito se os destinatários são reavaliados a cada disparo
                      (smart list/grupos) ou congelados no momento da criação. */}
                  <AudienceContractBanner
                    mode={recipientMode}
                    count={recipientMode === 'whatsapp_groups' ? selectedWaGroups.size : selectedLeads.size}
                    groupCount={recipientMode === 'groups' ? selectedGroups.size : undefined}
                  />

                  {/* Aviso quando o carregamento de leads atingiu o limite de 500 */}
                  {(leads?.length ?? 0) >= 500 && (
                    <div className="flex items-start gap-2 px-3 py-2 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/40 rounded-xl text-xs text-amber-700 dark:text-amber-400">
                      <Warning size={14} className="mt-0.5 shrink-0" />
                      <span>Exibindo apenas os 500 primeiros leads. Use <strong>Por grupo</strong> ou <strong>Smart list</strong> para selecionar leads além desse limite.</span>
                    </div>
                  )}

                  {/* Contador de selecionados */}
                  {selectedLeads.size > 0 && (
                    <div className="flex items-center gap-2 px-3 py-2 bg-brand-blue/5 border border-brand-blue/20 rounded-xl text-sm">
                      <Users size={14} className="text-brand-blue" />
                      <span className="font-bold text-brand-blue">{selectedLeads.size} lead{selectedLeads.size !== 1 ? 's' : ''} selecionado{selectedLeads.size !== 1 ? 's' : ''}</span>
                      {recipientMode === 'groups' && selectedGroups.size > 0 && (
                        <span className="text-muted-foreground text-xs">— {selectedGroups.size} grupo{selectedGroups.size !== 1 ? 's' : ''}</span>
                      )}
                      <span className="text-muted-foreground text-xs ml-auto">via {recipientChannel === 'email' ? 'email' : 'WhatsApp'}</span>
                    </div>
                  )}

                  {/* Bloco 6b-3 (Task 3): resumo compacto grátis/pago, visível
                      logo abaixo do contador de selecionados -- só aparece em
                      modo 'combined' (única situação onde o mesmo público se
                      divide entre grátis e pago). Complementa o bloco de custo
                      em R$ (MetaCostEstimate), mais abaixo. */}
                  {usesMetaOfficialInstance && selectedLeads.size > 0 && (
                    <WindowSplitSummary
                      mode={metaMessageState.mode}
                      template={chosenTemplate ?? null}
                      recipientCount={selectedLeads.size}
                      outsideWindowCount={selectedLeads.size - [...selectedLeads].filter(id => within24hSetWizard.has(id)).length}
                    />
                  )}

                  {/* Fase 8.6 — checagem antes de disparar: opt-out, pausados ou
                      WhatsApp inválido entre os selecionados. É o último ponto
                      antes do dano — os dados já estão carregados (select('*')
                      acima), zero query nova. */}
                  {recipientMode === 'leads' && selectedLeads.size > 0 && (() => {
                    const atRisk = displayLeads.filter(l => selectedLeads.has(l.id) && (
                      recipientChannel === 'email'
                        ? l.unsubscribed_email
                        : (l.unsubscribed_whatsapp || l.contact_pause_at != null || l.whatsapp_valid === false)
                    ))
                    if (atRisk.length === 0) return null
                    return (
                      <div className="flex items-start gap-2 px-3 py-2 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-800/40 rounded-xl text-xs text-red-700 dark:text-red-400">
                        <Warning size={14} className="mt-0.5 shrink-0" />
                        <span className="flex-1">
                          <strong>{atRisk.length}</strong> de {selectedLeads.size} selecionados est{atRisk.length > 1 ? 'ão' : 'á'} com
                          {recipientChannel === 'email' ? ' opt-out de e-mail' : ' opt-out, pausados ou sem WhatsApp válido'} — enviar pra eles será bloqueado automaticamente no disparo.
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const next = new Set(selectedLeads)
                            atRisk.forEach(l => next.delete(l.id))
                            setSelectedLeads(next)
                          }}
                          className="font-semibold underline whitespace-nowrap flex-shrink-0"
                        >
                          Remover da seleção
                        </button>
                      </div>
                    )
                  })()}

                  {/* Fase 9 da auditoria: mesmo aviso acima, mas pros modos Grupos/
                      Smart List — via RPC (groupOrSmartListAtRiskIds), não os dados
                      já carregados (que não cobrem leads fora do array `leads`). */}
                  {recipientMode !== 'leads' && selectedLeads.size > 0 && groupOrSmartListAtRiskIds.length > 0 && (
                    <div className="flex items-start gap-2 px-3 py-2 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-800/40 rounded-xl text-xs text-red-700 dark:text-red-400">
                      <Warning size={14} className="mt-0.5 shrink-0" />
                      <span className="flex-1">
                        <strong>{groupOrSmartListAtRiskIds.length}</strong> de {selectedLeads.size} selecionados est{groupOrSmartListAtRiskIds.length > 1 ? 'ão' : 'á'} com
                        {recipientChannel === 'email' ? ' opt-out de e-mail' : ' opt-out, pausados ou sem WhatsApp válido'} — enviar pra eles será bloqueado automaticamente no disparo.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const atRiskSet = new Set(groupOrSmartListAtRiskIds)
                          setSelectedLeads(prev => new Set([...prev].filter(id => !atRiskSet.has(id))))
                        }}
                        className="font-semibold underline whitespace-nowrap flex-shrink-0"
                      >
                        Remover da seleção
                      </button>
                    </div>
                  )}

                  {/* Visibilidade do cooldown anti-ban — avisa ANTES de disparar
                      quando leads selecionados já foram contatados hoje pela
                      mesma instância (qualquer campanha). Nunca mostra
                      contagem de horas — a regra é por dia-calendário. */}
                  {contactedTodayCount > 0 && (
                    <div className="flex items-start gap-2 px-3 py-2 bg-amber-50 dark:bg-amber-950/20 border border-amber-300/70 dark:border-amber-800/50 rounded-xl text-xs text-amber-700 dark:text-amber-400">
                      <Warning size={14} className="mt-0.5 shrink-0" />
                      <span>
                        <strong>{contactedTodayCount}</strong> de {selectedLeads.size} leads selecionados já {contactedTodayCount > 1 ? 'foram' : 'foi'} contatado{contactedTodayCount > 1 ? 's' : ''} hoje via "{selectedInstance ? getWaInstanceDisplayName(selectedInstance) : ''}" —
                        {contactedTodayCount > 1 ? ' serão pulados' : ' será pulado'} automaticamente se você disparar agora. Fica{contactedTodayCount > 1 ? 'm' : ''} disponíve{contactedTodayCount > 1 ? 'is' : 'l'} novamente a partir de amanhã.
                      </span>
                    </div>
                  )}

                  {/* Contador de grupos de WhatsApp selecionados */}
                  {recipientMode === 'whatsapp_groups' && selectedWaGroups.size > 0 && (
                    <div className="flex items-center gap-2 px-3 py-2 bg-brand-blue/5 border border-brand-blue/20 rounded-xl text-sm">
                      <ChatsCircle size={14} className="text-brand-blue" />
                      <span className="font-bold text-brand-blue">
                        {selectedWaGroups.size} grupo{selectedWaGroups.size !== 1 ? 's' : ''} de WhatsApp selecionado{selectedWaGroups.size !== 1 ? 's' : ''}
                      </span>
                    </div>
                  )}

                  {/* Aviso: grupos não têm dados individuais para as variáveis do template */}
                  {recipientMode === 'whatsapp_groups' && selectedWaGroups.size > 0 && usedTemplateVars.length > 0 && (
                    <div className="flex items-start gap-2 px-3 py-2 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/40 rounded-xl text-xs text-amber-700 dark:text-amber-400">
                      <Warning size={14} className="mt-0.5 shrink-0" />
                      <span>
                        Grupos de WhatsApp não têm dados individuais — {usedTemplateVars.map(v => `{${v}}`).join(', ')} será{usedTemplateVars.length > 1 ? 'ão' : ''} enviado{usedTemplateVars.length > 1 ? 's' : ''} literalmente no texto (sem substituição). Edite a mensagem se necessário.
                      </span>
                    </div>
                  )}

                  {/* ── Aba: Leads individuais ── */}
                  {recipientMode === 'leads' && (
                    <>
                      <div className="flex items-center justify-between gap-3 flex-wrap">
                        <p className="text-sm text-muted-foreground">
                          Selecione os leads que receberão esta campanha.
                        </p>
                        <div className="flex items-center gap-3">
                          {displayLeads.some(l => (l.lead_score ?? 0) >= 71 && (recipientChannel === 'email' ? !!l.email : !!l.phone)) && (
                            <button
                              type="button"
                              onClick={() => {
                                const next = new Set(selectedLeads)
                                displayLeads.forEach(l => {
                                  const hasContact = recipientChannel === 'email' ? !!l.email : !!l.phone
                                  if ((l.lead_score ?? 0) >= 71 && hasContact) next.add(l.id)
                                })
                                setSelectedLeads(next)
                              }}
                              className="text-xs font-semibold whitespace-nowrap px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-300/60 dark:border-emerald-800 hover:bg-emerald-200 dark:hover:bg-emerald-900/50 transition-colors"
                              title="Selecionar só os leads com score 71+"
                            >
                              🔥 Só quentes
                            </button>
                          )}
                          {waProvider === 'meta_official' && within24hSetWizard.size > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                const next = new Set(selectedLeads)
                                displayLeads.forEach(l => { if (within24hSetWizard.has(l.id)) next.add(l.id) })
                                setSelectedLeads(next)
                              }}
                              className="text-xs font-semibold whitespace-nowrap px-2 py-0.5 rounded-md bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-400 border border-green-300/60 dark:border-green-800 hover:bg-green-200 dark:hover:bg-green-900/50 transition-colors"
                              title="Selecionar só os leads dentro da janela de 24h"
                            >
                              📨 Só dentro de 24h
                            </button>
                          )}
                          <button type="button" onClick={toggleAll} className="text-xs text-brand-blue hover:underline font-semibold whitespace-nowrap">
                            {(() => {
                              const contactLeads = displayLeads.filter(l => recipientChannel === 'email' ? !!l.email : !!l.phone)
                              return contactLeads.length > 0 && contactLeads.every(l => selectedLeads.has(l.id)) ? 'Desmarcar todos' : 'Selecionar todos'
                            })()}
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row gap-2">
                        <div className="relative flex-1">
                          <Input
                            placeholder="Filtrar por nome..."
                            value={leadSearch}
                            onChange={e => setLeadSearch(e.target.value)}
                            className="pl-9"
                          />
                          <Users size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                        </div>
                        {availableLeadTags.length > 0 && (
                          <CustomSelect
                            value={leadTagFilter}
                            onValueChange={setLeadTagFilter}
                            options={[
                              { value: 'todos', label: 'Todas as tags' },
                              ...availableLeadTags.map(t => ({ value: t, label: t })),
                            ]}
                            className="h-10 w-full sm:w-44"
                          />
                        )}
                      </div>

                      <div className="space-y-1.5 max-h-56 min-h-[120px] overflow-y-auto pr-1">
                        {!leads && (
                          <div className="flex justify-center py-8">
                            <CircleNotch size={22} className="animate-spin text-muted-foreground/40" />
                          </div>
                        )}
                        {leads && displayLeads.length === 0 && (
                          <p className="text-xs text-center text-muted-foreground/70 py-6">
                            Nenhum lead corresponde aos filtros atuais.
                          </p>
                        )}
                        {displayLeads.map(lead => {
                          const contact = recipientChannel === 'email' ? lead.email : lead.phone
                          const hasContact = !!contact
                          const selected = selectedLeads.has(lead.id)
                          return (
                            <div
                              key={lead.id}
                              role="checkbox"
                              aria-checked={selected}
                              onClick={() => hasContact && toggleLead(lead.id)}
                              className={[
                                'flex items-center gap-3 px-3 py-2.5 rounded-xl border transition-all select-none',
                                hasContact ? 'cursor-pointer' : 'cursor-not-allowed',
                                selected
                                  ? 'border-brand-blue bg-brand-blue/5 shadow-sm'
                                  : hasContact
                                    ? 'border-border bg-muted/20 hover:border-brand-blue/40 hover:bg-muted/40'
                                    : 'border-border/50 bg-muted/10 opacity-50',
                              ].join(' ')}
                            >
                              <div className={`w-4 h-4 rounded-md border-2 flex-shrink-0 flex items-center justify-center transition-all ${
                                selected ? 'bg-brand-blue border-brand-blue' : 'border-input bg-background'
                              }`}>
                                {selected && <Check size={10} className="text-white" weight="bold" />}
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <p className="text-sm font-medium truncate">{lead.name}</p>
                                  <LeadScoreBadge score={lead.lead_score} size="sm" />
                                  {waProvider === 'meta_official' && within24hSetWizard.has(lead.id) && (
                                    <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-400 font-medium flex-shrink-0">
                                      dentro de 24h
                                    </span>
                                  )}
                                </div>
                                <p className={`text-xs truncate ${hasContact ? 'text-muted-foreground' : 'text-muted-foreground/60'}`}>
                                  {contact ?? `sem ${recipientChannel === 'email' ? 'email' : 'telefone'}`}
                                </p>
                                {/* Sinais compartilhados (Fase 2.0) — é aqui que mandar
                                    campanha pra quem pediu pra parar ou tem WhatsApp
                                    inválido causa dano de verdade. Só visibilidade por
                                    ora; bloqueio automático fica pra Fase 7.2/8.6. */}
                                <LeadQualitySignals lead={lead} />
                              </div>
                              {lead.city && (
                                <span className="text-[10px] text-muted-foreground/70 flex-shrink-0 bg-muted/60 px-1.5 py-0.5 rounded-md">{lead.city}</span>
                              )}
                            </div>
                          )
                        })}
                        {leads?.length === 0 && (
                          <div className="text-center py-10 text-sm text-muted-foreground">
                            <Users size={28} className="mx-auto mb-2 opacity-25" />
                            Nenhum lead encontrado
                          </div>
                        )}
                      </div>
                    </>
                  )}

                  {/* ── Aba: Por grupo ── */}
                  {/* ── Aba: Smart List ── */}
                  {recipientMode === 'smart_list' && (
                    <>
                      <p className="text-sm text-muted-foreground">
                        Selecione uma smart list. Os leads que correspondem aos filtros agora serão adicionados como destinatários.
                      </p>

                      {!smartLists && (
                        <div className="text-center py-8"><CircleNotch size={22} className="mx-auto animate-spin text-muted-foreground/40" /></div>
                      )}
                      {smartLists?.length === 0 && (
                        <div className="text-center py-8 text-sm text-muted-foreground">
                          <FunnelSimple size={28} className="mx-auto mb-2 opacity-25" />
                          <p>Nenhuma smart list criada ainda.</p>
                          <p className="text-xs mt-1">Crie em <span className="font-semibold">Smart Lists</span> no menu lateral.</p>
                        </div>
                      )}
                      <div className="space-y-2">
                        {smartLists?.map(sl => (
                          <button
                            key={sl.id}
                            type="button"
                            onClick={async () => {
                              setSmartListId(sl.id)
                              // Tarefa 14: guarda os FILTROS (não só os leads resolvidos
                              // agora), pra uma recorrência conseguir persistir
                              // audience_filters e re-resolver a smart list a cada disparo.
                              setSelectedSmartListFilters(sl.filters)
                              setSmartListLoading(true)
                              try {
                                const { resolveSmartList } = await import('@/features/smart-lists/SmartLists')
                                const ids = await resolveSmartList(org!.id, sl.filters)
                                // Filtra apenas leads que têm o contato necessário para o canal.
                                // `leads` (aba "Leads") é limitado a 500 registros — um id fora
                                // desse recorte antes entrava incondicionalmente ("fora dos 500:
                                // inclui"), driblando o filtro. Busca o contato direto pra quem
                                // não está no mapa carregado.
                                const leadsById = new Map((leads ?? []).map(l => [l.id, l]))
                                const col = recipientChannel === 'email' ? 'email' : 'phone'
                                const missingIds = ids.filter(id => !leadsById.has(id))
                                let extraContactById = new Map<string, { email: string | null; phone: string | null }>()
                                if (missingIds.length > 0) {
                                  const { data } = await supabase.from('leads').select('id, email, phone').in('id', missingIds)
                                  extraContactById = new Map((data ?? []).map(l => [l.id, l]))
                                }
                                const filtered = ids.filter(id => {
                                  const lead = leadsById.get(id) ?? extraContactById.get(id)
                                  return !!lead?.[col]
                                })
                                setSelectedLeads(new Set(filtered))
                              } catch {
                                // Fase 9 da auditoria: erro engolido em silêncio deixava
                                // "0 leads selecionados" indistinguível de uma Smart List
                                // vazia de verdade.
                                setError('Não foi possível carregar os leads desta Smart List. Tente novamente.')
                              } finally {
                                setSmartListLoading(false)
                              }
                            }}
                            className={[
                              'w-full flex items-center gap-3 p-3 rounded-xl border text-left transition-all',
                              smartListId === sl.id
                                ? 'border-brand-blue bg-brand-blue/5 shadow-sm'
                                : 'border-border hover:border-brand-blue/30 hover:bg-muted/30',
                            ].join(' ')}
                          >
                            <div className="w-2.5 h-2.5 rounded-full flex-shrink-0 mt-0.5" style={{ background: sl.color }} />
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-semibold">{sl.name}</p>
                              {smartListId === sl.id && (
                                <p className="text-xs text-brand-blue font-medium">
                                  {smartListLoading ? 'Carregando…' : `${selectedLeads.size} lead${selectedLeads.size !== 1 ? 's' : ''} selecionado${selectedLeads.size !== 1 ? 's' : ''}`}
                                </p>
                              )}
                            </div>
                            <FunnelSimple size={14} className="text-muted-foreground flex-shrink-0" />
                          </button>
                        ))}
                      </div>
                    </>
                  )}

                  {recipientMode === 'groups' && (
                    <>
                      <p className="text-sm text-muted-foreground">
                        Selecione um ou mais grupos. Todos os leads do grupo serão incluídos como destinatários.
                      </p>

                      <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                        {!leadGroups && (
                          <div className="text-center py-8">
                            <CircleNotch size={22} className="mx-auto animate-spin text-muted-foreground/40" />
                          </div>
                        )}
                        {leadGroups?.length === 0 && (
                          <div className="text-center py-10 text-sm text-muted-foreground">
                            <UsersThree size={28} className="mx-auto mb-2 opacity-25" />
                            <p>Nenhum grupo criado ainda.</p>
                            <p className="text-xs mt-1">Crie grupos em <span className="font-semibold">Grupos de Leads</span>.</p>
                          </div>
                        )}
                        {leadGroups?.map(group => {
                          const selected = selectedGroups.has(group.id)
                          const count = group.lead_group_members.length
                          return (
                            <button
                              key={group.id}
                              type="button"
                              disabled={count === 0}
                              onClick={() => toggleGroup(group)}
                              className={[
                                'w-full flex items-center gap-3 p-3 rounded-xl border text-left transition-all',
                                selected
                                  ? 'border-brand-blue bg-brand-blue/5 shadow-sm'
                                  : count > 0
                                    ? 'border-border hover:border-brand-blue/30 hover:bg-muted/30'
                                    : 'border-border opacity-40 cursor-not-allowed',
                              ].join(' ')}
                            >
                              <div className={`w-4 h-4 rounded-md border-2 flex-shrink-0 flex items-center justify-center transition-all ${
                                selected ? 'bg-brand-blue border-brand-blue' : 'border-input'
                              }`}>
                                {selected && <Check size={10} className="text-white" weight="bold" />}
                              </div>
                              <div
                                className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0"
                                style={{ background: `${group.color}20`, border: `1px solid ${group.color}40` }}
                              >
                                <UsersThree size={16} style={{ color: group.color }} />
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-semibold truncate">{group.name}</p>
                                <p className="text-xs text-muted-foreground">
                                  {count === 0 ? 'Grupo vazio' : `${count} lead${count !== 1 ? 's' : ''}`}
                                </p>
                              </div>
                              <div
                                className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                                style={{ background: group.color }}
                              />
                            </button>
                          )
                        })}
                      </div>
                    </>
                  )}

                  {/* ── Aba: Grupos WhatsApp ── */}
                  {recipientMode === 'whatsapp_groups' && (
                    <>
                      <p className="text-sm text-muted-foreground">
                        Selecione um ou mais grupos de WhatsApp. A mensagem será enviada uma vez para cada grupo.
                      </p>

                      {!groupsInstanceId && (
                        <div className="text-center py-10 text-sm text-muted-foreground">
                          <ChatsCircle size={28} className="mx-auto mb-2 opacity-25" />
                          {isSequence
                            ? 'Configure a instância WhatsApp de pelo menos um passo na etapa anterior.'
                            : 'Selecione uma instância WhatsApp na etapa anterior.'}
                        </div>
                      )}

                      {groupsInstanceId && (
                        <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                          {!waGroups && (
                            <div className="text-center py-8">
                              <CircleNotch size={22} className="mx-auto animate-spin text-muted-foreground/40" />
                            </div>
                          )}
                          {waGroups?.length === 0 && (
                            <div className="text-center py-10 text-sm text-muted-foreground">
                              <ChatsCircle size={28} className="mx-auto mb-2 opacity-25" />
                              <p>Nenhum grupo sincronizado ainda.</p>
                              <p className="text-xs mt-1">Vá em <span className="font-semibold">Grupos WhatsApp</span> no menu para sincronizar.</p>
                            </div>
                          )}
                          {waGroups?.map(group => {
                            const selected = selectedWaGroups.has(group.id)
                            return (
                              <button
                                key={group.id}
                                type="button"
                                onClick={() => toggleWaGroup(group)}
                                className={[
                                  'w-full flex items-center gap-3 p-3 rounded-xl border text-left transition-all',
                                  selected
                                    ? 'border-brand-blue bg-brand-blue/5 shadow-sm'
                                    : 'border-border hover:border-brand-blue/30 hover:bg-muted/30',
                                ].join(' ')}
                              >
                                <div className={`w-4 h-4 rounded-md border-2 flex-shrink-0 flex items-center justify-center transition-all ${
                                  selected ? 'bg-brand-blue border-brand-blue' : 'border-input'
                                }`}>
                                  {selected && <Check size={10} className="text-white" weight="bold" />}
                                </div>
                                {group.picture_url ? (
                                  <img
                                    src={group.picture_url}
                                    alt={group.name}
                                    loading="lazy"
                                    className="w-9 h-9 rounded-xl object-cover flex-shrink-0 border border-border"
                                  />
                                ) : (
                                  <div className="w-9 h-9 rounded-xl bg-brand-blue/10 border border-brand-blue/20 flex items-center justify-center flex-shrink-0">
                                    <ChatsCircle size={16} className="text-brand-blue" />
                                  </div>
                                )}
                                <div className="flex-1 min-w-0">
                                  <p className="text-sm font-semibold truncate">{group.name}</p>
                                  {group.participant_count != null && (
                                    <p className="text-xs text-muted-foreground">
                                      {group.participant_count} participante{group.participant_count !== 1 ? 's' : ''}
                                      {/* Achado 15.9: participant_count/admins vêm do último sync e podem
                                          estar defasados — sinaliza quando passou de 48h desde o
                                          last_synced_at, momento em que a decisão de enviar é tomada. */}
                                      {Date.now() - new Date(group.last_synced_at).getTime() > 48 * 3_600_000 && (
                                        <span className="text-amber-600 dark:text-amber-400"> · dados desatualizados</span>
                                      )}
                                    </p>
                                  )}
                                </div>
                                {group.is_announce && (() => {
                                  // Fase 9 da auditoria: o badge só informava que o grupo é
                                  // "somente admins" (announce), sem checar se o NÚMERO
                                  // CONECTADO de fato é admin desse grupo — sincronizamos
                                  // group.admins via Evolution API, então dá pra comparar.
                                  // Sem isso, o usuário só descobre que o envio vai falhar
                                  // depois de disparar a campanha.
                                  const connectedPhone = whatsappInstances?.find(i => i.id === groupsInstanceId)?.phone_number
                                  const isConnectedAdmin = connectedPhone
                                    ? group.admins.some(a => a.jid.split('@')[0] === connectedPhone)
                                    : null
                                  return isConnectedAdmin === false ? (
                                    <span
                                      title="O número conectado não é admin deste grupo — o envio vai falhar"
                                      className="inline-flex items-center gap-1 self-start text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-full bg-destructive/10 text-destructive flex-shrink-0"
                                    >
                                      <MegaphoneSimple size={11} weight="fill" /> Você não é admin
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 self-start text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 flex-shrink-0">
                                      <MegaphoneSimple size={11} weight="fill" /> Somente admins
                                    </span>
                                  )
                                })()}
                              </button>
                            )
                          })}
                        </div>
                      )}

                      {groupsInstanceId && (
                        <div className="flex items-center justify-between py-2 border-t">
                          <div className="flex items-center gap-2">
                            <At size={13} className="text-brand-blue" />
                            <div>
                              <p className="text-xs font-semibold">Marcar @all (mencionar todos)</p>
                              <p className="text-[10px] text-muted-foreground">Notifica todos os participantes de cada grupo selecionado, igual ao @all do WhatsApp</p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setMentionAllGroups(v => !v)}
                            className={`w-10 h-5.5 rounded-full transition-all flex items-center px-0.5 ${mentionAllGroups ? 'bg-brand-blue' : 'bg-muted-foreground/20'}`}
                            style={{ height: 22 }}
                          >
                            <div className={`w-4 h-4 rounded-full bg-background shadow-sm transition-transform ${mentionAllGroups ? 'translate-x-4' : 'translate-x-0'}`} />
                          </button>
                        </div>
                      )}
                    </>
                  )}

                  {/* Validação de números WhatsApp — apenas para campanhas WhatsApp simples (sequências não têm instância no nível da campanha) */}
                  {channel === 'whatsapp' && !isSequence && selectedLeads.size > 0 && (
                    <CampaignContactHealth
                      leadIds={[...selectedLeads]}
                      instanceId={_selectedInstanceId || null}
                      orgId={org?.id ?? ''}
                    />
                  )}

                  {/* Estimativa de duração do disparo — Fase 1.4 do plano Anti-ban v3:
                      antes tinha janela fixa de 600min (08h-18h) no cálculo mas o texto
                      exibido dizia "08h-20h" (divergência real), e ignorava o dailyLimit/
                      workHours que o usuário acabou de configurar nesta mesma tela. Agora
                      usa os valores reais configurados. */}
                  {channel === 'whatsapp' && !isSequence && selectedLeads.size > 0 && (() => {
                    const baseMin: Record<SendSpeed, number> = {
                      muito_lento: 30,
                      lento: 20,
                      medio: 10,
                      rapido: 3,
                    }
                    const perMsgMin = baseMin[sendSpeed] ?? 10
                    const parseHM = (hm: string): number => {
                      const [h, m] = hm.split(':').map(Number)
                      return h * 60 + (m || 0)
                    }
                    const dailyWindowMin = workHoursEnabled
                      ? Math.max(1, parseHM(workHoursEnd) - parseHM(workHoursStart))
                      : 24 * 60
                    const capacityPerDay = Math.max(1, Math.floor(dailyWindowMin / perMsgMin))
                    const msgsPerDay = dailyLimitEnabled ? Math.min(dailyLimit, capacityPerDay) : capacityPerDay
                    const speedLabel: Record<SendSpeed, string> = {
                      muito_lento: 'Muito lento',
                      lento: 'Lento',
                      medio: 'Médio',
                      rapido: 'Rápido',
                    }
                    let label: string
                    let suffix = ''
                    if (selectedLeads.size <= msgsPerDay) {
                      const totalMin = selectedLeads.size * perMsgMin
                      const h = Math.floor(totalMin / 60)
                      const m = totalMin % 60
                      label = h > 0 ? `${h}h${m > 0 ? ` ${m}min` : ''}` : `${m}min`
                    } else {
                      const days = Math.ceil(selectedLeads.size / msgsPerDay)
                      label = `${days} dia${days !== 1 ? 's úteis' : ' útil'}`
                      const windowText = workHoursEnabled ? `janela ${workHoursStart}-${workHoursEnd}` : 'sem janela de horário'
                      const limitText = dailyLimitEnabled ? `, limite ${dailyLimit}/dia` : ''
                      suffix = ` (${windowText}${limitText})`
                    }
                    return (
                      <p className="text-[10px] text-muted-foreground mt-1 flex items-center gap-1">
                        <span className="text-muted-foreground/60">⏱</span>
                        Estimativa de envio: <strong className="text-foreground">~{label}</strong> para {selectedLeads.size} contatos na velocidade <strong className="text-foreground">{speedLabel[sendSpeed]}</strong>{suffix}
                      </p>
                    )
                  })()}

                  {/* Kill-switch (Bloco E) -- bloqueia a CRIAÇÃO (ver
                      blockedByOfficialKillSwitch no botão final), este aviso
                      só explica o motivo no passo de revisão. */}
                  {blockedByOfficialKillSwitch && (
                    <div className="rounded-xl border-2 border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5 mt-2 flex items-start gap-2">
                      <ShieldWarning size={16} weight="fill" className="text-red-600 flex-shrink-0 mt-0.5" />
                      <p className="text-xs text-red-700 dark:text-red-400 leading-snug">
                        <strong className="text-red-800 dark:text-red-300">Canal oficial bloqueado administrativamente</strong>
                        {org?.official_whatsapp_blocked_reason ? ` (motivo: ${org.official_whatsapp_blocked_reason})` : ''} — não é possível criar esta campanha enquanto o bloqueio estiver ativo. Escolha outra conexão ou contate o suporte.
                      </p>
                    </div>
                  )}

                  {/* Aviso de custo estimado — API oficial da Meta. Extraído
                      pro componente MetaCostEstimate (Bloco 6b-3, Task 2):
                      agora considera message_mode (metaMessageState.mode) e
                      janela de 24h (within24hSetWizard) via
                      computeMetaCostEstimate, em vez de cobrar por TODOS os
                      destinatários sempre que há template vinculado -- modo
                      'combined' só cobra quem fica FORA da janela, modo
                      'free' nunca cobra, e categorias UTILITY/AUTHENTICATION
                      só cobram fora da janela mesmo em modo 'template'. */}
                  {usesMetaOfficialInstance && selectedLeads.size > 0 && (
                    <MetaCostEstimate
                      mode={metaMessageState.mode}
                      template={chosenTemplate ?? null}
                      recipientCount={selectedLeads.size}
                      outsideWindowCount={selectedLeads.size - [...selectedLeads].filter(id => within24hSetWizard.has(id)).length}
                      priceUsd={chosenTemplate ? resolvePrice(chosenTemplate.category, conversationPrices ?? []) : null}
                    />
                  )}
                </>
              )}

              {/* ── Step 3: Agendamento ── */}
              {step === 3 && (
                <>
                  <p className="text-sm text-muted-foreground">
                    Escolha enviar imediatamente ou agendar para uma data futura.
                  </p>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    <button
                      type="button"
                      onClick={() => setSendMode('now')}
                      className={[
                        'p-5 rounded-2xl border-2 text-left flex flex-col gap-3 transition-all relative',
                        sendMode === 'now'
                          ? 'border-brand-blue bg-brand-blue/5 shadow-lg shadow-brand-blue/10'
                          : 'border-border hover:border-muted-foreground/30 hover:bg-muted/20',
                      ].join(' ')}
                    >
                      {sendMode === 'now' && (
                        <div className="absolute top-3 right-3 w-5 h-5 rounded-full bg-brand-blue flex items-center justify-center">
                          <Check size={11} className="text-white" weight="bold" />
                        </div>
                      )}
                      <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${sendMode === 'now' ? 'bg-brand-blue' : 'bg-muted'}`}>
                        <PaperPlaneTilt size={20} className={sendMode === 'now' ? 'text-white' : 'text-muted-foreground'} weight="fill" />
                      </div>
                      <div>
                        <p className="font-bold text-sm">Enviar agora</p>
                        <p className="text-xs text-muted-foreground mt-0.5">Disparo imediato após criar</p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSendMode('once')}
                      className={[
                        'p-5 rounded-2xl border-2 text-left flex flex-col gap-3 transition-all relative',
                        sendMode === 'once'
                          ? 'border-brand-cyan bg-brand-cyan/5 shadow-lg shadow-brand-cyan/10'
                          : 'border-border hover:border-muted-foreground/30 hover:bg-muted/20',
                      ].join(' ')}
                    >
                      {sendMode === 'once' && (
                        <div className="absolute top-3 right-3 w-5 h-5 rounded-full bg-brand-cyan flex items-center justify-center">
                          <Check size={11} className="text-white" weight="bold" />
                        </div>
                      )}
                      <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${sendMode === 'once' ? 'bg-brand-cyan' : 'bg-muted'}`}>
                        <Clock size={20} className={sendMode === 'once' ? 'text-white' : 'text-muted-foreground'} weight="fill" />
                      </div>
                      <div>
                        <p className="font-bold text-sm">Agendar</p>
                        <p className="text-xs text-muted-foreground mt-0.5">Escolher data e hora</p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSendMode('recurring')}
                      disabled={scheduleLimitReached}
                      className={[
                        'p-5 rounded-2xl border-2 text-left flex flex-col gap-3 transition-all relative',
                        sendMode === 'recurring'
                          ? 'border-violet-500 bg-violet-500/5 shadow-lg shadow-violet-500/10'
                          : scheduleLimitReached
                            ? 'border-border opacity-50 cursor-not-allowed'
                            : 'border-border hover:border-muted-foreground/30 hover:bg-muted/20',
                      ].join(' ')}
                    >
                      {sendMode === 'recurring' && (
                        <div className="absolute top-3 right-3 w-5 h-5 rounded-full bg-violet-500 flex items-center justify-center">
                          <Check size={11} className="text-white" weight="bold" />
                        </div>
                      )}
                      <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${sendMode === 'recurring' ? 'bg-violet-500' : 'bg-muted'}`}>
                        <Repeat size={20} className={sendMode === 'recurring' ? 'text-white' : 'text-muted-foreground'} weight="fill" />
                      </div>
                      <div>
                        <p className="font-bold text-sm">Repetir</p>
                        <p className="text-xs text-muted-foreground mt-0.5">Disparo automático recorrente</p>
                      </div>
                    </button>
                  </div>

                  {scheduleLimitReached && (
                    <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
                      Limite de {campaignSchedulesLimit} recorrências atingido para o seu plano.{' '}
                      {isAdmin ? 'Faça upgrade em Planos pra criar mais.' : 'Peça ao administrador pra fazer upgrade.'}
                    </p>
                  )}

                  {scheduleMode && (
                    <div className="space-y-2 mt-1">
                      <Label>Data e hora do envio</Label>
                      <CustomCalendar
                        value={scheduledAt}
                        onChange={setScheduledAt}
                        withTime
                        minDate={new Date()}
                        placeholder="Selecionar data e horário..."
                      />
                      {isRecurring && scheduledAt && (
                        <>
                          <RecurrenceEditor
                            anchor={new Date(scheduledAt)}
                            value={recurrenceRule}
                            onChange={setRecurrenceRule}
                            endsAt={recurrenceEndsAt}
                            onEndsAtChange={setRecurrenceEndsAt}
                            maxOccurrences={recurrenceMaxOccurrences}
                            onMaxOccurrencesChange={setRecurrenceMaxOccurrences}
                          />
                          <RecurrenceQuotaForecast
                            rule={recurrenceRule}
                            channel={channel}
                            whatsappCampaignsRemaining={whatsappCampaignsRemaining}
                            effectiveWhatsappCampaignLimit={effectiveWhatsappCampaignLimit}
                          />
                        </>
                      )}
                      {scheduledAt && (
                        <div className="flex items-start gap-2 p-3 bg-brand-cyan/5 border border-brand-cyan/20 rounded-xl">
                          <CalendarBlank size={14} className="text-brand-cyan flex-shrink-0 mt-0.5" />
                          <p className="text-xs text-muted-foreground">
                            Use <code className="font-mono text-brand-blue bg-brand-blue/10 px-1 py-0.5 rounded">{'{data}'}</code> e{' '}
                            <code className="font-mono text-brand-blue bg-brand-blue/10 px-1 py-0.5 rounded">{'{hora}'}</code> na mensagem
                            para inserir a data e hora automaticamente no momento do envio.
                          </p>
                        </div>
                      )}
                      {scheduleMode && !scheduledAt && (
                        <p className="text-xs text-amber-600">Selecione a data e horário para agendar o envio.</p>
                      )}
                      {scheduleConflict && (
                        <div className="flex items-start gap-2 p-3 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/40 rounded-xl">
                          <Warning size={14} className="text-amber-600 flex-shrink-0 mt-0.5" />
                          <p className="text-xs text-amber-700 dark:text-amber-400">
                            Já existe "<strong>{scheduleConflict.name}</strong>" agendada pra {' '}
                            {new Date(scheduleConflict.scheduled_at).toLocaleString('pt-BR')} nesta mesma {channel === 'whatsapp' ? 'instância' : 'conta de e-mail'}.
                            Isso não impede o envio — as duas vão competir pela mesma cota diária.
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ── Configurações de envio (Email) ── */}
                  {channel === 'email' && (
                    <div className="mt-2 rounded-2xl border overflow-hidden">
                      <div className="flex items-center gap-2 px-4 py-3 bg-blue-50 dark:bg-blue-950/20 border-b border-blue-100 dark:border-blue-900/30">
                        <Prohibit size={14} className="text-brand-blue" weight="fill" />
                        <p className="text-xs font-bold text-brand-blue dark:text-blue-400">Configurações de envio</p>
                        <span className="ml-auto text-[10px] text-brand-blue/70 font-medium">Controle de ritmo</span>
                      </div>
                      <div className="p-4 space-y-4">

                        {/* Limite diário */}
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <Prohibit size={13} className="text-brand-cyan" />
                            <div>
                              <p className="text-xs font-semibold">Limite diário</p>
                              <p className="text-[10px] text-muted-foreground">Máx. de e-mails por dia — retoma automaticamente no dia seguinte</p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {dailyLimitEnabled && (
                              <input
                                type="number"
                                min={1}
                                max={9999}
                                value={dailyLimit}
                                onChange={e => setDailyLimit(Math.max(1, Number(e.target.value)))}
                                className="w-20 text-right border border-input rounded-lg px-2 py-1 text-xs bg-background focus:outline-none focus:ring-1 focus:ring-brand-blue/30"
                              />
                            )}
                            <button
                              type="button"
                              onClick={() => setDailyLimitEnabled(v => !v)}
                              className={`w-10 rounded-full transition-all flex items-center px-0.5 ${dailyLimitEnabled ? 'bg-brand-cyan' : 'bg-muted-foreground/20'}`}
                              style={{ height: 22 }}
                            >
                              <div className={`w-4 h-4 rounded-full bg-background shadow-sm transition-transform ${dailyLimitEnabled ? 'translate-x-4' : 'translate-x-0'}`} />
                            </button>
                          </div>
                        </div>

                        {/* Horário de funcionamento */}
                        <div className="flex items-start justify-between py-2 border-t gap-3">
                          <div className="flex items-center gap-2">
                            <SunHorizon size={13} className="text-amber-500" />
                            <div>
                              <p className="text-xs font-semibold">Horário de funcionamento</p>
                              <p className="text-[10px] text-muted-foreground">Enviar apenas no intervalo definido</p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {workHoursEnabled && (
                              <div className="flex items-center gap-1">
                                <input
                                  type="time"
                                  value={workHoursStart}
                                  onChange={e => setWorkHoursStart(e.target.value)}
                                  className="border border-input rounded-lg px-1.5 py-1 text-xs bg-background focus:outline-none focus:ring-1 focus:ring-brand-blue/30 w-20"
                                />
                                <span className="text-[10px] text-muted-foreground">às</span>
                                <input
                                  type="time"
                                  value={workHoursEnd}
                                  onChange={e => setWorkHoursEnd(e.target.value)}
                                  className="border border-input rounded-lg px-1.5 py-1 text-xs bg-background focus:outline-none focus:ring-1 focus:ring-brand-blue/30 w-20"
                                />
                              </div>
                            )}
                            <button
                              type="button"
                              onClick={() => setWorkHoursEnabled(v => !v)}
                              className={`w-10 rounded-full transition-all flex items-center px-0.5 ${workHoursEnabled ? 'bg-amber-500' : 'bg-muted-foreground/20'}`}
                              style={{ height: 22 }}
                            >
                              <div className={`w-4 h-4 rounded-full bg-background shadow-sm transition-transform ${workHoursEnabled ? 'translate-x-4' : 'translate-x-0'}`} />
                            </button>
                          </div>
                        </div>

                        {/* Encerramento automático */}
                        <div className="flex items-start justify-between py-2 border-t gap-3">
                          <div className="flex items-center gap-2">
                            <Clock size={13} className="text-muted-foreground" />
                            <div>
                              <p className="text-xs font-semibold">Encerramento automático</p>
                              <p className="text-[10px] text-muted-foreground">Parar campanha numa data/hora</p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {endAtEnabled && (
                              <CustomCalendar
                                value={endAt}
                                onChange={setEndAt}
                                withTime
                                minDate={new Date()}
                                placeholder="Selecionar data e hora..."
                                className="w-56"
                              />
                            )}
                            <button
                              type="button"
                              onClick={() => setEndAtEnabled(v => !v)}
                              className={`w-10 rounded-full transition-all flex items-center px-0.5 ${endAtEnabled ? 'bg-foreground' : 'bg-muted-foreground/20'}`}
                              style={{ height: 22 }}
                            >
                              <div className={`w-4 h-4 rounded-full bg-background shadow-sm transition-transform ${endAtEnabled ? 'translate-x-4' : 'translate-x-0'}`} />
                            </button>
                          </div>
                        </div>

                      </div>
                    </div>
                  )}

                  {/* ── Configurações anti-ban (WhatsApp only) ── */}
                  {channel === 'whatsapp' && (
                    <div className="mt-2 rounded-2xl border overflow-hidden">
                      <div className="flex items-center gap-2 px-4 py-3 bg-green-50 dark:bg-green-950/20 border-b border-green-100 dark:border-green-900/30">
                        <Gauge size={14} className="text-green-600" weight="fill" />
                        <p className="text-xs font-bold text-green-700 dark:text-green-400">Configurações anti-ban</p>
                        <button
                          type="button"
                          onClick={() => {
                            // Aplica a configuração mais conservadora para reduzir risco de ban
                            setSendSpeed('muito_lento')
                            setRandomInterval(true)
                            setDailyLimitEnabled(true)
                            setDailyLimit(warmup?.isWarmup ? warmup.maxPerDay : 50)
                            setWorkHoursEnabled(true)
                            setWorkHoursStart('08:00')
                            setWorkHoursEnd('18:00')
                            setSendOptOutFooter(true)
                            // Feedback visual temporário
                            setAntiBanApplied(true)
                            setTimeout(() => setAntiBanApplied(false), 2500)
                          }}
                          className={`ml-auto flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all ${
                            antiBanApplied
                              ? 'bg-green-500 text-white'
                              : 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-400 hover:bg-green-200 dark:hover:bg-green-800/60 border border-green-200 dark:border-green-800'
                          }`}
                        >
                          {antiBanApplied
                            ? <><Check size={9} weight="bold" /> Aplicado!</>
                            : <><ShieldCheck size={10} weight="fill" /> Aplicar recomendação</>
                          }
                        </button>
                      </div>
                      <div className="p-4 space-y-4">

                        {/* Instância oficial da Meta — sem aquecimento, mas com teto do tier (Fase 2, Bloco 3) */}
                        {selectedInstance?.provider === 'meta_official' && (
                          <div className="rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 px-3 py-2.5">
                            <p className="text-[11px] font-bold text-blue-700 dark:text-blue-400">
                              Canal oficial da Meta — sem aquecimento manual
                            </p>
                            <p className="text-[10px] text-blue-600 dark:text-blue-500 mt-0.5">
                              A API oficial não precisa de aquecimento gradual: o limite de conversas iniciadas por dia é definido pela própria Meta
                              {selectedInstance.messaging_limit_tier ? ` (atualmente: ${formatMessagingLimitTier(selectedInstance.messaging_limit_tier)})` : ''}.
                              Mensagens fora da janela de 24h exigem um template aprovado e têm custo por mensagem.
                            </p>
                          </div>
                        )}

                        {/* Modo Livre — nunca deve dar pra esquecer que está ligado (Fase 8.5 do plano) */}
                        {selectedInstance?.risk_profile === 'livre' && (
                          <div className="rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 px-3 py-2.5">
                            <p className="text-[11px] font-bold text-red-700 dark:text-red-400">
                              Modo Livre ativo — sem limites automáticos de aquecimento, velocidade ou pausas
                            </p>
                            <p className="text-[10px] text-red-600 dark:text-red-500 mt-0.5">
                              As proteções deste número estão desligadas por escolha sua. O risco de banimento é integralmente seu.
                            </p>
                          </div>
                        )}

                        {/* Warmup banner — exibido quando a instância está em aquecimento */}
                        {warmup?.isWarmup && (
                          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 overflow-hidden">
                            <div className="flex items-center gap-2 px-3 py-2 bg-amber-100 dark:bg-amber-900/40 border-b border-amber-200 dark:border-amber-800">
                              <Clock size={12} className="text-amber-600 flex-shrink-0" />
                              <p className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
                                Número em aquecimento — Dia {warmup.dayNumber} de 10
                              </p>
                              <span className="ml-auto text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                                Máx. {warmup.maxPerDay} msgs/dia
                              </span>
                            </div>
                            <div className="p-3 space-y-2">
                              <p className="text-[10px] text-amber-700 dark:text-amber-400 leading-relaxed">
                                Velocidade e limite diário aumentam gradualmente para proteger o número do banimento.
                              </p>
                              <div className="space-y-0.5">
                                {([
                                  { label: 'Dia 1',      limit: 15,  speed: 'lento',  range: [1, 1]   },
                                  { label: 'Dia 2',      limit: 25,  speed: 'lento',  range: [2, 2]   },
                                  { label: 'Dias 3–4',   limit: 50,  speed: 'lento',  range: [3, 4]   },
                                  { label: 'Dias 5–6',   limit: 80,  speed: 'médio',  range: [5, 6]   },
                                  { label: 'Dias 7–8',   limit: 150, speed: 'médio',  range: [7, 8]   },
                                  { label: 'Dias 9–10',  limit: 250, speed: 'rápido', range: [9, 10]  },
                                ] as const).map(row => {
                                  const isActive = warmup.dayNumber >= row.range[0] && warmup.dayNumber <= row.range[1]
                                  return (
                                    <div
                                      key={row.label}
                                      className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[10px] ${
                                        isActive
                                          ? 'bg-amber-200 dark:bg-amber-700/60 font-semibold'
                                          : 'bg-amber-100/50 dark:bg-amber-900/20'
                                      }`}
                                    >
                                      <span className={isActive ? 'text-amber-900 dark:text-amber-100' : 'text-amber-600/60 dark:text-amber-500/50'}>
                                        {row.label}
                                      </span>
                                      <div className="flex items-center gap-2">
                                        <span className={`font-mono ${isActive ? 'text-amber-900 dark:text-amber-100' : 'text-amber-600/60 dark:text-amber-500/50'}`}>
                                          {row.limit}/dia
                                        </span>
                                        <span className={`px-1.5 py-0.5 rounded-md ${
                                          isActive
                                            ? 'bg-amber-300 dark:bg-amber-600 text-amber-900 dark:text-white'
                                            : 'bg-amber-100 dark:bg-amber-900/30 text-amber-500/60 dark:text-amber-600/40'
                                        }`}>
                                          {row.speed}
                                        </span>
                                      </div>
                                    </div>
                                  )
                                })}
                              </div>
                              <p className="text-[10px] text-amber-600/70 dark:text-amber-500/60">
                                Dia 11+: número maduro · até {MATURE_DAILY_CAP.toLocaleString('pt-BR')}/dia
                              </p>
                            </div>
                          </div>
                        )}

                        {/* Velocidade de envio */}
                        <div>
                          <p className="text-xs font-semibold mb-2 flex items-center gap-1.5">
                            <Lightning size={12} className="text-amber-500" />
                            Velocidade de envio
                            {warmup?.isWarmup && (
                              <span className="ml-1 text-[10px] text-amber-600 dark:text-amber-400 font-normal">(limitado pelo aquecimento)</span>
                            )}
                          </p>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            {([
                              { key: 'muito_lento' as SendSpeed, label: 'Muito lento', desc: '~30 min/msg', color: 'text-blue-600', bg: 'bg-blue-50 dark:bg-blue-950/30', border: 'border-blue-300 dark:border-blue-800' },
                              { key: 'lento' as SendSpeed, label: 'Lento', desc: '~20 min/msg', color: 'text-green-600', bg: 'bg-green-50 dark:bg-green-950/30', border: 'border-green-300 dark:border-green-800' },
                              { key: 'medio' as SendSpeed, label: 'Médio', desc: '~10 min/msg', color: 'text-amber-600', bg: 'bg-amber-50 dark:bg-amber-950/30', border: 'border-amber-300 dark:border-amber-800' },
                              { key: 'rapido' as SendSpeed, label: 'Rápido', desc: '~4 min/msg', color: 'text-red-600', bg: 'bg-red-50 dark:bg-red-950/30', border: 'border-red-300 dark:border-red-800' },
                            ] as const).map(({ key, label, desc, color, bg, border }) => {
                              const speedOrder: SendSpeed[] = ['muito_lento', 'lento', 'medio', 'rapido']
                              const blocked = !!(warmup?.isWarmup && speedOrder.indexOf(key) > speedOrder.indexOf(warmup.maxSpeed as SendSpeed))
                              return (
                                <button
                                  key={key}
                                  type="button"
                                  disabled={blocked}
                                  onClick={() => setSendSpeed(key)}
                                  className={`relative flex flex-col items-center gap-1 pt-4 pb-3 px-2 rounded-xl border-2 text-center transition-all ${
                                    blocked
                                      ? 'border-border opacity-30 cursor-not-allowed'
                                      : sendSpeed === key
                                        ? `${border} ${bg} shadow-sm`
                                        : 'border-border hover:border-muted-foreground/30'
                                  }`}
                                >
                                  {sendSpeed === key && !blocked && (
                                    <div className="absolute top-1.5 right-1.5 w-3.5 h-3.5 rounded-full bg-foreground flex items-center justify-center">
                                      <Check size={8} className="text-background" weight="bold" />
                                    </div>
                                  )}
                                  {blocked && (
                                    <div className="absolute top-1.5 right-1.5">
                                      <Prohibit size={11} className="text-muted-foreground/40" />
                                    </div>
                                  )}
                                  <p className={`text-xs font-bold ${!blocked && sendSpeed === key ? color : 'text-foreground'}`}>{label}</p>
                                  <p className="text-[10px] text-muted-foreground">{desc}</p>
                                </button>
                              )
                            })}
                          </div>
                          {sendSpeed === 'rapido' && !warmup?.isWarmup && (
                            <p className="text-[10px] text-amber-600 mt-1.5 flex items-center gap-1">
                              ⚠️ Velocidade alta aumenta o risco de banimento do número
                            </p>
                          )}
                        </div>

                        {/* Intervalo aleatório */}
                        <div className="flex items-center justify-between py-2 border-t">
                          <div className="flex items-center gap-2">
                            <Timer size={13} className="text-brand-blue" />
                            <div>
                              <p className="text-xs font-semibold">Variação extra no intervalo</p>
                              <p className="text-[10px] text-muted-foreground">Sempre há uma variação de humanização entre mensagens; ligar aumenta essa variação (mais imprevisível, ainda mais parecido com envio manual)</p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setRandomInterval(v => !v)}
                            className={`w-10 min-w-10 flex-shrink-0 h-5.5 rounded-full transition-all flex items-center px-0.5 ${randomInterval ? 'bg-brand-blue' : 'bg-muted-foreground/20'}`}
                            style={{ height: 22 }}
                          >
                            <div className={`w-4 h-4 rounded-full bg-background shadow-sm transition-transform ${randomInterval ? 'translate-x-4' : 'translate-x-0'}`} />
                          </button>
                        </div>

                        {/* Aviso de opt-out no rodapé */}
                        <div className="py-2 border-t">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <MegaphoneSimple size={13} className="text-brand-cyan" />
                              <div>
                                <p className="text-xs font-semibold">Aviso de opt-out no rodapé</p>
                                <p className="text-[10px] text-muted-foreground">Anexa "Para não receber mais mensagens, responda PARAR." em cada mensagem</p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setSendOptOutFooter(v => !v)}
                              className={`w-10 min-w-10 flex-shrink-0 h-5.5 rounded-full transition-all flex items-center px-0.5 ${sendOptOutFooter ? 'bg-brand-cyan' : 'bg-muted-foreground/20'}`}
                              style={{ height: 22 }}
                            >
                              <div className={`w-4 h-4 rounded-full bg-background shadow-sm transition-transform ${sendOptOutFooter ? 'translate-x-4' : 'translate-x-0'}`} />
                            </button>
                          </div>
                          {!sendOptOutFooter && (
                            <div className="mt-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-3 py-2.5">
                              <p className="text-[10px] text-amber-700 dark:text-amber-400">
                                Sem o aviso, o lead tem menos facilidade pra exercer o direito de oposição do LGPD. O risco pela ausência do aviso é seu.
                              </p>
                            </div>
                          )}
                        </div>

                        {/* Limite diário */}
                        <div className="flex items-start justify-between py-2 border-t gap-3">
                          <div className="flex items-center gap-2">
                            <Prohibit size={13} className="text-brand-cyan" />
                            <div>
                              <p className="text-xs font-semibold">Limite diário</p>
                              <p className="text-[10px] text-muted-foreground">
                                {warmup?.isWarmup
                                  ? `Aquecimento impõe máx. ${warmup.maxPerDay}/dia`
                                  : 'Máx. de mensagens por dia'}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {dailyLimitEnabled && (
                              <input
                                type="number"
                                min={1}
                                max={warmup?.isWarmup ? warmup.maxPerDay : 9999}
                                value={dailyLimit}
                                onChange={e => {
                                  const v = Number(e.target.value)
                                  const maxAllowed = warmup?.isWarmup ? warmup.maxPerDay : 9999
                                  setDailyLimit(Math.min(maxAllowed, Math.max(1, v)))
                                }}
                                className="w-20 text-right border border-input rounded-lg px-2 py-1 text-xs bg-background focus:outline-none focus:ring-1 focus:ring-brand-blue/30"
                              />
                            )}
                            <button
                              type="button"
                              onClick={() => setDailyLimitEnabled(v => !v)}
                              className={`w-10 rounded-full transition-all flex items-center px-0.5 ${dailyLimitEnabled ? 'bg-brand-cyan' : 'bg-muted-foreground/20'}`}
                              style={{ height: 22 }}
                            >
                              <div className={`w-4 h-4 rounded-full bg-background shadow-sm transition-transform ${dailyLimitEnabled ? 'translate-x-4' : 'translate-x-0'}`} />
                            </button>
                          </div>
                        </div>

                        {/* Horário de funcionamento */}
                        <div className="flex items-start justify-between py-2 border-t gap-3">
                          <div className="flex items-center gap-2">
                            <SunHorizon size={13} className="text-amber-500" />
                            <div>
                              <p className="text-xs font-semibold">Horário de funcionamento</p>
                              <p className="text-[10px] text-muted-foreground">Enviar apenas no intervalo definido</p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {workHoursEnabled && (
                              <div className="flex items-center gap-1">
                                <input
                                  type="time"
                                  value={workHoursStart}
                                  onChange={e => setWorkHoursStart(e.target.value)}
                                  className="border border-input rounded-lg px-1.5 py-1 text-xs bg-background focus:outline-none focus:ring-1 focus:ring-brand-blue/30 w-20"
                                />
                                <span className="text-[10px] text-muted-foreground">às</span>
                                <input
                                  type="time"
                                  value={workHoursEnd}
                                  onChange={e => setWorkHoursEnd(e.target.value)}
                                  className="border border-input rounded-lg px-1.5 py-1 text-xs bg-background focus:outline-none focus:ring-1 focus:ring-brand-blue/30 w-20"
                                />
                              </div>
                            )}
                            <button
                              type="button"
                              onClick={() => setWorkHoursEnabled(v => !v)}
                              className={`w-10 rounded-full transition-all flex items-center px-0.5 ${workHoursEnabled ? 'bg-amber-500' : 'bg-muted-foreground/20'}`}
                              style={{ height: 22 }}
                            >
                              <div className={`w-4 h-4 rounded-full bg-background shadow-sm transition-transform ${workHoursEnabled ? 'translate-x-4' : 'translate-x-0'}`} />
                            </button>
                          </div>
                        </div>

                        {/* Aviso: link/mídia na mensagem — pesa no spam score de leads frios.
                            Achado real (MEDIUM, revisão do commit 1a9c9d5): em modo template
                            (isTemplateMode) o texto realmente enviado é o do template
                            (templatePreviewText), não activeBody (que fica obsoleto/vazio
                            nesse modo) -- testar activeBody aqui dava falso negativo (link só
                            no template aprovado nunca disparava o aviso). */}
                        {(/https?:\/\/|www\./i.test(isTemplateMode ? templatePreviewText : activeBody) || mediaFile) && (
                          <div className="flex items-start gap-2 py-2 border-t">
                            <Warning size={13} className="text-amber-500 flex-shrink-0 mt-0.5" />
                            <p className="text-[10px] text-amber-600 dark:text-amber-400 leading-relaxed">
                              Links e mídia na primeira mensagem aumentam o risco de spam/banimento. Considere enviar o link só depois da primeira resposta do lead.
                            </p>
                          </div>
                        )}

                        {/* Encerramento automático */}
                        <div className="flex items-start justify-between py-2 border-t gap-3">
                          <div className="flex items-center gap-2">
                            <Clock size={13} className="text-muted-foreground" />
                            <div>
                              <p className="text-xs font-semibold">Encerramento automático</p>
                              <p className="text-[10px] text-muted-foreground">
                                {warmupEndDateLabel
                                  ? `Recomendado: até ${warmupEndDateLabel} (~3 semanas de execução — não tem relação com o aquecimento do número)`
                                  : 'Parar campanha numa data/hora'}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {endAtEnabled && (
                              <CustomCalendar
                                value={endAt}
                                onChange={setEndAt}
                                withTime
                                minDate={new Date()}
                                placeholder="Selecionar data e hora..."
                                className="w-56"
                              />
                            )}
                            <button
                              type="button"
                              onClick={() => setEndAtEnabled(v => !v)}
                              className={`w-10 rounded-full transition-all flex items-center px-0.5 ${endAtEnabled ? 'bg-foreground' : 'bg-muted-foreground/20'}`}
                              style={{ height: 22 }}
                            >
                              <div className={`w-4 h-4 rounded-full bg-background shadow-sm transition-transform ${endAtEnabled ? 'translate-x-4' : 'translate-x-0'}`} />
                            </button>
                          </div>
                        </div>

                        {/* Isenção de responsabilidade por banimento — permanente, não dispensável */}
                        <p className="text-[10px] text-muted-foreground/80 leading-relaxed pt-2 border-t">
                          O envio em massa pode resultar em banimento do seu número pelo WhatsApp/Meta, mesmo com as proteções acima ativas. O DizPara não se responsabiliza por banimentos — veja os{' '}
                          <a href="/termos" target="_blank" rel="noopener noreferrer" className="underline font-medium">Termos de Uso</a>.
                        </p>

                      </div>
                    </div>
                  )}

                  {/* Summary */}
                  <div className="mt-2 p-4 rounded-2xl bg-muted/40 border space-y-2">
                    <p className="text-xs font-black text-muted-foreground uppercase tracking-widest mb-3">Resumo da campanha</p>
                    {[
                      { label: 'Canal', value: recipientChannel === 'email' ? 'Email' : 'WhatsApp' },
                      { label: 'Destinatários', value: isEditing ? 'Mantidos da campanha' : `${selectedLeads.size} lead${selectedLeads.size !== 1 ? 's' : ''}` },
                      { label: 'Mídia', value: mediaFile ? mediaFile.name : 'Nenhuma' },
                      { label: 'Envio', value: scheduleMode && scheduledAt ? 'Agendado' : 'Imediato (como rascunho)' },
                    ].map(r => (
                      <div key={r.label} className="flex items-center justify-between text-sm">
                        <span className="text-muted-foreground">{r.label}</span>
                        <span className="font-semibold truncate max-w-[60%] text-right">{r.value}</span>
                      </div>
                    ))}
                  </div>

                  {/* Aviso: variáveis do template sem dados em parte dos leads.
                      Achado real (MEDIUM, revisão do commit 1a9c9d5): usedTemplateVars/
                      missingVarCounts escaneiam variantBodies (texto livre) por tags tipo
                      {nome} -- em modo template (isTemplateMode) isso não faz sentido, as
                      variáveis reais vêm de chosenTemplate.variable_map, e variantBodies
                      pode ainda conter texto obsoleto de ANTES de escolher o template (ex.:
                      campanha existente, criada antes deste fix, com body_text preenchido e
                      template já vinculado no load). Decisão: em vez de reescrever
                      usedTemplateVars pra ler variable_map (exigiria mover isTemplateMode/
                      chosenTemplate, hoje declarados bem depois, pra antes da linha ~1168 --
                      mudança estrutural maior, mais arriscada), simplesmente não mostra este
                      aviso em modo template. Não há perda real: a Meta só aceita variáveis
                      do template já validadas na aprovação, e o preview do celular
                      (PhoneFrame/MessagePreview, via templatePreviewText -- Bloco 3, substituiu
                      WhatsAppPhonePreview) já usa os valores de exemplo aprovados, nunca dado de
                      lead faltando. */}
                  {!isTemplateMode && !isEditing && missingVarCounts && Object.entries(missingVarCounts).some(([, n]) => n > 0) && (
                    <div className="mt-2 p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
                      <div className="flex items-start gap-2.5">
                        <Warning size={18} weight="fill" className="text-amber-500 flex-shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                            Algumas variáveis vão aparecer vazias
                          </p>
                          <ul className="mt-1.5 space-y-1">
                            {Object.entries(missingVarCounts)
                              .filter(([, n]) => n > 0)
                              .map(([v, n]) => (
                                <li key={v} className="text-xs text-amber-700 dark:text-amber-400 leading-relaxed">
                                  <strong>{n}</strong> lead{n !== 1 ? 's' : ''} sem <strong>{VAR_TO_COLUMN[v].label}</strong> — a variável <code className="px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 font-mono">{`{${v}}`}</code> ficará vazia para {n !== 1 ? 'eles' : 'ele'}.
                                </li>
                              ))}
                          </ul>
                          <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
                            Edite esses leads para preencher os dados ou ajuste o texto da campanha antes de enviar.
                          </p>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}

              {error && (
                <div className="p-3 bg-destructive/10 text-destructive rounded-xl text-sm border border-destructive/20">
                  {error}
                </div>
              )}
            </div>

            {/* ── Phone preview panel (step 1 + whatsapp only) — hidden on mobile, shown md+ ── */}
            {showPhonePreview && (
              <div className="hidden md:flex w-72 flex-shrink-0 border-l overflow-y-auto flex-col" style={{ background: 'rgba(0,0,0,0.02)' }}>
                {/* Bloco 6b-2 (Task 5): abas só em modo 'combined' -- nos modos
                    'template'/'free' puros só existe 1 mensagem possível, então
                    um seletor de aba seria enfeite sem função. */}
                {metaMessageState.mode === 'combined' && (
                  <div className="flex gap-1 p-2 border-b">
                    <button
                      type="button"
                      onClick={() => setCombinedPreviewTab('free')}
                      className={[
                        'flex-1 py-1.5 px-2 rounded-lg text-[11px] font-semibold transition-all',
                        combinedPreviewTab === 'free'
                          ? 'bg-card shadow-sm text-foreground'
                          : 'text-muted-foreground hover:text-foreground',
                      ].join(' ')}
                    >
                      Mensagem livre
                    </button>
                    <button
                      type="button"
                      onClick={() => setCombinedPreviewTab('template')}
                      className={[
                        'flex-1 py-1.5 px-2 rounded-lg text-[11px] font-semibold transition-all',
                        combinedPreviewTab === 'template'
                          ? 'bg-card shadow-sm text-foreground'
                          : 'text-muted-foreground hover:text-foreground',
                      ].join(' ')}
                    >
                      Template
                    </button>
                  </div>
                )}
                <PhoneFrame>
                  <MessagePreview
                    message={
                      metaMessageState.mode === 'combined'
                        ? (combinedPreviewTab === 'template' ? (templatePreviewMessage ?? freePreviewMessage) : freePreviewMessage)
                        : previewMessage
                    }
                  />
                </PhoneFrame>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="border-t px-4 sm:px-7 py-3 sm:py-4 flex items-center justify-between flex-shrink-0 bg-muted/5">
            <Button type="button" variant="ghost" onClick={onClose} className="text-muted-foreground">
              Cancelar
            </Button>
            <div className="flex gap-2">
              {step > 0 && (
                <Button type="button" variant="outline" onClick={goBack}>
                  ← Voltar
                </Button>
              )}
              {step < STEPS.length - 1 ? (
                <Button type="button" onClick={goNext} disabled={isStepping} className="btn-shimmer">
                  Próximo →
                </Button>
              ) : (
                <Button
                  type="button"
                  disabled={loading || isUploading || (scheduleMode && !scheduledAt) || blockedByOfficialKillSwitch}
                  onClick={goNext}
                  className="btn-shimmer"
                >
                  {loading ? (
                    <><CircleNotch size={14} className="animate-spin" /> {mediaFile && !isEditing ? 'Enviando mídia...' : 'Salvando...'}</>
                  ) : isEditing ? (
                    <><Check size={14} weight="bold" /> Salvar alterações</>
                  ) : (
                    <><Check size={14} weight="bold" /> {scheduleMode ? 'Agendar campanha' : 'Criar campanha'}</>
                  )}
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  , document.body)}
    </>
  )
}
