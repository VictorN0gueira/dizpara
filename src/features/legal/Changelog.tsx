import { Tag, Sparkle, Bug, Lightning, Wrench } from '@phosphor-icons/react'
import PublicLayout from '@/shared/components/layout/PublicLayout'
import { useMeta } from '@/shared/hooks/useMeta'
import { formatReleaseDate, isReleasePublished } from './changelogDates'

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

// Release com data FUTURA fica oculta até a meia-noite de Brasília do dia dela (changelogDates.isReleasePublished): a v1.13.0 foi escrita antes
// e só aparece em 12/11/2026, quando o enriquecimento pelo site abre para os clientes (vigência dos novos Termos).
const releases: Release[] = [
  {
    version: '1.13.0',
    date: '2026-11-12',
    highlight: 'Contatos direto do site do lead',
    changes: [
      { type: 'new', text: 'Botão "Enriquecer pelo site" no detalhe do lead e na seleção em massa de Leads: o DizPara lê a página inicial do site público do negócio para achar e-mail, Instagram, Facebook, LinkedIn (página da empresa) e WhatsApp. Se a página inicial não trouxer um e-mail utilizável, lê também até 2 páginas de contato ou "sobre" do mesmo site. Antes de tudo consulta o robots.txt e não lê o que ele proíbe' },
      { type: 'new', text: 'Os leads captados pela busca no Google Maps (exceto os do Radar de Oportunidades) também são lidos automaticamente, usando a mesma cota' },
      { type: 'new', text: 'Cota mensal de leituras por plano: Básico 400, Starter 900, Pro 2.600 e Business 30.000. Se o endereço for inválido, não existir ou for de rede social ou marketplace, a vaga volta; se o robô chegou a pedir a página, ela fica gasta. A cota renova todo mês' },
      { type: 'new', text: 'Nova permissão por membro da equipe ("Enriquecer pelo site") para decidir quem pode usar o botão de enriquecimento (a leitura automática dos leads captados pela busca não depende dela)' },
      { type: 'new', text: 'Página pública dizpara.com/bot explica o robô (DizParaBot) e como o dono de um site pede para não ser lido' },
      { type: 'improvement', text: 'Termos de Uso, Política de Privacidade, LGPD e Ajuda atualizados para descrever a leitura de sites públicos' },
    ],
  },
  {
    version: '1.12.2',
    date: '2026-10-21',
    highlight: 'Servidor MCP: conecte sua IA direto',
    changes: [
      { type: 'new', text: 'Servidor MCP (Model Context Protocol) em mcp.dizpara.com: conecte Claude Code, Cursor, ChatGPT ou outro assistente de IA direto à sua conta. Ele lê e cria leads, dispara campanhas e muito mais, usando os mesmos escopos e a mesma cota da API' },
      { type: 'new', text: 'Nova aba MCP em API e Integrações: criar e revogar conexões, ligar e desligar o recurso para a organização' },
      { type: 'new', text: 'Disponível nos planos Starter, Pro e Business: 1 conexão no Starter, 3 no Pro e 10 no Business' },
    ],
  },
  {
    version: '1.12.1',
    date: '2026-10-17',
    highlight: 'Tour guiado e ajuda dentro do app',
    changes: [
      { type: 'new', text: 'Tour guiado no primeiro acesso de contas novas: mostra onde ficam o painel, os leads, a busca no Google Maps, o funil, as campanhas, as automações, as conexões e as configurações. Dá para pular a qualquer momento, e quem já usa a plataforma pode abrir o tour quando quiser pelo botão "Refazer o tour" da Central de Ajuda' },
      { type: 'new', text: 'Botão "?" no topo do app abre a Central de Ajuda' },
    ],
  },
  {
    version: '1.12.0',
    date: '2026-10-03',
    highlight: 'API pública e webhooks',
    changes: [
      { type: 'new', text: 'API REST pública (api.dizpara.com/v1) com token Bearer por usuário e escopos de acesso: ler e criar leads, buscar no Google Maps, disparar campanhas e gerir formulários, grupos e tags' },
      { type: 'new', text: 'Webhooks de saída assinados (HMAC) avisam o seu sistema quando um lead é criado ou atualizado, muda de etapa, responde no WhatsApp, quando uma campanha termina ou um formulário é enviado' },
      { type: 'new', text: 'Nova área "API e Integrações" no app: tokens, webhooks, histórico de entregas e referência interativa com exemplos cURL, Postman e N8N' },
      { type: 'improvement', text: 'Busca no Google Maps e disparo de campanha exigem o header Idempotency-Key: se a sua automação repetir a chamada depois de uma resposta de sucesso, a cota não é cobrada de novo' },
      { type: 'improvement', text: 'Lembretes por e-mail 7 e 1 dia antes da renovação automática da assinatura e avisos de cartão recusado, cancelamento agendado e reembolso' },
      { type: 'fix', text: 'O botão "Acessar portal" da Cobrança (Stripe) voltou a abrir o portal de gerenciamento da assinatura' },
    ],
  },
  {
    version: '1.11.0',
    date: '2026-09-23',
    highlight: 'API Oficial do WhatsApp (Meta Cloud API)',
    changes: [
      { type: 'new', text: 'Conecte um número verificado pela API Oficial do WhatsApp Business Platform (Meta Cloud API) direto na tela de Conexões, inclusive um número que já esteja ativo no WhatsApp Business App do seu celular, em modo coexistência, sem precisar desconectá-lo' },
      { type: 'new', text: 'Envie mensagens usando modelos (templates) pré-aprovados pela Meta. O modelo é necessário para iniciar conversa com quem ainda não te respondeu nas últimas 24 horas' },
      { type: 'new', text: 'Novo estúdio de templates para criar, enviar para aprovação e acompanhar o status de cada modelo de mensagem direto na plataforma' },
      { type: 'new', text: 'Custo real por mensagem enviada pelo canal oficial, detalhado por campanha, na própria tela de detalhe da campanha' },
      { type: 'improvement', text: 'Assistente de criação de campanha agora deixa escolher entre WhatsApp via QR Code ou API Oficial da Meta, com avisos claros sobre a diferença entre as duas conexões' },
      { type: 'improvement', text: 'Tela de Conexões diferencia visualmente conexões via QR Code e conexões oficiais, com aviso de compatibilidade e status do webhook de cada uma' },
      { type: 'improvement', text: 'Plano Starter passa a incluir a API Oficial do WhatsApp, com limites próprios de templates, conexões e automações' },
    ],
  },
  {
    version: '1.10.0',
    date: '2026-07-30',
    highlight: 'Exclusão de conta corrigida + reforço de LGPD e privacidade',
    changes: [
      { type: 'fix', text: 'Corrigido bug crítico que impedia "Excluir conta" de funcionar mesmo com a senha correta. A exclusão agora é confirmada de ponta a ponta' },
      { type: 'new', text: 'Nova página pública dizpara.com/meus-dados para exercer direitos LGPD (correção, oposição, revogação, eliminação) sem precisar de login' },
      { type: 'new', text: 'Link "Preferências de cookies" no rodapé, para revogar o consentimento de analytics mesmo sem estar logado' },
      { type: 'fix', text: 'Fotos de estabelecimentos capturadas do Google Maps deixaram de ser públicas e agora ficam em local privado, escopado por organização' },
      { type: 'improvement', text: 'Revisão de textos da plataforma e da landing page para remover números e alegações que não refletiam o comportamento real do produto' },
    ],
  },
  {
    version: '1.9.0',
    date: '2026-07-22',
    highlight: 'Disparo de campanhas para grupos de WhatsApp',
    changes: [
      { type: 'new', text: 'Envie campanhas de WhatsApp para grupos, além de contatos individuais: texto, imagem, vídeo ou documento' },
      { type: 'new', text: 'Nova tela "Grupos WhatsApp" para sincronizar os grupos da sua conexão e favoritar os que você mais usa' },
      { type: 'new', text: 'Ao criar uma campanha, escolha grupos de WhatsApp como destinatário. Dá para combinar com leads e listas na mesma campanha' },
      { type: 'improvement', text: 'Relatório da campanha mostra o nome do grupo e o desempenho do disparo, junto com os destinatários individuais' },
    ],
  },
  {
    version: '1.8.0',
    date: '2026-06-18',
    highlight: 'Melhorias visuais e de desempenho no site',
    changes: [
      { type: 'improvement', text: 'Os números das estatísticas agora animam contando até o valor final' },
      { type: 'fix', text: 'Fotos e logos nos depoimentos não carregavam em alguns casos. Corrigido' },
      { type: 'improvement', text: 'Site atualizado para ser encontrado mais facilmente no Google' },
      { type: 'improvement', text: 'Botão "Criar conta" simplificado em toda a plataforma' },
      { type: 'improvement', text: 'Correções gerais de visual e experiência na página inicial' },
    ],
  },
  {
    version: '1.7.0',
    date: '2026-06-09',
    highlight: 'Segurança e privacidade dos seus dados',
    changes: [
      { type: 'fix', text: 'Excluir conta agora exige confirmação de senha antes de executar, para evitar exclusões acidentais' },
      { type: 'fix', text: 'Cancelar assinatura agora exige uma confirmação adicional antes de prosseguir' },
      { type: 'fix', text: 'Ferramentas de exportação e exclusão de dados (LGPD) revisadas e corrigidas' },
      { type: 'improvement', text: 'Revisão de segurança antes do lançamento. Os dados de cada conta continuam isolados por organização' },
    ],
  },
  {
    version: '1.6.0',
    date: '2026-06-05',
    highlight: 'Primeiros passos guiados por segmento + Radar editável',
    changes: [
      { type: 'new', text: 'Ao entrar na plataforma pela primeira vez, você escolhe seu segmento de atuação entre 9 opções: contador, advogado, dentista, consultor, clínica, pet, academia, restaurante ou outros' },
      { type: 'new', text: 'O guia de primeiros passos sugere automaticamente templates de mensagem prontos para o seu segmento' },
      { type: 'new', text: 'Ao concluir os primeiros passos, a tela de criação de campanha abre automaticamente para você já começar a disparar' },
      { type: 'new', text: 'Radar de Oportunidades: monitores existentes agora podem ser editados, sem precisar deletar e recriar do zero' },
    ],
  },
  {
    version: '1.5.0',
    date: '2026-05-30',
    highlight: 'Automações inteligentes, dashboard completo e templates',
    changes: [
      { type: 'new', text: 'Campanhas travadas em "enviando" são detectadas automaticamente e retomadas sem precisar de nenhuma ação sua' },
      { type: 'new', text: 'Falhas pontuais no envio de mensagens são tentadas novamente de forma automática antes de serem marcadas como erro' },
      { type: 'new', text: 'Relatório semanal por e-mail com o resumo da semana: leads capturados, campanhas enviadas, taxa de abertura e leads qualificados pela IA' },
      { type: 'new', text: 'Dashboard: nova seção com os leads de maior interesse nos últimos 7 dias para você priorizar o follow-up' },
      { type: 'new', text: 'Dashboard: mapa do Brasil mostrando de quais estados vieram seus leads' },
      { type: 'new', text: 'Templates de mensagem prontos para usar por segmento: contador, advogado, dentista e consultor' },
      { type: 'new', text: 'Menu de Conexões: indicador de status do WhatsApp em tempo real: conectado, desconectado ou aguardando leitura do QR Code' },
      { type: 'new', text: 'Guia de primeiros passos com 5 etapas, exibido uma única vez ao entrar na plataforma pela primeira vez' },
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
      { type: 'fix', text: 'Horário exibido na nota de qualificação estava em UTC. Corrigido para horário de Brasília' },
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
      { type: 'fix', text: 'Linhas da seção "Como funciona" estavam descalinhadas. Corrigido' },
      { type: 'fix', text: 'Fundo branco aparecia atrás das animações. Removido' },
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
      { type: 'fix', text: 'Erro ao abrir o criador de campanhas em alguns navegadores. Corrigido' },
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
      { type: 'new', text: 'Dados de cada conta isolados por organização (Row Level Security no banco de dados)' },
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
  // Calculado a cada render: a release com data futura aparece sozinha no dia dela, sem deploy.
  const published = releases.filter((release) => isReleasePublished(release.date))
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
            {published.map((release, i) => (
              <div key={release.version} className="relative">
                {/* Timeline line */}
                {i < published.length - 1 && (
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
                        {formatReleaseDate(release.date)}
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
