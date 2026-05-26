import { Tag, Sparkle, Bug, Lightning, Wrench } from '@phosphor-icons/react'
import PublicLayout from '@/components/layout/PublicLayout'
import { useMeta } from '@/hooks/useMeta'

type ChangeType = 'new' | 'improvement' | 'fix' | 'breaking'

interface Change {
  type: ChangeType
  text: string
}

interface Release {
  version: string
  date: string
  highlight?: string
  changes: Change[]
}

const releases: Release[] = [
  {
    version: '1.4.0',
    date: '2026-05-26',
    highlight: 'Qualificação de leads por IA via WhatsApp',
    changes: [
      { type: 'new', text: 'Qualificação automática de leads por IA (GPT-4o-mini) ao responder no WhatsApp — classifica como qualificado ou descartado com base no interesse detectado na conversa' },
      { type: 'new', text: 'Gate de plano Pro/Business para ai_qualify_lead — plano Starter não acessa a funcionalidade (proteção em 4 camadas: RLS, trigger SQL, runtime check, frontend)' },
      { type: 'new', text: 'Histórico completo de mensagens enviado ao contexto da IA para classificação mais precisa' },
      { type: 'improvement', text: 'Deduplicação atômica de mensagens WhatsApp via índice único parcial (org_id, external_id) — elimina processamento duplicado em retentativas da Evolution API' },
      { type: 'improvement', text: 'Guarda LGPD: leads com opt-out têm mensagens registradas no histórico mas não disparam automações' },
      { type: 'improvement', text: 'Mensagens outbound salvas no histórico para que a IA tenha contexto completo da conversa (incluindo respostas da empresa)' },
      { type: 'fix', text: 'Nota de qualificação exibia horário UTC em vez de horário de Brasília — corrigido para America/Sao_Paulo' },
      { type: 'fix', text: 'Vulnerabilidade de prompt injection via tags MSG e rótulos de direção corrigida no sanitizador de mensagens' },
      { type: 'fix', text: 'Gap de segurança RLS: campo JSONB actions dos triggers não era verificado nas policies — corrigido em migration 074' },
    ],
  },
  {
    version: '1.3.0',
    date: '2026-05-16',
    highlight: 'Landing page redesenhada + páginas legais',
    changes: [
      { type: 'new', text: 'Landing page completamente redesenhada no estilo Trocô com animações Lottie' },
      { type: 'new', text: 'Seção de notícias de marketing com integração RSS' },
      { type: 'new', text: 'Tabela comparativa de planos na página de preços' },
      { type: 'new', text: 'Páginas legais: Ajuda, Termos, Privacidade, LGPD, Status, Sobre, Blog, Parceiros, Afiliados, Changelog' },
      { type: 'improvement', text: 'Modal de busca de leads redesenhado no estilo wizard com painel navy' },
      { type: 'improvement', text: 'Navegação suave (smooth scroll) ao clicar em âncoras do menu' },
      { type: 'fix', text: 'Linhas de conexão na seção "Como funciona" corrigidas' },
      { type: 'fix', text: 'Fundo branco das animações Lottie removido (background transparent)' },
    ],
  },
  {
    version: '1.2.0',
    date: '2026-05-10',
    highlight: 'Calendário de campanhas e melhorias de UX',
    changes: [
      { type: 'new', text: 'Página de Calendário com visualização de campanhas agendadas' },
      { type: 'new', text: 'Modal de criação de campanha em estilo wizard (4 etapas)' },
      { type: 'improvement', text: 'Barra de uso de leads com gradiente de cor por consumo' },
      { type: 'improvement', text: 'Tooltips explicativos em todos os limites de plano' },
      { type: 'fix', text: 'Erro de tipo TypeScript em CampaignCreateModal (UploadSimple import)' },
      { type: 'fix', text: 'Status de campanha não atualizava após disparo concluído' },
    ],
  },
  {
    version: '1.1.0',
    date: '2026-05-05',
    highlight: 'Integração WhatsApp e multi-instância',
    changes: [
      { type: 'new', text: 'Conexão de instâncias WhatsApp via QR Code (Evolution API)' },
      { type: 'new', text: 'Disparo de campanhas via WhatsApp com template de mensagem' },
      { type: 'new', text: 'Suporte a múltiplas instâncias WhatsApp (plano Elite: até 3)' },
      { type: 'improvement', text: 'Painel de Conexões com abas E-mail / WhatsApp' },
      { type: 'improvement', text: 'Indicador de status de conexão em tempo real' },
    ],
  },
  {
    version: '1.0.0',
    date: '2026-04-28',
    highlight: 'MVP — lançamento inicial',
    changes: [
      { type: 'new', text: 'Captura de leads via Google Maps Places API com dedup automático' },
      { type: 'new', text: 'Disparo de campanhas de e-mail via SMTP próprio do usuário' },
      { type: 'new', text: 'Dashboard com estatísticas de leads, campanhas e conversões' },
      { type: 'new', text: 'Autenticação com confirmação de e-mail (Supabase Auth)' },
      { type: 'new', text: 'Multi-tenancy com isolamento completo por organização (RLS)' },
      { type: 'new', text: 'Assinaturas via Stripe (Básico, Profissional, Elite)' },
      { type: 'new', text: 'Export de leads em CSV' },
      { type: 'new', text: 'Configuração de múltiplos servidores SMTP por organização' },
    ],
  },
]

