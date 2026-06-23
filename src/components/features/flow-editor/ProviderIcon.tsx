import type { SimpleIcon } from 'simple-icons'
import { siAnthropic, siDeepseek, siGooglegemini, siOpenrouter } from 'simple-icons'

interface Props {
  provider: string
  size?: number
}

const PROVIDER_CONFIG: Record<string, { color: string; bg: string; fallback: string }> = {
  anthropic:  { color: '#d4a27f', bg: '#2d1a0e', fallback: 'AN' },
  openai:     { color: '#74aa9c', bg: '#0a1f1c', fallback: 'AI' },
  gemini:     { color: '#4285f4', bg: '#0a1929', fallback: 'GM' },
  groq:       { color: '#f55036', bg: '#1f0800', fallback: 'GQ' },
  openrouter: { color: '#6c47ff', bg: '#110a2e', fallback: 'OR' },
  deepseek:   { color: '#4d9bff', bg: '#091a30', fallback: 'DS' },
  grok:       { color: '#e0e0e0', bg: '#111111', fallback: 'XA' },
}

// Only include icons that are available in the installed version of simple-icons
const ICONS: Partial<Record<string, SimpleIcon>> = {
  anthropic:  siAnthropic,
  deepseek:   siDeepseek,
  gemini:     siGooglegemini,
  openrouter: siOpenrouter,
}

export function ProviderIcon({ provider, size = 24 }: Props) {
  const config = PROVIDER_CONFIG[provider] ?? { color: '#94a3b8', bg: '#1e293b', fallback: '?' }
  const icon = ICONS[provider]

  if (icon) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill={config.color}>
        <path d={icon.path} />
      </svg>
    )
  }

  return (
    <span
      style={{
        fontSize: size * 0.42,
        fontWeight: 800,
        color: config.color,
        letterSpacing: '-0.02em',
        fontFamily: 'system-ui, sans-serif',
      }}
    >
      {config.fallback}
    </span>
  )
}
