# AI Agent Node — Design Spec

**Data:** 2026-06-23  
**Status:** Aprovado

---

## Objetivo

Adicionar um node `action_ai_agent` ao editor de fluxos (flow editor) que permite ao usuário enviar mensagens para um modelo de IA (Anthropic, OpenAI, Gemini, Groq, OpenRouter, DeepSeek ou Grok) e usar a resposta como variável `{ai_response}` nos nodes seguintes do fluxo.

O usuário usa sua própria API key — não há custo para o produto. Cada org tem credenciais próprias, criptografadas no Vault, completamente isoladas entre orgs.

---

## Fase implementada

**Phase 1 — Core AI Agent** (sem MCP, sem knowledge base, sem tools externas)

---

## Banco de Dados

### Tabela `ai_agent_credentials`

Armazena metadados das chaves de API por org. A chave real fica no Supabase Vault.

```sql
CREATE TABLE public.ai_agent_credentials (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  provider    text NOT NULL CHECK (provider IN (
                'anthropic','openai','gemini','groq','openrouter','deepseek','grok'
              )),
  name        text NOT NULL,        -- ex: "Minha key Groq prod"
  vault_key   text NOT NULL,        -- nome/id do secret no Vault
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_agent_credentials ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ai_creds_isolation" ON public.ai_agent_credentials
  FOR ALL USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());
```

A API key é armazenada via `vault.create_secret()` e recuperada com RPC `get_ai_agent_key(credential_id, org_id)` — padrão idêntico ao `get_evolution_key` já existente.

### Tabela `ai_agent_messages`

Histórico de conversas por lead por node de agente.

```sql
CREATE TABLE public.ai_agent_messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL,
  flow_id     uuid NOT NULL REFERENCES public.flow_automations(id) ON DELETE CASCADE,
  node_id     text NOT NULL,
  lead_id     uuid REFERENCES public.leads(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('user','assistant')),
  content     text NOT NULL,
  tokens_used integer,
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_agent_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ai_messages_isolation" ON public.ai_agent_messages
  FOR ALL USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE INDEX idx_ai_messages_lookup
  ON public.ai_agent_messages(org_id, flow_id, node_id, lead_id, created_at DESC);
```

**Trim automático:** a função `loadHistory()` busca `LIMIT max_history_turns * 2` das mensagens mais recentes e inverte a ordem — nenhum payload enviado ao provider excede os turns configurados.

**Limpeza periódica:** integrar na função `cleanup_old_data()` existente — apagar mensagens com `created_at < now() - INTERVAL '90 days'`.

---

## Payload do Node

```typescript
type AiAgentPayload = {
  credential_id: string      // ID em ai_agent_credentials (validado contra org_id)
  provider: ProviderKey      // 'anthropic' | 'openai' | 'gemini' | 'groq' | 'openrouter' | 'deepseek' | 'grok'
  model_id: string           // ID do modelo (curado ou livre)
  system_prompt: string      // Suporta {nome} {email} {status} etc. Max 4000 chars
  user_message: string       // Ex: {last_message} ou texto fixo. Suporta vars.
  max_history_turns: number  // 1–20, default 10
  max_tokens: number         // 100–4000, default 1000
  temperature: number        // 0.0–1.0, default 0.7
  timeout_sec: number        // 10–60, default 30
}
```

### Variáveis de saída disponíveis nos nodes seguintes

| Variável | Conteúdo |
|----------|----------|
| `{ai_response}` | Texto da resposta do modelo |
| `{ai_model}` | Modelo usado (ex: `claude-sonnet-4-6`) |
| `{ai_tokens_used}` | Tokens consumidos (para monitoramento) |

---

## Providers e Modelos Curados

```typescript
export const AI_PROVIDERS = {
  anthropic: {
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    format: 'anthropic',
    models: [
      { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku (rápido, econômico)' },
      { id: 'claude-sonnet-4-6',          label: 'Claude Sonnet (recomendado)' },
      { id: 'claude-opus-4-8',            label: 'Claude Opus (poderoso)' },
    ],
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com',
    format: 'openai',
    models: [
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini (rápido, econômico)' },
      { id: 'gpt-4o',       label: 'GPT-4o (recomendado)' },
      { id: 'gpt-4.1',      label: 'GPT-4.1 (poderoso)' },
    ],
  },
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    format: 'gemini',
    models: [
      { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash (rápido)' },
      { id: 'gemini-2.5-pro',   label: 'Gemini 2.5 Pro (poderoso)' },
    ],
  },
  groq: {
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai',
    format: 'openai',
    models: [
      { id: 'llama-3.1-8b-instant',    label: 'Llama 3.1 8B (ultra rápido)' },
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B (recomendado)' },
      { id: 'mixtral-8x7b-32768',      label: 'Mixtral 8x7B (contexto longo)' },
    ],
  },
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api',
    format: 'openai',
    models: [
      { id: 'anthropic/claude-sonnet-4-6',       label: 'Claude Sonnet via OR' },
      { id: 'google/gemini-2.5-pro',              label: 'Gemini 2.5 Pro via OR' },
      { id: 'meta-llama/llama-3.3-70b-instruct',  label: 'Llama 3.3 70B via OR' },
    ],
  },
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    format: 'openai',
    models: [
      { id: 'deepseek-chat',     label: 'DeepSeek V3 (balanceado)' },
      { id: 'deepseek-reasoner', label: 'DeepSeek R1 (raciocínio)' },
    ],
  },
  grok: {
    label: 'Grok (xAI)',
    baseUrl: 'https://api.x.ai',
    format: 'openai',
    models: [
      { id: 'grok-3-mini', label: 'Grok 3 Mini (rápido)' },
      { id: 'grok-3',      label: 'Grok 3 (poderoso)' },
    ],
  },
} as const
```

