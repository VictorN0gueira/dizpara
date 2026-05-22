import { useState, useEffect } from 'react'
import { useParams } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { CircleNotch, CheckCircle, Warning } from '@phosphor-icons/react'
import type { DbCaptureForm, CaptureFormField } from '@/types/database'

const SUPABASE_URL  = import.meta.env.VITE_SUPABASE_URL  as string
const SUPABASE_ANON = import.meta.env.VITE_SUPABASE_ANON_KEY as string

function getEdgeFnUrl() {
  return `${SUPABASE_URL}/functions/v1/submit-capture-form`
}

function formatPhone(raw: string): string {
  // Since our formatted value always starts with "+55 (", extract local digits by
  // stripping the +55 prefix first to avoid treating the country code as part of the DDD.
  let d: string
  if (raw.startsWith('+55')) {
    // Extract digits that come AFTER the +55 country code prefix
    d = raw.slice(3).replace(/\D/g, '')
  } else {
    d = raw.replace(/\D/g, '')
    // Handle paste with explicit country code (e.g. "5511999998888" = 13 digits)
    if (d.startsWith('55') && d.length >= 12) d = d.slice(2)
  }
  if (d.length === 0) return ''
  if (d.length <= 2) return `+55 (${d}`
  if (d.length <= 6) return `+55 (${d.slice(0, 2)}) ${d.slice(2)}`
  // 9-digit number (mobile): 5+4 split; 8-digit (landline): 4+4 split
  const split = d.length >= 9 ? 5 : 4
  const ddd = d.slice(0, 2)
  const body = d.slice(2, 2 + split + 4) // cap at split + 4 tail digits
  const trunk = body.slice(0, split)
  const tail = body.slice(split)
  if (!tail) return `+55 (${ddd}) ${trunk}`
  return `+55 (${ddd}) ${trunk}-${tail}`
}

