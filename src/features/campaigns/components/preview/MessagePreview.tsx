// src/features/campaigns/components/preview/MessagePreview.tsx
import { MessageBubble } from './MessageBubble'
import { CarouselStrip } from './CarouselStrip'
import { ListMessage } from './ListMessage'
import { LocationMessage } from './LocationMessage'
import { ContactMessage } from './ContactMessage'
import type { PreviewMessage } from './previewTypes'

export function MessagePreview({ message }: { message: PreviewMessage }) {
  const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  switch (message.kind) {
    case 'bubble': return <MessageBubble message={message} time={time} />
    case 'carousel': return <CarouselStrip message={message} time={time} />
    case 'list': return <ListMessage message={message} time={time} />
    case 'location': return <LocationMessage message={message} time={time} />
    case 'contact': return <ContactMessage message={message} time={time} />
  }
}
