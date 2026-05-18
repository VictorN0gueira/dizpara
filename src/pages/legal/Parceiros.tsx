import { Handshake, ArrowRight, Envelope, Check } from '@phosphor-icons/react'
import PublicLayout from '@/components/layout/PublicLayout'

const benefits = [
  'Comissão recorrente por cada cliente indicado',
  'Acesso antecipado a novas funcionalidades',
  'Material de marketing exclusivo para parceiros',
  'Suporte prioritário via canal dedicado',
  'Co-marketing e divulgação no blog DizPara',
  'Dashboard de acompanhamento de indicações',
]

const types = [
  {
    title: 'Agências de Marketing',
    desc: 'Ofereça o DizPara como solução de prospecção para seus clientes e ganhe comissão recorrente.',
    color: '#09C0E0',
  },
  {
    title: 'Consultores de Vendas',
    desc: 'Integre o DizPara no seu método de prospecção e aumente os resultados dos seus mentorados.',
    color: '#008BFE',
  },
  {
    title: 'Influenciadores B2B',
    desc: 'Indique para sua audiência de empreendedores e profissionais de vendas e monetize seu conteúdo.',
    color: '#BCE34F',
  },
]

export default function ParceirosPage() {
  return (
    <PublicLayout>
      <section className="py-20 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="absolute inset-0 opacity-10 pointer-events-none" style={{
          backgroundImage: 'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }} />
        <div className="max-w-4xl mx-auto px-4 sm:px-6 relative z-10 text-center">
          <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-6" style={{ background: 'rgba(9,192,224,0.15)', border: '1px solid rgba(9,192,224,0.3)' }}>
            <Handshake size={32} weight="fill" className="text-cyan-400" />
          </div>
          <h1 className="text-4xl sm:text-5xl font-extrabold text-white mb-4">Programa de Parceiros</h1>
          <p className="text-white/60 text-lg max-w-2xl mx-auto">
            Cresça junto com o DizPara. Ganhe comissão recorrente por cada cliente que indicar e tenha acesso a recursos exclusivos para parceiros.
          </p>
        </div>
      </section>

      <section className="py-16 bg-background">
        <div className="max-w-4xl mx-auto px-4 sm:px-6">
          {/* Types */}
          <h2 className="text-2xl font-bold text-foreground mb-8">Tipos de parceria</h2>
          <div className="grid sm:grid-cols-3 gap-6 mb-16">
            {types.map(t => (
              <div key={t.title} className="bg-white border border-border/60 rounded-2xl p-6">
                <div className="w-2 h-10 rounded-full mb-4" style={{ background: t.color }} />
                <h3 className="font-bold text-foreground mb-2">{t.title}</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">{t.desc}</p>
              </div>
            ))}
          </div>

          {/* Benefits */}
          <div className="grid md:grid-cols-2 gap-12 items-center mb-16">
            <div>
              <h2 className="text-2xl font-bold text-foreground mb-6">Benefícios do programa</h2>
              <div className="space-y-3">
                {benefits.map(b => (
                  <div key={b} className="flex items-start gap-3">
                    <Check size={16} weight="bold" className="flex-shrink-0 mt-0.5 text-green-500" />
                    <span className="text-sm text-muted-foreground">{b}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="bg-muted/30 border border-border/60 rounded-3xl p-8">
              <h3 className="font-bold text-foreground mb-2">Comissões</h3>
              <p className="text-muted-foreground text-sm mb-6">Receba uma porcentagem de cada assinatura paga por clientes que você indicar, pelo tempo que eles permanecerem ativos.</p>
              <div className="space-y-3">
                {[
                  { plan: 'Básico (R$67/mês)', commission: '20% recorrente' },
                  { plan: 'Profissional (R$247/mês)', commission: '25% recorrente' },
                  { plan: 'Elite (R$497/mês)', commission: '30% recorrente' },
                ].map(r => (
                  <div key={r.plan} className="flex justify-between items-center py-2 border-b border-border/40 last:border-0">
                    <span className="text-sm text-foreground">{r.plan}</span>
                    <span className="text-sm font-bold" style={{ color: '#0A0A93' }}>{r.commission}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* CTA */}
          <div
            className="rounded-3xl p-10 text-center"
            style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}
          >
            <h2 className="text-2xl font-bold text-white mb-3">Interessado em ser parceiro?</h2>
            <p className="text-white/60 mb-6">Entre em contato e nossa equipe explicará todos os detalhes do programa.</p>
            <a
              href="mailto:contato@vnone.com.br?subject=Programa de Parceiros DizPara"
              className="inline-flex items-center gap-2 h-12 px-8 rounded-2xl font-bold text-sm group"
              style={{ background: 'linear-gradient(135deg, #BCE34F, #a8cc44)', color: '#0A0A93' }}
            >
              <Envelope size={16} weight="fill" />
              Entrar em contato
              <ArrowRight size={15} weight="bold" className="group-hover:translate-x-1 transition-transform" />
            </a>
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
