// src/features/campaigns/components/preview/ContactMessage.tsx
import { User } from '@phosphor-icons/react'
import type { PreviewContact } from './previewTypes'

export function ContactMessage({ message, time }: { message: PreviewContact; time: string }) {
  return (
    <div className="max-w-[88%] self-start">
      <div className="rounded-b-2xl rounded-tr-2xl shadow-sm overflow-hidden" style={{ background: '#fff' }}>
        {message.contacts.map((c, i) => (
          <div key={i} className="flex items-center gap-2 px-2.5 py-2 border-b last:border-b-0" style={{ borderColor: '#f5f5f5' }}>
            <div className="w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0" style={{ background: '#e0e0e0' }}>
              <User size={16} className="text-gray-500" weight="fill" />
            </div>
            <div className="min-w-0">
              <p className="text-xs text-gray-800 font-medium truncate">{c.fullName}</p>
              <p className="text-[10px] text-gray-400 truncate">{c.phone}{c.organization ? ` · ${c.organization}` : ''}</p>
            </div>
          </div>
        ))}
        <p className="text-[10px] text-right px-2.5 pb-1.5" style={{ color: '#999' }}>{time} ✓✓</p>
      </div>
    </div>
  )
}
