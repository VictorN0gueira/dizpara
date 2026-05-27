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
  ArrowRight,
  ArrowLeft,
  CaretRight,
  Eye,
  EyeSlash,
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
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import type { DbEmailConfig, DbWhatsAppInstance } from '@/types/database'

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

// Logo Outlook (Microsoft) — SVG inline com as cores oficiais.
function OutlookLogo({ size = 18, className = '' }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} className={className} aria-label="Outlook" role="img">
      <rect x="2" y="6" width="30" height="36" rx="4" fill="#0078D4"/>
      <ellipse cx="17" cy="24" rx="8" ry="9" fill="white" opacity="0.95"/>
      <ellipse cx="17" cy="24" rx="4.5" ry="5.5" fill="#0078D4"/>
      <rect x="28" y="12" width="18" height="24" rx="3" fill="#50D9FF"/>
      <line x1="31" y1="18" x2="43" y2="18" stroke="white" strokeWidth="2.2" strokeLinecap="round"/>
      <line x1="31" y1="23" x2="43" y2="23" stroke="white" strokeWidth="2.2" strokeLinecap="round"/>
      <line x1="31" y1="28" x2="39" y2="28" stroke="white" strokeWidth="2.2" strokeLinecap="round"/>
    </svg>
  )
}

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
  const [showGmailWizard, setShowGmailWizard] = useState(false)
  const [showOutlookWizard, setShowOutlookWizard] = useState(false)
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
    const userLower = data.smtp_user.trim().toLowerCase()
    if (configs?.some(c => c.smtp_user?.toLowerCase() === userLower)) {
      toast.error('Esta conta de email já está conectada nesta organização.')
      return
    }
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
    if (error) {
      // Pode ser limite do plano (trigger 031) ou qualquer outro erro do DB.
      // react-hook-form descarta exceptions throwed dentro do handler — entao
      // mostra toast manualmente em vez de jogar o erro.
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
        <div className="flex items-center gap-2">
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
            onClick={() => setShowOutlookWizard(true)}
            disabled={atLimit}
            title={atLimit ? `Limite de ${emailLimit} conta${emailLimit !== 1 ? 's' : ''} atingido` : 'Conectar conta Outlook ou Microsoft 365'}
            className="gap-2"
          >
            <OutlookLogo size={14} /> Conectar Outlook
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setShowForm(v => !v)}
            disabled={atLimit}
            title={atLimit ? `Limite de ${emailLimit} conta${emailLimit !== 1 ? 's' : ''} atingido para o plano ${PLAN_LABELS[plan] ?? plan}` : 'Adicionar conta SMTP manual'}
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

      <OutlookWizard
        open={showOutlookWizard}
        onClose={() => setShowOutlookWizard(false)}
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
              {isGmail   ? <GmailLogo size={18} /> :
               isOutlook ? <OutlookLogo size={20} /> :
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
                {isOutlook && (
                  <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/30">
                    Outlook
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
            <p className="text-sm font-semibold">Nova conta SMTP</p>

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
  const isValidEmail = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/.test(emailTrim)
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
        const { data: updated, error: updErr } = await db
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
        const { data: inserted, error: insErr } = await db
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

// ─── Outlook Wizard ──────────────────────────────────────────
// Conecta conta Outlook (pessoal ou Microsoft 365) via SMTP.
// Host: smtp.office365.com:587 — funciona para outlook.com, hotmail.com, live.com
// e Microsoft 365 Business (desde que SMTP AUTH esteja habilitado pelo admin).
// Contas com MFA ativado precisam de senha de app — contas sem MFA podem usar
// a senha normal (Microsoft ainda aceita para contas sem MFA em muitos planos).

function OutlookWizard({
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
  const [password, setPassword] = useState('')
  const [showPwd, setShowPwd] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [createdId, setCreatedId] = useState<string | null>(null)

  function reset() {
    setStep(1); setDisplayName(''); setEmail(''); setPassword('')
    setShowPwd(false); setSubmitting(false); setSubmitError(null)
    setCreatedId(null)
  }

  function handleClose() {
    if (submitting) return
    reset(); onClose()
  }

  function sanitizeHeader(v: string): string {
    return v.replace(/[\r\n\t\0]/g, '').trim()
  }

  const emailTrim   = email.trim().toLowerCase()
  const isValidEmail = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/.test(emailTrim)
  const cleanPwd    = password.replace(/\s+/g, '')
  const isValidPwd  = cleanPwd.length >= 1
  const cleanName   = sanitizeHeader(displayName)
  const isValidName = cleanName.length > 0 && cleanName.length <= 80

  // Detecta tipo de conta para personalizar instruções
  const isPersonal  = /^.+@(outlook|hotmail|live|msn)\./i.test(emailTrim)

  async function submit() {
    if (!orgId) { setSubmitError('Organização não carregada'); return }
    if (!isValidEmail || !isValidPwd || !isValidName) {
      setSubmitError('Preencha todos os campos corretamente')
      return
    }
    if (!createdId && existingEmails.includes(emailTrim)) {
      setSubmitError('Esta conta já está conectada nesta organização.')
      return
    }
    setSubmitError(null)
    setSubmitting(true)
    try {
      let configId: string

      // Conta pessoal (outlook.com/hotmail/live) usa servidor diferente do M365
      const smtpHost = isPersonal ? 'smtp-mail.outlook.com' : 'smtp.office365.com'

      if (createdId) {
        const { data: updated, error: updErr } = await db
          .from('email_configs')
          .update({
            name: cleanName,
            smtp_host: smtpHost,
            smtp_user: emailTrim,
            smtp_password: cleanPwd,
            from_name: cleanName,
            from_email: emailTrim,
            is_verified: false,
          })
          .eq('id', createdId)
          .eq('org_id', orgId)
          .select('id')
          .single()
        if (updErr || !updated) {
          setCreatedId(null)
          throw new Error(updErr?.message ?? 'Falha ao atualizar conta')
        }
        configId = updated.id
      } else {
        const { data: inserted, error: insErr } = await db
          .from('email_configs')
          .insert({
            org_id: orgId,
            name: cleanName,
            provider: 'outlook',
            smtp_host: smtpHost,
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
          throw new Error(friendlyLimitError(insErr) || 'Falha ao salvar conta')
        }
        configId = inserted.id
        setCreatedId(configId)
      }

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

      let json: { ok?: boolean; error?: string }
      try {
        json = await res.json()
      } catch {
        throw new Error(`Backend retornou resposta inválida (HTTP ${res.status}). Clique "Testar" na conta para reverificar.`)
      }

      if (!json.ok) {
        const isAuthErr = /credenc|auth|535|5\.7\.|invalid login|password|username|authentication/i.test(json.error ?? '')
        const isBasicAuthDisabled = /basic auth.*disabled|desabilitou autenticação básica|5\.7\.139/i.test(json.error ?? '')
        const isSmtpOff = !isBasicAuthDisabled && /smtp.*disabled|not allowed|client was not authenticated/i.test(json.error ?? '')
        const friendly = isBasicAuthDisabled
          ? 'Esta conta Microsoft desabilitou autenticação básica por SMTP (política da Microsoft). Não é possível conectar com usuário e senha — a conta exige OAuth2. Use Gmail ou outro provedor para campanhas.'
          : isSmtpOff
            ? isPersonal
              ? 'Microsoft bloqueou o acesso SMTP. Acesse outlook.live.com → Configurações → Email → Sincronizar email → ative "Permitir que dispositivos e aplicativos usem POP".'
              : 'SMTP AUTH está desabilitado nesta conta Microsoft 365. Peça ao administrador para habilitar "Authenticated SMTP" no Exchange Admin Center.'
            : isAuthErr
              ? isPersonal
                ? 'Autenticação recusada pelo Microsoft. Verifique se a senha de app está correta e se "Permitir que dispositivos usem POP" está ativo em outlook.live.com → Configurações → Email → Sincronizar email.'
                : 'Credenciais incorretas. Verifique o e-mail e a senha. Se usar MFA no Microsoft 365, crie uma senha de app no portal Microsoft.'
              : json.error ?? 'Falha ao testar conexão Outlook'
        setSubmitError(friendly)
        onConnected()
        return
      }

      toast.success(`Outlook conectado: ${emailTrim}`)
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
            <OutlookLogo size={20} /> Conectar Outlook
          </DialogTitle>
        </DialogHeader>

        {/* Stepper */}
        <div className="flex items-center gap-1.5 mb-1">
          {[1, 2, 3].map(n => (
            <div
              key={n}
              className={`flex-1 h-1 rounded-full transition-colors ${n <= step ? 'bg-[#0078D4]' : 'bg-muted'}`}
            />
          ))}
        </div>
        <p className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider">
          Passo {step} de 3
        </p>

        {step === 1 && (
          <div className="space-y-4">
            <div>
              <h3 className="text-base font-semibold">Outlook pessoal ou Microsoft 365?</h3>
              <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                A DizPara conecta via SMTP — o mesmo protocolo que qualquer cliente de e-mail usa.
              </p>
            </div>

            <div className="space-y-3">
              {/* Card: Conta pessoal */}
              <div className="border rounded-xl p-4 bg-blue-50/60 dark:bg-blue-950/20 border-blue-200 dark:border-blue-800">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-lg">👤</span>
                  <span className="text-sm font-semibold text-blue-900 dark:text-blue-300">Conta pessoal</span>
                  <span className="ml-auto text-[11px] font-medium text-blue-600 dark:text-blue-400 bg-blue-100 dark:bg-blue-900/40 px-2 py-0.5 rounded-full">~300 e-mails/dia</span>
                </div>
                <ul className="text-xs text-blue-800 dark:text-blue-400 space-y-1 leading-relaxed list-none">
                  <li>📧 outlook.com, hotmail.com, live.com</li>
                  <li>✅ Sem 2FA: use sua senha normal</li>
                  <li>🔐 Com 2FA: use uma senha de app</li>
                </ul>
              </div>

              {/* Card: Microsoft 365 Business */}
              <div className="border rounded-xl p-4 bg-slate-50/80 dark:bg-slate-900/30 border-slate-200 dark:border-slate-700">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-lg">🏢</span>
                  <span className="text-sm font-semibold">Microsoft 365 Business</span>
                  <span className="ml-auto text-[11px] font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-900/30 px-2 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-800">~10.000 e-mails/dia</span>
                </div>
                <ul className="text-xs text-muted-foreground space-y-1 leading-relaxed list-none">
                  <li>🏷️ E-mail com domínio da sua empresa</li>
                  <li>✅ Sem MFA: peça ao admin para habilitar SMTP AUTH</li>
                  <li>🔐 Com MFA: use uma senha de app</li>
                </ul>
              </div>
            </div>

            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Não sabe qual é o seu? Se seu e-mail termina em <strong>@outlook.com</strong>, <strong>@hotmail.com</strong> ou <strong>@live.com</strong>, é pessoal. Caso contrário, é corporativo.
            </p>

            <div className="flex justify-between gap-2">
              <Button variant="ghost" size="sm" onClick={handleClose}>Cancelar</Button>
              <Button size="sm" onClick={() => setStep(2)} className="gap-1">
                Próximo <ArrowRight size={12} />
              </Button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div>
              <h3 className="text-base font-semibold">Antes de conectar: habilitar SMTP</h3>
              <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                Para contas <strong>outlook.com / hotmail.com</strong>, o acesso SMTP vem <strong>desabilitado por padrão</strong> — precisa ativar uma vez antes de conectar.
              </p>
            </div>

            {/* Passo obrigatório: habilitar POP/SMTP */}
            <div className="border border-amber-200 dark:border-amber-800 rounded-xl p-4 bg-amber-50/60 dark:bg-amber-950/20 space-y-3">
              <div className="flex items-center gap-2">
                <span className="text-base">⚙️</span>
                <span className="text-sm font-semibold text-amber-900 dark:text-amber-300">Passo obrigatório — habilitar acesso SMTP</span>
              </div>
              <a
                href="https://outlook.live.com/mail/0/options/mail/popImapAccess"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 bg-white dark:bg-zinc-900 border border-amber-300 dark:border-amber-700 rounded-lg px-3 py-2.5 hover:bg-amber-50 dark:hover:bg-amber-950/30 transition-colors group w-fit"
              >
                <span className="text-xs font-semibold text-[#0078D4]">Abrir configurações do Outlook</span>
                <CaretRight size={11} className="text-[#0078D4] group-hover:translate-x-0.5 transition-transform" />
              </a>
              <ol className="text-xs space-y-1.5 text-amber-800 dark:text-amber-400 list-decimal pl-4 leading-relaxed">
                <li>Faça login no outlook.live.com</li>
                <li>Na página que abrir, ative <strong>"Permitir que dispositivos e aplicativos usem POP"</strong></li>
                <li>Clique em <strong>Salvar</strong></li>
              </ol>
            </div>

            {/* 2FA */}
            <div className="border rounded-xl p-4 space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-base">🔐</span>
                <span className="text-sm font-semibold">Tem 2FA ativado?</span>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed pl-6">
                Se a verificação em duas etapas está <strong>ativa</strong>, use uma senha de app no próximo passo (não a senha normal).{' '}
                <a href="https://account.live.com/proofs/manage/additional" target="_blank" rel="noopener noreferrer" className="text-[#0078D4] underline">Criar senha de app →</a>
                <br/>Se está <strong>desativada</strong> (como aparece no portal), use a senha normal.
              </p>
            </div>

            <div className="flex justify-between gap-2">
              <Button variant="ghost" size="sm" onClick={() => setStep(1)} className="gap-1">
                <ArrowLeft size={12} /> Voltar
              </Button>
              <Button size="sm" onClick={() => setStep(3)} className="gap-1">
                Próximo <ArrowRight size={12} />
              </Button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3">
            <h3 className="text-base font-semibold">Cole as informações</h3>
            <div className="space-y-1.5">
              <Label htmlFor="outlook-name">Apelido pra essa conta</Label>
              <Input
                id="outlook-name"
                value={displayName}
                onChange={e => setDisplayName(e.target.value)}
                placeholder="Ex: Comercial, Suporte, Marketing"
                autoFocus
                disabled={submitting}
              />
              <p className="text-[10px] text-muted-foreground">Vai aparecer como nome do remetente nos e-mails enviados.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="outlook-email">E-mail Outlook / Microsoft</Label>
              <Input
                id="outlook-email"
                type="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="voce@outlook.com ou voce@empresa.com"
                autoComplete="email"
                spellCheck={false}
                disabled={submitting}
              />
              {email.trim() && !isValidEmail && (
                <p className="text-[11px] text-destructive">E-mail inválido</p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="outlook-pwd">Senha {isPersonal && email.trim() ? '(ou senha de app)' : ''}</Label>
              <div className="flex gap-1">
                <Input
                  id="outlook-pwd"
                  type={showPwd ? 'text' : 'password'}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder={isPersonal ? 'Senha normal ou senha de app de 16 chars' : 'Senha da conta Microsoft 365'}
                  autoComplete="off"
                  spellCheck={false}
                  className="flex-1"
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
              <p className="text-[10px] text-muted-foreground">A senha fica protegida por isolamento de organização (RLS) e nunca é visível para outros usuários.</p>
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
                className="gap-1.5 bg-[#0078D4] hover:bg-[#006CBE] text-white"
              >
                {submitting ? <CircleNotch size={12} className="animate-spin" /> : <OutlookLogo size={12} />}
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
