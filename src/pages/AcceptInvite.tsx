import { useState, useEffect } from 'react'
import { useSearchParams, useNavigate, Link } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { CircleNotch, CheckCircle, Warning, Users, Lock, User } from '@phosphor-icons/react'
import { Logo } from '@/components/ui/Logo'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { TERMS_VERSION } from '@/lib/termsVersion'

// Ultimate Code Review 5.11: só exigia 8 caracteres, sem nenhuma checagem de
// complexidade — "12345678" passava, enquanto o cadastro normal (Auth.tsx
// signupSchema) já exige maiúscula+número+símbolo. Mesma política aqui, pra
// não deixar o caminho de convite mais fraco que o de cadastro direto.
const schema = z.object({
  name: z.string().trim().min(2, 'Mínimo 2 caracteres'),
  password: z.string()
    .min(8, 'Mínimo 8 caracteres')
    .regex(/[A-Z]/, 'Deve conter pelo menos 1 letra maiúscula')
    .regex(/[0-9]/, 'Deve conter pelo menos 1 número')
    .regex(/[^A-Za-z0-9]/, 'Deve conter pelo menos 1 símbolo (ex: @, #, !)'),
  confirmPassword: z.string(),
}).refine(data => data.password === data.confirmPassword, {
  message: 'As senhas não coincidem',
  path: ['confirmPassword'],
})

type FormData = z.infer<typeof schema>

type InviteInfo = {
  email: string
  role: 'admin' | 'member'
  org_name?: string
  expires_at: string
}

const ROLE_LABELS: Record<string, string> = {
  admin: 'Administrador',
  member: 'Vendedor',
}

