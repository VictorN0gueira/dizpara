import { Link } from 'react-router-dom'
import { ArrowRight, MapPin, Envelope, Phone, LinkedinLogo, InstagramLogo } from '@phosphor-icons/react'
import PublicLayout from '@/components/layout/PublicLayout'
import { useMeta } from '@/hooks/useMeta'

const team = [
  {
    name: 'Victor Nogueira',
    role: 'Fundador e Desenvolvedor',
    photo: '/victor-prof.jpg',
    photoStyle: { objectFit: 'cover' as const, objectPosition: '50% 15%', transform: 'scale(1.25)', transformOrigin: 'top center' },
    initials: 'VN',
    bio: 'Fundador da ns.lab e especialista em IA e automação. Lidera o desenvolvimento do DizPara com foco em resultados reais para PMEs brasileiras.',
    linkedin: 'https://www.linkedin.com/in/victornogueira-vn/',
    instagram: 'https://www.instagram.com/victornogueira._/',
  },
  {
    name: 'Micael Santiago',
    role: 'Co-fundador e Desenvolvedor',
    photo: '/micael.png',
    photoStyle: { objectFit: 'cover' as const, objectPosition: '50% 20%' },
    initials: 'MS',
    bio: 'Co-fundador da ns.lab e especialista em IA e automação de processos. Ajudou a criar o DizPara para tornar a prospecção digital acessível para MEIs e PMEs no Brasil.',
    linkedin: 'https://www.linkedin.com/in/micaelsantiago/',
    instagram: 'https://www.instagram.com/m.santiago._/',
  },
]

const values = [
  { title: 'Simplicidade', desc: 'Acreditamos que ferramentas poderosas devem ser simples. Se precisar de manual, repensamos.' },
  { title: 'Transparência', desc: 'Preços claros, sem taxas ocultas. Dados seus são seus. Ponto.' },
  { title: 'Resultado', desc: 'Não vendemos software, vendemos resultados. Cada feature existe para gerar mais leads qualificados.' },
  { title: 'Conformidade', desc: 'LGPD não é burocracia pra nós — é respeito ao titular do dado. Operamos 100% em conformidade.' },
]

