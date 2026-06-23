// supabase/functions/flow-processor/ai-agent-handler.ts
// ISOLATION: history keyed on (org_id, flow_id, node_id, lead_id) —
// different nodes NEVER share history, even in the same flow with the same lead.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

export type AiMessage = { role: 'user' | 'assistant'; content: string }

const AI_BASE_URLS: Record<string, string> = {
  anthropic:  'https://api.anthropic.com',
  openai:     'https://api.openai.com',
  gemini:     'https://generativelanguage.googleapis.com',
  groq:       'https://api.groq.com/openai',
  openrouter: 'https://openrouter.ai/api',
  deepseek:   'https://api.deepseek.com',
  grok:       'https://api.x.ai',
}

const AI_FORMAT: Record<string, 'openai' | 'anthropic' | 'gemini'> = {
  anthropic:  'anthropic',
  openai:     'openai',
  gemini:     'gemini',
  groq:       'openai',
  openrouter: 'openai',
  deepseek:   'openai',
  grok:       'openai',
}

export async function loadAiHistory(
  supabase: ReturnType<typeof createClient>,
  orgId: string,
  flowId: string,
  nodeId: string,
  leadId: string | null,
  maxTurns: number,
): Promise<AiMessage[]> {
  if (!leadId) return []
  const { data } = await supabase
    .from('ai_agent_messages')
    .select('role, content')
    .eq('org_id', orgId)
    .eq('flow_id', flowId)
    .eq('node_id', nodeId)
    .eq('lead_id', leadId)
    .order('created_at', { ascending: false })
    .limit(maxTurns * 2)
  if (!data) return []
  return (data as AiMessage[]).reverse()
}

export async function saveAiHistory(
  supabase: ReturnType<typeof createClient>,
  orgId: string,
  flowId: string,
  nodeId: string,
  leadId: string | null,
  userMessage: string,
  assistantReply: string,
  tokensUsed: number,
): Promise<void> {
  if (!leadId) return
  await supabase.from('ai_agent_messages').insert([
    { org_id: orgId, flow_id: flowId, node_id: nodeId, lead_id: leadId, role: 'user', content: userMessage, tokens_used: 0 },
    { org_id: orgId, flow_id: flowId, node_id: nodeId, lead_id: leadId, role: 'assistant', content: assistantReply, tokens_used: tokensUsed },
  ])
}

export async function callAiProvider(opts: {
  provider: string
  modelId: string
  apiKey: string
  systemPrompt: string
  history: AiMessage[]
  userMessage: string
  maxTokens: number
  temperature: number
  signal: AbortSignal
}): Promise<{ text: string; model: string; tokens: number }> {
  const { provider, modelId, apiKey, systemPrompt, history, userMessage, maxTokens, temperature, signal } = opts
  const baseUrl = AI_BASE_URLS[provider]
  const format = AI_FORMAT[provider]
  if (!baseUrl || !format) throw new Error(`Provider desconhecido: ${provider}`)

  if (format === 'openai') {
    const messages = [
      { role: 'system', content: systemPrompt },
      ...history,
      { role: 'user', content: userMessage },
    ]
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: modelId, messages, max_tokens: maxTokens, temperature }),
      signal,
      redirect: 'manual',
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`${provider} error ${res.status}: ${body.slice(0, 200)}`)
    }
    const data = await res.json() as {
      choices: Array<{ message: { content: string } }>
      model: string
      usage?: { total_tokens?: number }
    }
    return {
      text: data.choices[0]?.message?.content ?? '',
      model: data.model ?? modelId,
      tokens: data.usage?.total_tokens ?? 0,
    }
  }

  if (format === 'anthropic') {
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelId,
        system: systemPrompt,
        messages: [...history, { role: 'user', content: userMessage }],
        max_tokens: maxTokens,
      }),
      signal,
      redirect: 'manual',
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`Anthropic error ${res.status}: ${body.slice(0, 200)}`)
    }
    const data = await res.json() as {
      content: Array<{ text: string }>
      model: string
      usage?: { input_tokens?: number; output_tokens?: number }
    }
    return {
      text: data.content[0]?.text ?? '',
      model: data.model ?? modelId,
      tokens: (data.usage?.input_tokens ?? 0) + (data.usage?.output_tokens ?? 0),
    }
  }

  if (format === 'gemini') {
    const contents = [
      ...history.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      { role: 'user', parts: [{ text: userMessage }] },
    ]
    // Gemini requires the API key as a query parameter (their API design).
    // This is unavoidable — the key will appear in infrastructure access logs.
    // Mitigation: never log this URL explicitly; rely on Vault isolation at the application level.
    // Connectivity errors (DNS/TLS) from Deno may include the URL in the message — sanitize the key out.
    let res: Response
    try {
      res = await fetch(
        `${baseUrl}/v1beta/models/${modelId}:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: systemPrompt }] },
            contents,
            generationConfig: { maxOutputTokens: maxTokens, temperature },
          }),
          signal,
          redirect: 'manual',
        }
      )
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      throw new Error(raw.replace(/[?&]key=[^&\s"']*/gi, '?key=[oculto]'))
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`Gemini error ${res.status}: ${body.slice(0, 200)}`)
    }
    const data = await res.json() as {
      candidates: Array<{ content: { parts: Array<{ text: string }> } }>
      usageMetadata?: { totalTokenCount?: number }
    }
    return {
      text: data.candidates[0]?.content?.parts[0]?.text ?? '',
      model: modelId,
      tokens: data.usageMetadata?.totalTokenCount ?? 0,
    }
  }

  throw new Error(`Formato de API desconhecido: ${format}`)
}
