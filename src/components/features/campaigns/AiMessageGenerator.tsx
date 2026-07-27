import { useState } from 'react'
import { createPortal } from 'react-dom'
import { X, Sparkle, CircleNotch, ArrowClockwise, Check, Warning } from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import type { InteractiveMessage } from '@/lib/interactive/types'

type Channel = 'whatsapp' | 'email'
type Tone = 'informal' | 'formal' | 'urgente' | 'amigavel'

const TONE_OPTIONS: { key: Tone; label: string; desc: string }[] = [
  { key: 'informal',  label: 'Casual',    desc: 'Descontraído e amigável' },
  { key: 'formal',    label: 'Formal',    desc: 'Profissional e respeitoso' },
  { key: 'urgente',   label: 'Urgente',   desc: 'Gera ação imediata' },
  { key: 'amigavel',  label: 'Empático',  desc: 'Caloroso e próximo' },
]

// Presets de intenção (Fase 11 da feature de interativas) — a IA NUNCA
// inventa botões (custaria parsing + validação + risco de JSON malformado
// saindo do modelo); a taxonomia de intenção é fixa e fechada, então os 4
// presets abaixo são estáticos, escolhidos pelo usuário ao lado do texto
// gerado. 'Confirmar' não mapeia intent nos botões — cancelar/remarcar um
// compromisso não é pedir pra sair do WhatsApp (ver Camada 6).
const INTENT_PRESETS: { key: string; label: string; interactive: InteractiveMessage }[] = [
  {
    key: 'qualificar',
    label: 'Qualificar',
    interactive: {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'Tenho interesse', id: 'opt_interesse', intent: 'interessado' },
        { kind: 'reply', label: 'Talvez depois', id: 'opt_talvez', intent: 'talvez' },
        { kind: 'reply', label: 'Não tenho interesse', id: 'opt_sem_interesse', intent: 'sem_interesse' },
      ],
    },
  },
  {
    key: 'agendar',
    label: 'Agendar',
    interactive: {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'Quero agendar', id: 'opt_agendar', intent: 'interessado' },
        { kind: 'reply', label: 'Ainda não', id: 'opt_ainda_nao', intent: 'talvez' },
      ],
    },
  },
  {
    key: 'confirmar',
    label: 'Confirmar',
    interactive: {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'Confirmar', id: 'opt_confirmar' },
        { kind: 'reply', label: 'Remarcar', id: 'opt_remarcar' },
        { kind: 'reply', label: 'Cancelar', id: 'opt_cancelar' },
      ],
    },
  },
  {
    key: 'pesquisar',
    label: 'Pesquisar',
    interactive: {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'Ótimo', id: 'opt_otimo' },
        { kind: 'reply', label: 'Regular', id: 'opt_regular' },
        { kind: 'reply', label: 'Ruim', id: 'opt_ruim' },
      ],
    },
  },
]

interface AiMessageGeneratorProps {
  channel: Channel
  onUse: (message: string, interactive?: InteractiveMessage) => void
  onClose: () => void
}

