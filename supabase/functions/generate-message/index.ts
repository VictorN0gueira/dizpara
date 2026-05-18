import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY') ?? ''
const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY') ?? ''

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  // Autenticar usuário via JWT
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Não autenticado' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Usar ANON_KEY para validar JWT de usuário (nunca SERVICE_KEY para esse fim)
  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
  })
  const { data: { user }, error: authErr } = await userClient.auth.getUser()
  if (authErr || !user) {
    return new Response(JSON.stringify({ error: 'Token inválido' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Gate de plano — o gerador com IA é exclusivo dos planos Pro e Business.
  // Backend é o árbitro: bloqueia mesmo que alguém chame a função direto.
  const { data: profile } = await userClient
    .from('profiles').select('org_id').eq('id', user.id).single()
  const { data: org } = profile
    ? await userClient.from('organizations').select('plan').eq('id', profile.org_id).single()
    : { data: null }
  if (!org || org.plan === 'inicial') {
    return new Response(JSON.stringify({ error: 'O gerador com IA está disponível apenas nos planos Pro e Business.' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { prompt, channel, tone, model } = await req.json() as {
    prompt: string
    channel: 'whatsapp' | 'email'
    tone: 'formal' | 'informal' | 'urgente' | 'amigavel'
    model: 'claude' | 'openai'
  }

  if (!prompt?.trim()) {
    return new Response(JSON.stringify({ error: 'Prompt obrigatório' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const CHANNEL_GUIDE = channel === 'whatsapp'
    ? `WhatsApp marketing message formatting rules:
- Write 3-5 short blocks separated by a BLANK LINE (\\n\\n) between each block
- Use *word* (asterisks) to make 1-2 key phrases BOLD — WhatsApp renders this natively
- Use _word_ (underscores) for italic on 1 term if appropriate
- Integrate 2-3 relevant emojis naturally (not all at the start)
- Each block = 1-2 short sentences maximum
- Structure: greeting block → value/hook block → benefit or list block → CTA block
- Total: 250-400 characters`
    : `Email marketing message formatting rules:
- Use clear paragraphs separated by BLANK LINES (\\n\\n) — at least 4 paragraphs
- Structure: greeting → opening hook → main content → CTA paragraph → sign-off
- Use bullet points with • when listing 3+ benefits or items
- Use *word* (asterisks) to emphasize 1-2 KEY phrases per section
- Use ━━━━━━━━━━ separator lines to divide major sections when relevant
- End with: "Atenciosamente,\\n[Seu nome]\\n[Sua empresa]"
- Keep each paragraph to 2-3 sentences`

  const TONE_GUIDE: Record<string, string> = {
    formal:    'Use formal and professional language. Avoid contractions and slang.',
    informal:  'Use casual, friendly and conversational language. Short sentences.',
    urgente:   'Create urgency with impactful words. Use action verbs. Add scarcity (limited time, limited spots).',
    amigavel:  'Warm, empathetic, and personable. Make the reader feel special and valued.',
  }

  const VARS_NOTE = 'Available personalization variables: {nome} (lead name), {empresa} (company/category), {cidade} (city), {data} (date), {hora} (time). Use them naturally when appropriate.'

  const systemPrompt = `You are an expert Brazilian copywriter specializing in digital marketing for small and medium businesses. Write ONLY in Brazilian Portuguese (pt-BR).

${CHANNEL_GUIDE}

Tone: ${TONE_GUIDE[tone] ?? TONE_GUIDE.informal}

${VARS_NOTE}

CRITICAL RULES:
- Write ONLY the message body — no title, no subject line, no metadata
- Do NOT wrap the message in quotes
- ALWAYS use blank lines (\\n\\n) between paragraphs/blocks — never write a single continuous paragraph
- Apply the formatting rules above strictly`

  const userMessage = `Write a ${channel === 'whatsapp' ? 'WhatsApp' : 'email'} marketing message for: ${prompt}`

  try {
    let text = ''

    if (model === 'openai') {
      // ── GPT-4.1 mini ──────────────────────────────────────────────────────
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: 'gpt-4.1-mini',
          max_tokens: 512,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userMessage },
          ],
        }),
      })
      if (!res.ok) throw new Error(`OpenAI API error: ${await res.text()}`)
      const result = await res.json() as {
        choices: { message: { content: string } }[]
      }
      text = result.choices?.[0]?.message?.content ?? ''
    } else {
      // ── Claude Haiku ──────────────────────────────────────────────────────
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-haiku-4-5-20251001',
          max_tokens: 512,
          system: systemPrompt,
          messages: [{ role: 'user', content: userMessage }],
        }),
      })
      if (!res.ok) throw new Error(`Anthropic API error: ${await res.text()}`)
      const result = await res.json() as {
        content: { type: string; text: string }[]
      }
      text = result.content.find(c => c.type === 'text')?.text ?? ''
    }

    return new Response(JSON.stringify({ message: text.trim() }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    console.error('generate-message error:', err)
    return new Response(JSON.stringify({ error: 'Erro ao gerar mensagem. Tente novamente.' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
