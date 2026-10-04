import { UsersThree } from '@phosphor-icons/react'

// Avatar de grupo de WhatsApp (foto ou fallback genérico). Extraído de
// WhatsAppGroups.tsx para ser reaproveitado também no detalhe do grupo
// (WhatsAppGroupDetail.tsx).
export function GroupAvatar({
  url, name, size = 'md',
}: {
  url: string | null
  name: string
  size?: 'md' | 'lg'
}) {
  const dimension = size === 'lg' ? 'w-16 h-16' : 'w-11 h-11'
  const iconSize = size === 'lg' ? 28 : 20

  if (url) {
    return (
      <img
        src={url}
        alt={name}
        loading="lazy"
        className={`${dimension} rounded-xl object-cover flex-shrink-0 border border-border`}
      />
    )
  }
  return (
    <div className={`${dimension} rounded-xl bg-brand-blue/10 border border-brand-blue/20 flex items-center justify-center flex-shrink-0`}>
      <UsersThree size={iconSize} className="text-brand-blue" />
    </div>
  )
}