Todos os providers curados são exibidos no painel de configuração + campo texto livre para ID customizado.

### Três formatos de API (transparente ao usuário)

| Formato | Providers | Endpoint |
|---------|-----------|----------|
| `openai` | OpenAI, Groq, OpenRouter, DeepSeek, Grok | `/v1/chat/completions` |
| `anthropic` | Anthropic | `/v1/messages` |
| `gemini` | Google Gemini | `/v1beta/models/{model}:generateContent` |

---

## Handler de Execução no Flow-Processor

Implementado diretamente no flow-processor (inline, sem sub-chamada de Edge Function). Padrão idêntico ao HTTP node: AbortController + isolamento de erro por node.

```typescript
async function executeAiAgent(node, lead, orgId, flowId, flowVars) {
  const {
    credential_id, provider, model_id,
    system_prompt, user_message,
    max_history_turns = 10, max_tokens = 1000,
    temperature = 0.7, timeout_sec = 30,
  } = node.payload

  // 1. Buscar API key do Vault — nunca logada
  const apiKey = await getAiAgentKey(orgId, credential_id)
  if (!apiKey) throw new Error('Credencial de IA não encontrada para esta org')

  // 2. Interpolar variáveis nos prompts
  const resolvedSystem = interpolateVars(system_prompt, lead, flowVars)
  const resolvedMessage = interpolateVars(user_message, lead, flowVars)

  // 3. Carregar histórico trimado
  const history = await loadAiHistory(orgId, flowId, node.id, lead.id, max_history_turns)

  // 4. Chamar provider com timeout
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(),
    Math.min(timeout_sec, 60) * 1000,
  )

  try {
    const result = await callAiProvider({
      provider, model_id, apiKey,
      systemPrompt: resolvedSystem,
      history,
      userMessage: resolvedMessage,
      maxTokens: max_tokens,
      temperature,
      signal: controller.signal,
    })

    // 5. Persistir no histórico
    await saveAiHistory(orgId, flowId, node.id, lead.id, resolvedMessage, result.text, result.tokens)

    // 6. Retornar variáveis para o flow
    return {
      ai_response: result.text,
      ai_model: result.model,
      ai_tokens_used: result.tokens,
    }
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(`AI timeout após ${timeout_sec}s`)
    throw err
  } finally {
    clearTimeout(timer)
  }
}
```

### Garantias de timeout

- Supabase Edge Function limit: **150s** (padrão Pro)
- `AbortController` no AI call: **máx 60s** (configurável pelo usuário, 10–60s)
- Buffer para outros nodes: **90s**
- Se timeout → node status `'error'`, `{ai_response}` = vazio, flow **continua** para o próximo node

---

## Normalização dos Formatos de API

