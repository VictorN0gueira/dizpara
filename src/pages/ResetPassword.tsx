import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { Lock, Eye, EyeSlash } from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { Logo } from '@/components/ui/Logo'
import { BrandLoader } from '@/components/ui/BrandLoader'

const resetSchema = z.object({
  password: z.string().min(8, 'Mínimo 8 caracteres'),
  confirmPassword: z.string().min(8, 'Mínimo 8 caracteres'),
}).refine(data => data.password === data.confirmPassword, {
  message: 'As senhas não coincidem',
  path: ['confirmPassword'],
})

type ResetForm = z.infer<typeof resetSchema>

export default function ResetPasswordPage() {
  const navigate = useNavigate()
  // Ref para o fallback timer não precisar de navigate no dep array do useEffect
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate

  const [loading, setLoading] = useState(false)
  const [ready, setReady] = useState(false)
  const [showPassword, setShowPassword] = useState(false)

  const { register, handleSubmit, formState: { errors } } = useForm<ResetForm>({
    resolver: zodResolver(resetSchema),
  })

  useEffect(() => {
    let settled = false

    // PASSWORD_RECOVERY é disparado pelo Supabase JS quando detecta type=recovery no hash da URL.
    // O evento ocorre via setTimeout(0) após a inicialização, então o useEffect sempre o captura.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        settled = true
        setReady(true)
      }
    })

    // Fallback: se nenhum evento chegar em 4s (link inválido/expirado), redireciona ao login
    const timer = setTimeout(() => {
      if (!settled) navigateRef.current('/auth', { replace: true })
    }, 4000)

    return () => {
      subscription.unsubscribe()
      clearTimeout(timer)
    }
  }, []) // deps vazios — navigate é estável no React Router v6; useRef evita a regra do lint

  async function onSubmit(data: ResetForm) {
    setLoading(true)
    try {
      const { error } = await supabase.auth.updateUser({ password: data.password })
      if (error) {
        toast.error('Não foi possível redefinir a senha. O link pode ter expirado.')
        return
      }
      toast.success('Senha redefinida com sucesso! Faça login com a nova senha.')
      await supabase.auth.signOut()
      // Hard-navigate após signOut: evita race condition entre o evento SIGNED_OUT
      // propagando pelo AuthContext e o PublicRoute em /auth verificar user != null
      // (o que redirecionaria para /dashboard antes do state atualizar).
      window.location.replace('/auth')
    } catch {
      toast.error('Erro de conexão. Tente novamente.')
    } finally {
      setLoading(false)
    }
  }

  if (!ready) {
    return (
      <div className="min-h-screen w-full flex items-center justify-center"
        style={{ background: 'linear-gradient(135deg, #060818 0%, #0d1023 100%)' }}>
        <BrandLoader />
      </div>
    )
  }

  return (
    <div
      className="min-h-screen w-full flex items-center justify-center p-4"
      style={{ background: 'radial-gradient(ellipse at 20% 50%, #0a0a2e 0%, #060818 50%, #000008 100%)' }}
    >
      <div className="w-full max-w-sm">
        <div className="flex items-center justify-center gap-2 mb-8">
          <Logo variant="badge" size={36} />
          <span className="font-extrabold text-xl text-white">DizPara</span>
        </div>

        <div
          className="rounded-2xl p-8 text-white"
          style={{ background: '#090b13', border: '1px solid rgba(255,255,255,0.06)' }}
        >
          <h1 className="text-2xl font-bold mb-1 text-white">Redefinir senha</h1>
          <p className="text-sm mb-6" style={{ color: 'rgba(255,255,255,0.78)' }}>
            Escolha uma senha segura com pelo menos 8 caracteres.
          </p>

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold mb-1.5 text-white/80">Nova senha</label>
              <div
                className="relative flex items-center rounded-xl"
                style={{ background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.2)' }}
              >
                <Lock size={15} className="absolute left-3.5 pointer-events-none" style={{ color: 'rgba(255,255,255,0.4)' }} />
                <input
                  type={showPassword ? 'text' : 'password'}
                  placeholder="Mín. 8 caracteres"
                  autoComplete="new-password"
                  className="w-full h-11 pl-10 pr-10 text-sm bg-transparent outline-none text-white placeholder-white/45"
                  {...register('password')}
                />
                <button
                  type="button"
                  className="absolute right-3 transition-colors"
                  aria-label={showPassword ? 'Esconder senha' : 'Mostrar senha'}
                  onClick={() => setShowPassword(v => !v)}
                  style={{ color: 'rgba(255,255,255,0.55)' }}
                >
                  {showPassword ? <EyeSlash size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {errors.password && (
                <p className="text-xs mt-1.5" style={{ color: '#f87171' }}>{errors.password.message}</p>
              )}
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5 text-white/80">Confirmar senha</label>
              <div
                className="relative flex items-center rounded-xl"
                style={{ background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.2)' }}
              >
                <Lock size={15} className="absolute left-3.5 pointer-events-none" style={{ color: 'rgba(255,255,255,0.4)' }} />
                <input
                  type={showPassword ? 'text' : 'password'}
                  placeholder="Repita a nova senha"
                  autoComplete="new-password"
                  className="w-full h-11 pl-10 pr-4 text-sm bg-transparent outline-none text-white placeholder-white/45"
                  {...register('confirmPassword')}
                />
              </div>
              {errors.confirmPassword && (
                <p className="text-xs mt-1.5" style={{ color: '#f87171' }}>{errors.confirmPassword.message}</p>
              )}
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full h-11 rounded-xl text-sm font-bold text-white transition-all disabled:opacity-60"
              style={{
                background: 'linear-gradient(135deg, #0A0A93, #008BFE)',
                boxShadow: '0 4px 20px rgba(0,139,254,0.3)',
              }}
            >
              {loading ? 'Salvando...' : 'Salvar nova senha'}
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}
