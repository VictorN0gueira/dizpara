import { useState, useRef, useEffect } from 'react'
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
  Link,
  LinkBreak,
  SignOut,
  ArrowCounterClockwise,
} from '@phosphor-icons/react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { supabase, db } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import type { DbEmailConfig, DbWhatsAppInstance } from '@/types/database'

// ─── Email Configs ────────────────────────────────────────────

const smtpSchema = z.object({
  name: z.string().trim().min(1, 'Obrigatório'),
  smtp_host: z.string().trim().min(1, 'Obrigatório'),
  smtp_port: z.coerce.number().int().min(1).max(65535),
  smtp_user: z.string().email('Email inválido'),
  smtp_password: z.string().min(1, 'Obrigatório'),
  from_name: z.string().trim().min(1, 'Obrigatório'),
  from_email: z.string().email('Email inválido'),
})

type SmtpForm = z.infer<typeof smtpSchema>

function EmailSection() {
  const { org, plan, emailLimit } = useOrg()
  const qc = useQueryClient()
  const [showForm, setShowForm] = useState(false)
  const [testingId, setTestingId] = useState<string | null>(null)
  const { confirm, dialog } = useAlertDialog()

  const { data: configs } = useQuery<DbEmailConfig[]>({
    queryKey: ['email-configs', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('email_configs').select('*').order('created_at')
      if (error) throw error
      return (data ?? []) as DbEmailConfig[]
    },
    enabled: !!org?.id,
  })

  const { register, handleSubmit, formState: { errors, isSubmitting }, reset } = useForm<SmtpForm>({
    resolver: zodResolver(smtpSchema),
    defaultValues: { smtp_port: 587 },
  })

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await db.from('email_configs').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['email-configs'] })
      toast.success('Conta removida')
    },
    onError: () => toast.error('Erro ao remover conta'),
  })

  async function onSubmit(data: SmtpForm) {
    const { error } = await db.from('email_configs').insert({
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
    if (error) throw error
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

  const PLAN_LABELS: Record<string, string> = { inicial: 'Inicial', pro: 'Pro', business: 'Business' }

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      {dialog}
      <div className="flex items-center justify-between px-5 py-4 border-b">
        <div className="flex items-center gap-2">
          <div className="w-9 h-9 rounded-lg bg-brand-blue/10 flex items-center justify-center">
            <EnvelopeSimple size={18} className="text-brand-blue" weight="fill" />
          </div>
          <div>
            <p className="text-base font-semibold">Contas de Email</p>
            <p className="text-xs text-muted-foreground">
              {configCount} de {emailLimit} conta{emailLimit !== 1 ? 's' : ''} · plano {PLAN_LABELS[plan] ?? plan}
            </p>
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => setShowForm(v => !v)}
          disabled={atLimit}
          title={atLimit ? `Limite de ${emailLimit} conta${emailLimit !== 1 ? 's' : ''} atingido para o plano ${PLAN_LABELS[plan] ?? plan}` : undefined}
        >
          <Plus size={14} />
          Adicionar
        </Button>
      </div>

      <div className="p-5 space-y-4">
        {/* Aviso 1 — limite de envio do provedor */}
        <div className="flex items-start gap-3 p-3.5 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-xl">
          <Warning size={16} weight="fill" className="text-amber-600 flex-shrink-0 mt-0.5" />
          <div className="text-xs text-amber-800 dark:text-amber-400 space-y-0.5">
            <p className="font-bold">Limite de envios do provedor</p>
            <p>Provedores de e-mail (Gmail, Outlook, Hostinger, etc.) limitam quantos e-mails você pode enviar por dia, semana ou mês. Ao atingir esse limite, o provedor recusa novos envios e a campanha é pausada automaticamente — basta aguardar a renovação do limite ou conectar outra conta de e-mail.</p>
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

        {configs?.map(c => (
          <div key={c.id} className="flex items-center gap-3 p-4 rounded-xl border bg-muted/20 hover:bg-muted/40 transition-colors">
            <div className="w-8 h-8 rounded-lg bg-brand-blue/10 flex items-center justify-center flex-shrink-0">
              <EnvelopeSimple size={16} className="text-brand-blue" weight="fill" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">{c.name}</p>
              <p className="text-xs text-muted-foreground">{c.from_email} · {c.smtp_host}:{c.smtp_port}</p>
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
        ))}

        {configs?.length === 0 && !showForm && (
          <div className="text-center py-6 text-sm text-muted-foreground">
            <EnvelopeSimple size={28} className="mx-auto mb-2 opacity-30" />
            <p>Nenhuma conta configurada</p>
            <p className="text-xs mt-1">Adicione uma conta SMTP para enviar campanhas de email</p>
          </div>
        )}

        {showForm && (
          <form onSubmit={handleSubmit(onSubmit)} className="border rounded-xl p-4 space-y-3 bg-muted/20">
            <p className="text-sm font-semibold">Nova conta SMTP</p>

            <div className="space-y-1.5">
              <Label htmlFor="name">Nome da conta</Label>
              <Input id="name" {...register('name')} placeholder="Ex: Gmail Empresa" />
              {errors.name && <p className="text-xs text-destructive">{errors.name.message}</p>}
            </div>

            <div className="grid grid-cols-2 gap-3">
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

            <div className="grid grid-cols-2 gap-3">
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

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="smtp_user">Usuário</Label>
                <Input id="smtp_user" {...register('smtp_user')} placeholder="seu@email.com" />
                {errors.smtp_user && <p className="text-xs text-destructive">{errors.smtp_user.message}</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="smtp_password">Senha / App Password</Label>
                <Input id="smtp_password" type="password" {...register('smtp_password')} placeholder="••••••••" />
                {errors.smtp_password && <p className="text-xs text-destructive">{errors.smtp_password.message}</p>}
              </div>
            </div>

            <div className="flex gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" onClick={() => { setShowForm(false); reset() }} className="flex-1">
                Cancelar
              </Button>
              <Button type="submit" size="sm" disabled={isSubmitting} className="flex-1">
                {isSubmitting ? <CircleNotch size={14} className="animate-spin" /> : null}
                Salvar conta
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

// ─── WhatsApp Instances ───────────────────────────────────────

const waSchema = z.object({
  instance_name: z.string().min(2, 'Mínimo 2 caracteres').regex(/^[a-zA-Z0-9_-]+$/, 'Apenas letras, números, _ e -'),
})

type WaForm = z.infer<typeof waSchema>

type QrState = { instance_id: string; qr_base64: string | null; qr_code: string | null }

function WhatsAppSection() {
  const { org, plan, canUseWhatsApp, whatsappLimit } = useOrg()
  const qc = useQueryClient()
  const [showForm, setShowForm] = useState(false)
  const [qrState, setQrState] = useState<QrState | null>(null)
  const [connectingId, setConnectingId] = useState<string | null>(null)
  const [webhookRegisteringId, setWebhookRegisteringId] = useState<string | null>(null)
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
      const { data, error } = await supabase.from('whatsapp_instances').select('*').order('created_at')
      if (error) throw error
      return (data ?? []) as DbWhatsAppInstance[]
    },
    enabled: !!org?.id,
  })

  // Reconciliação automática: ao carregar a página, pra cada instância
  // marcada como 'connected' ou 'qr_pending' no banco, perguntamos pra
  // Evolution o estado REAL. Se ela diz que caiu (ou foi excluída lá),
  // o status no DizPara é atualizado pra 'disconnected'. Roda 1x por
  // monte do componente; pra refresh manual o usuário tem o botão de cada card.
  const reconciledRef = useRef(false)
  useEffect(() => {
    if (!instances || instances.length === 0 || reconciledRef.current) return
    reconciledRef.current = true
    const candidates = instances.filter(i => i.status === 'connected' || i.status === 'qr_pending')
    if (candidates.length === 0) return
    ;(async () => {
      let anyChanged = false
      for (const inst of candidates) {
        try {
          const r = await callEdge('check-whatsapp-status', { instance_id: inst.id })
          if (r?.status && r.status !== inst.status) anyChanged = true
        } catch {
          // Silencioso — não interrompe a UI por erro de reconciliação
        }
      }
      if (anyChanged) refetchInstances()
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instances?.length])

  const { register, handleSubmit, formState: { errors, isSubmitting }, reset } = useForm<WaForm>({
    resolver: zodResolver(waSchema),
  })

  async function callManage(action: 'delete' | 'logout' | 'restart' | 'connectionState', instance_id: string) {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) throw new Error('Sessão expirada')
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/manage-whatsapp-instance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`,
        'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
      },
      body: JSON.stringify({ action, instance_id }),
    })
    const json = await res.json()
    if (!res.ok) throw new Error(json.error ?? `Erro ${res.status}`)
    return json
  }

  const deleteMutation = useMutation({
    mutationFn: (id: string) => callManage('delete', id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['whatsapp-instances'] })
      toast.success('Instância removida da Evolution API e do banco')
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Erro ao remover instância'),
  })

  const logoutMutation = useMutation({
    mutationFn: (id: string) => callManage('logout', id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['whatsapp-instances'] })
      toast.success('WhatsApp desconectado com sucesso')
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Erro ao desconectar'),
  })

  const restartMutation = useMutation({
    mutationFn: (id: string) => callManage('restart', id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['whatsapp-instances'] })
      toast.success('Instância reiniciada')
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Erro ao reiniciar'),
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
    if (!res.ok) throw new Error(json.error ?? `Erro ${res.status}`)
    return json
  }

  async function onSubmit(data: WaForm) {
    try {
      const result = await callEdge('connect-whatsapp', { instance_name: data.instance_name })
      setQrState({
        instance_id: result.instance_id,
        qr_base64: result.qr_base64,
        qr_code: result.qr_code,
      })
      qc.invalidateQueries({ queryKey: ['whatsapp-instances'] })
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
      qc.invalidateQueries({ queryKey: ['whatsapp-instances'] })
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
      qc.invalidateQueries({ queryKey: ['whatsapp-instances'] })
      if (!silent) {
        if (result?.webhook_registered === false) {
          toast.error('Não foi possível registrar o webhook na Evolution API. Verifique as credenciais da instância.')
        } else {
          toast.success('Webhook registrado com sucesso!')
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
          qc.invalidateQueries({ queryKey: ['whatsapp-instances'] })
          // Auto-registra webhook silenciosamente ao conectar
          reactivateWebhook(instanceId, true)
        }
      } catch { /* ignore polling errors */ }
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
            <p className="font-bold text-base">WhatsApp disponível no Plano Profissional</p>
            <p className="text-sm text-muted-foreground mt-1">
              Faça upgrade para conectar até 1 número e disparar campanhas via WhatsApp
            </p>
          </div>
          <Button asChild className="bg-brand-lime hover:bg-brand-lime/90 text-brand-navy font-bold">
            <a href="/billing">Fazer upgrade →</a>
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
              Evolution API · {instances?.length ?? 0}/{whatsappLimit} número{whatsappLimit !== 1 ? 's' : ''}
              {plan === 'business' ? ' (Plano Business)' : ''}
            </p>
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => setShowForm(v => !v)}
          disabled={atLimit}
          title={atLimit ? `Limite de ${whatsappLimit} número(s) atingido` : undefined}
        >
          <Plus size={14} />
          Adicionar
        </Button>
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
                onClick={() => setQrState(null)}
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

        {/* Instance list */}
        {instances?.map(inst => {
          const sc = statusConfig[inst.status]
          return (
            <div key={inst.id} className="flex items-center gap-3 p-3.5 border rounded-xl hover:bg-muted/20 transition-colors group">
              <div className="relative">
                <div className="w-10 h-10 rounded-xl bg-green-100 dark:bg-green-950/40 flex items-center justify-center flex-shrink-0">
                  <WhatsappLogo size={20} className="text-green-600" weight="fill" />
                </div>
                {inst.status === 'connected' && (
                  <div className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-green-500 border-2 border-card" />
                )}
              </div>

              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold">{inst.instance_name}</p>
                <p className="text-xs text-muted-foreground truncate">
                  {inst.phone_number
                    ? `+${inst.phone_number}`
                    : inst.connected_at
                      ? `Conectado em ${new Date(inst.connected_at).toLocaleDateString('pt-BR')}`
                      : 'Não conectado'
                  }
                </p>
              </div>

              <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border ${sc.color}`}>
                {sc.icon}
                {sc.label}
              </span>

              {/* Badge de webhook — sempre visível para instâncias conectadas */}
              {inst.status === 'connected' && (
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

              {/* Botões por estado — visíveis ao hover */}
              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">

                {/* Desconectar (logout) — apenas quando conectado */}
                {inst.status === 'connected' && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs gap-1"
                    onClick={() => confirm({
                      title: `Desconectar "${inst.instance_name}"?`,
                      description: 'O número será deslogado do WhatsApp. Você poderá reconectar depois via QR Code.',
                      confirmLabel: 'Desconectar',
                      onConfirm: () => logoutMutation.mutate(inst.id),
                    })}
                    disabled={logoutMutation.isPending}
                    title="Deslogar do WhatsApp (mantém instância)"
                  >
                    {logoutMutation.isPending ? <CircleNotch size={12} className="animate-spin" /> : <SignOut size={12} />}
                    Desconectar
                  </Button>
                )}

                {/* Re-registrar webhook — apenas conectado com webhook ativo */}
                {inst.status === 'connected' && inst.webhook_registered && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-muted-foreground"
                    onClick={() => reactivateWebhook(inst.id)}
                    disabled={webhookRegisteringId === inst.id}
                    title="Re-registrar webhook"
                  >
                    <Link size={13} />
                  </Button>
                )}

                {/* Reconectar via QR — apenas quando desconectado ou com erro */}
                {(inst.status === 'disconnected' || inst.status === 'error') && (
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

                {/* Reiniciar — não disponível quando aguardando QR */}
                {inst.status !== 'qr_pending' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-muted-foreground hover:text-brand-blue"
                    onClick={() => restartMutation.mutate(inst.id)}
                    disabled={restartMutation.isPending}
                    title="Reiniciar instância na Evolution API"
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
                  onClick={() => confirm({
                    title: `Remover "${inst.instance_name}"?`,
                    description: 'A instância será apagada da Evolution API e removida permanentemente. Esta ação não pode ser desfeita.',
                    confirmLabel: 'Remover',
                    onConfirm: () => deleteMutation.mutate(inst.id),
                  })}
                >
                  <Trash size={14} />
                </Button>
              </div>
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
              <Button type="button" variant="outline" size="sm" onClick={() => { setShowForm(false); reset() }} className="flex-1">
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
