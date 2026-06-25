import { Lock } from '@phosphor-icons/react'
import PublicLayout from '@/components/layout/PublicLayout'
import { useMeta } from '@/hooks/useMeta'

const sections = [
  {
    title: '1. Quem somos',
    body: `A VN One (CNPJ 62.924.262/0001-08), com sede em Recife/PE, é a operadora da plataforma DizPara e controladora dos dados pessoais processados através do serviço.

Encarregado de Dados (DPO): contato@vnone.com.br`,
  },
  {
    title: '2. Quais dados coletamos',
    body: `Dados que você nos fornece diretamente:
• Nome, e-mail e senha ao criar conta
• Dados da empresa (CNPJ, nome fantasia, segmento)
• Dados de faturamento (processados diretamente pelo Stripe — não armazenamos número do cartão)
• Configurações de SMTP (host, porta, usuário; senha criptografada com AES-256)
• Conteúdo de campanhas criadas

Dados coletados automaticamente:
• Endereço IP de acesso
• Tipo de navegador e sistema operacional
• Páginas visitadas e ações realizadas dentro da plataforma (logs de uso)
• Data e hora de acessos
• Rastreamento de e-mails enviados: e-mails de campanha contêm um pixel de rastreamento (imagem 1×1 invisível) para detectar abertura, e links rastreados para registrar cliques — permitindo medir o engajamento das campanhas. Você pode optar por não receber mais comunicações clicando em "Descadastrar-me" em qualquer e-mail recebido.

Dados de formulários públicos:
• Dados preenchidos em formulários criados por clientes da DizPara (nome, e-mail, telefone, etc.) são armazenados e disponibilizados ao responsável pelo formulário para fins de contato comercial, com base no consentimento dado no momento do preenchimento.

Dados de terceiros:
• Informações de empresas obtidas via Google Maps Places API (nome, telefone, e-mail, endereço, website, avaliação, Place ID)`,
  },
  {
    title: '3. Para que usamos seus dados',
    body: `• Prestação do serviço: criar e gerenciar sua conta, processar pagamentos, armazenar leads e campanhas
• Comunicações transacionais: confirmação de cadastro, faturas, alertas de limite de cota
• Segurança: detecção de fraudes, autenticação, auditoria de acesso
• Melhoria do produto: análise de uso agregada e anonimizada para priorizar funcionalidades
• Comunicações de marketing: apenas com consentimento explícito (você pode cancelar a qualquer momento)`,
  },
  {
    title: '4. Base legal para o tratamento (LGPD)',
    body: `• Execução de contrato (art. 7º, V): dados necessários para prestar o serviço contratado
• Legítimo interesse (art. 7º, IX): segurança da plataforma, prevenção a fraudes
• Consentimento (art. 7º, I): comunicações de marketing
• Cumprimento de obrigação legal (art. 7º, II): registros fiscais e contábeis`,
  },
  {
    title: '5. Com quem compartilhamos seus dados',
    body: `Seus dados são compartilhados somente com:
• Supabase Inc.: banco de dados e autenticação (servidores na região AWS sa-east-1, Brasil)
• Stripe Inc.: processamento de pagamentos (certificação PCI DSS nível 1)
• Google LLC: API de busca de leads (Places API) e métricas de uso do site (Google Analytics 4 — somente mediante seu consentimento no aviso de cookies; com IP anonimizado)
• Gateway de mensagens WhatsApp (somente dados necessários para disparo)
• Anthropic Inc. (EUA): geração de copy de campanhas com IA — apenas o briefing da campanha é enviado, sem dados de identificação pessoal de leads (nome, e-mail, CPF ou telefone). Certificação SOC 2 Type II.
• OpenAI LLC (EUA): qualificação automática de leads via WhatsApp — apenas histórico de conversa sanitizado, sem dados de identificação direta do lead. Certificação SOC 2 Type II.

Transferência internacional: Anthropic e OpenAI processam dados nos EUA com base em legítimo interesse (LGPD art. 7º, IX). Dados de identificação direta (nome, e-mail, CPF, telefone) nunca são transmitidos a modelos de IA.

Não vendemos, alugamos ou compartilhamos seus dados com anunciantes ou parceiros comerciais.`,
  },
  {
    title: '6. Cookies e tecnologias de rastreamento',
    body: `Cookies estritamente necessários: utilizados para manter sua sessão autenticada e o funcionamento da plataforma. São sempre ativos, pois sem eles o serviço não funciona.

Cookies de análise (Google Analytics 4): utilizados SOMENTE após o seu consentimento explícito no aviso de cookies exibido no primeiro acesso. Servem para entender de forma agregada como a plataforma é usada (páginas mais visitadas, fluxo de navegação) e priorizar melhorias. Configuramos o Google Analytics com anonimização de IP (anonymize_ip) e sem envio automático de dados sensíveis.

Você pode recusar os cookies de análise no próprio aviso (botão "Recusar") sem qualquer prejuízo ao uso da plataforma, e pode revogar o consentimento a qualquer momento limpando os cookies/armazenamento do navegador. Não utilizamos cookies de publicidade nem compartilhamos dados com redes de anúncios.`,
  },
  {
    title: '7. Segurança dos dados',
    body: `Adotamos as seguintes medidas de segurança:
• Criptografia TLS/HTTPS em todas as transmissões
• Senhas de usuário hasheadas com bcrypt (Supabase Auth)
• Senhas SMTP armazenadas com pgp_sym_encrypt (AES-256)
• Row Level Security (RLS) no banco de dados — cada organização acessa somente seus próprios dados
• Tokens JWT com expiração curta
• Logs de acesso auditáveis`,
  },
  {
    title: '8. Retenção de dados',
    body: `• Dados de conta: mantidos enquanto a conta estiver ativa
• Após cancelamento: dados retidos por 90 dias para possível reativação, depois excluídos permanentemente
• Logs de acesso: 12 meses
• Dados fiscais: 5 anos (obrigação legal)`,
  },
  {
    title: '9. Seus direitos',
    body: `Como titular de dados (LGPD, art. 18), você tem direito a:
• Confirmar se tratamos seus dados
• Acessar cópia dos seus dados
• Corrigir dados incompletos ou incorretos
• Solicitar anonimização, bloqueio ou eliminação de dados desnecessários
• Portabilidade dos dados (formato CSV/JSON)
• Revogar consentimento a qualquer momento
• Opor-se a tratamentos baseados em legítimo interesse

Para exercer seus direitos: contato@vnone.com.br — respondemos em até 15 dias úteis.`,
  },
  {
    title: '10. Alterações nesta política',
    body: `Podemos atualizar esta política periodicamente. Em caso de mudanças materiais, notificaremos por e-mail com 30 dias de antecedência. O uso continuado após a vigência constitui aceite.

Última atualização: 31 de maio de 2026.`,
  },
]

