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
      { id: 'claude-haiku-4-5-20251001',  label: 'Claude Haiku 4.5 — rápido, econômico' },
      { id: 'claude-sonnet-4-6',           label: 'Claude Sonnet 4.6 — recomendado ★' },
      { id: 'claude-opus-4-8',             label: 'Claude Opus 4.8 — máximo poder' },
      { id: 'claude-3-5-haiku-20241022',   label: 'Claude 3.5 Haiku' },
      { id: 'claude-3-5-sonnet-20241022',  label: 'Claude 3.5 Sonnet' },
      { id: 'claude-3-opus-20240229',      label: 'Claude 3 Opus' },
      { id: 'claude-3-sonnet-20240229',    label: 'Claude 3 Sonnet' },
      { id: 'claude-3-haiku-20240307',     label: 'Claude 3 Haiku' },
    ],
  },
  {
    key: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com',
    format: 'openai',
    models: [
      { id: 'gpt-4o-mini',   label: 'GPT-4o Mini — rápido, econômico' },
      { id: 'gpt-4o',        label: 'GPT-4o — recomendado ★' },
      { id: 'gpt-4.1-mini',  label: 'GPT-4.1 Mini' },
      { id: 'gpt-4.1',       label: 'GPT-4.1' },
      { id: 'gpt-4-turbo',   label: 'GPT-4 Turbo' },
      { id: 'gpt-4',         label: 'GPT-4' },
      { id: 'o4-mini',       label: 'o4 Mini — raciocínio, econômico' },
      { id: 'o3-mini',       label: 'o3 Mini — raciocínio' },
      { id: 'o3',            label: 'o3 — raciocínio avançado' },
      { id: 'o1-mini',       label: 'o1 Mini' },
      { id: 'o1',            label: 'o1' },
      { id: 'gpt-3.5-turbo', label: 'GPT-3.5 Turbo — econômico' },
    ],
  },
  {
    key: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    format: 'gemini',
    models: [
      { id: 'gemini-2.0-flash',          label: 'Gemini 2.0 Flash — rápido ★' },
      { id: 'gemini-2.0-flash-lite',     label: 'Gemini 2.0 Flash Lite — econômico' },
      { id: 'gemini-2.5-flash-preview',  label: 'Gemini 2.5 Flash Preview' },
      { id: 'gemini-2.5-pro',            label: 'Gemini 2.5 Pro — máximo poder' },
      { id: 'gemini-1.5-flash',          label: 'Gemini 1.5 Flash' },
      { id: 'gemini-1.5-flash-8b',       label: 'Gemini 1.5 Flash 8B' },
      { id: 'gemini-1.5-pro',            label: 'Gemini 1.5 Pro' },
    ],
  },
  {
    key: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai',
    format: 'openai',
    models: [
      { id: 'llama-3.1-8b-instant',              label: 'Llama 3.1 8B — ultra rápido' },
      { id: 'llama-3.3-70b-versatile',            label: 'Llama 3.3 70B — recomendado ★' },
      { id: 'llama-3.3-70b-specdec',              label: 'Llama 3.3 70B SpecDec' },
      { id: 'llama-4-scout-17b-16e-instruct',     label: 'Llama 4 Scout 17B' },
      { id: 'llama-4-maverick-17b-128e-instruct', label: 'Llama 4 Maverick 17B' },
      { id: 'llama-3.2-90b-vision-preview',       label: 'Llama 3.2 90B Vision' },
      { id: 'llama-3.2-11b-vision-preview',       label: 'Llama 3.2 11B Vision' },
      { id: 'llama-3.2-3b-preview',               label: 'Llama 3.2 3B' },
      { id: 'llama-3.2-1b-preview',               label: 'Llama 3.2 1B — econômico' },
      { id: 'mixtral-8x7b-32768',                 label: 'Mixtral 8x7B — contexto longo' },
      { id: 'gemma2-9b-it',                       label: 'Gemma 2 9B' },
      { id: 'deepseek-r1-distill-llama-70b',      label: 'DeepSeek R1 (Llama 70B)' },
      { id: 'qwen-qwq-32b',                       label: 'Qwen QwQ 32B' },
    ],
  },
  {
    key: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api',
    format: 'openai',
    models: [
      { id: 'anthropic/claude-sonnet-4-6',                  label: 'Claude Sonnet 4.6 ★' },
      { id: 'anthropic/claude-opus-4-8',                    label: 'Claude Opus 4.8' },
      { id: 'anthropic/claude-3-5-sonnet',                  label: 'Claude 3.5 Sonnet' },
      { id: 'openai/gpt-4o',                                label: 'GPT-4o' },
      { id: 'openai/gpt-4o-mini',                           label: 'GPT-4o Mini' },
      { id: 'openai/o3-mini',                               label: 'o3 Mini' },
      { id: 'google/gemini-2.5-pro',                        label: 'Gemini 2.5 Pro' },
      { id: 'google/gemini-2.0-flash',                      label: 'Gemini 2.0 Flash' },
      { id: 'meta-llama/llama-3.3-70b-instruct',            label: 'Llama 3.3 70B' },
      { id: 'meta-llama/llama-4-maverick',                  label: 'Llama 4 Maverick' },
      { id: 'deepseek/deepseek-chat-v3',                    label: 'DeepSeek V3' },
      { id: 'deepseek/deepseek-r1',                         label: 'DeepSeek R1' },
      { id: 'mistralai/mistral-large',                      label: 'Mistral Large' },
      { id: 'mistralai/mistral-small-3.1-24b-instruct',     label: 'Mistral Small 3.1 24B' },
      { id: 'qwen/qwq-32b',                                 label: 'Qwen QwQ 32B' },
      { id: 'x-ai/grok-3-mini-beta',                        label: 'Grok 3 Mini' },
    ],
  },
  {
    key: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    format: 'openai',
    models: [
      { id: 'deepseek-chat',     label: 'DeepSeek V3 — recomendado ★' },
      { id: 'deepseek-reasoner', label: 'DeepSeek R1 — raciocínio avançado' },
    ],
  },
  {
    key: 'grok',
    label: 'Grok (xAI)',
    baseUrl: 'https://api.x.ai',
    format: 'openai',
    models: [
      { id: 'grok-3-mini',  label: 'Grok 3 Mini — rápido, econômico' },
      { id: 'grok-3',       label: 'Grok 3 — recomendado ★' },
      { id: 'grok-2',       label: 'Grok 2' },
      { id: 'grok-2-vision', label: 'Grok 2 Vision' },
    ],
  },
]

export function getProvider(key: string): AiProvider | undefined {
  return AI_PROVIDERS.find(p => p.key === key)
}
