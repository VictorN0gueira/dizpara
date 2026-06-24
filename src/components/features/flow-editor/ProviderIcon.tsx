import type { SimpleIcon } from 'simple-icons'
import { siAnthropic, siDeepseek, siGooglegemini, siOpenrouter } from 'simple-icons'

interface Props {
  provider: string
  size?: number
}

const PROVIDER_COLOR: Record<string, string> = {
  anthropic:  '#d4a27f',
  openai:     '#74aa9c',
  gemini:     '#4285f4',
  groq:       '#f55036',
  openrouter: '#9066ff',
  deepseek:   '#4d9bff',
  grok:       '#d1d5db',
}

const PROVIDER_FALLBACK: Record<string, string> = {
  groq: 'G',
  grok: 'x',
}

const SI_ICONS: Partial<Record<string, SimpleIcon>> = {
  anthropic:  siAnthropic,
  deepseek:   siDeepseek,
  gemini:     siGooglegemini,
  openrouter: siOpenrouter,
}

// OpenAI logo path — not in simple-icons v16, embedded inline
const OPENAI_PATH =
  'M37.532 16.87a9.963 9.963 0 0 0-.856-8.184 10.078 10.078 0 0 0-10.855-4.835 9.964 9.964 0 0 0-6.714-2.983 10.079 10.079 0 0 0-9.617 6.991 9.967 9.967 0 0 0-6.663 4.834 10.079 10.079 0 0 0 1.24 11.817 9.965 9.965 0 0 0 .856 8.185 10.079 10.079 0 0 0 10.855 4.835 9.965 9.965 0 0 0 6.713 2.983 10.079 10.079 0 0 0 9.617-6.992 9.967 9.967 0 0 0 6.663-4.834 10.079 10.079 0 0 0-1.239-11.816zm-17.081 23.614a7.482 7.482 0 0 1-4.807-1.74l.237-.13 7.964-4.596a1.296 1.296 0 0 0 .655-1.134V19.054l3.366 1.944a.12.12 0 0 1 .066.092v9.299a7.505 7.505 0 0 1-7.48 7.095zm-16.124-6.876a7.484 7.484 0 0 1-.894-5.023l.237.141 7.964 4.596a1.297 1.297 0 0 0 1.308 0l9.724-5.614v3.888a.12.12 0 0 1-.048.103l-8.051 4.649a7.504 7.504 0 0 1-10.24-2.739zm-2.09-17.41a7.482 7.482 0 0 1 3.9-3.287V21.68a1.297 1.297 0 0 0 .654 1.132l9.723 5.614-3.366 1.944a.12.12 0 0 1-.114.012L8.589 25.73a7.504 7.504 0 0 1-.352-9.732zm27.658 6.437l-9.724-5.615 3.367-1.943a.121.121 0 0 1 .114-.012l8.048 4.648a7.498 7.498 0 0 1-1.158 13.528v-9.476a1.293 1.293 0 0 0-.647-1.13zm3.35-5.043l-.238-.14-7.965-4.6a1.298 1.298 0 0 0-1.308 0L13.609 12.17v-3.888a.12.12 0 0 1 .048-.103l8.05-4.645a7.497 7.497 0 0 1 11.135 7.763zm-21.063 6.929l-3.367-1.944a.12.12 0 0 1-.065-.092v-9.299a7.497 7.497 0 0 1 12.293-5.756l-.238.13-7.965 4.596a1.296 1.296 0 0 0-.654 1.132l-.004 11.233zm1.829-3.943l4.33-2.501 4.332 2.5v4.999l-4.331 2.5-4.331-2.5V21.58z'

export function ProviderIcon({ provider, size = 24 }: Props) {
  const color = PROVIDER_COLOR[provider] ?? '#94a3b8'

  if (provider === 'openai') {
    return (
      <svg width={size} height={size} viewBox="0 0 41 41" fill={color}>
        <path d={OPENAI_PATH} />
      </svg>
    )
  }

  const siIcon = SI_ICONS[provider]
  if (siIcon) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
        <path d={siIcon.path} />
      </svg>
    )
  }

  // Styled monogram fallback for providers without icons (Groq, Grok)
  const fallback = PROVIDER_FALLBACK[provider] ?? '?'
  const isSingle = fallback.length === 1
  return (
    <span
      style={{
        fontSize: Math.round(size * (isSingle ? 0.72 : 0.42)),
        fontWeight: 900,
        color,
        letterSpacing: isSingle ? '-0.02em' : '-0.04em',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        lineHeight: 1,
        userSelect: 'none',
      }}
    >
      {fallback}
    </span>
  )
}