const typeConfig: Record<ChangeType, { label: string; icon: React.ElementType; bg: string; text: string }> = {
  new: { label: 'Novo', icon: Sparkle, bg: 'bg-blue-50', text: 'text-blue-700' },
  improvement: { label: 'Melhoria', icon: Lightning, bg: 'bg-cyan-50', text: 'text-cyan-700' },
  fix: { label: 'Fix', icon: Bug, bg: 'bg-amber-50', text: 'text-amber-700' },
  breaking: { label: 'Breaking', icon: Wrench, bg: 'bg-red-50', text: 'text-red-700' },
}

export default function ChangelogPage() {
  useMeta({
    title: 'Changelog',
    description: 'Acompanhe as atualizações e novidades do DizPara. Histórico completo de melhorias, correções e novas funcionalidades da plataforma.',
    canonical: 'https://dizpara.com/changelog',
  })
  return (
    <PublicLayout>
      <section className="py-16 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="absolute inset-0 opacity-10 pointer-events-none" style={{
          backgroundImage: 'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }} />
        <div className="max-w-3xl mx-auto px-4 sm:px-6 relative z-10">
          <div className="flex items-center gap-4 mb-4">
            <div className="w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(9,192,224,0.15)', border: '1px solid rgba(9,192,224,0.3)' }}>
              <Tag size={22} weight="fill" className="text-cyan-400" />
            </div>
            <div>
              <p className="text-cyan-400 text-xs font-bold uppercase tracking-widest mb-1">Novidades</p>
              <h1 className="text-3xl font-extrabold text-white">Changelog</h1>
            </div>
          </div>
          <p className="text-white/60">Todas as atualizações, melhorias e correções do DizPara.</p>
        </div>
      </section>

      <section className="py-16 bg-background">
        <div className="max-w-3xl mx-auto px-4 sm:px-6">
          <div className="space-y-10">
            {releases.map((release, i) => (
              <div key={release.version} className="relative">
                {/* Timeline line */}
                {i < releases.length - 1 && (
                  <div className="absolute left-6 top-16 bottom-0 w-px bg-border" />
                )}

                <div className="flex gap-5">
                  {/* Version badge */}
                  <div
                    className="w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0 text-white text-xs font-extrabold"
                    style={{ background: i === 0 ? 'linear-gradient(135deg, #0A0A93, #09C0E0)' : 'rgba(10,10,147,0.12)', color: i === 0 ? '#fff' : '#0A0A93' }}
                  >
                    v{release.version.split('.')[0]}
                  </div>

                  <div className="flex-1">
                    <div className="flex flex-wrap items-center gap-3 mb-3">
                      <h2 className="text-lg font-bold text-foreground">v{release.version}</h2>
                      {i === 0 && (
                        <span className="text-xs font-bold px-2.5 py-1 rounded-full text-white" style={{ background: '#0A0A93' }}>
                          Mais recente
                        </span>
                      )}
                      <span className="text-xs text-muted-foreground">
                        {new Date(release.date).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' })}
                      </span>
                    </div>

                    {release.highlight && (
                      <p className="text-sm font-semibold text-foreground mb-4 italic">"{release.highlight}"</p>
                    )}

                    <div className="space-y-2">
                      {release.changes.map((change, j) => {
                        const cfg = typeConfig[change.type]
                        const Icon = cfg.icon
                        return (
                          <div key={j} className="flex items-start gap-3">
                            <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full flex-shrink-0 mt-0.5 ${cfg.bg} ${cfg.text}`}>
                              <Icon size={10} weight="fill" />
                              {cfg.label}
                            </span>
                            <p className="text-sm text-muted-foreground leading-relaxed">{change.text}</p>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
