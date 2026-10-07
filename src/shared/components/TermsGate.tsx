import { useState, useEffect, useRef } from 'react'
import { CheckSquare, Square, ArrowRight, ShieldCheck, Lock, FileText, CaretDown, CaretUp } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { Logo } from '@/shared/ui/Logo'
import { useOrg } from '@/app/providers/OrgContext'
import { useAuth } from '@/app/providers/AuthContext'
import { formatTermsDate, TERMS_CHANGES_COLLAPSED_COUNT, TERMS_PUBLISHED_AT, TERMS_RELEASE, termsChangesForDisplay } from '@/shared/lib/termsVersion'

interface TermsGateProps {
  /** Estado `notice` (aviso não bloqueante): o usuário abriu o aviso e pode aceitar agora ou decidir depois. */
  optionalOpen?: boolean
  onCloseOptional?: () => void
}

export function TermsGate({ optionalOpen = false, onCloseOptional }: TermsGateProps = {}) {
  const { loading, termsState, acceptTerms, profile } = useOrg()
  const { signOut } = useAuth()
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
  const [showAllChanges, setShowAllChanges] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)

  // Só aparece com o PERFIL carregado. Sem perfil (o contexto falhou ou passou do tempo e `loading` já virou false) não há versão
  // para comparar: `termsAccepted` seria sempre false e o modal abriria "Bem-vindo" para quem JÁ aceitou — e a RPC de aceite não
  // teria o que gravar. É a outra forma do sintoma do incidente de 2026-10-03 (modal que reaparece sem motivo), além da comparação de
  // versão (termsVersion.ts + migration 589).
  // 'blocking' = modal bloqueante (como sempre foi). 'optional' = só no estado `notice` E depois que o usuário abre o aviso.
  const mode: 'blocking' | 'optional' | null = loading || !profile || accepted
    ? null
    : termsState === 'blocking' ? 'blocking'
    : termsState === 'notice' && optionalOpen ? 'optional'
    : null
  const isVisible = mode !== null

  // Só o modo BLOQUEANTE trava a rolagem do body; o aviso opcional deixa a página rolar.
  useEffect(() => {
    if (mode === 'blocking') {
      document.body.style.overflow = 'hidden'
      return () => { document.body.style.overflow = '' }
    }
  }, [mode])

  // Escape: no modo bloqueante é ignorado (não há como fechar sem aceitar ou sair); no opcional fecha o aviso.
  useEffect(() => {
    if (!isVisible) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      if (mode === 'optional') onCloseOptional?.()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [isVisible, mode, onCloseOptional])

  if (!isVisible) return null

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

  // `signOut` devolve uma Promise que rejeita se a rede cair (o supabase.auth.signOut falha e a sessão continua): sem o catch o clique
  // ficaria mudo e o modal parado, sem o usuário saber por quê.
  async function handleSignOut() {
    try {
      await signOut()
    } catch {
      toast.error('Não foi possível sair agora. Verifique a conexão e tente novamente.')
    }
  }

  // "O que mudou" CURTO: só o que entrou depois da versão que este usuário aceitou (a lista acumulada passava da tela e cortava o botão
  // Aceitar, 2026-10-07) e, se ainda houver muitos, recolhido em N itens com "Ver todas as mudanças". Nada fica escondido: um clique mostra tudo.
  const changes = termsChangesForDisplay(profile?.terms_version)
  const hasMoreChanges = changes.length > TERMS_CHANGES_COLLAPSED_COUNT
  const shownChanges = showAllChanges || !hasMoreChanges ? changes : changes.slice(0, TERMS_CHANGES_COLLAPSED_COUNT)

  const title = mode === 'optional'
    ? 'Nossos termos serão atualizados'
    : isVersionChange ? 'Nossos termos foram atualizados' : 'Bem-vindo à plataforma'
  const subtitle = mode === 'optional'
    ? `Atualizamos os Termos de Uso e a Política de Privacidade em ${TERMS_PUBLISHED_AT}. Os novos textos passam a valer em ${formatTermsDate(TERMS_RELEASE.effectiveAt)}. Você pode aceitar agora ou até essa data.`
    : isVersionChange
      ? `Atualizamos os Termos de Uso e a Política de Privacidade em ${TERMS_PUBLISHED_AT}. Para continuar usando o DizPara, precisamos do seu novo aceite.`
      : 'Antes de continuar, precisamos do seu aceite dos Termos de Uso e Política de Privacidade.'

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
        padding: '16px',
        // O overlay ROLA: com a lista "O que mudou" e os rodapés, o card passa da altura de celulares (375x667) e de laptops com barra
        // de favoritos, e o body fica travado (overflow:hidden) enquanto o modal existe — sem rolagem aqui o botão "Aceitar" e as saídas
        // ficam fora da tela e o usuário não consegue aceitar nem sair (medido em Chromium, 2026-10-05).
        overflowY: 'auto',
        overscrollBehavior: 'contain',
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
          // margin:auto (e não align-items:center no overlay): centraliza quando cabe e, quando não cabe, deixa rolar até o TOPO
          // (centralizar com flex corta a parte de cima do card, inalcançável por rolagem).
          margin: 'auto',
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
          padding: '22px 24px 0',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '10px',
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
              {title}
            </h2>
            <p style={{ fontSize: '13px', color: '#6b7280', marginTop: '6px', lineHeight: 1.5 }}>
              {subtitle}
            </p>
          </div>
        </div>

        {/* Destaques de boas-vindas — só no primeiro aceite. Na troca de versão a lista "O que mudou" ocupa o lugar deles (modal mais curto). */}
        {!isVersionChange && (
          <div style={{ padding: '20px 28px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {[
              { icon: <ShieldCheck size={15} weight="fill" />, text: 'Seus dados são protegidos conforme a LGPD (Lei 13.709/2018)' },
              { icon: <Lock size={15} weight="fill" />, text: 'Cookies de análise só são usados se você consentir; os essenciais mantêm sua sessão' },
              { icon: <FileText size={15} weight="fill" />, text: 'Você pode exportar seus dados a qualquer momento e, sendo o responsável pela conta, excluí-la, com as retenções descritas na Política de Privacidade (seção 8)' },
            ].map((item, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
                <span style={{ color: '#09C0E0', marginTop: '1px', flexShrink: 0 }}>{item.icon}</span>
                <span style={{ fontSize: '12px', color: '#374151', lineHeight: 1.5 }}>{item.text}</span>
              </div>
            ))}
          </div>
        )}

        {/* O que mudou — só para quem já aceitou uma versão anterior */}
        {isVersionChange && (
          <div style={{ padding: '16px 24px 12px' }}>
            <p style={{ fontSize: '12px', fontWeight: 700, color: '#0A0A93', margin: '0 0 6px' }}>O que mudou</p>
            <ul id="terms-gate-changes" style={{ margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {shownChanges.map(change => (
                <li key={change.text} style={{ fontSize: '12px', color: '#374151', lineHeight: 1.5 }}>{change.text}</li>
              ))}
            </ul>
            {hasMoreChanges && (
              <button
                type="button"
                onClick={() => setShowAllChanges(v => !v)}
                aria-expanded={showAllChanges}
                aria-controls="terms-gate-changes"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  marginTop: '8px',
                  background: 'none',
                  border: 'none',
                  padding: '4px 0',
                  fontSize: '12px',
                  fontWeight: 700,
                  color: '#0A0A93',
                  cursor: 'pointer',
                }}
              >
                {showAllChanges ? 'Mostrar menos' : `Ver todas as mudanças (${changes.length})`}
                {showAllChanges ? <CaretUp size={12} weight="bold" /> : <CaretDown size={12} weight="bold" />}
              </button>
            )}
          </div>
        )}

        {/* Divider */}
        <div style={{ height: '1px', background: '#f3f4f6', margin: '0 24px' }} />

        {/* Checkbox + consent */}
        <div style={{ padding: '14px 24px' }}>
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
        <div style={{ padding: '0 24px 20px' }}>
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
                {/* No aviso o usuário já está dentro da plataforma: só o modal bloqueante promete "entrar". */}
                {mode === 'optional' ? 'Aceitar os novos termos' : 'Aceitar e entrar na plataforma'}
                <ArrowRight size={16} weight="bold" />
              </>
            )}
          </button>

          {mode === 'optional' && (
            <button
              type="button"
              onClick={onCloseOptional}
              style={{
                display: 'block',
                margin: '10px auto 0',
                background: 'none',
                border: 'none',
                padding: '4px 8px',
                fontSize: '12px',
                fontWeight: 600,
                color: '#6b7280',
                cursor: 'pointer',
                textDecoration: 'underline',
              }}
            >
              Decidir depois
            </button>
          )}

          <p style={{ textAlign: 'center', fontSize: '11px', color: '#9ca3af', margin: '10px 0 0', lineHeight: 1.5 }}>
            Ao aceitar, registramos a data, a versão dos termos, o seu IP e o navegador, como prova do aceite.
          </p>

          {/* Saída para quem não concorda: sem ela o modal prenderia o usuário. Não aponta para /meus-dados (formulário público de
              titulares de leads, que não mexe na conta do cliente) nem para /conta (fica atrás deste mesmo modal): o caminho é o e-mail. */}
          <p style={{ textAlign: 'center', fontSize: '11px', color: '#6b7280', margin: '6px 0 0', lineHeight: 1.6 }}>
            Não concorda?{' '}
            <button
              type="button"
              onClick={handleSignOut}
              style={{
                display: 'inline',
                background: 'none',
                border: 'none',
                padding: '2px 0',
                fontSize: 'inherit',
                fontWeight: 700,
                color: '#374151',
                cursor: 'pointer',
                textDecoration: 'underline',
              }}
            >
              Sair da conta
            </button>
            {' '}— e, para exportar ou excluir seus dados, escreva para{' '}
            <a href="mailto:contato@vnone.com.br" style={{ color: '#0A0A93', textDecoration: 'underline' }}>contato@vnone.com.br</a>.
          </p>
        </div>
      </div>

      {/* Spin keyframe via style tag */}
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  )
}
