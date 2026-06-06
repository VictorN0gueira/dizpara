import * as Sentry from '@sentry/react'

export function initSentry() {
  const dsn = import.meta.env.VITE_SENTRY_DSN
  if (!dsn) return

  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    release: import.meta.env.VITE_APP_VERSION ?? 'unknown',
    tracesSampleRate: 0.1,
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.replayIntegration({ maskAllText: true, blockAllMedia: true }),
    ],
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 1.0,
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
