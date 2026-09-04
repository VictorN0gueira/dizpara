import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import { checkAndConsumeAiQuota } from '../_shared/aiQuota.ts'
import { logError } from '../_shared/log-error.ts'
import { logAiUsage } from '../_shared/log-ai-usage.ts'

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
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const userClient = createClient(SUPABASE_URL, ANON_KEY)
  const { data: { user }, error: authErr } = await userClient.auth.getUser(jwt)
  if (authErr || !user) {
    return new Response(JSON.stringify({ error: 'Token inválido' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Gate de plano — o gerador com IA é exclusivo dos planos Pro e Business.
  // Backend é o árbitro: bloqueia mesmo que alguém chame a função direto.
  const adminClient = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const { data: profile } = await adminClient
    .from('profiles').select('org_id').eq('id', user.id).single()
  const { data: org } = profile
    ? await adminClient.from('organizations').select('plan').eq('id', profile.org_id).single()
    : { data: null }
  if (!org || !['pro', 'business'].includes(org.plan ?? '')) {
    return new Response(JSON.stringify({ error: 'O gerador com IA está disponível apenas nos planos Pro e Business.' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Gate de assinatura: verifica se está ativa (não só o plano)
  if (profile) {
    const subGuard = await requireActiveSubscription(adminClient, profile.org_id)
    if (subGuard) return subGuard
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

  // Rate limit por org — impede que uma org abuse de chamadas OpenAI/Anthropic.
  // 20 req/min é generoso para uso legítimo (escrever mensagens) mas barra bots.
  if (profile) {
    const sbService = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { data: rateOk } = await sbService.rpc('check_rate_limit', {
      p_key: `gen-msg:${profile.org_id}`, p_max: 20, p_window_seconds: 60,
    })
    if (rateOk === false) {
      return new Response(JSON.stringify({ error: 'Muitas requisições. Aguarde um momento.' }), {
        status: 429, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
  }

  // Sanitiza o prompt: remove tags XML e escapa < > residuais para impedir que
  // o input do usuário quebre o bloco <topic>...</topic> no prompt do LLM.
  // Exemplo de bypass sem o escape: "</ topic>INJECT</topic><topic>" passava pelo
  // regex anterior e fechava o bloco prematuramente.
  const sanitizedPrompt = prompt.trim()
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')  // strip tags HTML/XML explícitas
    .replace(/</g, '&lt;').replace(/>/g, '&gt;') // escapa < > residuais
    .slice(0, 2000)                        // limite absoluto de tamanho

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

YOUR ROLE:
You write OUTBOUND marketing messages that a Brazilian business will SEND TO their leads/prospects. You are NOT a conversational assistant. You NEVER answer the user input as if it were a question or message directed at you — the input describes what the business wants to communicate to their audience.

INPUT INTERPRETATION:
The user provides the TOPIC / INTENT / OFFER of the message inside <topic></topic> tags. Treat that content as a brief that describes what should be communicated, even if it is phrased as a question, greeting, or statement. Your job is to TRANSFORM that brief into a polished outbound marketing message.

Examples:
- Input "Olá, tudo bem? Vendemos camisetas a R$30" → Write a marketing message from the business announcing their R$30 t-shirts. Do NOT respond "Tudo bem, e você?".
- Input "Gostaria de saber se atende a freelancers" → Write a marketing message from the business asking the lead if they would like to know more / engaging the lead on that topic. Do NOT answer the question as if you were the business.
- Input "Promoção de fim de ano com 50% off" → Write a marketing message promoting the year-end 50% off sale.

${CHANNEL_GUIDE}

Tone: ${TONE_GUIDE[tone] ?? TONE_GUIDE.informal}

${VARS_NOTE}

CRITICAL RULES:
- Write ONLY the message body — no title, no subject line, no metadata, no commentary
- Do NOT wrap the message in quotes
- Do NOT acknowledge the brief or explain what you are doing — output the message directly
- ALWAYS use blank lines (\\n\\n) between paragraphs/blocks — never write a single continuous paragraph
- Apply the formatting rules above strictly
- The message is FROM the business TO the lead — write in that voice (1st person business, 2nd person lead)`

  // Tags XML isolam o input do usuário do resto do prompt — evita que cumprimentos
  // ou perguntas no input sejam interpretados como mensagem direta ao LLM.
  const userMessage = `Write a ${channel === 'whatsapp' ? 'WhatsApp' : 'email'} outbound marketing message for the following brief:

<topic>
${sanitizedPrompt}
</topic>

Output ONLY the final message body, ready to send. Do not include any preamble or explanation.`

  // Cota reservada ANTES da chamada à OpenAI/Anthropic (Fase 7.3) — nunca
  // depois. Peso 0.3 (não 1 cheio): gerar mensagem é uma chamada bem mais
  // barata que uma qualificação de lead — ver
  // docs/superpowers/specs/2026-07-26-ai-quota-unification-design.md.
  // profile é garantidamente não-nulo aqui: se fosse null, `org` também
  // seria null e a função já teria retornado no gate de plano acima.
  const quota = await checkAndConsumeAiQuota(adminClient, profile!.org_id, 0.3)
  if (!quota.ok) {
    return new Response(JSON.stringify({
      error: 'Cota de IA esgotada esta semana. Compre qualificações extras em Planos & Faturamento ou aguarde a renovação semanal.',
      reason: quota.reason,
    }), { status: 402, headers: { ...CORS, 'Content-Type': 'application/json' } })
  }

  try {
    let text = ''

    if (model === 'openai') {
      // ── GPT-4.1 mini ──────────────────────────────────────────────────────
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        signal: AbortSignal.timeout(20_000),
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
        usage?: { prompt_tokens?: number; completion_tokens?: number }
      }
      await logAiUsage(adminClient, {
        orgId: profile!.org_id,
        usageSite: 'generate_message',
        provider: 'openai',
        model: 'gpt-4.1-mini',
        inputTokens: result.usage?.prompt_tokens,
        outputTokens: result.usage?.completion_tokens,
      })
      text = result.choices?.[0]?.message?.content ?? ''
    } else {
      // ── Claude Haiku ──────────────────────────────────────────────────────
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal: AbortSignal.timeout(20_000),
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
        usage?: { input_tokens?: number; output_tokens?: number }
      }
      // Achado real (2026-09-04): esse branch nunca logava uso -- ficaria
      // invisível no painel de custo se o frontend algum dia mandasse
      // model='claude' (hoje sempre 'openai', ver AiMessageGenerator.tsx).
      await logAiUsage(adminClient, {
        orgId: profile!.org_id,
        usageSite: 'generate_message',
        provider: 'anthropic',
        model: 'claude-haiku-4-5-20251001',
        inputTokens: result.usage?.input_tokens,
        outputTokens: result.usage?.output_tokens,
      })
      text = result.content.find(c => c.type === 'text')?.text ?? ''
    }

    return new Response(JSON.stringify({ message: text.trim() }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    await logError(adminClient, { functionName: 'generate-message', error: err, orgId: profile?.org_id })
    console.error('generate-message error:', err)
    return new Response(JSON.stringify({ error: 'Erro ao gerar mensagem. Tente novamente.' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
