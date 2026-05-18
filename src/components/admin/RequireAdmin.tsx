import { Navigate } from 'react-router-dom'
import { CircleNotch } from '@phosphor-icons/react'
import { usePlatformAdmin } from '@/hooks/usePlatformAdmin'

export function RequireAdmin({ children }: { children: React.ReactNode }) {
  const { data: isAdmin, isLoading } = usePlatformAdmin()

  if (isLoading) {
    return (
      <div className="flex-1 flex items-center justify-center min-h-[300px]">
        <CircleNotch size={24} className="animate-spin text-muted-foreground/50" />
      </div>
    )
  }
  if (!isAdmin) return <Navigate to="/dashboard" replace />
  return <>{children}</>
}
