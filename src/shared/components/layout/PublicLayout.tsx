import { Link } from 'react-router-dom'
import { useState, useEffect } from 'react'
import {
  EnvelopeSimple,
  Phone,
  InstagramLogo,
  LinkedinLogo,
  ArrowUp,
} from '@phosphor-icons/react'
import { Logo } from '@/shared/ui/Logo'
import { resetCookieChoice } from '@/shared/lib/analytics'

const COMMERCIAL_WA = '558184451243'
const WA_URL = `https://wa.me/${COMMERCIAL_WA}?text=${encodeURIComponent('Olá! Quero saber mais sobre o DizPara.')}`

function PublicNav() {
  return (
    <header className="sticky top-0 z-50 border-b border-border/60 bg-white/80 backdrop-blur-md">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        <Link to="/" className="flex items-center gap-2">
          <div style={{ boxShadow: '0 0 12px rgba(9,192,224,0.25)' }} className="rounded-xl">
            <Logo variant="badge" size={32} />
          </div>
          <span className="font-extrabold text-lg" style={{ color: '#0A0A93' }}>DizPara</span>
        </Link>

        <div className="flex items-center gap-3">
          <Link to="/" className="text-sm text-muted-foreground hover:text-foreground transition-colors hidden sm:block">
            Voltar ao início
          </Link>
          <Link to="/auth">
            <button
              className="h-9 px-4 rounded-xl text-sm font-bold text-white transition-all"
              style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
            >
              Entrar
            </button>
          </Link>
        </div>
      </div>
    </header>
  )
}

