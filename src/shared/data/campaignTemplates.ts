import type { InteractiveMessage } from '@/shared/lib/interactive/types'

export interface CampaignTemplate {
  id: string
  name: string
  category: string
  channel: 'email' | 'whatsapp'
  subject?: string
  body: string
  tags?: string[]
  // Botões/lista prontos (Fase 11 da feature de interativas) — opcional, não
  // quebra nenhum dos templates existentes. Só faz sentido pra channel:'whatsapp'.
  interactive?: InteractiveMessage
}

export const CAMPAIGN_TEMPLATES: CampaignTemplate[] = [

  // ── Restaurante / Alimentação ──────────────────────────────────────────────
  {
    id: 'rest-promo-email',
    name: 'Promoção do dia',
    category: 'Restaurante',
    channel: 'email',
    subject: 'Oferta especial de hoje — só até meia-noite!',
    body: `Olá, {nome}!

Hoje temos uma oferta especial no cardápio que você não pode perder:

🎉 [Descreva seu prato / combo / promoção aqui]

Válido somente hoje, das [horário] até meia-noite.
Reserve sua mesa agora!

📞 [Seu telefone]
📍 [Seu endereço]

Até logo,
[Nome do restaurante]`,
  },
  {
    id: 'rest-aniversario-email',
    name: 'Presente de aniversário',
    category: 'Restaurante',
    channel: 'email',
    subject: '🎂 Um presente especial no seu aniversário, {nome}!',
    body: `Olá, {nome}!

Sabemos que hoje é um dia muito especial para você, e queremos celebrar junto!

🎁 Ganhe [desconto ou brinde] na sua próxima visita ao [Nome do restaurante].

Como resgatar: basta apresentar este e-mail até o dia [data limite].

Esperamos te ver em breve para festejar!

Com carinho,
[Nome do restaurante]
📞 [Telefone] | 📍 [Endereço]`,
  },
  {
    id: 'rest-fidelidade-email',
    name: 'Programa de fidelidade',
    category: 'Restaurante',
    channel: 'email',
    subject: 'Você ganhou pontos! Veja seu saldo 🏆',
    body: `Oi, {nome}!

Que ótima notícia: você acumulou pontos no nosso programa de fidelidade!

Seu saldo atual: [X] pontos
Você está a [Y] pontos do próximo prêmio: [prêmio]

Venha jantar com a gente e troque seus pontos por recompensas incríveis!

📍 [Endereço] — abrimos [dias e horários]

Abraços,
[Nome do restaurante]`,
  },
  {
    id: 'rest-promo-wa',
    name: 'Promoção relâmpago',
    category: 'Restaurante',
    channel: 'whatsapp',
    body: `Oi, {nome}! 🍽️

Hoje temos uma promoção especial pra você:

👉 *[Nome do prato/combo]* por apenas *R$ [valor]*

Válido somente hoje até às [horário].

Reservas: [número] ou venha direto!
📍 [Endereço]

_[Nome do restaurante]_`,
  },
  {
    id: 'rest-delivery-wa',
    name: 'Delivery / Pedido online',
    category: 'Restaurante',
    channel: 'whatsapp',
    body: `Olá, {nome}! 🛵

Sabia que agora você pode pedir pelo WhatsApp?

*Cardápio de hoje:*
🥗 [Prato 1] — R$ [valor]
🍖 [Prato 2] — R$ [valor]
🍰 [Sobremesa] — R$ [valor]

Frete grátis para pedidos acima de R$ [valor]!

É só responder esta mensagem com seu pedido 😊

_[Nome do restaurante]_`,
  },
  {
    id: 'rest-reativacao-wa',
    name: 'Reativação de cliente',
    category: 'Restaurante',
    channel: 'whatsapp',
    body: `Oi, {nome}! Sentimos sua falta por aqui 😢

Faz um tempinho que você não vem nos visitar no *[Nome do restaurante]*!

Preparamos uma surpresa especial pra te receber de volta:
🎁 *[desconto ou brinde]* na sua próxima visita!

Venha nos visitar: 📍 [Endereço]
Horários: [dias e horários]

Esperamos te ver em breve! 😊`,
  },

  // ── Clínica / Saúde ────────────────────────────────────────────────────────
  {
    id: 'saude-lembrete-email',
    name: 'Lembrete de consulta',
    category: 'Clínica / Saúde',
    channel: 'email',
    subject: 'Lembrete: sua consulta está próxima',
    body: `Olá, {nome}!

Passando para lembrar que você tem uma consulta agendada com a [Nome da clínica]:

📅 Data: [data]
⏰ Horário: [horário]
👨‍⚕️ Especialidade: [especialidade]
📍 Endereço: [endereço]

Caso precise remarcar, entre em contato com até 24h de antecedência pelo telefone [telefone] ou responda este e-mail.

Cuide-se!
[Nome da clínica]`,
  },
  {
    id: 'saude-retorno-email',
    name: 'Convite para retorno',
    category: 'Clínica / Saúde',
    channel: 'email',
    subject: 'Está na hora do seu retorno, {nome}',
    body: `Olá, {nome}!

Com base no seu histórico, está na hora de agendar seu retorno na [Nome da clínica].

Manter a regularidade nos atendimentos é fundamental para [benefício relacionado à especialidade].

Temos horários disponíveis esta semana! Clique no link abaixo ou entre em contato para agendar:

📞 [Telefone]
🌐 [Link de agendamento online]

Estamos esperando por você!
[Nome da clínica]`,
  },
  {
    id: 'saude-campanha-email',
    name: 'Campanha de saúde sazonal',
    category: 'Clínica / Saúde',
    channel: 'email',
    subject: '[Mês]: Campanha de [especialidade] na [Nome da clínica]',
    body: `Olá, {nome}!

Este mês é o momento ideal para cuidar da sua [área de saúde]!

A [Nome da clínica] está com condições especiais:
✅ [Serviço/exame 1] com [desconto ou facilidade]
✅ [Serviço/exame 2] com [desconto ou facilidade]

A prevenção é o melhor remédio. Agende já a sua consulta:

📞 [Telefone]
📍 [Endereço]

Sua saúde é nossa prioridade!
[Nome da clínica]`,
  },
  {
    id: 'saude-captacao-wa',
    name: 'Captação de novos pacientes',
    category: 'Clínica / Saúde',
    channel: 'whatsapp',
    body: `Olá, {nome}! 👋

Somos a *[Nome da clínica]*, especializada em *[área]*.

Temos horários disponíveis esta semana para:
✅ [Serviço 1]
✅ [Serviço 2]
✅ [Serviço 3]

Quer agendar uma consulta? É só responder esta mensagem! 😊

📍 [Endereço] | ☎️ [Telefone]`,
  },
  {
    id: 'saude-lembrete-wa',
    name: 'Lembrete de consulta (WhatsApp)',
    category: 'Clínica / Saúde',
    channel: 'whatsapp',
    body: `Olá, {nome}! 🏥

Lembrando que você tem consulta amanhã na *[Nome da clínica]*:

📅 *Data:* [data]
⏰ *Horário:* [horário]
👨‍⚕️ *Dr(a):* [nome do médico]
📍 *Endereço:* [endereço]

Precisa remarcar? Entre em contato pelo [telefone] com pelo menos 24h de antecedência.

Até amanhã! 😊`,
  },
  {
    id: 'saude-exame-wa',
    name: 'Resultado de exame disponível',
    category: 'Clínica / Saúde',
    channel: 'whatsapp',
    body: `Olá, {nome}!

Seus resultados de *[nome do exame]* já estão disponíveis na [Nome da clínica].

Você pode:
📲 Acessar pelo portal: [link]
🏥 Retirar presencialmente: [endereço]
📞 Solicitar por telefone: [número]

Horário de atendimento: [horários]

Qualquer dúvida, estamos à disposição!`,
  },

  // ── Advocacia / Jurídico ───────────────────────────────────────────────────
  {
    id: 'jur-proposta-email',
    name: 'Proposta de serviços',
    category: 'Advocacia',
    channel: 'email',
    subject: 'Proposta de serviços jurídicos — [Nome do escritório]',
    body: `Prezado(a) {nome},

Conforme nosso contato, encaminho a proposta de serviços do escritório [Nome do escritório].

Somos especializados em:
• [Área de atuação 1]
• [Área de atuação 2]
• [Área de atuação 3]

Nossa equipe está disponível para uma consulta inicial gratuita para avaliar o seu caso.

Entre em contato pelo telefone [telefone] ou responda este e-mail para agendar.

Atenciosamente,
[Nome do advogado(a)]
[OAB nº xxxxxx] — [Nome do escritório]`,
  },
  {
    id: 'jur-followup-email',
    name: 'Follow-up pós-consulta',
    category: 'Advocacia',
    channel: 'email',
    subject: 'Próximos passos no seu processo — [Nome do escritório]',
    body: `Prezado(a) {nome},

Foi um prazer atendê-lo(a) na consulta do dia [data].

Conforme discutimos, os próximos passos são:

1. [Passo 1 — ex: reunir documentação]
2. [Passo 2 — ex: protocolar petição]
3. [Passo 3 — prazo estimado]

Caso tenha dúvidas, estamos à disposição pelo e-mail [email] ou telefone [telefone].

Acompanhe seu processo pelo nosso portal: [link]

Atenciosamente,
[Nome do advogado(a)]
[Nome do escritório]`,
  },
  {
    id: 'jur-captacao-wa',
    name: 'Captação de clientes',
    category: 'Advocacia',
    channel: 'whatsapp',
    body: `Olá, {nome}! 👋

Sou [Nome], advogado(a) especializado(a) em *[área do direito]*.

Você sabia que pode ter direito a [benefício relevante]?

Ofereço *consulta inicial gratuita* para avaliar o seu caso.

Entre em contato para agendar:
📞 [Telefone]
📧 [E-mail]

_[Nome do escritório] — OAB [número]_`,
  },
  {
    id: 'jur-prazo-wa',
    name: 'Alerta de prazo processual',
    category: 'Advocacia',
    channel: 'whatsapp',
    body: `⚠️ *Atenção, {nome}!*

Precisamos da sua colaboração para um prazo importante no seu processo.

📋 *Processo:* [número ou descrição]
⏰ *Prazo:* [data]
📄 *O que precisamos:* [documentos ou assinatura]

Por favor, entre em contato o quanto antes:
📞 [Telefone]

_[Nome do escritório]_`,
  },

  // ── Comércio / Varejo ──────────────────────────────────────────────────────
  {
    id: 'varejo-liquidacao-email',
    name: 'Liquidação / Queima de estoque',
    category: 'Comércio',
    channel: 'email',
    subject: 'Liquidação imperdível — até [X]% de desconto!',
    body: `Oi, {nome}!

Chegou a hora de renovar! Nossa liquidação de [mês/temporada] começa AGORA:

🏷️ ATÉ [X]% OFF em toda a loja

Promoção válida de [data início] a [data fim] ou enquanto durar o estoque.

Não perca! Acesse nosso catálogo:
🌐 [link do site]
📍 [Endereço da loja]

Abraços,
[Nome da loja]`,
  },
  {
    id: 'varejo-lancamento-email',
    name: 'Lançamento de produto',
    category: 'Comércio',
    channel: 'email',
    subject: 'Novidade exclusiva chegou para você, {nome}!',
    body: `Oi, {nome}!

Temos uma novidade imperdível que chegou especialmente para você:

✨ [Nome do produto]

[Breve descrição do produto — 2 a 3 linhas destacando os principais benefícios]

Por apenas R$ [valor] — ou [X]x de R$ [parcela] sem juros.

Disponível somente até [data] ou enquanto durar o estoque.

Garanta o seu agora:
🌐 [link] | 📞 [telefone] | 📍 [endereço]

[Nome da loja]`,
  },
  {
    id: 'varejo-aniversario-email',
    name: 'Desconto de aniversário',
    category: 'Comércio',
    channel: 'email',
    subject: '🎁 Presente especial no seu aniversário, {nome}!',
    body: `Oi, {nome}!

A [Nome da loja] tem um presente especial para você neste dia tão importante!

🎂 [X]% de desconto em qualquer produto da nossa loja!

Cupom exclusivo: *ANIV[valor]*
Válido até [data] — use no site ou apresente na loja.

Feliz aniversário! Esperamos te ver em breve 🎉

[Nome da loja]
🌐 [site] | 📞 [telefone]`,
  },
  {
    id: 'varejo-liquidacao-wa',
    name: 'Promoção flash',
    category: 'Comércio',
    channel: 'whatsapp',
    body: `Oi {nome}! 🛍️

*PROMOÇÃO RELÂMPAGO* na [Nome da loja]!

🔥 Até *[X]% de desconto* em [produtos/categorias]
⏰ Válido apenas hoje, das [hora] até as [hora]

👉 [link do site ou catálogo]

Ou venha pessoalmente: 📍 [endereço]

_Não perca essa chance!_`,
  },
  {
    id: 'varejo-carrinho-wa',
    name: 'Recuperação de carrinho',
    category: 'Comércio',
    channel: 'whatsapp',
    body: `Oi, {nome}! 👋

Vi que você se interessou por alguns itens na [Nome da loja] mas não finalizou o pedido.

Quer que eu te ajude a concluir? Posso oferecer:
🎁 *[X]% de desconto* se fechar hoje
🚚 *Frete grátis* para pedidos acima de R$ [valor]

É só responder esta mensagem e eu te ajudo! 😊

_[Nome da loja]_`,
  },
  {
    id: 'varejo-fidelidade-wa',
    name: 'Programa de pontos',
    category: 'Comércio',
    channel: 'whatsapp',
    body: `Oi, {nome}! 🏆

Você tem *[X] pontos* acumulados na [Nome da loja]!

Você pode trocar por:
🎁 [Prêmio 1] — [X] pontos
🎁 [Prêmio 2] — [X] pontos
💰 [X]% de desconto na próxima compra — [X] pontos

Para resgatar, venha na loja ou acesse: [link]

_Pontos válidos até [data]_`,
  },

  // ── Serviços Gerais ────────────────────────────────────────────────────────
  {
    id: 'servicos-followup-wa',
    name: 'Follow-up pós-orçamento',
    category: 'Serviços',
    channel: 'whatsapp',
    body: `Olá, {nome}! Como você está? 😊

Passando para saber se você teve a oportunidade de analisar o orçamento que enviamos para *[serviço]*.

Caso tenha alguma dúvida ou queira ajustar algo, estamos à disposição!

Podemos agendar um horário para conversar melhor? 📅

_[Seu nome] — [Empresa]_`,
  },
  {
    id: 'servicos-orcamento-email',
    name: 'Envio de orçamento',
    category: 'Serviços',
    channel: 'email',
    subject: 'Orçamento — [Nome do serviço] — [Nome da empresa]',
    body: `Prezado(a) {nome},

Segue o orçamento solicitado para [nome do serviço]:

SERVIÇO: [descrição]
VALOR: R$ [valor]
PRAZO: [prazo de execução]
VALIDADE DO ORÇAMENTO: [data]

Condições de pagamento: [condições — ex: 50% entrada + 50% na conclusão]

Para aceitar ou tirar dúvidas, entre em contato:
📞 [Telefone]
📧 [E-mail]

Atenciosamente,
[Seu nome]
[Nome da empresa]`,
  },
  {
    id: 'servicos-boas-vindas-email',
    name: 'Boas-vindas novo cliente',
    category: 'Serviços',
    channel: 'email',
    subject: 'Bem-vindo(a) à [Nome da empresa]!',
    body: `Olá, {nome}!

Seja muito bem-vindo(a) à [Nome da empresa]! Estamos muito felizes em tê-lo(a) como nosso cliente.

Aqui estão os próximos passos:
1. [Passo 1 — ex: Acesse o portal em link.com]
2. [Passo 2 — ex: Agende sua primeira reunião]
3. [Passo 3 — ex: Conheça nossa equipe]

Seu contato dedicado é [nome do responsável] — disponível pelo e-mail [email] ou pelo WhatsApp [número].

Qualquer dúvida, estamos aqui!

Obrigado pela confiança!
[Nome da empresa]`,
  },
  {
    id: 'servicos-reativacao-wa',
    name: 'Reativação de cliente inativo',
    category: 'Serviços',
    channel: 'whatsapp',
    body: `Olá, {nome}! Tudo bem?

Faz um tempo que não nos falamos e queria saber como você está! 😊

A [Empresa] lançou novidades que podem ser do seu interesse:
🚀 [Novidade/serviço 1]
✨ [Novidade/serviço 2]

Que tal uma conversa rápida para ver como podemos ajudar novamente?

📞 É só responder esta mensagem!

_[Seu nome] — [Empresa]_`,
  },
  {
    id: 'servicos-pesquisa-wa',
    name: 'Pesquisa de satisfação',
    category: 'Serviços',
    channel: 'whatsapp',
    body: `Oi, {nome}! 😊

Ficamos muito felizes em ter atendido você recentemente na [Empresa].

Sua opinião é muito importante pra gente! Levaria menos de 1 minutinho responder:

*De 0 a 10, quanto você nos recomendaria para um amigo?*

Pode responder direto aqui mesmo! Obrigado(a) 🙏

_[Seu nome] — [Empresa]_`,
  },

  // ── Imobiliário ────────────────────────────────────────────────────────────
  {
    id: 'imob-lancamento-email',
    name: 'Lançamento de imóvel',
    category: 'Imobiliário',
    channel: 'email',
    subject: 'Lançamento exclusivo — [Nome do empreendimento]',
    body: `Prezado(a) {nome},

Temos o prazer de apresentar o mais novo lançamento da [Nome da imobiliária]:

📍 [Nome do empreendimento]

• 🛏️ [X] quartos / suítes
• 📐 [metragem] m²
• 🅿️ [X] vagas de garagem
• 💰 A partir de R$ [valor]

Localização privilegiada em [bairro/cidade], próximo a [pontos de referência].

Agende sua visita:
📞 [Telefone]
🌐 [Link para mais informações]

[Nome do corretor] — CRECI [número]`,
  },
  {
    id: 'imob-visita-email',
    name: 'Convite para visita',
    category: 'Imobiliário',
    channel: 'email',
    subject: 'Agendemos sua visita — [endereço do imóvel]',
    body: `Olá, {nome}!

Com base no seu interesse, selecionei um imóvel que acredito ser perfeito para você:

📍 [Endereço]
🏠 [Tipo: apartamento/casa/sala]
📐 [metragem] m² | [quartos] quartos | [vagas] vagas
💰 R$ [valor de venda ou aluguel]

Posso agendar uma visita esta semana no melhor horário para você. Quando você está disponível?

📞 [Telefone]
📧 [E-mail]

[Nome do corretor] — CRECI [número]
[Nome da imobiliária]`,
  },
  {
    id: 'imob-seguimento-wa',
    name: 'Follow-up após visita',
    category: 'Imobiliário',
    channel: 'whatsapp',
    body: `Olá, {nome}! 😊

Que bom ter te recebido na visita ao imóvel em *[endereço]* hoje!

O que você achou? Tem alguma dúvida ou algo que gostaria de saber melhor?

Posso também te mostrar outras opções similares caso queira comparar.

📞 Estou à disposição para o que precisar!

_[Nome do corretor] — CRECI [número]_`,
  },
  {
    id: 'imob-novidade-wa',
    name: 'Novo imóvel disponível',
    category: 'Imobiliário',
    channel: 'whatsapp',
    body: `Oi, {nome}! 🏠

Acabou de entrar em carteira um imóvel que combina com o que você procura:

📍 *[Endereço / Bairro]*
🛏️ [X] quartos | 📐 [metragem] m²
🅿️ [X] vagas | 💰 R$ [valor]

[1 linha destacando o diferencial do imóvel]

Quer ver fotos ou agendar uma visita?

_[Nome do corretor] — CRECI [número]_`,
  },

  // ── Educação ───────────────────────────────────────────────────────────────
  {
    id: 'edu-matricula-email',
    name: 'Abertura de matrículas',
    category: 'Educação',
    channel: 'email',
    subject: 'Matrículas abertas — [Nome do curso/escola]',
    body: `Olá, {nome}!

As matrículas para [Nome do curso / turma] estão abertas!

🗓️ Início: [data de início]
⏰ Horário: [horários das aulas]
📍 Modalidade: [presencial / online / híbrido]
💰 Investimento: R$ [valor] (ou [X]x de R$ [parcela])

Vagas limitadas! Garanta a sua agora:
🌐 [link de matrícula]
📞 [contato]

Até lá!
[Nome da instituição]`,
  },
  {
    id: 'edu-trial-email',
    name: 'Convite para aula grátis',
    category: 'Educação',
    channel: 'email',
    subject: 'Sua aula experimental gratuita está reservada!',
    body: `Olá, {nome}!

Queremos que você conheça a qualidade do [Nome do curso] sem compromisso!

Convidamos você para uma *aula experimental completamente gratuita*:

📅 Data: [data]
⏰ Horário: [hora]
📍 Local: [presencial/online — link ou endereço]
👨‍🏫 Instrutor: [nome]

Vagas limitadas para garantir a atenção de todos!

Confirme sua presença respondendo este e-mail ou pelo link:
🌐 [link de confirmação]

Até lá!
[Nome da instituição]`,
  },
  {
    id: 'edu-reengajamento-wa',
    name: 'Reengajamento de alunos',
    category: 'Educação',
    channel: 'whatsapp',
    body: `Oi, {nome}! Tudo bem? 😊

Sentimos sua falta na *[Nome do curso/escola]*!

Temos novidades que podem te interessar:
📌 [Novidade 1]
📌 [Novidade 2]

Que tal dar uma passada ou entrar em contato para conversarmos? 📞 [telefone]

Será um prazer ter você de volta! 🎓`,
  },
  {
    id: 'edu-oferta-wa',
    name: 'Oferta especial de curso',
    category: 'Educação',
    channel: 'whatsapp',
    body: `Oi, {nome}! 📚

Temos uma oportunidade imperdível para você:

🎓 *[Nome do curso]*
⏰ Duração: [X horas/semanas]
📅 Início: [data]
💰 De R$ [valor original] por *R$ [valor promocional]*

Essa condição especial é válida somente até [data]!

Quer saber mais? É só responder! 😊

_[Nome da instituição]_`,
  },
  {
    id: 'edu-certificado-wa',
    name: 'Certificado disponível',
    category: 'Educação',
    channel: 'whatsapp',
    body: `Parabéns, {nome}! 🎉🎓

Seu certificado de conclusão do curso *[Nome do curso]* já está disponível!

Para baixar:
🌐 Acesse: [link do portal]
📧 Ou solicite por e-mail: [email]

Foi um prazer ter você conosco. Continue se desenvolvendo!

_[Nome da instituição]_`,
  },

  // ── Beleza / Estética ──────────────────────────────────────────────────────
  {
    id: 'beleza-agendamento-wa',
    name: 'Lembrete de agendamento',
    category: 'Beleza / Estética',
    channel: 'whatsapp',
    body: `Olá, {nome}! 💅

Lembrando que você tem um horário marcado na *[Nome do salão/estúdio]*:

📅 *Data:* [data]
⏰ *Horário:* [hora]
✂️ *Serviço:* [serviço]
👩‍🎨 *Profissional:* [nome]
📍 *Endereço:* [endereço]

Precisa remarcar? Entre em contato até [horas] antes pelo [telefone].

Te esperamos! 😊`,
  },
  {
    id: 'beleza-promocao-wa',
    name: 'Promoção de serviço',
    category: 'Beleza / Estética',
    channel: 'whatsapp',
    body: `Oi, {nome}! ✨

A *[Nome do salão]* tem uma oferta especial pra você:

💆 *[Serviço]* por apenas *R$ [valor]*
(De R$ [valor original])

Disponível [dias da semana] — [horário]
Vagas limitadas!

Para agendar, é só responder esta mensagem ou ligar: [telefone]

_Válido até [data]_`,
  },
  {
    id: 'beleza-captacao-email',
    name: 'Captação de novos clientes',
    category: 'Beleza / Estética',
    channel: 'email',
    subject: 'Conheça o [Nome do salão] — Primeira visita com desconto!',
    body: `Olá, {nome}!

Que tal se presentear? O [Nome do salão/clínica] convida você para conhecer nossos serviços!

Para novos clientes: [X]% de desconto na primeira visita.

Nossos serviços:
✨ [Serviço 1]
✨ [Serviço 2]
✨ [Serviço 3]

Agende pelo link: [link] ou WhatsApp: [número]
📍 [Endereço] — Horários: [horários de funcionamento]

Te esperamos!
[Nome do salão]`,
  },
  {
    id: 'beleza-fidelidade-email',
    name: 'Cartão fidelidade',
    category: 'Beleza / Estética',
    channel: 'email',
    subject: 'Você está quase ganhando um serviço grátis, {nome}!',
    body: `Oi, {nome}!

Você já completou [X] serviços no [Nome do salão] — está quase lá!

No [Y]º serviço, você ganha [prêmio — ex: 1 hidratação grátis]!

Faltam apenas [Z] serviços para a sua recompensa.

Agende seu próximo horário:
📞 [Telefone]
📲 [WhatsApp]
🌐 [Link de agendamento]

Você merece!
[Nome do salão]`,
  },

  // ── Contabilidade / Financeiro ─────────────────────────────────────────────
  {
    id: 'cont-proposta-email',
    name: 'Proposta de serviços contábeis',
    category: 'Contabilidade',
    channel: 'email',
    subject: 'Proposta de serviços — [Nome do escritório contábil]',
    body: `Prezado(a) {nome},

Conforme solicitado, segue nossa proposta de serviços contábeis:

Serviços incluídos:
✅ [Serviço 1 — ex: Abertura de empresa]
✅ [Serviço 2 — ex: Gestão fiscal mensal]
✅ [Serviço 3 — ex: Folha de pagamento]

Valor mensal: R$ [valor]
Forma de pagamento: [condições]

Nosso escritório está registrado no CRC [número] e conta com [X] anos de experiência atendendo [segmento].

Para mais informações ou para iniciarmos:
📞 [Telefone]
📧 [E-mail]

Atenciosamente,
[Nome do contador]
[Nome do escritório] — CRC [número]`,
  },
  {
    id: 'cont-obrigacoes-wa',
    name: 'Alerta de obrigações fiscais',
    category: 'Contabilidade',
    channel: 'whatsapp',
    body: `⚠️ *Alerta fiscal, {nome}!*

Lembrete importante para a sua empresa:

📋 *Obrigação:* [nome da obrigação — ex: DAS, DCTF, SPED]
📅 *Vencimento:* [data]
💰 *Valor estimado:* R$ [valor]

Já está tudo encaminhado pelo nosso escritório. Qualquer dúvida, estamos à disposição!

📞 [Telefone]

_[Nome do escritório] — CRC [número]_`,
  },
  {
    id: 'cont-abertura-wa',
    name: 'Captação — Abertura de empresa',
    category: 'Contabilidade',
    channel: 'whatsapp',
    body: `Olá, {nome}! 👋

Pensando em abrir sua empresa? O *[Nome do escritório]* pode ajudar!

Realizamos abertura de:
✅ MEI
✅ ME / EPP
✅ LTDA / SA
✅ Profissional Liberal (PF)

*Rápido, seguro e com acompanhamento completo.*

Quer uma consultoria gratuita? É só responder esta mensagem!

_[Nome do escritório] — CRC [número]_`,
  },
  {
    id: 'cont-declaracao-email',
    name: 'Campanha Imposto de Renda',
    category: 'Contabilidade',
    channel: 'email',
    subject: 'Declaração de IR [ano]: comece já com nossa ajuda!',
    body: `Olá, {nome}!

Chegou a época do Imposto de Renda! Não deixe para a última hora.

O [Nome do escritório] cuidou da sua declaração nos últimos anos com segurança e eficiência.

Para começar, separe os documentos:
📄 Informe de rendimentos (empregador, bancos, corretoras)
🏠 Compra, venda ou aluguel de imóveis
🏥 Comprovantes de despesas médicas e educação
👶 Dependentes (CPF, nascimento)

Envie seus documentos pelo WhatsApp [número] ou e-mail [email] até [data].

[Nome do contador] — CRC [número]`,
  },

  // ── Tecnologia / SaaS ──────────────────────────────────────────────────────
  {
    id: 'tech-demo-email',
    name: 'Convite para demo',
    category: 'Tecnologia',
    channel: 'email',
    subject: 'Agende sua demonstração gratuita — [Nome do produto]',
    body: `Olá, {nome}!

Você demonstrou interesse em [Nome do produto] e gostaríamos de mostrar como ele pode transformar [área de benefício] da sua empresa.

Em 30 minutos de demonstração você vai ver:
✅ [Funcionalidade/benefício 1]
✅ [Funcionalidade/benefício 2]
✅ [Funcionalidade/benefício 3]

Escolha o melhor horário para você:
🗓️ [Link de agendamento]

Ou responda este e-mail e eu marco para você!

[Nome do responsável comercial]
[Nome da empresa]`,
  },
  {
    id: 'tech-trial-email',
    name: 'Boas-vindas ao trial',
    category: 'Tecnologia',
    channel: 'email',
    subject: 'Seu período de teste começou! Veja como aproveitar ao máximo',
    body: `Olá, {nome}!

Seja bem-vindo(a) ao [Nome do produto]! Seu período gratuito de [X] dias começa agora.

Para tirar o máximo proveito, comece por aqui:
1. [Passo inicial — ex: Configure seu perfil]
2. [Passo 2 — ex: Importe seus dados]
3. [Passo 3 — ex: Convide sua equipe]

📚 Base de conhecimento: [link]
📹 Vídeo de introdução: [link]
💬 Suporte: [email/chat]

Qualquer dúvida, estamos aqui para ajudar!

[Nome da empresa]`,
  },
  {
    id: 'tech-followup-wa',
    name: 'Follow-up de trial',
    category: 'Tecnologia',
    channel: 'whatsapp',
    body: `Oi, {nome}! 👋

Já faz [X] dias desde que você começou a usar o *[Nome do produto]*!

Como está sendo a experiência? Conseguiu [ação principal do produto]?

Se tiver alguma dúvida ou precisar de ajuda para configurar, estou aqui!

Também posso agendar uma chamada de 15 minutos para te ajudar a tirar mais proveito da ferramenta. O que acha?

_[Seu nome] — [Empresa]_`,
  },
  {
    id: 'tech-renovacao-wa',
    name: 'Alerta de renovação',
    category: 'Tecnologia',
    channel: 'whatsapp',
    body: `Olá, {nome}!

Sua assinatura do *[Nome do produto]* vence em *[X] dias* (dia [data]).

Para não ter interrupção no serviço, renove agora:
🌐 [link de renovação]

Está pensando em mudar de plano? Podemos conversar sobre as opções!

📞 [Telefone] | 💬 [WhatsApp]

_[Nome da empresa]_`,
  },

  // ── Eventos ───────────────────────────────────────────────────────────────
  {
    id: 'evento-convite-email',
    name: 'Convite para evento',
    category: 'Eventos',
    channel: 'email',
    subject: 'Você está convidado(a) para [Nome do evento]!',
    body: `Olá, {nome}!

Temos o prazer de convidá-lo(a) para [Nome do evento]!

📅 Data: [data]
⏰ Horário: [horário de início]
📍 Local: [endereço ou plataforma online]
🎯 Tema: [tema do evento]

Programação:
• [Item 1]
• [Item 2]
• [Item 3]

Confirme sua presença até [data]:
🌐 [link de inscrição]

Vagas limitadas!

[Nome da empresa/organizador]`,
  },
  {
    id: 'evento-lembrete-wa',
    name: 'Lembrete de evento',
    category: 'Eventos',
    channel: 'whatsapp',
    body: `Olá, {nome}! 🎉

Lembrando que *[Nome do evento]* é [amanhã / em [X] dias]!

📅 *Data:* [data]
⏰ *Horário:* [hora]
📍 *Local:* [endereço / link online]

Já confirmou sua presença? Se não, ainda há vagas:
👉 [link de inscrição]

Te esperamos! 🚀

_[Nome da empresa]_`,
  },
  {
    id: 'evento-pos-email',
    name: 'Pós-evento — obrigado',
    category: 'Eventos',
    channel: 'email',
    subject: 'Obrigado por participar de [Nome do evento]!',
    body: `Olá, {nome}!

Muito obrigado pela sua participação em [Nome do evento]!

Foi um prazer ter você conosco. Confira os materiais que preparamos:

📊 [Link para slides/apresentações]
📹 [Link para gravação, se disponível]
📄 [Link para materiais complementares]

Sua opinião é muito importante! Avalie o evento: [link da pesquisa]

Fique de olho nas nossas próximas edições e novidades:
🌐 [site] | 📱 [redes sociais]

Até o próximo evento!
[Nome da empresa]`,
  },

  // ── Interativos (Fase 11 da feature de interativas) — 2 por nicho, reply +
  // list, reusando as categorias existentes. "Confirmação de consulta" é o
  // melhor demo: Confirmar/Remarcar/Cancelar é exatamente o caso de uso que
  // um botão resolve melhor que texto livre. Nenhum botão de confirmação de
  // horário usa `intent` — cancelar uma consulta não é pedir pra sair do
  // WhatsApp (ver Camada 6), então fica pra IA/humano ler o clique normal.
  {
    id: 'saude-confirmacao-consulta-wa',
    name: 'Confirmação de consulta',
    category: 'Clínica / Saúde',
    channel: 'whatsapp',
    body: `Olá, {nome}! 👋

Confirmando sua consulta na [Nome da clínica]:

📅 [data] às [horário]
👨‍⚕️ [especialidade/profissional]

Você confirma sua presença?`,
    interactive: {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'Confirmar', id: 'opt_confirmar' },
        { kind: 'reply', label: 'Remarcar', id: 'opt_remarcar' },
        { kind: 'reply', label: 'Cancelar', id: 'opt_cancelar' },
      ],
    },
  },
  {
    id: 'saude-exames-lista-wa',
    name: 'Agendamento de exames',
    category: 'Clínica / Saúde',
    channel: 'whatsapp',
    body: `Olá, {nome}! A [Nome da clínica] tem horários disponíveis esta semana.

Qual exame você quer agendar?`,
    interactive: {
      v: 1, kind: 'list',
      list: {
        buttonText: 'Ver exames',
        sections: [{
          title: 'Exames disponíveis',
          rows: [
            { title: 'Exame de sangue', description: 'Jejum de 8h', rowId: 'row_sangue' },
            { title: 'Raio-X', description: 'Sem preparo', rowId: 'row_raiox' },
            { title: 'Ultrassom', description: 'Consulte preparo específico', rowId: 'row_ultrassom' },
          ],
        }],
      },
    },
  },
  {
    id: 'rest-reserva-confirmacao-wa',
    name: 'Confirmação de reserva',
    category: 'Restaurante',
    channel: 'whatsapp',
    body: `Oi, {nome}! 🍽️

Sua reserva no [Nome do restaurante]:

📅 [data] às [horário]
👥 [número de pessoas] pessoas

Confirma?`,
    interactive: {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'Confirmar', id: 'opt_confirmar' },
        { kind: 'reply', label: 'Remarcar', id: 'opt_remarcar' },
        { kind: 'reply', label: 'Cancelar', id: 'opt_cancelar' },
      ],
    },
  },
  {
    id: 'rest-cardapio-lista-wa',
    name: 'Cardápio interativo',
    category: 'Restaurante',
    channel: 'whatsapp',
    body: `Oi, {nome}! 😋 Vem ver o que preparamos hoje no [Nome do restaurante]:`,
    interactive: {
      v: 1, kind: 'list',
      list: {
        buttonText: 'Ver cardápio',
        sections: [{
          title: 'Cardápio de hoje',
          rows: [
            { title: 'Entradas', description: '[itens e preços]', rowId: 'row_entradas' },
            { title: 'Pratos principais', description: '[itens e preços]', rowId: 'row_principais' },
            { title: 'Sobremesas', description: '[itens e preços]', rowId: 'row_sobremesas' },
          ],
        }],
      },
    },
  },
  {
    id: 'beleza-horario-confirmacao-wa',
    name: 'Confirmação de horário',
    category: 'Beleza / Estética',
    channel: 'whatsapp',
    body: `Oi, {nome}! 💇

Confirmando seu horário no [Nome do salão/clínica]:

📅 [data] às [horário]
✂️ [serviço]

Você confirma?`,
    interactive: {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'Confirmar', id: 'opt_confirmar' },
        { kind: 'reply', label: 'Remarcar', id: 'opt_remarcar' },
        { kind: 'reply', label: 'Cancelar', id: 'opt_cancelar' },
      ],
    },
  },
  {
    id: 'beleza-servicos-lista-wa',
    name: 'Nossos serviços',
    category: 'Beleza / Estética',
    channel: 'whatsapp',
    body: `Oi, {nome}! ✨ Conheça os serviços do [Nome do salão/clínica]:`,
    interactive: {
      v: 1, kind: 'list',
      list: {
        buttonText: 'Ver serviços',
        sections: [{
          title: 'Serviços',
          rows: [
            { title: 'Corte e escova', description: '[preço]', rowId: 'row_corte' },
            { title: 'Coloração', description: '[preço]', rowId: 'row_coloracao' },
            { title: 'Tratamentos faciais', description: '[preço]', rowId: 'row_facial' },
          ],
        }],
      },
    },
  },
  {
    id: 'servicos-followup-orcamento-wa',
    name: 'Follow-up de orçamento',
    category: 'Serviços',
    channel: 'whatsapp',
    body: `Oi, {nome}! 👋

Faz um tempo que enviamos o orçamento de [serviço] e queremos saber sua opinião.

Ainda tem interesse em seguir com o serviço?`,
    interactive: {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'Tenho interesse', id: 'opt_interesse', intent: 'interessado' },
        { kind: 'reply', label: 'Ainda não decidi', id: 'opt_talvez', intent: 'talvez' },
        { kind: 'reply', label: 'Não tenho mais interesse', id: 'opt_sem_interesse', intent: 'sem_interesse' },
      ],
    },
  },
  {
    id: 'servicos-catalogo-lista-wa',
    name: 'Catálogo de serviços',
    category: 'Serviços',
    channel: 'whatsapp',
    body: `Oi, {nome}! Conheça os serviços da [Nome da empresa]:`,
    interactive: {
      v: 1, kind: 'list',
      list: {
        buttonText: 'Ver serviços',
        sections: [{
          title: 'Nossos serviços',
          rows: [
            { title: '[Serviço 1]', description: '[descrição breve]', rowId: 'row_servico_1' },
            { title: '[Serviço 2]', description: '[descrição breve]', rowId: 'row_servico_2' },
            { title: '[Serviço 3]', description: '[descrição breve]', rowId: 'row_servico_3' },
          ],
        }],
      },
    },
  },
]

export const TEMPLATE_CATEGORIES = [...new Set(CAMPAIGN_TEMPLATES.map(t => t.category))]
