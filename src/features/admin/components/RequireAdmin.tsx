import { Navigate } from 'react-router-dom'
import { CircleNotch } from '@phosphor-icons/react'
import { usePlatformAdmin } from '@/shared/hooks/usePlatformAdmin'

export function RequireAdmin({ children }: { children: React.ReactNode }) {
  const { data: isAdmin, isLoading, isError, refetch } = usePlatformAdmin()

  if (isLoading) {
    return (
      <div className="flex-1 flex items-center justify-center min-h-[300px]">
        <CircleNotch size={24} className="animate-spin text-muted-foreground/50" />
      </div>
    )
  }
  if (isError) {
    // Falha ao verificar (rede/RPC), não "não é admin" — não redireciona um
    // admin real por uma falha transitória. Oferece tentar de novo.
    return (
      <div className="flex-1 flex flex-col items-center justify-center min-h-[300px] gap-3 text-sm text-muted-foreground">
        <p>Não foi possível verificar suas permissões de administrador.</p>
        <button className="underline" onClick={() => refetch()}>Tentar novamente</button>
      </div>
    )
  }
  if (!isAdmin) return <Navigate to="/dashboard" replace />
  return <>{children}</>
}
