import { FileText } from '@phosphor-icons/react'
import PublicLayout from '@/shared/components/layout/PublicLayout'
import { useMeta } from '@/shared/hooks/useMeta'

const sections = [
  {
    title: '1. Aceitação dos Termos',
    body: `Ao criar uma conta ou acessar a plataforma DizPara, operada pela VN One (CNPJ 62.924.262/0001-08), doravante denominada "DizPara", você concorda com estes Termos de Uso. Se você representar uma empresa, declara ter poderes para aceitar estes termos em nome da organização.

Estes termos devem ser lidos em conjunto com nossa Política de Privacidade e com a Política de LGPD, que integram o presente instrumento por referência.`,
  },
  {
    title: '2. Descrição do Serviço',
    body: `O DizPara é uma plataforma SaaS (Software as a Service) de captura e disparo de leads que oferece:

• Coleta de dados de empresas via Google Maps Places API, incluindo nome, telefone, e-mail, endereço e avaliações;
• Disparo de campanhas por e-mail via servidor SMTP configurado pelo próprio usuário;
• Disparo de mensagens via WhatsApp — conexão não-oficial via QR code (Evolution API) ou conexão oficial via API Oficial do WhatsApp Business Platform (Meta Cloud API);
• Dashboard de acompanhamento de métricas de campanhas;
• Gestão multi-usuário com isolamento de dados por organização.

O serviço é fornecido em modelo de assinatura (mensal ou anual, à escolha do cliente), com planos Básico, Starter e Pro, além do plano Business (volume customizado, preço definido sob consulta comercial).`,
  },
  {
    title: '3. Cadastro e Conta',
    body: `Para utilizar o DizPara, você deve: (a) ter pelo menos 18 anos ou a maioridade legal aplicável; (b) fornecer informações verdadeiras e completas no cadastro; (c) manter suas credenciais de acesso em segurança; (d) notificar imediatamente o DizPara em caso de uso não autorizado da sua conta.

Cada conta está vinculada a uma única organização. Você é responsável por todas as ações realizadas através da sua conta.`,
  },
  {
    title: '4. Uso Aceitável',
    body: `Ao utilizar o DizPara, você concorda em NÃO:

• Enviar spam ou mensagens não solicitadas em volume que viole as políticas anti-spam (CAN-SPAM, LGPD, Marco Civil da Internet);
• Coletar dados de pessoas físicas sem base legal adequada prevista na LGPD;
• Usar a plataforma para phishing, golpes ou atividades fraudulentas;
• Tentar burlar limites de cotas ou planos;
• Revender ou sublicenciar o acesso à plataforma sem autorização prévia;
• Realizar engenharia reversa do software.

O DizPara pode suspender contas que violem estas diretrizes sem aviso prévio.`,
  },
  {
    title: '5. Riscos do WhatsApp e Isenção de Responsabilidade (Canal Não-Oficial e Canal Oficial)',
    body: `O envio de mensagens em massa via WhatsApp está sujeito às políticas de uso e aos algoritmos de detecção de spam da Meta/WhatsApp, que estão fora do controle do DizPara. Banimentos, suspensões temporárias ou restrições de número podem ocorrer mesmo quando as boas práticas da plataforma são seguidas integralmente.

O DizPara oferece mecanismos de mitigação de risco (aquecimento gradual de número, controle de velocidade de envio, limites diários, variação de conteúdo, pausas automáticas, entre outros) como cortesia técnica, mas NÃO GARANTE a ausência de banimento e NÃO SE RESPONSABILIZA por banimentos, suspensões, restrições ou qualquer penalidade aplicada pelo WhatsApp/Meta ao número do usuário, nem por perdas financeiras, comerciais ou de qualquer natureza decorrentes dessas ações.

O usuário é o único responsável pela decisão de uso do seu número de WhatsApp para disparo em massa, pelo conteúdo enviado e pelo volume de envio escolhido, e declara estar ciente do risco inerente a essa atividade.

O DizPara oferece, ainda, um "Modo Livre" opcional por número conectado, que desliga as proteções automáticas de ritmo, horário e volume descritas acima mediante aceite de termo específico, com data, hora e IP registrados como prova. Ativar o Modo Livre transfere integralmente ao usuário o risco de banimento que, nos demais perfis, é mitigado por essas proteções — a isenção desta seção 5 se aplica com ainda mais força nesse cenário, já que a própria cautela técnica foi desligada por escolha do usuário. O direito de descadastro do lead (opt-out) nunca é afetado pelo Modo Livre, em nenhuma hipótese.

Os riscos descritos acima (aquecimento, algoritmo de banimento, Modo Livre) dizem respeito especificamente ao canal WhatsApp não-oficial (conexão via QR code). Para quem conectar um número pela API Oficial do WhatsApp Business Platform (Meta Cloud API), aplicam-se regras próprias, também fora do controle do DizPara: o custo por mensagem enviada fora da janela de 24h de atendimento — ou de categoria Marketing, mesmo dentro da janela — é cobrado pela Meta diretamente ao cliente, à parte da mensalidade do DizPara; mensagens fora dessa janela de 24h exigem um modelo de mensagem (template) previamente aprovado pela Meta; a qualidade e o tier (limite de volume de envio) do número são avaliados pela própria Meta e podem ser reduzidos, suspensos ou banidos por ela a qualquer momento, independentemente de qualquer ação do DizPara; e a conta do WhatsApp Business Account (WABA) usada nessa conexão pertence ao cliente, não ao DizPara. As isenções de responsabilidade previstas nesta seção 5 se aplicam também ao canal oficial, no que for cabível.`,
  },
  {
    title: '6. Planos e Pagamento',
    body: `Os planos de assinatura são cobrados mensal ou anualmente (conforme o ciclo escolhido no ato da contratação) via cartão de crédito processado pelo Stripe. As cobranças são automáticas na data de renovação.

Ao cancelar, a primeira solicitação de cancelamento de cada organização gera reembolso proporcional aos dias e à cota do plano ainda não utilizados, respeitada uma carência mínima de 2 dias após o início do ciclo vigente — o cancelamento é imediato e a conta cai para o plano Básico na hora. Solicitações de cancelamento subsequentes da mesma organização são agendadas para o fim do período já pago, sem reembolso, mantendo o acesso ao plano atual até lá. O downgrade de plano entra em vigor no próximo ciclo. O upgrade é imediato com ajuste proporcional (pro-rata).

Os preços podem ser alterados com aviso de 30 dias. O uso continuado após a vigência do reajuste implica aceitação.`,
  },
  {
    title: '7. Propriedade Intelectual',
    body: `O DizPara e todos os seus elementos (código-fonte, design, marca, documentação) são propriedade exclusiva da VN One. A assinatura concede uma licença limitada, não exclusiva e intransferível para usar a plataforma.

Seus dados (leads capturados, conteúdo de campanhas, configurações) permanecem de sua propriedade. Exporte o que precisar (Configurações → Exportar meus dados) ANTES de excluir sua conta: a exclusão é imediata e definitiva (ver seção 10), sem prazo posterior para recuperação.`,
  },
  {
    title: '8. Limitação de Responsabilidade',
    body: `O DizPara não se responsabiliza por: (a) resultados de vendas ou conversões geradas via campanhas; (b) suspensão de números WhatsApp por violação das políticas do Meta — ver seção 5 acima para o tratamento específico deste risco; (c) bloqueios de e-mail por provedores receptores (spam filters); (d) precisão ou completude dos dados fornecidos pelo Google Maps — em especial, o Google Maps pode continuar listando estabelecimentos que já fecharam ou mudaram de endereço/telefone, e o DizPara reflete a informação como recebida do Google, sem verificação própria de que o negócio ainda está em atividade.

A responsabilidade máxima do DizPara está limitada ao valor pago nos últimos 3 meses de assinatura.`,
  },
  {
    title: '9. Privacidade e LGPD',
    body: `O tratamento de dados pessoais pelo DizPara segue nossa Política de Privacidade e as disposições da Lei nº 13.709/2018 (LGPD). Dados de leads capturados ficam armazenados em servidor próprio (self-hosted, contratado no Brasil) e nunca são compartilhados com terceiros para fins comerciais — apenas com os subprocessadores necessários para operar o serviço, listados na Política de Privacidade.

Para os dados dos leads que você captura e contata, você é o controlador dos dados (LGPD) e a VN One atua como operadora, tratando-os apenas por sua instrução. Consulte nossa Política de LGPD para detalhes sobre seus direitos como titular de dados.`,
  },
  {
    title: '10. Rescisão',
    body: `Cancelar a assinatura (painel de Faturamento) e excluir a conta são coisas diferentes: cancelar interrompe a cobrança e mantém seus dados. Na primeira solicitação de cancelamento, a conta é rebaixada ao plano Básico imediatamente, com reembolso proporcional (ver seção 6); em solicitações subsequentes, o acesso ao plano pago permanece ativo até o fim do período já pago, sem reembolso (ver seção 8 da Política de Privacidade para o tratamento dos dados nesse período).

Já a opção "Excluir conta" (Configurações) apaga a organização e todos os dados vinculados de forma IMEDIATA e DEFINITIVA, sem período de carência e sem backup para recuperação posterior — não há como desfazer essa ação depois de confirmada. O DizPara também pode encerrar contas que violem estes termos, com ou sem aviso prévio.`,
  },
  {
    title: '11. Disposições Gerais',
    body: `Estes termos são regidos pela legislação brasileira. O foro eleito para dirimir eventuais conflitos é o da Comarca de Recife/PE, com renúncia a qualquer outro.

Caso alguma disposição destes termos seja considerada inválida ou inexequível, as demais permanecem em plena vigência.

Última atualização: 23 de setembro de 2026.`,
  },
]

