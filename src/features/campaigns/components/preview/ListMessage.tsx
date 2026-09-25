// src/features/campaigns/components/preview/ListMessage.tsx
import { useState } from 'react'
import { WhatsAppFormattedText } from './formatWhatsAppText'
import type { PreviewList } from './previewTypes'

export function ListMessage({ message, time }: { message: PreviewList; time: string }) {
  const [sheetOpen, setSheetOpen] = useState(false)

  return (
    <div className="max-w-[88%] self-start relative">
      <div className="rounded-b-2xl rounded-tr-2xl shadow-sm overflow-hidden" style={{ background: '#fff' }}>
        <div className="px-2.5 py-2">
          <p className="text-xs text-gray-800 whitespace-pre-wrap leading-relaxed break-words">
            <WhatsAppFormattedText text={message.body} />
          </p>
          {message.footer && <p className="text-[10px] text-gray-400 mt-1">{message.footer}</p>}
          <p className="text-[10px] text-right mt-0.5" style={{ color: '#999' }}>{time} ✓✓</p>
        </div>
        <button
          type="button"
          onClick={() => setSheetOpen(v => !v)}
          className="w-full text-[11px] text-center py-1.5 border-t"
          style={{ color: '#00A5F4', borderColor: '#eee' }}
        >
          {message.buttonText || 'Ver opções'}
        </button>
      </div>

      {sheetOpen && (
        <div className="mt-1 rounded-xl shadow-sm overflow-hidden" style={{ background: '#fff' }}>
          {message.sections.map((section, si) => (
            <div key={si}>
              <p className="text-[10px] font-semibold text-gray-500 px-2.5 pt-2 pb-1 uppercase">{section.title}</p>
              {section.rows.map((row, ri) => (
                <div key={ri} className="px-2.5 py-1.5 border-t" style={{ borderColor: '#f5f5f5' }}>
                  <p className="text-[11px] text-gray-800">{row.title}</p>
                  {row.description && <p className="text-[10px] text-gray-400">{row.description}</p>}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