export default function SobrePage() {
  useMeta({
    title: 'Sobre',
    description: 'Conheça a equipe e a missão do DizPara — a plataforma que automatiza a prospecção B2B no Brasil, do Google Maps ao fechamento pelo WhatsApp.',
    canonical: 'https://dizpara.com/sobre',
  })
  return (
    <PublicLayout>
      {/* Hero */}
      <section className="py-20 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="absolute inset-0 opacity-10 pointer-events-none" style={{
          backgroundImage: 'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }} />
        <div className="max-w-4xl mx-auto px-4 sm:px-6 relative z-10">
          <p className="text-cyan-400 text-xs font-bold uppercase tracking-widest mb-4">Nossa história</p>
          <h1 className="text-4xl sm:text-5xl font-extrabold text-white mb-6 leading-tight max-w-2xl">
            Construindo a plataforma de prospecção que gostaríamos de ter.
          </h1>
          <p className="text-white/60 text-lg max-w-xl leading-relaxed">
            O DizPara nasceu da frustração de não encontrar uma ferramenta brasileira que unisse captura de leads do Google Maps, disparo de e-mail e WhatsApp em um único painel acessível para PMEs e MEIs.
          </p>
        </div>
      </section>

      {/* Story */}
      <section className="py-16 bg-background">
        <div className="max-w-4xl mx-auto px-4 sm:px-6">
          <div className="grid md:grid-cols-2 gap-12 items-center mb-20">
            <div>
              <h2 className="text-2xl font-bold text-foreground mb-4">Como tudo começou</h2>
              <p className="text-muted-foreground text-sm leading-relaxed mb-4">
                A <strong className="text-foreground">ns.lab</strong> é uma empresa de tecnologia fundada por Victor Nogueira e Micael Santiago, especializada em automação de processos, criação de sites e desenvolvimento de sistemas para PMEs e MEIs brasileiros.
              </p>
              <p className="text-muted-foreground text-sm leading-relaxed mb-4">
                Em 2025, a equipe percebeu que pequenas empresas perdiam horas capturando leads manualmente no Google Maps e depois copiando para planilhas antes de enviar e-mails um a um.
              </p>
              <p className="text-muted-foreground text-sm leading-relaxed mb-4">
                A solução existia para grandes corporações — cara, complexa e em inglês. Para o mercado brasileiro de PMEs e MEIs, o gap era enorme.
              </p>
              <p className="text-muted-foreground text-sm leading-relaxed">
                O <strong className="text-foreground">DizPara</strong> nasceu em 2026 como produto da ns.lab para fechar esse gap: captura automática via Google Maps, disparo por e-mail e WhatsApp, tudo em português, com preço acessível e suporte local.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-4">
              {[
                { num: '2026', label: 'Fundação' },
                { num: '10k+', label: 'Leads capturados' },
                { num: '500+', label: 'Campanhas disparadas' },
                { num: '99,9%', label: 'Uptime' },
              ].map(stat => (
                <div key={stat.label} className="bg-white border border-border/60 rounded-2xl p-6 text-center">
                  <p className="text-2xl font-extrabold mb-1" style={{ color: '#0A0A93' }}>{stat.num}</p>
                  <p className="text-xs text-muted-foreground font-medium">{stat.label}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Values */}
          <div className="mb-20">
            <h2 className="text-2xl font-bold text-foreground mb-8">Nossos valores</h2>
            <div className="grid sm:grid-cols-2 gap-6">
              {values.map(v => (
                <div key={v.title} className="bg-white border border-border/60 rounded-2xl p-6">
                  <div className="w-2 h-8 rounded-full mb-4" style={{ background: 'linear-gradient(180deg, #0A0A93, #09C0E0)' }} />
                  <h3 className="font-bold text-foreground mb-2">{v.title}</h3>
                  <p className="text-sm text-muted-foreground leading-relaxed">{v.desc}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Team */}
          <div className="mb-20">
            <h2 className="text-2xl font-bold text-foreground mb-8">Quem faz acontecer</h2>
            <div className="grid sm:grid-cols-2 gap-6">
              {team.map(m => (
                <div key={m.name} className="flex gap-4 bg-white border border-border/60 rounded-2xl p-6">
                  <div className="w-16 h-16 rounded-2xl flex-shrink-0 overflow-hidden ring-2 ring-border/40 bg-zinc-100">
                    <img
                      src={m.photo}
                      alt={m.name}
                      className="w-full h-full"
                      style={m.photoStyle}
                      onError={e => {
                        const el = e.currentTarget
                        el.style.display = 'none'
                        const fallback = el.nextElementSibling as HTMLElement | null
                        if (fallback) fallback.style.display = 'flex'
                      }}
                    />
                    <div
                      className="w-full h-full items-center justify-center text-white font-extrabold text-lg hidden"
                      style={{ background: 'linear-gradient(135deg, #0A0A93, #09C0E0)' }}
                    >
                      {m.initials}
                    </div>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-bold text-foreground">{m.name}</p>
                    <p className="text-xs text-cyan-600 font-semibold mb-2">{m.role}</p>
                    <p className="text-sm text-muted-foreground leading-relaxed">{m.bio}</p>
                    <div className="flex items-center gap-3 mt-2">
                      <a
                        href={m.linkedin}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <LinkedinLogo size={13} /> LinkedIn
                      </a>
                      <a
                        href={m.instagram}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <InstagramLogo size={13} /> Instagram
                      </a>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Contact */}
          <div className="bg-muted/30 rounded-3xl p-8">
            <h2 className="text-xl font-bold text-foreground mb-6">Fale com a gente</h2>
            <div className="grid sm:grid-cols-3 gap-4 mb-6">
              <div className="flex items-center gap-3">
                <MapPin size={18} weight="fill" style={{ color: '#09C0E0' }} />
                <div>
                  <p className="text-xs font-semibold text-foreground">Endereço</p>
                  <p className="text-sm text-muted-foreground">Recife, PE — Brasil</p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <Envelope size={18} weight="fill" style={{ color: '#09C0E0' }} />
                <div>
                  <p className="text-xs font-semibold text-foreground">E-mail</p>
                  <a href="mailto:contato@vnone.com.br" className="text-sm text-muted-foreground hover:text-foreground transition-colors">
                    contato@vnone.com.br
                  </a>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <Phone size={18} weight="fill" style={{ color: '#09C0E0' }} />
                <div>
                  <p className="text-xs font-semibold text-foreground">WhatsApp</p>
                  <p className="text-sm text-muted-foreground">(81) 98734-8633</p>
                </div>
              </div>
            </div>
            <Link to="/auth?tab=signup">
              <button
                className="inline-flex items-center gap-2 h-11 px-6 rounded-xl font-bold text-sm text-white transition-all group"
                style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
              >
                Criar conta
                <ArrowRight size={15} weight="bold" className="group-hover:translate-x-1 transition-transform" />
              </button>
            </Link>
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
