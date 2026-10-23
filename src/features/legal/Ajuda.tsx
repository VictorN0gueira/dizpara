import { useState, useMemo, useRef, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  MagnifyingGlass, ChatCircleDots, Envelope, WhatsappLogo,
  House, Users, Kanban, Megaphone, Robot, Folders, Broadcast,
  ClipboardText, CalendarBlank, PlugsConnected, CreditCard, Gear, Code,
  CaretRight, CaretDown, ArrowLeft, List, X,
  CheckCircle, Star, ArrowRight,
} from '@phosphor-icons/react'
import PublicLayout from '@/shared/components/layout/PublicLayout'
import { useAuth } from '@/app/providers/AuthContext'
import { useMeta } from '@/shared/hooks/useMeta'
import { formatTermsDate, TERMS_RELEASE } from '@/shared/lib/termsVersion'
import { Screenshot, Callout, Steps, H2, H3, P } from '@/shared/ui/content'
import { Button } from '@/shared/ui/button'

/* ─── content ──────────────────────────────────────────────────────────── */

type Article = { id: string; title: string; keywords: string[]; body: React.ReactNode }
type Section = { id: string; label: string; icon: React.ElementType; articles: Article[] }

const SECTIONS: Section[] = [
  {
    id: 'primeiros-passos',
    label: 'Primeiros Passos',
    icon: House,
    articles: [
      {
        id: 'criando-conta',
        title: 'Criando sua conta',
        keywords: ['conta', 'cadastro', 'registro', 'começar', 'login', 'auth'],
        body: (
          <>
            <P>Criar sua conta no DizPara é rápido. Para usar a plataforma, você escolhe um plano na primeira entrada. Não há período de teste gratuito.</P>

            <Screenshot src="/help/00-login.png" alt="Tela de login e cadastro do DizPara" caption="Tela de autenticação: use 'Criar conta' para se registrar" />

            <H2>Como criar sua conta</H2>
            <Steps items={[
              'Acesse dizpara.com e clique em "Criar conta" ou vá direto para dizpara.com/auth.',
              'Clique na aba "Criar conta" e preencha seu nome, e-mail e senha (mínimo 8 caracteres).',
              'Confirme o e-mail clicando no link que enviamos para a sua caixa de entrada.',
              'Depois da confirmação, você vai para a tela de escolha de plano.',
              'Escolha o plano que serve para você e finalize o pagamento.',
              'Pronto. Agora você pode acessar o painel e começar a capturar leads.',
            ]} />

            <Callout type="tip">
              Se o e-mail de confirmação não chegar em até 5 minutos, olhe a pasta de spam. Se ainda não chegou, vá até a tela de login e clique em "Reenviar e-mail de confirmação".
            </Callout>

            <H2>Primeiro acesso</H2>
            <P>No primeiro acesso, o DizPara mostra um guia de boas-vindas com as etapas principais: conectar seu e-mail SMTP, adicionar uma instância WhatsApp e fazer sua primeira busca de leads. Você pode seguir o guia ou explorar o painel por conta própria.</P>
          </>
        ),
      },
      {
        id: 'visao-geral',
        title: 'Visão geral da plataforma',
        keywords: ['visão geral', 'plataforma', 'menu', 'navegação', 'funcionalidades'],
        body: (
          <>
            <P>O DizPara é uma plataforma de prospecção B2B que reúne captura de leads, disparo de campanhas por e-mail e WhatsApp, automações e pipeline de vendas em um único lugar.</P>

            <H2>Módulos disponíveis</H2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 my-4">
              {[
                { icon: '📊', name: 'Dashboard', desc: 'Visão geral de desempenho e KPIs' },
                { icon: '👥', name: 'Leads', desc: 'Base de contatos capturados e importados' },
                { icon: '📋', name: 'Pipeline', desc: 'Kanban para gestão do funil de vendas' },
                { icon: '📢', name: 'Campanhas', desc: 'Disparos em massa por e-mail e WhatsApp' },
                { icon: '🤖', name: 'Automações', desc: 'Gatilhos automáticos por evento' },
                { icon: '📁', name: 'Grupos', desc: 'Organização manual de leads' },
                { icon: '✅', name: 'Smart Lists', desc: 'Listas dinâmicas com filtros automáticos' },
                { icon: '📝', name: 'Formulários', desc: 'Formulários de captura para seu site' },
                { icon: '📅', name: 'Calendário', desc: 'Visão mensal das suas campanhas agendadas' },
                { icon: '🔌', name: 'Conexões', desc: 'Integrações com e-mail SMTP e WhatsApp' },
                { icon: '💳', name: 'Faturamento', desc: 'Planos, assinatura e histórico de cobranças' },
                { icon: '⚙️', name: 'Configurações', desc: 'Perfil, equipe e preferências da conta' },
              ].map(m => (
                <div key={m.name} className="flex gap-3 p-3 rounded-xl bg-muted/30 border border-border/40">
                  <span className="text-2xl">{m.icon}</span>
                  <div>
                    <p className="text-sm font-semibold text-foreground">{m.name}</p>
                    <p className="text-xs text-muted-foreground">{m.desc}</p>
                  </div>
                </div>
              ))}
            </div>

            <Callout type="info">
              Você acessa todas as funcionalidades pelo menu lateral à esquerda. Em dispositivos móveis, toque no ícone de hambúrguer no canto superior esquerdo para abrir o menu.
            </Callout>
          </>
        ),
      },
      {
        id: 'tour-guiado',
        title: 'Tour guiado pela plataforma',
        keywords: ['tour', 'tour guiado', 'guia', 'tutorial', 'primeiro acesso', 'refazer o tour', 'onboarding'],
        body: (
          <>
            <P>O tour guiado é um passeio rápido pelo app: a tela escurece e o DizPara aponta, um de cada vez, os menus principais (painel, leads, busca no Google Maps, funil, campanhas, automações, conexões e configurações), com uma explicação curta de cada um.</P>
            <P>Numa conta nova, o tour abre sozinho no primeiro acesso, depois que o plano estiver ativo e os termos de uso forem aceitos. Ele mostra só os menus que o seu usuário pode acessar.</P>

            <H2>Pular ou refazer</H2>
            <P>Use "Próximo" e "Voltar" para andar entre os passos. Para sair a qualquer momento, clique em "Pular tour" ou aperte Esc. Depois que você pula ou conclui, o tour não abre mais sozinho.</P>

            <Callout type="tip">
              Quer ver de novo? Com a sua conta conectada, abra a Central de Ajuda (botão "?" no topo do app) e clique em "Refazer o tour".
            </Callout>
          </>
        ),
      },
      {
        id: 'planos',
        title: 'Planos e limites',
        keywords: ['planos', 'limites', 'preço', 'assinatura', 'starter', 'pro', 'upgrade'],
        body: (
          <>
            <P>Os planos do DizPara são mensais ou anuais e variam na cota de leads e no acesso aos canais de disparo. Você pode fazer upgrade ou downgrade a qualquer momento.</P>

            <H2>Comparativo de planos</H2>
            <div className="overflow-x-auto my-4">
              <table className="w-full text-sm border border-border/60 rounded-xl overflow-hidden">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold text-foreground">Recurso</th>
                    <th className="text-center px-4 py-3 font-semibold text-foreground">Básico</th>
                    <th className="text-center px-4 py-3 font-semibold text-foreground">Starter</th>
                    <th className="text-center px-4 py-3 font-semibold text-foreground">Pro</th>
                    <th className="text-center px-4 py-3 font-semibold text-foreground">Business</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/40">
                  {[
                    ['Leads/mês', '200', '450', '1.300', 'Customizado'],
                    ['Campanhas de e-mail', 'Ilimitadas', 'Ilimitadas', 'Ilimitadas', 'Ilimitadas'],
                    ['Campanhas de WhatsApp/mês', '—', '50', '150', '250'],
                    ['Campanhas para grupos de WhatsApp', '—', '✓', '✓', '✓'],
                    ['Instâncias WhatsApp', '—', '2', '5', '5'],
                    ['Qualificação com IA', '—', '✓', '✓', '✓'],
                    ['Agendamento de campanhas', '—', '✓', '✓', '✓'],
                    ['Gerar mensagens com IA', '—', '✓', '✓', '✓'],
                    ['Membros da equipe', '1', '3', '10', 'Ilimitados'],
                    ['Pipeline Kanban', '✓', '✓', '✓', '✓'],
                    ['Fluxos PLUS (automações)', '1', '5', '10', '25'],
                    ['Formulários', '1', '5', '25', 'Ilimitados'],
                  ].map(([feat, b, s, p, biz]) => (
                    <tr key={feat} className="hover:bg-muted/20">
                      <td className="px-4 py-3 text-foreground">{feat}</td>
                      <td className="px-4 py-3 text-center text-muted-foreground">{b}</td>
                      <td className="px-4 py-3 text-center text-muted-foreground">{s}</td>
                      <td className="px-4 py-3 text-center text-muted-foreground">{p}</td>
                      <td className="px-4 py-3 text-center text-muted-foreground">{biz}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <Callout type="tip">
              A cota de leads renova a cada 30 dias enquanto a assinatura está em dia, e também assim que um pagamento em atraso é confirmado (se o pagamento falhar, a cota não renova até a regularização). Os leads que você já capturou não somem: a cota limita só a busca de novos. A cota de campanhas de WhatsApp funciona do mesmo jeito: renova a cada 30 dias e conta 1 por campanha disparada, qualquer que seja o número de destinatários dela.
            </Callout>
          </>
        ),
      },
    ],
  },

  {
    id: 'dashboard',
    label: 'Dashboard',
    icon: House,
    articles: [
      {
        id: 'dashboard-visao',
        title: 'Visão geral do Dashboard',
        keywords: ['dashboard', 'métricas', 'kpi', 'estatísticas', 'resumo'],
        body: (
          <>
            <P>O Dashboard é a tela inicial do DizPara e mostra um resumo do desempenho da sua conta: leads capturados, campanhas enviadas, taxa de entrega e atividade recente.</P>

            <Screenshot src="/help/01-dashboard.png" alt="Dashboard principal do DizPara" caption="Dashboard: visão geral de métricas e atividade recente" />

            <H2>O que você encontra no Dashboard</H2>

            <H3>Cards de métricas</H3>
            <P>Na parte superior ficam os KPIs principais: total de leads na base, cota de leads consumida no mês, campanhas ativas e taxa de entrega das últimas campanhas.</P>

            <H3>Atividade recente</H3>
            <P>A lista de atividade mostra as últimas ações da conta: leads capturados, campanhas disparadas, automações executadas e conexões adicionadas. Cada item tem data e horário preciso.</P>

            <H3>Uso da cota</H3>
            <P>A barra de progresso mostra quantos leads você já capturou em relação ao limite do seu plano. Quando você atinge o limite, o botão de busca fica bloqueado até o próximo ciclo mensal.</P>

            <Callout type="tip">
              Clique em qualquer métrica do Dashboard para ir direto ao módulo correspondente e ver os detalhes completos.
            </Callout>
          </>
        ),
      },
    ],
  },

  {
    id: 'leads',
    label: 'Leads',
    icon: Users,
    articles: [
      {
        id: 'leads-visao',
        title: 'Gerenciando sua base de leads',
        keywords: ['leads', 'contatos', 'base', 'lista', 'filtro', 'busca'],
        body: (
          <>
            <P>Na página de Leads ficam todos os contatos capturados via Google Maps, formulários ou importação manual. Você pode filtrar, segmentar e organizar como precisar.</P>

            <Screenshot src="/help/02-leads.png" alt="Página de leads do DizPara" caption="Lista de leads com filtros, tags e ações em lote" />

            <H2>Navegando na lista de leads</H2>
            <P>A lista mostra nome da empresa, nicho, cidade, e-mail, telefone, site e data de captura. Você pode:</P>
            <ul className="space-y-2 my-3 text-sm text-muted-foreground list-disc list-inside">
              <li>Filtrar por status (Novo, Em contato, Qualificado, Vendido)</li>
              <li>Filtrar por canal preferido (e-mail, WhatsApp)</li>
              <li>Buscar por nome, nicho, cidade ou tag</li>
              <li>Ordenar por data, nome ou avaliação</li>
              <li>Marcar leads como favoritos (⭐)</li>
              <li>Selecionar múltiplos para ações em lote</li>
            </ul>

            <H2>Detalhes de um lead</H2>
            <P>Clique em qualquer lead para abrir o painel lateral com informações completas: dados do Google Maps, histórico de campanhas recebidas, notas e status no pipeline.</P>

            <Callout type="info">
              O DizPara identifica cada lead pelo Place ID do Google Maps, para evitar duplicatas. Dois usuários da mesma organização nunca veem o mesmo lead duplicado.
            </Callout>
          </>
        ),
      },
      {
        id: 'buscar-leads',
        title: 'Buscando leads no Google Maps',
        keywords: ['buscar', 'google maps', 'capturar', 'nicho', 'cidade', 'pesquisa'],
        body: (
          <>
            <P>A busca de leads usa a API do Google Maps para encontrar empresas por categoria e localidade. Em segundos você obtém nome, e-mail, telefone, site e avaliação dos estabelecimentos.</P>

            <Screenshot src="/help/02b-leads-buscar-modal.png" alt="Modal de busca de leads" caption="Modal 'Buscar Leads': preencha o nicho e a cidade para iniciar a captura" />

            <H2>Como fazer uma busca</H2>
            <Steps items={[
              'Na página de Leads, clique no botão "Buscar Leads" (ícone de lupa) no canto superior direito.',
              'No campo "Nicho/Categoria", escreva o tipo de negócio que deseja encontrar (ex: "clínica odontológica", "academia de ginástica", "restaurante japonês").',
              'No campo "Cidade/Região", informe a cidade ou bairro (ex: "Recife PE", "Vila Madalena São Paulo").',
              'Defina a quantidade máxima de leads que deseja capturar (padrão: 50, máximo varia pelo plano).',
              'Clique em "Buscar". O processo leva de 10 a 60 segundos dependendo do volume.',
              'Os leads são adicionados automaticamente à sua base. Leads já existentes são ignorados.',
            ]} />

            <H2>Histórico de buscas</H2>
            <P>Abaixo do formulário há um painel "Buscas Recentes" com suas últimas pesquisas. Clique em qualquer entrada para preencher todos os campos automaticamente. Isso ajuda quando você quer repetir uma busca mudando só um elemento.</P>

            <Callout type="tip">
              Use termos em português e inclua a UF na cidade para resultados mais precisos: "fisioterapia" + "Fortaleza CE" funciona melhor do que "physiotherapy" + "Fortaleza".
            </Callout>

            <Callout type="warning">
              Cada busca consome parte da sua cota mensal de leads. A cota que aparece no Dashboard é atualizada em tempo real.
            </Callout>

            <Callout type="warning">
              Os dados vêm direto do Google Maps e refletem o que o Google tem cadastrado. O DizPara não verifica se o estabelecimento ainda está em atividade. Às vezes o Google mantém na base um negócio que já fechou ou mudou de endereço/telefone; se isso acontecer com algum lead, exclua-o da sua base.
            </Callout>
          </>
        ),
      },
      {
        id: 'enriquecer-site',
        title: 'Enriquecendo leads pelo site',
        keywords: ['enriquecer', 'site', 'e-mail', 'email', 'instagram', 'facebook', 'linkedin', 'whatsapp', 'robô', 'robo', 'dizparabot', 'robots.txt', 'cota'],
        body: (
          <>
            <P>O Google Maps nem sempre traz o e-mail da empresa. O enriquecimento pelo site resolve parte disso: um robô do DizPara (o DizParaBot) lê o site público do próprio lead e procura o e-mail de contato, os perfis da empresa no Instagram, no Facebook e no LinkedIn e o link de WhatsApp.</P>

            <Callout type="info">
              Este recurso é liberado para os clientes a partir de {formatTermsDate(TERMS_RELEASE.effectiveAt)}, junto com a atualização da Política de Privacidade e dos Termos de Uso. Até lá, o botão "Enriquecer pelo site" não aparece.
            </Callout>

            <H2>Como pedir</H2>
            <Steps items={[
              'Para um lead: abra o lead e, no bloco "Contato", clique em "Enriquecer pelo site".',
              'Para vários: na página de Leads, selecione os leads e clique em "Enriquecer pelo site" na barra de ações em lote (acima de 10 leads, o DizPara pede a sua confirmação antes, porque cada lead gasta cota).',
              'Aguarde alguns minutos (mais, se forem muitos leads). O que o robô achar aparece no próprio lead, e o e-mail ganha o selo "E-mail encontrado no site do lead".',
            ]} />
            <P>Os leads que você capta pela busca (exceto os do Radar de Oportunidades) também entram na fila sozinhos, sem você precisar pedir.</P>

            <H2>O que o robô lê</H2>
            <ul className="space-y-2 my-3 text-sm text-muted-foreground list-disc list-inside">
              <li>O arquivo robots.txt do site: se ele proíbe o DizParaBot (ou robôs em geral) de ler a página inicial, o robô não lê nada.</li>
              <li>A página inicial e, só se ela não tiver um e-mail utilizável, até duas páginas de contato ou "sobre" do mesmo site.</li>
              <li>Nada é guardado além do que ele encontra: o conteúdo das páginas não é salvo.</li>
            </ul>

            <H2>O que ele grava, e o que ele ignora</H2>
            <ul className="space-y-2 my-3 text-sm text-muted-foreground list-disc list-inside">
              <li>O e-mail só entra se o lead ainda não tinha um, e só se for do próprio domínio do site (ou um webmail indicado por um link "mailto:"). Nunca sobrescreve um e-mail que já estava lá.</li>
              <li>Caixas de privacidade, jurídico, RH e caixas automáticas são descartadas, mesmo que sejam o único e-mail da página.</li>
              <li>Um contato que já existe em outro lead da sua organização não é gravado de novo (costuma ser contato de plataforma ou de agência).</li>
              <li>O LinkedIn só é gravado quando é página de empresa, nunca perfil de pessoa.</li>
              <li>Não são lidos: leads descadastrados, em pausa ou descartados; sites de redes sociais e páginas dentro das plataformas de marketplace e delivery que conhecemos; e sites cujo dono pediu para não ser lido.</li>
            </ul>

            <H2>Cota e limites</H2>
            <P>Cada lead que entra na fila gasta 1 da sua cota mensal de enriquecimento, que renova no início de cada mês: Básico 400, Starter 900, Pro 2.600 e Business 30.000. A leitura automática dos leads captados pela busca usa a mesma cota. Se o robô nem chega a acessar o site (endereço inválido, por exemplo), a vaga é devolvida.</P>
            <P>O mesmo lead só pode ser lido de novo depois de 24 horas, e cada pessoa pode fazer até 10 pedidos por minuto (a organização, até 30).</P>

            <Callout type="warning">
              O e-mail vem do site da empresa e pode ser genérico, desatualizado ou de um terceiro. Confira antes de uma campanha grande e respeite sempre os pedidos de descadastro. Quem pode usar o botão depende das permissões de cada membro, em Configurações ("Enriquecer pelo site").
            </Callout>

            <Callout type="tip">
              Você é dono de um site e não quer ser lido pelo DizParaBot? Veja <a href="/bot" className="underline">dizpara.com/bot</a>.
            </Callout>
          </>
        ),
      },
      {
        id: 'qualificacao-ia',
        title: 'Qualificação com Inteligência Artificial',
        keywords: ['ia', 'qualificação', 'ai qualify', 'score', 'classificar'],
        body: (
          <>
            <P>O DizPara calcula automaticamente um score de qualidade para cada lead, com base em sinais objetivos do perfil da empresa. Esse score não é gerado por IA nem por modelo de linguagem: é uma pontuação por regras, recalculada sozinha sempre que o lead é criado ou atualizado. Com ele, fica mais fácil priorizar os melhores contatos.</P>

            <H2>Como funciona</H2>
            <P>O cálculo soma e subtrai pontos com base em:</P>
            <ul className="space-y-1 my-3 text-sm text-muted-foreground list-disc list-inside">
              <li>Avaliação média no Google (de 1 a 5 estrelas)</li>
              <li>Presença de e-mail, telefone, site e foto do estabelecimento</li>
              <li>Endereço completo (rua, cidade e estado)</li>
              <li>Correspondência com palavras-chave de categoria e tags de prioridade configuradas na sua conta</li>
              <li>Penalidades para nome genérico ou ausência total de contato</li>
            </ul>

            <H2>Resultado da qualificação</H2>
            <P>O score vai de 0 a 100 e tem uma classificação: Hot (71 a 100), Warm (41 a 70) ou Cold (0 a 40). Leads Hot têm maior probabilidade de conversão e são destacados na lista.</P>

            <Callout type="info">
              O score é recalculado automaticamente e não consome nenhuma cota. A cota semanal de IA vale para outros recursos (qualificação automática de respostas, transcrição de áudio, geração de mensagens).
            </Callout>
          </>
        ),
      },
      {
        id: 'importar-leads',
        title: 'Importando leads via CSV',
        keywords: ['importar', 'csv', 'upload', 'planilha', 'excel'],
        body: (
          <>
            <P>Além do Google Maps, você pode importar leads existentes a partir de um arquivo CSV. Serve para trazer contatos de outra plataforma ou de uma lista própria.</P>

            <H2>Formato do CSV</H2>
            <P>O arquivo deve ter as seguintes colunas (em qualquer ordem):</P>
            <div className="bg-muted/40 rounded-xl p-4 my-3 font-mono text-xs overflow-x-auto">
              name,email,phone,website,address,city,state,category,rating
            </div>
            <P>Somente <strong>name</strong> é obrigatório. Os demais campos são opcionais, mas deixam o perfil do lead mais completo.</P>

            <H2>Como importar</H2>
            <Steps items={[
              'Na página de Leads, clique no menu de opções (⋮) e selecione "Importar CSV".',
              'Faça o upload do arquivo. O sistema valida o formato antes de importar.',
              'Confirme o mapeamento de colunas (o sistema sugere automaticamente).',
              'Clique em "Importar". Os leads são adicionados à sua base imediatamente.',
            ]} />

            <Callout type="warning">
              Leads importados via CSV consomem sua cota mensal da mesma forma que os capturados pelo Google Maps. Planeje com antecedência.
            </Callout>
          </>
        ),
      },
    ],
  },

  {
    id: 'radar',
    label: 'Radar de Oportunidades',
    icon: Broadcast,
    articles: [
      {
        id: 'radar-visao',
        title: 'O que é o Radar de Oportunidades',
        keywords: ['radar', 'oportunidades', 'monitor', 'automático', 'leads novos', 'captação'],
        body: (
          <>
            <P>Em vez de você buscar leads manualmente, o Radar de Oportunidades <strong>varre o Google Maps automaticamente</strong> e traz até você os negócios novos do seu nicho. É só revisar e aceitar.</P>

            <Screenshot src="/help/13-radar.png" alt="Tela do Radar de Oportunidades" caption="Radar: seus monitores no topo e a Caixa de Oportunidades com os negócios encontrados" />

            <H2>Como funciona</H2>
            <Steps items={[
              'Você cria um "monitor": um nicho + uma cidade (ex.: "restaurante" em "Recife PE").',
              'O DizPara varre o Google Maps automaticamente na frequência que você escolher (diária, semanal ou quinzenal), sempre de manhã (8h).',
              'Os negócios NOVOS encontrados entram na Caixa de Oportunidades, sem repetir nada que você já tem na base.',
              'Você recebe uma notificação e revisa cada oportunidade: Aceitar (vira um lead na sua base) ou Recusar (arquiva).',
            ]} />

            <Callout type="tip">
              Cada oportunidade vem classificada por "temperatura" (🔥 Quente, 🌤️ Morno ou ❄️ Frio), com base na avaliação do Google e na completude do contato. Assim você prioriza quem abordar primeiro.
            </Callout>

            <Callout type="info">
              O Radar usa a sua cota mensal de leads: os negócios encontrados já entram contados na cota. Por isso você revisa e decide quais valem a pena trabalhar. Os leads recusados são apenas arquivados.
            </Callout>

            <Callout type="warning">
              As oportunidades vêm direto do que o Google Maps tem cadastrado. O DizPara não confirma se o estabelecimento ainda está em atividade. Ocasionalmente o Google mantém na base um negócio que já fechou; se acontecer, recuse a oportunidade ou exclua o lead depois de aceito.
            </Callout>
          </>
        ),
      },
      {
        id: 'radar-monitor',
        title: 'Criando um monitor',
        keywords: ['criar monitor', 'monitor', 'nicho', 'frequência', 'diária', 'semanal', 'quinzenal'],
        body: (
          <>
            <P>O monitor é a "busca salva" que o Radar executa sozinho de tempos em tempos. Você define o que procurar uma vez e o sistema faz o resto.</P>

            <Screenshot src="/help/13b-radar-modal.png" alt="Modal de criação de monitor do Radar" caption="Criação do monitor: nicho, cidade, frequência e limite de leads por varredura" />

            <H2>Passo a passo</H2>
            <Steps items={[
              'Na página Radar, clique em "Novo monitor".',
              'Informe o nicho/categoria (ex.: "clínica odontológica") e a cidade/região (ex.: "São Paulo SP").',
              'Escolha a frequência da varredura: Diária (todo dia), Semanal (a cada 7 dias) ou Quinzenal (a cada 15 dias), sempre às 8h da manhã.',
              'Defina o máximo de leads por varredura (controla quanto da sua cota cada rodada pode consumir).',
              'Clique em "Criar monitor". Pronto, o Radar passa a trabalhar sozinho.',
            ]} />

            <H2>Limite de monitores por plano</H2>
            <P>A quantidade de monitores ativos depende do seu plano: Básico (1), Starter (3), Pro (10) e Business (ilimitado). Você pode pausar ou excluir um monitor a qualquer momento.</P>

            <Callout type="tip">
              Quanto mais específico o nicho e a região, melhores os resultados. "Pet shop" + "Niterói RJ" traz negócios mais relevantes do que termos genéricos.
            </Callout>
          </>
        ),
      },
      {
        id: 'radar-caixa',
        title: 'Caixa de Oportunidades: aceitar e recusar',
        keywords: ['caixa de oportunidades', 'aceitar', 'recusar', 'arquivar', 'triagem'],
        body: (
          <>
            <P>A Caixa de Oportunidades é onde você revisa os negócios que o Radar encontrou. Cada card mostra nome, telefone, site, avaliação, a temperatura do lead e de qual monitor ele veio.</P>

            <H2>O que fazer com cada oportunidade</H2>
            <ul className="space-y-2 my-3 text-sm text-muted-foreground list-disc list-inside">
              <li><strong>Aceitar</strong>: o negócio vira um lead na sua base e entra no fluxo normal (pipeline, campanhas, automações).</li>
              <li><strong>Recusar</strong>: o negócio é arquivado, some da caixa e não volta a aparecer em varreduras futuras.</li>
              <li><strong>Aceitar todos</strong>: aceita de uma vez todos os da lista (ou só os selecionados).</li>
            </ul>

            <Callout type="info">
              O Radar nunca traz o mesmo negócio duas vezes: nem o que já está na sua base, nem o que você já aceitou ou recusou. A deduplicação é automática, pelo identificador único do Google Maps.
            </Callout>

            <H2>Acompanhe no log de atividades</H2>
            <P>Todas as ações do Radar (monitor criado, varredura executada, oportunidades aceitas) ficam registradas em Configurações → Atividade, na categoria "Radar".</P>
          </>
        ),
      },
    ],
  },

  {
    id: 'pipeline',
    label: 'Pipeline',
    icon: Kanban,
    articles: [
      {
        id: 'pipeline-visao',
        title: 'Gerenciando o funil de vendas',
        keywords: ['pipeline', 'kanban', 'funil', 'vendas', 'etapas', 'stage'],
        body: (
          <>
            <P>O Pipeline é um quadro Kanban visual que organiza seus leads pelas etapas do processo de vendas: Novo, Em Contato, Qualificado e Vendido. Arraste e solte cards entre as colunas conforme o lead avança.</P>

            <Screenshot src="/help/03-pipeline.png" alt="Pipeline Kanban do DizPara" caption="Pipeline: organize os leads por etapa do funil de vendas" />

            <H2>Etapas do pipeline</H2>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 my-4">
              {[
                { label: 'Novo', color: 'bg-zinc-100 border-zinc-300', dot: 'bg-zinc-400', desc: 'Lead recém-capturado, sem contato inicial.' },
                { label: 'Em Contato', color: 'bg-blue-50 border-blue-200', dot: 'bg-blue-400', desc: 'Campanha enviada ou primeiro contato feito.' },
                { label: 'Qualificado', color: 'bg-amber-50 border-amber-200', dot: 'bg-amber-400', desc: 'Lead demonstrou interesse real.' },
                { label: 'Vendido', color: 'bg-green-50 border-green-200', dot: 'bg-green-500', desc: 'Negócio fechado com sucesso.' },
              ].map(s => (
                <div key={s.label} className={`p-3 rounded-xl border ${s.color}`}>
                  <div className="flex items-center gap-2 mb-1">
                    <span className={`w-2.5 h-2.5 rounded-full ${s.dot}`} />
                    <span className="text-sm font-semibold text-foreground">{s.label}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">{s.desc}</p>
                </div>
              ))}
            </div>

            <H2>Como usar o Pipeline</H2>
            <Steps items={[
              'Acesse a página "Pipeline" no menu lateral.',
              'Todos os seus leads aparecem distribuídos nas colunas, por status.',
              'Arraste um card de uma coluna para outra para atualizar o status do lead.',
              'Clique em qualquer card para abrir os detalhes do lead e adicionar notas.',
              'Use o filtro no topo para ver leads de um membro específico da equipe.',
            ]} />

            <H2>Adicionando leads ao pipeline</H2>
            <P>Todo lead capturado entra automaticamente na coluna "Novo". Para mover, basta arrastar o card ou alterar o status pelo painel lateral na página de Leads.</P>

            <Callout type="tip">
              Combine o Pipeline com as Automações para mover leads automaticamente quando uma campanha for respondida ou quando o status for atualizado.
            </Callout>
          </>
        ),
      },
    ],
  },

  {
    id: 'campanhas',
    label: 'Campanhas',
    icon: Megaphone,
    articles: [
      {
        id: 'campanhas-visao',
        title: 'Visão geral das Campanhas',
        keywords: ['campanhas', 'disparo', 'email', 'whatsapp', 'massa', 'envio'],
        body: (
          <>
            <P>A página de Campanhas lista todos os disparos realizados e programados. Você pode criar campanhas de e-mail e WhatsApp, acompanhar métricas de entrega em tempo real e ver o histórico completo.</P>

            <Screenshot src="/help/04-campanhas.png" alt="Lista de campanhas do DizPara" caption="Campanhas: histórico de disparos com status e métricas de entrega" />

            <H2>Status das campanhas</H2>
            <div className="space-y-2 my-3">
              {[
                { status: 'Rascunho', color: 'bg-zinc-100 text-zinc-600', desc: 'Campanha criada, mas ainda não disparada.' },
                { status: 'Em andamento', color: 'bg-blue-100 text-blue-700', desc: 'Envios acontecendo em tempo real.' },
                { status: 'Concluída', color: 'bg-green-100 text-green-700', desc: 'Todos os envios foram concluídos.' },
                { status: 'Pausada', color: 'bg-amber-100 text-amber-700', desc: 'Disparo pausado manualmente.' },
                { status: 'Erro', color: 'bg-red-100 text-red-700', desc: 'Falha na conexão SMTP ou WhatsApp.' },
              ].map(s => (
                <div key={s.status} className="flex items-center gap-3">
                  <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${s.color}`}>{s.status}</span>
                  <span className="text-sm text-muted-foreground">{s.desc}</span>
                </div>
              ))}
            </div>
          </>
        ),
      },
      {
        id: 'campanhas-email',
        title: 'Criando campanha de e-mail',
        keywords: ['e-mail', 'smtp', 'campanha email', 'disparo email', 'template'],
        body: (
          <>
            <P>Com as campanhas de e-mail, você envia mensagens personalizadas para sua lista de leads pelo seu próprio servidor SMTP. O envio é feito em lotes, para respeitar os limites do seu provedor.</P>

            <Screenshot src="/help/04b-campanhas-criar.png" alt="Modal de criação de campanha" caption="Formulário de nova campanha: defina nome, canal, leads e mensagem" />

            <H2>Pré-requisito: conexão SMTP</H2>
            <P>Antes de criar sua primeira campanha de e-mail, você precisa adicionar uma conexão SMTP em <strong>Conexões → E-mail</strong>. Sem isso, o disparo não é possível.</P>

            <H2>Como criar uma campanha de e-mail</H2>
            <Steps items={[
              'Na página de Campanhas, clique em "Nova Campanha".',
              'Selecione o canal "E-mail".',
              'Dê um nome interno para a campanha (ex: "Prospecção Dentistas SP - Jun/24").',
              'Escolha a conexão SMTP que deseja usar.',
              'Selecione os leads que receberão o e-mail: por grupo, smart list ou seleção manual.',
              'Preencha o assunto do e-mail.',
              'Escreva o corpo da mensagem. Você pode usar HTML completo ou o editor de texto.',
              'Use as variáveis de personalização: {{nome}}, {{empresa}}, {{cidade}} para personalizar cada envio.',
              'Clique em "Disparar" para iniciar ou em "Salvar rascunho" para continuar depois.',
            ]} />

            <H2>Variáveis de personalização</H2>
            <div className="bg-muted/40 rounded-xl p-4 my-3 font-mono text-sm">
              <p>{'Olá, {{nome}}!'}</p>
              <p>{'Sou da empresa X e vi que a {{empresa}} está localizada em {{cidade}}...'}</p>
            </div>
            <P>O sistema substitui automaticamente as variáveis pelo valor real de cada lead antes de enviar.</P>

            <Callout type="tip">
              {'Campanhas com assunto e conteúdo personalizados costumam ter taxas de abertura maiores. Sempre use {{nome}} no início do e-mail.'}
            </Callout>

            <H2>Monitorando o disparo</H2>
            <P>Durante o envio, a campanha mostra em tempo real: enviados, falhas e taxa de entrega. Ao final, você vê o relatório completo com os leads que receberam com sucesso e os que falharam (com motivo do erro).</P>
          </>
        ),
      },
      {
        id: 'campanhas-whatsapp',
        title: 'Criando campanha de WhatsApp',
        keywords: ['whatsapp', 'campanha whatsapp', 'disparo whatsapp', 'mensagem', 'qr code'],
        body: (
          <>
            <P>Campanhas de WhatsApp enviam mensagens personalizadas para os telefones dos seus leads usando uma instância WhatsApp conectada. O envio respeita intervalos automáticos, aquecimento gradual do número e pausas de descanso para reduzir o risco de banimento.</P>

            <H2>Pré-requisito: instância WhatsApp conectada</H2>
            <P>Antes de criar uma campanha de WhatsApp, conecte pelo menos uma instância em <strong>Conexões → WhatsApp</strong>. A instância deve estar com status "Conectado" (ícone verde).</P>

            <H2>Como criar uma campanha de WhatsApp</H2>
            <Steps items={[
              'Na página de Campanhas, clique em "Nova Campanha".',
              'Selecione o canal "WhatsApp".',
              'Dê um nome interno para a campanha.',
              'Escolha a instância WhatsApp que deseja usar para o disparo.',
              'Selecione os leads destinatários.',
              'Escreva a mensagem. Use {{nome}} e {{empresa}} para personalizar.',
              'Defina a velocidade de envio (de ~4 min a ~30 min entre mensagens; o intervalo grande é intencional e reduz o risco de bloqueio).',
              'Clique em "Disparar".',
            ]} />

            <Callout type="warning">
              O WhatsApp monitora o comportamento de disparo em massa. Recomendamos mensagens curtas e naturais, volume gradual (o DizPara aquece o número automaticamente ao longo de 10 dias, começando em 15/dia até um teto de segurança de 1000/dia depois de maduro) e sempre incluir opt-out ("Responda SAIR para não receber mais"). O DizPara reduz automaticamente o ritmo de envio, sem pausar a campanha, quando a taxa de entrega ou de resposta do número cai. Ele também pausa a campanha se detectar um número alto de mensagens sem nenhuma resposta, sinal de possível restrição silenciosa pelo WhatsApp. Ainda assim, banimentos podem ocorrer mesmo seguindo as boas práticas. Veja os Termos de Uso.
            </Callout>

            <H2>Perfil de risco por número</H2>
            <P>Cada instância WhatsApp conectada tem um perfil de risco, configurável no badge de saúde ao lado do número (em Conexões). Três perfis controlam o quanto o DizPara protege o número automaticamente:</P>
            <ul className="space-y-2 my-3 text-sm text-muted-foreground list-disc list-inside">
              <li><strong>Conservador</strong>: prioriza a segurança do número acima do volume. Freios mais sensíveis, teto de envio mais baixo.</li>
              <li><strong>Equilibrado</strong>: o padrão para todo número novo. Balanceia volume e proteção.</li>
              <li><strong>Agressivo</strong>: para quem já validou o número e quer priorizar volume, aceitando freios mais permissivos.</li>
            </ul>
            <P>Os três perfis mantêm todas as proteções ativas: aquecimento, freio por saúde, pausas automáticas, cooldown por lead e o piso de horário que nunca envia entre 00h e 06h. Entre um perfil e outro, muda só a intensidade dos freios.</P>

            <H2>Modo Livre</H2>
            <P>Existe um quarto perfil, o <strong>Modo Livre</strong>, que desliga essas proteções por completo para o número, inclusive o piso de horário de madrugada. Ele é para quem quer assumir o controle total do ritmo de disparo e está ciente do risco. Para ativar, é preciso aceitar um termo específico, que fica registrado com data, hora e IP como prova do aceite. A qualquer momento você pode revogar o Modo Livre e voltar o número ao perfil Equilibrado.</P>
            <Callout type="warning">
              O Modo Livre não serve para contornar o descadastro de leads: pedidos de "PARAR" e opt-outs continuam sendo respeitados em qualquer perfil, sem exceção. O Modo Livre desliga só as proteções técnicas do número; os direitos do lead continuam valendo.
            </Callout>

            <H2>Histórico do número</H2>
            <P>O badge de saúde de cada instância abre um painel com a nota de saúde, os sinais que a compõem (taxa de entrega, taxa de resposta, dias ativos, falhas recentes) e uma linha do tempo com tudo que aconteceu com aquele número: conexões, desconexões, freios aplicados e removidos, trocas de perfil e ações do suporte. Assim você não precisa adivinhar o que está acontecendo com o seu número.</P>
          </>
        ),
      },
    ],
  },

  {
    id: 'automacoes',
    label: 'Automações',
    icon: Robot,
    articles: [
      {
        id: 'automacoes-visao',
        title: 'Entendendo as Automações',
        keywords: ['automações', 'gatilho', 'trigger', 'automático', 'fluxo', 'workflow'],
        body: (
          <>
            <P>Com as Automações, o DizPara executa ações automaticamente a partir de eventos: quando um lead chega, quando uma campanha é concluída, quando um status muda e assim por diante.</P>

            <Screenshot src="/help/05-automacoes.png" alt="Página de automações do DizPara" caption="Automações: configure gatilhos para executar ações automaticamente" />

            <H2>Como funcionam as automações</H2>
            <P>Cada automação tem dois elementos:</P>
            <ul className="space-y-2 my-3 text-sm text-muted-foreground list-disc list-inside">
              <li><strong>Gatilho (Trigger)</strong>: o evento que dispara a automação (ex: "novo lead capturado", "campanha concluída").</li>
              <li><strong>Ação</strong>: o que acontece quando o gatilho é ativado (ex: "adicionar ao grupo X", "mover para etapa Y no pipeline").</li>
            </ul>

            <H2>Gatilhos disponíveis</H2>
            <div className="space-y-2 my-3">
              {[
                { trigger: 'Novo lead capturado', desc: 'Dispara quando um lead é adicionado à base' },
                { trigger: 'Campanha enviada', desc: 'Dispara após o envio de uma campanha específica' },
                { trigger: 'Status do lead alterado', desc: 'Dispara quando o status muda no Pipeline' },
                { trigger: 'Lead qualificado pela IA', desc: 'Dispara após a qualificação de IA' },
                { trigger: 'Formulário preenchido', desc: 'Dispara quando um lead preenche um formulário' },
              ].map(t => (
                <div key={t.trigger} className="flex gap-3 p-3 rounded-xl bg-muted/30 border border-border/40 text-sm">
                  <CheckCircle size={16} className="text-green-500 flex-shrink-0 mt-0.5" weight="fill" />
                  <div>
                    <p className="font-medium text-foreground">{t.trigger}</p>
                    <p className="text-muted-foreground text-xs">{t.desc}</p>
                  </div>
                </div>
              ))}
            </div>

            <H2>Criando uma automação</H2>
            <Steps items={[
              'Na página de Automações, clique em "Nova Automação".',
              'Escolha o gatilho que vai disparar a automação.',
              'Configure as condições adicionais (ex: "somente se o lead for da cidade X").',
              'Defina a ação que será executada.',
              'Ative a automação com o toggle.',
            ]} />

            <Callout type="tip">
              Combine automações: "Quando novo lead for capturado → adicionar ao grupo Novos → disparar campanha de boas-vindas → mover para Em Contato no Pipeline."
            </Callout>
          </>
        ),
      },
    ],
  },

  {
    id: 'grupos-listas',
    label: 'Grupos & Smart Lists',
    icon: Folders,
    articles: [
      {
        id: 'grupos',
        title: 'Organizando leads em Grupos',
        keywords: ['grupos', 'organizar', 'pasta', 'segmentar', 'categoria'],
        body: (
          <>
            <P>Grupos são coleções manuais de leads: você decide quais leads entram em cada um. Servem para organizar por região, nicho ou etapa de prospecção.</P>

            <Screenshot src="/help/06-grupos.png" alt="Página de grupos do DizPara" caption="Grupos: organize seus leads em coleções manuais" />

            <H2>Criando um grupo</H2>
            <Steps items={[
              'Acesse "Grupos" no menu lateral.',
              'Clique em "Novo Grupo" e dê um nome descritivo (ex: "Dentistas - São Paulo").',
              'Opcionalmente, adicione uma cor e descrição para facilitar a identificação.',
              'Clique em "Criar".',
              'Agora, na página de Leads, selecione os leads desejados e clique em "Adicionar ao Grupo".',
            ]} />

            <H2>Usando grupos em campanhas</H2>
            <P>Ao criar uma campanha, você pode selecionar um grupo inteiro como destinatário. Todos os leads do grupo receberão a campanha, inclusive os adicionados depois da criação (se a campanha ainda estiver em rascunho).</P>
          </>
        ),
      },
      {
        id: 'smart-lists',
        title: 'Smart Lists: listas dinâmicas',
        keywords: ['smart lists', 'listas dinâmicas', 'filtros', 'automático', 'segmentar'],
        body: (
          <>
            <P>Smart Lists são listas que se atualizam sozinhas, com base em filtros que você define. Ao contrário dos Grupos (manuais), elas adicionam e removem leads conforme eles passam a atender ou deixam de atender aos critérios.</P>

            <Screenshot src="/help/07-smart-lists.png" alt="Página de Smart Lists do DizPara" caption="Smart Lists: listas dinâmicas que se atualizam automaticamente" />

            <H2>Exemplos de Smart Lists úteis</H2>
            <div className="space-y-2 my-3">
              {[
                { name: 'Hot Leads', rule: 'Score ≥ 71 + Status = Novo' },
                { name: 'Leads sem e-mail', rule: 'Campo e-mail = vazio' },
                { name: 'Aguardando follow-up', rule: 'Status = Em Contato + Última campanha > 7 dias' },
                { name: 'Clientes fechados - SP', rule: 'Status = Vendido + Cidade = São Paulo' },
              ].map(l => (
                <div key={l.name} className="flex justify-between items-center p-3 rounded-xl bg-muted/30 border border-border/40 text-sm">
                  <div className="flex items-center gap-2">
                    <Star size={14} className="text-amber-500" weight="fill" />
                    <span className="font-medium text-foreground">{l.name}</span>
                  </div>
                  <span className="text-xs text-muted-foreground">{l.rule}</span>
                </div>
              ))}
            </div>

            <H2>Criando uma Smart List</H2>
            <Steps items={[
              'Acesse "Smart Lists" no menu lateral.',
              'Clique em "Nova Smart List".',
              'Dê um nome e escolha os critérios de filtro.',
              'Clique em "Criar". A lista é populada instantaneamente.',
              'A lista se atualiza a cada vez que você a abre ou quando os dados dos leads mudam.',
            ]} />
          </>
        ),
      },
    ],
  },

  {
    id: 'formularios',
    label: 'Formulários',
    icon: ClipboardText,
    articles: [
      {
        id: 'formularios-visao',
        title: 'Formulários de captura',
        keywords: ['formulário', 'captura', 'landing page', 'site', 'embed', 'widget'],
        body: (
          <>
            <P>Com os formulários de captura, visitantes do seu site ou landing page se cadastram como leads direto na sua conta DizPara. Cada envio cria um lead automaticamente.</P>

            <Screenshot src="/help/08-formularios.png" alt="Página de formulários do DizPara" caption="Formulários: crie formulários de captura para incorporar no seu site" />

            <H2>Criando um formulário</H2>
            <Steps items={[
              'Acesse "Formulários" no menu lateral.',
              'Clique em "Novo Formulário".',
              'Dê um nome e selecione quais campos deseja exibir (nome, e-mail, telefone, empresa, etc.).',
              'Defina quais campos são obrigatórios.',
              'Personalize a mensagem de confirmação após o envio.',
              'Clique em "Salvar".',
              'Copie o link público do formulário (ou baixe o QR Code) para divulgar.',
            ]} />

            <H2>Divulgando o formulário</H2>
            <P>Cada formulário tem uma URL pública que você pode compartilhar por WhatsApp, e-mail, redes sociais ou colocar como link na bio. O link leva para uma página de captura standalone e responsiva. Ainda não é possível incorporar o formulário via embed/iframe direto no seu site.</P>

            <Callout type="tip">
              Configure uma Automação para que, quando um lead preencher o formulário, ele seja automaticamente adicionado a um grupo ou receba uma campanha de boas-vindas.
            </Callout>
          </>
        ),
      },
    ],
  },

  {
    id: 'calendario',
    label: 'Calendário',
    icon: CalendarBlank,
    articles: [
      {
        id: 'calendario-visao',
        title: 'Usando o Calendário',
        keywords: ['calendário', 'agendamento', 'follow-up', 'lembrete', 'compromisso'],
        body: (
          <>
            <P>O Calendário mostra, numa grade mensal, todas as suas campanhas de e-mail e WhatsApp agendadas, em andamento ou já enviadas, organizadas por dia de disparo. Use os filtros de canal e status para ver só o que interessa.</P>

            <Screenshot src="/help/09-calendario.png" alt="Calendário do DizPara" caption="Calendário: visualize suas campanhas agendadas por mês" />

            <H2>Agendando uma campanha a partir do Calendário</H2>
            <Steps items={[
              'Acesse "Calendário" no menu lateral.',
              'Clique numa data livre ou no botão "Nova campanha".',
              'A data escolhida já vem preenchida na criação da campanha. Complete os demais passos normalmente.',
              'Clique numa campanha existente no calendário para abrir seus detalhes.',
            ]} />

            <Callout type="tip">
              Por enquanto, o Calendário trata só de campanhas: ainda não existe evento de agenda genérico (tipo "reunião" ou "ligação") nem lembrete por e-mail. Para follow-up manual de um lead específico, use as notas e tags no cadastro do lead.
            </Callout>
          </>
        ),
      },
    ],
  },

  {
    id: 'conexoes',
    label: 'Conexões',
    icon: PlugsConnected,
    articles: [
      {
        id: 'conexoes-visao',
        title: 'Visão geral das Conexões',
        keywords: ['conexões', 'integrações', 'smtp', 'whatsapp', 'instância', 'configurar'],
        body: (
          <>
            <P>Conexões é onde você configura os canais de disparo: servidores de e-mail SMTP e instâncias WhatsApp. Sem essas conexões, não é possível disparar campanhas.</P>

            <Screenshot src="/help/10-conexoes.png" alt="Página de conexões do DizPara" caption="Conexões: configure canais de e-mail e WhatsApp" />
          </>
        ),
      },
      {
        id: 'conexoes-smtp',
        title: 'Configurando e-mail SMTP',
        keywords: ['smtp', 'e-mail', 'servidor', 'gmail', 'outlook', 'sendgrid', 'porta'],
        body: (
          <>
            <P>Para disparar campanhas de e-mail, você precisa de uma conta de e-mail com acesso SMTP habilitado. O DizPara é compatível com qualquer provedor que suporte SMTP.</P>

            <H2>Provedores testados e configurações</H2>
            <div className="overflow-x-auto my-4">
              <table className="w-full text-sm border border-border/60 rounded-xl overflow-hidden">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold">Provedor</th>
                    <th className="text-left px-4 py-3 font-semibold">Host SMTP</th>
                    <th className="text-center px-4 py-3 font-semibold">Porta</th>
                    <th className="text-left px-4 py-3 font-semibold">Segurança</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/40 text-muted-foreground">
                  <tr><td className="px-4 py-3">Gmail</td><td className="px-4 py-3">smtp.gmail.com</td><td className="px-4 py-3 text-center">587</td><td className="px-4 py-3">TLS/STARTTLS</td></tr>
                  <tr><td className="px-4 py-3">Outlook / Hotmail</td><td className="px-4 py-3">smtp.office365.com</td><td className="px-4 py-3 text-center">587</td><td className="px-4 py-3">STARTTLS</td></tr>
                  <tr><td className="px-4 py-3">SendGrid</td><td className="px-4 py-3">smtp.sendgrid.net</td><td className="px-4 py-3 text-center">587</td><td className="px-4 py-3">TLS</td></tr>
                  <tr><td className="px-4 py-3">Mailgun</td><td className="px-4 py-3">smtp.mailgun.org</td><td className="px-4 py-3 text-center">587</td><td className="px-4 py-3">TLS</td></tr>
                  <tr><td className="px-4 py-3">Brevo (Sendinblue)</td><td className="px-4 py-3">smtp-relay.brevo.com</td><td className="px-4 py-3 text-center">587</td><td className="px-4 py-3">TLS</td></tr>
                </tbody>
              </table>
            </div>

            <H2>Configurando o Gmail</H2>
            <Steps items={[
              'No Gmail, vá em Configurações → Ver todas as configurações → Encaminhamento e POP/IMAP.',
              'Habilite o IMAP e salve as alterações.',
              'Em sua conta Google, acesse Segurança → Verificação em duas etapas (ative se ainda não ativou).',
              'Em Segurança → Senhas de app, gere uma senha específica para o DizPara.',
              'No DizPara, vá em Conexões → E-mail → Adicionar configuração.',
              'Preencha: host = smtp.gmail.com, porta = 587, usuário = seu@gmail.com, senha = a senha de app gerada.',
              'Clique em "Testar conexão". Se aparecer "Conexão bem-sucedida", salve.',
            ]} />

            <Callout type="warning">
              Nunca use a senha principal da sua conta Google no SMTP. Sempre gere uma "senha de app" específica para maior segurança.
            </Callout>
          </>
        ),
      },
      {
        id: 'conexoes-whatsapp',
        title: 'Conectando WhatsApp',
        keywords: ['whatsapp', 'qr code', 'instância', 'conectar', 'celular', 'número', 'sem telefone', 'username', 'nome de usuário', 'bsuid'],
        body: (
          <>
            <P>Para disparar campanhas de WhatsApp, você precisa conectar um número ao DizPara via QR Code. O número pode ser pessoal ou WhatsApp Business.</P>

            <H2>Como conectar uma instância WhatsApp</H2>
            <Steps items={[
              'Acesse Conexões → WhatsApp no menu lateral.',
              'Clique em "WhatsApp API Web" e dê um nome para identificar o número (ex: "WhatsApp Vendas").',
              'O DizPara mostra um QR Code na tela.',
              'No celular que deseja conectar, abra o WhatsApp → Menu (⋮) → Dispositivos vinculados → Vincular dispositivo.',
              'Aponte a câmera para o QR Code exibido no DizPara.',
              'Aguarde alguns segundos. Quando o status mudar para "Conectado" (ícone verde), está pronto.',
            ]} />

            <Callout type="warning">
              O celular precisa ter conexão com a internet para manter o WhatsApp ativo. Se o celular ficar sem bateria ou internet por muito tempo, a sessão pode se desconectar e você precisará reconectar via QR Code.
            </Callout>

            <H2>Mantendo a conexão ativa</H2>
            <P>Para evitar desconexões:</P>
            <ul className="space-y-1 my-3 text-sm text-muted-foreground list-disc list-inside">
              <li>Mantenha o celular sempre carregado e com Wi-Fi ou dados móveis.</li>
              <li>Não use o modo avião por períodos longos.</li>
              <li>Prefira usar um celular dedicado para o WhatsApp de negócios.</li>
              <li>WhatsApp Business tem maior tolerância a volume de mensagens.</li>
            </ul>

            <H2>Limites por plano</H2>
            <P>O número de instâncias simultâneas varia por plano: Starter (2 instâncias), Pro (5 instâncias), Business (5 por padrão, ajustável sob consulta comercial).</P>

            <H2>Por que alguns contatos aparecem sem telefone? (WhatsApp Oficial)</H2>
            <P>A Meta permite que as pessoas adotem um nome de usuário no WhatsApp e, nesse caso, deixa de informar o telefone dela às empresas. Quando isso acontece com um lead que você já tem e o DizPara já tinha visto o identificador dele enquanto o telefone ainda aparecia, o DizPara reconhece a conversa por esse identificador interno da Meta e mostra o @usuário no detalhe do lead; para esses leads, o histórico, o pedido de "PARAR" e as automações continuam funcionando. Se alguém escreve pela primeira vez já com o telefone oculto, ou o DizPara ainda não tinha visto o identificador dele, a mensagem não pode ser ligada a nenhum lead e não é gravada. O DizPara nunca cria um lead a partir de uma mensagem recebida.</P>
            <P>Duas observações: (1) os templates de autenticação de um toque, toque zero e copiar código não podem ser enviados a contatos sem telefone visível: o envio aparece como falha permanente com o motivo "Contato sem telefone visível"; (2) se alguém que o DizPara não consegue ligar a nenhum lead pedir para parar por mensagem de texto, você recebe uma notificação para conferir as respostas dos seus leads e marcar como descadastrado quem pediu.</P>
          </>
        ),
      },
    ],
  },

  {
    id: 'faturamento',
    label: 'Faturamento',
    icon: CreditCard,
    articles: [
      {
        id: 'faturamento-visao',
        title: 'Planos e Assinatura',
        keywords: ['faturamento', 'plano', 'pagamento', 'cartão', 'assinatura', 'cancelar', 'nota fiscal'],
        body: (
          <>
            <P>A página de Faturamento mostra seu plano atual, o valor da assinatura e quantos dias faltam para a próxima renovação, e permite fazer upgrade, downgrade ou cancelamento. Faturas, recibos e a troca de cartão ficam no Portal de cobrança.</P>

            <Screenshot src="/help/11-faturamento.png" alt="Página de faturamento do DizPara" caption="Faturamento: gerencie sua assinatura e histórico de pagamentos" />

            <H2>Gerenciando sua assinatura</H2>
            <div className="space-y-3 my-4">
              {[
                { title: 'Upgrade de plano', desc: 'Clique em "Alterar plano" e selecione o plano desejado. O novo plano entra em vigor imediatamente e o valor é proporcional.' },
                { title: 'Downgrade de plano', desc: 'O downgrade entra em vigor na hora. Você recebe crédito proporcional na próxima fatura, e os recursos que excederem os limites do plano novo (fluxos, automações, conexões) são desativados (não apagados) e podem ser reativados num upgrade.' },
                { title: 'Pagamento recusado', desc: 'Se a cobrança for recusada, você tem 3 dias de carência com a conta funcionando e recebe avisos por e-mail. Depois da carência, o acesso é bloqueado até o pagamento: em Planos & Faturamento, use "Pagar agora" ou troque o cartão. Se todas as tentativas de cobrança falharem, a assinatura é cancelada e o acesso continua bloqueado até você contratar uma nova assinatura, pelo preço vigente nessa data. Seus dados não são apagados, e você ainda pode exportá-los ou excluí-los.' },
                { title: 'Cancelamento', desc: 'Cancele a qualquer momento, sem multa. Pelo Portal de cobrança, o cancelamento vale ao fim do período já pago: você mantém o acesso até essa data e não há nova cobrança. Pelo botão "Cancelar plano", enquanto o reembolso proporcional ainda não foi concedido à sua conta, o cancelamento é imediato: o plano pago é encerrado na hora e o acesso às funcionalidades fica bloqueado até uma nova assinatura (o plano Básico também é pago; seus dados são mantidos), com reembolso proporcional aos dias e à cota não utilizados (nos 2 primeiros dias do ciclo, logo após a renovação, não há reembolso proporcional). Depois que o reembolso proporcional foi concedido, o cancelamento é agendado para o fim do período já pago, sem reembolso, mantendo o acesso ao plano atual até lá.' },
                { title: 'Histórico de cobranças', desc: 'Faturas e recibos de cada cobrança ficam disponíveis no Portal de cobrança (Planos & Faturamento → Portal de cobrança).' },
              ].map(i => (
                <div key={i.title} className="p-4 rounded-xl bg-muted/30 border border-border/40">
                  <p className="text-sm font-semibold text-foreground mb-1">{i.title}</p>
                  <p className="text-xs text-muted-foreground">{i.desc}</p>
                </div>
              ))}
            </div>

            <H2>Pagamento</H2>
            <P>O pagamento é processado via Stripe (cartão de crédito ou débito). Assinaturas podem ser mensais ou anuais (com desconto), renovadas automaticamente ao fim de cada ciclo. Antes de cada renovação enviamos lembretes por e-mail (cerca de 7 dias e 1 dia antes da cobrança) ao responsável pela conta; para não ser cobrado, cancele antes da data de renovação. Não aceitamos boleto bancário no momento.</P>

            <H2>Recibo e nota fiscal</H2>
            <P>Após cada cobrança, o Stripe envia automaticamente um recibo de pagamento para o e-mail cadastrado na conta. O DizPara ainda não emite nota fiscal eletrônica de forma automática.</P>

            <Callout type="info">
              Se sua empresa precisa de nota fiscal para fins contábeis, fale com o suporte. Vamos avaliar o pedido caso a caso, porque a emissão automática ainda não está disponível.
            </Callout>
          </>
        ),
      },
    ],
  },

  {
    id: 'api-integracoes',
    label: 'API e Integrações',
    icon: Code,
    articles: [
      {
        id: 'api-visao',
        title: 'Conectando seu sistema via API',
        keywords: ['api', 'token', 'integração', 'postman', 'n8n', 'make', 'zapier', 'webhook', 'rest'],
        body: (
          <>
            <P>Em API e Integrações você conecta o DizPara a outros sistemas — Postman, N8N, Make ou um sistema próprio — com tokens de acesso e webhooks, sem precisar da tela. Toda ação feita pela API consome a mesma cota do plano que a ação equivalente na tela: buscar leads debita a captura mensal, disparar uma campanha de WhatsApp debita as campanhas do ciclo. Não existe uma franquia separada para quem usa a API.</P>

            <Screenshot src="/help/14-api.png" alt="Página de API e Integrações do DizPara" caption="API e Integrações: tokens, webhooks, MCP e referência de endpoints" />

            <H2>Criando um token</H2>
            <Steps items={[
              'Acesse API e Integrações → Tokens e clique em "Criar token".',
              'Escolha só os escopos de que a integração precisa (ex.: leads:read para só ler leads).',
              'Copie o token assim que ele aparecer — ele só é mostrado uma vez.',
              'Use o header Authorization: Bearer <token> em toda requisição para https://api.dizpara.com/v1.',
            ]} />

            <Callout type="warning">
              O token é mostrado uma única vez, na criação. Se perder, revogue-o e crie outro — nunca coloque um token em código público ou repositório.
            </Callout>

            <H2>Referência completa</H2>
            <P>A aba Referência (dentro de API e Integrações) traz todos os endpoints, parâmetros e exemplos prontos para copiar em cURL, Postman ou N8N. O token pertence a quem o criou: toda chamada fica registrada no histórico de atividades em nome desse usuário, e o token perde um escopo automaticamente se esse usuário perder a permissão correspondente.</P>
          </>
        ),
      },
      {
        id: 'api-mcp',
        title: 'Conectando um assistente de IA (MCP)',
        keywords: ['mcp', 'model context protocol', 'ia', 'assistente', 'claude', 'cursor', 'chatgpt', 'tool', 'oauth'],
        body: (
          <>
            <P>Além da API REST, o DizPara tem um servidor MCP (Model Context Protocol) para que um assistente de IA — Claude, Cursor, ChatGPT — opere a sua conta diretamente, chamando as mesmas ações da API em vez de você digitar comandos. Cada ação da IA passa pelo mesmo caminho de uma chamada de API comum: a mesma cota, o mesmo limite de plano e o mesmo escopo.</P>

            <Screenshot src="/help/14b-api-mcp.png" alt="Aba MCP em API e Integrações" caption="Aba MCP: criar conexão, ver conexões ativas e ligar/desligar para a organização" />

            <H2>Como conectar</H2>
            <Steps items={[
              'Acesse API e Integrações → MCP e clique em "Criar conexão".',
              'Escolha os escopos que o assistente pode usar — os mesmos escopos de um token de API.',
              'Siga as instruções mostradas na tela para o cliente que você usa (Claude Code, Cursor/VS Code, ou Claude.ai/ChatGPT, que conectam sozinhos por OAuth, sem copiar token).',
            ]} />

            <H2>Limite de conexões por plano</H2>
            <div className="overflow-x-auto my-4">
              <table className="w-full text-sm border border-border/60 rounded-xl overflow-hidden">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold">Plano</th>
                    <th className="text-left px-4 py-3 font-semibold">Conexões MCP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/40 text-muted-foreground">
                  <tr><td className="px-4 py-3">Básico</td><td className="px-4 py-3">—</td></tr>
                  <tr><td className="px-4 py-3">Starter</td><td className="px-4 py-3">1</td></tr>
                  <tr><td className="px-4 py-3">Pro</td><td className="px-4 py-3">3</td></tr>
                  <tr><td className="px-4 py-3">Business</td><td className="px-4 py-3">10</td></tr>
                </tbody>
              </table>
            </div>

            <Callout type="info">
              Ao conectar um assistente de IA de terceiro, os dados que ele lê trafegam para esse provedor — escolha os escopos com essa consciência, assim como faria ao criar um token de API.
            </Callout>
          </>
        ),
      },
    ],
  },

  {
    id: 'configuracoes',
    label: 'Configurações',
    icon: Gear,
    articles: [
      {
        id: 'configuracoes-conta',
        title: 'Configurações da conta',
        keywords: ['configurações', 'conta', 'perfil', 'senha', 'nome', 'equipe', 'membro'],
        body: (
          <>
            <P>Em Configurações você gerencia o perfil da conta, preferências de notificação, membros da equipe e dados da organização.</P>

            <Screenshot src="/help/12-configuracoes.png" alt="Configurações do DizPara" caption="Configurações: perfil, equipe e preferências da conta" />

            <H2>Perfil e dados pessoais</H2>
            <P>Atualize seu nome, foto de perfil e e-mail de contato. Para trocar a senha, clique em "Alterar senha" e confirme com a senha atual.</P>

            <H2>Gerenciando equipe</H2>
            <P>Dependendo do seu plano, você pode convidar membros para colaborar na conta. Cada membro tem uma das seguintes permissões:</P>
            <div className="space-y-2 my-3">
              {[
                { role: 'Owner', desc: 'Acesso total. Pode gerenciar membros, faturamento e configurações da conta.' },
                { role: 'Admin', desc: 'Acesso total às funcionalidades, incluindo faturamento, salvo se o dono restringir alguma permissão específica para essa pessoa.' },
                { role: 'Member', desc: 'Acesso às funcionalidades de leads, campanhas e pipeline. Não há isolamento por membro: todos veem os mesmos leads e campanhas da organização.' },
              ].map(r => (
                <div key={r.role} className="flex gap-3 p-3 rounded-xl bg-muted/30 border border-border/40">
                  <span className="px-2 py-0.5 text-xs font-bold rounded-full bg-white border border-border text-foreground h-fit">{r.role}</span>
                  <p className="text-sm text-muted-foreground">{r.desc}</p>
                </div>
              ))}
            </div>

            <H2>Convidando um membro</H2>
            <Steps items={[
              'Em Configurações → Equipe, clique em "Convidar membro".',
              'Informe o e-mail e selecione a permissão.',
              'Clique em "Enviar convite". O convidado recebe um e-mail com link de acesso.',
              'Depois de aceitar o convite, o membro aparece na lista com status "Ativo".',
            ]} />

            <H2>Dados da organização</H2>
            <P>Atualize o nome da empresa em Configurações. Para nota fiscal ou dados de CNPJ, fale com o suporte (ver seção de Faturamento acima).</P>

            <Callout type="tip">
              Mantenha o e-mail da conta sempre atualizado: é para ele que enviamos alertas de limite de cota e confirmações de pagamento.
            </Callout>
          </>
        ),
      },
    ],
  },
]

/* ─── search helpers ───────────────────────────────────────────────────── */

function flatArticles() {
  return SECTIONS.flatMap(s => s.articles.map(a => ({ ...a, sectionId: s.id, sectionLabel: s.label })))
}

/* ─── main component ───────────────────────────────────────────────────── */

export default function AjudaPage() {
  useMeta({
    title: 'Central de Ajuda',
    description: 'Documentação do DizPara: captura de leads, campanhas, pipeline, automações, WhatsApp, formulários, calendário e outros recursos.',
    canonical: 'https://dizpara.com/ajuda',
    // Achado 21.5: /ajuda não tinha nenhum dado estruturado — FAQPage ajuda
    // o Google a exibir respostas em rich snippets, BreadcrumbList mostra o
    // caminho (Início › Central de Ajuda) no resultado de busca.
    structuredData: {
      '@graph': [
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Início', item: 'https://dizpara.com/' },
            { '@type': 'ListItem', position: 2, name: 'Central de Ajuda', item: 'https://dizpara.com/ajuda' },
          ],
        },
        {
          '@type': 'FAQPage',
          mainEntity: [
            { '@type': 'Question', name: 'Como o DizPara captura leads do Google Maps?', acceptedAnswer: { '@type': 'Answer', text: 'O DizPara usa a Google Places API para buscar empresas por categoria e cidade. Você digita o nicho e a localização e o sistema retorna nome, telefone, site e avaliação das empresas cadastradas no Google Maps.' } },
            { '@type': 'Question', name: 'O DizPara funciona com WhatsApp?', acceptedAnswer: { '@type': 'Answer', text: 'Sim. Você conecta seu número via QR Code e dispara mensagens personalizadas em massa. A IA analisa as respostas automaticamente e qualifica leads com interesse genuíno.' } },
            { '@type': 'Question', name: 'O DizPara está em conformidade com a LGPD?', acceptedAnswer: { '@type': 'Answer', text: 'Sim. O DizPara inclui opt-out automático via WhatsApp e e-mail, registro de consentimento nos formulários de captura e ferramentas de exclusão de dados conforme a Lei 13.709/2018.' } },
            { '@type': 'Question', name: 'Como funciona a qualificação de leads por IA?', acceptedAnswer: { '@type': 'Answer', text: 'O DizPara usa IA para analisar automaticamente as respostas dos leads no WhatsApp e no e-mail e classificar o nível de interesse, movendo leads qualificados para o pipeline sem você precisar ler cada mensagem.' } },
          ],
        },
      ],
    },
  })

  const { user } = useAuth()
  // Nome diferente de propósito: a página já tem uma função local `navigate`
  // (navegação interna entre seção/artigo da própria Central de Ajuda,
  // definida abaixo) — usar o mesmo nome para o retorno de useNavigate()
  // colidiria com ela (redeclaração do mesmo identificador no mesmo escopo).
  const navigateToApp = useNavigate()

  const [activeSectionId, setActiveSectionId] = useState(SECTIONS[0].id)
  const [activeArticleId, setActiveArticleId] = useState(SECTIONS[0].articles[0].id)
  const [search, setSearch] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [openSections, setOpenSections] = useState<Set<string>>(new Set(SECTIONS.map(s => s.id)))
  const contentRef = useRef<HTMLDivElement>(null)

  const searchResults = useMemo(() => {
    if (!search.trim()) return []
    const q = search.toLowerCase()
    return flatArticles().filter(a =>
      a.title.toLowerCase().includes(q) ||
      a.keywords.some(k => k.includes(q))
    )
  }, [search])

  function navigate(sectionId: string, articleId: string) {
    setActiveSectionId(sectionId)
    setActiveArticleId(articleId)
    setSearch('')
    setSidebarOpen(false)
    contentRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const activeSection = SECTIONS.find(s => s.id === activeSectionId)!
  const activeArticle = activeSection?.articles.find(a => a.id === activeArticleId) ?? activeSection?.articles[0]

  function toggleSection(id: string) {
    setOpenSections(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // close sidebar on outside click (mobile)
  useEffect(() => {
    if (!sidebarOpen) return
    const handler = (e: MouseEvent) => {
      const sidebar = document.getElementById('help-sidebar')
      if (sidebar && !sidebar.contains(e.target as Node)) setSidebarOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [sidebarOpen])

  const Sidebar = () => (
    <nav id="help-sidebar" className="flex flex-col h-full overflow-y-auto">
      {/* search */}
      <div className="p-4 border-b border-border/40">
        <div className="relative">
          <MagnifyingGlass size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            placeholder="Buscar na ajuda..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full h-9 pl-8 pr-3 rounded-lg bg-muted/50 border border-border/60 text-sm outline-none focus:border-cyan-400 transition-colors placeholder:text-muted-foreground"
          />
          {search && (
            <button onClick={() => setSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {/* search results */}
      {search.trim() ? (
        <div className="p-3 flex-1 overflow-y-auto">
          {searchResults.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-6">Nenhum resultado para "{search}"</p>
          ) : (
            <ul className="space-y-1">
              {searchResults.map(a => (
                <li key={a.id}>
                  <button
                    onClick={() => navigate(a.sectionId, a.id)}
                    className="w-full text-left px-3 py-2.5 rounded-lg hover:bg-muted/60 transition-colors"
                  >
                    <p className="text-sm font-medium text-foreground truncate">{a.title}</p>
                    <p className="text-xs text-muted-foreground">{a.sectionLabel}</p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-3 space-y-1">
          {SECTIONS.map(section => {
            const Icon = section.icon
            const isOpen = openSections.has(section.id)
            return (
              <div key={section.id}>
                <button
                  onClick={() => toggleSection(section.id)}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-muted/50 transition-colors text-left"
                >
                  <Icon size={15} className="flex-shrink-0 text-muted-foreground" />
                  <span className="text-sm font-semibold text-foreground flex-1">{section.label}</span>
                  <CaretDown size={12} className={`text-muted-foreground transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
                </button>
                {isOpen && (
                  <ul className="ml-4 mt-0.5 space-y-0.5 border-l border-border/40 pl-3">
                    {section.articles.map(article => {
                      const isActive = article.id === activeArticleId
                      return (
                        <li key={article.id}>
                          <button
                            onClick={() => navigate(section.id, article.id)}
                            className={`w-full text-left px-2 py-1.5 rounded-md text-sm transition-colors ${
                              isActive
                                ? 'font-semibold text-cyan-600 bg-cyan-50'
                                : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
                            }`}
                          >
                            {article.title}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* contact footer */}
      <div className="p-4 border-t border-border/40 space-y-2">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Precisa de mais ajuda?</p>
        <a
          href="mailto:contato@vnone.com.br"
          className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground transition-colors"
        >
          <Envelope size={13} /> contato@vnone.com.br
        </a>
        <a
          href="https://wa.me/5581984451243"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2 text-xs text-green-600 hover:text-green-700 transition-colors"
        >
          <WhatsappLogo size={13} weight="fill" /> WhatsApp de suporte
        </a>
      </div>
    </nav>
  )

  return (
    <PublicLayout>
      {/* Hero */}
      <section className="py-14 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="absolute inset-0 opacity-10 pointer-events-none" style={{
          backgroundImage: 'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }} />
        <div className="max-w-4xl mx-auto px-4 sm:px-6 relative z-10">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-xl flex items-center justify-center" style={{ background: 'rgba(9,192,224,0.15)', border: '1px solid rgba(9,192,224,0.3)' }}>
              <ChatCircleDots size={22} weight="fill" className="text-cyan-400" />
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-white">Central de Ajuda</h1>
          </div>
          <p className="text-white/60 text-base max-w-xl">
            Guias passo a passo e dicas para usar melhor o DizPara.
          </p>

          {/* Refazer o tour guiado — só para quem já está logado. Navega pra
              /dashboard?startTour=1; o TourGate (dentro do AppLayout/TourProvider,
              fora do alcance desta página pública) é quem lê o parâmetro e
              dispara o restart de verdade. */}
          {user && (
            <div className="flex items-center justify-between gap-3 p-4 rounded-xl bg-cyan-50 border border-cyan-200 mt-6">
              <p className="text-sm text-cyan-900">Quer rever o tour guiado da plataforma?</p>
              <Button size="sm" onClick={() => navigateToApp('/dashboard?startTour=1')} className="bg-brand-cyan hover:bg-brand-cyan/90 flex-shrink-0">
                Refazer o tour
              </Button>
            </div>
          )}

          {/* Quick nav pills */}
          <div className="flex flex-wrap gap-2 mt-6">
            {SECTIONS.slice(0, 6).map(s => {
              const Icon = s.icon
              return (
                <button
                  key={s.id}
                  onClick={() => navigate(s.id, s.articles[0].id)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium text-white/80 hover:text-white transition-colors"
                  style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.15)' }}
                >
                  <Icon size={12} />
                  {s.label}
                </button>
              )
            })}
          </div>
        </div>
      </section>

      {/* Main layout */}
      <div className="flex max-w-7xl mx-auto min-h-[calc(100vh-300px)]">

        {/* Mobile sidebar overlay */}
        {sidebarOpen && (
          <div className="fixed inset-0 z-40 bg-black/40 lg:hidden" onClick={() => setSidebarOpen(false)} />
        )}

        {/* Sidebar */}
        <aside
          className={`
            fixed top-0 left-0 h-full w-72 bg-white border-r border-border z-50 flex flex-col
            lg:static lg:z-auto lg:h-auto lg:flex lg:w-64 xl:w-72
            transition-transform duration-300
            ${sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
          `}
          style={{ maxHeight: '100vh' }}
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-border/40 lg:hidden">
            <span className="font-bold text-sm text-foreground">Navegação</span>
            <button onClick={() => setSidebarOpen(false)} className="text-muted-foreground hover:text-foreground">
              <X size={18} />
            </button>
          </div>
          <div className="hidden lg:flex items-center gap-2 px-4 py-3 border-b border-border/40">
            <ChatCircleDots size={16} weight="fill" className="text-cyan-500" />
            <span className="font-bold text-sm text-foreground">Central de Ajuda</span>
          </div>
          <Sidebar />
        </aside>

        {/* Content area */}
        <main ref={contentRef} className="flex-1 overflow-y-auto">
          {/* Mobile top bar */}
          <div className="flex items-center gap-3 px-4 py-3 border-b border-border/40 lg:hidden bg-white sticky top-0 z-10">
            <button
              onClick={() => setSidebarOpen(true)}
              className="p-2 rounded-lg hover:bg-muted/50 text-muted-foreground hover:text-foreground"
            >
              <List size={20} />
            </button>
            <div className="text-sm">
              <span className="text-muted-foreground">{activeSection?.label}</span>
              <span className="text-muted-foreground mx-1">›</span>
              <span className="font-medium text-foreground">{activeArticle?.title}</span>
            </div>
          </div>

          <div className="max-w-3xl mx-auto px-6 py-8">
            {/* Breadcrumb */}
            <div className="hidden lg:flex items-center gap-1.5 text-xs text-muted-foreground mb-6">
              <span>Ajuda</span>
              <CaretRight size={10} />
              <span>{activeSection?.label}</span>
              <CaretRight size={10} />
              <span className="text-foreground font-medium">{activeArticle?.title}</span>
            </div>

            {/* Article header */}
            <div className="mb-6">
              <h1 className="text-2xl sm:text-3xl font-extrabold text-foreground mb-2">{activeArticle?.title}</h1>
              <div className="flex items-center gap-2">
                <span className="text-xs px-2 py-0.5 rounded-full font-medium text-cyan-700 bg-cyan-50 border border-cyan-200">
                  {activeSection?.label}
                </span>
              </div>
            </div>

            {/* Article content */}
            <div className="prose-sm max-w-none">
              {activeArticle?.body}
            </div>

            {/* Article navigation */}
            <div className="mt-12 pt-6 border-t border-border/40 grid grid-cols-2 gap-4">
              {(() => {
                const all = flatArticles()
                const idx = all.findIndex(a => a.id === activeArticleId)
                const prev = idx > 0 ? all[idx - 1] : null
                const next = idx < all.length - 1 ? all[idx + 1] : null
                return (
                  <>
                    {prev ? (
                      <button onClick={() => navigate(prev.sectionId, prev.id)} className="flex items-center gap-2 p-3 rounded-xl border border-border/60 hover:border-cyan-300 hover:bg-cyan-50/50 transition-all text-left group">
                        <ArrowLeft size={16} className="text-muted-foreground group-hover:text-cyan-600 flex-shrink-0" />
                        <div>
                          <p className="text-xs text-muted-foreground">Anterior</p>
                          <p className="text-sm font-medium text-foreground group-hover:text-cyan-700 line-clamp-1">{prev.title}</p>
                        </div>
                      </button>
                    ) : <div />}
                    {next ? (
                      <button onClick={() => navigate(next.sectionId, next.id)} className="flex items-center gap-2 p-3 rounded-xl border border-border/60 hover:border-cyan-300 hover:bg-cyan-50/50 transition-all text-right justify-end group">
                        <div>
                          <p className="text-xs text-muted-foreground">Próximo</p>
                          <p className="text-sm font-medium text-foreground group-hover:text-cyan-700 line-clamp-1">{next.title}</p>
                        </div>
                        <ArrowRight size={16} className="text-muted-foreground group-hover:text-cyan-600 flex-shrink-0" />
                      </button>
                    ) : <div />}
                  </>
                )
              })()}
            </div>

            {/* Contact CTA */}
            <div className="mt-10 p-6 rounded-2xl bg-gradient-to-br from-slate-50 to-cyan-50 border border-border/60 text-center">
              <p className="text-sm font-semibold text-foreground mb-1">Ainda tem dúvidas?</p>
              <p className="text-xs text-muted-foreground mb-4">Nossa equipe responde em até 24 horas úteis.</p>
              <div className="flex flex-col sm:flex-row gap-3 justify-center">
                <a
                  href="mailto:contato@vnone.com.br"
                  className="inline-flex items-center justify-center gap-2 h-9 px-4 rounded-lg font-semibold text-xs text-white transition-all"
                  style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
                >
                  <Envelope size={13} weight="fill" />
                  Enviar e-mail
                </a>
                <a
                  href="https://wa.me/5581984451243"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 h-9 px-4 rounded-lg font-semibold text-xs border-2 transition-all"
                  style={{ borderColor: '#25d366', color: '#25d366' }}
                >
                  <WhatsappLogo size={13} weight="fill" />
                  WhatsApp
                </a>
              </div>
            </div>
          </div>
        </main>
      </div>
    </PublicLayout>
  )
}
