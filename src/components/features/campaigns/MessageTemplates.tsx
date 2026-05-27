import { useState } from 'react'
import { createPortal } from 'react-dom'
import { X, MagnifyingGlass, Lightning, Check, Megaphone, ArrowCounterClockwise, Heart, HandWaving, Envelope } from '@phosphor-icons/react'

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
      return t.label.toLowerCase().includes(q) || t.preview.toLowerCase().includes(q)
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
            {CATEGORIES.filter(c =>
              c.key === 'all' || c.key !== 'email' || channel === 'email'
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
