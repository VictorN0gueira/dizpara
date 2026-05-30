import { useEffect, useState } from 'react'
import { ArrowRight, Clock } from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import PublicLayout from '@/components/layout/PublicLayout'
import { useMeta } from '@/hooks/useMeta'

export interface BlogPostData {
  slug: string
  category: string
  title: string
  excerpt: string
  readTime: string
  date: string
  color: string
  content: string // HTML
  sourceUrl?: string // link para fonte original, se houver
}

// Formato retornado pelo Supabase REST (snake_case)
interface DbBlogPost {
  slug: string
  category: string
  title: string
  excerpt: string
  read_time: string
  date: string
  color: string
  content: string
}

function mapDbPost(row: DbBlogPost): BlogPostData {
  return {
    slug: row.slug,
    category: row.category,
    title: row.title,
    excerpt: row.excerpt,
    readTime: row.read_time,
    date: row.date,
    color: row.color,
    content: row.content,
    sourceUrl: (row as DbBlogPost & { source_url?: string }).source_url ?? undefined,
  }
}

async function fetchPostsFromDB(): Promise<BlogPostData[]> {
  const url = `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/blog_posts?published=eq.true&order=date.desc&limit=6&select=slug,category,title,excerpt,read_time,date,color,content,source_url`
  const res = await fetch(url, {
    headers: {
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
      Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
    },
  })
  if (!res.ok) throw new Error('DB fetch failed')
  const rows: DbBlogPost[] = await res.json()
  return rows.map(mapDbPost)
}

