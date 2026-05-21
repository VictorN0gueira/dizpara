export interface CampaignTemplate {
  id: string
  name: string
  category: string
  channel: 'email' | 'whatsapp'
  subject?: string
  body: string
  tags?: string[]
}

export const CAMPAIGN_TEMPLATES: CampaignTemplate[] = [
  // ── Restaurante / Alimentação ──────────────────────────────────────────────
  {
    id: 'rest-promo-email',
    name: 'Promoção do dia',
    category: 'Restaurante',
    channel: 'email',
    subject: '🍽️ Oferta especial de hoje — só até meia-noite!',
    body: `<p>Olá, {{nome}}!</p>
<p>Hoje temos uma oferta especial no cardápio que você não pode perder:</p>
<p><strong>🎉 [Descreva seu prato / combo / promoção aqui]</strong></p>
<p>Válido somente hoje, das [horário] até meia-noite. Reserve sua mesa agora!</p>
<p>📞 [Seu telefone] | 📍 [Seu endereço]</p>
<p>Até logo,<br><strong>[Nome do restaurante]</strong></p>`,
    tags: ['restaurante', 'promoção'],
  },
  {
    id: 'rest-promo-wa',
    name: 'Promoção relâmpago',
    category: 'Restaurante',
    channel: 'whatsapp',
    body: `Oi, {{nome}}! 🍽️

Hoje temos uma promoção especial pra você:

👉 *[Nome do prato/combo]* por apenas *R$ [valor]*

Válido somente hoje até às [horário].

Reservas: [número] ou venha direto! 📍 [endereço]

_[Nome do restaurante]_`,
  },

  // ── Clínica / Saúde ────────────────────────────────────────────────────────
  {
    id: 'saude-lembrete-email',
    name: 'Lembrete de consulta',
    category: 'Clínica / Saúde',
    channel: 'email',
    subject: 'Lembrete: sua consulta está próxima 🗓️',
    body: `<p>Olá, {{nome}}!</p>
<p>Passando para lembrar que você tem uma consulta agendada com a <strong>[Nome da clínica]</strong>:</p>
<ul>
  <li>📅 <strong>Data:</strong> [data]</li>
  <li>⏰ <strong>Horário:</strong> [horário]</li>
  <li>👨‍⚕️ <strong>Especialidade:</strong> [especialidade]</li>
</ul>
<p>Caso precise remarcar, entre em contato com até 24h de antecedência pelo telefone <strong>[telefone]</strong> ou responda este e-mail.</p>
<p>Cuide-se!<br><strong>[Nome da clínica]</strong></p>`,
  },
  {
    id: 'saude-captacao-wa',
    name: 'Captação de novos pacientes',
    category: 'Clínica / Saúde',
    channel: 'whatsapp',
    body: `Olá, {{nome}}! 👋

Somos a *[Nome da clínica]*, especializada em *[área]*.

Temos horários disponíveis esta semana para:
✅ [Serviço 1]
✅ [Serviço 2]
✅ [Serviço 3]

Quer agendar uma consulta? É só responder esta mensagem! 😊

📍 [Endereço] | ☎️ [Telefone]`,
  },

  // ── Advocacia / Jurídico ───────────────────────────────────────────────────
  {
    id: 'jur-proposta-email',
    name: 'Proposta de serviços',
    category: 'Advocacia',
    channel: 'email',
    subject: 'Proposta de serviços jurídicos — [Nome do escritório]',
    body: `<p>Prezado(a) {{nome}},</p>
<p>Conforme nosso contato, encaminho a proposta de serviços do escritório <strong>[Nome do escritório]</strong>.</p>
<p>Somos especializados em:</p>
<ul>
  <li>[Área de atuação 1]</li>
  <li>[Área de atuação 2]</li>
  <li>[Área de atuação 3]</li>
</ul>
<p>Nossa equipe está disponível para uma consulta inicial gratuita para avaliar o seu caso. Entre em contato pelo telefone <strong>[telefone]</strong> ou responda este e-mail para agendar.</p>
<p>Atenciosamente,<br><strong>[Nome do advogado(a)]</strong><br>[OAB nº xxxxxx]</p>`,
  },

  // ── Comércio / Varejo ──────────────────────────────────────────────────────
  {
    id: 'varejo-liquidacao-email',
    name: 'Liquidação / Queima de estoque',
    category: 'Comércio',
    channel: 'email',
    subject: '🔥 Liquidação imperdível — até [X]% de desconto!',
    body: `<p>Oi, {{nome}}!</p>
<p>Chegou a hora de renovar! Nossa <strong>liquidação de [mês/temporada]</strong> começa AGORA:</p>
<p style="font-size:1.5em;text-align:center;font-weight:bold;">🏷️ ATÉ [X]% OFF em toda a loja</p>
<p>Promoção válida de [data início] a [data fim] ou enquanto durar o estoque.</p>
<p>Não perca! Clique para ver os destaques → [link]</p>
<p>Abraços,<br><strong>[Nome da loja]</strong></p>`,
  },
  {
    id: 'varejo-liquidacao-wa',
    name: 'Promoção flash',
    category: 'Comércio',
    channel: 'whatsapp',
    body: `Oi {{nome}}! 🛍️

*PROMOÇÃO RELÂMPAGO* na [Nome da loja]!

🔥 Até *[X]% de desconto* em [produtos/categorias]
⏰ Válido apenas hoje, das [hora] até as [hora]

👉 [link do site ou catálogo]

Ou venha pessoalmente: 📍 [endereço]

_Não perca essa chance!_`,
  },

  // ── Serviços Gerais ────────────────────────────────────────────────────────
  {
    id: 'servicos-followup-wa',
    name: 'Follow-up pós-orçamento',
    category: 'Serviços',
    channel: 'whatsapp',
    body: `Olá, {{nome}}! Como você está? 😊

Passando para saber se você teve a oportunidade de analisar o orçamento que enviamos para *[serviço]*.

Caso tenha alguma dúvida ou queira ajustar algo, estamos à disposição!

Podemos agendar um horário para conversar melhor? 📅

_[Seu nome] — [Empresa]_`,
  },
  {
    id: 'servicos-boas-vindas-email',
    name: 'Boas-vindas novo cliente',
    category: 'Serviços',
    channel: 'email',
    subject: 'Bem-vindo(a) à [Nome da empresa]! 🎉',
    body: `<p>Olá, {{nome}}!</p>
<p>Seja muito bem-vindo(a) à <strong>[Nome da empresa]</strong>! Estamos muito felizes em tê-lo(a) como nosso cliente.</p>
<p>Aqui estão os próximos passos:</p>
<ol>
  <li>[Passo 1 — ex: Acesse o portal em link.com]</li>
  <li>[Passo 2 — ex: Agende sua primeira reunião]</li>
  <li>[Passo 3 — ex: Conheça nossa equipe]</li>
</ol>
<p>Qualquer dúvida, estamos aqui: <strong>[email de contato]</strong> ou <strong>[telefone]</strong>.</p>
<p>Obrigado pela confiança!<br><strong>[Nome da empresa]</strong></p>`,
  },

  // ── Imobiliário ────────────────────────────────────────────────────────────
  {
    id: 'imob-lancamento-email',
    name: 'Lançamento de imóvel',
    category: 'Imobiliário',
    channel: 'email',
    subject: '🏠 Lançamento exclusivo — [Nome do empreendimento]',
    body: `<p>Prezado(a) {{nome}},</p>
<p>Temos o prazer de apresentar o mais novo lançamento da <strong>[Nome da imobiliária]</strong>:</p>
<p><strong>📍 [Nome do empreendimento]</strong></p>
<ul>
  <li>🛏️ [X] quartos / suítes</li>
  <li>📐 [metragem] m²</li>
  <li>🅿️ [X] vagas de garagem</li>
  <li>💰 A partir de R$ [valor]</li>
</ul>
<p>Localização privilegiada em <strong>[bairro/cidade]</strong>, próximo a [pontos de referência].</p>
<p>Agende sua visita: <strong>[telefone]</strong><br><strong>[Nome do corretor]</strong> — CRECI [número]</p>`,
  },

  // ── Educação ───────────────────────────────────────────────────────────────
  {
    id: 'edu-matricula-email',
    name: 'Abertura de matrículas',
    category: 'Educação',
    channel: 'email',
    subject: '📚 Matrículas abertas — [Nome do curso/escola]',
    body: `<p>Olá, {{nome}}!</p>
<p>As matrículas para <strong>[Nome do curso / turma]</strong> estão abertas!</p>
<p>🗓️ <strong>Início:</strong> [data de início]<br>
⏰ <strong>Horário:</strong> [horários das aulas]<br>
📍 <strong>Modalidade:</strong> [presencial / online / híbrido]<br>
💰 <strong>Investimento:</strong> R$ [valor] (ou [X]x de R$ [parcela])</p>
<p>Vagas limitadas! Garanta a sua agora pelo link: <strong>[link de matrícula]</strong></p>
<p>Dúvidas? Fale conosco: <strong>[contato]</strong></p>
<p>Até lá!<br><strong>[Nome da instituição]</strong></p>`,
  },
  {
    id: 'edu-reengajamento-wa',
    name: 'Reengajamento de alunos',
    category: 'Educação',
    channel: 'whatsapp',
    body: `Oi, {{nome}}! Tudo bem? 😊

Sentimos sua falta na *[Nome do curso/escola]*!

Temos novidades que podem te interessar:
📌 [Novidade 1]
📌 [Novidade 2]

Que tal dar uma passada ou entrar em contato para conversarmos? 📞 [telefone]

Será um prazer ter você de volta! 🎓`,
  },
]

export const TEMPLATE_CATEGORIES = [...new Set(CAMPAIGN_TEMPLATES.map(t => t.category))]
