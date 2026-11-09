import { useState, useEffect } from 'react'
import { useParams, Link } from 'react-router-dom'
import { supabase } from '@/shared/lib/supabase'
import { safeHttpUrl } from '@/shared/lib/safeUrl'
import { CircleNotch, CheckCircle, Warning, ArrowLeft } from '@phosphor-icons/react'
import type { DbCaptureForm, CaptureFormField } from '@/shared/types/database'

const SUPABASE_URL  = import.meta.env.VITE_SUPABASE_URL  as string
const SUPABASE_ANON = import.meta.env.VITE_SUPABASE_ANON_KEY as string

function getEdgeFnUrl() {
  return `${SUPABASE_URL}/functions/v1/submit-capture-form`
}

function getTrackEventUrl() {
  return `${SUPABASE_URL}/functions/v1/track-form-event`
}

function trackEvent(payload: { slug: string; event_type: 'view' | 'step'; step_index?: number; session_id: string }) {
  fetch(getTrackEventUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SUPABASE_ANON}` },
    body: JSON.stringify(payload),
  }).catch(() => { /* fire-and-forget — nunca bloqueia o preenchimento do formulário */ })
}

function formatPhone(raw: string): string {
  let d: string
  if (raw.startsWith('+55')) {
    d = raw.slice(3).replace(/\D/g, '')
  } else {
    d = raw.replace(/\D/g, '')
    if (d.startsWith('55') && d.length >= 12) d = d.slice(2)
  }
  if (d.length === 0) return ''
  if (d.length <= 2) return `+55 (${d}`
  if (d.length <= 6) return `+55 (${d.slice(0, 2)}) ${d.slice(2)}`
  const split = d.length >= 9 ? 5 : 4
  const ddd = d.slice(0, 2)
  const body = d.slice(2, 2 + split + 4)
  const trunk = body.slice(0, split)
  const tail = body.slice(split)
  if (!tail) return `+55 (${ddd}) ${trunk}`
  return `+55 (${ddd}) ${trunk}-${tail}`
}

function validateSingleField(field: CaptureFormField, value: string): string | null {
  const trimmed = value.trim()
  if (field.required && !trimmed) return `${field.label} é obrigatório`
  if (!trimmed) return null

  switch (field.type) {
    case 'email':
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return 'E-mail inválido'
      break
    case 'phone': {
      const digits = value.replace(/\D/g, '')
      const local = digits.startsWith('55') ? digits.slice(2) : digits
      if (local.length < 10) return 'Telefone inválido: informe DDD + número'
      break
    }
    case 'number':
      if (isNaN(Number(trimmed.replace(',', '.')))) return 'Deve ser um número válido'
      break
    case 'text':
      if (trimmed.length > (field.max_length ?? 255)) return `Máximo de ${field.max_length ?? 255} caracteres`
      break
    case 'textarea':
      if (trimmed.length > (field.max_length ?? 2000)) return `Máximo de ${field.max_length ?? 2000} caracteres`
      break
    case 'rating': {
      const n = parseInt(trimmed, 10)
      const max = field.scale ?? 5
      const min = field.scale === 10 ? 0 : 1
      if (isNaN(n) || n < min || n > max) return 'Selecione uma avaliação'
      break
    }
    case 'date':
      if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return 'Data inválida'
      break
  }
  return null
}

// ── FieldInput — renderiza qualquer tipo de campo ─────────────────────────────

function FieldInput({
  field,
  value,
  onChange,
  onAutoAdvance,
  autoFocus = false,
  isDark,
  accent,
}: {
  field: CaptureFormField
  value: string
  onChange: (v: string) => void
  onAutoAdvance?: () => void
  autoFocus?: boolean
  isDark: boolean
  accent: string
}) {
  const base = `w-full border rounded-xl px-3 py-3 text-base focus:outline-none focus:ring-2 transition-colors ${
    isDark
      ? 'bg-white/10 border-white/20 text-white placeholder:text-white/30 focus:ring-white/30'
      : 'bg-white border-zinc-200 text-zinc-800 focus:ring-brand-blue/30'
  }`

  switch (field.type) {
    case 'yes_no':
      return (
        <div className="flex gap-3 mt-2">
          {[{ v: 'sim', label: '👍 Sim' }, { v: 'não', label: '👎 Não' }].map(({ v, label }) => (
            <button
              key={v}
              type="button"
              onClick={() => { onChange(v); setTimeout(() => onAutoAdvance?.(), 180) }}
              className="flex-1 py-4 text-base font-bold rounded-2xl border-2 transition-all hover:scale-[1.02] active:scale-[0.98]"
              style={value === v
                ? { background: accent, borderColor: accent, color: '#fff' }
                : { borderColor: `${accent}50`, color: isDark ? 'rgba(255,255,255,0.8)' : '#374151' }}
            >
              {label}
            </button>
          ))}
        </div>
      )

    case 'rating': {
      const scale = field.scale ?? 5
      const num = value !== '' ? parseInt(value, 10) : -1

      if (scale === 5) {
        return (
          <div className="flex gap-2 mt-2">
            {[1, 2, 3, 4, 5].map(star => (
              <button
                key={star}
                type="button"
                onClick={() => { onChange(String(star)); setTimeout(() => onAutoAdvance?.(), 240) }}
                className="text-4xl sm:text-5xl transition-transform hover:scale-110 active:scale-95"
                style={{ color: star <= num ? '#F59E0B' : (isDark ? 'rgba(255,255,255,0.2)' : '#E5E7EB') }}
              >
                ★
              </button>
            ))}
          </div>
        )
      }

      return (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {Array.from({ length: 11 }, (_, i) => i).map(n => (
              <button
                key={n}
                type="button"
                onClick={() => { onChange(String(n)); setTimeout(() => onAutoAdvance?.(), 240) }}
                className="w-10 h-10 rounded-xl font-bold text-sm transition-all hover:scale-105 active:scale-95"
                style={n === num
                  ? { background: accent, color: '#fff' }
                  : { border: `2px solid ${accent}40`, color: isDark ? 'rgba(255,255,255,0.7)' : '#374151' }}
              >
                {n}
              </button>
            ))}
          </div>
          <div className="flex justify-between text-xs" style={{ color: isDark ? 'rgba(255,255,255,0.4)' : '#9CA3AF' }}>
            <span>Pouco provável</span>
            <span>Muito provável</span>
          </div>
        </div>
      )
    }

    case 'multiple_choice': {
      const options = field.options ?? []
      const isMulti = field.multi_select ?? false
      const selected = value ? value.split('|').filter(Boolean) : []

      function toggle(opt: string) {
        if (isMulti) {
          const next = selected.includes(opt)
            ? selected.filter(s => s !== opt)
            : [...selected, opt]
          onChange(next.join('|'))
        } else {
          onChange(opt)
          setTimeout(() => onAutoAdvance?.(), 180)
        }
      }

      return (
        <div className="mt-2 space-y-2">
          {options.map(opt => {
            const isSel = selected.includes(opt)
            return (
              <button
                key={opt}
                type="button"
                onClick={() => toggle(opt)}
                className="w-full px-4 py-3 rounded-xl border-2 text-sm font-medium text-left transition-all hover:scale-[1.01] active:scale-[0.99]"
                style={isSel
                  ? { background: accent, borderColor: accent, color: '#fff' }
                  : { borderColor: `${accent}40`, color: isDark ? 'rgba(255,255,255,0.8)' : '#374151' }}
              >
                {opt}
              </button>
            )
          })}
        </div>
      )
    }

    case 'date':
      return (
        <input
          type="date"
          value={value}
          autoFocus={autoFocus}
          onChange={e => onChange(e.target.value)}
          className={base}
          style={{ colorScheme: isDark ? 'dark' : 'light' }}
        />
      )

    case 'textarea':
      return (
        <div>
          <textarea
            rows={4}
            value={value}
            autoFocus={autoFocus}
            placeholder={field.placeholder}
            maxLength={field.max_length ?? 2000}
            onChange={e => onChange(e.target.value)}
            className={`${base} resize-none`}
          />
          {value.length > (field.max_length ?? 2000) * 0.85 && (
            <p className="text-[10px] text-right mt-0.5" style={{ color: isDark ? 'rgba(255,255,255,0.4)' : '#9CA3AF' }}>
              {value.length}/{field.max_length ?? 2000}
            </p>
          )}
        </div>
      )

    case 'select':
      return (
        <select value={value} onChange={e => onChange(e.target.value)} className={base}>
          <option value="">{field.placeholder ?? 'Selecione...'}</option>
          {(field.options ?? []).map(opt => (
            <option key={opt} value={opt}>{opt}</option>
          ))}
        </select>
      )

    case 'phone':
      return (
        <input
          type="tel"
          inputMode="numeric"
          value={value}
          autoFocus={autoFocus}
          placeholder={field.placeholder ?? '+55 (11) 99999-9999'}
          onChange={e => onChange(formatPhone(e.target.value))}
          className={base}
        />
      )

    case 'number':
      return (
        <input
          type="text"
          inputMode="decimal"
          value={value}
          autoFocus={autoFocus}
          placeholder={field.placeholder}
          onChange={e => onChange(e.target.value.replace(/[^0-9.,-]/g, ''))}
          className={base}
        />
      )

    default: // text, email
      return (
        <input
          type={field.type === 'email' ? 'email' : 'text'}
          value={value}
          autoFocus={autoFocus}
          placeholder={field.placeholder}
          maxLength={field.max_length ?? (field.type === 'text' ? 255 : undefined)}
          autoComplete={field.type === 'email' ? 'email' : undefined}
          onChange={e => onChange(
            field.type === 'email'
              ? e.target.value.toLowerCase()
              : e.target.value.replace(/[\r\n]/g, '')
          )}
          className={base}
        />
      )
  }
}

// ── ConsentNotice — checkbox de opt-in LGPD, compartilhado entre modo clássico e
// step. Fase 1 da auditoria de veracidade/LGPD (2026-07-30): antes só existia
// no modo clássico; o modo step tinha apenas um aviso passivo (sem checkbox),
// então `consentChecked` nunca virava `true` e `doSubmit` abortava em silêncio
// — todo formulário com layout step perdia 100% dos leads. ────────────────────

// Versão do texto do aviso abaixo — enviada em toda submissão (Fase 3.3 da
// auditoria de veracidade/LGPD, 2026-07-30) pra registrar exatamente qual
// aviso o visitante viu ao consentir. Subir este número sempre que o texto
// do ConsentNotice mudar de forma que afete o que o titular está aceitando.
export const CAPTURE_FORM_CONSENT_VERSION = '2026-07-v1'

function ConsentNotice({
  checked,
  onChange,
  error,
  isDark,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  error: boolean
  isDark: boolean
}) {
  return (
    <div className="space-y-1">
      <label className="flex items-start gap-2 px-1 cursor-pointer">
        <input
          type="checkbox"
          checked={checked}
          onChange={e => onChange(e.target.checked)}
          className="mt-0.5 flex-shrink-0"
        />
        <span className={`text-[11px] leading-relaxed ${isDark ? 'text-white/45' : 'text-zinc-400'}`}>
          Concordo que meus dados sejam armazenados e utilizados pelo responsável desta
          página para contato comercial, conforme a{' '}
          <a href="/privacidade" target="_blank" rel="noopener noreferrer"
             className={`underline ${isDark ? 'hover:text-white/70' : 'hover:text-zinc-600'}`}>
            Política de Privacidade
          </a>{' '}
          (LGPD, Lei 13.709/2018).
        </span>
      </label>
      {error && (
        <p className="text-xs text-red-400 flex items-center gap-1 px-1">
          <Warning size={11} /> É necessário concordar para enviar o formulário.
        </p>
      )}
    </div>
  )
}

// ── Main component ────────────────────────────────────────────────────────────

export default function CaptureFormPublic() {
  const { slug } = useParams<{ slug: string }>()
  const [form, setForm] = useState<DbCaptureForm | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const [redirectUrl, setRedirectUrl] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [sessionId] = useState(() => crypto.randomUUID())
  // Fase 9 da auditoria: consent_given era sempre enviado `true` hardcoded —
  // não existia nenhum checkbox real, LGPD de fachada. Agora reflete a
  // escolha real do visitante e bloqueia o envio até ser marcado.
  const [consentChecked, setConsentChecked] = useState(false)
  const [consentError, setConsentError] = useState(false)

  // Step mode
  const [step, setStep] = useState(0)   // 0=tela de boas-vindas, 1..N=campos
  const [animDir, setAnimDir] = useState<'forward' | 'back'>('forward')
  const [animKey, setAnimKey] = useState(0)

  useEffect(() => {
    if (!slug) { setNotFound(true); setLoading(false); return }
    supabase
      .from('capture_forms_public' as 'capture_forms')
      .select('*')
      .eq('slug', slug)
      .single()
      .then(({ data, error }) => {
        if (error || !data) {
          setNotFound(true)
        } else {
          setForm(data as DbCaptureForm)
          trackEvent({ slug, event_type: 'view', session_id: sessionId })
        }
        setLoading(false)
      })
  }, [slug, sessionId])

  const isStep = form?.layout === 'step'
  const accent = form?.theme_color ?? '#0A0A93'
  const bgColor = form?.background_color ?? '#F8F9FA'
  const isDark = ['#0A0A93', '#18181B', '#7C3AED', '#DB2777'].includes(bgColor) ||
    (bgColor.startsWith('#') && parseInt(bgColor.slice(1), 16) < 0x555555)
  const buttonText = form?.button_text ?? 'Enviar'

  function changeStep(next: number, dir: 'forward' | 'back') {
    setAnimDir(dir)
    setAnimKey(k => k + 1)
    setStep(next)
    if (dir === 'forward' && next > 0 && slug) {
      trackEvent({ slug, event_type: 'step', step_index: next, session_id: sessionId })
    }
  }

  function setValue(key: string, v: string) {
    setValues(prev => ({ ...prev, [key]: v }))
    setErrors(e => ({ ...e, [key]: '' }))
  }

  const currentField = form && step > 0 ? (form.fields[step - 1] ?? null) : null

  function advanceStep() {
    if (!form) return

    // Welcome screen: just go to first field
    if (step === 0) {
      if (form.fields.length === 0) { doSubmit(); return }
      changeStep(1, 'forward')
      return
    }

    // Field screen: validate current field first
    const field = form.fields[step - 1]
    if (field) {
      const val = values[field.key] ?? ''
      const err = validateSingleField(field, val)
      if (err) { setErrors(e => ({ ...e, [field.key]: err })); return }
    }

    if (step < form.fields.length) {
      changeStep(step + 1, 'forward')
    } else {
      doSubmit()
    }
  }

  function goBack() {
    if (step > 0) changeStep(step - 1, 'back')
  }

  // Keyboard navigation in step mode
  useEffect(() => {
    if (!isStep) return
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement
      if (e.key === 'Enter') {
        if (target.tagName === 'TEXTAREA') return
        if (target.tagName === 'BUTTON') return
        e.preventDefault()
        advanceStep()
      } else if (e.key === 'Backspace' && step > 0) {
        if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
          if (!(target as HTMLInputElement).value) {
            e.preventDefault()
            goBack()
          }
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isStep, step, values, form]) // eslint-disable-line react-hooks/exhaustive-deps

  // Validate all fields (classic mode)
  function validate(): boolean {
    if (!form) return false
    const errs: Record<string, string> = {}
    for (const f of form.fields) {
      const err = validateSingleField(f, values[f.key] ?? '')
      if (err) errs[f.key] = err
    }
    setErrors(errs)
    return Object.keys(errs).length === 0
  }

  async function doSubmit() {
    if (!form || submitting) return

    // Honeypot anti-bot: campo oculto que humanos não preenchem; bots preenchem
    const hp = (document.getElementById('_hp_confirm') as HTMLInputElement)?.value ?? ''
    if (hp.trim()) {
      // Simula sucesso silenciosamente para não alertar o bot
      setSubmitted(true)
      setConfirmation('Obrigado!')
      return
    }

    // Final validation across all fields
    const errs: Record<string, string> = {}
    for (const f of form.fields) {
      const err = validateSingleField(f, values[f.key] ?? '')
      if (err) errs[f.key] = err
    }
    if (Object.keys(errs).length > 0) {
      setErrors(errs)
      if (isStep) {
        const firstKey = Object.keys(errs)[0]
        const idx = form.fields.findIndex(f => f.key === firstKey)
        if (idx >= 0) changeStep(idx + 1, 'back')
      }
      return
    }

    if (!consentChecked) {
      setConsentError(true)
      return
    }

    setSubmitting(true)
    setSubmitError(null)
    try {
      const res = await fetch(getEdgeFnUrl(), {
        method: 'POST',
        signal: AbortSignal.timeout(15_000),
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${SUPABASE_ANON}`,
        },
        body: JSON.stringify({
          slug,
          fields: values,
          _hp: hp,
          consent_given: consentChecked,
          // consent_at não é mais enviado — o backend deriva o timestamp real
          // no momento da submissão (Fase 3.1); o client não tem como provar
          // seu próprio relógio, e antes um POST forjado podia embutir
          // qualquer data aqui.
          consent_notice_version: CAPTURE_FORM_CONSENT_VERSION,
          session_id: sessionId,
        }),
      })
      const data = await res.json()
      if (!res.ok) { setSubmitError(data.error ?? 'Erro ao enviar. Tente novamente.'); return }
      setConfirmation(data.confirmation_message ?? 'Obrigado!')
      // `redirect_url` é gravado por membros da org e esta página é pública, na origem do app: só http(s) sem credenciais (safeUrl.ts).
      // Valor inválido também não mostra o aviso "Redirecionando em instantes…" (antes ele aparecia e nada acontecia).
      const destino = safeHttpUrl(data.redirect_url)
      setRedirectUrl(destino)
      setSubmitted(true)
      if (destino) {
        setTimeout(() => { window.location.href = destino }, 2500)
      }
    } catch {
      setSubmitError('Erro de rede. Verifique sua conexão e tente novamente.')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleClassicSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!validate()) return
    await doSubmit()
  }

  // ── Loading ──────────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: '#F8F9FA' }}>
        <CircleNotch size={32} className="animate-spin text-zinc-400" />
      </div>
    )
  }

  if (notFound || !form) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-zinc-50 p-6 text-center">
        <Warning size={40} className="text-zinc-400 mb-4" />
        <h1 className="text-xl font-bold text-zinc-700">Formulário não encontrado</h1>
        <p className="text-zinc-500 mt-2 text-sm">O link pode estar desativado ou incorreto.</p>
      </div>
    )
  }

  // ── Tela de confirmação ──────────────────────────────────────────────────────
  if (submitted) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-4" style={{ background: bgColor }}>
        <style>{`@keyframes cf-pop{from{transform:scale(0.7);opacity:0}to{transform:scale(1);opacity:1}}`}</style>
        <div style={{ animation: 'cf-pop 0.4s cubic-bezier(0.34,1.56,0.64,1)' }} className="flex flex-col items-center gap-4 text-center">
          <div className="w-20 h-20 rounded-full flex items-center justify-center" style={{ background: `${accent}18` }}>
            <CheckCircle size={48} style={{ color: accent }} weight="fill" />
          </div>
          <p className={`text-xl font-bold ${isDark ? 'text-white' : 'text-zinc-800'}`}>{confirmation}</p>
          {redirectUrl && (
            <p className={`text-xs ${isDark ? 'text-white/50' : 'text-zinc-400'}`}>Redirecionando em instantes…</p>
          )}
        </div>
      </div>
    )
  }

  // ── Modo passo a passo ───────────────────────────────────────────────────────
  // Honeypot é renderizado aqui para o modo step (no classic está antes do submit button)
  const honeypotField = <input id="_hp_confirm" name="confirm_email" type="text" style={{ display: 'none' }} tabIndex={-1} autoComplete="off" aria-hidden="true" />
  if (isStep) {
    const totalFields = form.fields.length
    const isAutoAdvance = currentField &&
      (currentField.type === 'yes_no' ||
       currentField.type === 'rating' ||
       (currentField.type === 'multiple_choice' && !(currentField.multi_select ?? false)))

    return (
      <div className="min-h-screen flex flex-col" style={{ background: bgColor }}>
        {honeypotField}
        <style>{`
          @keyframes cf-slide-right{from{transform:translateX(56px);opacity:0}to{transform:translateX(0);opacity:1}}
          @keyframes cf-slide-left{from{transform:translateX(-56px);opacity:0}to{transform:translateX(0);opacity:1}}
          .cf-anim-forward{animation:cf-slide-right 0.28s cubic-bezier(0.25,0.46,0.45,0.94)}
          .cf-anim-back{animation:cf-slide-left 0.28s cubic-bezier(0.25,0.46,0.45,0.94)}
        `}</style>

        {/* Barra de progresso */}
        {step > 0 && (
          <div className="flex items-center gap-3 px-6 pt-5 pb-1 flex-shrink-0">
            <button
              onClick={goBack}
              className="flex items-center transition-opacity hover:opacity-60"
              style={{ color: isDark ? 'rgba(255,255,255,0.5)' : '#9CA3AF' }}
              aria-label="Voltar"
            >
              <ArrowLeft size={18} />
            </button>
            <div className="flex-1 h-1 rounded-full overflow-hidden" style={{ background: isDark ? 'rgba(255,255,255,0.15)' : '#E5E7EB' }}>
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{ background: accent, width: `${totalFields > 0 ? (step / totalFields) * 100 : 0}%` }}
              />
            </div>
            <span className="text-xs tabular-nums" style={{ color: isDark ? 'rgba(255,255,255,0.4)' : '#9CA3AF' }}>
              {step} / {totalFields}
            </span>
          </div>
        )}

        {/* Área de conteúdo */}
        <div className="flex-1 flex items-center justify-center p-6 sm:p-12">
          <div className="w-full max-w-lg">

            {/* Tela de boas-vindas */}
            {step === 0 && (
              <div key={`w-${animKey}`} className={`cf-anim-${animDir}`}>
                <div className="space-y-5">
                  <div className="w-14 h-1 rounded-full" style={{ background: accent }} />
                  <h1 className={`text-3xl sm:text-4xl font-bold leading-tight ${isDark ? 'text-white' : 'text-zinc-800'}`}>
                    {form.title}
                  </h1>
                  {form.subtitle && (
                    <p className="text-lg font-semibold" style={{ color: accent }}>{form.subtitle}</p>
                  )}
                  {form.description && (
                    <p className={`text-base leading-relaxed ${isDark ? 'text-white/70' : 'text-zinc-500'}`}>
                      {form.description}
                    </p>
                  )}
                  <button
                    onClick={advanceStep}
                    className="flex items-center gap-3 px-8 py-4 rounded-2xl text-white font-bold text-base transition-all hover:scale-[1.02] active:scale-[0.98]"
                    style={{ background: accent }}
                  >
                    Começar <span className="text-xl">→</span>
                  </button>
                  <p className={`text-xs ${isDark ? 'text-white/30' : 'text-zinc-300'}`}>
                    Pressione{' '}
                    <kbd className={`px-1 py-0.5 rounded border text-[10px] ${isDark ? 'border-white/20' : 'border-zinc-300'}`}>Enter</kbd>
                    {' '}para continuar
                  </p>
                </div>
              </div>
            )}

            {/* Tela de campo */}
            {step > 0 && currentField && (
              <div key={`f-${animKey}`} className={`cf-anim-${animDir}`}>
                <div className="space-y-4">
                  <div>
                    <h2 className={`text-2xl sm:text-3xl font-bold leading-tight ${isDark ? 'text-white' : 'text-zinc-800'}`}>
                      {currentField.label}
                      {currentField.required && <span className="ml-1 text-red-400">*</span>}
                    </h2>
                    {currentField.description && (
                      <p className={`text-sm mt-2 ${isDark ? 'text-white/60' : 'text-zinc-500'}`}>
                        {currentField.description}
                      </p>
                    )}
                  </div>

                  <FieldInput
                    field={currentField}
                    value={values[currentField.key] ?? ''}
                    onChange={v => setValue(currentField.key, v)}
                    // No último passo, NÃO auto-avança (que cairia direto em doSubmit) —
                    // o usuário ainda precisa ver e marcar o ConsentNotice desta mesma
                    // tela. Sem este guard, o timeout de auto-avanço (180-240ms) sempre
                    // dispararia o envio antes do checkbox poder ser marcado, mesmo com
                    // o fix de 1.1 acima. O botão "confirmar" de auto-avanço (abaixo)
                    // passa a ser o único caminho de envio pra esses tipos no último passo.
                    onAutoAdvance={step < totalFields ? advanceStep : undefined}
                    autoFocus
                    isDark={isDark}
                    accent={accent}
                  />

                  {errors[currentField.key] && (
                    <p className="flex items-center gap-1.5 text-sm text-red-400">
                      <Warning size={14} /> {errors[currentField.key]}
                    </p>
                  )}

                  {/* Consentimento LGPD — checkbox real, exibido apenas no último passo antes
                      do envio. Antes era só um aviso passivo (sem checkbox), o que deixava
                      `consentChecked` sempre `false` e o envio abortava em silêncio — ver
                      comentário em ConsentNotice. */}
                  {step >= totalFields && (
                    <ConsentNotice
                      checked={consentChecked}
                      onChange={v => { setConsentChecked(v); if (v) setConsentError(false) }}
                      error={consentError}
                      isDark={isDark}
                    />
                  )}

                  {/* Botão de avanço — oculto para tipos de auto-avanço (exceto no último campo após seleção) */}
                  {!isAutoAdvance && (
                    <div className="flex items-center gap-4 mt-2">
                      <button
                        type="button"
                        onClick={advanceStep}
                        disabled={submitting}
                        className="flex items-center gap-2 px-6 py-3 rounded-xl font-bold text-white transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-60"
                        style={{ background: accent }}
                      >
                        {submitting && <CircleNotch size={14} className="animate-spin" />}
                        {step >= totalFields ? (submitting ? 'Enviando…' : buttonText) : 'Próximo'}
                        {!submitting && step < totalFields && <span>→</span>}
                      </button>
                      {step < totalFields && (
                        <p className={`text-xs ${isDark ? 'text-white/30' : 'text-zinc-400'}`}>
                          ou{' '}
                          <kbd className={`px-1 py-0.5 rounded border text-[10px] ${isDark ? 'border-white/20' : 'border-zinc-300'}`}>Enter</kbd>
                        </p>
                      )}
                    </div>
                  )}

                  {/* Para tipos de auto-avanço no último campo: mostrar botão de envio após seleção */}
                  {isAutoAdvance && step >= totalFields && (!currentField.required || values[currentField.key]) && (
                    <button
                      type="button"
                      onClick={advanceStep}
                      disabled={submitting}
                      className="flex items-center gap-2 px-6 py-3 mt-2 rounded-xl font-bold text-white transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-60"
                      style={{ background: accent }}
                    >
                      {submitting ? <><CircleNotch size={14} className="animate-spin" /> Enviando…</> : buttonText}
                    </button>
                  )}

                  {submitError && (
                    <div className="flex items-center gap-2 p-3 rounded-xl bg-red-500/10 border border-red-500/20">
                      <Warning size={14} className="text-red-500 flex-shrink-0" />
                      <p className="text-sm text-red-500">{submitError}</p>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="py-4 text-center flex-shrink-0">
          <p className={`text-[10px] ${isDark ? 'text-white/20' : 'text-zinc-300'}`}>
            Powered by{' '}
            <Link to="/" className={`font-semibold ${isDark ? 'text-white/40 hover:text-white/60' : 'text-zinc-400 hover:text-zinc-600'}`}>DizPara</Link>
          </p>
        </div>
      </div>
    )
  }

  // ── Modo clássico (padrão) ───────────────────────────────────────────────────
  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-4" style={{ background: bgColor }}>
      <div className="w-full max-w-md">
        <div className="rounded-t-2xl h-2 w-full" style={{ background: accent }} />
        <div className="rounded-b-2xl shadow-lg px-8 py-8" style={{ background: bgColor }}>
          <h1 className={`text-xl font-bold mb-0.5 ${isDark ? 'text-white' : 'text-zinc-800'}`}>{form.title}</h1>
          {form.subtitle && (
            <p className="text-sm font-semibold mb-1" style={{ color: accent }}>{form.subtitle}</p>
          )}
          {form.description && (
            <p className={`text-sm mb-5 ${isDark ? 'text-white/60' : 'text-zinc-500'}`}>{form.description}</p>
          )}

          <form onSubmit={handleClassicSubmit} className="space-y-4 mt-4">
            {form.fields.map((field: CaptureFormField) => (
              <div key={field.key} className="space-y-1">
                <label className={`text-sm font-medium ${isDark ? 'text-white/80' : 'text-zinc-700'}`}>
                  {field.label}
                  {field.required && <span className="text-red-400 ml-0.5">*</span>}
                </label>
                {field.description && (
                  <p className={`text-xs ${isDark ? 'text-white/50' : 'text-zinc-400'}`}>{field.description}</p>
                )}

                <FieldInput
                  field={field}
                  value={values[field.key] ?? ''}
                  onChange={v => setValue(field.key, v)}
                  isDark={isDark}
                  accent={accent}
                />

                {errors[field.key] && (
                  <p className="text-xs text-red-400 flex items-center gap-1">
                    <Warning size={11} /> {errors[field.key]}
                  </p>
                )}
              </div>
            ))}

            {submitError && (
              <div className="flex items-center gap-2 p-3 rounded-xl bg-red-500/10 border border-red-500/20">
                <Warning size={14} className="text-red-500 flex-shrink-0" />
                <p className="text-xs text-red-500">{submitError}</p>
              </div>
            )}

            <ConsentNotice
              checked={consentChecked}
              onChange={v => { setConsentChecked(v); if (v) setConsentError(false) }}
              error={consentError}
              isDark={isDark}
            />

            {/* Honeypot — visível apenas para bots, não para humanos */}
            <input id="_hp_confirm" name="confirm_email" type="text" style={{ display: 'none' }} tabIndex={-1} autoComplete="off" aria-hidden="true" />

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 rounded-xl font-semibold text-white transition-opacity disabled:opacity-60 flex items-center justify-center gap-2 mt-2"
              style={{ background: accent }}
            >
              {submitting && <CircleNotch size={15} className="animate-spin" />}
              {submitting ? 'Enviando…' : buttonText}
            </button>
          </form>

          <p className={`text-center text-[10px] mt-5 ${isDark ? 'text-white/20' : 'text-zinc-300'}`}>
            Powered by{' '}
            <Link to="/" className={`font-semibold ${isDark ? 'text-white/40 hover:text-white/60' : 'text-zinc-400 hover:text-zinc-600'}`}>DizPara</Link>
          </p>
        </div>
      </div>
    </div>
  )
}
