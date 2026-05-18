import { useState } from 'react'
import { createPortal } from 'react-dom'
import { X, Sparkle, CircleNotch, ArrowClockwise, Check, Warning } from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'

type Channel = 'whatsapp' | 'email'
type Tone = 'informal' | 'formal' | 'urgente' | 'amigavel'
type AIModel = 'claude' | 'openai'

const TONE_OPTIONS: { key: Tone; label: string; desc: string }[] = [
  { key: 'informal',  label: 'Casual',    desc: 'Descontraído e amigável' },
  { key: 'formal',    label: 'Formal',    desc: 'Profissional e respeitoso' },
  { key: 'urgente',   label: 'Urgente',   desc: 'Gera ação imediata' },
  { key: 'amigavel',  label: 'Empático',  desc: 'Caloroso e próximo' },
]

const MODEL_OPTIONS: { key: AIModel; label: string; badge: string; color: string; bg: string; disabled?: boolean }[] = [
  {
    key: 'claude',
    label: 'Claude Haiku',
    badge: 'Anthropic',
    color: 'text-[#D97706]',
    bg: 'bg-amber-50 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800',
    disabled: true,
  },
  {
    key: 'openai',
    label: 'GPT-4.1 mini',
    badge: 'OpenAI',
    color: 'text-[#10A37F]',
    bg: 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800',
  },
]

interface AiMessageGeneratorProps {
  channel: Channel
  onUse: (message: string) => void
  onClose: () => void
}

export function AiMessageGenerator({ channel, onUse, onClose }: AiMessageGeneratorProps) {
  const [prompt, setPrompt] = useState('')
  const [tone, setTone] = useState<Tone>('informal')
  const [aiModel, setAiModel] = useState<AIModel>('openai')
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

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
          body: JSON.stringify({ prompt, channel, tone, model: aiModel }),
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

  const selectedModel = MODEL_OPTIONS.find(m => m.key === aiModel)!

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />

      <div className="relative w-full max-w-lg max-h-[90vh] bg-card rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-scale-in">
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

          {/* Seletor de modelo */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-foreground">Modelo de IA</label>
            <div className="grid grid-cols-2 gap-2">
              {MODEL_OPTIONS.map(m => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => !m.disabled && setAiModel(m.key)}
                  disabled={m.disabled}
                  title={m.disabled ? 'Em breve' : undefined}
                  className={`relative flex items-center gap-2.5 p-3 rounded-xl border-2 text-left transition-all ${
                    m.disabled
                      ? 'opacity-40 cursor-not-allowed border-border'
                      : aiModel === m.key
                        ? m.bg
                        : 'border-border hover:border-muted-foreground/30'
                  }`}
                >
                  <div className="flex-1 min-w-0">
                    <p className={`text-xs font-bold ${!m.disabled && aiModel === m.key ? m.color : ''}`}>{m.label}</p>
                    <p className="text-[10px] text-muted-foreground">{m.disabled ? 'Em breve' : m.badge}</p>
                  </div>
                  {!m.disabled && aiModel === m.key && (
                    <div className="w-4 h-4 rounded-full bg-foreground flex items-center justify-center flex-shrink-0">
                      <Check size={9} className="text-background" weight="bold" />
                    </div>
                  )}
                </button>
              ))}
            </div>
          </div>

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

          {/* Generate button */}
          <button
            type="button"
            disabled={loading || !prompt.trim()}
            onClick={generate}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-bold transition-all disabled:cursor-not-allowed"
            style={{
              background: loading || !prompt.trim()
                ? 'hsl(var(--muted))'
                : aiModel === 'openai'
                  ? 'linear-gradient(135deg, #10A37F, #1a7a5e)'
                  : 'linear-gradient(135deg, #0A0A93, #008BFE)',
              color: loading || !prompt.trim() ? 'hsl(var(--muted-foreground))' : '#ffffff',
            }}
          >
            {loading ? (
              <><CircleNotch size={15} className="animate-spin" /> Gerando com {selectedModel.label}...</>
            ) : (
              <><Sparkle size={15} weight="fill" /> Gerar com {selectedModel.label}</>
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
                <div className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${selectedModel.color} ${selectedModel.bg} border`}>
                  {selectedModel.label}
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
                  onClick={() => { onUse(result); onClose() }}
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
