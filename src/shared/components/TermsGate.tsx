import { useState, useEffect, useRef } from 'react'
import { CheckSquare, Square, ArrowRight, ShieldCheck, Lock, FileText } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { Logo } from '@/shared/ui/Logo'
import { useOrg } from '@/app/providers/OrgContext'

export function TermsGate() {
  const { loading, termsAccepted, acceptTerms, profile } = useOrg()
  // Fase 2.7 da auditoria de veracidade/LGPD (2026-07-30): antes o gate mostrava
  // "Bem-vindo à plataforma" tanto no primeiro acesso quanto quando os termos
  // mudam de versão — o usuário recorrente não tinha nenhum sinal de que algo
  // mudou, só via o mesmo texto de boas-vindas de novo. `accepted_terms_at` só
  // é null antes de QUALQUER aceite real (perfis novos via accept-invite, por
  // exemplo) — todo o resto (inclusive o backfill fabricado da migration 093)
  // já tem um valor, então isto distingue "nunca aceitou" de "aceitou uma
  // versão anterior".
  const isVersionChange = !!profile?.accepted_terms_at
  const [checked, setChecked] = useState(false)
  const [accepting, setAccepting] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)

  // Bloqueia scroll do body enquanto o modal está visível
  useEffect(() => {
    if (!loading && !termsAccepted && !accepted) {
      document.body.style.overflow = 'hidden'
      return () => { document.body.style.overflow = '' }
    }
  }, [loading, termsAccepted, accepted])

  // Impede Escape de fechar qualquer coisa
  useEffect(() => {
    if (!loading && !termsAccepted && !accepted) {
      const block = (e: KeyboardEvent) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation() }
      }
      window.addEventListener('keydown', block, { capture: true })
      return () => window.removeEventListener('keydown', block, { capture: true })
    }
  }, [loading, termsAccepted, accepted])

  if (loading || termsAccepted || accepted) return null

  async function handleAccept() {
    if (!checked || accepting) return
    setAccepting(true)
    try {
      await acceptTerms()
      setAccepted(true)
    } catch {
      toast.error('Não foi possível registrar seu aceite. Tente novamente.')
    } finally {
      setAccepting(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="terms-gate-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        background: 'rgba(5, 5, 80, 0.85)',
        backdropFilter: 'blur(12px)',
        WebkitBackdropFilter: 'blur(12px)',
      }}
      onClick={e => e.stopPropagation()}
    >
      {/* Card */}
      <div
        ref={dialogRef}
        style={{
          position: 'relative',
          width: '100%',
          maxWidth: '480px',
          borderRadius: '24px',
          overflow: 'hidden',
          background: '#ffffff',
          boxShadow: '0 32px 80px rgba(10,10,147,0.35), 0 0 0 1px rgba(9,192,224,0.25)',
        }}
      >
        {/* Gradient top bar */}
        <div style={{
          height: '5px',
          background: 'linear-gradient(90deg, #0A0A93 0%, #09C0E0 50%, #BCE34F 100%)',
        }} />

        {/* Header */}
        <div style={{
          padding: '28px 28px 0',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '12px',
          textAlign: 'center',
        }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '56px',
            height: '56px',
            borderRadius: '16px',
            background: 'linear-gradient(135deg, #0A0A93 0%, #008BFE 100%)',
            boxShadow: '0 8px 24px rgba(10,10,147,0.3)',
          }}>
            <Logo variant="badge" size={32} />
          </div>

          <div>
            <p style={{ fontSize: '11px', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: '#09C0E0', margin: '0 0 4px' }}>
              DizPara
            </p>
            <h2
              id="terms-gate-title"
              style={{ fontSize: '20px', fontWeight: 800, color: '#0A0A93', margin: 0, lineHeight: 1.2 }}
            >
              {isVersionChange ? 'Nossos termos foram atualizados' : 'Bem-vindo à plataforma'}
            </h2>
            <p style={{ fontSize: '13px', color: '#6b7280', marginTop: '6px', lineHeight: 1.5 }}>
              {isVersionChange
                ? 'Revisamos os Termos de Uso e a Política de Privacidade. Para continuar usando o DizPara, precisamos do seu novo aceite.'
                : 'Antes de continuar, precisamos do seu aceite dos Termos de Uso e Política de Privacidade.'}
            </p>
          </div>
        </div>

        {/* Feature highlights */}
        <div style={{ padding: '20px 28px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {[
            { icon: <ShieldCheck size={15} weight="fill" />, text: 'Seus dados são protegidos conforme a LGPD (Lei 13.709/2018)' },
            { icon: <Lock size={15} weight="fill" />, text: 'Usamos apenas cookies essenciais para manter sua sessão' },
            { icon: <FileText size={15} weight="fill" />, text: 'Você pode solicitar exclusão dos seus dados a qualquer momento' },
          ].map((item, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
              <span style={{ color: '#09C0E0', marginTop: '1px', flexShrink: 0 }}>{item.icon}</span>
              <span style={{ fontSize: '12px', color: '#374151', lineHeight: 1.5 }}>{item.text}</span>
            </div>
          ))}
        </div>

        {/* Divider */}
        <div style={{ height: '1px', background: '#f3f4f6', margin: '0 28px' }} />

        {/* Checkbox + consent */}
        <div style={{ padding: '20px 28px' }}>
          <button
            onClick={() => setChecked(v => !v)}
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '10px',
              background: checked
                ? 'rgba(188, 227, 79, 0.12)'
                : 'rgba(249, 250, 251, 1)',
              border: checked ? '1.5px solid rgba(188,227,79,0.5)' : '1.5px solid #e5e7eb',
              borderRadius: '12px',
              padding: '12px 14px',
              cursor: 'pointer',
              width: '100%',
              textAlign: 'left',
              transition: 'all 0.15s ease',
            }}
            aria-pressed={checked}
          >
            <span style={{ color: checked ? '#5a7a00' : '#9ca3af', marginTop: '1px', flexShrink: 0 }}>
              {checked ? <CheckSquare size={18} weight="fill" /> : <Square size={18} />}
            </span>
            <span style={{ fontSize: '12px', color: '#374151', lineHeight: 1.6 }}>
              Li e concordo com os{' '}
              <a
                href="/termos"
                target="_blank"
                rel="noopener noreferrer"
                onClick={e => e.stopPropagation()}
                style={{ color: '#0A0A93', fontWeight: 600, textDecoration: 'underline' }}
              >
                Termos de Uso
              </a>
              {' '}e a{' '}
              <a
                href="/privacidade"
                target="_blank"
                rel="noopener noreferrer"
                onClick={e => e.stopPropagation()}
                style={{ color: '#0A0A93', fontWeight: 600, textDecoration: 'underline' }}
              >
                Política de Privacidade
              </a>
              , incluindo o tratamento dos meus dados conforme a LGPD (Lei 13.709/2018).
            </span>
          </button>
        </div>

        {/* Actions */}
        <div style={{ padding: '0 28px 28px' }}>
          <button
            onClick={handleAccept}
            disabled={!checked || accepting}
            style={{
              width: '100%',
              padding: '14px',
              borderRadius: '12px',
              border: 'none',
              cursor: checked && !accepting ? 'pointer' : 'not-allowed',
              background: checked
                ? 'linear-gradient(135deg, #0A0A93 0%, #008BFE 100%)'
                : '#e5e7eb',
              color: checked ? '#ffffff' : '#9ca3af',
              fontWeight: 700,
              fontSize: '14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
              transition: 'all 0.2s ease',
              boxShadow: checked ? '0 4px 20px rgba(10,10,147,0.3)' : 'none',
            }}
          >
            {accepting ? (
              <>
                <span style={{
                  width: '16px',
                  height: '16px',
                  border: '2px solid rgba(255,255,255,0.4)',
                  borderTopColor: '#ffffff',
                  borderRadius: '50%',
                  display: 'inline-block',
                  animation: 'spin 0.7s linear infinite',
                }} />
                Salvando...
              </>
            ) : (
              <>
                Aceitar e entrar na plataforma
                <ArrowRight size={16} weight="bold" />
              </>
            )}
          </button>

          <p style={{ textAlign: 'center', fontSize: '11px', color: '#9ca3af', margin: '12px 0 0' }}>
            Ao aceitar, a data e versão dos termos são registradas com segurança.
          </p>
        </div>
      </div>

      {/* Spin keyframe via style tag */}
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  )
}