export default function AcceptInvitePage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const token = params.get('token') ?? ''

  const [inviteInfo, setInviteInfo] = useState<InviteInfo | null>(null)
  const [loadingInfo, setLoadingInfo] = useState(true)
  const [tokenError, setTokenError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)
  // Fase 2.6 da auditoria de veracidade/LGPD (2026-07-30): antes era só um
  // texto passivo ("ao criar sua conta você concorda...") — sem ato afirmativo
  // e sem gravar nada. Agora exige o checkbox real, mesmo padrão do cadastro
  // normal (Auth.tsx) e do formulário público (CaptureFormPublic.tsx).
  const [termsAccepted, setTermsAccepted] = useState(false)
  const [termsError, setTermsError] = useState(false)

  const { register, handleSubmit, formState: { errors } } = useForm<FormData>({
    resolver: zodResolver(schema),
  })

  // Valida e pré-carrega informações do convite (sem revelar dados sensíveis)
  useEffect(() => {
    if (!token) {
      setTokenError('Link de convite inválido ou incompleto.')
      setLoadingInfo(false)
      return
    }

    async function loadInvite() {
      try {
        const res = await fetch(
          `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/accept-invite`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
            },
            body: JSON.stringify({ token, preview_only: true }),
          },
        )
        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: 'Convite inválido' }))
          setTokenError(err.error ?? 'Convite inválido ou expirado.')
          return
        }
        const data = await res.json()
        setInviteInfo(data)
      } catch {
        setTokenError('Erro de conexão. Tente novamente.')
      } finally {
        setLoadingInfo(false)
      }
    }

    loadInvite()
  }, [token])

  async function onSubmit(data: FormData) {
    if (!token) return
    // Guarda real, não só um `disabled`/browsewrap — mesmo padrão do Auth.tsx.
    if (!termsAccepted) {
      setTermsError(true)
      toast.error('Você precisa aceitar os Termos de Uso e a Política de Privacidade.')
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/accept-invite`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({
            token,
            name: data.name.trim(),
            password: data.password,
            terms_accepted: true,
            terms_version: TERMS_VERSION,
          }),
        },
      )
      const json = await res.json()
      if (!res.ok) {
        toast.error(json.error ?? 'Erro ao criar conta')
        return
      }
      setDone(true)
      toast.success('Conta criada com sucesso!')
      const timer = setTimeout(() => navigate('/auth'), 2500)
      return () => clearTimeout(timer)
    } catch {
      toast.error('Erro de conexão. Tente novamente.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50/30 flex flex-col items-center justify-center px-4">
      <div className="w-full max-w-md">
        {/* Logo */}
        <div className="flex items-center justify-center gap-2.5 mb-8">
          <Logo variant="badge" size={36} className="shadow-sm" />
          <span className="font-extrabold text-xl text-zinc-900 tracking-tight">DizPara</span>
        </div>

        <div className="bg-white rounded-2xl border border-zinc-100 shadow-sm p-8">
          {loadingInfo ? (
            <div className="flex flex-col items-center gap-3 py-8">
              <CircleNotch size={28} className="animate-spin text-brand-navy" />
              <p className="text-sm text-muted-foreground">Verificando convite...</p>
            </div>
          ) : tokenError ? (
            <div className="flex flex-col items-center gap-4 py-6 text-center">
              <div className="w-14 h-14 rounded-full bg-destructive/10 flex items-center justify-center">
                <Warning size={24} className="text-destructive" weight="fill" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-foreground mb-1">Convite inválido</h2>
                <p className="text-sm text-muted-foreground leading-relaxed">{tokenError}</p>
              </div>
              <Link to="/auth" className="text-sm font-medium text-brand-blue hover:text-brand-navy transition-colors mt-2">
                Ir para o login
              </Link>
            </div>
          ) : done ? (
            <div className="flex flex-col items-center gap-4 py-6 text-center">
              <div className="w-14 h-14 rounded-full bg-green-100 flex items-center justify-center">
                <CheckCircle size={28} className="text-green-600" weight="fill" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-foreground mb-1">Conta criada!</h2>
                <p className="text-sm text-muted-foreground">Redirecionando para o login...</p>
              </div>
            </div>
          ) : (
            <>
              {/* Header do convite */}
              <div className="text-center mb-6">
                <div className="w-14 h-14 rounded-full bg-brand-navy/8 flex items-center justify-center mx-auto mb-3">
                  <Users size={24} className="text-brand-navy" weight="fill" />
                </div>
                <h1 className="text-xl font-bold text-foreground">Você foi convidado!</h1>
                {inviteInfo?.email && (
                  <p className="text-sm text-muted-foreground mt-1">
                    Convite para <span className="font-medium text-foreground">{inviteInfo.email}</span>
                  </p>
                )}
                {inviteInfo?.role && (
                  <span className={[
                    'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold mt-2',
                    inviteInfo.role === 'admin'
                      ? 'bg-purple-100 text-purple-700'
                      : 'bg-blue-100 text-blue-700',
                  ].join(' ')}>
                    {ROLE_LABELS[inviteInfo.role]}
                  </span>
                )}
              </div>

              <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="name" className="flex items-center gap-1.5 text-xs">
                    <User size={12} className="text-muted-foreground" />
                    Seu nome completo
                  </Label>
                  <Input id="name" placeholder="Ex: Maria Silva" {...register('name')} />
                  {errors.name && (
                    <p className="text-xs text-destructive">{errors.name.message}</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="password" className="flex items-center gap-1.5 text-xs">
                    <Lock size={12} className="text-muted-foreground" />
                    Senha (mínimo 8 caracteres)
                  </Label>
                  <Input id="password" type="password" autoComplete="new-password" placeholder="Mín. 8 car., 1 maiúsc., 1 número, 1 símbolo" {...register('password')} />
                  {errors.password && (
                    <p className="text-xs text-destructive">{errors.password.message}</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="confirmPassword" className="flex items-center gap-1.5 text-xs">
                    <Lock size={12} className="text-muted-foreground" />
                    Confirmar senha
                  </Label>
                  <Input id="confirmPassword" type="password" autoComplete="new-password" placeholder="••••••••" {...register('confirmPassword')} />
                  {errors.confirmPassword && (
                    <p className="text-xs text-destructive">{errors.confirmPassword.message}</p>
                  )}
                </div>

                <div className="flex items-start gap-2.5">
                  <input
                    type="checkbox"
                    id="invite-terms-accept"
                    checked={termsAccepted}
                    onChange={e => { setTermsAccepted(e.target.checked); if (e.target.checked) setTermsError(false) }}
                    className="mt-0.5 h-4 w-4 flex-shrink-0 cursor-pointer rounded"
                  />
                  <label htmlFor="invite-terms-accept" className="text-xs leading-relaxed cursor-pointer text-muted-foreground">
                    Li e concordo com os{' '}
                    <Link to="/termos" target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground transition-colors">
                      Termos de Uso
                    </Link>
                    {' '}e a{' '}
                    <Link to="/privacidade" target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground transition-colors">
                      Política de Privacidade
                    </Link>
                    , incluindo o tratamento dos meus dados conforme a LGPD (Lei 13.709/2018).
                  </label>
                </div>
                {termsError && (
                  <p className="text-xs text-destructive flex items-center gap-1">
                    <Warning size={11} /> É necessário aceitar para continuar.
                  </p>
                )}

                <Button type="submit" className="w-full mt-2" disabled={submitting || !termsAccepted}>
                  {submitting
                    ? <><CircleNotch size={14} className="animate-spin mr-2" />Criando conta...</>
                    : 'Criar conta e entrar'
                  }
                </Button>
              </form>

              <p className="text-center text-xs text-muted-foreground mt-4">
                Já tem uma conta?{' '}
                <Link to="/auth" className="text-brand-blue hover:text-brand-navy font-medium transition-colors">
                  Fazer login
                </Link>
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