export function AiMessageGenerator({ channel, onUse, onClose }: AiMessageGeneratorProps) {
  const [prompt, setPrompt] = useState('')
  const [tone, setTone] = useState<Tone>('informal')
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedPresetKey, setSelectedPresetKey] = useState<string | null>(null)

  async function generate() {
    if (!prompt.trim()) return
    setLoading(true)
    setError(null)
    setResult(null)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 30_000)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const token = session?.access_token
      if (!token) throw new Error('Não autenticado')

      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/generate-message`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
          },
          body: JSON.stringify({ prompt, channel, tone, model: 'openai' }),
          signal: controller.signal,
        }
      )
      const json = await res.json() as { message?: string; error?: string }
      if (!res.ok || json.error) throw new Error(json.error ?? 'Erro ao gerar mensagem')
      setResult(json.message ?? '')
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setError('Tempo esgotado. Tente novamente.')
      } else {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      clearTimeout(timer)
      setLoading(false)
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />

      <div className="relative w-[calc(100%-2rem)] max-w-lg max-h-[90dvh] bg-card rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-scale-in">
        {/* Header */}
        <div
          className="flex items-center justify-between px-6 pt-5 pb-4 border-b flex-shrink-0"
          style={{ background: 'linear-gradient(135deg, rgba(10,10,147,0.04) 0%, rgba(9,192,224,0.04) 100%)' }}
        >
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl flex items-center justify-center" style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}>
              <Sparkle size={15} className="text-white" weight="fill" />
            </div>
            <div>
              <h3 className="text-sm font-bold">Gerar com IA</h3>
              <p className="text-[10px] text-muted-foreground">Redação automática de mensagens</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        {/* Form */}
        <div className="px-6 py-5 space-y-4 overflow-y-auto flex-1 scrollbar-thin">

          {/* Prompt */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-foreground">
              O que você quer comunicar?
            </label>
            <textarea
              rows={3}
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              placeholder={channel === 'whatsapp'
                ? 'Ex: Promoção de Black Friday com 30% de desconto em todo o portfólio, válida só hoje'
                : 'Ex: Apresentar nosso serviço de consultoria para pequenas empresas, com depoimento de cliente'}
              className="w-full border border-input rounded-xl px-4 py-3 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue resize-none"
            />
          </div>

          {/* Tom */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-foreground">Tom da mensagem</label>
            <div className="grid grid-cols-2 gap-1.5">
              {TONE_OPTIONS.map(t => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setTone(t.key)}
                  className={`flex flex-col items-start p-2.5 rounded-xl border-2 text-left transition-all ${
                    tone === t.key
                      ? 'border-brand-blue bg-brand-blue/5 shadow-sm'
                      : 'border-border hover:border-muted-foreground/30'
                  }`}
                >
                  <p className={`text-xs font-bold ${tone === t.key ? 'text-brand-blue' : ''}`}>{t.label}</p>
                  <p className="text-[10px] text-muted-foreground">{t.desc}</p>
                </button>
              ))}
            </div>
          </div>

          {/* Presets de intenção (Fase 11) — só WhatsApp, botões prontos com intenção fixa */}
          {channel === 'whatsapp' && (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-foreground">
                Adicionar botões <span className="text-muted-foreground font-normal">(opcional)</span>
              </label>
              <div className="flex flex-wrap gap-1.5">
                {INTENT_PRESETS.map(p => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => setSelectedPresetKey(prev => prev === p.key ? null : p.key)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-all ${
                      selectedPresetKey === p.key
                        ? 'border-brand-blue bg-brand-blue/10 text-brand-blue'
                        : 'border-border text-muted-foreground hover:border-muted-foreground/40'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Generate button */}
          <button
            type="button"
            disabled={loading || !prompt.trim()}
            onClick={generate}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-bold transition-all disabled:cursor-not-allowed"
            style={{
              background: loading || !prompt.trim()
                ? 'hsl(var(--muted))'
                : 'linear-gradient(135deg, #0A0A93, #008BFE)',
              color: loading || !prompt.trim() ? 'hsl(var(--muted-foreground))' : '#ffffff',
            }}
          >
            {loading ? (
              <><CircleNotch size={15} className="animate-spin" /> Gerando mensagem...</>
            ) : (
              <><Sparkle size={15} weight="fill" /> Gerar com IA</>
            )}
          </button>

          {/* Error */}
          {error && (
            <div className="flex items-start gap-2 p-3 bg-destructive/10 border border-destructive/20 rounded-xl text-xs text-destructive">
              <Warning size={14} className="flex-shrink-0 mt-0.5" />
              {error}
            </div>
          )}

          {/* Result */}
          {result && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 mb-1">
                <div className="flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full text-brand-blue bg-brand-blue/10 border border-brand-blue/20">
                  <Sparkle size={9} weight="fill" /> IA
                </div>
                <span className="text-[10px] text-muted-foreground">gerou:</span>
              </div>
              <div className="p-4 bg-muted/50 border rounded-xl">
                <p className="text-xs font-mono whitespace-pre-wrap text-foreground leading-relaxed">{result}</p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={generate}
                  disabled={loading}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border border-border hover:bg-muted transition-all disabled:opacity-50"
                >
                  <ArrowClockwise size={12} /> Gerar outra
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const preset = INTENT_PRESETS.find(p => p.key === selectedPresetKey)
                    onUse(result, preset?.interactive)
                    onClose()
                  }}
                  className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-brand-blue text-white hover:bg-brand-blue/90 transition-all"
                >
                  <Check size={12} weight="bold" /> Usar esta mensagem
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
