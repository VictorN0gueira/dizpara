import { useState } from 'react'
import { createPortal } from 'react-dom'
import { X, MagnifyingGlass, Lightning, Check, Megaphone, ArrowCounterClockwise, Heart, HandWaving, Envelope, Calculator, Scales, Stethoscope, Briefcase, Brain, House, GraduationCap, ForkKnife, Ruler, Barbell } from '@phosphor-icons/react'

export interface MessageTemplate {
  id: string
  category: string
  label: string
  preview: string
  body: string
  channel: 'whatsapp' | 'email' | 'both'
}

const CATEGORIES = [
  { key: 'all',          label: 'Todos',          icon: Lightning },
  { key: 'prospeccao',   label: 'Prospecção',      icon: HandWaving },
  { key: 'oferta',       label: 'Oferta',          icon: Megaphone },
  { key: 'reativacao',   label: 'Reativação',      icon: ArrowCounterClockwise },
  { key: 'fidelizacao',  label: 'Fidelização',     icon: Heart },
  { key: 'email',        label: 'Email',           icon: Envelope },
  { key: 'contador',     label: 'Contador',         icon: Calculator   },
  { key: 'advogado',     label: 'Advogado',         icon: Scales       },
  { key: 'dentista',     label: 'Dentista',         icon: Stethoscope  },
  { key: 'consultor',    label: 'Consultor',        icon: Briefcase    },
  { key: 'medico',       label: 'Médico / Clínica', icon: Heart        },
  { key: 'psicologo',    label: 'Psicólogo',        icon: Brain        },
  { key: 'imobiliaria',  label: 'Imobiliária',      icon: House        },
  { key: 'agencia',      label: 'Agência',          icon: Megaphone    },
  { key: 'escola',         label: 'Escola / Curso',   icon: GraduationCap   },
  { key: 'nutricionista',  label: 'Nutricionista',    icon: ForkKnife       },
  { key: 'arquiteto',      label: 'Arquiteto',        icon: Ruler           },
  { key: 'personal',       label: 'Personal / Academia', icon: Barbell     },
]

