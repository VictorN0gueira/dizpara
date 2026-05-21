import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

function sheetToCsvUrl(input: string): string | null {
  // Aceita qualquer URL do Google Sheets e converte para export CSV
  const match = input.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/)
  if (!match) return null
  const id = match[1]
  const gidMatch = input.match(/[#&?]gid=(\d+)/)
  const gid = gidMatch ? gidMatch[1] : '0'
  return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: CORS })

  let body: { url?: string }
  try { body = await req.json() } catch { return new Response(JSON.stringify({ error: 'JSON inválido' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } }) }

  const { url } = body
  if (!url) return new Response(JSON.stringify({ error: 'url é obrigatório' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } })

  // Só permite domínios Google Sheets (segurança)
  const allowed = url.includes('docs.google.com/spreadsheets') || url.includes('docs.google.com/spreadsheets')
  if (!allowed) return new Response(JSON.stringify({ error: 'Apenas Google Sheets é aceito' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } })

  const csvUrl = sheetToCsvUrl(url) ?? url
  try {
    const res = await fetch(csvUrl, { redirect: 'follow' })
    if (!res.ok) {
      return new Response(
        JSON.stringify({ error: `Google retornou ${res.status}. Verifique se a planilha está compartilhada publicamente.` }),
        { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } },
      )
    }
    const csv = await res.text()
    return new Response(JSON.stringify({ csv }), { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } })
  } catch (e) {
    return new Response(
      JSON.stringify({ error: 'Não foi possível buscar a planilha. Verifique o link e as permissões.' }),
      { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } },
    )
  }
})
