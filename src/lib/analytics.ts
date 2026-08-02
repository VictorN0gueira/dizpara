// Google Analytics 4 — carregado SOMENTE após consentimento (opt-in), para
// respeitar a LGPD e o aviso de cookies do site. O Measurement ID é público
// por design (fica exposto no cliente de qualquer forma).
//
// Fluxo:
//   - main.tsx chama maybeLoadGA() no boot → carrega o GA só se o usuário já
//     consentiu numa visita anterior.
//   - CookieNotice chama loadGA() quando o usuário clica em "Aceitar".
//   - ScrollToTop chama trackPageView() a cada troca de rota (SPA) — no-op
//     enquanto o GA não estiver carregado.

// ID da propriedade GA4 ATIVA e verificada (teste de conexão do Google = verde).
// Atenção: existe uma propriedade DUPLICADA no GA (stream id G-LYYX5MQJ8C) que NÃO
// recebe dados — ignore-a/exclua-a no painel. O site só envia para o ID abaixo.
const GA_ID = 'G-6NJW38M7D7'
const CONSENT_KEY = 'cookie-consent-v2' // 'granted' | 'denied'

declare global {
  interface Window {
    dataLayer: unknown[]
    gtag?: (...args: unknown[]) => void
  }
}

let loaded = false

/** Carrega o gtag.js e configura o GA4 (sem page_view automático — controlamos no SPA). */
export function loadGA(): void {
  if (loaded || !GA_ID) return
  loaded = true

  const script = document.createElement('script')
  script.async = true
  script.src = `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`
  document.head.appendChild(script)

  window.dataLayer = window.dataLayer || []
  // gtag.js exige que cada chamada empurre o próprio objeto `arguments`.
  // Tipado como varargs para o TS; precisa ser function expression (não arrow)
  // para ter `arguments`.
  const gtag = (function () {
    window.dataLayer.push(arguments) // eslint-disable-line prefer-rest-params
  }) as (...args: unknown[]) => void
  window.gtag = gtag

  gtag('js', new Date())
  // send_page_view: false → enviamos page_view manualmente a cada rota (SPA).
  // anonymize_ip: anonimiza o IP (boa prática LGPD).
  gtag('config', GA_ID, { send_page_view: false, anonymize_ip: true })
}

/** True se o usuário já consentiu com cookies de analytics. */
export function hasAnalyticsConsent(): boolean {
  try { return localStorage.getItem(CONSENT_KEY) === 'granted' } catch { return false }
}

/** Nome do evento disparado quando a escolha de consentimento muda — sentry.ts
 *  escuta pra parar o Session Replay imediatamente ao revogar (Fase 18.3). */
export const ANALYTICS_CONSENT_CHANGED_EVENT = 'analytics-consent-changed'

/** Persiste a escolha de consentimento. */
export function setAnalyticsConsent(granted: boolean): void {
  try { localStorage.setItem(CONSENT_KEY, granted ? 'granted' : 'denied') } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent(ANALYTICS_CONSENT_CHANGED_EVENT, { detail: { granted } }))
}

/** True se o usuário já respondeu ao aviso de cookies (aceitou ou recusou). */
export function hasCookieChoice(): boolean {
  try { return localStorage.getItem(CONSENT_KEY) !== null } catch { return false }
}

/** Limpa a escolha de consentimento — usado pelo link "Preferências de cookies"
 *  do rodapé público, para visitantes não logados revogarem/refazerem a escolha
 *  sem precisar acessar Configurações (que exige login). */
export function resetCookieChoice(): void {
  try { localStorage.removeItem(CONSENT_KEY) } catch { /* ignore */ }
}

/** Carrega o GA no boot apenas se já houver consentimento. */
export function maybeLoadGA(): void {
  if (hasAnalyticsConsent()) loadGA()
}

/** Envia um page_view (no-op se o GA não estiver carregado). */
export function trackPageView(path: string): void {
  if (typeof window.gtag !== 'function') return
  window.gtag('event', 'page_view', {
    page_path: path,
    page_location: window.location.href,
    page_title: document.title,
  })
}