```typescript
async function callAiProvider({ provider, model_id, apiKey, systemPrompt, history, userMessage, maxTokens, temperature, signal }) {
  const config = AI_PROVIDERS[provider]

  if (config.format === 'openai') {
    const messages = [
      { role: 'system', content: systemPrompt },
      ...history,
      { role: 'user', content: userMessage },
    ]
    const res = await fetch(`${config.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: model_id, messages, max_tokens: maxTokens, temperature }),
      signal,
      redirect: 'manual',
    })
    if (!res.ok) throw new Error(`Provider error ${res.status}`)
    const data = await res.json()
    return { text: data.choices[0].message.content, model: data.model, tokens: data.usage?.total_tokens ?? 0 }
  }

  if (config.format === 'anthropic') {
    const res = await fetch(`${config.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: model_id,
        system: systemPrompt,
        messages: [...history, { role: 'user', content: userMessage }],
        max_tokens: maxTokens,
      }),
      signal,
      redirect: 'manual',
    })
    if (!res.ok) throw new Error(`Anthropic error ${res.status}`)
    const data = await res.json()
    return { text: data.content[0].text, model: data.model, tokens: data.usage?.input_tokens + data.usage?.output_tokens ?? 0 }
  }

  if (config.format === 'gemini') {
    const contents = [
      ...history.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      { role: 'user', parts: [{ text: userMessage }] },
    ]
    const res = await fetch(
      `${config.baseUrl}/v1beta/models/${model_id}:generateContent?key=${apiKey}`,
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
    if (!res.ok) throw new Error(`Gemini error ${res.status}`)
    const data = await res.json()
    return { text: data.candidates[0].content.parts[0].text, model: model_id, tokens: data.usageMetadata?.totalTokenCount ?? 0 }
  }

  throw new Error(`Provider format desconhecido: ${config.format}`)
}
```

---

## Frontend — Node Visual e Config Panel

### Visual do Node

```
        ○ entrada
┌─────────────────────────┐
│ 🤖 Agente de IA          │  ← fundo roxo/violeta
│ ─────────────────────── │
│ Anthropic · Sonnet       │  ← provider + modelo
│ "Responda como um cons…" │  ← preview do system prompt
└────────────○────────────┘
             ↓ {ai_response}
```

### Config Panel (sidebar direita)

1. **Provider** — `<select>` com os 7 providers curados
2. **Credencial** — `<select>` das keys salvas da org + botão "+ Adicionar credencial" (modal: nome + API key → armazenada no Vault)
3. **Modelo** — `<select>` dos modelos do provider selecionado + campo texto livre para ID customizado abaixo
4. **System Prompt** — `<textarea>` grande, placeholder "Você é um assistente...", suporte a `{nome}` `{email}` `{status}`, max 4000 chars
5. **Mensagem do usuário** — campo texto, ex: `{last_message}` ou texto fixo
6. **Configurações avançadas** (accordion colapsado por padrão):
   - Turns de histórico: slider 1–20 (default 10)
   - Max tokens: slider 100–4000 (default 1000)
   - Temperatura: slider 0.0–1.0 (default 0.7)
   - Timeout: slider 10–60s (default 30s)

### Identificação do lead para histórico

O lead é identificado pelo `lead.id` (UUID). Quando o fluxo não tem lead associado (execução sem lead), o histórico não é gravado — `lead_id = null` → `ai_agent_messages` não recebe linha.

---

## Segurança

| Camada | Mecanismo |
|--------|-----------|
| API Key | Armazenada no Vault via `vault.create_secret()` — nunca em texto no banco |
| Isolamento de org | RLS `my_org_id()` em `ai_agent_credentials` e `ai_agent_messages` |
| Validação no handler | `credential_id` validado com `WHERE id = $1 AND org_id = $2` — impossível org A usar key da org B |
| Nunca nos logs | `nodes_log` armazena apenas `{ model, tokens_used }` — API key jamais logada |
| Limite de entrada | System prompt: max 4000 chars no frontend. Histórico: trimado no handler antes da chamada |
| Rate limit natural | Lock por lead (já existente no flow-processor) impede chamadas paralelas para o mesmo lead |
| SSRF | `redirect: 'manual'` em todos os fetches — mesmo padrão do HTTP node |

---

## Arquivos a Criar/Modificar

| Arquivo | Ação |
|---------|------|
| `supabase/migrations/XXX_ai_agent.sql` | Criar tabelas + RLS + índices |
| `supabase/functions/flow-processor/ai-agent-handler.ts` | Handler inline (callAiProvider, loadHistory, saveHistory) |
| `supabase/functions/flow-processor/index.ts` | Adicionar case `'ai_agent'` no executeNode() |
| `src/components/features/flow-editor/types.ts` | Adicionar `AiAgentPayload`, `AiAgentNodeData` |
| `src/components/features/flow-editor/nodes/AiAgentNode.tsx` | Node visual roxo |
| `src/components/features/flow-editor/config-panels/AiAgentConfigPanel.tsx` | Formulário completo |
| `src/components/features/flow-editor/FlowNodePalette.tsx` | Adicionar node na paleta |
| `src/components/features/flow-editor/ai-providers.ts` | Constante `AI_PROVIDERS` com todos os modelos curados |
| `src/types/database.ts` | Adicionar `DbAiAgentCredential`, `DbAiAgentMessage` |

---

## Verificação End-to-End

1. **Isolamento de credenciais**: Org A adiciona key → Org B não vê no select nem consegue usar por `credential_id`
2. **Histórico por lead**: Executar flow para lead X → segunda execução → resposta coerente com contexto anterior
3. **Timeout**: Configurar 10s com modelo lento → node falha com `status: 'error'`, flow continua para próximo node
4. **API key nunca exposta**: `nodes_log` após execução não contém a chave, apenas `{ model, tokens_used }`
5. **Modelo livre**: Digitar ID customizado → provider aceita e chama normalmente
6. **Provider Gemini**: Testar formatação nativa (diferente do OpenAI) → resposta correta
