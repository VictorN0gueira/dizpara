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
    version: '1.8.0',
    date: '2026-06-18',
    highlight: 'Landing page: acessibilidade, SEO e performance',
    changes: [
      { type: 'improvement', text: 'Contador de estatísticas com animação count-up real (antes exibia o valor final instantaneamente)' },
      { type: 'improvement', text: 'Acessibilidade WCAG 2.2: aria-live no contador, aria-pressed no toggle de planos, tabIndex dinâmico no botão de scroll, aria-label nas estrelas dos depoimentos' },
      { type: 'fix', text: 'sameAs do JSON-LD estruturado corrigido para apontar para os perfis reais (@nslab.ia e ns-lab-ai)' },
      { type: 'fix', text: '/auth removido do sitemap (página de login não deve ser indexada)' },
      { type: 'fix', text: 'Botões dos planos tinham HTML inválido (<a><button>) — corrigido para usar <a> estilizado diretamente' },
      { type: 'fix', text: 'Logos nos depoimentos causavam erros 404 — criados em SVG e adicionados ao servidor' },
      { type: 'fix', text: 'Requisições de notícias agora usam AbortController para evitar atualizações de estado após o componente desmontar' },
      { type: 'improvement', text: 'Seção de notícias de marketing movida para após o CTA final (melhor fluxo de conversão)' },
      { type: 'improvement', text: 'will-change: background removido do efeito de iluminação do mouse (propriedade inválida para o compositor de GPU)' },
      { type: 'improvement', text: 'Texto "Criar conta gratuita" simplificado para "Criar conta" em toda a plataforma' },
    ],
  },
  {
    version: '1.7.0',
    date: '2026-06-09',
    highlight: 'Auditoria de segurança completa pré-lançamento',
    changes: [
      { type: 'fix', text: 'CORS restrito nos endpoints financeiros do Stripe — apenas domínios autorizados aceitos' },
      { type: 'fix', text: 'console.logs com dados sensíveis removidos das Edge Functions de disparo' },
      { type: 'fix', text: 'Reautenticação obrigatória exigida antes de deletar conta ou cancelar assinatura' },
      { type: 'fix', text: 'Cancelamento de assinatura Stripe agora exige confirmação em modal antes de executar' },
      { type: 'fix', text: 'Exportação de dados LGPD e exclusão de conta auditadas e corrigidas' },
      { type: 'fix', text: 'Isolamento de dados entre organizações verificado e reforçado em todas as Edge Functions críticas' },
      { type: 'improvement', text: 'Erros de TypeScript introduzidos em sessões anteriores identificados e corrigidos' },
    ],
  },
  {
    version: '1.6.0',
    date: '2026-06-05',
    highlight: 'Onboarding guiado por nicho + Radar editável',
    changes: [
      { type: 'new', text: 'Onboarding guiado por nicho: seletor de segmento com 9 opções (contador, advogado, dentista, consultor, clínica, pet, academia, restaurante e outros)' },
      { type: 'new', text: 'Link direto para templates de mensagem do segmento escolhido no onboarding' },
      { type: 'new', text: 'Modal de criação de campanha abre automaticamente ao concluir as etapas guiadas do onboarding' },
      { type: 'new', text: 'Radar de Oportunidades: botão de editar monitores existentes sem precisar recriar do zero' },
      { type: 'improvement', text: 'Modal de edição de monitores reutiliza o mesmo formulário de criação — mesma experiência familiar' },
      { type: 'fix', text: 'Link para templates no seletor de nicho abria URL incorreta — corrigido' },
    ],
  },
  {
    version: '1.5.0',
    date: '2026-05-30',
    highlight: 'Automações, Dashboard avançado e Templates por segmento',
    changes: [
      { type: 'new', text: 'Watchdog automático (pg_cron): detecta campanhas travadas em "enviando" por mais de 2 horas e as reagenda automaticamente' },
      { type: 'new', text: 'Retry automático para erros transitórios de disparo: até 3 tentativas com backoff exponencial antes de marcar o destinatário como falha' },
      { type: 'new', text: 'Observabilidade com Sentry integrado nas 4 Edge Functions críticas de envio' },
      { type: 'new', text: 'Relatório semanal automático de KPIs por e-mail: leads capturados, campanhas enviadas, taxa de abertura e leads qualificados pela IA' },
      { type: 'new', text: 'Dashboard: card de leads quentes recentes (score ≥ 71 nos últimos 7 dias) com acesso rápido ao pipeline' },
      { type: 'new', text: 'Dashboard: mapa de calor geográfico de leads por estado brasileiro (grade SVG interativa do Brasil)' },
      { type: 'new', text: 'Templates de mensagem pré-definidos por segmento: contador, advogado, dentista e consultor' },
      { type: 'new', text: 'Sidebar: indicador de status WhatsApp em tempo real no menu Conexões (conectado, desconectado, aguardando QR)' },
      { type: 'new', text: 'Checklist de onboarding do usuário com 5 passos, salvo entre sessões e exibido uma única vez' },
    ],
  },
  {
    version: '1.4.0',
    date: '2026-05-26',
    highlight: 'Qualificação de leads por IA via WhatsApp',
    changes: [
      { type: 'new', text: 'IA analisa automaticamente a conversa no WhatsApp e classifica o lead como qualificado ou descartado com base no interesse demonstrado' },
      { type: 'new', text: 'Qualificação por IA disponível nos planos Pro e Business' },
      { type: 'new', text: 'A IA considera todo o histórico da conversa para uma classificação mais precisa' },
      { type: 'improvement', text: 'Mensagens recebidas mais de uma vez não disparam alertas ou automações duplicadas' },
      { type: 'improvement', text: 'Leads que optaram por não receber mensagens continuam com histórico de conversa preservado, mas sem receber novas automações' },
      { type: 'improvement', text: 'Respostas enviadas pela sua equipe também ficam salvas no histórico, dando mais contexto à IA' },
      { type: 'fix', text: 'Horário exibido na nota de qualificação estava em UTC — corrigido para horário de Brasília' },
      { type: 'fix', text: 'Melhorias de segurança e estabilidade internas' },
    ],
  },
  {
    version: '1.3.0',
    date: '2026-05-16',
    highlight: 'Landing page redesenhada + páginas legais',
    changes: [
      { type: 'new', text: 'Site completamente redesenhado com novas animações e visual mais moderno' },
      { type: 'new', text: 'Seção de novidades de marketing na página inicial' },
      { type: 'new', text: 'Tabela comparativa de planos na página de preços' },
      { type: 'new', text: 'Novas páginas: Ajuda, Termos de Uso, Privacidade, LGPD, Status, Sobre, Blog, Parceiros, Afiliados e Changelog' },
      { type: 'improvement', text: 'Busca de leads redesenhada com navegação em etapas mais clara' },
      { type: 'improvement', text: 'Rolagem suave ao clicar nos itens do menu do site' },
      { type: 'fix', text: 'Linhas da seção "Como funciona" estavam descalinhadas — corrigido' },
      { type: 'fix', text: 'Fundo branco aparecia atrás das animações — removido' },
    ],
  },
  {
    version: '1.2.0',
    date: '2026-05-10',
    highlight: 'Calendário de campanhas e melhorias de UX',
    changes: [
      { type: 'new', text: 'Calendário com visualização de todas as campanhas agendadas' },
      { type: 'new', text: 'Criação de campanhas em etapas guiadas (passo a passo)' },
      { type: 'improvement', text: 'Barra de uso de leads muda de cor conforme o consumo do mês' },
      { type: 'improvement', text: 'Dicas explicativas nos limites de cada plano' },
      { type: 'fix', text: 'Erro ao abrir o criador de campanhas em alguns navegadores — corrigido' },
      { type: 'fix', text: 'Status da campanha não atualizava após o disparo ser concluído' },
    ],
  },
  {
    version: '1.1.0',
    date: '2026-05-05',
    highlight: 'Integração WhatsApp e múltiplas conexões',
    changes: [
      { type: 'new', text: 'Conecte seu WhatsApp via QR Code diretamente na plataforma' },
      { type: 'new', text: 'Dispare campanhas via WhatsApp com mensagens personalizadas' },
      { type: 'new', text: 'Suporte a múltiplas conexões WhatsApp (planos Pro e Business)' },
      { type: 'improvement', text: 'Painel de Conexões com abas separadas para E-mail e WhatsApp' },
      { type: 'improvement', text: 'Status de cada conexão atualizado em tempo real' },
    ],
  },
  {
    version: '1.0.0',
    date: '2026-04-28',
    highlight: 'Lançamento inicial',
    changes: [
      { type: 'new', text: 'Captura de leads diretamente do Google Maps sem duplicatas' },
      { type: 'new', text: 'Disparo de campanhas de e-mail usando seu próprio servidor de envio' },
      { type: 'new', text: 'Dashboard com resumo de leads, campanhas e resultados' },
      { type: 'new', text: 'Cadastro e login com confirmação por e-mail' },
      { type: 'new', text: 'Dados de cada conta completamente isolados e seguros' },
      { type: 'new', text: 'Planos com assinatura mensal via cartão de crédito' },
      { type: 'new', text: 'Exportação de leads em planilha CSV' },
      { type: 'new', text: 'Suporte a múltiplos servidores de e-mail por conta' },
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