function phoneDigits(formatted: string): string {
  return formatted.replace(/\D/g, '')
}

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

  useEffect(() => {
    if (!slug) { setNotFound(true); setLoading(false); return }
    // capture_forms_public é uma view que expõe apenas campos seguros (sem org_id,
    // submit_count etc) e já filtra active=TRUE — acessível pelo anon key sem RLS
    supabase
      .from('capture_forms_public' as 'capture_forms')
      .select('*')
      .eq('slug', slug)
      .single()
      .then(({ data, error }) => {
        if (error || !data) { setNotFound(true) } else { setForm(data as DbCaptureForm) }
        setLoading(false)
      })
  }, [slug])

  function validate(): boolean {
    if (!form) return false
    const errs: Record<string, string> = {}
    for (const f of form.fields) {
      const val = values[f.key] ?? ''
      const trimmed = val.trim()

      if (f.required && !trimmed) {
        errs[f.key] = `${f.label} é obrigatório`
        continue
      }

      if (!trimmed) continue // optional + empty = valid

      switch (f.type) {
        case 'email':
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed))
            errs[f.key] = 'E-mail inválido'
          break
        case 'phone': {
          const digits = phoneDigits(val)
          // Needs country (55) + DDD (2) + number (8 or 9) = 12 or 13
          const local = digits.startsWith('55') ? digits.slice(2) : digits
          if (local.length < 10)
            errs[f.key] = 'Telefone inválido — informe DDD + número'
          break
        }
        case 'number':
          if (isNaN(Number(trimmed)))
            errs[f.key] = 'Deve ser um número válido'
          break
        case 'text':
          if (trimmed.length > 255)
            errs[f.key] = 'Máximo de 255 caracteres'
          break
        case 'textarea':
          if (trimmed.length > 2000)
            errs[f.key] = 'Máximo de 2000 caracteres'
          break
      }
    }
    setErrors(errs)
    return Object.keys(errs).length === 0
  }

  function handleFieldChange(field: CaptureFormField, raw: string) {
    let value = raw
    switch (field.type) {
      case 'phone':
        value = formatPhone(raw)
        break
      case 'number':
        // Allow only digits, one minus sign at start, and one decimal point
        value = raw.replace(/[^0-9.,\-]/g, '')
        break
      case 'text':
        // Enforce single-line (no newlines)
        value = raw.replace(/[\r\n]/g, '')
        break
      case 'email':
        value = raw.toLowerCase()
        break
    }
    setValues(v => ({ ...v, [field.key]: value }))
    // Clear error on change
    if (errors[field.key]) setErrors(e => ({ ...e, [field.key]: '' }))
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!validate() || !form) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const res = await fetch(getEdgeFnUrl(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${SUPABASE_ANON}`,
        },
        body: JSON.stringify({ slug, fields: values }),
      })
      const data = await res.json()
      if (!res.ok) { setSubmitError(data.error ?? 'Erro ao enviar. Tente novamente.'); return }
      setConfirmation(data.confirmation_message ?? 'Obrigado!')
      setRedirectUrl(data.redirect_url ?? null)
      setSubmitted(true)
      if (data.redirect_url) setTimeout(() => { window.location.href = data.redirect_url }, 2500)
    } catch {
      setSubmitError('Erro de rede. Verifique sua conexão e tente novamente.')
    } finally {
      setSubmitting(false)
    }
  }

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

  const accent = form.theme_color
  const bgColor = form.background_color ?? '#F8F9FA'
  const buttonText = form.button_text ?? 'Enviar'
  const isDark = ['#0A0A93', '#18181B', '#7C3AED', '#DB2777'].includes(bgColor) ||
    (bgColor.startsWith('#') && parseInt(bgColor.slice(1), 16) < 0x555555)

  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-4" style={{ background: bgColor }}>
      <div className="w-full max-w-md">
        {/* Header strip */}
        <div className="rounded-t-2xl h-2 w-full" style={{ background: accent }} />

        <div className="rounded-b-2xl shadow-lg px-8 py-8" style={{ background: bgColor }}>
          {submitted ? (
            <div className="flex flex-col items-center gap-4 text-center py-6">
              <div className="w-16 h-16 rounded-full flex items-center justify-center" style={{ background: `${accent}18` }}>
                <CheckCircle size={36} style={{ color: accent }} weight="fill" />
              </div>
              <p className={`text-lg font-bold ${isDark ? 'text-white' : 'text-zinc-800'}`}>{confirmation}</p>
              {redirectUrl && (
                <p className={`text-xs ${isDark ? 'text-white/50' : 'text-zinc-400'}`}>Redirecionando em instantes…</p>
              )}
            </div>
          ) : (
            <>
              <h1 className={`text-xl font-bold mb-0.5 ${isDark ? 'text-white' : 'text-zinc-800'}`}>{form.title}</h1>
              {form.subtitle && (
                <p className="text-sm font-semibold mb-1" style={{ color: accent }}>{form.subtitle}</p>
              )}
              {form.description && (
                <p className={`text-sm mb-5 ${isDark ? 'text-white/60' : 'text-zinc-500'}`}>{form.description}</p>
              )}

              <form onSubmit={handleSubmit} className="space-y-4 mt-4">
                {form.fields.map((field: CaptureFormField) => (
                  <div key={field.key} className="space-y-1">
                    <label className={`text-sm font-medium ${isDark ? 'text-white/80' : 'text-zinc-700'}`}>
                      {field.label}
                      {field.required && <span className="text-red-400 ml-0.5">*</span>}
                    </label>

                    {field.type === 'textarea' ? (
                      <>
                        <textarea
                          rows={4}
                          value={values[field.key] ?? ''}
                          placeholder={field.placeholder}
                          maxLength={2000}
                          onChange={e => handleFieldChange(field, e.target.value)}
                          className={`w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 resize-none ${isDark ? 'bg-white/10 border-white/20 text-white placeholder:text-white/30' : 'bg-white border-zinc-200 text-zinc-800'} ${errors[field.key] ? 'border-red-400' : ''}`}
                        />
                        {(values[field.key]?.length ?? 0) > 1800 && (
                          <p className={`text-[10px] text-right ${isDark ? 'text-white/40' : 'text-zinc-400'}`}>
                            {values[field.key]?.length ?? 0}/2000
                          </p>
                        )}
                      </>
                    ) : field.type === 'select' ? (
                      <select
                        value={values[field.key] ?? ''}
                        onChange={e => setValues(v => ({ ...v, [field.key]: e.target.value }))}
                        className={`w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 ${isDark ? 'bg-white/10 border-white/20 text-white' : 'bg-white border-zinc-200 text-zinc-800'} ${errors[field.key] ? 'border-red-400' : ''}`}
                      >
                        <option value="">{field.placeholder ?? 'Selecione...'}</option>
                        {(field.options ?? []).map(opt => (
                          <option key={opt} value={opt}>{opt}</option>
                        ))}
                      </select>
                    ) : field.type === 'phone' ? (
                      <input
                        type="tel"
                        inputMode="numeric"
                        value={values[field.key] ?? ''}
                        placeholder={field.placeholder ?? '+55 (11) 99999-9999'}
                        onChange={e => handleFieldChange(field, e.target.value)}
                        className={`w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 ${isDark ? 'bg-white/10 border-white/20 text-white placeholder:text-white/30' : 'bg-white border-zinc-200 text-zinc-800'} ${errors[field.key] ? 'border-red-400' : ''}`}
                      />
                    ) : field.type === 'number' ? (
                      <input
                        type="text"
                        inputMode="decimal"
                        value={values[field.key] ?? ''}
                        placeholder={field.placeholder}
                        onChange={e => handleFieldChange(field, e.target.value)}
                        className={`w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 ${isDark ? 'bg-white/10 border-white/20 text-white placeholder:text-white/30' : 'bg-white border-zinc-200 text-zinc-800'} ${errors[field.key] ? 'border-red-400' : ''}`}
                      />
                    ) : (
                      <input
                        type={field.type === 'email' ? 'email' : 'text'}
                        value={values[field.key] ?? ''}
                        placeholder={field.placeholder}
                        maxLength={field.type === 'text' ? 255 : undefined}
                        autoComplete={field.type === 'email' ? 'email' : undefined}
                        onChange={e => handleFieldChange(field, e.target.value)}
                        className={`w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 ${isDark ? 'bg-white/10 border-white/20 text-white placeholder:text-white/30' : 'bg-white border-zinc-200 text-zinc-800'} ${errors[field.key] ? 'border-red-400' : ''}`}
                      />
                    )}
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
                <a href="/" className={`font-semibold ${isDark ? 'text-white/40 hover:text-white/60' : 'text-zinc-400 hover:text-zinc-600'}`}>DizPara</a>
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
