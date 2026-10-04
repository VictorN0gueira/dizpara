// src/features/campaigns/components/preview/CarouselStrip.tsx
import { FileText, VideoCamera as VideoIcon } from '@phosphor-icons/react'
import { WhatsAppFormattedText } from './formatWhatsAppText'
import type { PreviewCarousel } from './previewTypes'

export function CarouselStrip({ message, time }: { message: PreviewCarousel; time: string }) {
  return (
    <div className="max-w-[92%] self-start">
      {message.body && (
        <div className="rounded-2xl shadow-sm mb-1 px-2.5 py-2" style={{ background: '#fff' }}>
          <p className="text-xs text-gray-800 whitespace-pre-wrap leading-relaxed break-words">
            <WhatsAppFormattedText text={message.body} />
          </p>
          <p className="text-[10px] text-right mt-0.5" style={{ color: '#999' }}>{time} ✓✓</p>
        </div>
      )}
      <div className="flex gap-1.5 overflow-x-auto pb-1" style={{ scrollSnapType: 'x mandatory' }}>
        {message.cards.map((card, i) => (
          <div key={i} className="flex-shrink-0 rounded-xl overflow-hidden shadow-sm" style={{ width: 140, background: '#fff', scrollSnapAlign: 'start' }}>
            {card.header?.kind === 'image' && (
              card.header.url
                ? <img src={card.header.url} alt="" className="w-full object-cover" style={{ height: 80 }} />
                : <div className="w-full flex items-center justify-center" style={{ height: 80, background: '#eee' }}><span className="text-[9px] text-gray-400">Imagem</span></div>
            )}
            {card.header?.kind === 'video' && (
              <div className="flex items-center justify-center" style={{ height: 80, background: '#000' }}>
                <VideoIcon size={18} className="text-white/70" weight="fill" />
              </div>
            )}
            {card.header?.kind === 'document' && (
              <div className="flex items-center justify-center" style={{ height: 80, background: '#f0f0f0' }}>
                <FileText size={18} className="text-gray-400" weight="fill" />
              </div>
            )}
            <div className="px-1.5 py-1.5">
              <p className="text-[10px] text-gray-800 leading-snug break-words">{card.body}</p>
            </div>
            {card.buttons.map((b, bi) => (
              <p key={bi} className="text-[10px] text-center py-1 border-t" style={{ color: '#00A5F4', borderColor: '#eee' }}>{b.label}</p>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
