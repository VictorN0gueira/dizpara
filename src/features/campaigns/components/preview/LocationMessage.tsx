// src/features/campaigns/components/preview/LocationMessage.tsx
import { MapPin } from '@phosphor-icons/react'
import type { PreviewLocation } from './previewTypes'

export function LocationMessage({ message, time }: { message: PreviewLocation; time: string }) {
  return (
    <div className="max-w-[88%] self-start">
      <div className="rounded-b-2xl rounded-tr-2xl shadow-sm overflow-hidden" style={{ background: '#fff' }}>
        <div className="w-full flex items-center justify-center" style={{ height: 100, background: '#dde8e0' }}>
          <MapPin size={28} className="text-[#25D366]" weight="fill" />
        </div>
        <div className="px-2.5 py-2">
          {message.name && <p className="text-xs font-semibold text-gray-800">{message.name}</p>}
          {message.address && <p className="text-[10px] text-gray-500">{message.address}</p>}
          <p className="text-[10px] text-right mt-0.5" style={{ color: '#999' }}>{time} ✓✓</p>
        </div>
      </div>
    </div>
  )
}
