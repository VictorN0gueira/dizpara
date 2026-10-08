import { ShieldCheck, User, Database, Envelope, ArrowsClockwise, Trash, Download, XCircle } from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import PublicLayout from '@/shared/components/layout/PublicLayout'
import { useMeta } from '@/shared/hooks/useMeta'
import { termsEffectiveLine } from '@/shared/lib/termsVersion'

const rights = [
  { icon: User, title: 'Confirmação e Acesso', desc: 'Confirme se tratamos seus dados e obtenha uma cópia completa.' },
  { icon: ArrowsClockwise, title: 'Correção', desc: 'Corrija dados incompletos, inexatos ou desatualizados.' },
  { icon: Trash, title: 'Eliminação', desc: 'Solicite a eliminação de dados desnecessários ou tratados com irregularidade.' },
  { icon: Download, title: 'Portabilidade', desc: 'Receba seus dados em formato estruturado (JSON) para migração.' },
  { icon: XCircle, title: 'Revogação', desc: 'Revogue consentimentos dados anteriormente a qualquer momento.' },
  { icon: Database, title: 'Informação', desc: 'Saiba com quais terceiros compartilhamos seus dados e por quê.' },
]

const bases = [
  { label: 'Execução de contrato', desc: 'Art. 7º, V — dados necessários para prestar o serviço contratado (conta, campanhas, leads), incluindo o envio de mensagens pelo canal de WhatsApp escolhido por você — Evolution API ou API oficial do WhatsApp Business Platform (Meta Cloud API).' },
  { label: 'Legítimo interesse', desc: 'Art. 7º, IX — segurança da plataforma, prevenção a fraudes e abuso, e a coleta de dados públicos de estabelecimentos comerciais via Google Maps, bem como a leitura automatizada, no site da própria empresa prospectada, das informações de contato que ela mesma divulga publicamente, para prospecção B2B (dados de pessoa jurídica/profissional).' },
  { label: 'Consentimento', desc: 'Art. 7º, I — comunicações de marketing e newsletter (opt-in explícito).' },
  { label: 'Obrigação legal', desc: 'Art. 7º, II — registros fiscais e contábeis obrigatórios por lei.' },
  { label: 'Exercício regular de direitos', desc: 'Art. 7º, VI — guarda do resumo mínimo de uma organização suspensa manualmente e depois excluída (3 anos) e dos registros de reembolso e de prevenção a fraude, para defesa em eventual disputa judicial, administrativa ou arbitral (detalhes na Política de Privacidade, seção 8).' },
]

