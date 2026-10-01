import { useState, useEffect, useRef } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useQueryClient } from '@tanstack/react-query'
import {
  CircleNotch,
  User,
  Buildings,
  SignOut,
  Envelope,
  IdentificationCard,
  Warning,
  Plus,
  Trash,
  TextT,
  Hash,
  CalendarBlank,
  ToggleLeft,
  ListBullets,
  Tag,
  Camera,
  Database,
  Check,
  DownloadSimple,
} from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/shared/lib/supabase'
import { hasAnalyticsConsent, setAnalyticsConsent, loadGA, trackPageView } from '@/shared/lib/analytics'
import { useAuth } from '@/app/providers/AuthContext'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { Avatar, AvatarImage, AvatarFallback } from '@/shared/ui/avatar'
import { AvatarCropModal } from '@/features/settings/components/AvatarCropModal'
import { TagsSection } from '@/features/settings/components/TagsSection'
import { LeadScoringSection } from '@/features/settings/components/LeadScoringSection'
import { KnowledgeBaseSection } from '@/features/settings/components/KnowledgeBaseSection'
import { TeamSection } from '@/features/settings/components/TeamSection'
import { ActivityLogSection } from '@/features/settings/components/ActivityLogSection'
import { AiPipelineToolsSection } from '@/features/settings/components/AiPipelineToolsSection'
import { getInitials } from '@/shared/lib/utils'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import type { CustomFieldType, DbLeadCustomFieldDefinition } from '@/shared/types/database'
import { BUSINESS_SEGMENTS } from '@/shared/data/businessSegments'
import { BUSINESS_SEGMENT_ICONS, DEFAULT_SEGMENT_ICON } from '@/shared/data/businessSegmentIcons'

const profileSchema = z.object({
  name: z.string().trim().min(1, 'Obrigatório'),
})

const orgSchema = z.object({
  name: z.string().trim().min(1, 'Obrigatório'),
})

const fieldSchema = z.object({
  name: z.string().trim().min(1, 'Obrigatório'),
  key: z.string().min(1, 'Obrigatório').regex(/^[a-z_][a-z0-9_]*$/, 'Use letras minúsculas, números e _'),
  field_type: z.enum(['text', 'number', 'date', 'boolean', 'select']),
  options: z.string().optional(),
}).superRefine((data, ctx) => {
  if (data.field_type === 'select' && !data.options?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Informe ao menos uma opção para o campo de seleção',
      path: ['options'],
    })
  }
})

type FieldForm = z.infer<typeof fieldSchema>

const FIELD_TYPE_ICONS: Record<CustomFieldType, React.ElementType> = {
  text: TextT,
  number: Hash,
  date: CalendarBlank,
  boolean: ToggleLeft,
  select: ListBullets,
}

const FIELD_TYPE_LABELS: Record<CustomFieldType, string> = {
  text: 'Texto',
  number: 'Número',
  date: 'Data',
  boolean: 'Sim/Não',
  select: 'Seleção',
}

function SettingRow({
  label,
  description,
  children,
}: {
  label: string
  description?: string
  children: React.ReactNode
}) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 py-6 border-b last:border-0">
      <div className="lg:col-span-1">
        <p className="text-sm font-semibold text-foreground">{label}</p>
        {description && <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{description}</p>}
      </div>
      <div className="lg:col-span-2">
        {children}
      </div>
    </div>
  )
}

