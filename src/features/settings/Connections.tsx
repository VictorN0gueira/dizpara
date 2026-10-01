import { useState, useRef, useEffect } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  EnvelopeSimple,
  WhatsappLogo,
  Plus,
  Trash,
  CheckCircle,
  XCircle,
  Circle,
  CircleNotch,
  QrCode,
  Warning,
  ShieldCheck,
  ShieldWarning,
  SealCheck,
  Info,
  Link,
  LinkBreak,
  SignOut,
  ArrowCounterClockwise,
  ArrowRight,
  ArrowLeft,
  CaretRight,
  Eye,
  EyeSlash,
  PencilSimple,
  Check,
  X,
  DeviceMobile,
  Gauge,
  CreditCard,
  FileText,
  CurrencyCircleDollar,
} from '@phosphor-icons/react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { invalidateWhatsappInstances } from '@/shared/lib/invalidate'
import { getWaInstanceDisplayName } from '@/shared/lib/wa-instance-display'
import { canUseOfficialWhatsApp } from '@/shared/lib/planFeatures'
import { formatBRL } from '@/shared/lib/currency'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { Badge } from '@/shared/ui/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import type { DbEmailConfig, DbWhatsAppInstance } from '@/shared/types/database'
import { formatMessagingLimitTier } from '@/shared/lib/messagingLimitTier'
import { InstanceHealthBadge } from '@/features/whatsapp/components/InstanceHealthBadge'
import { CoexistenceSyncStatus } from '@/features/whatsapp/components/CoexistenceSyncStatus'
import { MetaActivationChecklist } from '@/features/whatsapp/components/MetaActivationChecklist'

// ─── WhatsApp Oficial (Meta) — badges de qualidade/limite (Bloco F, Task 2) ────

// Valores documentados pela Meta pra quality_rating: 'GREEN'/'YELLOW'/'RED'
// mais o próprio literal 'UNKNOWN' (quando a Meta ainda não calculou uma
// classificação, ex. número recém-conectado) — confirmado AO VIVO no teste
// visual desta task (instância real em produção veio com quality_rating =
// "UNKNOWN"), o que valida que o payload de account_update usa esse literal
// de verdade e não é só hipótese de documentação. Qualquer outro valor fora
// desses 4 cai no fallback neutro em getQualityBadgeConfig em vez de quebrar
// a tela ou ficar em branco.
type MetaQualityRating = 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN'

interface QualityBadgeConfig {
  label: string
  hint: string
  className: string
  icon: React.ReactNode
}

const QUALITY_RATING_CONFIG: Record<MetaQualityRating, QualityBadgeConfig> = {
  GREEN: {
    label: 'Qualidade alta',
    hint: 'A Meta considera a qualidade deste número boa — sem restrição de envio.',
    className: 'text-green-700 bg-green-50 dark:bg-green-950/30 border-green-200 dark:border-green-800',
    icon: <ShieldCheck size={11} weight="fill" />,
  },
  YELLOW: {
    label: 'Qualidade em atenção',
    hint: 'A Meta sinalizou queda de qualidade neste número — evite aumentar o volume de disparo até melhorar.',
    className: 'text-amber-700 bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800',
    icon: <Warning size={11} weight="fill" />,
  },
  RED: {
    label: 'Qualidade crítica',
    hint: 'A Meta considera a qualidade deste número crítica. O sistema já pausa campanhas automaticamente neste número até a situação melhorar.',
    className: 'text-red-700 bg-red-100 dark:bg-red-950/50 border-red-300 dark:border-red-700 ring-1 ring-red-400/60',
    icon: <ShieldWarning size={11} weight="fill" />,
  },
  UNKNOWN: {
    label: 'Qualidade ainda não avaliada',
    hint: 'A Meta ainda não calculou uma classificação de qualidade para este número — comum logo após conectar.',
    className: 'text-muted-foreground bg-muted/50 border-border',
    icon: <Gauge size={11} weight="fill" />,
  },
}

function getQualityBadgeConfig(rating: string): QualityBadgeConfig {
  if (rating === 'GREEN' || rating === 'YELLOW' || rating === 'RED' || rating === 'UNKNOWN') {
    return QUALITY_RATING_CONFIG[rating]
  }
  // Fallback pra qualquer valor fora dos 4 conhecidos (payload ainda não
  // confirmado por completo) — nunca esconde o dado bruto.
  return {
    label: `Qualidade: ${rating}`,
    hint: 'Valor de qualidade recebido da Meta em formato não mapeado por esta tela.',
    className: 'text-muted-foreground bg-muted/50 border-border',
    icon: <Gauge size={11} weight="fill" />,
  }
}

// Traduz erro do trigger SQL de limite (migration 031) em mensagem amigavel.
// O trigger usa hint='plan_limit_exceeded:<resource>' e mensagem em portugues.
// Se nao for esse erro, devolve a mensagem original.
function friendlyLimitError(error: unknown): string {
  let msg: string
  if (error instanceof Error) {
    msg = error.message
  } else if (error !== null && typeof error === 'object' && 'message' in error) {
    // PostgrestError do Supabase — objeto puro, não instância de Error
    msg = String((error as { message: unknown }).message)
  } else {
    msg = String(error ?? '')
  }
  if (/plan_limit_exceeded/i.test(msg) || /Limite de \d+ conta/i.test(msg) || /Limite de \d+ inst/i.test(msg)) {
    return msg
  }
  return msg || 'Erro desconhecido'
}

// Logo Gmail oficial (G colorido) — SVG inline, sem dependência externa.
function GmailLogo({ size = 18, className = '' }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 256 193" width={size} height={(size * 193) / 256} className={className} aria-label="Gmail" role="img">
      <path d="M58.18 192.05V93.14L27.13 65.21 0 49.74v125.86c0 9.12 7.39 16.45 16.45 16.45h41.73z" fill="#4285F4"/>
      <path d="M197.82 192.05h41.73c9.12 0 16.45-7.39 16.45-16.45V49.74l-30.79 17.6-27.39 25.8v98.91z" fill="#34A853"/>
      <path d="M58.18 93.14L54.01 54.5l4.17-37.04L128 69.81l69.82-52.35 4.67 34.18-4.67 41.5L128 145.5z" fill="#EA4335"/>
      <path d="M197.82 17.46v75.68L256 49.74V25.6c0-22.4-25.57-35.16-43.45-21.72l-14.73 13.58z" fill="#FBBC04"/>
      <path d="M0 49.74l26.74 20.07L58.18 93.14V17.46L43.45 3.88C25.54-9.56 0 3.2 0 25.6v24.14z" fill="#C5221F"/>
    </svg>
  )
}

// ─── Email Configs ────────────────────────────────────────────

