// Detecção determinística (sem IA) de pedido de parada / reclamação em
// mensagens inbound de WhatsApp — Fase 2.4 do plano de melhorias de Leads.
//
// Por quê determinístico: isso roda em TODA mensagem recebida. Com IA seria
// custo recorrente da plataforma sem receita associada (ver "Economia da IA"
// no plano). Regex/substring é grátis e roda em qualquer volume.
//
// Dois níveis de confiança:
// - ALTA: pedido direto (incl. variantes com erro de escrita), ameaça legal,
//   bloqueio anunciado, acusação de spam → pausa o envio automaticamente.
// - MÉDIA: negativa ambígua ("sem interesse") ou irritação sem pedido
//   explícito → só sinaliza pra revisão humana, não pausa.
//
// "Na dúvida, pausa": pausar é reversível (um clique pra desfazer) e barato;
// continuar disparando pra quem pediu pra parar é o erro caro. Por isso a
// lista de ALTA confiança é deliberadamente ampla, incluindo palavras curtas
// e comuns — o custo de um falso positivo aqui é baixo.
//
// Lista versionada aqui, não regex espalhado pelo código — vai crescer com
// o uso real (ver plano, Fase 2.4).

export type OptOutConfidence = 'alta' | 'media'

export interface OptOutSignal {
  confidence: OptOutConfidence
  category: string
  matchedPhrase: string
}

interface PhraseGroup {
  category: string
  phrases: string[]
}

const ALTA_CONFIANCA: PhraseGroup[] = [
  {
    category: 'pedido_direto',
    phrases: [
      // pedido direto
      'pare', 'parar', 'para de mandar', 'chega', 'basta',
      'cancela', 'cancelar', 'descadastrar', 'descadastra',
      'sair da lista', 'me tira', 'me tire', 'me remove', 'me exclui', 'remover',
      'cancelar inscricao', 'unsubscribe', 'stop',
      // erro de escrita / informal (mesma intenção, grafia diferente)
      'nao quero', 'naum', 'num quero', 'pra de', 'para de me manda',
      'descadastra ai', 'cancela ai', 'ja falei que nao', 'ja disse que nao',
      'nao insista', 'nao insiste',
    ],
  },
  {
    category: 'ameaca_legal',
    phrases: [
      'procon', 'denunciar', 'denuncia', 'vou denunciar', 'processar', 'processo',
      'advogado', 'justica', 'lgpd', 'anatel', 'orgao de defesa', 'direito do consumidor',
    ],
  },
  {
    category: 'bloqueio_anunciado',
    phrases: [
      'vou bloquear', 'bloqueado', 'bloqueando', 'vou reportar',
      'vou marcar como spam', 'denunciar numero',
    ],
  },
  {
    category: 'acusacao_spam',
    phrases: [
      'e spam', 'propaganda', 'nao autorizei', 'nao pedi',
      'de onde tirou meu numero', 'quem te deu meu contato', 'como conseguiu meu numero',
    ],
  },
]

const MEDIA_CONFIANCA: PhraseGroup[] = [
  {
    category: 'sem_interesse',
    phrases: [
      'nao tenho interesse', 'sem interesse', 'nao me interessa', 'nao preciso',
      'nao e do meu interesse', 'obrigado mas nao', 'agradeco mas nao',
    ],
  },
  {
    category: 'irritacao',
    phrases: [
      'me deixa em paz', 'para de encher', 'nao enche', 'chega disso', 'cansei',
      'insuportavel',
    ],
  },
]

// Normaliza: minúsculas, sem acento, sem pontuação repetida, espaços colapsados.
// "Já Falei Que NÃO!!!" e "ja falei que nao" precisam bater no mesmo match.
function normalize(text: string): string {
  return text
    .normalize('NFD').replace(new RegExp('[\\u0300-\\u036f]', 'g'), '')
    .toLowerCase()
    .replace(/[!?.,;]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Retorna o sinal de maior confiança encontrado na mensagem, ou null. */
export function detectOptOutSignal(rawText: string): OptOutSignal | null {
  const text = normalize(rawText)
  if (!text) return null

  for (const { category, phrases } of ALTA_CONFIANCA) {
    for (const phrase of phrases) {
      if (text.includes(phrase)) return { confidence: 'alta', category, matchedPhrase: phrase }
    }
  }
  for (const { category, phrases } of MEDIA_CONFIANCA) {
    for (const phrase of phrases) {
      if (text.includes(phrase)) return { confidence: 'media', category, matchedPhrase: phrase }
    }
  }
  return null
}