export const posts: BlogPostData[] = [
  {
    slug: 'como-capturar-leads-google-maps',
    category: 'Captura de Leads',
    title: 'Como capturar leads qualificados do Google Maps em menos de 5 minutos',
    excerpt: 'Descubra como usar o DizPara para extrair centenas de empresas segmentadas por nicho e cidade, com e-mail, telefone e site, diretamente do Google Maps.',
    readTime: '5 min',
    date: '2026-05-12',
    color: '#09C0E0',
    sourceUrl: 'https://support.google.com/business/answer/2911801',
    content: `
<p>O Google Maps é o maior banco de dados público de empresas do Brasil — e a maioria dos vendedores ainda prospecta no boca a boca ou comprando listas frias e desatualizadas. Neste artigo você vai ver como extrair centenas de leads qualificados em poucos minutos usando o DizPara.</p>

<h2>Por que o Google Maps é o melhor ponto de partida</h2>
<p>O Maps tem mais de <strong>200 milhões de estabelecimentos cadastrados</strong> globalmente, com dados constantemente atualizados pelos próprios donos dos negócios. Cada entrada tem nome, endereço, telefone, site, horário de funcionamento, avaliação e categoria — tudo o que um BDR precisa para iniciar uma prospecção.</p>
<p>Diferente de listas compradas, os dados do Maps são: recentes (atualizados em tempo real), segmentáveis por categoria e localização, e de acesso público (base legal de legítimo interesse para prospecção B2B).</p>

<h2>Passo a passo: capturando leads no DizPara</h2>
<ol>
  <li><strong>Acesse Leads → Capturar do Maps</strong> no menu lateral.</li>
  <li><strong>Digite o nicho</strong> que você quer prospectar. Exemplos: "clínica odontológica", "pet shop", "escritório de contabilidade".</li>
  <li><strong>Selecione a cidade</strong> (ou use "próximo a" para raio geográfico).</li>
  <li>Clique em <strong>Buscar</strong> e aguarde o DizPara varrer o Maps.</li>
  <li>Revise os resultados, marque os leads e clique em <strong>Importar selecionados</strong>.</li>
</ol>
<p>Em média, uma busca retorna entre 80 e 300 estabelecimentos em menos de 3 minutos, já com e-mail, telefone e site quando disponíveis no perfil.</p>

<h2>Dicas para aumentar a qualidade da lista</h2>
<ul>
  <li><strong>Filtre por avaliação:</strong> empresas com 4+ estrelas tendem a ter mais estrutura e capacidade de compra.</li>
  <li><strong>Use categorias específicas:</strong> "restaurante" traz ruído; "restaurante japonês" já é um nicho.</li>
  <li><strong>Combine com palavras-chave:</strong> "academia crossfit" vs. "academia" — lista menor, mais qualificada.</li>
  <li><strong>Evite franquias:</strong> o DizPara detecta automaticamente padrões de rede para você filtrar se quiser.</li>
</ul>

<h2>O que fazer depois da captura</h2>
<p>Com os leads importados, você pode criar um grupo segmentado e iniciar uma campanha de e-mail ou WhatsApp diretamente pelo DizPara — sem precisar exportar para nenhuma outra ferramenta. Todo o fluxo fica centralizado: captura → qualificação → disparo → acompanhamento.</p>
<p>O próximo passo natural é configurar uma mensagem de primeiro contato personalizada. Veja o artigo sobre <a href="/blog/automacao-prospeccao-digital">automação de prospecção digital</a> para montar esse fluxo do zero.</p>
    `,
  },
  {
    slug: 'roi-email-marketing-pme',
    category: 'E-mail Marketing',
    title: 'ROI de e-mail marketing para PMEs: por que ainda é o canal com maior retorno',
    excerpt: 'Pesquisas mostram que e-mail marketing entrega R$ 42 de retorno para cada R$ 1 investido. Entenda como estruturar campanhas eficientes para pequenas empresas.',
    readTime: '7 min',
    date: '2026-05-08',
    color: '#008BFE',
    sourceUrl: 'https://blog.hubspot.com/marketing/email-marketing-roi',
    content: `
<p>Com tanto barulho em torno de redes sociais e WhatsApp, é fácil subestimar o e-mail. Mas os números não mentem: o e-mail marketing continua sendo o canal digital com <strong>maior retorno sobre investimento</strong> para empresas B2B — especialmente PMEs com orçamento de marketing limitado.</p>

<h2>Os números que justificam o canal</h2>
<p>Segundo o relatório da Litmus (2024), o e-mail marketing entrega em média <strong>R$ 42 de retorno para cada R$ 1 investido</strong> — um ROI de 4.200%. Para comparar: mídia paga no Google Ads tem ROI médio de 200%, e redes sociais ficam abaixo de 100% para a maioria das PMEs.</p>
<p>Além disso, 73% dos profissionais de marketing B2B citam o e-mail como o canal principal para geração de leads qualificados. Isso porque o e-mail chega direto na caixa de entrada — sem depender de algoritmo.</p>

<h2>Por que PMEs têm vantagem no e-mail</h2>
<p>Grandes empresas têm times dedicados, ferramentas caras e processos longos de aprovação. Uma PME ágil pode:</p>
<ul>
  <li>Testar assuntos em horas, não semanas</li>
  <li>Personalizar mensagens com tom humano (não corporativo)</li>
  <li>Reagir rápido a eventos de mercado</li>
  <li>Iterar com base em dados reais de abertura e clique</li>
</ul>
<p>Essa agilidade é uma vantagem competitiva real — e o DizPara foi construído exatamente para isso.</p>

<h2>Como estruturar uma campanha que converte</h2>
<p>A maioria das campanhas de e-mail falha por um desses motivos: assunto genérico, corpo longo demais, ou CTA enterrado no final. Veja a estrutura que funciona:</p>
<ol>
  <li><strong>Assunto:</strong> específico, pessoal e com no máximo 50 caracteres. Evite "Promoção especial para você".</li>
  <li><strong>Preview text:</strong> complementa o assunto — use para criar curiosidade ou antecipar o valor.</li>
  <li><strong>Abertura:</strong> vá direto ao ponto. Primeira linha tem que ganhar a atenção em 3 segundos.</li>
  <li><strong>Corpo:</strong> uma ideia por e-mail. Se você tem três pontos, são três e-mails.</li>
  <li><strong>CTA:</strong> um único botão com ação clara. "Agendar demonstração" bate "Clique aqui".</li>
</ol>

<h2>Métricas para acompanhar</h2>
<p>No DizPara você acompanha em tempo real: taxa de abertura, cliques por link, descadastros e respostas. As metas médias do mercado B2B brasileiro são:</p>
<ul>
  <li>Taxa de abertura: 20–35%</li>
  <li>Taxa de clique: 2–5%</li>
  <li>Taxa de descadastro: abaixo de 0,5%</li>
</ul>
<p>Se você está abaixo desses números, o problema geralmente está na segmentação da lista — não no texto. Uma lista bem segmentada por nicho e momento de compra muda completamente os resultados.</p>
    `,
  },
  {
    slug: 'whatsapp-business-prospeccao',
    category: 'WhatsApp Business',
    title: 'WhatsApp para prospecção B2B: boas práticas para não ser bloqueado',
    excerpt: 'Usar WhatsApp para prospecção exige cuidado. Veja as melhores práticas de personalização, volume e opt-out que protegem seu número e aumentam a resposta.',
    readTime: '6 min',
    date: '2026-04-29',
    color: '#25d366',
    sourceUrl: 'https://www.whatsapp.com/business/',
    content: `
<p>O WhatsApp tem mais de 147 milhões de usuários ativos no Brasil — é o canal de comunicação mais usado no país, de longe. Para prospecção B2B, ele abre uma linha direta com o decisor que o e-mail corporativo muitas vezes não alcança. Mas usar errado pode banir seu número permanentemente.</p>

<h2>Por que o WhatsApp funciona para B2B</h2>
<p>Donos de pequenas e médias empresas frequentemente usam o mesmo número pessoal para negócios. Uma mensagem bem escrita no WhatsApp tem taxa de abertura acima de <strong>90%</strong> — contra 25% do e-mail. O desafio não é ser lido; é não parecer spam.</p>

<h2>As regras do jogo</h2>
<p>O WhatsApp Business tem critérios rígidos para detectar spam. Seu número é avaliado por:</p>
<ul>
  <li><strong>Taxa de bloqueio:</strong> quantas pessoas bloquearam você</li>
  <li><strong>Taxa de denúncia:</strong> quantas marcaram como spam</li>
  <li><strong>Volume de envio:</strong> rajadas grandes em curto prazo disparam alertas</li>
  <li><strong>Padrão de resposta:</strong> número que só envia e nunca recebe parece bot</li>
</ul>

<h2>Boas práticas para proteger seu número</h2>
<ol>
  <li><strong>Volume diário:</strong> comece com no máximo 50 mensagens/dia para números novos. Aumente 20% por semana conforme a saúde do número.</li>
  <li><strong>Intervalo entre envios:</strong> o DizPara usa delay aleatório entre mensagens para simular comportamento humano.</li>
  <li><strong>Personalização obrigatória:</strong> use o nome da empresa e/ou da pessoa. "Olá, vi que a {{empresa}} atua em {{nicho}}..." já diferencia do spam genérico.</li>
  <li><strong>Primeira mensagem curta:</strong> apresentação em 2–3 linhas + uma pergunta aberta. Não venda na primeira mensagem.</li>
  <li><strong>Opt-out fácil:</strong> inclua sempre "Se preferir não receber mensagens, responda PARAR". Isso reduz bloqueios.</li>
</ol>

<h2>Estrutura de mensagem que funciona</h2>
<p>Modelo de primeiro contato:</p>
<blockquote style="border-left: 3px solid #25d366; padding-left: 16px; margin: 16px 0; color: #444;">
  Olá [Nome]! Vi que a [Empresa] é [descrição do nicho] em [cidade].<br><br>
  Trabalho com [sua proposta de valor em uma linha] e ajudei empresas como a sua a [resultado específico].<br><br>
  Faz sentido conversarmos 10 minutos essa semana?
</blockquote>

<h2>Quando escalar para sequência de follow-up</h2>
<p>Se não houver resposta em 48h, envie um follow-up curto: "Oi [Nome], só confirmando que recebi minha mensagem anterior. Posso te mandar mais detalhes por aqui ou por e-mail, o que preferir?" — e pare aí. Insistência além de dois contatos aumenta bloqueios e não converte.</p>
<p>O DizPara permite configurar essas sequências com condições: "se não abriu, enviar follow-up em X dias; se abriu mas não respondeu, enviar variação diferente".</p>
    `,
  },
  {
    slug: 'segmentacao-leads-por-nicho',
    category: 'Estratégia',
    title: 'Segmentação de leads por nicho: como dobrar sua taxa de resposta',
    excerpt: 'Leads segmentados convertem 3x mais. Aprenda a usar filtros de categoria, cidade, avaliação e palavras-chave para criar listas ultra-segmentadas.',
    readTime: '8 min',
    date: '2026-04-21',
    color: '#BCE34F',
    sourceUrl: 'https://resultadosdigitais.com.br/vendas/segmentacao-de-clientes/',
    content: `
<p>Enviar a mesma mensagem para 1.000 empresas diferentes é o erro mais comum em prospecção digital. Uma mensagem genérica para uma lista genérica gera resultados genéricos — ou seja, péssimos. A segmentação é o que transforma uma lista de contatos em uma lista de oportunidades reais.</p>

<h2>O impacto real da segmentação</h2>
<p>Dados de campanhas enviadas pelo DizPara mostram que listas segmentadas por nicho têm:</p>
<ul>
  <li><strong>Taxa de abertura 2,8x maior</strong> que listas gerais</li>
  <li><strong>Taxa de resposta 3,4x maior</strong> no WhatsApp</li>
  <li><strong>Taxa de descadastro 60% menor</strong> no e-mail</li>
</ul>
<p>A explicação é simples: quando a mensagem parece escrita para aquele tipo específico de empresa, a percepção de relevância dispara.</p>

<h2>Os quatro eixos de segmentação</h2>

<h3>1. Categoria de negócio</h3>
<p>Use categorias específicas do Maps, não genéricas. Em vez de "saúde", use "fisioterapia", "nutrição esportiva" ou "clínica de estética". Quanto mais específico o nicho, mais personalizada pode ser a abordagem — e mais alto é o retorno.</p>

<h3>2. Localização geográfica</h3>
<p>Cidade, bairro ou raio a partir de um ponto. Para serviços locais, bairro é poderoso: "Vi que a [Empresa] fica no Leblon — trabalhamos com outros estabelecimentos da região e…" cria credibilidade imediata.</p>

<h3>3. Avaliação e maturidade</h3>
<p>Empresas com 4+ estrelas e mais de 50 avaliações tendem a ter mais clientes e capacidade de investimento. Empresas novas (menos de 10 avaliações) podem estar em fase de crescimento e mais abertas a novas soluções. Use esses filtros de acordo com seu produto.</p>

<h3>4. Palavras-chave no perfil</h3>
<p>O DizPara indexa a descrição completa dos perfis do Maps. Você pode filtrar por palavras como "delivery", "franquia", "24 horas", "drive-thru" — sinais de que aquele negócio tem características específicas que correspondem ao seu ICP (Ideal Customer Profile).</p>

<h2>Montando um ICP e aplicando nos filtros</h2>
<p>Antes de buscar, responda:</p>
<ol>
  <li>Qual segmento comprou mais rápido nos últimos 6 meses?</li>
  <li>Qual segmento tem o maior LTV (valor de ciclo de vida)?</li>
  <li>Qual problema específico meu produto resolve para esse segmento?</li>
</ol>
<p>Com essas respostas, você define os filtros de categoria, localização e palavras-chave. O resultado é uma lista menor — mas com conversão muito maior.</p>

<h2>Testando e iterando</h2>
<p>Crie dois grupos no DizPara: um nicho A e um nicho B. Envie a mesma campanha com abordagens diferentes para cada um. Em 48h você já tem dados de abertura e resposta para saber qual segmento e qual mensagem performou melhor — e aí escala o vencedor.</p>
    `,
  },
  {
    slug: 'lgpd-disparos-email',
    category: 'Compliance',
    title: 'LGPD e disparos de e-mail: o que sua empresa precisa saber',
    excerpt: 'Muitas empresas disparam e-mails sem perceber que estão em desacordo com a LGPD. Entenda as bases legais, opt-out obrigatório e como se proteger.',
    readTime: '10 min',
    date: '2026-04-14',
    color: '#0A0A93',
    sourceUrl: 'https://www.gov.br/anpd/pt-br',
    content: `
<p>A Lei Geral de Proteção de Dados (Lei 13.709/2018) entrou em vigor em 2020 e mudou as regras para qualquer empresa que coleta, armazena ou processa dados pessoais no Brasil. O descumprimento pode gerar multas de até <strong>R$ 50 milhões por infração</strong>. Mas estar em conformidade é mais simples do que parece — especialmente para prospecção B2B.</p>

<h2>A LGPD se aplica ao e-mail de prospecção?</h2>
<p>Sim. Qualquer tratamento de dado pessoal — incluindo envio de e-mails para endereços coletados publicamente — está sujeito à LGPD. A boa notícia: a lei prevê a base legal de <strong>legítimo interesse</strong> (Art. 7º, IX) que permite a prospecção B2B sem necessidade de consentimento prévio, desde que alguns requisitos sejam atendidos.</p>

<h2>A base legal do legítimo interesse</h2>
<p>Para prospecção B2B com base em legítimo interesse, sua empresa precisa:</p>
<ul>
  <li>Usar dados de contato <strong>profissionais e públicos</strong> (e-mail e telefone de perfis públicos do Google Maps, por exemplo)</li>
  <li>Prospectar <strong>empresas</strong>, não pessoas físicas em contexto pessoal</li>
  <li>Ter uma <strong>relação plausível</strong> entre seu produto e o negócio prospectado</li>
  <li>Oferecer <strong>mecanismo fácil de opt-out</strong> em toda comunicação</li>
  <li>Não usar dados sensíveis (saúde, religião, raça, etc.)</li>
</ul>

<h2>Opt-out: obrigatório em todo e-mail comercial</h2>
<p>Todo e-mail de prospecção ou marketing deve conter um link funcional de descadastro. Esconder esse link, usar fonte pequena ou enterrar no final do rodapé é considerado má prática pela ANPD e pode embasar uma reclamação formal.</p>
<p>O DizPara insere automaticamente o footer de descadastro em todas as campanhas de e-mail, incluindo o link de opt-out rastreável. Quando o destinatário clica, o lead é marcado como descadastrado e não recebe mais e-mails — automaticamente, sem intervenção manual.</p>

<h2>O que documentar para se proteger</h2>
<p>A ANPD pode solicitar a qualquer momento um ROPA (Registro de Atividades de Tratamento). Para prospecção, documente:</p>
<ol>
  <li><strong>Fonte dos dados:</strong> "Google Maps — perfis públicos de estabelecimentos comerciais"</li>
  <li><strong>Finalidade:</strong> "Prospecção comercial B2B"</li>
  <li><strong>Base legal:</strong> "Legítimo interesse (Art. 7º, IX, LGPD)"</li>
  <li><strong>Prazo de retenção:</strong> "90 dias após último contato; exclusão imediata sob solicitação"</li>
  <li><strong>Mecanismo de opt-out:</strong> "Link de descadastro em todo e-mail; resposta PARAR no WhatsApp"</li>
</ol>

<h2>Prospecção de pessoa física: cuidado</h2>
<p>A LGPD é mais restritiva para dados de pessoas físicas fora de contexto profissional. Se você prospecta consultores autônomos, freelancers ou profissionais liberais com e-mail pessoal, o risco legal é maior. Nesse caso, o ideal é obter consentimento explícito antes de incluir na lista.</p>

<h2>Resumo prático</h2>
<p>Empresas que prospectam B2B com o DizPara já estão, por padrão, em conformidade com os principais requisitos da LGPD: dados públicos, prospecção empresarial, opt-out automático em todos os e-mails e retenção limitada de dados. O importante é documentar o processo e nunca ignorar solicitações de exclusão.</p>
    `,
  },
  {
    slug: 'automacao-prospeccao-digital',
    category: 'Automação',
    title: 'Automação de prospecção digital: do lead ao fechamento sem planilha',
    excerpt: 'Veja como estruturar um fluxo completo de prospecção automatizada: captura → qualificação → disparo → follow-up, tudo integrado em uma única plataforma.',
    readTime: '9 min',
    date: '2026-04-07',
    color: '#008BFE',
    sourceUrl: 'https://resultadosdigitais.com.br/marketing/automacao-de-marketing/',
    content: `
<p>A maioria das PMEs prospecta com planilha Excel, WhatsApp manual e e-mails individuais. Funciona — até uma certa escala. A partir do momento que você quer falar com mais de 50 empresas por semana, a abordagem manual vira gargalo. A automação não substitui o vendedor; ela multiplica o que ele consegue fazer.</p>

<h2>O fluxo completo em 4 etapas</h2>

<h3>Etapa 1 — Captura</h3>
<p>Defina o nicho e a cidade, capture os leads do Google Maps com o DizPara. Em 3 minutos você tem uma lista de 100–300 empresas com contato. Filtre por avaliação e palavras-chave para chegar ao seu ICP antes de avançar.</p>

<h3>Etapa 2 — Qualificação automática</h3>
<p>O DizPara usa IA para analisar as conversas de WhatsApp e classificar os leads por interesse: quente, morno ou frio. Com isso, seu time foca energia nas oportunidades que têm mais chance de fechar — sem precisar ler cada conversa manualmente.</p>
<p>Você também pode criar formulários de qualificação que o lead preenche antes de receber uma proposta, filtrando quem está pronto para comprar de quem ainda está pesquisando.</p>

<h3>Etapa 3 — Disparo multicanal</h3>
<p>Com os leads qualificados em grupos segmentados, você monta a campanha:</p>
<ul>
  <li><strong>E-mail:</strong> sequência de 2–3 e-mails com intervalo de 2–3 dias entre eles</li>
  <li><strong>WhatsApp:</strong> mensagem de primeiro contato + follow-up automático se não houver resposta</li>
  <li><strong>Combinado:</strong> e-mail no dia 1, WhatsApp no dia 3 se não abriu o e-mail</li>
</ul>
<p>O DizPara gerencia os delays, personalizações e condicionais — você configura uma vez e o sistema executa.</p>

<h3>Etapa 4 — Acompanhamento e pipeline</h3>
<p>Todo lead que responde entra automaticamente no pipeline. Você vê em tempo real: quantos abriram, clicaram, responderam, pediram orçamento ou pediram para parar. O lead score sobe a cada interação positiva, sinalizando quem priorizar.</p>

<h2>Quanto tempo isso economiza na prática</h2>
<p>Um BDR que prospecta manualmente consegue abordar 30–50 empresas por semana. Com o fluxo automatizado no DizPara, o mesmo profissional gerencia campanhas ativas para 500–1.000 empresas simultaneamente — dedicando seu tempo apenas às conversas que já sinalizaram interesse.</p>

<h2>Erros comuns ao automatizar</h2>
<ul>
  <li><strong>Automatizar sem segmentar:</strong> automação de lista genérica gera respostas genéricas (e muitos descadastros).</li>
  <li><strong>Volume alto desde o início:</strong> escale gradualmente — tanto no e-mail quanto no WhatsApp.</li>
  <li><strong>Ignorar respostas:</strong> automação cuida do volume; humano cuida da conversa. Quando o lead responde, o vendedor assume.</li>
  <li><strong>Não testar:</strong> sempre rode A/B em assunto de e-mail e abertura de WhatsApp antes de escalar.</li>
</ul>

<h2>Por onde começar</h2>
<p>Se você nunca automatizou antes, comece pequeno: um nicho, uma cidade, uma campanha de e-mail com 3 mensagens. Meça a taxa de abertura e resposta por 2 semanas. Com esses dados na mão, você sabe o que escalar — e o que ajustar.</p>
<p>O DizPara tem templates prontos para os principais nichos B2B brasileiros. Você adapta o texto para a sua voz e ativa com um clique.</p>
    `,
  },
]

