// src/components/features/flow-editor/ai-providers.ts

export type ProviderFormat = 'openai' | 'anthropic' | 'gemini'

export interface AiModel {
  id: string
  label: string
}

export interface AiProvider {
  key: string
  label: string
  baseUrl: string
  format: ProviderFormat
  models: AiModel[]
}

export const AI_PROVIDERS: AiProvider[] = [
  {
    key: 'anthropic',
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    format: 'anthropic',
    models: [
      { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku (rápido, econômico)' },
      { id: 'claude-sonnet-4-6',          label: 'Claude Sonnet (recomendado) ★' },
      { id: 'claude-opus-4-8',            label: 'Claude Opus (poderoso)' },
    ],
  },
  {
    key: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com',
    format: 'openai',
    models: [
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini (rápido, econômico)' },
      { id: 'gpt-4o',       label: 'GPT-4o (recomendado) ★' },
      { id: 'gpt-4.1',      label: 'GPT-4.1 (poderoso)' },
    ],
  },
  {
    key: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    format: 'gemini',
    models: [
      { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash (rápido)' },
      { id: 'gemini-2.5-pro',   label: 'Gemini 2.5 Pro (poderoso) ★' },
    ],
  },
  {
    key: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai',
    format: 'openai',
    models: [
      { id: 'llama-3.1-8b-instant',    label: 'Llama 3.1 8B (ultra rápido)' },
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B (recomendado) ★' },
      { id: 'mixtral-8x7b-32768',      label: 'Mixtral 8x7B (contexto longo)' },
    ],
  },
  {
    key: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api',
    format: 'openai',
    models: [
      { id: 'anthropic/claude-sonnet-4-6',       label: 'Claude Sonnet via OR ★' },
      { id: 'google/gemini-2.5-pro',              label: 'Gemini 2.5 Pro via OR' },
      { id: 'meta-llama/llama-3.3-70b-instruct',  label: 'Llama 3.3 70B via OR' },
    ],
  },
  {
    key: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    format: 'openai',
    models: [
      { id: 'deepseek-chat',     label: 'DeepSeek V3 (balanceado) ★' },
      { id: 'deepseek-reasoner', label: 'DeepSeek R1 (raciocínio)' },
    ],
  },
  {
    key: 'grok',
    label: 'Grok (xAI)',
    baseUrl: 'https://api.x.ai',
    format: 'openai',
    models: [
      { id: 'grok-3-mini', label: 'Grok 3 Mini (rápido)' },
      { id: 'grok-3',      label: 'Grok 3 (poderoso) ★' },
    ],
  },
]

export function getProvider(key: string): AiProvider | undefined {
  return AI_PROVIDERS.find(p => p.key === key)
}