function PublicFooter() {
  const footerLinks = {
    Produto: [
      { label: 'Recursos', href: '/#recursos' },
      { label: 'Como funciona', href: '/#como-funciona' },
      { label: 'Preços', href: '/#pricing' },
      { label: 'Changelog', href: '/changelog' },
    ],
    Suporte: [
      { label: 'Central de ajuda', href: '/ajuda' },
      { label: 'Termos de Uso', href: '/termos' },
      { label: 'Política de Privacidade', href: '/privacidade' },
      { label: 'LGPD', href: '/lgpd' },
    ],
    Empresa: [
      { label: 'Sobre nós', href: '/sobre' },
      { label: 'Blog', href: '/blog' },
    ],
  }

  return (
    <footer className="border-t border-border bg-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-14 pb-8">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-12 mb-12">
          <div className="md:col-span-1">
            <Link to="/" className="flex items-center gap-2 mb-4">
              <div style={{ boxShadow: '0 0 14px rgba(9,192,224,0.3)' }} className="rounded-xl">
                <Logo variant="badge" size={36} />
              </div>
              <span className="font-extrabold text-xl" style={{ color: '#0A0A93' }}>DizPara</span>
            </Link>
            <p className="text-sm text-muted-foreground mb-4 leading-relaxed">
              Plataforma de captura de leads e disparo de campanhas por e-mail e WhatsApp.
            </p>
            <div className="space-y-1 text-xs text-muted-foreground mb-4">
              <a href="https://vnone.com.br" target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 hover:opacity-70 transition-opacity">
                <img src="/vn-one-logo.png" alt="VN One" className="h-4 w-auto object-contain" style={{ filter: 'invert(1)' }} />
                <span className="font-semibold">VN One</span>
              </a>
              <p>CNPJ 62.924.262/0001-08</p>
            </div>
            <div className="space-y-1 text-xs text-muted-foreground">
              <div className="flex items-center gap-1.5">
                <EnvelopeSimple size={11} />
                <span>contato@vnone.com.br</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Phone size={11} />
                <span>(81) 8445-1243</span>
              </div>
            </div>
          </div>

          {Object.entries(footerLinks).map(([title, links]) => (
            <div key={title}>
              <p className="font-black text-xs uppercase tracking-widest text-foreground mb-4">{title}</p>
              <ul className="space-y-2.5">
                {links.map(link => (
                  <li key={link.label}>
                    <Link to={link.href} className="text-sm text-muted-foreground hover:text-foreground transition-colors">
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
              {title === 'Empresa' && (
                <div className="flex items-center gap-3 mt-6">
                  {[
                    { icon: InstagramLogo, label: 'Instagram', href: 'https://www.instagram.com/vn.one_/' },
                    { icon: LinkedinLogo, label: 'LinkedIn', href: 'https://www.linkedin.com/in/victornogueira-vn/' },
                  ].map(({ icon: Icon, label, href }) => (
                    <a
                      key={label}
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={label}
                      className="w-8 h-8 rounded-lg border border-border/60 flex items-center justify-center text-muted-foreground hover:text-foreground hover:border-cyan-300/40 transition-all"
                    >
                      <Icon size={14} />
                    </a>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="border-t border-border/40 pt-6 flex flex-col sm:flex-row items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            © {new Date().getFullYear()} DizPara ·{' '}
              <a href="https://vnone.com.br" target="_blank" rel="noopener noreferrer" className="hover:underline">VN One</a>. Todos os direitos reservados.
          </p>
          <div className="flex items-center gap-4 text-xs text-muted-foreground">
            <button
              type="button"
              onClick={() => { resetCookieChoice(); window.location.reload() }}
              className="hover:text-foreground hover:underline transition-colors"
            >
              Preferências de cookies
            </button>
            <div className="flex items-center gap-1.5">
              <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
              Todos os sistemas operacionais
            </div>
          </div>
        </div>
      </div>
    </footer>
  )
}

function FloatingButtons() {
  const [showTop, setShowTop] = useState(false)

  useEffect(() => {
    const onScroll = () => setShowTop(window.scrollY > 400)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  return (
    <>
      {/* WhatsApp — lado ESQUERDO */}
      <a
        href={WA_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Falar no WhatsApp"
        className="fixed bottom-9 left-7 z-50 flex items-center gap-2"
      >
        <span
          className="relative flex items-center justify-center flex-shrink-0"
          style={{ width: 56, height: 56 }}
        >
          <span className="absolute inset-[-4px] rounded-full animate-ping" style={{ background: 'rgba(37,211,102,0.28)' }} />
          <span
            className="relative z-10 flex items-center justify-center rounded-full transition-transform hover:scale-110"
            style={{ width: 56, height: 56, boxShadow: '0 6px 24px rgba(37,211,102,0.40)' }}
          >
            <img src="/whatsapp.png" alt="WhatsApp" style={{ width: 56, height: 56, borderRadius: '50%' }} />
          </span>
        </span>
        <span
          style={{
            background: '#fff',
            color: '#111',
            fontSize: 13,
            fontWeight: 600,
            padding: '6px 14px',
            borderRadius: 999,
            boxShadow: '0 2px 12px rgba(0,0,0,0.18)',
            whiteSpace: 'nowrap',
            border: '1px solid rgba(0,0,0,0.10)',
            position: 'relative',
            zIndex: 60,
          }}
        >
          Fale conosco
        </span>
      </a>

      {/* Scroll-to-top — lado DIREITO */}
      <button
        onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        aria-label="Voltar ao topo"
        className="fixed bottom-6 right-5 z-50 transition-all duration-300"
        style={{
          opacity: showTop ? 1 : 0,
          transform: showTop ? 'translateY(0) scale(1)' : 'translateY(12px) scale(0.85)',
          pointerEvents: showTop ? 'auto' : 'none',
          width: 44, height: 44,
          borderRadius: '50%',
          background: 'rgba(10,10,147,0.90)',
          border: '1.5px solid rgba(9,192,224,0.35)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          boxShadow: '0 4px 16px rgba(0,0,0,0.30)',
          cursor: 'pointer', color: '#fff',
        }}
      >
        <ArrowUp size={18} weight="bold" />
      </button>
    </>
  )
}

export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="theme-force-light min-h-screen flex flex-col bg-background">
      <PublicNav />
      <main className="flex-1">
        {children}
      </main>
      <PublicFooter />
      <FloatingButtons />
    </div>
  )
}
