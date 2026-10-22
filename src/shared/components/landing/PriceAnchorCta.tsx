import { Link } from 'react-router-dom'
import { ArrowRight } from '@phosphor-icons/react'
import { FloatOrb, ScrollReveal } from '@/shared/components/landing/motion'

// DAS do MEI de SERVIÇOS em 2026: INSS R$81,05 (5% do salário mínimo de
// R$1.621) + ISS R$5,00. Comércio paga R$82,05 e comércio+serviços R$87,05.
// É o único número deste arquivo que não vem do nosso sistema — confira e
// atualize quando o salário mínimo mudar (vale a partir de janeiro).
const DAS_MEI_SERVICOS_2026 = 86.05

interface PriceAnchorCtaProps {
  /** Preço mensal do plano de entrada, em reais. Vem de `plans[0].monthly`. */
  monthly: number
  /** Leads capturados por mês no plano de entrada. Vem de `BASICO_LEADS_MES`. */
  leadsPerMonth: number
}

/**
 * Faixa entre "Como funciona" e a tabela de preços: ancora o preço do plano de
 * entrada no DAS que o público (MEI) já paga todo mês.
 *
 * Preço e cota chegam por props de propósito. O CLAUDE.md registra que o preço
 * já está duplicado em 6 lugares e que esquecer um deles numa reprecificação
 * deixa tela mostrando valor errado — este componente não vira o sétimo.
 */
export function PriceAnchorCta({ monthly, leadsPerMonth }: PriceAnchorCtaProps) {
  const brl = (v: number) =>
    v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  const porDia = monthly / 30
  const porLead = monthly / leadsPerMonth

  const chips = [
    `R$ ${brl(porDia)} por dia`,
    `R$ ${brl(porLead)} por empresa encontrada`,
    'Sem fidelidade',
  ]

  return (
    <section
      className="py-16 sm:py-20 relative overflow-hidden grain"
      style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}
    >
      <div
        className="absolute inset-0 opacity-10 pointer-events-none"
        style={{
          backgroundImage:
            'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '50px 50px',
        }}
      />
      <FloatOrb
        yRange={16} duration={9}
        className="absolute -top-16 right-[12%] w-72 h-72 rounded-full pointer-events-none"
        style={{ background: 'radial-gradient(circle, rgba(9,192,224,0.14), transparent 70%)', filter: 'blur(44px)' }}
      />

      <ScrollReveal className="max-w-3xl mx-auto px-4 sm:px-6 text-center relative z-10">
        <span className="inline-block text-[11px] font-black uppercase tracking-widest text-brand-lime mb-5">
          Para MEI e pequenas empresas
        </span>

        <h2 className="text-2xl sm:text-4xl font-extrabold text-white mb-5 leading-tight">
          Custa quase o mesmo que o seu DAS.{' '}
          <span className="block sm:inline">
            A diferença é que este aqui procura cliente por você.
          </span>
        </h2>

        <p className="text-white/70 text-base sm:text-lg mb-8 leading-relaxed">
          Por R$ {brl(monthly)} por mês, o DizPara garimpa {leadsPerMonth} empresas por mês no
          Google Maps, do jeito que você procuraria no celular, só que sozinho. As campanhas de
          e-mail são sem limite.
        </p>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-2 sm:gap-3 mb-8">
          {chips.map((chip) => (
            <span
              key={chip}
              className="w-full sm:w-auto px-4 py-2 rounded-full text-sm font-semibold text-white/90 bg-white/10 border border-white/15"
            >
              {chip}
            </span>
          ))}
        </div>

        <Link to="/auth?tab=signup" className="inline-block w-full sm:w-auto">
          <button
            className="btn-shimmer w-full sm:w-auto inline-flex items-center justify-center gap-3 px-8 py-4 rounded-2xl font-extrabold text-base transition-all duration-200 group"
            style={{
              background: 'linear-gradient(135deg, #BCE34F, #a8cc44)',
              color: '#0A0A93',
              boxShadow: '0 8px 40px rgba(188,227,79,0.35)',
            }}
          >
            Começar agora
            <ArrowRight size={18} weight="bold" className="group-hover:translate-x-1 transition-transform" />
          </button>
        </Link>

        <p className="text-white/60 text-xs mt-6 leading-relaxed">
          Quer disparar por WhatsApp também? A partir do Starter. · DAS do MEI de serviços em
          2026: R$ {brl(DAS_MEI_SERVICOS_2026)}.
        </p>
      </ScrollReveal>
    </section>
  )
}