export default function LGPDPage() {
  useMeta({
    title: 'LGPD — Seus Direitos',
    description: 'Conheça os direitos garantidos pela LGPD sobre seus dados pessoais tratados pelo DizPara. Solicite acesso, correção ou exclusão dos seus dados.',
    canonical: 'https://dizpara.com/lgpd',
  })
  return (
    <PublicLayout>
      {/* Hero */}
      <section className="py-16 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="absolute inset-0 opacity-10 pointer-events-none" style={{
          backgroundImage: 'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }} />
        <div className="max-w-4xl mx-auto px-4 sm:px-6 relative z-10">
          <div className="flex items-center gap-4 mb-6">
            <div className="w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(188,227,79,0.15)', border: '1px solid rgba(188,227,79,0.3)' }}>
              <ShieldCheck size={24} weight="fill" style={{ color: '#BCE34F' }} />
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-widest mb-1" style={{ color: '#BCE34F' }}>Lei 13.709/2018</p>
              <h1 className="text-3xl font-extrabold text-white">Política de LGPD</h1>
            </div>
          </div>
          <p className="text-white/70 max-w-2xl text-lg leading-relaxed">
            O DizPara adota as práticas descritas nesta página para atender à Lei Geral de Proteção de Dados Pessoais (LGPD). Entenda como tratamos seus dados e como exercer seus direitos.
          </p>
          <p className="text-white/60 mt-4">Última atualização: 08 de outubro de 2026</p>
          {termsEffectiveLine() && <p className="text-white/60">{termsEffectiveLine()}</p>}
        </div>
      </section>

      {/* What is LGPD */}
      <section className="py-16 bg-background">
        <div className="max-w-4xl mx-auto px-4 sm:px-6">
          <div className="grid md:grid-cols-2 gap-12 items-center mb-16">
            <div>
              <h2 className="text-2xl font-bold text-foreground mb-4">O que é a LGPD?</h2>
              <p className="text-muted-foreground text-sm leading-relaxed mb-4">
                A Lei Geral de Proteção de Dados Pessoais (Lei nº 13.709/2018) é a legislação brasileira que regula o tratamento de dados pessoais de pessoas físicas no Brasil.
              </p>
              <p className="text-muted-foreground text-sm leading-relaxed mb-4">
                Ela estabelece regras sobre como empresas devem coletar, usar, armazenar e proteger dados pessoais, garantindo direitos aos titulares dos dados.
              </p>
              <p className="text-muted-foreground text-sm leading-relaxed">
                Fiscalização e punições são competência da ANPD (Autoridade Nacional de Proteção de Dados).
              </p>
            </div>
            <div className="bg-muted/40 border border-border/60 rounded-2xl p-6">
              <h3 className="font-bold text-foreground mb-4 text-sm uppercase tracking-widest">Bases legais que utilizamos</h3>
              <div className="space-y-3">
                {bases.map(b => (
                  <div key={b.label} className="flex gap-3">
                    <div className="w-2 h-2 rounded-full mt-2 flex-shrink-0" style={{ background: '#09C0E0' }} />
                    <div>
                      <p className="text-sm font-semibold text-foreground">{b.label}</p>
                      <p className="text-xs text-muted-foreground">{b.desc}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Rights */}
          <div className="mb-16">
            <h2 className="text-2xl font-bold text-foreground mb-2">Seus direitos como titular</h2>
            <p className="text-muted-foreground text-sm mb-8">Conforme o art. 18 da LGPD, você tem os seguintes direitos:</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {rights.map(r => (
                <div key={r.title} className="bg-white border border-border/60 rounded-2xl p-5 flex gap-4">
                  <div
                    className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0"
                    style={{ background: 'rgba(9,192,224,0.1)' }}
                  >
                    <r.icon size={18} weight="fill" style={{ color: '#09C0E0' }} />
                  </div>
                  <div>
                    <p className="font-semibold text-sm text-foreground mb-1">{r.title}</p>
                    <p className="text-xs text-muted-foreground leading-relaxed">{r.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* How to exercise rights */}
          <div className="bg-white border border-border/60 rounded-3xl p-8 mb-10">
            <h2 className="text-xl font-bold text-foreground mb-4">Como exercer seus direitos</h2>
            <div className="space-y-4 text-sm text-muted-foreground">
              <p>
                Exclusão, correção, oposição e revogação de consentimento têm um canal automático — acesse{' '}
                <Link to="/meus-dados" className="underline font-semibold" style={{ color: '#0A0A93' }}>dizpara.com/meus-dados</Link>.
                Para os demais direitos ou outras dúvidas, entre em contato com nosso Encarregado de Dados (DPO), Victor Nogueira:
              </p>
              <div className="flex flex-col sm:flex-row gap-3">
                <a
                  href="mailto:contato@vnone.com.br?subject=Direitos LGPD"
                  className="inline-flex items-center gap-2 h-10 px-5 rounded-xl font-bold text-sm text-white"
                  style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
                >
                  <Envelope size={15} weight="fill" />
                  contato@vnone.com.br
                </a>
              </div>
              <p>Prazo de resposta: <strong className="text-foreground">até 15 dias (LGPD Art. 19, II).</strong></p>
              <p>
                Se não estiver satisfeito com nossa resposta, você pode registrar uma reclamação na ANPD em{' '}
                <a href="https://www.gov.br/anpd" target="_blank" rel="noopener noreferrer" className="underline" style={{ color: '#0A0A93' }}>
                  www.gov.br/anpd
                </a>
              </p>
            </div>
          </div>

          {/* Security measures */}
          <div className="bg-muted/30 rounded-3xl p-8">
            <h2 className="text-xl font-bold text-foreground mb-4">Medidas técnicas de segurança</h2>
            <div className="grid sm:grid-cols-2 gap-3">
              {[
                'Dados em trânsito criptografados com TLS/HTTPS',
                'Senhas SMTP e outras credenciais sensíveis criptografadas no Supabase Vault (pgsodium, XChaCha20-Poly1305)',
                'Row Level Security no banco de dados — cada organização só acessa seus próprios dados',
                'Tokens JWT com expiração curta',
                'Auditoria de acessos com logs de administração',
                'Servidor próprio (self-hosted), contratado no Brasil, com cópias de segurança diárias em armazenamento da Cloudflare',
              ].map(m => (
                <div key={m} className="flex items-start gap-2.5">
                  <ShieldCheck size={15} weight="fill" className="flex-shrink-0 mt-0.5" style={{ color: '#BCE34F' }} />
                  <span className="text-sm text-muted-foreground">{m}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
