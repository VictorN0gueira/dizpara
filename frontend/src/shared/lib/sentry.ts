import * as Sentry from '@sentry/react'
import { hasAnalyticsConsent, ANALYTICS_CONSENT_CHANGED_EVENT } from './analytics'

// Fase 18.3 (ALTO/LGPD): breadcrumbs de fetch/xhr gravam a URL completa das
// chamadas PostgREST, incluindo query string — `?email=eq.joao@empresa.com`,
// `?phone=eq.5511...`, IDs em `id=in.(...)`. Remove a query string de
// qualquer breadcrumb de rede antes de enviar; mantém origin+path (útil pra
// debug) sem o conteúdo sensível.
function scrubBreadcrumbUrl(url: string): string {
  try {
    const parsed = new URL(url, window.location.origin)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return url.split('?')[0]
  }
}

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
    beforeBreadcrumb(breadcrumb) {
      if ((breadcrumb.category === 'fetch' || breadcrumb.category === 'xhr') && typeof breadcrumb.data?.url === 'string') {
        breadcrumb.data.url = scrubBreadcrumbUrl(breadcrumb.data.url)
      }
      return breadcrumb
    },
  })

  // Fase 18.3: hasAnalyticsConsent() só era lida uma vez, no boot — revogar
  // o consentimento depois (link "Preferências de cookies"/Settings) não
  // desligava o Replay já em andamento até o próximo reload. Reage ao
  // evento disparado por setAnalyticsConsent() e para a gravação na hora.
  window.addEventListener(ANALYTICS_CONSENT_CHANGED_EVENT, (e) => {
    const granted = (e as CustomEvent<{ granted: boolean }>).detail?.granted
    if (!granted) Sentry.getReplay()?.stop()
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
