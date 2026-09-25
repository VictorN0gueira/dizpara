// src/features/campaigns/components/preview/MessageBubble.tsx
import { useState } from 'react'
import { FileText, VideoCamera as VideoIcon } from '@phosphor-icons/react'
import { WhatsAppFormattedText } from './formatWhatsAppText'
import type { PreviewBubble } from './previewTypes'

const MAX_INLINE_BUTTONS = 3

export function MessageBubble({ message, time }: { message: PreviewBubble; time: string }) {
  const [expanded, setExpanded] = useState(false)
  const visibleButtons = expanded ? message.buttons : message.buttons.slice(0, MAX_INLINE_BUTTONS)
  const hasMore = message.buttons.length > MAX_INLINE_BUTTONS && !expanded

  return (
    <div className="max-w-[88%] self-start">
      <div className="rounded-b-2xl rounded-tr-2xl shadow-sm overflow-hidden" style={{ background: '#fff' }}>
        {message.header?.kind === 'image' && (
          message.header.url
            ? <img src={message.header.url} alt="" className="w-full object-cover" style={{ maxHeight: 100 }} />
            : <div className="w-full flex items-center justify-center" style={{ height: 80, background: '#eee' }}><span className="text-[10px] text-gray-400">Imagem do cabeçalho</span></div>
        )}
        {message.header?.kind === 'video' && (
          <div className="relative flex items-center justify-center" style={{ height: 72, background: '#000' }}>
            <VideoIcon size={22} className="text-white/70" weight="fill" />
          </div>
        )}
        {message.header?.kind === 'document' && (
          <div className="flex items-center gap-2 px-2 py-2" style={{ background: '#f0f0f0' }}>
            <div className="w-7 h-7 rounded flex items-center justify-center" style={{ background: '#2196F3' }}>
              <FileText size={14} className="text-white" weight="fill" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-[10px] text-gray-700 font-medium truncate">{message.header.filename ?? 'documento.pdf'}</p>
              <p className="text-[9px] text-gray-400">Documento</p>
            </div>
          </div>
        )}

        <div className="px-2.5 py-2">
          {message.header?.kind === 'text' && (
            <p className="text-xs font-semibold text-gray-800 mb-1"><WhatsAppFormattedText text={message.header.text} /></p>
          )}
          <p className="text-xs text-gray-800 whitespace-pre-wrap leading-relaxed break-words">
            <WhatsAppFormattedText text={message.body.slice(0, 400)} />{message.body.length > 400 ? '…' : ''}
          </p>
          {message.footer && <p className="text-[10px] text-gray-400 mt-1">{message.footer}</p>}
          <p className="text-[10px] text-right mt-0.5" style={{ color: '#999' }}>{time} ✓✓</p>
        </div>

        {message.buttons.length > 0 && (
          <div className="border-t" style={{ borderColor: '#eee' }}>
            {visibleButtons.map((b, i) => (
              <p key={i} className="text-[11px] text-center py-1.5 border-b last:border-b-0" style={{ color: '#00A5F4', borderColor: '#eee' }}>
                {b.label}
              </p>
            ))}
            {hasMore && (
              <button type="button" onClick={() => setExpanded(true)} className="w-full text-[11px] text-center py-1.5" style={{ color: '#00A5F4' }}>
                Ver todas as opções
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
