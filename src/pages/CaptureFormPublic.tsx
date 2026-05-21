import { useState, useEffect } from 'react'
import { useParams } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { CircleNotch, CheckCircle, Warning } from '@phosphor-icons/react'
import type { DbCaptureForm, CaptureFormField } from '@/types/database'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string

function getEdgeFnUrl() {
  return `${SUPABASE_URL}/functions/v1/submit-capture-form`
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
    supabase
      .from('capture_forms')
      .select('*')
      .eq('slug', slug)
      .eq('active', true)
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
      if (f.required && !values[f.key]?.trim()) {
        errs[f.key] = `${f.label} é obrigatório`
      }
      if (f.type === 'email' && values[f.key] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values[f.key])) {
        errs[f.key] = 'E-mail inválido'
      }
    }
    setErrors(errs)
    return Object.keys(errs).length === 0
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!validate() || !form) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const res = await fetch(getEdgeFnUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, fields: values }),
      })
      const data = await res.json()
      if (!res.ok) { setSubmitError(data.error ?? 'Erro ao enviar'); return }
      setConfirmation(data.confirmation_message ?? 'Obrigado!')
      setRedirectUrl(data.redirect_url ?? null)
      setSubmitted(true)
      if (data.redirect_url) setTimeout(() => { window.location.href = data.redirect_url }, 2500)
    } catch {
      setSubmitError('Erro de rede. Tente novamente.')
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-50">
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

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-zinc-50 p-4">
      <div className="w-full max-w-md">
        {/* Header strip */}
        <div
          className="rounded-t-2xl h-2 w-full"
          style={{ background: accent }}
        />

        <div className="bg-white rounded-b-2xl shadow-lg px-8 py-8">
          {submitted ? (
            <div className="flex flex-col items-center gap-4 text-center py-6">
              <div
                className="w-16 h-16 rounded-full flex items-center justify-center"
                style={{ background: `${accent}18` }}
              >
                <CheckCircle size={36} style={{ color: accent }} weight="fill" />
              </div>
              <p className="text-lg font-bold text-zinc-800">{confirmation}</p>
              {redirectUrl && (
                <p className="text-xs text-zinc-400">Redirecionando em instantes…</p>
              )}
            </div>
          ) : (
            <>
              <h1 className="text-xl font-bold text-zinc-800 mb-1">{form.title}</h1>
              {form.description && (
                <p className="text-sm text-zinc-500 mb-5">{form.description}</p>
              )}

              <form onSubmit={handleSubmit} className="space-y-4 mt-4">
                {form.fields.map((field: CaptureFormField) => (
                  <div key={field.key} className="space-y-1">
                    <label className="text-sm font-medium text-zinc-700">
                      {field.label}
                      {field.required && <span className="text-red-500 ml-0.5">*</span>}
                    </label>
                    {field.type === 'textarea' ? (
                      <textarea
                        rows={3}
                        value={values[field.key] ?? ''}
                        onChange={e => setValues(v => ({ ...v, [field.key]: e.target.value }))}
                        className={`w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 resize-none ${errors[field.key] ? 'border-red-400 focus:ring-red-200' : 'border-zinc-200 focus:ring-zinc-200'}`}
                        style={{ '--tw-ring-color': `${accent}40` } as React.CSSProperties}
                      />
                    ) : (
                      <input
                        type={field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : 'text'}
                        value={values[field.key] ?? ''}
                        onChange={e => setValues(v => ({ ...v, [field.key]: e.target.value }))}
                        className={`w-full border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 ${errors[field.key] ? 'border-red-400 focus:ring-red-200' : 'border-zinc-200'}`}
                      />
                    )}
                    {errors[field.key] && (
                      <p className="text-xs text-red-500">{errors[field.key]}</p>
                    )}
                  </div>
                ))}

                {submitError && (
                  <p className="text-xs text-red-500 flex items-center gap-1">
                    <Warning size={11} /> {submitError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3 rounded-xl font-semibold text-white transition-opacity disabled:opacity-60 flex items-center justify-center gap-2 mt-2"
                  style={{ background: accent }}
                >
                  {submitting && <CircleNotch size={15} className="animate-spin" />}
                  Enviar
                </button>
              </form>

              <p className="text-center text-[10px] text-zinc-300 mt-5">
                Powered by{' '}
                <a href="/" className="font-semibold text-zinc-400 hover:text-zinc-600">DizPara</a>
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
