import * as Sentry from '@sentry/react'
import { hasAnalyticsConsent } from './analytics'

// Captura básica de erro (mensagem + stack trace) roda sempre, sob legítimo
// interesse (Art. 7º IX — segurança/estabilidade da plataforma, não precisa
// de consentimento). Session Replay é mais sensível e só ativa com o mesmo
// consentimento do aviso de cookies que já controla o Google Analytics
// (ver analytics.ts).
export function initSentry() {
  const dsn = import.meta.env.VITE_SENTRY_DSN
  if (!dsn) return

  const replayAllowed = hasAnalyticsConsent()

  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    release: import.meta.env.VITE_APP_VERSION ?? 'unknown',
    tracesSampleRate: 0.1,
    integrations: [
      Sentry.browserTracingIntegration(),
      ...(replayAllowed ? [Sentry.replayIntegration({ maskAllText: true, blockAllMedia: true })] : []),
    ],
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: replayAllowed ? 1.0 : 0,
    beforeSend(event) {
      const frames = event.exception?.values?.[0]?.stacktrace?.frames ?? []
      if (frames.some(f => f.filename?.includes('chrome-extension://'))) return null
      return event
    },
  })
}

export function setSentryUser(userId: string, orgId?: string) {
  Sentry.setUser({ id: userId })
  if (orgId) Sentry.setTag('org_id', orgId)
}

export function clearSentryUser() {
  Sentry.setUser(null)
  Sentry.setTag('org_id', '')
}

export { Sentry }