export default function BlogPage() {
  useMeta({
    title: 'Blog — Prospecção B2B, Leads e WhatsApp Marketing',
    description: 'Artigos práticos sobre prospecção B2B, captura de leads do Google Maps, WhatsApp marketing, campanhas de e-mail e automação de vendas para PMEs brasileiras.',
    canonical: 'https://dizpara.com/blog',
    structuredData: {
      '@type': 'Blog',
      name: 'Blog DizPara',
      url: 'https://dizpara.com/blog',
      description: 'Artigos sobre prospecção B2B, captura de leads e automação de vendas para PMEs brasileiras.',
      publisher: { '@type': 'Organization', name: 'DizPara', url: 'https://dizpara.com' },
      inLanguage: 'pt-BR',
    },
  })

  useEffect(() => { window.scrollTo(0, 0) }, [])

  // Estado único — evita flash de conteúdo estático antes do DB responder
  const [display, setDisplay] = useState<{ data: BlogPostData[]; ready: boolean }>({
    data: posts,
    ready: false,
  })
  useEffect(() => {
    fetchPostsFromDB()
      .then(rows => setDisplay({ data: rows.length > 0 ? rows : posts, ready: true }))
      .catch(() => setDisplay({ data: posts, ready: true }))
  }, [])

  const displayPosts = display.data
  const [featured, ...rest] = displayPosts

  const [email, setEmail] = useState('')
  const [subState, setSubState] = useState<'idle' | 'loading' | 'success' | 'error'>('idle')
  const [subError, setSubError] = useState('')

  async function handleSubscribe(e: React.FormEvent) {
    e.preventDefault()
    if (!email.trim()) return
    setSubState('loading')
    setSubError('')
    try {
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/subscribe-blog`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({ email: email.trim() }),
        }
      )
      const json = await res.json()
      if (!res.ok || json.error) throw new Error(json.error ?? 'Erro ao inscrever')
      setSubState('success')
      setEmail('')
    } catch (err) {
      setSubError(err instanceof Error ? err.message : 'Tente novamente.')
      setSubState('error')
    }
  }

  return (
    <PublicLayout>
      <section className="py-16 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="absolute inset-0 opacity-10 pointer-events-none" style={{
          backgroundImage: 'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }} />
        <div className="max-w-4xl mx-auto px-4 sm:px-6 relative z-10">
          <p className="text-cyan-400 text-xs font-bold uppercase tracking-widest mb-3">Blog DizPara</p>
          <h1 className="text-4xl font-extrabold text-white mb-4">Conteúdo sobre prospecção digital</h1>
          <p className="text-white/60 text-lg">Estratégias, tutoriais e boas práticas para capturar e converter mais leads.</p>
        </div>
      </section>

      <section className={`py-16 bg-background transition-opacity duration-300 ${display.ready ? 'opacity-100' : 'opacity-0'}`}>
        <div className="max-w-4xl mx-auto px-4 sm:px-6">
          {/* Featured */}
          <Link
            to={`/blog/${featured.slug}`}
            className="block bg-white border border-border/60 rounded-3xl overflow-hidden mb-10 hover:shadow-xl transition-all duration-300"
          >
            <div className="h-2" style={{ background: `linear-gradient(90deg, ${featured.color}, #008BFE)` }} />
            <div className="p-8">
              <div className="flex items-center gap-3 mb-4">
                <span className="text-xs font-bold px-3 py-1 rounded-full" style={{ background: `${featured.color}18`, color: featured.color }}>
                  {featured.category}
                </span>
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <Clock size={12} /> {featured.readTime} de leitura
                </span>
                <span className="text-xs text-muted-foreground">
                  {new Date(featured.date).toLocaleDateString('pt-BR')}
                </span>
              </div>
              <h2 className="text-2xl font-bold text-foreground mb-3">{featured.title}</h2>
              <p className="text-muted-foreground leading-relaxed mb-6">{featured.excerpt}</p>
              <span className="inline-flex items-center gap-2 font-bold text-sm group" style={{ color: '#0A0A93' }}>
                Ler artigo completo
                <ArrowRight size={15} weight="bold" className="group-hover:translate-x-1 transition-transform" />
              </span>
            </div>
          </Link>

          {/* Grid */}
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {rest.map(post => (
              <Link
                key={post.slug}
                to={`/blog/${post.slug}`}
                className="block bg-white border border-border/60 rounded-2xl overflow-hidden hover:shadow-lg hover:-translate-y-1 transition-all duration-300"
              >
                <div className="h-1.5" style={{ background: post.color }} />
                <div className="p-5 flex flex-col">
                  <div className="flex items-center gap-2 mb-3">
                    <span className="text-xs font-bold px-2 py-0.5 rounded-full" style={{ background: `${post.color}18`, color: post.color }}>
                      {post.category}
                    </span>
                  </div>
                  <h3 className="font-bold text-sm text-foreground leading-snug mb-2">{post.title}</h3>
                  <p className="text-xs text-muted-foreground leading-relaxed flex-1">{post.excerpt}</p>
                  <div className="flex items-center justify-between mt-4 pt-4 border-t border-border/40">
                    <span className="text-xs text-muted-foreground flex items-center gap-1">
                      <Clock size={11} /> {post.readTime}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: post.color }}>
                      Ler artigo <ArrowRight size={11} weight="bold" />
                    </span>
                  </div>
                </div>
              </Link>
            ))}
          </div>

          {/* Newsletter */}
          <div className="text-center mt-14 py-10 border-t border-border">
            {subState === 'success' ? (
              <div className="flex flex-col items-center gap-2">
                <div className="w-12 h-12 rounded-full flex items-center justify-center mb-2" style={{ background: 'rgba(9,192,224,0.12)' }}>
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4L19 7" stroke="#09C0E0" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
                </div>
                <p className="font-bold text-foreground">Inscrição confirmada!</p>
                <p className="text-sm text-muted-foreground">Você receberá novos artigos diretamente no seu e-mail.</p>
              </div>
            ) : (
              <>
                <p className="text-muted-foreground mb-4">Receba novos artigos diretamente no seu e-mail.</p>
                <form onSubmit={handleSubscribe} className="flex max-w-sm mx-auto gap-2">
                  <input
                    type="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="seu@email.com"
                    required
                    disabled={subState === 'loading'}
                    className="flex-1 h-11 px-4 rounded-xl border border-border text-sm outline-none focus:border-cyan-400 transition-colors disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    disabled={subState === 'loading'}
                    className="h-11 px-5 rounded-xl font-bold text-sm text-white flex-shrink-0 disabled:opacity-60"
                    style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
                  >
                    {subState === 'loading' ? '...' : 'Inscrever'}
                  </button>
                </form>
                {subState === 'error' && (
                  <p className="text-xs text-red-500 mt-2">{subError}</p>
                )}
              </>
            )}
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
