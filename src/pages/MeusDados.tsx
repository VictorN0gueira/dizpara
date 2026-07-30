import { useState } from 'react'
import { CircleNotch, CheckCircle, Warning } from '@phosphor-icons/react'
import { Logo } from '@/components/ui/Logo'

// Fase 4 da auditoria de veracidade/LGPD (2026-07-30): a Edge Function
// data-subject-request já sabia processar eliminação, correção, oposição e
// revogação de consentimento — mas não existia NENHUMA página que a
// invocasse. O único canal documentado em Privacidade.tsx era "mande um
// e-mail para contato@vnone.com.br", que não chama esse mecanismo automático
// nenhum — um titular não tinha como descobrir ou exercer esses direitos.

type RequestType = 'erase' | 'rectify' | 'object' | 'revoke'

const REQUEST_OPTIONS: { value: RequestType; label: string; description: string }[] = [
  { value: 'erase', label: 'Excluir meus dados', description: 'Remove seus dados pessoais de todas as listas dos clientes DizPara (LGPD Art. 18, IV).' },
  { value: 'object', label: 'Me opor ao tratamento', description: 'Para o contato, sem excluir o registro (LGPD Art. 18, §2).' },
  { value: 'revoke', label: 'Revogar meu consentimento', description: 'Revoga o consentimento dado num formulário público (LGPD Art. 9º, §5).' },
  { value: 'rectify', label: 'Corrigir meus dados', description: 'Solicita a correção de uma informação incorreta sobre você (LGPD Art. 18, III).' },
]

export default function MeusDadosPage() {
  const [requestType, setRequestType] = useState<RequestType>('erase')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [details, setDetails] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)

    if (!email.trim()) {
      setError('Informe seu e-mail — é como enviamos o link de confirmação.')
      return
    }
    if (requestType === 'rectify' && !details.trim()) {
      setError('Descreva o que precisa ser corrigido.')
      return
    }

    setSubmitting(true)
    try {
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/data-subject-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(),
          phone: phone.trim() || undefined,
          request_type: requestType,
          details: requestType === 'rectify' ? details.trim() : undefined,
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error ?? 'Não foi possível registrar sua solicitação.')
        return
      }
      setDone(true)
    } catch {
      setError('Erro de conexão. Tente novamente.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50/30 flex flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="flex items-center justify-center gap-2.5 mb-8">
          <Logo variant="badge" size={36} className="shadow-sm" />
          <span className="font-extrabold text-xl text-zinc-900 tracking-tight">DizPara</span>
        </div>

        <div className="bg-white rounded-2xl border border-zinc-100 shadow-sm p-8">
          {done ? (
            <div className="flex flex-col items-center gap-4 py-6 text-center">
              <div className="w-14 h-14 rounded-full bg-green-100 flex items-center justify-center">
                <CheckCircle size={28} className="text-green-600" weight="fill" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-foreground mb-1">Confira seu e-mail</h2>
                <p className="text-sm text-muted-foreground leading-relaxed">
                  Enviamos um link de confirmação para <strong>{email}</strong>. Clique nele para concluir sua
                  solicitação — o link expira em 1 hora.
                </p>
              </div>
            </div>
          ) : (
            <>
              <div className="text-center mb-6">
                <h1 className="text-xl font-bold text-foreground">Seus dados, seus direitos</h1>
                <p className="text-sm text-muted-foreground mt-1">
                  Exerça seus direitos sobre dados pessoais tratados por clientes DizPara (LGPD Art. 18).
                </p>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-2">
                  {REQUEST_OPTIONS.map(opt => (
                    <label
                      key={opt.value}
                      className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                        requestType === opt.value ? 'border-brand-blue bg-brand-blue/5' : 'border-zinc-200'
                      }`}
                    >
                      <input
                        type="radio"
                        name="request_type"
                        value={opt.value}
                        checked={requestType === opt.value}
                        onChange={() => setRequestType(opt.value)}
                        className="mt-0.5"
                      />
                      <span>
                        <span className="block text-sm font-semibold text-foreground">{opt.label}</span>
                        <span className="block text-xs text-muted-foreground mt-0.5">{opt.description}</span>
                      </span>
                    </label>
                  ))}
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="email" className="text-xs font-medium text-muted-foreground">
                    Seu e-mail *
                  </label>
                  <input
                    id="email"
                    type="email"
                    required
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="seu@email.com"
                    className="w-full border border-zinc-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Enviamos um link de confirmação — nenhuma ação é feita sem essa confirmação.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="phone" className="text-xs font-medium text-muted-foreground">
                    Telefone (opcional)
                  </label>
                  <input
                    id="phone"
                    type="tel"
                    value={phone}
                    onChange={e => setPhone(e.target.value)}
                    placeholder="(11) 99999-9999"
                    className="w-full border border-zinc-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Informe se seus dados foram capturados só com telefone (sem e-mail associado).
                  </p>
                </div>

                {requestType === 'rectify' && (
                  <div className="space-y-1.5">
                    <label htmlFor="details" className="text-xs font-medium text-muted-foreground">
                      O que precisa ser corrigido? *
                    </label>
                    <textarea
                      id="details"
                      required
                      rows={3}
                      value={details}
                      onChange={e => setDetails(e.target.value)}
                      placeholder="Ex: meu telefone está incorreto, o correto é..."
                      className="w-full border border-zinc-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-blue/30 resize-none"
                    />
                  </div>
                )}

                {error && (
                  <div className="flex items-center gap-2 p-3 rounded-xl bg-red-500/10 border border-red-500/20">
                    <Warning size={14} className="text-red-500 flex-shrink-0" />
                    <p className="text-xs text-red-500">{error}</p>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full h-11 rounded-xl text-sm font-bold text-white transition-all disabled:opacity-60 flex items-center justify-center gap-2"
                  style={{ background: 'linear-gradient(135deg, #008BFE 0%, #09C0E0 100%)' }}
                >
                  {submitting ? <><CircleNotch size={14} className="animate-spin" /> Enviando...</> : 'Enviar solicitação'}
                </button>
              </form>

              <p className="text-center text-xs text-muted-foreground mt-4">
                Prazo de resposta: até 15 dias corridos (LGPD Art. 19, II). Dúvidas:{' '}
                <a href="mailto:contato@vnone.com.br" className="text-brand-blue hover:text-brand-navy font-medium transition-colors">
                  contato@vnone.com.br
                </a>
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
