import { CurrencyDollar, ArrowRight, Check, Envelope, ChartBar, Money } from '@phosphor-icons/react'
import PublicLayout from '@/components/layout/PublicLayout'

const steps = [
  { num: '01', title: 'Cadastre-se', desc: 'Preencha o formulário de afiliado. Aprovação em até 48 horas úteis.' },
  { num: '02', title: 'Divulgue', desc: 'Use seu link exclusivo em qualquer canal: blog, redes sociais, YouTube, e-mail.' },
  { num: '03', title: 'Acompanhe', desc: 'Monitore cliques, cadastros e conversões no seu painel de afiliado.' },
  { num: '04', title: 'Receba', desc: 'Saques mensais via PIX. Mínimo de R$ 100 para solicitar.' },
]

export default function AfiliadosPage() {
  return (
    <PublicLayout>
      <section className="py-20 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="absolute inset-0 opacity-10 pointer-events-none" style={{
          backgroundImage: 'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }} />
        <div className="max-w-4xl mx-auto px-4 sm:px-6 relative z-10 text-center">
          <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-6" style={{ background: 'rgba(188,227,79,0.15)', border: '1px solid rgba(188,227,79,0.3)' }}>
            <CurrencyDollar size={32} weight="fill" style={{ color: '#BCE34F' }} />
          </div>
          <h1 className="text-4xl sm:text-5xl font-extrabold text-white mb-4">Programa de Afiliados</h1>
          <p className="text-white/60 text-lg max-w-xl mx-auto">
            Indique o DizPara e ganhe comissão recorrente. Quanto mais indicar, mais ganha — sem limites.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-6 mt-8">
            {[
              { label: 'de comissão', value: 'Até 30%' },
              { label: 'de rastreio de cookie', value: '30 dias' },
              { label: 'pagamento mensal', value: 'Via PIX' },
            ].map(s => (
              <div key={s.label} className="text-center">
                <p className="text-2xl font-extrabold text-white">{s.value}</p>
                <p className="text-white/50 text-sm">{s.label}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="py-16 bg-background">
        <div className="max-w-4xl mx-auto px-4 sm:px-6">
          {/* How it works */}
          <h2 className="text-2xl font-bold text-foreground mb-8">Como funciona</h2>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-6 mb-16">
            {steps.map(s => (
              <div key={s.num} className="bg-white border border-border/60 rounded-2xl p-5">
                <p className="text-4xl font-extrabold mb-4" style={{ color: 'rgba(10,10,147,0.1)' }}>{s.num}</p>
                <h3 className="font-bold text-foreground mb-2">{s.title}</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">{s.desc}</p>
              </div>
            ))}
          </div>

          {/* Features */}
          <div className="grid md:grid-cols-2 gap-6 mb-16">
            <div className="bg-muted/30 border border-border/60 rounded-2xl p-6">
              <h3 className="font-bold text-foreground mb-4 flex items-center gap-2">
                <ChartBar size={18} weight="fill" style={{ color: '#09C0E0' }} />
                Painel de afiliado
              </h3>
              <p className="text-sm text-muted-foreground leading-relaxed mb-4">Dashboard com métricas em tempo real: cliques, conversões, receita gerada e histórico de pagamentos.</p>
              <div className="space-y-2">
                {['Relatórios diários', 'Links rastreáveis', 'Materiais de divulgação', 'Histórico completo'].map(f => (
                  <div key={f} className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Check size={13} weight="bold" className="text-green-500" />
                    {f}
                  </div>
                ))}
              </div>
            </div>
            <div className="bg-muted/30 border border-border/60 rounded-2xl p-6">
              <h3 className="font-bold text-foreground mb-4 flex items-center gap-2">
                <Money size={18} weight="fill" style={{ color: '#BCE34F' }} />
                Comissões por plano
              </h3>
              <div className="space-y-3">
                {[
                  { plan: 'Básico', price: 'R$67/mês', pct: '20%', earn: 'R$13,40/mês' },
                  { plan: 'Profissional', price: 'R$247/mês', pct: '25%', earn: 'R$61,75/mês' },
                  { plan: 'Elite', price: 'R$497/mês', pct: '30%', earn: 'R$149,10/mês' },
                ].map(r => (
                  <div key={r.plan} className="flex items-center justify-between py-2 border-b border-border/40 last:border-0">
                    <div>
                      <p className="text-sm font-semibold text-foreground">{r.plan}</p>
                      <p className="text-xs text-muted-foreground">{r.price}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-bold" style={{ color: '#0A0A93' }}>{r.earn}</p>
                      <p className="text-xs text-muted-foreground">{r.pct} de comissão</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* CTA */}
          <div className="rounded-3xl p-10 text-center" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
            <h2 className="text-2xl font-bold text-white mb-3">Comece a ganhar agora</h2>
            <p className="text-white/60 mb-6 max-w-md mx-auto">
              O programa de afiliados está em fase de pré-lançamento. Cadastre seu interesse e seja notificado na abertura.
            </p>
            <a
              href="mailto:contato@vnone.com.br?subject=Programa de Afiliados DizPara"
              className="inline-flex items-center gap-2 h-12 px-8 rounded-2xl font-bold text-sm group"
              style={{ background: 'linear-gradient(135deg, #BCE34F, #a8cc44)', color: '#0A0A93' }}
            >
              <Envelope size={16} weight="fill" />
              Cadastrar interesse
              <ArrowRight size={15} weight="bold" className="group-hover:translate-x-1 transition-transform" />
            </a>
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