export const TEMPLATES: MessageTemplate[] = [
  // ── Prospecção ────────────────────────────────────────────────────────────
  {
    id: 'prosp-1', category: 'prospeccao', channel: 'whatsapp',
    label: 'Primeira abordagem',
    preview: 'Olá! Vi que você é do setor de {empresa} em {cidade}...',
    body: `Olá, {nome}! 👋

Vi que você atua no setor de {empresa} em {cidade} e gostaria de apresentar uma solução que pode agregar muito ao seu negócio.

Posso te mostrar em 5 minutos como outros profissionais da sua área estão aumentando seus resultados?

Fico à disposição!`,
  },
  {
    id: 'prosp-2', category: 'prospeccao', channel: 'whatsapp',
    label: 'Abordagem direta com benefício',
    preview: 'Oi {nome}! Tenho uma novidade que pode ajudar muito seu negócio...',
    body: `Oi, {nome}! Tudo bem?

Entro em contato porque tenho uma novidade que pode ajudar muito o seu negócio em {cidade}. 🚀

Nossos clientes do segmento de {empresa} estão tendo resultados incríveis — posso te contar mais?

Aguardo seu retorno!`,
  },
  {
    id: 'prosp-3', category: 'prospeccao', channel: 'whatsapp',
    label: 'Follow-up após primeiro contato',
    preview: 'Olá {nome}! Passando para saber se você teve chance de ver...',
    body: `Olá, {nome}! Passando para saber se você teve a chance de ver minha mensagem anterior. 😊

Sei que o dia a dia de {empresa} é corrido, mas acredito que a solução que tenho pode fazer diferença para você.

Me avise quando tiver 5 minutinhos. Pode ser hoje ou amanhã!`,
  },

  // ── Oferta ────────────────────────────────────────────────────────────────
  {
    id: 'oferta-1', category: 'oferta', channel: 'whatsapp',
    label: 'Promoção por tempo limitado',
    preview: '🔥 {nome}, só hoje temos uma oferta especial...',
    body: `🔥 Atenção, {nome}!

Só hoje temos uma condição ESPECIAL exclusiva para clientes de {cidade}:

✅ [Descreva seu produto/serviço]
✅ Desconto de XX%
✅ Bônus: [liste o bônus]

⏰ Válido até as 23h59 de {data}

Para aproveitar, responda essa mensagem agora! 👇`,
  },
  {
    id: 'oferta-2', category: 'oferta', channel: 'whatsapp',
    label: 'Black Friday / Data comemorativa',
    preview: 'Black Friday chegou! Aproveite nosso desconto exclusivo...',
    body: `🛍️ Black Friday chegou, {nome}!

Preparamos uma oferta exclusiva para você que está em {cidade}:

🎁 XX% de desconto em todo o portfólio
📦 [Produto/serviço em destaque]
💳 Parcelamento em até XX vezes sem juros

👉 Aproveite somente até {data}!

Responda aqui para garantir sua oferta ou acesse: [link]`,
  },
  {
    id: 'oferta-3', category: 'oferta', channel: 'whatsapp',
    label: 'Upsell / Cross-sell',
    preview: '{nome}, como cliente especial, você tem acesso antecipado...',
    body: `Olá, {nome}! 🌟

Como você já é nosso cliente, quero te dar acesso antecipado a algo especial:

[Nome do produto/serviço novo]

Essa solução complementa perfeitamente o que você já usa e vai te ajudar a [benefício].

Posso te enviar mais detalhes? É só responder aqui!`,
  },

  // ── Reativação ────────────────────────────────────────────────────────────
  {
    id: 'reat-1', category: 'reativacao', channel: 'whatsapp',
    label: 'Reativação com desconto exclusivo',
    preview: '{nome}, sentimos sua falta! Temos uma surpresa para você...',
    body: `Olá, {nome}! Sentimos sua falta! 💙

Faz um tempo que não nos falamos e queria te oferecer algo especial:

🎁 XX% de desconto exclusivo para você voltar
⏰ Oferta válida por 48 horas

Que tal darmos uma nova chance? Respondendo essa mensagem você já garante o desconto!

Espero seu retorno!`,
  },
  {
    id: 'reat-2', category: 'reativacao', channel: 'whatsapp',
    label: 'Pesquisa de satisfação + reativação',
    preview: 'Olá {nome}! Gostaríamos de entender como melhorar para você...',
    body: `Olá, {nome}! Tudo bem?

Notei que faz um tempo desde nossa última conversa e gostaria de entender: como podemos melhorar para te atender melhor?

1️⃣ Preço
2️⃣ Produto/Serviço
3️⃣ Atendimento
4️⃣ Outro motivo

Sua opinião é muito importante para nós! E como agradecimento, preparamos uma condição especial para você. 🎁`,
  },

  // ── Fidelização ───────────────────────────────────────────────────────────
  {
    id: 'fidel-1', category: 'fidelizacao', channel: 'whatsapp',
    label: 'Felicitações de aniversário',
    preview: '🎂 {nome}, hoje é um dia especial e queremos celebrar com você!',
    body: `🎂 Parabéns, {nome}!

Hoje é um dia muito especial e a nossa equipe quer celebrar junto com você!

Como presente de aniversário, preparamos uma surpresa: [desconto/brinde/benefício].

Que seu dia seja incrível! 🎉✨

Para resgatar seu presente, é só responder aqui.`,
  },
  {
    id: 'fidel-2', category: 'fidelizacao', channel: 'whatsapp',
    label: 'Agradecimento pós-compra',
    preview: 'Olá {nome}! Obrigado pela sua confiança. Como foi sua experiência?',
    body: `Olá, {nome}! 😊

Muito obrigado pela sua confiança! Foi um prazer te atender.

Gostaríamos de saber: como foi sua experiência conosco?

Sua avaliação nos ajuda a melhorar cada vez mais. Se puder nos dar uma nota de 1 a 5, ficamos muito gratos!

Qualquer dúvida, pode contar comigo!`,
  },
  {
    id: 'fidel-3', category: 'fidelizacao', channel: 'whatsapp',
    label: 'Programa de indicação',
    preview: '{nome}, que tal nos indicar para um amigo e ganhar benefícios?',
    body: `Olá, {nome}! 🌟

Você sabia que pode ganhar benefícios exclusivos simplesmente nos indicando para amigos?

🎁 Por cada amigo que virar cliente, você ganha: [benefício]
👥 Sem limite de indicações
💰 Acumula e pode resgatar quando quiser

Quer saber mais? É só responder aqui e te explico como funciona!`,
  },

  // ── Email — Prospecção ────────────────────────────────────────────────────
  {
    id: 'email-prosp-1', category: 'prospeccao', channel: 'email',
    label: 'Prospecção fria — apresentação',
    preview: 'Olá {nome}! Gostaria de apresentar uma solução para {empresa}...',
    body: `Olá, {nome}!

Tudo bem? Meu nome é [Seu nome] e trabalho com [sua área de atuação]. Estou entrando em contato porque acredito que posso ajudar o segmento de {empresa} em {cidade}.

Empresas como a sua costumam enfrentar desafios como:

• [Desafio 1 do segmento]
• [Desafio 2 do segmento]
• [Desafio 3 do segmento]

Desenvolvemos uma solução que resolve exatamente esses pontos, com resultados comprovados para negócios da sua área.

*Você teria 15 minutos esta semana para uma conversa rápida?* Posso mostrar como outros clientes de {cidade} já estão se beneficiando.

Fico no aguardo do seu retorno!

Atenciosamente,
[Seu nome]
[Sua empresa]`,
  },
  {
    id: 'email-prosp-2', category: 'prospeccao', channel: 'email',
    label: 'Prospecção com case de sucesso',
    preview: 'Veja como ajudamos empresas do segmento de {empresa} a crescer...',
    body: `Olá, {nome}!

Recentemente, ajudamos um cliente do segmento de {empresa} em {cidade} a alcançar [resultado específico — ex: 40% mais clientes em 60 dias].

O desafio deles era muito parecido com o que empresas da sua área enfrentam no dia a dia:

• [Problema 1]
• [Problema 2]

Com nossa solução, eles conseguiram:

✅ [Resultado 1]
✅ [Resultado 2]
✅ [Resultado 3]

*Acredito que podemos gerar o mesmo impacto para a {empresa}.*

Posso enviar o case completo e agendar uma apresentação de 20 minutos?

Atenciosamente,
[Seu nome]
[Sua empresa]`,
  },
  {
    id: 'email-prosp-3', category: 'prospeccao', channel: 'email',
    label: 'Follow-up após sem resposta',
    preview: '{nome}, enviei um email há alguns dias e queria retomar o contato...',
    body: `Olá, {nome}!

Enviei um email há alguns dias e imagino que sua caixa de entrada deve estar cheia — acontece com todos nós!

Queria fazer apenas uma pergunta rápida: *Você está satisfeito com os resultados atuais do seu negócio em {cidade}?*

Se a resposta for "poderia ser melhor", vale muito a pena conversarmos. Tenho uma proposta específica para o segmento de {empresa} que pode mudar o jogo para você.

Se não for o momento certo, sem problema — é só me avisar e não incomodo mais.

Aguardo seu retorno!

Atenciosamente,
[Seu nome]
[Sua empresa]`,
  },

  // ── Email — Oferta ────────────────────────────────────────────────────────
  {
    id: 'email-oferta-1', category: 'oferta', channel: 'email',
    label: 'Oferta por tempo limitado',
    preview: '{nome}, temos uma condição especial válida até {data}...',
    body: `Olá, {nome}!

Temos uma *oferta exclusiva* válida somente até {data} — e quero que você seja um dos primeiros a saber.

━━━━━━━━━━━━━━━━━━━━━━
🎯 O QUE ESTAMOS OFERECENDO
━━━━━━━━━━━━━━━━━━━━━━

• [Produto/Serviço]: [descrição breve]
• Desconto de XX% (de R$ [valor] por R$ [valor com desconto])
• Bônus exclusivo: [descreva o bônus]
• Validade: até {data}

━━━━━━━━━━━━━━━━━━━━━━

Esta condição é especial para clientes de {cidade} e *não será repetida* após o prazo.

*Para garantir, basta responder este email ou clicar aqui: [link]*

Qualquer dúvida, estou à disposição!

Atenciosamente,
[Seu nome]
[Sua empresa]`,
  },
  {
    id: 'email-oferta-2', category: 'oferta', channel: 'email',
    label: 'Lançamento de produto/serviço',
    preview: 'Novidade: acabamos de lançar algo que vai mudar seu dia a dia...',
    body: `Olá, {nome}!

*Temos uma novidade para você!*

Acabamos de lançar [nome do produto/serviço], desenvolvido especialmente para negócios do segmento de {empresa}.

━━━━━━━━━━━━━━━━━━━━━━
✨ O QUE É NOVO
━━━━━━━━━━━━━━━━━━━━━━

[Descreva o produto/serviço em 2-3 linhas]

━━━━━━━━━━━━━━━━━━━━━━
💡 PRINCIPAIS BENEFÍCIOS
━━━━━━━━━━━━━━━━━━━━━━

• [Benefício 1]
• [Benefício 2]
• [Benefício 3]

Como cliente especial, você tem acesso ao *preço de lançamento* de R$ [valor] — apenas para os primeiros [X] clientes.

*Quer garantir sua vaga?* Responda este email ou acesse: [link]

Atenciosamente,
[Seu nome]
[Sua empresa]`,
  },
  {
    id: 'email-oferta-3', category: 'oferta', channel: 'email',
    label: 'Campanha sazonal / Data comemorativa',
    preview: 'Aproveite nossa promoção especial de [data comemorativa]...',
    body: `Olá, {nome}!

[Nome da data comemorativa] chegou, e preparamos algo especial para você!

━━━━━━━━━━━━━━━━━━━━━━
🎁 NOSSA OFERTA ESPECIAL
━━━━━━━━━━━━━━━━━━━━━━

• XX% de desconto em [produto/serviço]
• Parcelamento em até [X]x sem juros
• Frete grátis para {cidade} e região
• Válido de {data} até {data}

━━━━━━━━━━━━━━━━━━━━━━

*Não perca essa oportunidade* — as condições voltam ao normal após o período promocional.

Para aproveitar: [link] ou responda este email com "QUERO APROVEITAR".

Atenciosamente,
[Seu nome]
[Sua empresa]`,
  },

  // ── Email — Reativação ────────────────────────────────────────────────────
  {
    id: 'email-reat-1', category: 'reativacao', channel: 'email',
    label: 'Reativação com oferta exclusiva',
    preview: '{nome}, sentimos sua falta! Preparamos algo especial para você voltar...',
    body: `Olá, {nome}!

Faz um tempo que não nos falamos, e a nossa equipe sentiu sua falta!

Quero ser direto: *preparamos uma condição exclusiva para você*, porque acreditamos que você merece uma experiência ainda melhor do que da última vez.

━━━━━━━━━━━━━━━━━━━━━━
🎁 SUA OFERTA EXCLUSIVA
━━━━━━━━━━━━━━━━━━━━━━

• XX% de desconto no seu próximo pedido
• [Bônus especial para quem voltar]
• Válido por 7 dias a partir desta data

━━━━━━━━━━━━━━━━━━━━━━

Para resgatar, basta responder este email com "QUERO VOLTAR" ou acessar: [link]

Esperamos te ver de volta em breve!

Atenciosamente,
[Seu nome]
[Sua empresa]`,
  },
  {
    id: 'email-reat-2', category: 'reativacao', channel: 'email',
    label: 'Pesquisa de satisfação + reativação',
    preview: 'Como podemos melhorar para te atender melhor, {nome}?',
    body: `Olá, {nome}!

Notei que faz um tempo desde sua última interação conosco, e gostaria de entender o que aconteceu.

*Sua opinião é muito importante para nós.* Poderia nos dizer o principal motivo pelo qual deixou de nos contatar?

1. Preço acima do esperado
2. Produto/serviço não atendeu as expectativas
3. Encontrei outra solução
4. Não precisei mais por enquanto
5. Outro motivo

É só responder com o número correspondente — leva menos de 10 segundos.

Como forma de agradecimento pela sua resposta, preparamos um *desconto de XX%* exclusivo para você usar quando quiser.

Obrigado pelo seu tempo!

Atenciosamente,
[Seu nome]
[Sua empresa]`,
  },

  // ── Email — Fidelização ───────────────────────────────────────────────────
  {
    id: 'email-fidel-1', category: 'fidelizacao', channel: 'email',
    label: 'Agradecimento e pós-venda',
    preview: 'Obrigado pela sua confiança, {nome}! Gostaríamos de saber como foi...',
    body: `Olá, {nome}!

*Muito obrigado pela sua confiança!*

Foi um prazer atendê-lo(a) e esperamos que [produto/serviço] esteja superando as suas expectativas.

Para garantir que você tenha a melhor experiência possível, gostaríamos de saber:

━━━━━━━━━━━━━━━━━━━━━━
📊 COMO FOI SUA EXPERIÊNCIA?
━━━━━━━━━━━━━━━━━━━━━━

De 1 a 5, como você avalia:
• O atendimento recebido: ___
• O produto/serviço: ___
• Sua satisfação geral: ___

Qualquer feedback — positivo ou de melhoria — é muito bem-vindo!

Lembre-se: nossa equipe está sempre disponível para ajudá-lo(a). É só responder este email.

Um abraço,
[Seu nome]
[Sua empresa]`,
  },
  {
    id: 'email-fidel-2', category: 'fidelizacao', channel: 'email',
    label: 'Programa de indicação',
    preview: 'Indique amigos e ganhe benefícios exclusivos, {nome}!',
    body: `Olá, {nome}!

Você é um dos nossos clientes mais especiais, e gostaríamos de convidar você para algo exclusivo.

*Apresentamos nosso Programa de Indicação!*

━━━━━━━━━━━━━━━━━━━━━━
🎁 COMO FUNCIONA
━━━━━━━━━━━━━━━━━━━━━━

1. Indique um amigo ou conhecido para nós
2. Quando ele se tornar cliente, você recebe: [benefício — ex: desconto, crédito, brinde]
3. Sem limite de indicações — quanto mais, melhor!
4. Os benefícios acumulam e podem ser usados quando quiser

━━━━━━━━━━━━━━━━━━━━━━

Para participar, basta responder este email com o nome e contato de quem você quer indicar.

*É simples, rápido e você ainda ganha por isso!*

Atenciosamente,
[Seu nome]
[Sua empresa]`,
  },
  {
    id: 'email-fidel-3', category: 'fidelizacao', channel: 'email',
    label: 'Felicitações de aniversário',
    preview: 'Parabéns, {nome}! Temos um presente especial para você hoje!',
    body: `Olá, {nome}!

*Parabéns pelo seu aniversário!* 🎂

Em um dia tão especial, toda a nossa equipe quer celebrar junto com você e agradecer pela sua parceria.

Como presente, preparamos uma surpresa exclusiva:

━━━━━━━━━━━━━━━━━━━━━━
🎁 SEU PRESENTE DE ANIVERSÁRIO
━━━━━━━━━━━━━━━━━━━━━━

• [Descreva o benefício — ex: XX% de desconto, brinde especial, condição exclusiva]
• Válido por [X] dias a partir de hoje
• Para resgatar: [instrução simples]

━━━━━━━━━━━━━━━━━━━━━━

Que seu dia seja repleto de alegrias e realizações! É um prazer tê-lo(a) como cliente.

Com carinho,
[Seu nome]
[Sua empresa]`,
  },

  // ── Email — Geral ─────────────────────────────────────────────────────────
  {
    id: 'email-1', category: 'email', channel: 'email',
    label: 'Newsletter / Novidades',
    preview: 'Confira as novidades desta semana exclusivas para você...',
    body: `Olá, {nome}!

Esperamos que esteja bem! Passamos para compartilhar algumas novidades que separamos especialmente para você.

━━━━━━━━━━━━━━━━━━━━━━
📌 NOVIDADE DA SEMANA
━━━━━━━━━━━━━━━━━━━━━━

[Descreva a novidade principal aqui]

━━━━━━━━━━━━━━━━━━━━━━
💡 DICA ESPECIAL
━━━━━━━━━━━━━━━━━━━━━━

[Dica relevante para seu segmento]

Se tiver alguma dúvida ou quiser saber mais, é só responder este email.

Até a próxima!

Atenciosamente,
[Seu nome]
[Sua empresa]`,
  },
  {
    id: 'email-2', category: 'email', channel: 'email',
    label: 'Proposta comercial',
    preview: 'Confira a proposta que preparamos especialmente para {nome}...',
    body: `Olá, {nome}!

Conforme nossa conversa, preparamos uma proposta personalizada para a {empresa}.

━━━━━━━━━━━━━━━━━━━━━━
📋 RESUMO DA PROPOSTA
━━━━━━━━━━━━━━━━━━━━━━

• Solução: [Nome do produto/serviço]
• Investimento: R$ [valor]
• Prazo de entrega: [prazo]
• Validade da proposta: {data}

━━━━━━━━━━━━━━━━━━━━━━
✅ O QUE ESTÁ INCLUÍDO
━━━━━━━━━━━━━━━━━━━━━━

• [Benefício/entregável 1]
• [Benefício/entregável 2]
• [Benefício/entregável 3]

*Fico à disposição para tirar qualquer dúvida.* Podemos agendar uma conversa rápida para detalhar a proposta?

Atenciosamente,
[Seu nome]
[Sua empresa]`,
  },

  // ── Nicho: Contador / Escritório Contábil ─────────────────────────────────
  {
    id: 'contador-1', category: 'contador', channel: 'whatsapp',
    label: 'Proposta de declaração de Imposto de Renda',
    preview: 'Olá {nome}! A temporada do IR está chegando. Já organizou seus documentos?',
    body: `Olá, {nome}! 👋

A temporada do Imposto de Renda está chegando e quero te ajudar a evitar erros e possíveis multas!

Nossa assessoria cuida de tudo para você:

📋 Levantamento completo de rendimentos
📋 Deduções legais (saúde, educação, previdência)
📋 Entrega dentro do prazo, sem dor de cabeça

Você se enquadra em alguma dessas situações?
• Recebeu rendimentos tributáveis acima de R$ 30.639,90
• Realizou operações na bolsa de valores
• Possui bens e direitos acima de R$ 800.000,00

Se sim, a declaração é obrigatória — e nós cuidamos de cada detalhe.

Posso te enviar uma proposta personalizada? 😊`,
  },
  {
    id: 'contador-2', category: 'contador', channel: 'whatsapp',
    label: 'Abertura de empresa (MEI / LTDA)',
    preview: '{nome}, quer formalizar seu negócio? A abertura é mais simples do que parece!',
    body: `Oi, {nome}! Tudo bem?

Soube que você está pensando em formalizar seu negócio — ótima decisão! 🎉

Podemos cuidar de todo o processo de abertura da sua empresa:

✅ Análise do melhor regime tributário (MEI, Simples, Lucro Presumido)
✅ Registro na Junta Comercial
✅ CNPJ, alvará e inscrições estadual/municipal
✅ Abertura de conta PJ e orientação completa

A formalização traz benefícios como acesso a crédito, emissão de nota fiscal e mais credibilidade com clientes.

Quer uma simulação tributária gratuita para ver qual formato é mais vantajoso para você?`,
  },
  {
    id: 'contador-3', category: 'contador', channel: 'whatsapp',
    label: 'Proposta de assessoria contábil mensal',
    preview: 'Olá {nome}! Você sabia que manter a contabilidade em dia pode economizar muito?',
    body: `Olá, {nome}!

Você sabia que empresas que mantêm a contabilidade em dia pagam, em média, 30% menos impostos? 📊

Nossa assessoria contábil mensal inclui:

📌 Escrituração contábil e fiscal completa
📌 Folha de pagamento e encargos sociais
📌 Emissão de guias (DAS, DARF, FGTS)
📌 Relatórios gerenciais mensais
📌 Consultoria tributária ilimitada

Trabalhamos com empresas do porte de {empresa} e conhecemos os desafios do seu setor.

Posso preparar uma proposta no seu orçamento? A primeira análise é sem compromisso! 💼`,
  },
  {
    id: 'contador-4', category: 'contador', channel: 'whatsapp',
    label: 'Follow-up de documentação pendente',
    preview: '{nome}, estamos aguardando alguns documentos para dar continuidade ao seu processo...',
    body: `Olá, {nome}! 😊

Estamos finalizando o seu processo e precisamos de alguns documentos para dar continuidade:

📎 [Liste os documentos específicos]

Poderia nos enviar até [data]? Isso garante que tudo fique pronto no prazo e sem contratempos.

Se tiver alguma dúvida sobre como obter algum documento ou não souber onde encontrar, estou à disposição para ajudar!

Pode me responder por aqui mesmo. 👇`,
  },
  {
    id: 'contador-5', category: 'contador', channel: 'whatsapp',
    label: 'Reativação de cliente inativo',
    preview: '{nome}, faz um tempo que não nos falamos. Como está a situação fiscal da sua empresa?',
    body: `Olá, {nome}!

Faz um tempo que não conversamos e fiquei preocupado com a situação da {empresa}. 🙂

Muita coisa mudou na legislação recentemente e queria verificar se você está em dia com:

✅ Obrigações acessórias (SPED, ECF, ECD)
✅ Regime tributário — ainda é o mais vantajoso para você?
✅ Planejamento para o próximo exercício fiscal

Uma revisão rápida pode evitar multas desnecessárias e ainda identificar oportunidades de economia.

Posso fazer uma análise gratuita da situação atual da sua empresa? Sem compromisso! 📋`,
  },

  // ── Nicho: Advogado / Escritório de Advocacia ─────────────────────────────
  {
    id: 'advogado-1', category: 'advogado', channel: 'whatsapp',
    label: 'Consulta jurídica inicial',
    preview: 'Olá {nome}! Percebi que você pode estar passando por uma situação que exige orientação jurídica...',
    body: `Olá, {nome}! Tudo bem?

Sou advogado especialista em [área do direito] e atendo clientes em {cidade} há [X] anos.

Entrei em contato porque percebi que você pode estar passando por uma situação que exige uma orientação jurídica especializada.

Nossa primeira consulta é um momento para entender seu caso, esclarecer seus direitos e apresentar as possibilidades que a lei oferece — sem jargões e sem complicações.

Você gostaria de agendar uma consulta inicial? Posso te atender presencialmente ou por videochamada, no horário que for mais conveniente.

Qual seria a melhor data para você? 📅`,
  },
  {
    id: 'advogado-2', category: 'advogado', channel: 'whatsapp',
    label: 'Atualização de processo em andamento',
    preview: '{nome}, tenho uma atualização importante sobre o seu processo. Pode falar agora?',
    body: `Olá, {nome}!

Tenho uma atualização sobre o seu processo e gostaria de te informar.

📋 Situação atual: [descreva o andamento]

Próximos passos:
1. [Próximo passo 1]
2. [Próximo passo 2]

Prazo estimado para a próxima movimentação: [prazo]

Você tem alguma dúvida ou gostaria de conversar sobre o andamento? Estou à disposição para uma ligação rápida.

Pode me responder por aqui ou ligar diretamente: [número] 📞`,
  },
  {
    id: 'advogado-3', category: 'advogado', channel: 'whatsapp',
    label: 'Proposta de contrato / honorários',
    preview: '{nome}, preparei a proposta de honorários para o seu caso. Posso te explicar os detalhes?',
    body: `Olá, {nome}!

Após analisar o seu caso, preparei a proposta de honorários advocatícios.

⚖️ Caso: [descrição breve]
📋 Serviços incluídos:
• Análise completa da documentação
• Elaboração de petições e recursos
• Representação em audiências
• Acompanhamento processual até o encerramento

💰 Honorários: [valor ou percentual]
📅 Forma de pagamento: [condições]

Esta proposta tem validade de [X] dias. Posso esclarecer qualquer ponto e, se necessário, ajustar as condições conforme sua realidade.

Podemos agendar uma conversa rápida para eu explicar melhor? 😊`,
  },
  {
    id: 'advogado-4', category: 'advogado', channel: 'whatsapp',
    label: 'Prevenção jurídica para empresas',
    preview: '{nome}, você sabia que contratos mal redigidos são a maior causa de processos trabalhistas?',
    body: `Olá, {nome}!

Você sabia que contratos mal redigidos e ausência de documentação preventiva são a maior causa de processos trabalhistas e comerciais em empresas como a {empresa}? ⚖️

Nossa assessoria jurídica preventiva para empresas inclui:

📄 Revisão e elaboração de contratos (trabalho, fornecedores, clientes)
📄 Adequação à LGPD e legislação atual
📄 Orientação em processos de demissão e RH
📄 Suporte jurídico recorrente (consultas ilimitadas)

Uma hora de prevenção evita meses de processo judicial — e todo o custo que isso representa.

Gostaria de uma análise do seu atual cenário de riscos jurídicos? É sem compromisso! 🤝`,
  },

  // ── Nicho: Dentista / Clínica Odontológica ───────────────────────────────
  {
    id: 'dentista-1', category: 'dentista', channel: 'whatsapp',
    label: 'Convite para consulta de avaliação',
    preview: 'Olá {nome}! Que tal começar o ano cuidando do seu sorriso? Agende sua avaliação gratuita!',
    body: `Olá, {nome}! 😁

Que tal começar a cuidar do seu sorriso de verdade?

Estamos com agenda disponível para avaliações odontológicas completas em {cidade}. Na consulta, você vai receber:

🦷 Avaliação clínica completa (gengivas, dentes e oclusão)
🦷 Raio-X digital se necessário
🦷 Plano de tratamento personalizado
🦷 Orçamento transparente sem surpresas

Muitos problemas dentários não dão sintomas no início — uma avaliação precoce pode evitar tratamentos longos e caros no futuro.

Tenho horários disponíveis esta semana! Qual o melhor dia e período para você? 📅`,
  },
  {
    id: 'dentista-2', category: 'dentista', channel: 'whatsapp',
    label: 'Proposta de tratamento ortodôntico',
    preview: '{nome}, tenho ótimas novidades sobre o tratamento de alinhamento que conversamos!',
    body: `Olá, {nome}!

Tenho novidades sobre o tratamento de alinhamento que conversamos! 😊

Após a avaliação, preparei um plano personalizado para você:

✨ Tratamento: [aparelho fixo / alinhadores invisíveis / outro]
⏱️ Duração estimada: [X] meses
💰 Investimento: a partir de R$ [valor]
💳 Parcelamento em até [X]x sem juros no cartão

Os resultados são incríveis — e você vai ver a diferença já nos primeiros meses!

Temos uma condição especial para quem iniciar o tratamento até o final do mês. Posso te apresentar os detalhes? 🦷`,
  },
  {
    id: 'dentista-3', category: 'dentista', channel: 'whatsapp',
    label: 'Lembrete de retorno / manutenção',
    preview: '{nome}, está na hora de sua manutenção semestral! Agende agora e evite filas.',
    body: `Oi, {nome}! 👋

Tudo bem? Passando para te lembrar que já faz [X meses] desde sua última consulta conosco!

A manutenção semestral é essencial para:

✅ Limpeza profissional (remoção de tártaro)
✅ Aplicação de flúor preventivo
✅ Verificação do tratamento em andamento
✅ Diagnóstico precoce de qualquer alteração

Manter o acompanhamento regular garante que o seu sorriso continue perfeito! 😄

Tenho horários disponíveis esta semana. Qual o melhor dia para você? Pode me responder aqui mesmo! 📅`,
  },
  {
    id: 'dentista-4', category: 'dentista', channel: 'whatsapp',
    label: 'Pós-consulta e feedback',
    preview: '{nome}, como você está se sentindo após o procedimento de ontem?',
    body: `Olá, {nome}! 😊

Como você está se sentindo após o procedimento de ontem?

É completamente normal sentir [sensibilidade / leve desconforto / inchaço] nas primeiras [24-48] horas. Isso é parte da recuperação normal.

⚠️ Recomendações para os próximos dias:
• [Recomendação 1 específica]
• [Recomendação 2 específica]
• [Recomendação 3 específica]

Se sentir dor intensa, sangramento excessivo ou algo que te preocupe, me avise imediatamente — estou à disposição.

Seu próximo retorno está agendado para [data]. Qualquer dúvida, pode me chamar aqui! 🦷`,
  },

  // ── Nicho: Consultor / Coach ──────────────────────────────────────────────
  {
    id: 'consultor-1', category: 'consultor', channel: 'whatsapp',
    label: 'Proposta de diagnóstico gratuito',
    preview: '{nome}, ofereço um diagnóstico gratuito de 30 minutos para o seu negócio. Interessado?',
    body: `Olá, {nome}! 👋

Vi que você atua em {empresa} em {cidade} e gostaria de fazer uma proposta diferente:

🎯 **Diagnóstico Gratuito de 30 Minutos**

Nessa sessão, vou analisar:
• Os maiores gargalos do seu negócio agora
• Oportunidades que você pode não estar vendo
• As 3 ações com maior impacto imediato nos seus resultados

Sem pitch de vendas. Sem compromisso. 100% focado em te ajudar a enxergar o próximo passo.

No final, você vai sair com clareza de onde está e para onde ir — independente de qualquer decisão sobre trabalharmos juntos.

Tenho algumas vagas abertas esta semana. Você toparia? 😊`,
  },
  {
    id: 'consultor-2', category: 'consultor', channel: 'whatsapp',
    label: 'Proposta de consultoria / mentoria',
    preview: '{nome}, com base no que conversamos, preparei uma proposta de consultoria personalizada.',
    body: `Olá, {nome}!

Com base no que conversamos, preparei uma proposta de consultoria personalizada para a {empresa}. 📋

🎯 **Objetivo**: [objetivo específico baseado na conversa]

**O que está incluído:**
✅ [X] sessões de [duração] ao longo de [período]
✅ Plano de ação detalhado com metas e prazos
✅ Suporte por WhatsApp entre as sessões
✅ Acesso a templates e ferramentas exclusivas
✅ Relatório de resultados ao final

💰 **Investimento**: R$ [valor]
📅 **Início**: assim que confirmarmos

Já trabalhei com [X] empresas do setor de [área] e os resultados médios foram [resultado específico].

Você tem alguma dúvida? Posso ajustar o escopo conforme sua necessidade. 🤝`,
  },
  {
    id: 'consultor-3', category: 'consultor', channel: 'whatsapp',
    label: 'Follow-up pós-sessão de consultoria',
    preview: '{nome}, como foi a implementação das ações que definimos na última sessão?',
    body: `Olá, {nome}! 😊

Passando para saber como foi a implementação das ações que definimos na nossa última sessão.

📋 **Lembrando o que ficou acordado:**
1. [Ação 1]
2. [Ação 2]
3. [Ação 3]

Como estão andando? Surgiu alguma dificuldade que eu possa ajudar a resolver antes da nossa próxima sessão?

Quero garantir que você chegue no próximo encontro com progresso real — e não apenas com boas intenções! 💪

Me conta como está indo. Estou aqui para apoiar! 🚀`,
  },
  {
    id: 'consultor-4', category: 'consultor', channel: 'whatsapp',
    label: 'Captação para workshop / evento',
    preview: '{nome}, estou organizando um workshop exclusivo para empreendedores como você!',
    body: `Olá, {nome}! 🚀

Estou organizando um workshop exclusivo para empreendedores e achei que seria perfeito para você!

📌 **[Nome do Workshop]**
📅 Data: [data]
⏱️ Duração: [X] horas
📍 Local: [presencial em {cidade} / online via Zoom]

**O que você vai aprender:**
✅ [Resultado 1]
✅ [Resultado 2]
✅ [Resultado 3]

São apenas [X] vagas para garantir atenção individual a cada participante.

💰 Investimento: R$ [valor] (parcelado em até [X]x)
🎁 Bônus para quem confirmar até [data]: [descreva o bônus]

Você toparia? Posso reservar uma vaga no seu nome agora! 😊`,
  },

  // ── Nicho: Médico / Clínica ───────────────────────────────────────────────
  {
    id: 'medico-1', category: 'medico', channel: 'whatsapp',
    label: 'Prospecção — primeira consulta',
    preview: '{nome}, sua saúde merece atenção especializada...',
    body: `Olá, {nome}! 👋

Sou [Dr./Dra. Nome] e atendo em [especialidade] aqui em {cidade}.

Muitos pacientes chegam até nós com dúvidas que ficaram sem resposta por muito tempo. Seria um prazer poder ajudar você também!

✅ Atendimento personalizado
✅ Agendamento rápido e fácil
✅ Consultas presenciais e por telemedicina

Posso verificar a disponibilidade na agenda para você esta semana?`,
  },
  {
    id: 'medico-2', category: 'medico', channel: 'whatsapp',
    label: 'Reativação de paciente',
    preview: '{nome}, faz um tempo que não te vemos por aqui...',
    body: `Olá, {nome}! 😊

Passando para saber como você está! Faz um tempo que não realizou sua consulta de [especialidade].

O acompanhamento regular é fundamental para manter sua saúde em dia e prevenir problemas futuros.

📅 Que tal agendarmos sua consulta de revisão?

Temos horários disponíveis esta semana. Basta me dizer o melhor dia e horário para você! 🩺`,
  },
  {
    id: 'medico-3', category: 'medico', channel: 'whatsapp',
    label: 'Divulgação de novo serviço / procedimento',
    preview: 'Novidade na clínica: agora oferecemos [procedimento]!',
    body: `Olá, {nome}! 🏥

Tenho uma novidade que pode te interessar!

A partir deste mês, nossa clínica passou a oferecer **[nome do procedimento/serviço]** — ideal para quem busca [benefício principal].

🔹 Procedimento seguro e minimamente invasivo
🔹 Realizado por especialistas certificados
🔹 Resultados visíveis em [prazo]

Se quiser saber mais ou agendar uma avaliação gratuita, é só me responder aqui. 😊`,
  },

  // ── Nicho: Psicólogo ─────────────────────────────────────────────────────
  {
    id: 'psicologo-1', category: 'psicologo', channel: 'whatsapp',
    label: 'Primeira abordagem',
    preview: '{nome}, dar o primeiro passo é a parte mais difícil...',
    body: `Olá, {nome}! 👋

Sou [Nome], psicólogo(a) com atuação em [abordagem: TCC, Psicanálise, etc.] aqui em {cidade}.

Sei que buscar atendimento psicológico exige coragem — e esse primeiro passo já é muito importante.

Ofereço um espaço seguro e confidencial para:
✅ Ansiedade e estresse
✅ Relacionamentos e autoestima
✅ Desenvolvimento pessoal e profissional

Atendo presencialmente e online. Posso te explicar como funciona o processo de avaliação inicial?`,
  },
  {
    id: 'psicologo-2', category: 'psicologo', channel: 'whatsapp',
    label: 'Reativação de paciente',
    preview: '{nome}, lembrei de você e queria saber como está...',
    body: `Olá, {nome}! 💙

Passando para saber como você está. Faz um tempo que não nos vemos.

O trabalho terapêutico é uma jornada contínua, e retomar quando sentir necessidade é sempre uma opção.

Se quiser conversar ou retomar as sessões, estarei aqui. Sem pressão — apenas com cuidado. 😊

Me avisa se quiser marcar um horário!`,
  },

  // ── Nicho: Imobiliária / Corretor ─────────────────────────────────────────
  {
    id: 'imobiliaria-1', category: 'imobiliaria', channel: 'whatsapp',
    label: 'Prospecção — cliente comprador',
    preview: '{nome}, encontrei imóveis que combinam com o seu perfil!',
    body: `Olá, {nome}! 🏠

Sou [Nome], corretor(a) de imóveis em {cidade}, e vi que você pode estar em busca do imóvel ideal!

Tenho opções selecionadas que se encaixam no perfil de quem busca [tipo de imóvel]:

📍 Localização: [bairros/regiões]
💰 Faixa de valor: [R$ X a R$ Y]
🏗️ Disponibilidade: [pronto/em construção]

Posso preparar uma seleção personalizada para você sem compromisso. Que tal conversarmos?`,
  },
  {
    id: 'imobiliaria-2', category: 'imobiliaria', channel: 'whatsapp',
    label: 'Prospecção — proprietário para venda/aluguel',
    preview: '{nome}, tem imóvel parado? Posso ajudar a rentabilizar!',
    body: `Olá, {nome}! 👋

Sou [Nome], corretor(a) de imóveis especializado em {cidade}.

Muitos proprietários perdem tempo e dinheiro tentando vender ou alugar por conta própria. Com a estratégia certa, conseguimos resultados muito mais rápidos!

✅ Avaliação gratuita do seu imóvel
✅ Divulgação nos principais portais
✅ Atendimento qualificado a compradores/locatários
✅ Toda a burocracia por nossa conta

Posso fazer uma avaliação sem compromisso? 🏡`,
  },
  {
    id: 'imobiliaria-3', category: 'imobiliaria', channel: 'whatsapp',
    label: 'Lançamento — novo empreendimento',
    preview: 'Lançamento exclusivo em {cidade}! Condições especiais de pré-venda.',
    body: `Olá, {nome}! 🚀

Tenho uma oportunidade de pré-lançamento que não pode passar!

📌 **[Nome do Empreendimento]**
📍 Localização: [bairro], {cidade}
🏢 Tipologias: [studios / 1 quarto / 2 quartos / coberturas]
💰 A partir de: R$ [valor]
📅 Entrega prevista: [data]

🎁 **Condições especiais de pré-venda:**
✅ Entrada facilitada
✅ Parcelas reduzidas na obra
✅ Desconto exclusivo para os primeiros compradores

Posso te enviar o material completo e agendar uma visita à decorada?`,
  },

  // ── Nicho: Agência de Marketing ───────────────────────────────────────────
  {
    id: 'agencia-1', category: 'agencia', channel: 'whatsapp',
    label: 'Prospecção — diagnóstico gratuito',
    preview: '{nome}, como está a presença digital da {empresa}?',
    body: `Olá, {nome}! 👋

Vi a {empresa} em {cidade} e fiquei curioso sobre como vocês estão gerenciando a presença digital.

Muitas empresas perdem clientes todo dia por não aparecer nos momentos certos — pesquisa no Google, redes sociais, anúncios.

Faço um diagnóstico gratuito de 20 minutos para te mostrar exatamente onde estão as oportunidades da {empresa}.

Sem compromisso. Só ideias acionáveis. Toparia?`,
  },
  {
    id: 'agencia-2', category: 'agencia', channel: 'whatsapp',
    label: 'Proposta de resultado específico',
    preview: '{nome}, em [X] meses posso trazer [resultado concreto] para a {empresa}.',
    body: `Olá, {nome}!

Analisei o perfil da {empresa} e acredito que consigo trazer resultados concretos em pouco tempo.

**O que proposta inclui:**
📈 [Estratégia 1 — ex: gestão de tráfego pago]
📱 [Estratégia 2 — ex: gestão de redes sociais]
📊 [Estratégia 3 — ex: relatórios mensais com ROI]

**Meta realista nos primeiros 90 dias:**
✅ [Resultado 1 — ex: 3x mais leads qualificados]
✅ [Resultado 2 — ex: redução de 40% no custo por lead]

Posso montar uma proposta personalizada para a {empresa}? Leva apenas 15 minutos de conversa.`,
  },

  // ── Nicho: Escola / Curso ─────────────────────────────────────────────────
  {
    id: 'escola-1', category: 'escola', channel: 'whatsapp',
    label: 'Captação de alunos — curso ou turma nova',
    preview: '{nome}, nova turma de [curso] com vagas limitadas!',
    body: `Olá, {nome}! 🎓

Estamos abrindo nova turma de **[Nome do Curso]** e pensei em você!

📚 **Detalhes do curso:**
📅 Início: [data]
⏱️ Duração: [X semanas/meses]
📍 Modalidade: [presencial em {cidade} / online / híbrido]
👥 Turma: até [X] alunos (atendimento personalizado)

**Ao concluir, você será capaz de:**
✅ [Habilidade 1]
✅ [Habilidade 2]
✅ [Habilidade 3]

💰 Investimento: R$ [valor] (ou [X]x de R$ [parcela])

Restam apenas [X] vagas. Posso reservar uma para você?`,
  },
  {
    id: 'escola-2', category: 'escola', channel: 'whatsapp',
    label: 'Reativação — ex-aluno ou lead que não matriculou',
    preview: '{nome}, ainda dá tempo de garantir sua vaga!',
    body: `Olá, {nome}! 😊

Lembro que você demonstrou interesse em nosso curso de [Nome do Curso]. A turma está quase fechando!

Sei que às vezes a decisão fica para depois… mas não queria que você perdesse essa oportunidade.

🎁 Para quem confirmar até [data], temos:
✅ [Bônus 1 — ex: acesso a material extra]
✅ [Bônus 2 — ex: 1 mentoria individual]
✅ [Bônus 3 — ex: certificado reconhecido]

Me responde aqui se quiser que eu reserve sua vaga com a condição especial! 🚀`,
  },

  // ── Nicho: Nutricionista ───────────────────────────────────────────────────
  {
    id: 'nutri-1', category: 'nutricionista', channel: 'whatsapp',
    label: 'Primeira consulta — captação de paciente',
    preview: '{nome}, que tal começar sua reeducação alimentar com acompanhamento profissional?',
    body: `Olá, {nome}! 🥗

Sou nutricionista e atendo pacientes que buscam reeducação alimentar, emagrecimento saudável e melhora de qualidade de vida.

Muitos dos meus pacientes já perceberam resultados reais em poucas semanas — sem dietas restritivas ou sofrimento!

Tenho vagas para consulta individual. Posso te apresentar como funciona o acompanhamento?`,
  },
  {
    id: 'nutri-2', category: 'nutricionista', channel: 'whatsapp',
    label: 'Reativação — paciente que não retornou',
    preview: '{nome}, como está indo com sua alimentação? Saudades!',
    body: `Oi, {nome}! Tudo bem? 😊

Faz um tempo que não nos falamos e queria saber como você está indo com seus hábitos alimentares.

Sei que manter a rotina sozinho pode ser desafiador. Que tal marcarmos uma consulta de acompanhamento para ajustar o plano e renovar a motivação?

Tenho horários disponíveis essa semana. Me avisa se quiser!`,
  },
  {
    id: 'nutri-3', category: 'nutricionista', channel: 'whatsapp',
    label: 'Oferta — consulta com desconto ou pacote',
    preview: '{nome}, consulta de nutrição com [X]% de desconto essa semana!',
    body: `Olá, {nome}! 🌱

Essa semana estou com uma condição especial para novos pacientes:

🎯 [Oferta: ex: consulta inicial + plano alimentar por R$ XX]
📋 Inclui: anamnese completa, cálculo de metas e plano personalizado
📲 Acompanhamento via WhatsApp por [X] dias

Vagas limitadas! Me chama aqui se quiser garantir a sua. 😊`,
  },

  // ── Nicho: Arquiteto ───────────────────────────────────────────────────────
  {
    id: 'arq-1', category: 'arquiteto', channel: 'whatsapp',
    label: 'Prospecção — projeto residencial ou comercial',
    preview: '{nome}, sua obra ou reforma merece um projeto profissional!',
    body: `Olá, {nome}! 🏛️

Sou arquiteto e vi que você pode estar planejando uma [reforma / construção / projeto de interiores].

Um projeto bem feito evita retrabalho, reduz custos e valoriza o imóvel em até 30%. Posso te mostrar exemplos de projetos que entregamos recentemente?

Me chama aqui para uma conversa rápida sem compromisso!`,
  },
  {
    id: 'arq-2', category: 'arquiteto', channel: 'whatsapp',
    label: 'Follow-up após visita ou orçamento',
    preview: '{nome}, ficou alguma dúvida sobre o orçamento que enviei?',
    body: `Oi, {nome}! Tudo bem?

Queria saber se você teve a chance de analisar a proposta que enviei para o seu projeto de [tipo do projeto].

Fico à disposição para ajustar qualquer detalhe ou tirar dúvidas sobre materiais, prazos ou forma de pagamento.

Uma decisão bem embasada é sempre a melhor! Me avisa o que precisar 😊`,
  },
  {
    id: 'arq-3', category: 'arquiteto', channel: 'whatsapp',
    label: 'Reativação — lead que não fechou',
    preview: '{nome}, sua reforma ainda está nos planos?',
    body: `Olá, {nome}! 👋

Sei que às vezes os projetos ficam em espera por conta de outros compromissos. Queria retomar o contato para saber se o seu projeto de [reforma / construção] ainda está nos planos.

O mercado de materiais está em boa fase agora e posso te ajudar a planejar de forma que caiba no seu orçamento.

Podemos conversar? Sem compromisso!`,
  },

  // ── Nicho: Personal / Academia ─────────────────────────────────────────────
  {
    id: 'personal-1', category: 'personal', channel: 'whatsapp',
    label: 'Captação — novo aluno ou assessoria',
    preview: '{nome}, pronto para transformar seus resultados com treino personalizado?',
    body: `Oi, {nome}! 💪

Sou personal trainer e trabalho com [treino funcional / musculação / emagrecimento / ganho de massa] para pessoas que querem resultados reais sem perder tempo.

Diferente de academia convencional, o treino personalizado é montado para o seu corpo, objetivo e rotina.

Posso te apresentar como funciona? Tenho vagas abertas essa semana!`,
  },
  {
    id: 'personal-2', category: 'personal', channel: 'whatsapp',
    label: 'Reativação — aluno que parou de treinar',
    preview: '{nome}, está na hora de voltar! O treino te espera 💪',
    body: `Oi, {nome}! Tudo bem?

Faz um tempinho que você sumiu dos treinos e queria só dar um oi e ver como está.

Sei que a rotina aperta, mas retomar agora é sempre mais fácil do que começar do zero. Podemos ajustar o horário e a carga para encaixar na sua fase atual.

Me chama aqui e a gente combina o retorno? 😊`,
  },
]

