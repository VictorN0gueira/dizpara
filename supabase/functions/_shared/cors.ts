// CORS utilitário centralizado para todas as Edge Functions.
//
// Dois perfis:
//   corsApp(req)    — endpoints que só devem ser chamados do app DizPara
//   corsPublicHeaders — endpoints verdadeiramente públicos (formulários embed, webhooks)
//
// Uso:
//   import { corsApp, corsPublicHeaders } from '../_shared/cors.ts'
//
//   Deno.serve(async (req) => {
//     const cors = corsApp(req)
//     if (req.method === 'OPTIONS') return new Response(null, { headers: cors })
//     return new Response(JSON.stringify(data), { headers: { ...cors, 'Content-Type': 'application/json' } })
//   })

const ALLOWED_ORIGINS = new Set([
  'https://dizpara.com',
  'https://www.dizpara.com',
  'https://dizpara.com.br',
  'https://www.dizpara.com.br',
  'https://app.dizpara.com',
])

function isAllowedOrigin(origin: string): boolean {
  if (ALLOWED_ORIGINS.has(origin)) return true
  // Aceita qualquer porta localhost em desenvolvimento
  if (/^http:\/\/localhost(:\d+)?$/.test(origin)) return true
  return false
}

/** Retorna headers CORS restritos à allowlist do app. */
export function corsApp(req: Request, methods = 'POST, OPTIONS'): Record<string, string> {
  const origin = req.headers.get('Origin') ?? ''
  const allowedOrigin = isAllowedOrigin(origin) ? origin : 'https://dizpara.com.br'
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': methods,
    'Vary': 'Origin',
  }
}

/** Headers CORS abertos — use APENAS para endpoints públicos (formulários embed, webhooks). */
export const corsPublicHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
