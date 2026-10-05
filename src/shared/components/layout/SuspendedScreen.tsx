import { Link } from 'react-router-dom'
import { Prohibit, SignOut } from '@phosphor-icons/react'
import { useAuth } from '@/app/providers/AuthContext'
import { Button } from '@/shared/ui/button'

interface Props {
  reason: string | null
}

export function SuspendedScreen({ reason }: Props) {
  const { signOut } = useAuth()
  return (
    <div className="fixed inset-0 flex items-center justify-center bg-brand-navy text-white p-6">
      <div className="max-w-md w-full bg-white/5 border border-white/10 backdrop-blur rounded-2xl p-8 text-center space-y-5">
        <div className="w-16 h-16 mx-auto rounded-2xl bg-red-500/15 border border-red-500/30 flex items-center justify-center">
          <Prohibit size={32} weight="fill" className="text-red-400" />
        </div>
        <div>
          <h1 className="text-xl font-bold mb-2">Conta suspensa</h1>
          <p className="text-sm text-white/70">
            Sua conta foi suspensa e o acesso está temporariamente bloqueado.
          </p>
        </div>
        {reason && (
          <div className="bg-black/20 border border-white/10 rounded-xl p-3 text-left">
            <p className="text-[11px] uppercase tracking-wider text-white/50 font-semibold mb-1">Motivo</p>
            <p className="text-sm text-white/90">{reason}</p>
          </div>
        )}
        <div className="space-y-2 pt-2">
          <p className="text-xs text-white/60">
            Entre em contato para regularizar:
          </p>
          <a
            href="mailto:contato@vnone.com.br"
            className="text-sm text-brand-cyan hover:underline font-medium"
          >
            contato@vnone.com.br
          </a>
        </div>
        {/* LGPD: o titular exporta/apaga os próprios dados mesmo com a conta suspensa (rota isenta em paymentGate). */}
        <Link to="/conta" className="block text-xs text-white/60 hover:text-white underline underline-offset-2 transition-colors">
          Exportar ou apagar meus dados
        </Link>
        <Button variant="outline" className="w-full bg-white/5 border-white/20 text-white hover:bg-white/10" onClick={signOut}>
          <SignOut size={14} /> Sair
        </Button>
      </div>
    </div>
  )
}
