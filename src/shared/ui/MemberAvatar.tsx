import { Avatar, AvatarImage, AvatarFallback } from '@/shared/ui/avatar'
import { getInitials } from '@/shared/lib/utils'

interface MemberAvatarProps {
  name: string | null | undefined
  avatarUrl?: string | null
  size?: 'xs' | 'sm' | 'md'
  showName?: boolean
  className?: string
}

const SIZES = {
  xs: 'h-5 w-5 text-[9px]',
  sm: 'h-6 w-6 text-[10px]',
  md: 'h-8 w-8 text-xs',
}

export function MemberAvatar({ name, avatarUrl, size = 'sm', showName, className }: MemberAvatarProps) {
  const initials = getInitials(name || 'U')
  return (
    <span className={`inline-flex items-center gap-1.5 ${className ?? ''}`}>
      <Avatar className={`${SIZES[size]} flex-shrink-0`}>
        {avatarUrl && <AvatarImage src={avatarUrl} alt={name ?? ''} className="object-cover" />}
        <AvatarFallback className="bg-gradient-to-br from-brand-navy to-brand-blue text-white font-bold">
          {initials}
        </AvatarFallback>
      </Avatar>
      {showName && name && (
        <span className="text-xs text-muted-foreground truncate max-w-[80px]">{name.split(' ')[0]}</span>
      )}
    </span>
  )
}