function CustomFieldsSection() {
  const { org } = useOrg()
  const { confirm, dialog } = useAlertDialog()
  const [fields, setFields] = useState<DbLeadCustomFieldDefinition[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [saving, setSaving] = useState(false)

  const { register, handleSubmit, watch, reset, setValue, formState: { errors } } = useForm<FieldForm>({
    resolver: zodResolver(fieldSchema),
    defaultValues: { field_type: 'text', name: '', key: '', options: '' },
  })

  const fieldType = watch('field_type')
  const nameValue = watch('name')
  const keyTouched = useRef(false)

  // Auto-generate key from name only until user manually edits the key field
  useEffect(() => {
    if (nameValue && !keyTouched.current) {
      const key = nameValue
        .toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '')
      setValue('key', key)
    }
  }, [nameValue, setValue])

  useEffect(() => {
    let cancelled = false
    async function load() {
      if (!org) return
      setLoading(true)
      const { data } = await supabase
        .from('lead_custom_field_definitions')
        .select('*')
        .eq('org_id', org.id)
        .order('sort_order')
      if (!cancelled) {
        setFields((data ?? []) as DbLeadCustomFieldDefinition[])
        setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org?.id])

  async function fetchFields() {
    if (!org) return
    setLoading(true)
    const { data } = await supabase
      .from('lead_custom_field_definitions')
      .select('*')
      .eq('org_id', org.id)
      .order('sort_order')
    setFields((data ?? []) as DbLeadCustomFieldDefinition[])
    setLoading(false)
  }

  async function onSubmit(data: FieldForm) {
    if (!org) { toast.error('Dados da empresa não carregados. Tente novamente.'); return }
    setSaving(true)
    try {
      const options = data.field_type === 'select' && data.options
        ? data.options.split(',').map(o => o.trim()).filter(Boolean)
        : null

      // Valida duplicata de key localmente antes de tentar o insert
      const keyExists = fields.some(f => f.key === data.key)
      if (keyExists) {
        toast.error(`Já existe um campo com a chave "${data.key}". Edite o nome ou a chave manualmente.`)
        setSaving(false)
        return
      }

      const { error } = await supabase.from('lead_custom_field_definitions').insert({
        org_id: org.id,
        name: data.name,
        key: data.key,
        field_type: data.field_type,
        options,
        sort_order: fields.length,
      })

      if (error) {
        if (error.code === '23505') {
          toast.error(`Já existe um campo com a chave "${data.key}". Escolha outro nome.`)
        } else if (error.message?.includes('FIELD_LIMIT_REACHED')) {
          toast.error('Limite de 50 campos personalizados atingido.')
        } else {
          throw error
        }
        return
      }
      toast.success('Campo criado!')
      reset()
      keyTouched.current = false
      setShowForm(false)
      fetchFields()
    } catch (err) {
      toast.error('Erro: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setSaving(false)
    }
  }

  async function deleteField(id: string, name: string) {
    confirm({
      title: `Excluir o campo "${name}"?`,
      description: 'O campo e os valores já preenchidos nos leads serão apagados permanentemente.',
      confirmLabel: 'Excluir campo',
      variant: 'destructive',
      onConfirm: async () => {
        const { data, error } = await supabase.rpc('delete_custom_field_definition', { p_field_id: id })
        if (error || !data?.ok) {
          toast.error('Erro ao excluir campo')
        } else {
          toast.success('Campo removido')
          fetchFields()
        }
      },
    })
  }

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      {dialog}
      <div className="px-6 py-4 border-b flex items-center justify-between">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Campos Personalizados</p>
        <Button size="sm" variant="outline" onClick={() => { setShowForm(v => !v); if (showForm) { reset(); keyTouched.current = false } }}>
          <Plus size={13} />
          Novo campo
        </Button>
      </div>

      <div className="px-6">
        <SettingRow
          label="Campos de leads"
          description="Adicione campos extras para armazenar informações específicas do seu negócio. Use {nome_do_campo} nas mensagens."
        >
          <div className="space-y-3">
            {/* Form */}
            {showForm && (
              <form onSubmit={handleSubmit(onSubmit)} className="border rounded-xl p-4 bg-muted/30 space-y-3">
                <p className="text-sm font-semibold">Novo campo</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Nome</Label>
                    <Input placeholder="Ex: Cargo" {...register('name')} />
                    {errors.name && <p className="text-xs text-destructive">{errors.name.message}</p>}
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Chave (automática)</Label>
                    <Input placeholder="Ex: cargo" {...register('key')} className="font-mono text-sm" onFocus={() => { keyTouched.current = true }} />
                    {errors.key && <p className="text-xs text-destructive">{errors.key.message}</p>}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">Tipo</Label>
                  <div className="flex flex-wrap gap-2">
                    {(Object.keys(FIELD_TYPE_LABELS) as CustomFieldType[]).map(type => {
                      const Icon = FIELD_TYPE_ICONS[type]
                      const selected = fieldType === type
                      return (
                        <button
                          key={type}
                          type="button"
                          onClick={() => setValue('field_type', type)}
                          className={[
                            'flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors',
                            selected
                              ? 'bg-brand-navy text-white border-brand-navy'
                              : 'bg-background text-muted-foreground border-border hover:border-brand-navy/30',
                          ].join(' ')}
                        >
                          <Icon size={12} weight={selected ? 'fill' : 'regular'} />
                          {FIELD_TYPE_LABELS[type]}
                        </button>
                      )
                    })}
                  </div>
                </div>

                {fieldType === 'select' && (
                  <div className="space-y-1.5">
                    <Label className="text-xs">Opções (separadas por vírgula)</Label>
                    <Input placeholder="Ex: Ativo, Inativo, Pendente" {...register('options')} />
                  </div>
                )}

                <div className="flex gap-2 pt-1">
                  <Button type="submit" size="sm" disabled={saving}>
                    {saving ? <CircleNotch size={13} className="animate-spin" /> : <Plus size={13} />}
                    Criar campo
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => { setShowForm(false); reset(); keyTouched.current = false }}>
                    Cancelar
                  </Button>
                </div>
              </form>
            )}

            {/* Field list */}
            {loading ? (
              <div className="flex items-center gap-2 py-4 text-muted-foreground text-sm">
                <CircleNotch size={14} className="animate-spin" />
                Carregando...
              </div>
            ) : fields.length === 0 && !showForm ? (
              <div className="py-8 text-center">
                <Tag size={28} className="mx-auto text-muted-foreground/40 mb-2" />
                <p className="text-sm text-muted-foreground">Nenhum campo personalizado ainda.</p>
                <p className="text-xs text-muted-foreground mt-1">Clique em "Novo campo" para começar.</p>
              </div>
            ) : (
              <div className="space-y-2">
                {fields.map(field => {
                  const Icon = FIELD_TYPE_ICONS[field.field_type]
                  return (
                    <div
                      key={field.id}
                      className="flex items-center gap-3 px-3 py-2.5 rounded-xl border bg-background"
                    >
                      <div className="w-7 h-7 rounded-lg bg-brand-navy/8 flex items-center justify-center flex-shrink-0">
                        <Icon size={14} className="text-brand-navy" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold truncate">{field.name}</p>
                        <p className="text-xs text-muted-foreground font-mono">{`{${field.key}}`} · {FIELD_TYPE_LABELS[field.field_type]}</p>
                        {field.options && field.options.length > 0 && (
                          <p className="text-xs text-muted-foreground mt-0.5">{field.options.join(', ')}</p>
                        )}
                      </div>
                      <button
                        onClick={() => deleteField(field.id, field.name)}
                        className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/8 transition-colors"
                        title="Excluir campo"
                      >
                        <Trash size={14} />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </SettingRow>
      </div>
    </div>
  )
}

function DataRetentionSection() {
  const { org } = useOrg()
  const nextCleanupAt = org?.next_cleanup_at ?? null

  const formattedDate = nextCleanupAt
    ? new Date(nextCleanupAt).toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })
    : null

  const daysRemaining = nextCleanupAt
    ? Math.ceil((new Date(nextCleanupAt).getTime() - Date.now()) / 86400000)
    : null

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Retenção de Dados</p>
      </div>
      <div className="px-6">
        <SettingRow
          label="Limpeza automática"
          description="Logs históricos são limpos periodicamente para manter o banco de dados saudável. Seus leads não são apagados por essa limpeza, mas leads sem nenhuma atividade há mais de 12 meses são anonimizados automaticamente (nome, e-mail e telefone removidos), conforme a LGPD."
        >
          <div className="space-y-4 max-w-sm">
            {formattedDate && daysRemaining !== null ? (
              <div className={[
                'rounded-xl border p-4',
                daysRemaining <= 3
                  ? 'bg-amber-500/5 border-amber-500/20'
                  : daysRemaining <= 10
                    ? 'bg-brand-blue/5 border-brand-blue/20'
                    : 'bg-muted/40 border-border',
              ].join(' ')}>
                <div className="flex items-center gap-2 mb-1">
                  <Database size={14} className={daysRemaining <= 3 ? 'text-amber-500' : 'text-brand-blue'} weight="fill" />
                  <span className="text-xs font-semibold text-foreground">Próxima limpeza</span>
                </div>
                <p className="text-sm font-bold text-foreground">{formattedDate} às 03:30h BRT</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {daysRemaining > 0 ? `em ${daysRemaining} dias` : 'hoje à noite'}
                </p>
              </div>
            ) : (
              <div className="rounded-xl border bg-muted/40 p-4">
                <div className="flex items-center gap-2">
                  <CircleNotch size={14} className="animate-spin text-muted-foreground" />
                  <span className="text-xs text-muted-foreground">Carregando...</span>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-foreground">O que é limpo:</p>
              <ul className="space-y-1">
                {[
                  'Mensagens WhatsApp com mais de 60 dias',
                  'Logs de campanhas concluídas (> 90 dias)',
                  'Registros de envio antigos (> 90 dias)',
                  'Links de rastreamento de e-mail (> 90 dias)',
                  'Cache de buscas antigas (> 30 dias)',
                  'Notificações lidas (> 30 dias)',
                  'Leads sem nenhuma atividade há mais de 12 meses (nome, e-mail e telefone anonimizados — o registro não é apagado)',
                ].map(item => (
                  <li key={item} className="flex items-start gap-2 text-xs text-muted-foreground">
                    <span className="mt-0.5 w-3.5 h-3.5 flex-shrink-0 rounded-full bg-muted flex items-center justify-center">
                      <span className="w-1 h-1 rounded-full bg-muted-foreground/60" />
                    </span>
                    {item}
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex items-center gap-2 rounded-lg bg-brand-cyan/8 border border-brand-cyan/20 px-3 py-2">
              <Check size={13} className="text-brand-cyan flex-shrink-0" weight="bold" />
              <p className="text-xs text-foreground font-medium">Seus leads nunca são apagados — mas podem ser anonimizados após 12 meses de inatividade</p>
            </div>
          </div>
        </SettingRow>
      </div>
    </div>
  )
}

function LgpdExportSection() {
  const [exporting, setExporting] = useState(false)

  async function handleExport() {
    setExporting(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Sessão expirada. Faça login novamente.')

      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/export-user-data`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
        }
      )

      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        throw new Error(json.error ?? `Erro ${res.status}`)
      }

      const blob = await res.blob()
      const contentDisposition = res.headers.get('Content-Disposition') ?? ''
      const fileNameMatch = contentDisposition.match(/filename="([^"]+)"/)
      const fileName = fileNameMatch?.[1] ?? 'dizpara-meus-dados.json'

      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = fileName
      a.click()
      URL.revokeObjectURL(url)

      toast.success('Dados exportados com sucesso!')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao exportar dados')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Privacidade e Portabilidade</p>
      </div>
      <div className="px-6">
        <SettingRow
          label="Exportar meus dados"
          description="Baixe um arquivo JSON com todos os seus dados: perfil, organização, leads, campanhas, campos personalizados e tags. Direito garantido pela LGPD, Art. 18, V."
        >
          <div className="flex items-center gap-4">
            <Button
              variant="outline"
              size="sm"
              onClick={handleExport}
              disabled={exporting}
            >
              {exporting
                ? <CircleNotch size={14} className="animate-spin" />
                : <DownloadSimple size={14} />}
              {exporting ? 'Exportando...' : 'Exportar meus dados'}
            </Button>
            <p className="text-xs text-muted-foreground">Formato JSON · inclui leads e campanhas</p>
          </div>
        </SettingRow>
      </div>
    </div>
  )
}

function PrivacyConsentSection() {
  const [consent, setConsent] = useState(() => hasAnalyticsConsent())

  function grant() {
    setAnalyticsConsent(true)
    loadGA()
    trackPageView(window.location.pathname + window.location.search)
    setConsent(true)
    toast.success('Consentimento concedido. O replay de sessão do Sentry ativa no próximo carregamento da página.')
  }

  function revoke() {
    setAnalyticsConsent(false)
    setConsent(false)
    toast.success('Consentimento revogado. Recarregue a página para que o Google Analytics e o replay de sessão do Sentry parem de rodar.')
  }

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Privacidade — Cookies e Analytics</p>
      </div>
      <div className="px-6">
        <SettingRow
          label="Consentimento de cookies"
          description="Controla o Google Analytics e o replay de sessão do Sentry (grava a tela no momento de um erro, com textos e mídias mascarados por padrão). A captura básica de erros do Sentry continua sempre ativa, com base em legítimo interesse (Art. 7º, IX). Mudanças valem a partir do próximo carregamento da página."
        >
          <div className="flex items-center gap-3 max-w-sm">
            <span className={[
              'text-xs font-semibold px-2.5 py-1 rounded-full flex-shrink-0',
              consent ? 'bg-brand-cyan/10 text-brand-cyan' : 'bg-muted text-muted-foreground',
            ].join(' ')}>
              {consent ? 'Concedido' : 'Não concedido'}
            </span>
            {consent ? (
              <Button variant="outline" size="sm" onClick={revoke}>Revogar consentimento</Button>
            ) : (
              <Button variant="outline" size="sm" onClick={grant}>Conceder consentimento</Button>
            )}
          </div>
        </SettingRow>
      </div>
    </div>
  )
}

function EmailPreferencesSection() {
  const { profile, refetch } = useOrg()
  const { user } = useAuth()
  const qc = useQueryClient()
  const [saving, setSaving] = useState(false)

  const optedIn = profile?.email_marketing_opt_in ?? true

  async function toggleEmailOptIn() {
    if (!user || saving) return
    setSaving(true)
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ email_marketing_opt_in: !optedIn })
        .eq('id', user.id)
      if (error) throw error
      await refetch()
      qc.invalidateQueries({ queryKey: ['onboarding-profile', user.id] })
      toast.success(optedIn ? 'Você não vai mais receber novidades por e-mail.' : 'Pronto, você volta a receber novidades por e-mail!')
    } catch (err) {
      toast.error('Erro ao salvar: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Comunicações por E-mail</p>
      </div>
      <div className="px-6">
        <SettingRow
          label="Novidades e promoções"
          description="E-mails ocasionais sobre novidades do DizPara e promoções. Não afeta e-mails da sua conta (confirmação, faturas, alertas de limite) nem as campanhas que você mesmo dispara pros seus leads — isso continua funcionando normalmente."
        >
          <div className="flex items-center gap-3 max-w-sm">
            <span className={[
              'text-xs font-semibold px-2.5 py-1 rounded-full flex-shrink-0',
              optedIn ? 'bg-brand-cyan/10 text-brand-cyan' : 'bg-muted text-muted-foreground',
            ].join(' ')}>
              {optedIn ? 'Recebendo' : 'Não recebendo'}
            </span>
            <Button variant="outline" size="sm" onClick={toggleEmailOptIn} disabled={saving}>
              {saving ? <CircleNotch size={13} className="animate-spin" /> : null}
              {optedIn ? 'Não quero mais receber' : 'Quero voltar a receber'}
            </Button>
          </div>
        </SettingRow>
      </div>
    </div>
  )
}

export default function SettingsPage() {
  const { user, signOut } = useAuth()
  const { org, refetch, currentRole } = useOrg()
  const { confirm, dialog } = useAlertDialog()
  const qc = useQueryClient()

  const [profileSaving, setProfileSaving] = useState(false)
  const [businessSegment, setBusinessSegment] = useState<string | null>(null)
  const [businessSegmentCustom, setBusinessSegmentCustom] = useState('')
  const [businessSubsegments, setBusinessSubsegments] = useState<string[]>([])
  const [businessSubsegmentCustom, setBusinessSubsegmentCustom] = useState('')
  const [businessDescription, setBusinessDescription] = useState('')
  const [businessContextSaving, setBusinessContextSaving] = useState(false)
  const [orgSaving, setOrgSaving] = useState(false)
  const [isDeletingAccount, setIsDeletingAccount] = useState(false)
  const [deleteConfirmText, setDeleteConfirmText] = useState('')
  const [deletePassword, setDeletePassword] = useState('')
  const [avatarUploading, setAvatarUploading] = useState(false)
  const [avatarUrl, setAvatarUrl] = useState<string | null>(
    (user?.user_metadata?.avatar_url as string | undefined) ?? null
  )
  const [cropSrc, setCropSrc] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Sincroniza avatarUrl quando user metadata muda (ex: refresh de sessão em outra aba)
  useEffect(() => {
    const url = (user?.user_metadata?.avatar_url as string | undefined) ?? null
    setAvatarUrl(url)
  }, [user?.user_metadata?.avatar_url])

  // Carrega segmento/sub-segmento/descrição salvos da organização — já vêm
  // inclusos em `org` via get_my_org_context() (to_jsonb(o) inclui toda
  // coluna nova sem precisar de query própria, diferente do antigo
  // profiles.niche que exigia select manual por não estar no Database
  // gerado — ver migration 457).
  useEffect(() => {
    if (!org) return
    setBusinessSegment(org.business_segment ?? null)
    setBusinessSegmentCustom(org.business_segment_custom ?? '')
    setBusinessSubsegments(org.business_subsegments ?? [])
    setBusinessSubsegmentCustom(org.business_subsegment_custom ?? '')
    setBusinessDescription(org.business_description ?? '')
    // Deps listam campos individuais (não `org` inteiro) de propósito: OrgContext
    // atualiza `org` a cada ~45s (poll) e via Realtime pra campos não relacionados
    // (ex: leads_used) — depender de `org` inteiro re-rodaria este efeito nesses
    // ticks e apagaria uma edição em andamento (descrição/campo "Outro" sendo
    // digitado). Não "corrija" o warning do eslint adicionando `org` aqui.
    //
    // business_subsegments é um ARRAY — usar `.join(',')` como dependência
    // em vez do array em si, porque toda vez que `org` é atualizado (poll ou
    // Realtime) uma nova referência de array chega mesmo com o MESMO
    // conteúdo, o que re-rodaria este efeito a cada ~45s e apagaria uma
    // edição em andamento (o mesmo problema que os campos escalares acima já
    // evitam, mas array por referência precisa desse cuidado extra).
  }, [
    org?.id,
    org?.business_segment,
    org?.business_segment_custom,
    (org?.business_subsegments ?? []).join(','),
    org?.business_subsegment_custom,
    org?.business_description,
  ])

  const name = (user?.user_metadata?.name as string | undefined) ?? user?.email ?? ''
  const initials = getInitials(name || 'U')

  // 1. Usuário escolhe arquivo → valida e abre o editor de recorte
  function onAvatarFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (fileInputRef.current) fileInputRef.current.value = ''
    if (!file) return

    if (file.size > 10 * 1024 * 1024) {
      toast.error('Imagem muito grande. Máximo 10MB.')
      return
    }
    if (!file.type.startsWith('image/')) {
      toast.error('Selecione uma imagem válida (JPG, PNG, GIF ou WebP).')
      return
    }

    const reader = new FileReader()
    reader.onload = () => setCropSrc(reader.result as string)
    reader.onerror = () => toast.error('Erro ao ler a imagem.')
    reader.readAsDataURL(file)
  }

  // 2. Editor confirma o recorte → faz upload do JPEG quadrado gerado
  async function uploadCroppedAvatar(blob: Blob) {
    if (!user) { toast.error('Sessão expirada. Faça login novamente.'); return }
    setCropSrc(null)
    setAvatarUploading(true)
    try {
      const path = `${user.id}/avatar`
      const { error: uploadError } = await supabase.storage
        .from('avatars')
        .upload(path, blob, { upsert: true, contentType: 'image/jpeg' })

      if (uploadError) throw uploadError

      const { data: { publicUrl } } = supabase.storage.from('avatars').getPublicUrl(path)
      const urlWithBust = `${publicUrl}?t=${Date.now()}`

      await supabase.auth.updateUser({ data: { avatar_url: urlWithBust } })
      // Fase 28.8: error descartado fazia o toast de sucesso aparecer mesmo
      // se a escrita falhasse, deixando profiles.avatar_url dessincronizado
      // do auth.users.user_metadata que TeamSection usa pra exibir o avatar.
      const { error: profileErr } = await supabase.from('profiles').update({ avatar_url: urlWithBust }).eq('id', user.id)
      if (profileErr) throw profileErr

      setAvatarUrl(urlWithBust)
      toast.success('Foto de perfil atualizada!')
    } catch (err) {
      toast.error('Erro ao enviar foto: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setAvatarUploading(false)
    }
  }

  const { register: regProfile, handleSubmit: submitProfile, formState: { errors: errProfile } } = useForm({
    resolver: zodResolver(profileSchema),
    defaultValues: { name: (user?.user_metadata?.name as string | undefined) ?? '' },
  })

  const { register: regOrg, handleSubmit: submitOrg, reset: resetOrg, formState: { errors: errOrg } } = useForm({
    resolver: zodResolver(orgSchema),
    defaultValues: { name: org?.name ?? '' },
  })

  // org carrega async — sincroniza o campo quando os dados chegam
  useEffect(() => {
    if (org?.name) resetOrg({ name: org.name })
  }, [org?.name, resetOrg])

  async function saveProfile(data: { name: string }) {
    setProfileSaving(true)
    try {
      const { error } = await supabase.auth.updateUser({ data: { name: data.name } })
      if (error) throw error
      // Fase 28.8: mesmo motivo do avatar acima — error descartado aqui
      // fazia o toast de sucesso mentir se o UPDATE de profiles.name falhasse.
      const { error: profileErr } = await supabase.from('profiles').update({ name: data.name }).eq('id', user!.id)
      if (profileErr) throw profileErr
      toast.success('Perfil atualizado!')
    } catch (err) {
      toast.error('Erro ao salvar: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setProfileSaving(false)
    }
  }

  function handleSelectSegment(key: string) {
    if (key === businessSegment) return
    setBusinessSegment(key)
    setBusinessSubsegments([])
    setBusinessSubsegmentCustom('')
    if (key !== 'outro') setBusinessSegmentCustom('')
  }

  function handleToggleSubsegment(key: string) {
    const isActive = businessSubsegments.includes(key)
    setBusinessSubsegments(
      isActive ? businessSubsegments.filter(k => k !== key) : [...businessSubsegments, key]
    )
    if (isActive && key === 'outro') setBusinessSubsegmentCustom('')
  }

  async function saveBusinessContext() {
    if (!user || businessContextSaving) return
    if (businessSegment === 'outro' && !businessSegmentCustom.trim()) {
      toast.error('Descreva seu segmento no campo "Outro".')
      return
    }
    if (businessSegment !== 'outro' && businessSubsegments.includes('outro') && !businessSubsegmentCustom.trim()) {
      toast.error('Descreva sua especialidade no campo "Outro".')
      return
    }
    setBusinessContextSaving(true)
    try {
      // Re-deriva o invariante "outro" aqui como rede de segurança independente
      // de handleSelectSegment já zerar businessSubsegments ao trocar de segmento
      // — evita mandar p_subsegments desatualizado se o state ficar dessincronizado
      // por qualquer motivo (ex: edição futura que adicione outro caminho de state).
      const { error } = await supabase.rpc('update_org_business_context', {
        p_segment: businessSegment,
        p_segment_custom: businessSegment === 'outro' ? businessSegmentCustom.trim() : null,
        p_subsegments: businessSegment === 'outro' ? [] : businessSubsegments,
        p_subsegment_custom: businessSegment !== 'outro' && businessSubsegments.includes('outro') ? businessSubsegmentCustom.trim() : null,
        p_description: businessDescription.trim() || null,
      })
      if (error) throw error
      refetch()
      qc.invalidateQueries({ queryKey: ['onboarding-profile', user.id] })
      toast.success('Segmento e descrição atualizados!')
    } catch (err) {
      toast.error('Erro ao salvar: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setBusinessContextSaving(false)
    }
  }

  async function saveOrg(data: { name: string }) {
    setOrgSaving(true)
    try {
      // RPC ao inves de UPDATE direto — migration 035 fechou UPDATE direto
      // em organizations pra prevenir bypass de plano/limites via DevTools.
      // Apenas owner/admin da org consegue renomear, validacao server-side.
      const { error } = await supabase.rpc('update_org_name', { p_new_name: data.name })
      if (error) throw error
      refetch()
      toast.success('Empresa atualizada!')
    } catch (err) {
      toast.error('Erro ao salvar: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setOrgSaving(false)
    }
  }

  function handleDeleteAccount() {
    confirm({
      title: 'Deletar conta permanentemente?',
      description:
        'Todos os seus dados, organização, leads, campanhas e configurações serão ' +
        'apagados permanentemente. Esta ação não pode ser desfeita.',
      confirmLabel: 'Sim, deletar tudo',
      variant: 'destructive',
      onConfirm: async () => {
        const password = deletePassword
        setDeleteConfirmText('')
        setDeletePassword('')
        setIsDeletingAccount(true)
        try {
          const { data: { session } } = await supabase.auth.getSession()
          if (!session) throw new Error('Sessão expirada')
          const res = await fetch(
            `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/delete-account`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${session.access_token}`,
                apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ password }),
            }
          )
          const json = await res.json()
          if (!json.ok) throw new Error(json.error ?? 'Falha ao deletar conta')
          toast.success('Conta deletada com sucesso.')
          await signOut()
        } catch (err) {
          toast.error(err instanceof Error ? err.message : 'Erro ao deletar conta')
          setIsDeletingAccount(false)
        }
      },
    })
  }

  return (
    <div className="max-w-4xl space-y-8">
      {dialog}
      {cropSrc && (
        <AvatarCropModal
          imageSrc={cropSrc}
          onCancel={() => setCropSrc(null)}
          onConfirm={uploadCroppedAvatar}
        />
      )}

      {/* Header */}
      <div>
        <h2 className="text-2xl font-bold">Configurações</h2>
        <p className="text-sm text-muted-foreground mt-1">Gerencie seu perfil e dados da empresa</p>
      </div>

      {/* Perfil */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Perfil</p>
        </div>
        <div className="px-6">
          <SettingRow label="Foto de perfil" description="Escolha uma imagem e ajuste o enquadramento com zoom e recorte. Formatos: JPG, PNG, GIF, WebP. Máximo 10MB.">
            <div className="flex items-center gap-4">
              <div className="relative group">
                <Avatar
                  className="h-16 w-16 ring-2 ring-border cursor-pointer"
                  onClick={() => !avatarUploading && fileInputRef.current?.click()}
                >
                  {avatarUrl && <AvatarImage src={avatarUrl} alt={name} className="object-cover" />}
                  <AvatarFallback className="bg-gradient-to-br from-brand-navy to-brand-blue text-white text-xl font-bold">
                    {initials}
                  </AvatarFallback>
                </Avatar>
                <button
                  type="button"
                  onClick={() => !avatarUploading && fileInputRef.current?.click()}
                  className="absolute inset-0 rounded-full bg-black/50 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                  disabled={avatarUploading}
                >
                  {avatarUploading
                    ? <CircleNotch size={18} className="text-white animate-spin" />
                    : <Camera size={18} className="text-white" weight="fill" />
                  }
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/jpg,image/png,image/gif,image/webp"
                  className="hidden"
                  onChange={onAvatarFileSelected}
                />
              </div>
              <div>
                <p className="font-semibold text-sm">{name}</p>
                <p className="text-xs text-muted-foreground">{user?.email}</p>
                <button
                  type="button"
                  onClick={() => !avatarUploading && fileInputRef.current?.click()}
                  className="text-xs text-brand-blue hover:text-brand-navy transition-colors mt-1.5 font-medium disabled:opacity-50"
                  disabled={avatarUploading}
                >
                  {avatarUploading ? 'Enviando...' : 'Alterar foto'}
                </button>
              </div>
            </div>
          </SettingRow>

          <SettingRow label="Nome completo" description="Exibido em notificações e relatórios.">
            <form onSubmit={submitProfile(saveProfile)} className="space-y-3 max-w-sm">
              <div className="space-y-1.5">
                <Label htmlFor="profile-name" className="flex items-center gap-1.5 text-xs">
                  <IdentificationCard size={12} className="text-muted-foreground" />
                  Nome completo
                </Label>
                <Input id="profile-name" {...regProfile('name')} />
                {errProfile.name && <p className="text-xs text-destructive">{String(errProfile.name.message)}</p>}
              </div>
              <Button type="submit" size="sm" disabled={profileSaving}>
                {profileSaving ? <CircleNotch size={13} className="animate-spin" /> : <User size={13} />}
                Salvar
              </Button>
            </form>
          </SettingRow>

          <SettingRow
            label="Segmento de atuação e descrição do negócio"
            description={
              currentRole === 'owner'
                ? 'Usado pela IA de qualificação de leads pra dar um diagnóstico específico do seu ramo — sem isso, a IA analisa de forma genérica.'
                : 'Definido pelo dono da conta.'
            }
          >
            <div className="space-y-4 max-w-xl">
              <div className="space-y-2">
                <Label className="text-xs">Segmento</Label>
                <div className="flex flex-wrap gap-2">
                  {BUSINESS_SEGMENTS.map(({ key, label }) => {
                    const active = businessSegment === key
                    const SegmentIcon = BUSINESS_SEGMENT_ICONS[key] ?? DEFAULT_SEGMENT_ICON
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={currentRole !== 'owner'}
                        aria-pressed={active}
                        onClick={() => currentRole === 'owner' && handleSelectSegment(key)}
                        className={[
                          'flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border transition-colors disabled:opacity-50',
                          active
                            ? 'bg-brand-blue text-white border-brand-blue'
                            : currentRole === 'owner'
                              ? 'bg-background border-border hover:border-brand-blue hover:text-brand-blue'
                              : 'bg-background border-border cursor-default',
                        ].join(' ')}
                      >
                        <SegmentIcon size={12} />
                        {label}
                      </button>
                    )
                  })}
                </div>
                {businessSegment === 'outro' && (
                  <div className="space-y-1">
                    <Input
                      value={businessSegmentCustom}
                      onChange={(e) => setBusinessSegmentCustom(e.target.value.slice(0, 60))}
                      maxLength={60}
                      placeholder="Descreva seu segmento"
                      disabled={currentRole !== 'owner'}
                    />
                    <p className="text-[11px] text-muted-foreground text-right">{businessSegmentCustom.length}/60</p>
                  </div>
                )}
                {!businessSegment && (
                  <p className="text-xs text-muted-foreground">Nenhum segmento selecionado.</p>
                )}
              </div>

              {businessSegment && businessSegment !== 'outro' && (
                <div className="space-y-2">
                  <Label className="text-xs">Especialidade (opcional, pode marcar mais de uma)</Label>
                  <div className="flex flex-wrap gap-2">
                    {(BUSINESS_SEGMENTS.find(s => s.key === businessSegment)?.subOptions ?? []).map(({ key, label }) => {
                      const active = businessSubsegments.includes(key)
                      return (
                        <button
                          key={key}
                          type="button"
                          disabled={currentRole !== 'owner'}
                          aria-pressed={active}
                          onClick={() => currentRole === 'owner' && handleToggleSubsegment(key)}
                          className={[
                            'text-xs px-3 py-1.5 rounded-full border transition-colors disabled:opacity-50',
                            active
                              ? 'bg-brand-blue text-white border-brand-blue'
                              : currentRole === 'owner'
                                ? 'bg-background border-border hover:border-brand-blue hover:text-brand-blue'
                                : 'bg-background border-border cursor-default',
                          ].join(' ')}
                        >
                          {label}
                        </button>
                      )
                    })}
                  </div>
                  {businessSubsegments.includes('outro') && (
                    <div className="space-y-1">
                      <Input
                        value={businessSubsegmentCustom}
                        onChange={(e) => setBusinessSubsegmentCustom(e.target.value.slice(0, 60))}
                        maxLength={60}
                        placeholder="Descreva sua especialidade"
                        disabled={currentRole !== 'owner'}
                      />
                      <p className="text-[11px] text-muted-foreground text-right">{businessSubsegmentCustom.length}/60</p>
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-1.5">
                <Label className="text-xs">Sobre o seu negócio (opcional)</Label>
                <textarea
                  value={businessDescription}
                  onChange={(e) => setBusinessDescription(e.target.value.slice(0, 300))}
                  maxLength={300}
                  rows={3}
                  disabled={currentRole !== 'owner'}
                  placeholder="O que você faz, o que oferece, quais serviços, seu diferencial..."
                  className="flex w-full rounded-lg border border-input bg-background px-3 py-2 text-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 resize-none"
                />
                <p className="text-[11px] text-muted-foreground text-right">{businessDescription.length}/300</p>
              </div>

              {currentRole === 'owner' && (
                <Button type="button" size="sm" onClick={saveBusinessContext} disabled={businessContextSaving}>
                  {businessContextSaving ? <CircleNotch size={13} className="animate-spin" /> : <Check size={13} />}
                  Salvar segmento e descrição
                </Button>
              )}
            </div>
          </SettingRow>

          <SettingRow label="Email" description="O email é usado para login e não pode ser alterado aqui.">
            <div className="max-w-sm space-y-1.5">
              <Label className="flex items-center gap-1.5 text-xs">
                <Envelope size={12} className="text-muted-foreground" />
                Email
              </Label>
              <Input value={user?.email ?? ''} disabled className="bg-muted/50 text-muted-foreground" />
            </div>
          </SettingRow>
        </div>
      </div>

      {/* Empresa — apenas dono */}
      {currentRole === 'owner' && <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Empresa</p>
        </div>
        <div className="px-6">
          <SettingRow label="Dados da empresa" description="Informações da sua organização no DizPara.">
            <form onSubmit={submitOrg(saveOrg)} className="space-y-3 max-w-sm">
              <div className="space-y-1.5">
                <Label htmlFor="org-name" className="text-xs">Nome da empresa</Label>
                <Input id="org-name" {...regOrg('name')} />
                {errOrg.name && <p className="text-xs text-destructive">{errOrg.name.message}</p>}
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Identificador (slug)</Label>
                <Input value={org?.slug ?? ''} disabled className="bg-muted/50 font-mono text-sm text-muted-foreground" />
                <p className="text-[10px] text-muted-foreground">Não pode ser alterado.</p>
              </div>
              <Button type="submit" size="sm" disabled={orgSaving}>
                {orgSaving ? <CircleNotch size={13} className="animate-spin" /> : <Buildings size={13} />}
                Salvar
              </Button>
            </form>
          </SettingRow>
        </div>
      </div>}

      {/* Equipe */}
      <TeamSection />

      {/* Campos Personalizados — apenas dono */}
      {currentRole === 'owner' && <CustomFieldsSection />}

      {/* Tags — apenas dono */}
      {currentRole === 'owner' && <TagsSection />}

      {/* Lead Scoring — apenas dono */}
      {currentRole === 'owner' && <LeadScoringSection />}

      {/* Base de Conhecimento (RAG) — dono e admin (achado 17.5: UI aqui
          era owner-only enquanto o backend, migration 364, já libera SELECT/
          DELETE pra qualquer membro da org — alinhado agora pra owner+admin
          nos dois lados, ver migration 409). */}
      {(currentRole === 'owner' || currentRole === 'admin') && <KnowledgeBaseSection />}

      {/* IA qualificadora por ferramentas (migration 550) — dono e admin,
          mesmo recorte da RLS de ai_pipeline_stage_rules e da RPC
          set_ai_pipeline_tools_enabled. */}
      {(currentRole === 'owner' || currentRole === 'admin') && <AiPipelineToolsSection />}

      {/* Segurança */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Segurança</p>
        </div>
        <div className="px-6">
          <SettingRow label="Sessão" description="Encerra seu acesso neste dispositivo.">
            <div className="flex items-center justify-between max-w-sm">
              <div>
                <p className="text-sm font-medium">Sair da conta</p>
                <p className="text-xs text-muted-foreground mt-0.5">Encerra sua sessão atual</p>
              </div>
              <Button variant="outline" size="sm" onClick={signOut}>
                <SignOut size={14} />
                Sair
              </Button>
            </div>
          </SettingRow>
        </div>
      </div>

      {/* Retenção de Dados — apenas dono */}
      {currentRole === 'owner' && <DataRetentionSection />}

      {/* Histórico de Atividades — dono e admin (achado 17.5: get_org_activity_log,
          migration 397, já libera owner+admin no backend — UI aqui escondia
          a seção inteira de admins que tinham acesso real via RPC). */}
      {(currentRole === 'owner' || currentRole === 'admin') && <ActivityLogSection />}

      {/* LGPD — Portabilidade de dados (visível para todos os membros) */}
      <LgpdExportSection />

      {/* Privacidade — consentimento de cookies/analytics (visível para todos os membros, é por navegador) */}
      <PrivacyConsentSection />

      {/* Comunicações — preferência de e-mail marketing (visível para todos os membros, é por usuário) */}
      <EmailPreferencesSection />

      {/* Zona de risco — apenas dono */}
      {currentRole === 'owner' && <div className="bg-card border border-destructive/20 rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-destructive/10 bg-destructive/5">
          <p className="text-xs font-semibold text-destructive uppercase tracking-wider">Zona de risco</p>
        </div>
        <div className="px-6">
          <SettingRow label="Excluir conta" description="Remove permanentemente sua conta, organização, leads, campanhas e todos os dados associados, na hora — não há prazo de carência nem backup para recuperação. Esta ação é irreversível e não pode ser desfeita.">
            <div className="flex flex-col gap-2 items-end">
              <input
                type="text"
                placeholder={`Digite "${org?.name}" para confirmar`}
                value={deleteConfirmText}
                onChange={e => setDeleteConfirmText(e.target.value)}
                className="h-8 px-3 text-xs rounded-lg border border-destructive/40 bg-destructive/5 focus:outline-none focus:ring-1 focus:ring-destructive/60 w-52"
              />
              <input
                type="password"
                placeholder="Digite sua senha para confirmar"
                value={deletePassword}
                onChange={e => setDeletePassword(e.target.value)}
                autoComplete="current-password"
                className="h-8 px-3 text-xs rounded-lg border border-destructive/40 bg-destructive/5 focus:outline-none focus:ring-1 focus:ring-destructive/60 w-52"
              />
              <Button
                variant="destructive"
                size="sm"
                onClick={handleDeleteAccount}
                disabled={isDeletingAccount || deleteConfirmText !== (org?.name ?? '') || !deletePassword}
              >
                {isDeletingAccount
                  ? <CircleNotch size={14} className="animate-spin mr-1" />
                  : <Warning size={14} weight="fill" />}
                {isDeletingAccount ? 'Deletando...' : 'Deletar minha conta'}
              </Button>
            </div>
          </SettingRow>
        </div>
      </div>}
    </div>
  )
}
