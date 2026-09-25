// src/features/campaigns/components/preview/PhoneFrame.tsx
//
// Moldura de celular extraída de WhatsAppPhonePreview.tsx (versão anterior
// a este bloco) -- puro "chrome" (moldura, notch, header verde do
// WhatsApp, fundo de chat, barra de input), sem NENHUM conteúdo de
// mensagem embutido. `children` entra dentro da área de "chat background".

import { Phone, VideoCamera, Microphone } from '@phosphor-icons/react'

interface PhoneFrameProps {
  contactName?: string
  children: React.ReactNode
}

export function PhoneFrame({ contactName = 'João Silva', children }: PhoneFrameProps) {
  return (
    <div className="flex flex-col items-center w-full px-3 py-4">
      <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-3">
        Preview WhatsApp
      </p>

      <div className="w-[224px] bg-[#111] rounded-[36px] p-[6px] shadow-2xl border border-white/10 ring-1 ring-white/5">
        <div className="flex justify-center mb-1">
          <div className="w-14 h-1 bg-[#333] rounded-full" />
        </div>

        <div className="rounded-[28px] overflow-hidden flex flex-col" style={{ height: 430, background: '#E5DDD5' }}>
          <div className="flex items-center gap-2 px-3 py-2.5 flex-shrink-0" style={{ background: '#075E54' }}>
            <div
              className="w-8 h-8 rounded-full flex items-center justify-center text-white font-bold text-xs flex-shrink-0"
              style={{ background: '#128C7E' }}
            >
              {contactName.charAt(0).toUpperCase()}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-white text-xs font-semibold leading-tight">{contactName}</p>
              <p className="text-[10px]" style={{ color: 'rgba(255,255,255,0.6)' }}>online</p>
            </div>
            <Phone size={13} className="text-white/60" weight="fill" />
            <VideoCamera size={13} className="text-white/60" weight="fill" />
          </div>

          {/* Chat background -- overflow-y-auto (não overflow-hidden como
              antes) porque agora o conteúdo pode ser mais alto que a tela
              fixa (carrossel, sheet de lista expandida). */}
          <div
            className="flex-1 p-2 overflow-y-auto overflow-x-hidden flex flex-col justify-end gap-1"
            style={{ backgroundImage: 'url("data:image/svg+xml,%3Csvg width=\'20\' height=\'20\' viewBox=\'0 0 20 20\' xmlns=\'http://www.w3.org/2000/svg\'%3E%3Cpath d=\'M0 0h20v20H0V0zm10 17.5c4.14 0 7.5-3.36 7.5-7.5S14.14 2.5 10 2.5 2.5 5.86 2.5 10s3.36 7.5 7.5 7.5z\' fill=\'%23B9B9B9\' fill-opacity=\'0.08\' fill-rule=\'evenodd\'/%3E%3C/svg%3E")' }}
          >
            {children}
          </div>

          <div className="flex items-center gap-1.5 px-2 py-2 flex-shrink-0" style={{ background: '#F0F0F0' }}>
            <div className="flex-1 rounded-full px-3 py-1.5 flex items-center" style={{ background: '#fff' }}>
              <p className="text-[10px]" style={{ color: '#aaa' }}>Mensagem</p>
            </div>
            <div className="w-7 h-7 rounded-full flex items-center justify-center" style={{ background: '#075E54' }}>
              <Microphone size={11} className="text-white" weight="fill" />
            </div>
          </div>
        </div>
      </div>

      <p className="text-[10px] text-muted-foreground mt-2 text-center leading-tight">
        Prévia de como o destinatário<br />verá a mensagem
      </p>
    </div>
  )
}