export default function TermosPage() {
  useMeta({
    title: 'Termos de Uso',
    description: 'Leia os Termos de Uso do DizPara. Entenda seus direitos e responsabilidades ao usar nossa plataforma de prospecção B2B.',
    canonical: 'https://dizpara.com/termos',
  })
  return (
    <PublicLayout>
      {/* Header */}
      <section className="py-16 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="absolute inset-0 opacity-10 pointer-events-none" style={{
          backgroundImage: 'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }} />
        <div className="max-w-3xl mx-auto px-4 sm:px-6 relative z-10">
          <div className="flex items-center gap-4 mb-6">
            <div className="w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(9,192,224,0.15)', border: '1px solid rgba(9,192,224,0.3)' }}>
              <FileText size={24} weight="fill" className="text-cyan-400" />
            </div>
            <div>
              <p className="text-cyan-400 text-xs font-bold uppercase tracking-widest mb-1">Documento Legal</p>
              <h1 className="text-3xl font-extrabold text-white">Termos de Uso</h1>
            </div>
          </div>
          <p className="text-white/60">Última atualização: 23 de setembro de 2026</p>
        </div>
      </section>

      {/* Content */}
      <section className="py-16 bg-background">
        <div className="max-w-3xl mx-auto px-4 sm:px-6">
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 mb-10">
            <p className="text-amber-800 text-sm">
              <strong>Resumo rápido:</strong> O DizPara é uma ferramenta de prospecção. Você é responsável pelo conteúdo das campanhas que dispara e pelo cumprimento das leis anti-spam e da LGPD. Não é permitido usar a plataforma para fins ilícitos. Disparos em massa via WhatsApp podem resultar em banimento do número pela Meta — o DizPara oferece proteções de mitigação, mas não garante nem se responsabiliza por banimentos (seção 5).
            </p>
          </div>

          <div className="space-y-10">
            {sections.map(s => (
              <div key={s.title} className="scroll-mt-20">
                <h2 className="text-xl font-bold text-foreground mb-4 pb-2 border-b border-border">{s.title}</h2>
                <div className="text-sm text-muted-foreground leading-relaxed whitespace-pre-line">{s.body}</div>
              </div>
            ))}
          </div>

          <div className="mt-16 p-6 rounded-2xl bg-muted/40 border border-border/60">
            <p className="text-sm text-muted-foreground">
              Dúvidas sobre estes termos? Entre em contato:{' '}
              <a href="mailto:contato@vnone.com.br" className="font-semibold" style={{ color: '#0A0A93' }}>contato@vnone.com.br</a>
            </p>
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