interface MessageTemplatesProps {
  channel: 'whatsapp' | 'email'
  onSelect: (body: string) => void
  onClose: () => void
}

export function MessageTemplatesModal({ channel, onSelect, onClose }: MessageTemplatesProps) {
  const [search, setSearch] = useState('')
  const [activeCategory, setActiveCategory] = useState('all')

  const filtered = TEMPLATES.filter(t => {
    if (t.channel !== 'both' && t.channel !== channel) return false
    if (activeCategory !== 'all' && t.category !== activeCategory) return false
    if (search.trim()) {
      const q = search.toLowerCase()
      // Fase 26.13: a busca não olhava o body — um termo que só aparece no
      // corpo da mensagem (não no label/preview) nunca encontrava o template.
      return t.label.toLowerCase().includes(q) || t.preview.toLowerCase().includes(q) || t.body.toLowerCase().includes(q)
    }
    return true
  })

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />

      <div className="relative w-[calc(100%-2rem)] max-w-2xl max-h-[90dvh] bg-card rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-scale-in">
        {/* Header */}
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b flex-shrink-0">
          <div>
            <h3 className="text-base font-bold">Biblioteca de Templates</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              {filtered.length} template{filtered.length !== 1 ? 's' : ''} disponíve{filtered.length !== 1 ? 'is' : 'l'}
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        {/* Search + category filter */}
        <div className="px-6 py-3 border-b flex-shrink-0 space-y-2.5">
          <div className="relative">
            <MagnifyingGlass size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            <input
              type="text"
              placeholder="Buscar template..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="w-full pl-8 pr-4 py-2 rounded-xl border border-input bg-background text-sm focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue"
            />
          </div>

          <div className="flex gap-1.5 overflow-x-auto scrollbar-thin pb-0.5">
            {/* Fase 26.13: categorias de nicho (contador, advogado, personal, ...)
                só existem como templates 'whatsapp' — no canal e-mail elas
                apareciam clicáveis e sempre vazias. Esconde qualquer categoria
                sem NENHUM template compatível com o canal atual. */}
            {CATEGORIES.filter(c =>
              c.key === 'all' ||
              (c.key === 'email' ? channel === 'email' : TEMPLATES.some(t => t.category === c.key && (t.channel === 'both' || t.channel === channel)))
            ).map(cat => {
              const Icon = cat.icon
              return (
                <button
                  key={cat.key}
                  onClick={() => setActiveCategory(cat.key)}
                  className={`flex-shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all whitespace-nowrap ${
                    activeCategory === cat.key
                      ? 'bg-brand-blue text-white shadow-sm'
                      : 'bg-muted text-muted-foreground hover:bg-muted/80'
                  }`}
                >
                  <Icon size={11} weight={activeCategory === cat.key ? 'fill' : 'regular'} />
                  {cat.label}
                </button>
              )
            })}
          </div>
        </div>

        {/* Template list */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-2.5 scrollbar-thin">
          {filtered.length === 0 && (
            <div className="text-center py-12 text-muted-foreground">
              <Lightning size={28} className="mx-auto mb-2 opacity-25" />
              <p className="text-sm">Nenhum template encontrado</p>
            </div>
          )}

          {filtered.map(template => (
            <div
              key={template.id}
              className="group p-4 rounded-2xl border border-border hover:border-brand-blue/40 hover:bg-brand-blue/3 transition-all cursor-pointer"
              onClick={() => { onSelect(template.body); onClose() }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold group-hover:text-brand-blue transition-colors">
                    {template.label}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5 truncate">{template.preview}</p>
                </div>
                <div className="flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                  <div className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-brand-blue text-white text-xs font-semibold">
                    <Check size={11} weight="bold" /> Usar
                  </div>
                </div>
              </div>

              {/* Preview expandido */}
              <div className="mt-2.5 p-3 rounded-xl bg-muted/50 border border-border/50">
                <p className="text-[11px] text-muted-foreground font-mono whitespace-pre-wrap leading-relaxed line-clamp-3">
                  {template.body}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body
  )
}
