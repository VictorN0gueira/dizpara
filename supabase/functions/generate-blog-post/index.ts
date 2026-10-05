import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireAdmin, AdminAuthError, jsonResponse, corsHeaders } from '../_shared/admin-auth.ts'
import { logAiUsage } from '../_shared/log-ai-usage.ts'
import { resolveBlogUsageSite } from '../_shared/blog-usage-site.ts'
import { brtDateKey } from '../_shared/brt-time.ts'

const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY') ?? ''
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? ''

const MAX_PUBLISHED = 8

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders(req) })
  }

  const body = await req.json().catch(() => ({})) as { auto?: boolean; mode?: string; topic?: string; notes?: string }
  const isManualMode = body.mode === 'manual'

  let adminCtx: Awaited<ReturnType<typeof requireAdmin>> | null = null
  if (isManualMode) {
    try {
      adminCtx = await requireAdmin(req)
    } catch (e) {
      const status = e instanceof AdminAuthError ? e.status : 500
      const message = e instanceof AdminAuthError ? e.message : 'Erro de autenticação'
      return jsonResponse({ error: message }, status, req)
    }
    if (!body.topic?.trim()) {
      return jsonResponse({ error: 'Tema obrigatório' }, 400, req)
    }
    if (body.topic.length > 500 || (body.notes?.length ?? 0) > 2000) {
      return jsonResponse({ error: 'Tema ou notas excedem o tamanho máximo permitido' }, 400, req)
    }
    // Rate limit: máximo 10 gerações manuais por admin por minuto — sem
    // isso, uma sessão de admin comprometida poderia gerar custo real de
    // OpenAI (gpt-4o + web_search) em loop sem nenhum teto.
    const { data: rateOk } = await adminCtx.adminClient.rpc('check_rate_limit', {
      p_key: `generate_blog_post_manual:${adminCtx.adminId}`,
      p_max: 10,
      p_window_seconds: 60,
    })
    if (rateOk === false) {
      return jsonResponse({ error: 'Limite de 10 gerações por minuto atingido.' }, 429, req)
    }
  } else {
    // Apenas chamadas internas (pg_cron ou admin) — rejeita chamadas externas não autorizadas.
    // Sem este check, qualquer pessoa com a anon key pública pode disparar chamadas
    // OpenAI (gpt-4o + web_search) a custo da plataforma.
    const auth = req.headers.get('Authorization') ?? ''
    const validTokens = [SUPABASE_SERVICE_ROLE_KEY, CRON_SECRET].filter(Boolean).map(t => `Bearer ${t}`)
    if (!auth || !validTokens.includes(auth)) {
      return new Response(JSON.stringify({ error: 'Unauthorized — internal only' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      })
    }
  }

  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

    // Títulos recentes para evitar repetição
    const { data: recentPosts } = await supabase
      .from('blog_posts')
      .select('title')
      .order('date', { ascending: false })
      .limit(15)

    const recentTitles = (recentPosts ?? []).map((p: { title: string }) => `- ${p.title}`)
    // Dia de BRASÍLIA: em UTC o artigo publicado depois das 21:00 saía datado do dia seguinte.
    const today = brtDateKey(new Date())

    const manualPrompt = isManualMode ? `Você é um especialista em marketing digital B2B brasileiro escrevendo para o blog da DizPara, plataforma SaaS que ajuda PMEs a capturar leads do Google Maps e enviar campanhas de WhatsApp e e-mail.

Escreva um artigo completo e educativo em português brasileiro sobre EXATAMENTE este tema: "${body.topic}".
${body.notes?.trim() ? `\nNotas e pontos que devem aparecer no artigo:\n${body.notes.trim()}\n` : ''}
Use a busca na web pra trazer dados, estatísticas ou fontes reais que sustentem o artigo sobre esse tema específico — não troque de assunto.

Mencione o DizPara de forma natural em no máximo 2 momentos quando for contextualmente relevante.

Retorne SOMENTE o seguinte JSON válido, sem markdown, sem texto antes ou depois:

{
  "slug": "titulo-em-kebab-case-sem-acentos",
  "category": "Categoria do artigo",
  "title": "Título completo do artigo",
  "excerpt": "Resumo de 1 a 2 frases para listagem do blog, máximo 200 caracteres.",
  "read_time": "X min",
  "date": "${today}",
  "color": "#hexcolor",
  "content": "<p>HTML completo do artigo aqui</p>",
  "source_url": "https://url-da-fonte-consultada-ou-null"
}

Regras obrigatórias:
- content: HTML com <p>, <h2>, <h3>, <ul>/<ol>/<li>, <strong>. Mínimo 600 palavras.
- slug: apenas letras minúsculas, números e hífens, sem acentos
- color: escolha entre #09C0E0 (ciano), #008BFE (azul), #BCE34F (verde-limão), #0A0A93 (navy), #25d366 (verde), #E67E22 (laranja), #9B59B6 (roxo)
- source_url: se a busca na web trouxe uma fonte relevante, coloque a URL completa (https://...); senão, null.` : null

    const prompt = `Você é um especialista em marketing digital B2B brasileiro escrevendo para o blog da DizPara, plataforma SaaS que ajuda PMEs a capturar leads do Google Maps e enviar campanhas de WhatsApp e e-mail.

FASE 1 — PESQUISA:
Use a busca na web para encontrar uma tendência, notícia ou assunto em alta esta semana relacionado a pelo menos um destes temas no Brasil: prospecção B2B, vendas para PMEs, automação de marketing, WhatsApp Business, captura de leads, cold email, LGPD, CRM, ferramentas de vendas, inteligência artificial em vendas. Escolha o assunto mais relevante e prático para donos de pequenas e médias empresas.

Artigos já publicados — NÃO repita estes temas:
${recentTitles.join('\n')}

FASE 2 — REDAÇÃO:
Com base no que você encontrou, escreva um artigo completo e educativo em português brasileiro. O artigo deve ser prático, direto e útil para quem vende para empresas. Mencione o DizPara de forma natural em no máximo 2 momentos quando for contextualmente relevante.

Retorne SOMENTE o seguinte JSON válido, sem markdown, sem texto antes ou depois:

{
  "slug": "titulo-em-kebab-case-sem-acentos",
  "category": "Categoria do artigo",
  "title": "Título completo do artigo",
  "excerpt": "Resumo de 1 a 2 frases para listagem do blog, máximo 200 caracteres.",
  "read_time": "X min",
  "date": "${today}",
  "color": "#hexcolor",
  "content": "<p>HTML completo do artigo aqui</p>",
  "source_url": "https://url-da-fonte-consultada-ou-null",
  "published": true
}

Regras obrigatórias:
- content: HTML com <p>, <h2>, <h3>, <ul>/<ol>/<li>, <strong>. Mínimo 600 palavras.
- slug: apenas letras minúsculas, números e hífens, sem acentos
- color: escolha entre #09C0E0 (ciano), #008BFE (azul), #BCE34F (verde-limão), #0A0A93 (navy), #25d366 (verde), #E67E22 (laranja), #9B59B6 (roxo)
- source_url: URL OBRIGATÓRIA — como você usou web_search_preview, sempre há uma fonte consultada. Coloque a URL completa (https://...) do artigo, pesquisa ou site mais relevante que embasou este artigo. NUNCA coloque null ou uma URL genérica.`

    // Responses API com web_search_preview
    const res = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'gpt-4o',
        tools: [{ type: 'web_search_preview' }],
        input: isManualMode ? manualPrompt : prompt,
      }),
    })

    if (!res.ok) {
      const errText = await res.text()
      throw new Error(`OpenAI error ${res.status}: ${errText}`)
    }

    const aiResult = await res.json()
    await logAiUsage(supabase, {
      orgId: null,
      usageSite: resolveBlogUsageSite(isManualMode),
      provider: 'openai',
      model: 'gpt-4o',
      inputTokens: aiResult.usage?.input_tokens,
      outputTokens: aiResult.usage?.output_tokens,
    })

    // Responses API retorna output[] com itens de tipo 'message' e 'web_search_call'
    const messageItem = (aiResult.output ?? []).find(
      (o: { type: string }) => o.type === 'message'
    )
    const contentItem = messageItem?.content?.[0]
    const rawText: string = (contentItem?.text ?? '').trim()

    // Extrai URLs das anotações de web search (url_citation ou qualquer item com .url)
    const annotations: { type: string; url?: string }[] = contentItem?.annotations ?? []
    const annotationUrl = annotations.find(a => a.type === 'url_citation' && a.url)?.url
      ?? annotations.find(a => a.url)?.url
      ?? null

    // Também extrai URLs de todos os output items (web_search_call pode ter referências)
    const allOutputUrls: string[] = []
    for (const item of (aiResult.output ?? [])) {
      if (item.type === 'web_search_call' && item.results) {
        for (const r of item.results) {
          if (r.url) allOutputUrls.push(r.url)
        }
      }
    }

    // Remove fences se o modelo insistir em usar markdown
    const jsonMatch = rawText.match(/```(?:json)?\s*([\s\S]*?)```/)
    const jsonStr = jsonMatch ? jsonMatch[1].trim() : rawText

    const post = JSON.parse(jsonStr)

    // Cascata de fallback para source_url
    if (!post.source_url || post.source_url === 'null') {
      post.source_url = annotationUrl
        ?? allOutputUrls[0]
        ?? rawText.match(/https?:\/\/[^\s"'<>)]+/)?.[0]
        ?? null
    }
    // Remove strings "null" literais
    if (post.source_url === 'null' || post.source_url === '') {
      post.source_url = null
    }

    const required = ['slug', 'category', 'title', 'excerpt', 'read_time', 'date', 'color', 'content']
    for (const field of required) {
      if (!post[field]) throw new Error(`Campo obrigatório ausente: ${field}`)
    }

    // Sanitiza slug
    post.slug = post.slug
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')

    // Sanitiza conteúdo HTML antes de persistir no banco
    // Usa allowlist de tags seguras em vez de blocklist fraca
    function sanitizeBlogHtml(html: string): string {
      // Remover tags perigosas completas com conteúdo (svg/math incluídos —
      // vetores conhecidos de XSS via onload/foreignObject; o editor real
      // só produz p/h2/h3/ul/ol/li/strong/a/blockquote/img, então bloquear
      // essas tags não perde nenhuma funcionalidade legítima)
      html = html.replace(/<(script|iframe|object|embed|form|base|meta|link|svg|math|style)\b[\s\S]*?(?:<\/\1>|\/>)/gi, '')
      // Remover todos os event handlers (onclick, onerror, onload, etc.),
      // com OU SEM aspas no valor — <img src=x onerror=alert(1)> não usa
      // aspas e escapava da regex anterior (só cobria ["'][^"']*["'])
      html = html.replace(/\s+on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, '')
      // Remover javascript: em qualquer atributo href/src/action
      html = html.replace(/([a-z-]+\s*=\s*["'])javascript:[^"']*/gi, '$1#')
      // Remover atributos src em tags que não sejam img (previne resource loading externo)
      html = html.replace(/<(?!img\b)[^>]+\ssrc\s*=\s*["'][^"']*["'][^>]*>/gi, (match) =>
        match.replace(/\ssrc\s*=\s*["'][^"']*["']/, '')
      )
      return html
    }
    post.content = sanitizeBlogHtml(post.content)

    if (isManualMode) {
      // Modo manual não grava — devolve o post gerado pro admin revisar/editar
      // no formulário antes de decidir salvar. Evita rascunho fantasma se o
      // admin gerar de novo por não ter gostado do resultado.
      return jsonResponse({ ok: true, post }, 200, req)
    }

    const { error: insertError } = await supabase
      .from('blog_posts')
      .upsert({ ...post, published: true }, { onConflict: 'slug' })

    if (insertError) throw new Error(`Erro ao inserir no DB: ${insertError.message}`)

    // Rotação: mantém no máximo MAX_PUBLISHED publicados
    const { data: allPublished } = await supabase
      .from('blog_posts')
      .select('id, date')
      .eq('published', true)
      .order('date', { ascending: true })

    if (allPublished && allPublished.length > MAX_PUBLISHED) {
      const excess = allPublished.slice(0, allPublished.length - MAX_PUBLISHED)
      await supabase
        .from('blog_posts')
        .update({ published: false })
        .in('id', excess.map((p: { id: string }) => p.id))
    }

    return new Response(
      JSON.stringify({ ok: true, slug: post.slug, title: post.title, source_url: post.source_url }),
      { headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } }
    )
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[generate-blog-post]', msg)
    return new Response(
      JSON.stringify({ error: msg }),
      { status: 500, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } }
    )
  }
})