export default function PrivacidadePage() {
  useMeta({
    title: 'Política de Privacidade',
    description: 'Política de Privacidade do DizPara. Saiba como coletamos, usamos e protegemos suas informações pessoais.',
    canonical: 'https://dizpara.com/privacidade',
  })
  return (
    <PublicLayout>
      <section className="py-16 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="absolute inset-0 opacity-10 pointer-events-none" style={{
          backgroundImage: 'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }} />
        <div className="max-w-3xl mx-auto px-4 sm:px-6 relative z-10">
          <div className="flex items-center gap-4 mb-6">
            <div className="w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(9,192,224,0.15)', border: '1px solid rgba(9,192,224,0.3)' }}>
              <Lock size={24} weight="fill" className="text-cyan-400" />
            </div>
            <div>
              <p className="text-cyan-400 text-xs font-bold uppercase tracking-widest mb-1">Documento Legal</p>
              <h1 className="text-3xl font-extrabold text-white">Política de Privacidade</h1>
            </div>
          </div>
          <p className="text-white/60">Última atualização: 31 de maio de 2026</p>
        </div>
      </section>

      <section className="py-16 bg-background">
        <div className="max-w-3xl mx-auto px-4 sm:px-6">
          <div className="bg-blue-50 border border-blue-200 rounded-2xl p-5 mb-10">
            <p className="text-blue-800 text-sm">
              <strong>Compromisso com sua privacidade:</strong> Seus dados são usados exclusivamente para operar a plataforma. Nunca vendemos ou compartilhamos com anunciantes.
            </p>
          </div>

          <div className="space-y-10">
            {sections.map(s => (
              <div key={s.title}>
                <h2 className="text-xl font-bold text-foreground mb-4 pb-2 border-b border-border">{s.title}</h2>
                <div className="text-sm text-muted-foreground leading-relaxed whitespace-pre-line">{s.body}</div>
              </div>
            ))}
          </div>

          <div className="mt-16 p-6 rounded-2xl bg-muted/40 border border-border/60">
            <p className="text-sm text-muted-foreground">
              Contato do DPO (Encarregado de Dados):{' '}
              <a href="mailto:contato@vnone.com.br" className="font-semibold" style={{ color: '#0A0A93' }}>contato@vnone.com.br</a>
            </p>
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
