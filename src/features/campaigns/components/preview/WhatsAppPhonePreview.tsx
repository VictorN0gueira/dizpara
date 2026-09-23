import { Phone, VideoCamera, FileText, Microphone } from '@phosphor-icons/react'

// ── WhatsApp phone mockup ─────────────────────────────────────────────────────
// Extraído verbatim de CampaignCreateModal.tsx (Fase 9 da feature de
// interativas) — zero mudança de comportamento. Prepara terreno pra Fase 10
// ganhar um renderizador por tipo de interativa reusando este mesmo mockup
// de telefone.
export function WhatsAppPhonePreview({
  body,
  mediaPreviewUrl,
  mediaType,
}: {
  body: string
  mediaPreviewUrl: string | null
  mediaType: string | null
}) {
  const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

  // Replace variables with example values for preview
  const previewText = body
    .replace(/\{nome\}/g, 'João Silva')
    .replace(/\{email\}/g, 'joao@email.com')
    .replace(/\{telefone\}/g, '(11) 98765-4321')
    .replace(/\{cidade\}/g, 'São Paulo')
    // {empresa} resolve pra leads.category em runtime (categoria do Google Maps,
    // ex. "Restaurante") -- nunca um nome de negócio completo.
    .replace(/\{empresa\}/g, 'Restaurante')
    .replace(/\{data\}/g, new Date().toLocaleDateString('pt-BR'))
    .replace(/\{hora\}/g, time)
    || 'Mensagem da campanha aparecerá aqui...'

  return (
    <div className="flex flex-col items-center w-full px-3 py-4">
      <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-3">
        Preview WhatsApp
      </p>

      {/* Phone frame */}
      <div className="w-[224px] bg-[#111] rounded-[36px] p-[6px] shadow-2xl border border-white/10 ring-1 ring-white/5">
        {/* Notch */}
        <div className="flex justify-center mb-1">
          <div className="w-14 h-1 bg-[#333] rounded-full" />
        </div>

        {/* Screen */}
        <div className="rounded-[28px] overflow-hidden flex flex-col" style={{ height: 430, background: '#E5DDD5' }}>

          {/* WA Header */}
          <div className="flex items-center gap-2 px-3 py-2.5 flex-shrink-0" style={{ background: '#075E54' }}>
            <div
              className="w-8 h-8 rounded-full flex items-center justify-center text-white font-bold text-xs flex-shrink-0"
              style={{ background: '#128C7E' }}
            >
              J
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-white text-xs font-semibold leading-tight">João Silva</p>
              <p className="text-[10px]" style={{ color: 'rgba(255,255,255,0.6)' }}>online</p>
            </div>
            <Phone size={13} className="text-white/60" weight="fill" />
            <VideoCamera size={13} className="text-white/60" weight="fill" />
          </div>

          {/* Chat background */}
          <div
            className="flex-1 p-2 overflow-hidden flex flex-col justify-end gap-1"
            style={{ backgroundImage: 'url("data:image/svg+xml,%3Csvg width=\'20\' height=\'20\' viewBox=\'0 0 20 20\' xmlns=\'http://www.w3.org/2000/svg\'%3E%3Cpath d=\'M0 0h20v20H0V0zm10 17.5c4.14 0 7.5-3.36 7.5-7.5S14.14 2.5 10 2.5 2.5 5.86 2.5 10s3.36 7.5 7.5 7.5z\' fill=\'%23B9B9B9\' fill-opacity=\'0.08\' fill-rule=\'evenodd\'/%3E%3C/svg%3E")' }}
          >
            {/* Received message bubble */}
            <div className="max-w-[88%] self-start">
              <div
                className="rounded-b-2xl rounded-tr-2xl shadow-sm overflow-hidden"
                style={{ background: '#fff' }}
              >
                {/* Media preview */}
                {mediaPreviewUrl && mediaType === 'image' && (
                  <img
                    src={mediaPreviewUrl}
                    alt="preview"
                    className="w-full object-cover"
                    style={{ maxHeight: 100 }}
                  />
                )}
                {mediaPreviewUrl && (mediaType === 'document' || mediaType === 'pdf') && (
                  <div className="flex items-center gap-2 px-2 py-2" style={{ background: '#f0f0f0' }}>
                    <div className="w-7 h-7 rounded flex items-center justify-center" style={{ background: '#2196F3' }}>
                      <FileText size={14} className="text-white" weight="fill" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-[10px] text-gray-700 font-medium truncate">documento.pdf</p>
                      <p className="text-[9px] text-gray-400">PDF</p>
                    </div>
                  </div>
                )}
                {mediaPreviewUrl && mediaType === 'video' && (
                  <div className="relative flex items-center justify-center" style={{ height: 72, background: '#000' }}>
                    <VideoCamera size={22} className="text-white/70" weight="fill" />
                    <span className="absolute bottom-1 right-1 text-white text-[9px] bg-black/50 px-1 rounded">0:15</span>
                  </div>
                )}

                {/* Text */}
                <div className="px-2.5 py-2">
                  <p className="text-xs text-gray-800 whitespace-pre-wrap leading-relaxed break-words">
                    {previewText.slice(0, 200)}{previewText.length > 200 ? '...' : ''}
                  </p>
                  <p className="text-[10px] text-right mt-0.5" style={{ color: '#999' }}>
                    {time} ✓✓
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* WA Input bar */}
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
