import { Link } from 'react-router-dom'
import {
  PaperPlaneTilt,
  EnvelopeSimple,
  Phone,
  InstagramLogo,
  LinkedinLogo,
  TwitterLogo,
} from '@phosphor-icons/react'

function PublicNav() {
  return (
    <header className="sticky top-0 z-50 border-b border-border/60 bg-white/80 backdrop-blur-md">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        <Link to="/" className="flex items-center gap-2">
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center"
            style={{ background: 'linear-gradient(135deg, #0A0A93, #09C0E0)', boxShadow: '0 0 12px rgba(9,192,224,0.25)' }}
          >
            <PaperPlaneTilt size={15} weight="fill" className="text-white" />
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
      { label: 'Status', href: '/status' },
    ],
    Empresa: [
      { label: 'Sobre nós', href: '/sobre' },
      { label: 'Blog', href: '/blog' },
      { label: 'Parceiros', href: '/parceiros' },
      { label: 'Afiliados', href: '/afiliados' },
    ],
  }

  return (
    <footer className="border-t border-border bg-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-14 pb-8">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-12 mb-12">
          <div className="md:col-span-1">
            <Link to="/" className="flex items-center gap-2 mb-4">
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center"
                style={{ background: 'linear-gradient(135deg, #0A0A93, #09C0E0)', boxShadow: '0 0 14px rgba(9,192,224,0.3)' }}
              >
                <PaperPlaneTilt size={17} weight="fill" className="text-white" />
              </div>
              <span className="font-extrabold text-xl" style={{ color: '#0A0A93' }}>DizPara</span>
            </Link>
            <p className="text-sm text-muted-foreground mb-4 leading-relaxed">
              Plataforma de captura de leads e disparo de campanhas por e-mail e WhatsApp.
            </p>
            <div className="space-y-1 text-xs text-muted-foreground mb-4">
              <p>VN ONE TECNOLOGIA DA INFORMAÇÃO LTDA</p>
              <p>CNPJ 62.924.262/0001-08</p>
            </div>
            <div className="space-y-1 text-xs text-muted-foreground">
              <div className="flex items-center gap-1.5">
                <EnvelopeSimple size={11} />
                <span>contato@vnone.com.br</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Phone size={11} />
                <span>(81) 98734-8633</span>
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
            © {new Date().getFullYear()} DizPara — VN One Tecnologia. Todos os direitos reservados.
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

export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col bg-background">
      <PublicNav />
      <main className="flex-1">
        {children}
      </main>
      <PublicFooter />
    </div>
  )
}
