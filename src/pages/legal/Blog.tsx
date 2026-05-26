import { ArrowRight, Clock } from '@phosphor-icons/react'
import PublicLayout from '@/components/layout/PublicLayout'
import { useMeta } from '@/hooks/useMeta'

const posts = [
  {
    slug: 'como-capturar-leads-google-maps',
    category: 'Captura de Leads',
    title: 'Como capturar leads qualificados do Google Maps em menos de 5 minutos',
    excerpt: 'Descubra como usar o DizPara para extrair centenas de empresas segmentadas por nicho e cidade, com e-mail, telefone e site, diretamente do Google Maps.',
    readTime: '5 min',
    date: '2026-05-12',
    color: '#09C0E0',
  },
  {
    slug: 'roi-email-marketing-pme',
    category: 'E-mail Marketing',
    title: 'ROI de e-mail marketing para PMEs: por que ainda é o canal com maior retorno',
    excerpt: 'Pesquisas mostram que e-mail marketing entrega R$ 42 de retorno para cada R$ 1 investido. Entenda como estruturar campanhas eficientes para pequenas empresas.',
    readTime: '7 min',
    date: '2026-05-08',
    color: '#008BFE',
  },
  {
    slug: 'whatsapp-business-prospecção',
    category: 'WhatsApp Business',
    title: 'WhatsApp para prospecção B2B: boas práticas para não ser bloqueado',
    excerpt: 'Usar WhatsApp para prospecção exige cuidado. Veja as melhores práticas de personalização, volume e opt-out que protegem seu número e aumentam a resposta.',
    readTime: '6 min',
    date: '2026-04-29',
    color: '#25d366',
  },
  {
    slug: 'segmentacao-leads-por-nicho',
    category: 'Estratégia',
    title: 'Segmentação de leads por nicho: como dobrar sua taxa de resposta',
    excerpt: 'Leads segmentados convertem 3x mais. Aprenda a usar filtros de categoria, cidade, avaliação e palavras-chave para criar listas ultra-segmentadas.',
    readTime: '8 min',
    date: '2026-04-21',
    color: '#BCE34F',
  },
  {
    slug: 'lgpd-disparos-email',
    category: 'Compliance',
    title: 'LGPD e disparos de e-mail: o que sua empresa precisa saber',
    excerpt: 'Muitas empresas disparam e-mails sem perceber que estão em desacordo com a LGPD. Entenda as bases legais, opt-out obrigatório e como se proteger.',
    readTime: '10 min',
    date: '2026-04-14',
    color: '#0A0A93',
  },
  {
    slug: 'automacao-prospecção-digital',
    category: 'Automação',
    title: 'Automação de prospecção digital: do lead ao fechamento sem planilha',
    excerpt: 'Veja como estruturar um fluxo completo de prospecção automatizada: captura → qualificação → disparo → follow-up, tudo integrado em uma única plataforma.',
    readTime: '9 min',
    date: '2026-04-07',
    color: '#008BFE',
  },
]

export default function BlogPage() {
  useMeta({
    title: 'Blog',
    description: 'Artigos e tutoriais sobre prospecção B2B, captura de leads do Google Maps, WhatsApp marketing e automação de vendas.',
    canonical: 'https://dizpara.com/blog',
  })
  const [featured, ...rest] = posts

  return (
    <PublicLayout>
      {/* Header */}
      <section className="py-16 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="absolute inset-0 opacity-10 pointer-events-none" style={{
          backgroundImage: 'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }} />
        <div className="max-w-4xl mx-auto px-4 sm:px-6 relative z-10">
          <p className="text-cyan-400 text-xs font-bold uppercase tracking-widest mb-3">Blog DizPara</p>
          <h1 className="text-4xl font-extrabold text-white mb-4">Conteúdo sobre prospecção digital</h1>
          <p className="text-white/60 text-lg">Estratégias, tutoriais e boas práticas para capturar e converter mais leads.</p>
        </div>
      </section>

      <section className="py-16 bg-background">
        <div className="max-w-4xl mx-auto px-4 sm:px-6">
          {/* Featured post */}
          <div className="bg-white border border-border/60 rounded-3xl overflow-hidden mb-10 hover:shadow-xl transition-all duration-300 cursor-pointer">
            <div className="h-2" style={{ background: `linear-gradient(90deg, ${featured.color}, #008BFE)` }} />
            <div className="p-8">
              <div className="flex items-center gap-3 mb-4">
                <span
                  className="text-xs font-bold px-3 py-1 rounded-full"
                  style={{ background: `${featured.color}18`, color: featured.color }}
                >
                  {featured.category}
                </span>
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <Clock size={12} /> {featured.readTime} de leitura
                </span>
                <span className="text-xs text-muted-foreground">
                  {new Date(featured.date).toLocaleDateString('pt-BR')}
                </span>
              </div>
              <h2 className="text-2xl font-bold text-foreground mb-3">{featured.title}</h2>
              <p className="text-muted-foreground leading-relaxed mb-6">{featured.excerpt}</p>
              <button
                className="inline-flex items-center gap-2 font-bold text-sm group"
                style={{ color: '#0A0A93' }}
              >
                Ler artigo completo
                <ArrowRight size={15} weight="bold" className="group-hover:translate-x-1 transition-transform" />
              </button>
            </div>
          </div>

          {/* Grid */}
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {rest.map(post => (
              <div
                key={post.slug}
                className="bg-white border border-border/60 rounded-2xl overflow-hidden hover:shadow-lg hover:-translate-y-1 transition-all duration-300 cursor-pointer flex flex-col"
              >
                <div className="h-1.5" style={{ background: post.color }} />
                <div className="p-5 flex flex-col flex-1">
                  <div className="flex items-center gap-2 mb-3">
                    <span
                      className="text-xs font-bold px-2 py-0.5 rounded-full"
                      style={{ background: `${post.color}18`, color: post.color }}
                    >
                      {post.category}
                    </span>
                  </div>
                  <h3 className="font-bold text-sm text-foreground leading-snug mb-2">{post.title}</h3>
                  <p className="text-xs text-muted-foreground leading-relaxed flex-1">{post.excerpt}</p>
                  <div className="flex items-center justify-between mt-4 pt-4 border-t border-border/40">
                    <span className="text-xs text-muted-foreground flex items-center gap-1">
                      <Clock size={11} /> {post.readTime}
                    </span>
                    <span className="text-xs text-muted-foreground">{new Date(post.date).toLocaleDateString('pt-BR')}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* CTA */}
          <div className="text-center mt-14 py-10 border-t border-border">
            <p className="text-muted-foreground mb-4">Receba novos artigos diretamente no seu e-mail.</p>
            <div className="flex max-w-sm mx-auto gap-2">
              <input
                type="email"
                placeholder="seu@email.com"
                className="flex-1 h-11 px-4 rounded-xl border border-border text-sm outline-none focus:border-cyan-400 transition-colors"
              />
              <button
                className="h-11 px-5 rounded-xl font-bold text-sm text-white flex-shrink-0"
                style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
              >
                Inscrever
              </button>
            </div>
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