// Formato de hostname (domínio) ou IPv4 — validação de dado (UX, pega typo
// cedo com mensagem clara), não é a defesa de segurança real: o guard de
// SSRF de verdade roda no servidor no momento do envio (Fase 5 da
// mega-auditoria), aqui ou não.
const SMTP_HOST_RE = /^(([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+|(\d{1,3}\.){3}\d{1,3})$/

const smtpSchema = z.object({
  name: z.string().trim().min(1, 'Obrigatório'),
  smtp_host: z.string().trim().min(1, 'Obrigatório').regex(SMTP_HOST_RE, 'Host SMTP inválido — use um domínio (ex: smtp.gmail.com) ou IP'),
  smtp_port: z.coerce.number().int().min(1).max(65535),
  smtp_user: z.string().email('Email inválido'),
  smtp_password: z.string(),
  from_name: z.string().trim().min(1, 'Obrigatório'),
  from_email: z.string().email('Email inválido'),
})

type SmtpForm = z.infer<typeof smtpSchema>

function EmailSection() {
  const { org, plan, emailLimit } = useOrg()
  const qc = useQueryClient()
  const [showForm, setShowForm] = useState(false)
  const [showGmailWizard, setShowGmailWizard] = useState(false)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [editingConfig, setEditingConfig] = useState<DbEmailConfig | null>(null)
  const { confirm, dialog } = useAlertDialog()

  const { data: configs } = useQuery<DbEmailConfig[]>({
    queryKey: ['email-configs', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('email_configs').select('id, name, provider, smtp_host, smtp_port, smtp_user, from_name, from_email, is_verified, created_at, org_id').eq('org_id', org!.id).order('created_at')
      if (error) throw error
      return (data ?? []) as DbEmailConfig[]
    },
    enabled: !!org?.id,
  })

  // Fase 5 da mega-auditoria (ALTO): esta tela (a que o usuário de verdade
  // usa) nunca assinava Realtime pra email_configs — só a versão admin
  // (AdminOrgDetail.tsx) tinha isso. Fora da janela de polling do QR code,
  // uma mudança de status (ex.: verificação de outra aba/dispositivo) só
  // aparecia com reload manual.
  useEffect(() => {
    if (!org?.id) return
    const ch = supabase
      .channel(`connections-email-${org.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'email_configs', filter: `org_id=eq.${org.id}` }, () => {
        qc.invalidateQueries({ queryKey: ['email-configs', org.id] })
      })
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [org?.id, qc])

  const { register, handleSubmit, formState: { errors, isSubmitting }, reset, setError } = useForm<SmtpForm>({
    resolver: zodResolver(smtpSchema),
    defaultValues: { smtp_port: 587 },
  })

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('email_configs').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['email-configs'] })
      toast.success('Conta removida')
    },
    onError: () => toast.error('Erro ao remover conta'),
  })

  function startEdit(c: DbEmailConfig) {
    setEditingConfig(c)
    setShowForm(true)
    reset({
      name: c.name,
      smtp_host: c.smtp_host ?? '',
      smtp_port: c.smtp_port ?? 587,
      smtp_user: c.smtp_user ?? '',
      smtp_password: '',
      from_name: c.from_name ?? '',
      from_email: c.from_email ?? '',
    })
  }

  async function onSubmit(data: SmtpForm) {
    if (editingConfig) {
      // Achado 15.9: a duplicidade de smtp_user só era checada na criação —
      // editar uma conta existente podia colidir o usuário/from_email com
      // outra já salva na mesma org sem nenhum aviso.
      const userLowerEdit = data.smtp_user.trim().toLowerCase()
      if (configs?.some(c => c.id !== editingConfig.id && c.smtp_user?.toLowerCase() === userLowerEdit)) {
        toast.error('Esta conta de email já está conectada nesta organização.')
        return
      }
      // UPDATE — senha é opcional; se vazia, mantém a atual
      const updateData: Record<string, unknown> = {
        name: data.name,
        smtp_host: data.smtp_host,
        smtp_port: data.smtp_port,
        smtp_user: data.smtp_user,
        from_name: data.from_name,
        from_email: data.from_email,
        is_verified: false,
      }
      if (data.smtp_password.trim()) {
        updateData.smtp_password = data.smtp_password
      }
      const { error } = await supabase.from('email_configs').update(updateData).eq('id', editingConfig.id)
      if (error) {
        toast.error(friendlyLimitError(error))
        return
      }
      qc.invalidateQueries({ queryKey: ['email-configs'] })
      reset()
      setShowForm(false)
      setEditingConfig(null)
      toast.success('Conta atualizada. Clique em "Testar" para verificar a conexão.')
      return
    }

    // CREATE
    if (!data.smtp_password.trim()) {
      setError('smtp_password', { message: 'Obrigatório' })
      return
    }
    const userLower = data.smtp_user.trim().toLowerCase()
    if (configs?.some(c => c.smtp_user?.toLowerCase() === userLower)) {
      toast.error('Esta conta de email já está conectada nesta organização.')
      return
    }
    const { error } = await supabase.from('email_configs').insert({
      org_id: org!.id,
      name: data.name,
      provider: 'smtp',
      smtp_host: data.smtp_host,
      smtp_port: data.smtp_port,
      smtp_user: data.smtp_user,
      smtp_password: data.smtp_password,
      from_name: data.from_name,
      from_email: data.from_email,
      is_verified: false,
    })
    if (error) {
      toast.error(friendlyLimitError(error))
      return
    }
    qc.invalidateQueries({ queryKey: ['email-configs'] })
    reset()
    setShowForm(false)
    toast.success('Conta salva. Clique em "Testar" para verificar a conexão.')
  }

  async function testConnection(config: DbEmailConfig) {
    setTestingId(config.id)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Sessão expirada')

      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
      const res = await fetch(`${supabaseUrl}/functions/v1/test-smtp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
          'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({ config_id: config.id }),
      })

      const json = await res.json()
      if (json.ok) {
        toast.success('Conexão SMTP verificada com sucesso!')
        qc.invalidateQueries({ queryKey: ['email-configs'] })
      } else {
        toast.error(json.error ?? 'Falha na conexão SMTP')
        qc.invalidateQueries({ queryKey: ['email-configs'] })
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Erro ao testar conexão')
    } finally {
      setTestingId(null)
    }
  }

  const configCount = configs?.length ?? 0
  const atLimit = configCount >= emailLimit

  const PLAN_LABELS: Record<string, string> = { basico: 'Básico', inicial: 'Starter', pro: 'Pro', business: 'Business' }

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      {dialog}
      {/* Fase 17.6 (achado real via varredura de menu): sem flex-col no
          mobile, o botão "SMTP manual" ficava cortado fora da tela. */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-5 py-4 border-b">
        <div className="flex items-center gap-2">
          <div className="w-9 h-9 rounded-lg bg-brand-blue/10 flex items-center justify-center flex-shrink-0">
            <EnvelopeSimple size={18} className="text-brand-blue" weight="fill" />
          </div>
          <div>
            <p className="text-base font-semibold">Contas de Email</p>
            <p className="text-xs text-muted-foreground">
              {configCount} de {emailLimit} conta{emailLimit !== 1 ? 's' : ''} · plano {PLAN_LABELS[plan] ?? plan}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setShowGmailWizard(true)}
            disabled={atLimit}
            title={atLimit ? `Limite de ${emailLimit} conta${emailLimit !== 1 ? 's' : ''} atingido` : 'Conectar conta Gmail rapidamente'}
            className="gap-2"
          >
            <GmailLogo size={14} /> Conectar Gmail
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setEditingConfig(null)
              reset({ smtp_port: 587 })
              setShowForm(v => !v)
            }}
            disabled={atLimit && !showForm}
            title={atLimit && !showForm ? `Limite de ${emailLimit} conta${emailLimit !== 1 ? 's' : ''} atingido para o plano ${PLAN_LABELS[plan] ?? plan}` : 'Adicionar conta SMTP manual'}
          >
            <Plus size={14} />
            SMTP manual
          </Button>
        </div>
      </div>

      <GmailWizard
        open={showGmailWizard}
        onClose={() => setShowGmailWizard(false)}
        orgId={org?.id ?? null}
        existingEmails={configs?.map(c => c.smtp_user?.toLowerCase() ?? '') ?? []}
        onConnected={() => {
          qc.invalidateQueries({ queryKey: ['email-configs'] })
        }}
      />

      <div className="p-5 space-y-4">
        {/* Aviso 1 — limite de envio do provedor */}
        <div className="flex items-start gap-3 p-3.5 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-xl">
          <Warning size={16} weight="fill" className="text-amber-600 flex-shrink-0 mt-0.5" />
          <div className="text-xs text-amber-800 dark:text-amber-400 space-y-0.5">
            <p className="font-bold">Limite de envios do provedor</p>
            <p>Provedores de e-mail limitam quantos e-mails você pode enviar por dia, semana ou mês. Ao atingir esse limite, o provedor recusa novos envios e a campanha é pausada automaticamente — basta aguardar a renovação do limite ou conectar outra conta de e-mail.</p>
          </div>
        </div>

        {/* Aviso 2 — entrega / spam */}
        <div className="flex items-start gap-3 p-3.5 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800 rounded-xl">
          <ShieldCheck size={16} weight="fill" className="text-brand-blue flex-shrink-0 mt-0.5" />
          <div className="text-xs text-blue-800 dark:text-blue-300 space-y-0.5">
            <p className="font-bold">Entrega na caixa de entrada</p>
            <p>Se um e-mail cair na pasta de spam, isso depende da reputação do seu domínio e do seu servidor SMTP — não da DizPara. Para melhorar a entrega, configure a autenticação do seu domínio (SPF, DKIM e DMARC) no seu provedor e evite termos comumente sinalizados como spam no conteúdo.</p>
          </div>
        </div>

        {atLimit && !showForm && (
          <div className="flex items-center gap-2 p-3 bg-amber-500/10 border border-amber-500/20 rounded-lg text-xs text-amber-700 dark:text-amber-400">
            <Warning size={14} weight="fill" />
            Limite de {emailLimit} conta{emailLimit !== 1 ? 's' : ''} de email atingido para o plano {PLAN_LABELS[plan] ?? plan}. Remova uma existente ou faça upgrade.
          </div>
        )}

        {configs?.map(c => {
          const isGmail   = c.provider === 'gmail'   || /smtp\.gmail\.com/i.test(c.smtp_host ?? '')
          const isOutlook = c.provider === 'outlook' || /smtp\.office365\.com|smtp-mail\.outlook\.com/i.test(c.smtp_host ?? '')
          return (
          <div key={c.id} className={[
            'flex items-center gap-3 p-4 rounded-xl border transition-colors',
            isGmail   ? 'bg-red-50/40 dark:bg-red-950/10 border-red-200/60 dark:border-red-900/30 hover:bg-red-50/70 dark:hover:bg-red-950/20' :
            isOutlook ? 'bg-blue-50/40 dark:bg-blue-950/10 border-blue-200/60 dark:border-blue-900/30 hover:bg-blue-50/70 dark:hover:bg-blue-950/20' :
            'bg-muted/20 hover:bg-muted/40',
          ].join(' ')}>
            <div className={[
              'w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0',
              isGmail || isOutlook ? 'bg-white border border-zinc-200 dark:bg-zinc-100' : 'bg-brand-blue/10',
            ].join(' ')}>
              {isGmail ? <GmailLogo size={18} /> :
               <EnvelopeSimple size={16} className="text-brand-blue" weight="fill" />}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <p className="text-sm font-medium truncate">{c.name}</p>
                {isGmail && (
                  <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/30">
                    Gmail
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground truncate">{c.from_email} · {c.smtp_host}:{c.smtp_port}</p>
            </div>
            {c.is_verified
              ? <Badge variant="success" className="text-[10px]"><CheckCircle size={10} /> Verificado</Badge>
              : <Badge variant="warning" className="text-[10px]">Não verificado</Badge>
            }
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-xs gap-1"
              onClick={() => testConnection(c)}
              disabled={testingId === c.id}
            >
              {testingId === c.id
                ? <CircleNotch size={12} className="animate-spin" />
                : <ShieldCheck size={12} />
              }
              Testar
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-muted-foreground hover:text-foreground"
              onClick={() => startEdit(c)}
              title="Editar conexão"
            >
              <PencilSimple size={14} />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-muted-foreground hover:text-destructive"
              onClick={() => confirm({
                title: `Remover "${c.name}"?`,
                description: 'Campanhas de email que usam esta conta não poderão mais ser enviadas.',
                confirmLabel: 'Remover',
                onConfirm: () => deleteMutation.mutate(c.id),
              })}
            >
              <Trash size={14} />
            </Button>
          </div>
          )
        })}

        {configs?.length === 0 && !showForm && (
          <div className="text-center py-6 text-sm text-muted-foreground">
            <EnvelopeSimple size={28} className="mx-auto mb-2 opacity-30" />
            <p>Nenhuma conta configurada</p>
            <p className="text-xs mt-1">Adicione uma conta SMTP para enviar campanhas de email</p>
          </div>
        )}

        {showForm && (
          <form onSubmit={handleSubmit(onSubmit)} className="border rounded-xl p-4 space-y-3 bg-muted/20">
            <p className="text-sm font-semibold">{editingConfig ? `Editar: ${editingConfig.name}` : 'Nova conta SMTP'}</p>

            <div className="space-y-1.5">
              <Label htmlFor="name">Nome da conta</Label>
              <Input id="name" {...register('name')} placeholder="Ex: Gmail Empresa" />
              {errors.name && <p className="text-xs text-destructive">{errors.name.message}</p>}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="from_name">Nome do remetente</Label>
                <Input id="from_name" {...register('from_name')} placeholder="Minha Empresa" />
                {errors.from_name && <p className="text-xs text-destructive">{errors.from_name.message}</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="from_email">Email do remetente</Label>
                <Input id="from_email" {...register('from_email')} placeholder="noreply@empresa.com" />
                {errors.from_email && <p className="text-xs text-destructive">{errors.from_email.message}</p>}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="smtp_host">Servidor SMTP</Label>
                <Input id="smtp_host" {...register('smtp_host')} placeholder="smtp.gmail.com" />
                {errors.smtp_host && <p className="text-xs text-destructive">{errors.smtp_host.message}</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="smtp_port">Porta</Label>
                <Input id="smtp_port" type="number" {...register('smtp_port')} placeholder="587" />
                {errors.smtp_port && <p className="text-xs text-destructive">{errors.smtp_port.message}</p>}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="smtp_user">Usuário</Label>
                <Input id="smtp_user" {...register('smtp_user')} placeholder="seu@email.com" />
                {errors.smtp_user && <p className="text-xs text-destructive">{errors.smtp_user.message}</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="smtp_password">
                  Senha / App Password
                  {editingConfig && <span className="ml-1 text-muted-foreground font-normal">(deixe em branco para manter)</span>}
                </Label>
                <Input id="smtp_password" type="password" autoComplete="new-password" {...register('smtp_password')} placeholder={editingConfig ? '••••••••' : '••••••••'} />
                {errors.smtp_password && <p className="text-xs text-destructive">{errors.smtp_password.message}</p>}
              </div>
            </div>

            <div className="flex gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" onClick={() => { setShowForm(false); setEditingConfig(null); reset() }} className="flex-1">
                Cancelar
              </Button>
              <Button type="submit" size="sm" disabled={isSubmitting} className="flex-1">
                {isSubmitting ? <CircleNotch size={14} className="animate-spin" /> : null}
                {editingConfig ? 'Salvar alterações' : 'Salvar conta'}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

// ─── Gmail Wizard ─────────────────────────────────────────────
// Conecta uma conta Gmail via SMTP usando "Senha de app" (app password).
// Por que não OAuth: o escopo gmail.send é "restricted" no Google — exige
// verificação CASA Tier 2 (semanas, audit pago). App password roda já hoje
// pra qualquer conta com 2FA ativo. Limite: ~500 envios/dia (free) ou
// ~2000/dia (Workspace) — bem menor que provedores SMTP dedicados.
// O usuário precisa ter 2FA ativo, senão Google não libera senha de app.

function GmailWizard({
  open, onClose, orgId, existingEmails = [], onConnected,
}: {
  open: boolean
  onClose: () => void
  orgId: string | null
  existingEmails?: string[]
  onConnected: () => void
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [appPassword, setAppPassword] = useState('')
  const [showPwd, setShowPwd] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  // Bug fix: guarda o id criado pra fazer UPDATE em vez de INSERT
  // se o usuário corrigir a senha e clicar "Conectar" de novo após falha
  // no test-smtp. Sem isso, cada retry criava uma conta duplicada.
  const [createdId, setCreatedId] = useState<string | null>(null)

  function reset() {
    setStep(1); setDisplayName(''); setEmail(''); setAppPassword('')
    setShowPwd(false); setSubmitting(false); setSubmitError(null)
    setCreatedId(null)
  }

  function handleClose() {
    if (submitting) return
    reset(); onClose()
  }

  // Strip CR/LF defensivamente — displayName vira `from_name` que entra em
  // header SMTP. Nodemailer escapa, mas defesa em profundidade contra
  // CRLF injection (paste de "Vendas\r\nBcc: x@y" injetaria header extra
  // em libs vulneráveis).
  function sanitizeHeader(v: string): string {
    return v.replace(/[\r\n\t\0]/g, '').trim()
  }

  const emailTrim = email.trim().toLowerCase()
  // Regex mais estrita: exige TLD com pelo menos 2 letras. Aceita gmail.com,
  // googlemail.com e Workspace custom domains (foo@empresa.com.br) — todos
  // funcionam via Gmail SMTP com app password.
  const isValidEmail = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(emailTrim)
  // Senha de app do Google: 16 chars alfanum (Google mostra com espaços a cada 4).
  // Vamos aceitar com ou sem espaços — strip antes de salvar.
  const cleanPwd = appPassword.replace(/\s+/g, '')
  // Aceita maiúsculas/números defensivamente caso o formato mude no futuro —
  // o teste SMTP real é quem decide se vai funcionar.
  const isValidPwd = cleanPwd.length === 16 && /^[A-Za-z0-9]{16}$/.test(cleanPwd)
  const cleanName = sanitizeHeader(displayName)
  const isValidName = cleanName.length > 0 && cleanName.length <= 80

  async function submit() {
    if (!orgId) { setSubmitError('Organização não carregada'); return }
    if (!isValidEmail || !isValidPwd || !isValidName) {
      setSubmitError('Preencha todos os campos corretamente')
      return
    }
    if (!createdId && existingEmails.includes(emailTrim)) {
      setSubmitError('Esta conta Gmail já está conectada nesta organização.')
      return
    }
    setSubmitError(null)
    setSubmitting(true)
    try {
      let configId: string

      if (createdId) {
        // Retry após falha — UPDATE em vez de criar duplicata
        const { data: updated, error: updErr } = await supabase
          .from('email_configs')
          .update({
            name: cleanName,
            smtp_user: emailTrim,
            smtp_password: cleanPwd,
            from_name: cleanName,
            from_email: emailTrim,
            is_verified: false,
          })
          .eq('id', createdId)
          .eq('org_id', orgId) // defesa em profundidade: garante escopo da org
          .select('id')
          .single()
        if (updErr || !updated) {
          // Se UPDATE falhou (RLS, registro deletado por outro tab, etc),
          // resetamos createdId pra próxima tentativa fazer INSERT
          setCreatedId(null)
          throw new Error(updErr?.message ?? 'Falha ao atualizar conta')
        }
        configId = updated.id
      } else {
        const { data: inserted, error: insErr } = await supabase
          .from('email_configs')
          .insert({
            org_id: orgId,
            name: cleanName,
            provider: 'gmail',
            smtp_host: 'smtp.gmail.com',
            smtp_port: 587,
            smtp_user: emailTrim,
            smtp_password: cleanPwd,
            from_name: cleanName,
            from_email: emailTrim,
            is_verified: false,
          })
          .select('id')
          .single()
        if (insErr || !inserted) {
          // Pode ser limite do plano (trigger 031). Mensagem ja vem amigavel.
          throw new Error(friendlyLimitError(insErr) || 'Falha ao salvar conta')
        }
        configId = inserted.id
        setCreatedId(configId)
      }

      // Testa imediatamente — Gmail rejeita app password errado ou 2FA off
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Sessão expirada')
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
      const res = await fetch(`${supabaseUrl}/functions/v1/test-smtp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
          'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({ config_id: configId }),
      })

      // Network/parse safety: se backend devolver HTML/500, res.json() trava.
      let json: { ok?: boolean; error?: string }
      try {
        json = await res.json()
      } catch {
        throw new Error(`Backend retornou resposta inválida (HTTP ${res.status}). Tente "Testar" na conta criada pra reverificar.`)
      }

      if (!json.ok) {
        const friendly =
          /credenc|auth|535|invalid login/i.test(json.error ?? '')
            ? 'Gmail rejeitou as credenciais. Confira: (1) 2FA ativado na conta Google, (2) você está usando a senha de app de 16 caracteres (não a senha normal do Gmail).'
            : json.error ?? 'Falha ao testar conexão Gmail'
        setSubmitError(friendly)
        // Conta fica como is_verified=false. Usuário pode corrigir senha
        // e clicar "Conectar" de novo — agora vai fazer UPDATE no mesmo
        // registro (sem duplicar).
        onConnected()
        return
      }

      toast.success(`Gmail conectado: ${emailTrim}`)
      onConnected()
      handleClose()
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : 'Erro inesperado')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && handleClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <GmailLogo size={20} /> Conectar Gmail
          </DialogTitle>
        </DialogHeader>

        {/* Stepper */}
        <div className="flex items-center gap-1.5 mb-1">
          {[1, 2, 3].map(n => (
            <div
              key={n}
              className={`flex-1 h-1 rounded-full transition-colors ${n <= step ? 'bg-brand-blue' : 'bg-muted'}`}
            />
          ))}
        </div>
        <p className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider">
          Passo {step} de 3
        </p>

        {step === 1 && (
          <div className="space-y-3">
            <h3 className="text-base font-semibold">Por que precisa de "senha de app"?</h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              O Google não permite que serviços externos como a DizPara usem sua senha normal do Gmail por motivos de segurança. No lugar disso, você cria uma <strong>senha de app</strong> — uma senha de 16 caracteres exclusiva pra DizPara, que pode ser revogada a qualquer momento sem afetar sua conta.
            </p>
            <div className="bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3 space-y-1.5">
              <p className="text-xs font-bold text-amber-800 dark:text-amber-400 flex items-center gap-1.5">
                <Warning size={12} weight="fill" /> Requisito do Google
              </p>
              <p className="text-[11px] text-amber-800 dark:text-amber-400 leading-relaxed">
                Sua conta Google precisa ter a <strong>Verificação em duas etapas (2FA)</strong> ativada — senão o Google não libera criar senha de app. Se ainda não tem, ative em <a href="https://myaccount.google.com/security" target="_blank" rel="noopener noreferrer" className="text-brand-blue underline">myaccount.google.com/security</a>.
              </p>
            </div>
            <div className="bg-zinc-50 dark:bg-zinc-900/40 border rounded-lg p-3 space-y-1">
              <p className="text-[11px] font-semibold">Limite de envios</p>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Gmail gratuito: ~<strong>500 e-mails/dia</strong>. Workspace: ~<strong>2000 e-mails/dia</strong>. Acima disso o Google bloqueia temporariamente — a DizPara pausa a campanha automaticamente.
              </p>
            </div>
            <div className="flex justify-between gap-2 pt-1">
              <Button variant="ghost" size="sm" onClick={handleClose}>Cancelar</Button>
              <Button size="sm" onClick={() => setStep(2)} className="gap-1">
                Próximo <ArrowRight size={12} />
              </Button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <h3 className="text-base font-semibold">Gere a senha de app no Google</h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Abra a página de senhas de app do Google em uma nova aba e copie a senha que aparecer.
            </p>
            <a
              href="https://myaccount.google.com/apppasswords"
              target="_blank"
              rel="noopener noreferrer"
              className="block bg-brand-blue/5 border border-brand-blue/30 rounded-lg p-3 hover:bg-brand-blue/10 transition-colors group"
            >
              <p className="text-xs font-semibold text-brand-blue flex items-center gap-1.5">
                Abrir myaccount.google.com/apppasswords
                <CaretRight size={11} className="group-hover:translate-x-0.5 transition-transform" />
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Faça login com a conta Gmail que você quer conectar.
              </p>
            </a>
            <ol className="text-xs space-y-2 text-zinc-700 dark:text-zinc-300 list-decimal pl-4 leading-relaxed">
              <li>Em <strong>"Nome do app"</strong>, digite <span className="font-mono bg-muted px-1.5 py-0.5 rounded">DizPara</span> e clique em <strong>Criar</strong>.</li>
              <li>O Google vai mostrar uma senha de <strong>16 caracteres</strong> com espaços a cada 4 (ex: <span className="font-mono bg-muted px-1.5 py-0.5 rounded">abcd efgh ijkl mnop</span>).</li>
              <li>Copie essa senha — você vai colar no próximo passo. Não precisa salvar em outro lugar; se perder, gera outra.</li>
            </ol>
            <p className="text-[11px] text-muted-foreground italic">
              Não está vendo a opção de senha de app? Verifique se a Verificação em duas etapas está ativa em <a href="https://myaccount.google.com/security" target="_blank" rel="noopener noreferrer" className="text-brand-blue underline">myaccount.google.com/security</a>.
            </p>
            <div className="flex justify-between gap-2 pt-1">
              <Button variant="ghost" size="sm" onClick={() => setStep(1)} className="gap-1">
                <ArrowLeft size={12} /> Voltar
              </Button>
              <Button size="sm" onClick={() => setStep(3)} className="gap-1">
                Já copiei a senha <ArrowRight size={12} />
              </Button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3">
            <h3 className="text-base font-semibold">Cole as informações</h3>
            <div className="space-y-1.5">
              <Label htmlFor="gmail-name">Apelido pra essa conta</Label>
              <Input
                id="gmail-name"
                value={displayName}
                onChange={e => setDisplayName(e.target.value)}
                placeholder="Ex: Vendas Pessoal, Marketing Empresa"
                autoFocus
                disabled={submitting}
              />
              <p className="text-[10px] text-muted-foreground">Vai aparecer como nome do remetente nos e-mails enviados.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="gmail-email">E-mail Gmail</Label>
              <Input
                id="gmail-email"
                type="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="voce@gmail.com"
                autoComplete="email"
                spellCheck={false}
                disabled={submitting}
              />
              {email.trim() && !isValidEmail && (
                <p className="text-[11px] text-destructive">E-mail inválido</p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="gmail-pwd">Senha de app (16 caracteres)</Label>
              <div className="flex gap-1">
                <Input
                  id="gmail-pwd"
                  type={showPwd ? 'text' : 'password'}
                  value={appPassword}
                  onChange={e => setAppPassword(e.target.value)}
                  placeholder="abcd efgh ijkl mnop"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono flex-1"
                  disabled={submitting}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setShowPwd(v => !v)}
                  title={showPwd ? 'Ocultar' : 'Mostrar'}
                  disabled={submitting}
                >
                  {showPwd ? <EyeSlash size={12} /> : <Eye size={12} />}
                </Button>
              </div>
              {appPassword.trim() && !isValidPwd && (
                <p className="text-[11px] text-destructive">
                  Esperava 16 letras (com ou sem espaços). Você digitou {cleanPwd.length} caractere{cleanPwd.length !== 1 ? 's' : ''}.
                </p>
              )}
              <p className="text-[10px] text-muted-foreground">A senha fica protegida por isolamento de organização (RLS) e nunca aparece pra outros usuários. Você pode revogar a qualquer momento em <span className="font-mono">myaccount.google.com/apppasswords</span>.</p>
            </div>

            {submitError && (
              <div className="bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-800 rounded-lg p-3 text-xs text-red-700 dark:text-red-400">
                <p className="font-semibold flex items-center gap-1.5"><XCircle size={12} weight="fill" /> Não conectou</p>
                <p className="mt-1 leading-relaxed">{submitError}</p>
              </div>
            )}

            <div className="flex justify-between gap-2 pt-1">
              <Button variant="ghost" size="sm" onClick={() => setStep(2)} disabled={submitting} className="gap-1">
                <ArrowLeft size={12} /> Voltar
              </Button>
              <Button
                size="sm"
                onClick={submit}
                disabled={submitting || !isValidEmail || !isValidPwd || !isValidName}
                className="gap-1.5"
              >
                {submitting ? <CircleNotch size={12} className="animate-spin" /> : <GmailLogo size={12} />}
                {submitting ? 'Testando…' : 'Conectar'}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

// ─── WhatsApp Instances ───────────────────────────────────────

const waSchema = z.object({
  instance_name: z.string().min(2, 'Mínimo 2 caracteres').regex(/^[a-zA-Z0-9_-]+$/, 'Apenas letras, números, _ e -'),
})

type WaForm = z.infer<typeof waSchema>

type QrState = { instance_id: string; qr_base64: string | null; qr_code: string | null }

// Botão de teste MÍNIMO e TEMPORÁRIO pra WhatsApp API Oficial (Fase 1,
// Task 3 do plano 2026-09-18-whatsapp-api-oficial-fase1-conexao-plan.md).
// Sem card dedicado, sem badge de provedor, sem estimativa de custo -- só o
// suficiente pra provar que o fluxo de Embedded Signup funciona ponta a
// ponta. A Fase 6 substitui isso pelo componente completo
// (OfficialConnectionCard, ProviderBadge).
//
// Allowlist exata de origem pro listener de `postMessage` do Embedded
// Signup -- revisão de qualidade (pós-commit d9c789e) achou que
// `event.origin.endsWith('facebook.com')` tem bypass real: um domínio como
// `https://attacker-facebook.com` também termina em "facebook.com" e
// passaria na checagem. `includes` numa allowlist de origem exata fecha
// isso. As duas origens documentadas pelo próprio fluxo de Embedded Signup
// da Meta (o popup pode ser servido por qualquer uma das duas conforme o
// dispositivo/sessão do usuário).
const ALLOWED_META_ORIGINS = ['https://www.facebook.com', 'https://web.facebook.com']

// Carrega o SDK JS da Meta sob demanda (nunca no load da página) -- só
// quando o usuário de fato clica no botão de teste.
function loadMetaSdk(): Promise<void> {
  return new Promise((resolve, reject) => {
    if ((window as unknown as { FB?: unknown }).FB) { resolve(); return }
    const script = document.createElement('script')
    script.src = 'https://connect.facebook.net/en_US/sdk.js'
    script.async = true
    script.onload = () => {
      const FB = (window as unknown as { FB: { init: (opts: Record<string, unknown>) => void } }).FB
      FB.init({ appId: import.meta.env.VITE_META_APP_ID, version: 'v21.0' })
      resolve()
    }
    script.onerror = () => reject(new Error('Falha ao carregar SDK da Meta'))
    document.body.appendChild(script)
  })
}

function WhatsAppSection() {
  const { org, plan, canUseWhatsApp, whatsappLimit } = useOrg()
  const qc = useQueryClient()
  const [showForm, setShowForm] = useState(false)
  const [qrState, setQrState] = useState<QrState | null>(null)
  const [connectingId, setConnectingId] = useState<string | null>(null)
  const [webhookRegisteringId, setWebhookRegisteringId] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  // Fase 1 da API oficial do WhatsApp (Task 3) -- botão de teste mínimo,
  // ver comentário de loadMetaSdk() acima.
  const [metaConnecting, setMetaConnecting] = useState(false)
  const pollingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const { confirm, dialog } = useAlertDialog()

  useEffect(() => {
    return () => {
      if (pollingIntervalRef.current) clearInterval(pollingIntervalRef.current)
    }
  }, [])

  const { data: instances, refetch: refetchInstances } = useQuery<DbWhatsAppInstance[]>({
    queryKey: ['whatsapp-instances', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('whatsapp_instances').select('*').eq('org_id', org!.id).order('created_at')
      if (error) throw error
      return (data ?? []) as DbWhatsAppInstance[]
    },
    enabled: !!org?.id,
  })

  // Fase 5 da mega-auditoria (ALTO): fora da janela de polling do QR code
  // (startPolling, até 120s), esta tela nunca atualizava status sozinha —
  // uma desconexão real (chip caiu no celular) só aparecia com reload
  // manual. Dado que esta mesma tela já tem avisos de anti-ban sobre
  // reconexão recente, status impreciso tem custo operacional real.
  useEffect(() => {
    if (!org?.id) return
    const ch = supabase
      .channel(`connections-whatsapp-${org.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'whatsapp_instances', filter: `org_id=eq.${org.id}` }, () => {
        qc.invalidateQueries({ queryKey: ['whatsapp-instances', org.id] })
      })
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [org?.id, qc])

  // Alerta de saúde: verifica score crítico, dias consecutivos de disparo e reconexão recente
  const connectedIds = (instances ?? []).filter(i => i.status === 'connected').map(i => i.id)
  const { data: healthAlerts } = useQuery<{
    hasCritical: boolean       // score < 50 — risco alto
    hasConsecutive: boolean    // active_days_7d >= 5 — padrão de dias seguidos
    hasRecentReconnect: boolean // reconnected < 2h — possível ban/restrição
    maxActiveDays: number
  }>({
    queryKey: ['instances-health-alert', ...connectedIds],
    queryFn: async () => {
      let hasCritical = false
      let hasConsecutive = false
      let hasRecentReconnect = false
      let maxActiveDays = 0
      for (const id of connectedIds) {
        const { data } = await supabase.rpc('get_instance_health' as never, { p_instance_id: id } as never)
        if (!data) continue
        const h = data as { score?: number; active_days_7d?: number; recently_reconnected?: boolean }
        if (h.score != null && h.score < 50) hasCritical = true
        if ((h.active_days_7d ?? 0) >= 5) hasConsecutive = true
        if (h.recently_reconnected) hasRecentReconnect = true
        if ((h.active_days_7d ?? 0) > maxActiveDays) maxActiveDays = h.active_days_7d ?? 0
      }
      return { hasCritical, hasConsecutive, hasRecentReconnect, maxActiveDays }
    },
    enabled: connectedIds.length > 0,
    staleTime: 60_000,
    refetchInterval: 60_000,
  })

  // Fase 6.5.2 do plano Anti-ban v3: distinguir "rede" de "ban" na UI. Uma
  // sonda de conectividade (cron a cada 15min, ver check-asn-connectivity)
  // detecta throttling do ASN da VPS pela Meta — um efeito de rede
  // documentado, sem relação com banimento de conta. Sem isso, o cliente vê
  // instâncias caindo/reconectando e conclui que perdeu o número.
  const { data: asnStatus } = useQuery<{ degraded: boolean; checks_last_30min: number; last_ok_at: string | null }>({
    queryKey: ['asn-connectivity-status'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_asn_connectivity_status' as never)
      if (error) throw error
      return data as { degraded: boolean; checks_last_30min: number; last_ok_at: string | null }
    },
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
  })

  // Bloco F (Task 2): custo do ciclo + aviso de pagamento pra instâncias
  // meta_official. Decisão de arquitetura do plano do Bloco F: sem RPC nova
  // (volume baixíssimo, canal pré-lançamento) — agrega client-side sobre
  // whatsapp_official_usage_log (RLS já libera SELECT pra própria org).
  const metaInstanceIds = (instances ?? []).filter(i => i.provider === 'meta_official').map(i => i.id)
  const { data: metaOfficialExtra } = useQuery<{
    costUsdByInstance: Record<string, number>
    billingIssueByInstance: Record<string, boolean>
  }>({
    queryKey: ['whatsapp-meta-official-extra', org?.id, ...metaInstanceIds],
    queryFn: async () => {
      const now = new Date()
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).toISOString()
      const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString()

      const [usageResult, billingResult] = await Promise.all([
        supabase
          .from('whatsapp_official_usage_log')
          .select('instance_id, cost_usd')
          .in('instance_id', metaInstanceIds)
          .gte('created_at', startOfMonth),
        // error_kind='billing_not_configured' só é gravado em campaign_recipients
        // (única tabela com essa coluna — confirmado por pesquisa, migration
        // 029) — envios avulsos fora de campanha não têm onde esse erro ficar
        // registrado hoje, limitação real desta detecção.
        supabase
          .from('campaign_recipients')
          .select('whatsapp_instance_id')
          .in('whatsapp_instance_id', metaInstanceIds)
          .eq('error_kind', 'billing_not_configured')
          .gte('created_at', sevenDaysAgo),
      ])
      if (usageResult.error) throw usageResult.error
      if (billingResult.error) throw billingResult.error

      const costUsdByInstance: Record<string, number> = {}
      for (const row of usageResult.data ?? []) {
        if (!row.instance_id) continue
        costUsdByInstance[row.instance_id] = (costUsdByInstance[row.instance_id] ?? 0) + Number(row.cost_usd ?? 0)
      }
      const billingIssueByInstance: Record<string, boolean> = {}
      for (const row of billingResult.data ?? []) {
        if (row.whatsapp_instance_id) billingIssueByInstance[row.whatsapp_instance_id] = true
      }
      return { costUsdByInstance, billingIssueByInstance }
    },
    enabled: metaInstanceIds.length > 0,
    staleTime: 60_000,
  })

  // Fase B (Task B1): consumo APROXIMADO de mensagens de serviço do mês
  // corrente por WABA, via get_org_service_message_usage (migration 539) --
  // conta pelo NOSSO outbound (whatsapp_messages.variant='free'), não pela
  // fatura real da Meta. Serve só pra dar visibilidade/alerta ao cliente da
  // cota grátis de 1.000 mensagens/mês, nunca deve ser apresentado como
  // valor exato ou cobrança oficial (ver comentário da própria RPC).
  const { data: serviceUsage } = useQuery({
    queryKey: ['meta-service-message-usage', org?.id],
    queryFn: async () => {
      if (!org?.id) return []
      const { data, error } = await supabase.rpc('get_org_service_message_usage' as never, { p_org_id: org.id } as never)
      if (error) throw error
      return data as { instance_id: string; instance_name: string; service_messages_this_month: number; free_quota_remaining_estimate: number }[]
    },
    enabled: !!org?.id,
    staleTime: 60_000,
  })

  // Reconciliação automática: ao carregar a página, pra cada instância
  // marcada como 'connected' ou 'qr_pending' no banco, perguntamos pra
  // Evolution o estado REAL. Se ela diz que caiu (ou foi excluída lá),
  // o status no DizPara é atualizado pra 'disconnected'. Pra refresh manual
  // o usuário tem o botão de cada card.
  //
  // Fase 6.2.3 do plano Anti-ban v3: o guard original (`useRef`) só evitava
  // repetir dentro do MESMO mount — navegar pra outra página e voltar pra
  // /connections disparava 3 chamadas × N instâncias de novo, sem limite.
  // Persistido em localStorage com intervalo mínimo — a Evolution não muda
  // de estado tão rápido a ponto de justificar reconciliar de novo em menos
  // de 5 minutos.
  const reconciledRef = useRef(false)
  useEffect(() => {
    if (!instances || instances.length === 0 || reconciledRef.current || !org?.id) return
    const RECONCILE_MIN_INTERVAL_MS = 5 * 60 * 1000
    // Fase 29.5: a chave era global (sem org_id) — quem administra 2+ orgs
    // na mesma máquina suprimia a reconciliação real de uma org ao trocar de
    // conta dentro da janela de 5min, porque a chave era compartilhada.
    const reconcileKey = `wa_reconcile_last_run:${org.id}`
    const lastRunRaw = localStorage.getItem(reconcileKey)
    const lastRun = lastRunRaw ? Number(lastRunRaw) : 0
    if (Number.isFinite(lastRun) && Date.now() - lastRun < RECONCILE_MIN_INTERVAL_MS) {
      reconciledRef.current = true
      return
    }
    reconciledRef.current = true
    localStorage.setItem(reconcileKey, String(Date.now()))
    const evolutionCandidates = instances.filter(i =>
      i.provider === 'evolution' &&
      (i.status === 'connected' || i.status === 'qr_pending' || i.status === 'disconnected')
    )
    // Bloco 5 (Fase 3): paridade com Evolution -- revalida se o número Meta
    // ainda existe de verdade na Graph API. Só instâncias 'connected' (uma já
    // 'disconnected' não precisa reconfirmar todo carregamento de página).
    const metaCandidates = instances.filter(i => i.provider === 'meta_official' && i.status === 'connected')
    if (evolutionCandidates.length === 0 && metaCandidates.length === 0) return
    ;(async () => {
      let anyChanged = false
      for (const inst of evolutionCandidates) {
        try {
          // force_register=true para instâncias connected: garante que o webhook
          // na Evolution inclui o header de auth (fix para instâncias criadas sem ele)
          const r = await callEdge('check-whatsapp-status', {
            instance_id: inst.id,
            force_register: inst.status === 'connected',
          })
          if (r?.deleted || (r?.status && r.status !== inst.status)) anyChanged = true
        } catch {
          // Silencioso — não interrompe a UI por erro de reconciliação
        }
      }
      for (const inst of metaCandidates) {
        try {
          const r = await callEdge('check-whatsapp-status', { instance_id: inst.id, refresh_waba_health: true })
          if (r?.status && r.status !== inst.status) anyChanged = true
        } catch {
          // Silencioso — mesmo raciocínio do bloco Evolution acima
        }
      }
      if (anyChanged) refetchInstances()
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instances?.length, org?.id])

  const { register, handleSubmit, formState: { errors, isSubmitting }, reset } = useForm<WaForm>({
    resolver: zodResolver(waSchema),
  })

  async function callManage(
    action: 'delete' | 'logout' | 'restart' | 'connectionState' | 'rename',
    instance_id: string,
    extra?: Record<string, unknown>,
  ) {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) throw new Error('Sessão expirada')
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/manage-whatsapp-instance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`,
        'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
      },
      body: JSON.stringify({ action, instance_id, ...extra }),
    })
    const json = await res.json()
    if (!res.ok) throw new Error(json.error ?? `Erro ${res.status}`)
    return json
  }

  const deleteMutation = useMutation({
    mutationFn: (id: string) => callManage('delete', id),
    onSuccess: (_, id) => {
      invalidateWhatsappInstances(qc)
      toast.success('Número removido com sucesso')
      // Fecha o painel de QR e para o polling se pertenciam à instância removida
      setQrState(prev => {
        if (prev?.instance_id === id) {
          if (pollingIntervalRef.current) {
            clearInterval(pollingIntervalRef.current)
            pollingIntervalRef.current = null
          }
          return null
        }
        return prev
      })
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Erro ao remover instância'),
  })

  const logoutMutation = useMutation({
    mutationFn: (id: string) => callManage('logout', id),
    onSuccess: () => {
      invalidateWhatsappInstances(qc)
      toast.success('WhatsApp desconectado com sucesso')
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Erro ao desconectar'),
  })

  const restartMutation = useMutation({
    mutationFn: (id: string) => callManage('restart', id),
    onSuccess: (data: { deleted?: boolean }) => {
      invalidateWhatsappInstances(qc)
      if (data?.deleted) {
        toast.info('Instância removida — não existia mais na Evolution API.')
      } else {
        toast.success('Instância reiniciada')
      }
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Erro ao reiniciar'),
  })

  // Apelido puramente visual (migration 520) -- nunca chama Evolution/Meta,
  // por isso funciona igual pros dois provedores.
  const renameMutation = useMutation({
    mutationFn: (p: { id: string; display_name: string }) => callManage('rename', p.id, { display_name: p.display_name }),
    onSuccess: () => {
      invalidateWhatsappInstances(qc)
      setRenamingId(null)
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Erro ao renomear'),
  })

  async function callEdge(fn: string, body: Record<string, unknown>) {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) throw new Error('Sessão expirada')
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${fn}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`,
        'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
      },
      body: JSON.stringify(body),
    })
    const json = await res.json()
    if (!res.ok) {
      const err = new Error(json.error ?? `Erro ${res.status}`)
      // Detalhe opcional (ex.: instrução de resolução do erro de PIN da Meta)
      // -- anexado como propriedade extra em vez de mudar a assinatura de
      // Error, já que callEdge é usado por vários call sites que só leem
      // .message e não precisam saber desse campo.
      if (json.error_detail) (err as Error & { detail?: string }).detail = json.error_detail
      throw err
    }
    return json
  }

  // Fase 1 da API oficial do WhatsApp (Task 3 do plano) -- dispara o
  // Embedded Signup da Meta (FB.login), captura phone_number_id/waba_id do
  // postMessage WA_EMBEDDED_SIGNUP (formato confirmado via busca web em
  // 2026-09-18 contra a doc real de Embedded Signup da Meta e
  // implementações de terceiros que a espelham -- doc interativa da Meta
  // não exporta snippet em texto simples pra fetch automático, mesma
  // ressalva já registrada nas Tasks 1/2), e chama
  // meta-embedded-signup-callback com tudo junto.
  async function connectMetaOfficial() {
    if (metaConnecting) return

    // Checagem cedo pra não confundir "não configurado neste ambiente" com
    // "usuário cancelou" -- sem isso, faltando as env vars, o fluxo abre o
    // popup do FB.login sem config_id válido e o usuário só via a mensagem
    // genérica de cancelamento lá na frente, o que é enganoso.
    if (!import.meta.env.VITE_META_APP_ID || !import.meta.env.VITE_META_EMBEDDED_SIGNUP_CONFIG_ID) {
      toast.error('WhatsApp Oficial não configurado neste ambiente.')
      return
    }

    setMetaConnecting(true)

    try {
      await loadMetaSdk()
    } catch {
      toast.error('Não foi possível carregar o SDK da Meta. Verifique sua conexão e tente novamente.')
      setMetaConnecting(false)
      return
    }

    // O FB.login() só devolve o `code` OAuth -- phone_number_id/waba_id
    // chegam separadamente via postMessage enquanto o popup ainda está
    // aberto, por isso precisam ser capturados num listener à parte.
    let pendingData: { phone_number_id?: string; waba_id?: string } = {}
    // Guarda o ÚLTIMO evento WA_EMBEDDED_SIGNUP recebido (não só FINISH) --
    // é o que permite o callback do FB.login abaixo distinguir sucesso,
    // coexistência (ainda não suportada nesta versão), terminal sem número
    // utilizável, e cancelamento/erro real, em vez de tratar tudo que não
    // é FINISH como "incompleta" genérico.
    let lastSignupEvent: { type: string; errorMessage?: string } | null = null
    const messageHandler = (event: MessageEvent) => {
      // Allowlist exata (ver ALLOWED_META_ORIGINS acima) -- nunca
      // `endsWith`, que um domínio tipo "https://attacker-facebook.com"
      // passaria.
      if (!ALLOWED_META_ORIGINS.includes(event.origin)) return
      try {
        const data = JSON.parse(event.data)
        if (data.type !== 'WA_EMBEDDED_SIGNUP') return
        lastSignupEvent = { type: data.event, errorMessage: data.data?.error_message }
        // Bloco D: FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING (coexistência)
        // também precisa capturar o waba_id aqui -- é o único evento onde
        // ele chega (a Meta nunca manda phone_number_id nesse evento, só no
        // FINISH normal).
        if (data.event === 'FINISH' || data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
          pendingData = { phone_number_id: data.data?.phone_number_id, waba_id: data.data?.waba_id }
        }
      } catch {
        // Mensagens de outra origem/formato (a página da Meta manda várias
        // mensagens que não são o nosso JSON de interesse) -- ignorar.
      }
    }
    window.addEventListener('message', messageHandler)

    // Watchdog: se o usuário deixar o popup aberto e ocioso (trocar de aba,
    // minimizar, esquecer), o FB.login só invoca o callback quando o popup
    // fecha -- sem esse timeout, o botão ficava travado em "conectando..."
    // e o listener ficava registrado indefinidamente, sem caminho de
    // recuperação a não ser recarregar a página.
    const META_LOGIN_TIMEOUT_MS = 5 * 60 * 1000
    const timeoutId = setTimeout(() => {
      cleanup()
      toast.error('Tempo esgotado ao conectar com a Meta. Tente novamente.')
    }, META_LOGIN_TIMEOUT_MS)

    // Sempre remove o listener, cancela o watchdog e destrava o botão, não
    // importa como o fluxo termina (sucesso, cancelamento, erro de rede,
    // exceção síncrona do SDK, timeout) -- sem isso, cada clique
    // acumularia mais um listener de 'message' preso no window pra sempre.
    function cleanup() {
      window.removeEventListener('message', messageHandler)
      clearTimeout(timeoutId)
      setMetaConnecting(false)
    }

    try {
      const FB = (window as unknown as {
        FB: { login: (cb: (r: { authResponse?: { code?: string } }) => void, opts: Record<string, unknown>) => void }
      }).FB
      FB.login((response) => {
        const code = response.authResponse?.code

        // Coexistência (v4, Bloco D): o evento garante só waba_id, nunca
        // phone_number_id -- a Meta não manda o número direto nesse evento,
        // diferente do FINISH normal. O backend resolve o phone_number_id
        // sozinho (GET /{waba_id}/phone_numbers, Task 3 do plano) quando
        // recebe is_coexistence_signup=true.
        if (lastSignupEvent?.type === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
          const wabaId = pendingData.waba_id
          if (!code || !wabaId) {
            cleanup()
            toast.error('Não foi possível identificar a conta do WhatsApp Business. Tente novamente.')
            return
          }
          callEdge('meta-embedded-signup-callback', {
            code,
            waba_id: wabaId,
            is_coexistence_signup: true,
          })
            .then(() => {
              toast.success('WhatsApp conectado em modo coexistência -- você continua usando o WhatsApp Business App normalmente no celular.')
              invalidateWhatsappInstances(qc)
            })
            .catch((err: unknown) => {
              const msg = err instanceof Error ? err.message : ''
              // Mesmo tratamento de "Failed to fetch" do fluxo FINISH normal
              // logo abaixo -- é o texto genérico que o navegador lança
              // quando a conexão cai antes de qualquer resposta chegar.
              if (!msg || msg === 'Failed to fetch' || msg.toLowerCase().includes('networkerror')) {
                toast.error('Conexão com a Meta caiu no meio do fluxo', {
                  description: 'Tente novamente em alguns instantes.',
                  duration: 10000,
                })
              } else {
                const detail = (err as Error & { detail?: string })?.detail
                toast.error(msg, { description: detail, duration: 10000 })
              }
            })
            .finally(cleanup)
          return
        }

        // Terminais sem número utilizável -- não são erro do usuário, são
        // caminhos que a configuração v4 pode abrir dependendo dos
        // produtos habilitados nela (ex.: sem escopo de Cloud API).
        if (lastSignupEvent?.type && ['FINISH_ONLY_WABA', 'FINISH_OBO_MIGRATION', 'FINISH_GRANT_ONLY_API_ACCESS'].includes(lastSignupEvent.type)) {
          cleanup()
          toast.error('A Meta não retornou um número de telefone para conectar. Verifique a configuração do Embedded Signup no painel da Meta.')
          return
        }

        // Cancelamento/erro real reportado pela própria Meta -- mostra o
        // motivo quando ela manda um; CANCEL sem error_message é só o
        // usuário desistindo, sem toast (não é uma falha).
        if (lastSignupEvent?.type === 'CANCEL' || lastSignupEvent?.type === 'ERROR') {
          cleanup()
          if (lastSignupEvent.errorMessage) {
            toast.error(`Conexão com a Meta falhou: ${lastSignupEvent.errorMessage}`)
          }
          return
        }

        if (!code || !pendingData.phone_number_id || !pendingData.waba_id) {
          cleanup()
          toast.error('Conexão cancelada ou incompleta.')
          return
        }
        callEdge('meta-embedded-signup-callback', {
          code,
          phone_number_id: pendingData.phone_number_id,
          waba_id: pendingData.waba_id,
        })
          .then(() => {
            toast.success('WhatsApp Oficial conectado com sucesso!')
            invalidateWhatsappInstances(qc)
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : ''
            // "Failed to fetch" é o texto genérico que o próprio navegador
            // lança quando a conexão cai antes de qualquer resposta chegar
            // (rede instável, ou a Meta closed a conexão no meio do fluxo) --
            // nesse caso não temos a mensagem específica do backend pra
            // mostrar, então explicamos a causa mais comum já observada ao
            // vivo (PIN de verificação recusado) em vez de expor o texto cru
            // do navegador, que não diz nada de acionável pro usuário.
            if (!msg || msg === 'Failed to fetch' || msg.toLowerCase().includes('networkerror')) {
              toast.error('Conexão com a Meta caiu no meio do fluxo', {
                description: 'Causa mais comum: PIN de verificação recusado (número já registrado antes). Redefina o PIN no WhatsApp Manager ou use outro número.',
                duration: 10000,
              })
            } else {
              const detail = (err as Error & { detail?: string })?.detail
              toast.error(msg, { description: detail, duration: 10000 })
            }
          })
          .finally(cleanup)
      }, {
        config_id: import.meta.env.VITE_META_EMBEDDED_SIGNUP_CONFIG_ID,
        response_type: 'code',
        override_default_response_type: true,
        // v4 do Embedded Signup (v2 descontinuada em 15/out/2026) --
        // featureType habilita a tela de coexistência no popup da Meta
        // (conectar um número que já está ativo no WhatsApp Business App
        // sem desconectá-lo). sessionInfoVersion saiu -- na v4 os produtos
        // vêm da própria configuração de Login for Business, não do
        // `extras` da chamada.
        extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding' },
      })
    } catch {
      cleanup()
      toast.error('Não foi possível iniciar a conexão com a Meta.')
    }
  }

  async function onSubmit(data: WaForm) {
    try {
      // Validar unicidade do nome antes de chamar a edge function
      if (instances?.some(i => i.instance_name.toLowerCase() === data.instance_name.toLowerCase())) {
        toast.error(`Já existe uma instância com o nome "${data.instance_name}" nesta organização.`)
        return
      }
      const result = await callEdge('connect-whatsapp', { instance_name: data.instance_name })
      setQrState({
        instance_id: result.instance_id,
        qr_base64: result.qr_base64,
        qr_code: result.qr_code,
      })
      invalidateWhatsappInstances(qc)
      reset()
      setShowForm(false)
      startPolling(result.instance_id)
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Erro ao criar instância')
    }
  }

  async function reconnectInstance(id: string) {
    setConnectingId(id)
    try {
      const result = await callEdge('connect-whatsapp', { instance_id: id })
      setQrState({
        instance_id: result.instance_id,
        qr_base64: result.qr_base64,
        qr_code: result.qr_code,
      })
      invalidateWhatsappInstances(qc)
      startPolling(id)
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Erro ao reconectar')
    } finally {
      setConnectingId(null)
    }
  }

  async function reactivateWebhook(id: string, silent = false) {
    setWebhookRegisteringId(id)
    try {
      const result = await callEdge('check-whatsapp-status', { instance_id: id, force_register: true })
      invalidateWhatsappInstances(qc)
      if (!silent) {
        // Bloco 7 (Fase 2, achado de revisão): usa result.message do backend
        // quando disponível -- desde que este botão também dispara pra Meta,
        // a string fixa "verifique as credenciais da instância" (pensada só
        // pro fluxo Evolution) escondia o motivo real de falha que o backend
        // já retorna em texto (ex. "Não foi possível registrar o webhook da
        // Meta: <motivo>", "Token da Meta indisponível para essa instância").
        if (result?.webhook_registered === false) {
          toast.error(result?.message ?? 'Não foi possível conectar o número. Verifique as credenciais da instância.')
        } else {
          toast.success(result?.message ?? 'Webhook registrado com sucesso!')
        }
      }
    } catch (err: unknown) {
      if (!silent) toast.error(err instanceof Error ? err.message : 'Erro ao registrar webhook')
    } finally {
      setWebhookRegisteringId(null)
    }
  }

  function startPolling(instanceId: string) {
    if (pollingIntervalRef.current) clearInterval(pollingIntervalRef.current)
    let attempts = 0
    const MAX = 40 // ~120s
    pollingIntervalRef.current = setInterval(async () => {
      attempts++
      if (attempts > MAX) {
        clearInterval(pollingIntervalRef.current!)
        pollingIntervalRef.current = null
        // Sem isso, o painel ficava em "Aguardando conexão..." pra sempre,
        // sem nenhum aviso — o usuário não sabia que o polling tinha parado.
        setQrState(null)
        toast.error('Tempo esgotado aguardando a leitura do QR Code. Tente conectar novamente.')
        return
      }
      try {
        const result = await callEdge('check-whatsapp-status', { instance_id: instanceId })
        refetchInstances()
        if (result.status === 'connected') {
          clearInterval(pollingIntervalRef.current!)
          pollingIntervalRef.current = null
          setQrState(null)
          toast.success('WhatsApp conectado com sucesso!')
          invalidateWhatsappInstances(qc)
          // Auto-registra webhook silenciosamente ao conectar
          reactivateWebhook(instanceId, true)
        }
      } catch (e) {
        if (e instanceof Error && e.message === 'duplicate_phone') {
          clearInterval(pollingIntervalRef.current!)
          pollingIntervalRef.current = null
          setQrState(null)
          refetchInstances()
          toast.error('Este número já está conectado em outra instância. Conecte um número diferente.')
        }
        // all other polling errors are ignored (transient network issues)
      }
    }, 3000)
  }

  const statusConfig: Record<DbWhatsAppInstance['status'], { label: string; icon: React.ReactNode; color: string }> = {
    connected: {
      label: 'Conectado',
      icon: <CheckCircle size={14} weight="fill" className="text-green-500" />,
      color: 'text-green-600 bg-green-50 dark:bg-green-950/30 border-green-200 dark:border-green-800',
    },
    disconnected: {
      label: 'Desconectado',
      icon: <Circle size={14} className="text-muted-foreground" />,
      color: 'text-muted-foreground bg-muted/50 border-border',
    },
    qr_pending: {
      label: 'Aguardando QR',
      icon: <CircleNotch size={14} className="text-amber-500 animate-spin" />,
      color: 'text-amber-700 bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800',
    },
    error: {
      label: 'Erro',
      icon: <XCircle size={14} weight="fill" className="text-destructive" />,
      color: 'text-destructive bg-destructive/5 border-destructive/20',
    },
  }

  const atLimit = (instances?.length ?? 0) >= whatsappLimit

  if (!canUseWhatsApp) {
    return (
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="py-12 px-6 text-center space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-green-100 dark:bg-green-950/40 flex items-center justify-center mx-auto">
            <WhatsappLogo size={32} className="text-green-500 opacity-60" weight="fill" />
          </div>
          <div>
            <p className="font-bold text-base">WhatsApp disponível no Plano Starter</p>
            <p className="text-sm text-muted-foreground mt-1">
              Faça upgrade para conectar até 1 número e disparar campanhas via WhatsApp
            </p>
          </div>
          <Button asChild className="bg-brand-lime hover:bg-brand-lime/90 text-brand-navy font-bold">
            <RouterLink to="/billing">Fazer upgrade →</RouterLink>
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      {dialog}

      <div className="flex items-center justify-between px-5 py-4 border-b">
        <div className="flex items-center gap-2">
          <div className="w-9 h-9 rounded-lg bg-green-100 dark:bg-green-950/40 flex items-center justify-center">
            <WhatsappLogo size={18} className="text-green-600" weight="fill" />
          </div>
          <div>
            <p className="text-base font-semibold">WhatsApp</p>
            <p className="text-xs text-muted-foreground">
              WhatsApp · {instances?.length ?? 0}/{whatsappLimit} número{whatsappLimit !== 1 ? 's' : ''}
              {plan === 'business' ? ' (Plano Business)' : ''}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setShowForm(v => !v)}
            disabled={atLimit}
            title={atLimit ? `Limite de ${whatsappLimit} número(s) atingido` : 'Conecta qualquer WhatsApp via QR Code (WhatsApp Web)'}
          >
            <QrCode size={14} />
            WhatsApp API Web
          </Button>
          {/* Fase 2, Bloco 6: nome/ícone/aviso revisados -- o botão deixou de ser
              "beta"/teste desde que os Blocos 1-5 desta Fase 2 (limites, custo,
              anti-ban, wizard, detalhe) foram concluídos e estão em produção.
              Ícone SealCheck (não ShieldCheck, que já é o ícone da badge de
              qualidade GREEN da Meta neste mesmo arquivo -- reusar criaria
              ambiguidade visual) e nunca o logo da Meta/WhatsApp (diretrizes da
              marca proíbem combinar o logo com outra marca sem aprovação prévia,
              e usá-lo de forma proeminente -- ver macro plano da Fase 2). */}
          <Button
            size="sm"
            variant="outline"
            onClick={connectMetaOfficial}
            disabled={metaConnecting || !canUseOfficialWhatsApp(plan)}
            title={
              !canUseOfficialWhatsApp(plan)
                ? 'Disponível a partir do plano Starter'
                : 'Conecta um número oficial verificado pela Meta — número novo ou já ativo no WhatsApp Business App'
            }
          >
            {metaConnecting ? <CircleNotch size={14} className="animate-spin" /> : <SealCheck size={14} />}
            WhatsApp API Meta
          </Button>
        </div>
      </div>

      <div className="p-5 space-y-4">
        {/* Spam warning */}
        <div className="flex items-start gap-3 p-3.5 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-xl">
          <Warning size={16} weight="fill" className="text-amber-600 flex-shrink-0 mt-0.5" />
          <div className="text-xs text-amber-800 dark:text-amber-400 space-y-0.5">
            <p className="font-bold">Aviso sobre uso responsável</p>
            <p>O envio em massa pode resultar em banimento ou suspensão do número pelo WhatsApp caso usuários denunciem as mensagens como spam. A DizPara não se responsabiliza por bloqueios causados pelo uso inadequado da plataforma.</p>
          </div>
        </div>

        {/* Fase 2, Bloco 6: aviso de compatibilidade -- explica ANTES de
            escolher qual numero cada opcao aceita. Diferente do aviso de
            coexistencia abaixo (que so se aplica DEPOIS de escolher Meta e
            cair nesse modo especifico dentro do popup da propria Meta). */}
        <div className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/20 px-3.5 py-2.5">
          <Info size={16} className="text-muted-foreground flex-shrink-0 mt-0.5" />
          <div className="text-xs text-muted-foreground leading-relaxed">
            <p><strong className="text-foreground">WhatsApp API Web</strong> conecta qualquer WhatsApp via QR Code, igual ao WhatsApp Web comum.</p>
            <p className="mt-1"><strong className="text-foreground">WhatsApp API Meta</strong> exige um número novo ou já ativo no WhatsApp Business App (coexistência) — nunca um WhatsApp pessoal comum.</p>
          </div>
        </div>

        {/* Bloco D: limitações do modo coexistência (manter o WhatsApp Business
            App ativo no celular enquanto a Meta opera o mesmo número via Cloud
            API). A escolha entre coexistência e Cloud API pura acontece DENTRO
            do popup da própria Meta (featureType 'whatsapp_business_app_onboarding'
            em connectMetaOfficial, acima) -- não existe um botão separado nesta
            tela pra "conectar via coexistência", por isso o aviso fica junto do
            botão único "WhatsApp API Meta", cobrindo os dois
            desfechos possíveis do mesmo fluxo. */}
        <div className="flex items-start gap-2.5 rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/30 px-3.5 py-2.5">
          <span className="text-sky-600 text-base leading-none mt-0.5">📱</span>
          <div>
            <p className="text-xs font-semibold text-sky-800 dark:text-sky-300">
              Se o número já estiver ativo no WhatsApp Business App do celular
            </p>
            <p className="text-[11px] text-sky-700 dark:text-sky-400 mt-0.5 leading-snug">
              Ao conectar em modo coexistência: limite de 20 mensagens/segundo, grupos não sincronizam,
              mensagens temporárias e "ver uma vez" ficam desativadas nas conversas individuais,
              e o WhatsApp para Windows/WearOS será desconectado desse número.
            </p>
          </div>
        </div>

        {/* Achado ao vivo em 2026-09-23: o popup de login da Meta ("WhatsApp
            API Meta") às vezes recusa com "Este app não está disponível /
            precisa de uma permissão suportada" quando o navegador já tem uma
            sessão do Facebook aberta -- some ao fazer logout e login de novo
            no Facebook antes de tentar. Causa é do lado do próprio popup da
            Meta (config/permissões do app conferidas e corretas), não temos
            como corrigir isso no nosso código -- só orientar o caminho que
            resolve. */}
        <div className="flex items-start gap-3 p-3.5 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-xl">
          <Warning size={16} weight="fill" className="text-amber-600 flex-shrink-0 mt-0.5" />
          <div className="text-xs text-amber-800 dark:text-amber-400 space-y-0.5">
            <p className="font-bold">Deu erro "app não disponível" ao conectar via Meta?</p>
            <p>Saia da sua conta do Facebook no navegador e entre de novo antes de tentar conectar — é um comportamento do próprio login do Facebook quando a sessão já está aberta há um tempo.</p>
          </div>
        </div>

        {/* QR Code panel */}
        {qrState && (
          <div className="border-2 border-green-200 dark:border-green-800 rounded-2xl p-5 bg-green-50/50 dark:bg-green-950/10 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
                <p className="text-sm font-bold text-green-700 dark:text-green-400 flex items-center gap-1.5">
                  <QrCode size={16} />
                  Escaneie o QR Code
                </p>
              </div>
              <button
                onClick={() => {
                  setQrState(null)
                  if (pollingIntervalRef.current) {
                    clearInterval(pollingIntervalRef.current)
                    pollingIntervalRef.current = null
                  }
                }}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                Fechar
              </button>
            </div>

            <div className="flex items-start gap-6">
              {/* QR Code */}
              <div className="flex-shrink-0">
                {qrState.qr_base64?.startsWith('data:image') ? (
                  <img
                    src={qrState.qr_base64}
                    alt="QR Code WhatsApp"
                    className="w-44 h-44 rounded-2xl border-4 border-white shadow-lg"
                  />
                ) : (
                  <div className="w-44 h-44 bg-white rounded-2xl border-4 border-white shadow-lg flex items-center justify-center p-3">
                    {qrState.qr_code
                      ? <p className="text-[9px] text-gray-500 break-all font-mono">{qrState.qr_code}</p>
                      : <CircleNotch size={28} className="text-green-500 animate-spin" />
                    }
                  </div>
                )}
              </div>

              {/* Instructions */}
              <div className="flex-1 space-y-3 pt-1">
                <p className="text-sm font-semibold">Como conectar:</p>
                {[
                  'Abra o WhatsApp no seu celular',
                  'Toque em Menu ⋮ → Aparelhos conectados',
                  'Toque em "Conectar um aparelho"',
                  'Aponte a câmera para o QR Code ao lado',
                ].map((step, i) => (
                  <div key={i} className="flex items-start gap-2 text-xs text-muted-foreground">
                    <span className="w-4 h-4 rounded-full bg-green-500 text-white flex items-center justify-center text-[10px] font-bold flex-shrink-0 mt-0.5">
                      {i + 1}
                    </span>
                    {step}
                  </div>
                ))}
                <div className="flex items-center gap-2 pt-1">
                  <CircleNotch size={12} className="text-green-500 animate-spin" />
                  <span className="text-xs text-green-600 dark:text-green-400">Aguardando conexão...</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Banners de alerta de saúde — apenas informativos, nunca bloqueiam ações */}

        {/* Fase 6.5.2: problema de rede detectado — não é banimento */}
        {asnStatus?.degraded && (
          <div className="flex items-start gap-2.5 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/30 px-3.5 py-2.5">
            <span className="text-blue-600 text-base leading-none mt-0.5">🌐</span>
            <div>
              <p className="text-xs font-semibold text-blue-800 dark:text-blue-300">
                Instabilidade de rede detectada — não é problema com seu número
              </p>
              <p className="text-[11px] text-blue-700 dark:text-blue-400 mt-0.5 leading-snug">
                Nosso servidor está com dificuldade momentânea de conexão com o WhatsApp. Isso pode causar quedas ou lentidão para reconectar, mas seu número não está em risco por isso. Deve se normalizar sozinho em minutos.
              </p>
            </div>
          </div>
        )}

        {/* Alerta crítico: score < 50 */}
        {healthAlerts?.hasCritical && (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2.5">
            <span className="text-amber-600 text-base leading-none mt-0.5">⚠️</span>
            <div>
              <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                Uma instância está com sinais de risco de banimento
              </p>
              <p className="text-[11px] text-amber-700 dark:text-amber-400 mt-0.5 leading-snug">
                Verifique o badge de saúde abaixo. Você pode continuar enviando — o score se recupera com o tempo e automaticamente.
              </p>
            </div>
          </div>
        )}

        {/* Aviso de dias consecutivos: >= 5 dias seguidos de disparo */}
        {!healthAlerts?.hasCritical && healthAlerts?.hasConsecutive && (
          <div className="flex items-start gap-2.5 rounded-xl border border-orange-200 dark:border-orange-800 bg-orange-50 dark:bg-orange-950/30 px-3.5 py-2.5">
            <span className="text-orange-600 text-base leading-none mt-0.5">📅</span>
            <div>
              <p className="text-xs font-semibold text-orange-800 dark:text-orange-300">
                {healthAlerts.maxActiveDays} dias seguidos de disparo detectados
              </p>
              <p className="text-[11px] text-orange-700 dark:text-orange-400 mt-0.5 leading-snug">
                Disparar muitos dias seguidos sem pausa é um dos principais padrões que a Meta detecta como spam.
                Considere dar um dia de descanso ao número amanhã — você pode continuar hoje.
              </p>
            </div>
          </div>
        )}

        {/* Aviso de reconexão recente — não repete o aviso de rede acima quando
            a causa já é conhecida (Fase 6.5.2: evita duplicar a mesma notícia). */}
        {healthAlerts?.hasRecentReconnect && !asnStatus?.degraded && (
          <div className="flex items-start gap-2.5 rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/30 px-3.5 py-2.5">
            <span className="text-sky-600 text-base leading-none mt-0.5">🔄</span>
            <div>
              <p className="text-xs font-semibold text-sky-800 dark:text-sky-300">
                Instância reconectada recentemente
              </p>
              <p className="text-[11px] text-sky-700 dark:text-sky-400 mt-0.5 leading-snug">
                Reconexões frequentes podem indicar restrição temporária da Meta. Aguarde alguns minutos antes de disparar e verifique o WhatsApp no celular.
              </p>
            </div>
          </div>
        )}

        {/* Instance list */}
        {instances?.map(inst => {
          const sc = statusConfig[inst.status]
          // Bloco D: instância em modo coexistência confirmado -- mostra selo +
          // progresso de sync abaixo do card (CoexistenceSyncStatus).
          const showCoexistenceStatus = inst.provider === 'meta_official' && inst.is_on_biz_app === true
          // Bloco F (Task 2): qualidade/limite/custo/pagamento só existem pro
          // canal oficial -- Evolution não tem nenhum desses conceitos.
          const isMetaOfficial = inst.provider === 'meta_official'
          const qualityBadge = isMetaOfficial && inst.quality_rating ? getQualityBadgeConfig(inst.quality_rating) : null
          const costUsdThisCycle = metaOfficialExtra?.costUsdByInstance[inst.id] ?? 0
          const hasBillingIssue = isMetaOfficial && (metaOfficialExtra?.billingIssueByInstance[inst.id] ?? false)
          // Fase B (Task B1/B2): consumo aproximado de mensagens de serviço +
          // gancho de upsell honesto -- alto consumo de mensagem de serviço
          // geralmente correlaciona com alto uso da IA qualificadora, então o
          // link aponta pro que a DizPara já vende (plano maior/top-up),
          // sem inventar cobrança nova.
          const serviceUsageForInstance = isMetaOfficial ? serviceUsage?.find(u => u.instance_id === inst.id) : undefined
          const isServiceQuotaOverLimit = serviceUsageForInstance?.free_quota_remaining_estimate === 0
          const isServiceQuotaNearLimit = !isServiceQuotaOverLimit && (serviceUsageForInstance?.free_quota_remaining_estimate ?? Infinity) <= 100
          return (
            <div key={inst.id} className="border rounded-xl hover:bg-muted/20 transition-colors group overflow-hidden">
            <div className="flex flex-wrap items-center gap-3 p-3.5">
              {/* Achado real (2026-10-01, react-reviewer): icone+nome agrupados
                  num sub-flex próprio (min-w-0) pra sempre ficarem juntos --
                  sem isso, o nome (flex-1 min-w-0, único item sem piso de
                  largura) absorvia sozinho todo o aperto dos badges/botões
                  vizinhos (que têm min-width:auto implícito) e colapsava pra
                  width:0 em telas <1600px (confirmado via getBoundingClientRect
                  em produção real). flex-wrap na linha deixa badges/ações
                  quebrarem pra 2ª linha em vez de espremer o nome a zero. */}
              <div className="flex items-center gap-3 min-w-0 flex-1 basis-[180px]">
              <div className="relative">
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${
                  isMetaOfficial ? 'bg-indigo-100 dark:bg-indigo-950/40' : 'bg-green-100 dark:bg-green-950/40'
                }`}>
                  {isMetaOfficial
                    ? <SealCheck size={20} className="text-indigo-600" weight="fill" />
                    : <WhatsappLogo size={20} className="text-green-600" weight="fill" />
                  }
                </div>
                {inst.status === 'connected' && (
                  <div className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-card ${isMetaOfficial ? 'bg-indigo-500' : 'bg-green-500'}`} />
                )}
              </div>

              <div className="flex-1 min-w-0">
                {renamingId === inst.id ? (
                  <div className="flex items-center gap-1">
                    <input
                      autoFocus
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') renameMutation.mutate({ id: inst.id, display_name: renameValue })
                        if (e.key === 'Escape') setRenamingId(null)
                      }}
                      maxLength={60}
                      className="text-sm font-semibold bg-transparent border-b border-brand-blue outline-none w-full"
                      placeholder={inst.instance_name}
                    />
                    <button
                      onClick={() => renameMutation.mutate({ id: inst.id, display_name: renameValue })}
                      disabled={renameMutation.isPending}
                      className="text-green-600 hover:text-green-700 flex-shrink-0"
                      aria-label="Salvar nome"
                    >
                      <Check size={16} weight="bold" />
                    </button>
                    <button
                      onClick={() => setRenamingId(null)}
                      className="text-muted-foreground hover:text-destructive flex-shrink-0"
                      aria-label="Cancelar"
                    >
                      <X size={16} weight="bold" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 group/name">
                    <p className="text-sm font-semibold truncate" title={inst.instance_name}>
                      {getWaInstanceDisplayName(inst)}
                    </p>
                    <button
                      onClick={() => {
                        setRenamingId(inst.id)
                        setRenameValue(inst.display_name ?? '')
                      }}
                      className="text-muted-foreground hover:text-brand-blue opacity-0 group-hover/name:opacity-100 transition-opacity flex-shrink-0"
                      title="Renomear (apenas nesta tela — não altera a instância técnica)"
                      aria-label="Renomear conexão"
                    >
                      <PencilSimple size={12} />
                    </button>
                  </div>
                )}
                <p className="text-xs text-muted-foreground truncate">
                  {inst.provider === 'meta_official'
                    // display_phone_number já vem formatado com "+" da Graph API
                    // (diferente de phone_number da Evolution, que é só dígitos) --
                    // prefixar de novo dava "++55 81 8445-1243".
                    ? (inst.display_phone_number || 'API oficial da Meta')
                    : inst.phone_number
                      ? `+${inst.phone_number}`
                      : inst.connected_at
                        ? `Conectado em ${new Date(inst.connected_at).toLocaleDateString('pt-BR')}`
                        : 'Não conectado'
                  }
                </p>
              </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
              <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border ${sc.color}`}>
                {sc.icon}
                {sc.label}
              </span>

              {/* Selo de coexistência — o progresso de sync completo fica no
                  bloco abaixo do card (CoexistenceSyncStatus); aqui é só o selo
                  rápido, visível junto dos outros badges de status. */}
              {showCoexistenceStatus && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border text-sky-700 bg-sky-50 dark:bg-sky-950/30 border-sky-200 dark:border-sky-800">
                  <DeviceMobile size={11} weight="fill" />
                  Também no celular
                </span>
              )}

              {/* Badge de qualidade (Bloco F, Task 2) -- semáforo da Meta pra
                  este número. RED já é reagido automaticamente pelo backend
                  (Bloco E pausa campanhas nesse número); aqui só deixamos
                  visível, sem lógica nova -- ver banner de destaque forte
                  abaixo do card pra RED especificamente. */}
              {qualityBadge && (
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border ${qualityBadge.className}`}
                  title={qualityBadge.hint}
                >
                  {qualityBadge.icon}
                  {qualityBadge.label}
                </span>
              )}

              {/* Nível de limite de mensagens (Bloco F, Task 2) -- só o tier
                  atual como texto/badge; sem numerador real de "conversas
                  iniciadas este mês" disponível ainda, não dá pra montar
                  barra de progresso sem inventar um número (decisão de
                  escopo do plano do Bloco F). */}
              {isMetaOfficial && inst.messaging_limit_tier && (
                <span
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border text-slate-700 bg-slate-100 dark:bg-slate-900/40 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                  title="Nível de limite de mensagens definido pela Meta para este número — sem contagem de uso disponível ainda"
                >
                  <Gauge size={11} weight="fill" />
                  Limite: {formatMessagingLimitTier(inst.messaging_limit_tier)}
                </span>
              )}

              {/* Badge de saúde — clique abre o painel completo (Fase 8) — só Evolution, o anti-ban não se aplica à API oficial da Meta */}
              {inst.status === 'connected' && inst.provider === 'evolution' && (
                <InstanceHealthBadge
                  instanceId={inst.id}
                  instanceName={getWaInstanceDisplayName(inst)}
                  riskProfile={inst.risk_profile}
                  throttleReason={inst.throttle_reason}
                  throttleUntil={inst.throttle_until}
                />
              )}

              {/* Badge de webhook -- agora reflete Evolution E Meta (Bloco 7,
                  Fase 2). Pra Meta, webhook_registered vira true quando o
                  override_callback_uri foi registrado com sucesso na Graph API
                  (meta-embedded-signup-callback/index.ts na conexão inicial, ou
                  check-whatsapp-status/index.ts sob demanda via este mesmo botão
                  de "registrar webhook" -- reactivateWebhook logo abaixo, reusado
                  tal como já existia pra Evolution). */}
              {inst.status === 'connected' && (inst.provider === 'evolution' || isMetaOfficial) && (
                webhookRegisteringId === inst.id ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border text-brand-blue bg-brand-blue/5 border-brand-blue/20">
                    <CircleNotch size={11} className="animate-spin" />
                    Registrando…
                  </span>
                ) : inst.webhook_registered ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border text-green-600 bg-green-50 dark:bg-green-950/30 border-green-200 dark:border-green-800">
                    <Link size={11} weight="fill" />
                    Webhook ativo
                  </span>
                ) : (
                  <button
                    onClick={() => reactivateWebhook(inst.id)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border text-amber-700 bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 hover:bg-amber-100 transition-colors cursor-pointer"
                    title="Clique para registrar o webhook de automações"
                  >
                    <LinkBreak size={11} weight="fill" />
                    Webhook inativo
                  </button>
                )
              )}
              </div>

              {/* Botões por estado — visíveis ao hover */}
              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">

                {/* Desconectar (logout) — Evolution e Meta (Meta liberado em 2026-09-23:
                    antes não tinha NENHUM caminho de correção quando um número era
                    apagado direto no WhatsApp Manager, a instância ficava presa em
                    "Conectado" pra sempre — achado ao vivo mexendo na Fase 3). */}
                {inst.status === 'connected' && (inst.provider === 'evolution' || isMetaOfficial) && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs gap-1"
                    onClick={() => confirm({
                      title: `Desconectar "${getWaInstanceDisplayName(inst)}"?`,
                      description: isMetaOfficial
                        ? 'A instância será marcada como desconectada. Use se o número foi removido/desvinculado direto no WhatsApp Manager da Meta — reconectar depois exige um novo Embedded Signup.'
                        : 'O número será deslogado do WhatsApp. Você poderá reconectar depois via QR Code.',
                      confirmLabel: 'Desconectar',
                      onConfirm: () => logoutMutation.mutate(inst.id),
                    })}
                    disabled={logoutMutation.isPending}
                    title={isMetaOfficial ? 'Marcar como desconectada' : 'Deslogar do WhatsApp (mantém instância)'}
                  >
                    {logoutMutation.isPending ? <CircleNotch size={12} className="animate-spin" /> : <SignOut size={12} />}
                    Desconectar
                  </Button>
                )}

                {/* Re-registrar webhook — Evolution e Meta (Bloco 7, Fase 2) */}
                {inst.status === 'connected' && (inst.provider === 'evolution' || isMetaOfficial) && inst.webhook_registered && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-muted-foreground"
                    onClick={() => reactivateWebhook(inst.id)}
                    disabled={webhookRegisteringId === inst.id}
                    title="Re-registrar webhook"
                    aria-label="Re-registrar webhook"
                  >
                    <Link size={13} />
                  </Button>
                )}

                {/* Reconectar via QR — apenas Evolution (Meta não reconecta por QR) */}
                {inst.provider === 'evolution' && (inst.status === 'disconnected' || inst.status === 'error') && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs gap-1"
                    onClick={() => reconnectInstance(inst.id)}
                    disabled={connectingId === inst.id}
                  >
                    {connectingId === inst.id ? <CircleNotch size={12} className="animate-spin" /> : <QrCode size={12} />}
                    Reconectar
                  </Button>
                )}

                {/* Reconectar — Meta, quando a instância foi marcada
                    desconectada (número apagado/desvinculado no WhatsApp
                    Manager, Bloco 5). Reusa connectMetaOfficial (mesma
                    função do botão genérico "Conectar API oficial" do topo
                    da página) -- o backend casa por phone_number_id
                    (meta-embedded-signup-callback/index.ts:295-298) e
                    atualiza a linha existente em vez de duplicar. */}
                {isMetaOfficial && inst.status === 'disconnected' && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs gap-1"
                    onClick={connectMetaOfficial}
                    disabled={metaConnecting}
                  >
                    {metaConnecting ? <CircleNotch size={12} className="animate-spin" /> : <QrCode size={12} />}
                    Reconectar
                  </Button>
                )}

                {/* Reiniciar — apenas Evolution (chama /instance/restart, não existe pra Meta) */}
                {inst.provider === 'evolution' && inst.status !== 'qr_pending' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-muted-foreground hover:text-brand-blue"
                    onClick={() => restartMutation.mutate(inst.id)}
                    disabled={restartMutation.isPending}
                    title="Reiniciar conexão WhatsApp"
                    aria-label="Reiniciar conexão WhatsApp"
                  >
                    {restartMutation.isPending
                      ? <CircleNotch size={13} className="animate-spin" />
                      : <ArrowCounterClockwise size={13} />
                    }
                  </Button>
                )}

                {/* Remover permanentemente */}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                  aria-label={`Remover instância ${getWaInstanceDisplayName(inst)}`}
                  onClick={() => confirm({
                    title: `Remover "${getWaInstanceDisplayName(inst)}"?`,
                    description: 'O número será desconectado e removido permanentemente. Esta ação não pode ser desfeita.',
                    confirmLabel: 'Remover',
                    onConfirm: () => deleteMutation.mutate(inst.id),
                  })}
                >
                  <Trash size={14} />
                </Button>
              </div>
            </div>

              {isMetaOfficial && (
                <div className="px-3.5 pb-3.5 -mt-1 space-y-2">
                  {/* Kill-switch administrativo (Bloco E) -- bloqueio é por
                      ORG, não por instância, mas exibido aqui porque é onde
                      o usuário escolhe a instância pra campanha. Achado ao
                      vivo (teste de validação, 2026-09-21): o bloqueio já
                      barrava o envio de verdade no backend
                      (checkOfficialWhatsAppEligibility), mas o usuário só
                      descobria DEPOIS de criar a campanha e ver o
                      destinatário falhar com meta_org_blocked -- este aviso
                      mostra o bloqueio ANTES, no mesmo lugar onde a conexão
                      é gerenciada. Prioridade mais alta que qualidade RED
                      (bloqueio administrativo da plataforma > qualidade). */}
                  {org?.official_whatsapp_blocked && (
                    <div className="flex items-start gap-2.5 rounded-xl border-2 border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5">
                      <ShieldWarning size={16} weight="fill" className="text-red-600 flex-shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs font-bold text-red-800 dark:text-red-300">
                          Canal oficial bloqueado administrativamente
                        </p>
                        <p className="text-[11px] text-red-700 dark:text-red-400 mt-0.5 leading-snug">
                          A plataforma bloqueou o envio pelo canal oficial desta organização
                          {org.official_whatsapp_blocked_reason ? ` — motivo: ${org.official_whatsapp_blocked_reason}` : ''}.
                          Nenhuma mensagem sai por aqui até o bloqueio ser removido. Entre em contato com o suporte.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Destaque forte pra qualidade crítica -- o backend (Bloco
                      E) já pausa campanhas automaticamente neste número; o
                      frontend só precisa deixar isso bem visível, sem
                      implementar lógica nova. */}
                  {inst.quality_rating === 'RED' && (
                    <div className="flex items-start gap-2.5 rounded-xl border-2 border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5">
                      <ShieldWarning size={16} weight="fill" className="text-red-600 flex-shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs font-bold text-red-800 dark:text-red-300">
                          Qualidade crítica na Meta — campanhas pausadas automaticamente
                        </p>
                        <p className="text-[11px] text-red-700 dark:text-red-400 mt-0.5 leading-snug">
                          A Meta classificou este número como qualidade RED. O sistema já bloqueia novos disparos por este número até a classificação melhorar — reduza o volume de envio e aguarde.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Aviso de pagamento (Bloco F, Task 2) -- detectado por
                      destinatário recente de campanha com
                      error_kind='billing_not_configured'. Limitação de
                      escopo real: campaign_recipients é a única tabela com
                      essa coluna (migration 029) -- um eventual envio avulso
                      fora de campanha não tem onde esse erro ficar
                      registrado hoje, então este aviso pode não aparecer
                      nesse caso. */}
                  {hasBillingIssue && (
                    <div className="flex items-start gap-2.5 rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/20 px-3.5 py-2.5">
                      <CreditCard size={16} weight="fill" className="text-red-600 flex-shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs font-bold text-red-800 dark:text-red-300">
                          Pagamento não configurado no WhatsApp Manager
                        </p>
                        <p className="text-[11px] text-red-700 dark:text-red-400 mt-0.5 leading-snug">
                          Detectamos envios recentes recusados por falta de método de pagamento na sua WABA. Configure um cartão no{' '}
                          <a
                            href="https://business.facebook.com/wa/manage/home/"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="underline font-semibold"
                          >
                            WhatsApp Manager da Meta
                          </a>{' '}
                          para voltar a enviar mensagens faturáveis por este número.
                        </p>
                      </div>
                    </div>
                  )}

                  {showCoexistenceStatus && <CoexistenceSyncStatus instanceId={inst.id} />}

                  {isMetaOfficial && inst.status === 'connected' && (
                    <MetaActivationChecklist instance={inst} />
                  )}

                  {/* Custo estimado do ciclo + atalho pro estúdio de
                      templates (Bloco F, Tasks 1 e 2). */}
                  <div className="flex items-center justify-between gap-3 flex-wrap rounded-xl border border-border bg-muted/20 px-3.5 py-2.5">
                    <div
                      className="flex items-center gap-1.5 text-xs text-muted-foreground"
                      title="Estimativa client-side somando whatsapp_official_usage_log deste mês — câmbio USD→BRL aproximado, não é cotação em tempo real"
                    >
                      <CurrencyCircleDollar size={14} className="flex-shrink-0" />
                      <span>
                        ≈ <span className="font-semibold text-foreground">{formatBRL(costUsdThisCycle)}</span> este ciclo
                        <span className="opacity-70"> (estimativa)</span>
                      </span>
                    </div>
                    <RouterLink
                      to="/connections/templates"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-brand-blue hover:underline flex-shrink-0"
                    >
                      <FileText size={13} />
                      Gerenciar templates
                      <CaretRight size={11} />
                    </RouterLink>
                    {/* Achado ao vivo em 2026-09-23/24 (Bloco 0 da Fase 3):
                        cadastrar forma de pagamento é uma etapa manual no
                        WhatsApp Manager que o usuário precisava achar
                        sozinho (e os links diretos pro business_id específico
                        se mostraram instáveis ao vivo) -- atalho permanente
                        pra página inicial do WhatsApp Manager, de onde a
                        navegação pra Cobrança e pagamentos é confiável. Fica
                        ao lado de "Gerenciar templates" mesmo sem nenhum
                        problema de pagamento detectado (diferente do banner
                        vermelho reativo acima, que só aparece após uma falha
                        real de envio). */}
                    <a
                      href="https://business.facebook.com/wa/manage/home/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-brand-blue hover:underline flex-shrink-0"
                      title="Abre o WhatsApp Manager da Meta — em Cobrança e pagamentos você cadastra ou troca o cartão desta conexão"
                    >
                      <CurrencyCircleDollar size={13} />
                      Gerenciar pagamento
                      <CaretRight size={11} />
                    </a>
                  </div>

                  {/* Consumo aproximado de mensagens de serviço + upsell
                      honesto (Fase B, Tasks B1/B2). "Aproximado" de
                      propósito -- conta pelo NOSSO outbound
                      (get_org_service_message_usage), a fatura oficial é
                      sempre da Meta. O link só aparece perto/acima da cota
                      (>=900 usadas), aponta pro que a DizPara já vende
                      (plano maior/top-up de IA e campanhas), sem inventar
                      nenhum SKU novo de cobrança. */}
                  {serviceUsageForInstance && (
                    <div
                      className={`rounded-lg border px-3 py-2 text-xs ${
                        isServiceQuotaOverLimit
                          ? 'border-red-500/30 bg-red-500/5 text-red-600'
                          : isServiceQuotaNearLimit
                            ? 'border-amber-500/30 bg-amber-500/5 text-amber-600'
                            : 'border-border/50 text-muted-foreground'
                      }`}
                    >
                      <p className="font-medium">
                        ~{serviceUsageForInstance.service_messages_this_month} mensagens de atendimento este mês
                        {isServiceQuotaOverLimit
                          ? ' — cota grátis da Meta provavelmente esgotada'
                          : ` · ~${serviceUsageForInstance.free_quota_remaining_estimate} grátis restantes (estimativa)`}
                      </p>
                      <p className="opacity-80 mt-0.5">
                        A partir de 1.000/mês por WABA (conta da Meta — compartilhado entre todos os números dela), a Meta cobra por mensagem na sua própria conta — valor aproximado, a fatura oficial é sempre da Meta.
                      </p>
                      {(isServiceQuotaNearLimit || isServiceQuotaOverLimit) && (
                        <RouterLink to="/billing" className="mt-1.5 inline-flex items-center gap-1 font-medium text-brand-blue hover:underline">
                          Ver planos e cotas extras de IA/campanhas
                          <CaretRight size={11} />
                        </RouterLink>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}

        {instances?.length === 0 && !showForm && !qrState && (
          <div className="text-center py-8 text-sm text-muted-foreground">
            <div className="w-14 h-14 rounded-2xl bg-green-100 dark:bg-green-950/40 flex items-center justify-center mx-auto mb-3">
              <WhatsappLogo size={26} className="text-green-500 opacity-50" weight="fill" />
            </div>
            <p className="font-semibold">Nenhum número conectado</p>
            <p className="text-xs mt-1">Adicione e conecte seu WhatsApp via QR Code</p>
          </div>
        )}

        {atLimit && !showForm && (
          <div className="flex items-center gap-2 p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl text-xs text-amber-700 dark:text-amber-400">
            <Warning size={14} weight="fill" />
            Limite de {whatsappLimit} número(s) atingido para o plano {plan}. Faça upgrade para adicionar mais.
          </div>
        )}

        {/* Add form */}
        {showForm && (
          <form onSubmit={handleSubmit(onSubmit)} className="border-2 border-dashed border-green-200 dark:border-green-800 rounded-2xl p-5 space-y-4 bg-green-50/30 dark:bg-green-950/10">
            <div className="flex items-center gap-2">
              <WhatsappLogo size={16} className="text-green-600" weight="fill" />
              <p className="text-sm font-bold">Nova instância WhatsApp</p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="instance_name">Nome da instância</Label>
              <Input
                id="instance_name"
                {...register('instance_name')}
                placeholder="minha-empresa"
                autoFocus
              />
              <p className="text-[10px] text-muted-foreground">
                Apenas letras, números, traço e underline. Exemplo: <code className="font-mono">empresa-principal</code>
              </p>
              {errors.instance_name && <p className="text-xs text-destructive">{errors.instance_name.message}</p>}
            </div>

            <div className="flex gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" disabled={isSubmitting} onClick={() => { setShowForm(false); reset() }} className="flex-1">
                Cancelar
              </Button>
              <Button type="submit" size="sm" disabled={isSubmitting} className="flex-1 bg-green-600 hover:bg-green-700 text-white">
                {isSubmitting ? (
                  <><CircleNotch size={14} className="animate-spin" /> Criando...</>
                ) : (
                  <><QrCode size={14} /> Gerar QR Code</>
                )}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

// ─── Main Page ────────────────────────────────────────────────

export default function ConnectionsPage() {
  const [tab, setTab] = useState<'email' | 'whatsapp'>('email')
  const { isAdmin } = useOrg()

  if (!isAdmin) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4 text-center px-4">
        <div className="w-14 h-14 rounded-full bg-muted flex items-center justify-center">
          <ShieldCheck size={28} className="text-muted-foreground" weight="fill" />
        </div>
        <div>
          <h2 className="text-xl font-semibold">Acesso restrito</h2>
          <p className="text-sm text-muted-foreground mt-1 max-w-xs">
            Apenas administradores podem gerenciar conexões de email e WhatsApp.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h2 className="text-2xl font-bold">Conexões</h2>
        <p className="text-sm text-muted-foreground mt-1">
          Configure suas contas de email e instâncias WhatsApp para disparar campanhas
        </p>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 p-1 bg-muted/50 rounded-xl w-fit border">
        {([
          { key: 'email', label: 'Email SMTP', icon: EnvelopeSimple },
          { key: 'whatsapp', label: 'WhatsApp', icon: WhatsappLogo },
        ] as const).map(t => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all duration-150 ${
              tab === t.key
                ? 'bg-background shadow-sm text-foreground border border-border'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <t.icon size={15} weight={tab === t.key ? 'fill' : 'regular'} />
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'email' ? <EmailSection /> : <WhatsAppSection />}
    </div>
  )
}
