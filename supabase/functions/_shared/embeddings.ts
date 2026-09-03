// Chamadas de embeddings pros 5 providers suportados pela Base de
// Conhecimento. OpenAI/Groq/OpenRouter/DeepSeek expoem o mesmo formato de
// request/response no estilo OpenAI (so mudam URL base e modelo); Gemini tem
// formato proprio (batchEmbedContents, header x-goog-api-key).

export type EmbeddingProvider = 'openai' | 'gemini' | 'groq' | 'openrouter' | 'deepseek'

type OpenAiCompatibleProvider = 'openai' | 'groq' | 'openrouter' | 'deepseek'

const OPENAI_COMPATIBLE: Record<OpenAiCompatibleProvider, { baseUrl: string; model: string; dimension: number }> = {
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'text-embedding-3-small', dimension: 1536 },
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'nomic-embed-text-v1_5', dimension: 768 },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/text-embedding-3-small', dimension: 1536 },
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-embedding-v2', dimension: 768 },
}

const GEMINI_MODEL = 'models/text-embedding-004'
const GEMINI_DIMENSION = 768
const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:batchEmbedContents'

export function getEmbeddingDimension(provider: EmbeddingProvider): number {
  if (provider === 'gemini') return GEMINI_DIMENSION
  return OPENAI_COMPATIBLE[provider].dimension
}

export interface EmbedResult {
  embeddings: number[][]
  promptTokens?: number
}

async function embedOpenAiCompatible(baseUrl: string, apiKey: string, model: string, input: string[]): Promise<EmbedResult> {
  const res = await fetch(`${baseUrl}/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ input, model }),
  })
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`Embeddings error ${res.status}: ${errBody.slice(0, 300)}`)
  }
  const data = await res.json() as {
    data: Array<{ embedding: number[]; index: number }>
    usage?: { prompt_tokens?: number }
  }
  return {
    embeddings: data.data.sort((a, b) => a.index - b.index).map((d) => d.embedding),
    promptTokens: data.usage?.prompt_tokens,
  }
}

async function embedGemini(apiKey: string, input: string[]): Promise<EmbedResult> {
  const res = await fetch(GEMINI_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      requests: input.map((text) => ({ model: GEMINI_MODEL, content: { parts: [{ text }] } })),
    }),
  })
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`Gemini embeddings error ${res.status}: ${errBody.slice(0, 300)}`)
  }
  const data = await res.json() as { embeddings: Array<{ values: number[] }> }
  return { embeddings: data.embeddings.map((e) => e.values) }
}

export async function embedTexts(provider: EmbeddingProvider, apiKey: string, input: string[]): Promise<EmbedResult> {
  if (provider === 'gemini') return embedGemini(apiKey, input)
  const config = OPENAI_COMPATIBLE[provider]
  return embedOpenAiCompatible(config.baseUrl, apiKey, config.model, input)
}

export function checkProviderLock(
  existingProvider: string | null,
  newProvider: string,
): { allowed: boolean; message?: string } {
  if (!existingProvider) return { allowed: true }
  if (existingProvider === newProvider) return { allowed: true }
  return {
    allowed: false,
    message: `Esta organização já tem documentos usando o provider "${existingProvider}". Para usar "${newProvider}", apague todos os documentos existentes primeiro.`,
  }
}
