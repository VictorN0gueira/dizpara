// Tabela de preço da OpenAI pros 5 modelos usados com a chave PRÓPRIA da
// plataforma (OPENAI_API_KEY) — ver levantamento completo em
// docs/superpowers/specs/2026-09-03-monitoramento-custo-ia-design.md.
// Preços conferidos em developers.openai.com/api/docs/pricing (2026-09-03).
// Reconferir aqui antes de mudar — a OpenAI já cortou preço 2x este ano.
export interface AiPricing {
  inputPerMillionUsd?: number
  outputPerMillionUsd?: number
  perMinuteAudioUsd?: number
}

export const AI_PRICING: Record<string, AiPricing> = {
  'gpt-4o': { inputPerMillionUsd: 2.50, outputPerMillionUsd: 10.00 },
  'gpt-4o-mini': { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.60 },
  'gpt-4.1-mini': { inputPerMillionUsd: 0.40, outputPerMillionUsd: 1.60 },
  'text-embedding-3-small': { inputPerMillionUsd: 0.02 },
  'whisper-1': { perMinuteAudioUsd: 0.006 },
  // Confirmado via anthropic.com/claude/haiku e anthropic.com/news/claude-haiku-4-5
  // (2026-09-04) — usado por generate-message quando model='claude' (hoje
  // inatingível pelo frontend, mas instrumentado pra não ficar invisível se
  // alguém religar essa opção no futuro).
  'claude-haiku-4-5-20251001': { inputPerMillionUsd: 1.00, outputPerMillionUsd: 5.00 },
}

// A chave de busca é o literal EXATO pedido na chamada (ex: 'gpt-4o-mini'),
// nunca o valor `data.model` ecoado na resposta da OpenAI — a API costuma
// devolver um snapshot datado (ex: gpt-4o-mini-2024-07-18) que quebraria o
// match. Todo ponto instrumentado grava o literal que pediu, não o ecoado.
export function calculateAiCost(
  model: string,
  usage: { inputTokens?: number; outputTokens?: number; audioSeconds?: number },
): { costUsd: number; costKnown: boolean } {
  const pricing = AI_PRICING[model]
  if (!pricing) return { costUsd: 0, costKnown: false }
  let cost = 0
  if (usage.inputTokens && pricing.inputPerMillionUsd) {
    cost += (usage.inputTokens / 1_000_000) * pricing.inputPerMillionUsd
  }
  if (usage.outputTokens && pricing.outputPerMillionUsd) {
    cost += (usage.outputTokens / 1_000_000) * pricing.outputPerMillionUsd
  }
  if (usage.audioSeconds && pricing.perMinuteAudioUsd) {
    cost += (usage.audioSeconds / 60) * pricing.perMinuteAudioUsd
  }
  return { costUsd: cost, costKnown: true }
}
