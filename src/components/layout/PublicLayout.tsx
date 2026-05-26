import { Link } from 'react-router-dom'
import { useState, useEffect } from 'react'
import {
  EnvelopeSimple,
  Phone,
  InstagramLogo,
  LinkedinLogo,
  TwitterLogo,
  ArrowUp,
} from '@phosphor-icons/react'
import { Logo } from '@/components/ui/Logo'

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
      { label: 'Recursos', href: '/#features' },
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
              <p className="font-semibold">ns.lab</p>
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
                    { icon: InstagramLogo, label: 'Instagram' },
                    { icon: LinkedinLogo, label: 'LinkedIn' },
                    { icon: TwitterLogo, label: 'Twitter' },
                  ].map(({ icon: Icon, label }) => (
                    <a
                      key={label}
                      href="#"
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
            © {new Date().getFullYear()} DizPara — ns.lab. Todos os direitos reservados.
          </p>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
            Todos os sistemas operacionais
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
    <div className="fixed bottom-6 right-5 z-50 flex flex-col items-center gap-3">
      {/* Scroll-to-top */}
      <button
        onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        aria-label="Voltar ao topo"
        className="transition-all duration-300"
        style={{
          opacity: showTop ? 1 : 0,
          transform: showTop ? 'translateY(0) scale(1)' : 'translateY(12px) scale(0.85)',
          pointerEvents: showTop ? 'auto' : 'none',
          width: 44,
          height: 44,
          borderRadius: '50%',
          background: 'rgba(10,10,147,0.90)',
          border: '1.5px solid rgba(9,192,224,0.35)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: '0 4px 16px rgba(0,0,0,0.30)',
          backdropFilter: 'blur(6px)',
          cursor: 'pointer',
          color: '#fff',
        }}
      >
        <ArrowUp size={18} weight="bold" />
      </button>

      {/* WhatsApp float */}
      <a
        href={WA_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Falar no WhatsApp"
        style={{ position: 'relative', display: 'inline-flex' }}
      >
        {/* Pulse ring */}
        <span
          style={{
            position: 'absolute',
            inset: -4,
            borderRadius: '50%',
            background: 'rgba(37,211,102,0.30)',
            animation: 'wa-pulse 2s ease-out infinite',
          }}
        />
        <span
          style={{
            width: 56,
            height: 56,
            borderRadius: '50%',
            background: '#25D366',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 6px 24px rgba(37,211,102,0.45)',
            position: 'relative',
            zIndex: 1,
            transition: 'transform 0.18s ease, box-shadow 0.18s ease',
          }}
          onMouseEnter={e => {
            ;(e.currentTarget as HTMLElement).style.transform = 'scale(1.10)'
            ;(e.currentTarget as HTMLElement).style.boxShadow = '0 8px 30px rgba(37,211,102,0.60)'
          }}
          onMouseLeave={e => {
            ;(e.currentTarget as HTMLElement).style.transform = 'scale(1)'
            ;(e.currentTarget as HTMLElement).style.boxShadow = '0 6px 24px rgba(37,211,102,0.45)'
          }}
        >
          {/* WhatsApp SVG */}
          <svg width="28" height="28" viewBox="0 0 32 32" fill="none">
            <path
              d="M16 2C8.27 2 2 8.27 2 16c0 2.47.67 4.82 1.84 6.84L2 30l7.37-1.8A13.93 13.93 0 0 0 16 30c7.73 0 14-6.27 14-14S23.73 2 16 2Z"
              fill="#fff"
            />
            <path
              d="M23.1 19.63c-.3-.15-1.8-.9-2.08-.99-.28-.1-.48-.15-.68.14-.2.3-.77.99-.95 1.19-.17.2-.35.22-.65.07-.3-.15-1.25-.46-2.38-1.47-.88-.78-1.47-1.75-1.64-2.05-.17-.3-.02-.46.13-.6.13-.13.3-.35.44-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.07-.15-.68-1.65-.93-2.26-.24-.59-.49-.51-.68-.52-.17-.01-.37-.01-.57-.01-.2 0-.52.07-.79.37-.27.3-1.03 1.01-1.03 2.46s1.06 2.85 1.2 3.05c.15.2 2.08 3.18 5.04 4.46.7.3 1.25.48 1.68.62.71.22 1.35.19 1.86.11.57-.08 1.8-.73 2.05-1.44.26-.7.26-1.3.18-1.43-.07-.13-.27-.2-.57-.35Z"
              fill="#25D366"
            />
          </svg>
        </span>
      </a>

      <style>{`
        @keyframes wa-pulse {
          0%   { transform: scale(1);   opacity: 0.7; }
          70%  { transform: scale(1.5); opacity: 0; }
          100% { transform: scale(1.5); opacity: 0; }
        }
      `}</style>
    </div>
  )
}

export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col bg-background">
      <PublicNav />
      <main className="flex-1">
        {children}
      </main>
      <PublicFooter />
      <FloatingButtons />
    </div>
  )
}
