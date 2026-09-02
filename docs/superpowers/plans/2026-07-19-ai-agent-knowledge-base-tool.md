# Ferramenta Base de Conhecimento (RAG via Supabase) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O usuário cola documentos de texto numa nova seção de Configurações; o Agente de IA ganha uma ferramenta "Base de Conhecimento" que busca os trechos mais relevantes desses documentos (via embedding + similaridade de cosseno) pra responder perguntas específicas da empresa.

**Architecture:** `pgvector` guarda embeddings de pedaços (chunks) de documentos por organização; uma Edge Function nova (`knowledge-base-ingest`) faz a ingestão (quebra + embeda + grava); a ferramenta do agente (seguindo o mesmo padrão de `ToolNode` já usado pela Calculadora) embeda a pergunta em tempo real e busca por similaridade via uma RPC `SECURITY DEFINER`. O seletor de credencial OpenAI reaproveita tal e qual o padrão já usado por `LlmModelConfigPanel.tsx`.

**Tech Stack:** PostgreSQL + pgvector (migration), Deno (2 Edge Functions: `knowledge-base-ingest` novo, `flow-processor` estendido), React + TypeScript (frontend).

## Global Constraints

- Zero chave de API em texto puro em qualquer lugar — sempre via `get_ai_agent_key` (RPC já existente) lendo do Vault.
- Toda busca por similaridade é escoped por `org_id` dentro da própria RPC — nunca no lado do cliente.
- V1 só suporta credenciais `provider = 'openai'` pra embeddings (`text-embedding-3-small`, 1536 dimensões).
- Uma única base de conhecimento por organização (sem coleções nomeadas).
- Só colar texto — sem upload/parse de arquivo nesta v1.
- `Settings.tsx` não tem sistema de abas — é uma página de seções empilhadas. A gestão de documentos entra como uma nova seção (`KnowledgeBaseSection.tsx`), não uma aba.
- Deploy de migration e Edge Functions é manual via SSH; deploy do frontend é `git push` + "Implantar" no Easypanel.
- `npm run build` é a checagem de tipo autoritativa do frontend; `deno check`/`deno test` pro backend.

---

### Task 1: Migration — extensão pgvector, tabelas, índice, RPC de busca

**Files:**
- Create: `supabase/migrations/256_knowledge_base.sql`

**Interfaces:**
- Produces: tabelas `public.knowledge_base_documents`/`public.knowledge_base_chunks` e RPC `public.match_knowledge_base_chunks(p_org_id uuid, p_query_embedding vector(1536), p_match_count int)` — consumidas pela Task 2 (ingestão) e Task 3 (busca em tempo de execução do agente).

- [ ] **Step 1: Escrever a migration**

Crie `supabase/migrations/256_knowledge_base.sql`:

```sql
-- Base de Conhecimento (RAG) para o Agente de IA — pgvector.
-- Uma unica base por organizacao; documentos colados como texto puro.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS public.knowledge_base_documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  title       text NOT NULL,
  content     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.knowledge_base_documents ENABLE ROW LEVEL SECURITY;

CREATE POLICY "knowledge_base_documents_isolation"
  ON public.knowledge_base_documents
  FOR ALL
  USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE INDEX IF NOT EXISTS idx_kb_documents_org
  ON public.knowledge_base_documents(org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.knowledge_base_chunks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id   uuid NOT NULL REFERENCES public.knowledge_base_documents(id) ON DELETE CASCADE,
  org_id        uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  chunk_index   int NOT NULL,
  chunk_text    text NOT NULL,
  embedding     vector(1536) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.knowledge_base_chunks ENABLE ROW LEVEL SECURITY;

CREATE POLICY "knowledge_base_chunks_isolation"
  ON public.knowledge_base_chunks
  FOR ALL
  USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE INDEX IF NOT EXISTS idx_kb_chunks_document
  ON public.knowledge_base_chunks(document_id, chunk_index);

-- HNSW: nao precisa re-treinar conforme os dados crescem (diferente de ivfflat)
CREATE INDEX IF NOT EXISTS idx_kb_chunks_embedding_hnsw
  ON public.knowledge_base_chunks
  USING hnsw (embedding vector_cosine_ops);

-- Busca por similaridade, isolada por org dentro da propria funcao.
-- SECURITY DEFINER + restricao a service_role: so a Edge Function pode chamar,
-- nunca o frontend direto (evita vazar o vetor da pergunta de outro contexto).
CREATE OR REPLACE FUNCTION public.match_knowledge_base_chunks(
  p_org_id uuid,
  p_query_embedding vector(1536),
  p_match_count int DEFAULT 5
)
RETURNS TABLE (chunk_text text, similarity float)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT chunk_text, 1 - (embedding <=> p_query_embedding) AS similarity
  FROM public.knowledge_base_chunks
  WHERE org_id = p_org_id
  ORDER BY embedding <=> p_query_embedding
  LIMIT p_match_count;
$$;

REVOKE ALL ON FUNCTION public.match_knowledge_base_chunks(uuid, vector, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_knowledge_base_chunks(uuid, vector, int) TO service_role;
```

- [ ] **Step 2: Confirmar contra o padrão existente**

Compare visualmente com `supabase/migrations/232_ai_agent.sql` (RLS + RPC `SECURITY DEFINER` restrita a `service_role`) e `supabase/migrations/217_flow_automations.sql` (estrutura de tabela + índice) — confirme que o padrão bate (mesmas cláusulas `USING`/`WITH CHECK`, mesmo estilo de `REVOKE`/`GRANT`).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/256_knowledge_base.sql
git commit -m "feat(db): tabelas e RPC de busca da Base de Conhecimento (pgvector)"
```

---

### Task 2: Edge Function `knowledge-base-ingest`

**Files:**
- Create: `supabase/functions/knowledge-base-ingest/index.ts`
- Create: `supabase/functions/knowledge-base-ingest/chunk.ts`
- Create: `supabase/functions/knowledge-base-ingest/chunk.test.ts`

**Interfaces:**
- Consumes: `match_knowledge_base_chunks`/tabelas da Task 1 (via INSERT direto, não via RPC — a ingestão escreve, não lê).
- Produces: `chunkText(content: string, size?: number, overlap?: number): string[]` — função pura, exportada, reaproveitável em teste; endpoint HTTP `POST /functions/v1/knowledge-base-ingest` consumido pela Task 5 (frontend).

- [ ] **Step 1: Escrever os testes do chunking (RED)**

Crie `supabase/functions/knowledge-base-ingest/chunk.test.ts`:

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { chunkText } from './chunk.ts'

Deno.test('chunkText - texto menor que o tamanho do chunk vira um único pedaço', () => {
  const result = chunkText('Texto curto.', 800, 100)
  assertEquals(result, ['Texto curto.'])
})

Deno.test('chunkText - texto vazio retorna lista vazia', () => {
  assertEquals(chunkText('', 800, 100), [])
  assertEquals(chunkText('   ', 800, 100), [])
})

Deno.test('chunkText - texto exatamente do tamanho do chunk vira um único pedaço', () => {
  const text = 'a'.repeat(800)
  const result = chunkText(text, 800, 100)
  assertEquals(result.length, 1)
  assertEquals(result[0], text)
})

Deno.test('chunkText - texto maior que o chunk quebra em múltiplos pedaços com sobreposição', () => {
  const text = 'a'.repeat(1000)
  const result = chunkText(text, 800, 100)
  assertEquals(result.length, 2)
  assertEquals(result[0].length, 800)
  // segundo pedaço começa 700 caracteres depois do início do primeiro (800 - 100 de overlap)
  assertEquals(result[1], text.slice(700))
})

Deno.test('chunkText - múltiplos pedaços completos', () => {
  const text = 'a'.repeat(2000)
  const result = chunkText(text, 800, 100)
  // passo efetivo = 800 - 100 = 700; posições de início: 0, 700, 1400 (1400+800=2200 > 2000, último pedaço vai até o fim)
  assertEquals(result.length, 3)
  assertEquals(result[2], text.slice(1400))
})
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test supabase/functions/knowledge-base-ingest/chunk.test.ts`
Expected: FAIL — `chunk.ts` não existe.

- [ ] **Step 3: Implementar `chunkText`**

Crie `supabase/functions/knowledge-base-ingest/chunk.ts`:

```ts
// Quebra um texto em pedacos de ate `size` caracteres, com `overlap`
// caracteres de sobreposicao entre pedacos consecutivos. Heuristica simples
// por contagem de caracteres (sem dependencia de tokenizer externo).
export function chunkText(content: string, size = 800, overlap = 100): string[] {
  const trimmed = content.trim()
  if (!trimmed) return []
  if (trimmed.length <= size) return [trimmed]

  const chunks: string[] = []
  const step = size - overlap
  let start = 0
  while (start < trimmed.length) {
    chunks.push(trimmed.slice(start, start + size))
    if (start + size >= trimmed.length) break
    start += step
  }
  return chunks
}
```

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `deno test supabase/functions/knowledge-base-ingest/chunk.test.ts`
Expected: `ok | 5 passed | 0 failed`

- [ ] **Step 5: Escrever a Edge Function principal**

Crie `supabase/functions/knowledge-base-ingest/index.ts`, seguindo exatamente o boilerplate de auth/CORS de `supabase/functions/save-ai-credential/index.ts` (JWT de usuário → `profiles.org_id`, não o padrão `x-internal-token` do `flow-processor`):

```ts
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { chunkText } from './chunk.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

const ALLOWED_ORIGINS = ['https://dizpara.com', 'https://www.dizpara.com', 'http://localhost:5173']

function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Vary': 'Origin',
  }
}

function json(body: unknown, status: number, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' },
  })
}

async function embedBatch(texts: string[], apiKey: string): Promise<number[][]> {
  const res = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ input: texts, model: 'text-embedding-3-small' }),
  })
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`OpenAI embeddings error ${res.status}: ${errBody.slice(0, 300)}`)
  }
  const data = await res.json() as { data: Array<{ embedding: number[]; index: number }> }
  // A API retorna na mesma ordem do input, mas ordena por `index` por garantia.
  return data.data.sort((a, b) => a.index - b.index).map(d => d.embedding)
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('Origin')

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(origin) })
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405, origin)

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Não autorizado' }, 401, origin)

    const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
    const jwt = authHeader.replace(/^Bearer\s+/i, '')
    const anonClient = createClient(SUPABASE_URL, ANON_KEY)

    const { data: { user }, error: authErr } = await anonClient.auth.getUser(jwt)
    if (authErr || !user) return json({ error: 'Token inválido' }, 401, origin)

    const { data: profile, error: profileErr } = await supabase
      .from('profiles')
      .select('org_id, role')
      .eq('id', user.id)
      .single()
    if (profileErr || !profile) return json({ error: 'Perfil não encontrado' }, 404, origin)
    if (!['owner', 'admin'].includes(profile.role)) {
      return json({ error: 'Apenas owner ou admin podem gerenciar a base de conhecimento' }, 403, origin)
    }
    const orgId: string = profile.org_id

    const body = await req.json()
    const { title, content, credential_id } = body as { title?: string; content?: string; credential_id?: string }
    if (!title?.trim() || !content?.trim() || !credential_id) {
      return json({ error: 'title, content e credential_id são obrigatórios' }, 400, origin)
    }

    // Valida que a credencial pertence a esta org e é OpenAI (única suportada pra embeddings na v1)
    const { data: credential } = await supabase
      .from('ai_agent_credentials')
      .select('id, provider')
      .eq('id', credential_id)
      .eq('org_id', orgId)
      .single()
    if (!credential) return json({ error: 'Credencial não encontrada para esta organização' }, 404, origin)
    if (credential.provider !== 'openai') {
      return json({ error: 'Só credenciais OpenAI são suportadas para embeddings nesta versão' }, 400, origin)
    }

    const { data: apiKey } = await supabase.rpc('get_ai_agent_key', {
      p_credential_id: credential_id,
      p_org_id: orgId,
    })
    if (!apiKey) return json({ error: 'Não foi possível obter a chave da credencial' }, 400, origin)

    const chunks = chunkText(content)
    if (chunks.length === 0) return json({ error: 'Conteúdo vazio após processamento' }, 400, origin)

    const embeddings = await embedBatch(chunks, apiKey as string)

    const { data: doc, error: docErr } = await supabase
      .from('knowledge_base_documents')
      .insert({ org_id: orgId, created_by: user.id, title: title.trim(), content: content.trim() })
      .select('id')
      .single()
    if (docErr || !doc) throw new Error(docErr?.message ?? 'Falha ao criar documento')

    const chunkRows = chunks.map((chunk_text, i) => ({
      document_id: doc.id,
      org_id: orgId,
      chunk_index: i,
      chunk_text,
      embedding: embeddings[i],
    }))
    const { error: chunksErr } = await supabase.from('knowledge_base_chunks').insert(chunkRows)
    if (chunksErr) throw new Error(chunksErr.message)

    return json({ document_id: doc.id, chunks_created: chunks.length }, 201, origin)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return json({ error: msg }, 500, origin)
  }
})
```

- [ ] **Step 6: Verificar tipos**

Run: `deno check supabase/functions/knowledge-base-ingest/index.ts supabase/functions/knowledge-base-ingest/chunk.ts`
Expected: sem erros (arquivo novo, sem débito técnico prévio herdado).

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/knowledge-base-ingest/
git commit -m "feat(knowledge-base): edge function de ingestao (chunking + embeddings + gravacao)"
```

---

### Task 3: Backend — `KnowledgeBaseToolNode` no `flow-processor`

**Files:**
- Modify: `supabase/functions/flow-processor/ai-agent-handler.ts`
- Modify: `supabase/functions/flow-processor/index.ts` (~linha 1047-1054, filtro de `toolNodes`)
- Create: `supabase/functions/flow-processor/knowledgeBaseFormat.test.ts`

**Interfaces:**
- Consumes: RPC `match_knowledge_base_chunks` (Task 1).
- Produces: `KnowledgeBaseToolNode` entra em `ToolNode = HttpToolNode | CalculatorToolNode | KnowledgeBaseToolNode` — consumido pela Task 4 (frontend, que só precisa do `type` string, não importa este arquivo diretamente). `formatKnowledgeBaseMatches(matches: Array<{chunk_text: string; similarity: number}>): string` — função pura exportada, testável isoladamente sem mockar o Supabase client.

- [ ] **Step 1: Escrever o teste do formatador (RED)**

Crie `supabase/functions/flow-processor/knowledgeBaseFormat.test.ts`:

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { formatKnowledgeBaseMatches } from './ai-agent-handler.ts'

Deno.test('formatKnowledgeBaseMatches - lista vazia retorna mensagem de nenhum resultado', () => {
  assertEquals(formatKnowledgeBaseMatches([]), 'Nenhum conteúdo relevante encontrado na base de conhecimento.')
})

Deno.test('formatKnowledgeBaseMatches - um trecho', () => {
  const result = formatKnowledgeBaseMatches([{ chunk_text: 'Política de trocas: 30 dias.', similarity: 0.92 }])
  assertEquals(result, '[Trecho 1]\nPolítica de trocas: 30 dias.')
})

Deno.test('formatKnowledgeBaseMatches - múltiplos trechos numerados em ordem', () => {
  const result = formatKnowledgeBaseMatches([
    { chunk_text: 'Primeiro trecho.', similarity: 0.95 },
    { chunk_text: 'Segundo trecho.', similarity: 0.81 },
  ])
  assertEquals(result, '[Trecho 1]\nPrimeiro trecho.\n\n[Trecho 2]\nSegundo trecho.')
})
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test supabase/functions/flow-processor/knowledgeBaseFormat.test.ts`
Expected: FAIL — `formatKnowledgeBaseMatches` não existe em `ai-agent-handler.ts`.

- [ ] **Step 3: Adicionar o tipo, o formatador e o executor**

Adicione a `ai-agent-handler.ts`, logo após a seção "Calculator Tool" já existente:

```ts
// ============================================================
// Knowledge Base Tool — busca por similaridade via pgvector
// ============================================================

export type KnowledgeBaseToolPayload = {
  tool_name?: string
  tool_description?: string
  credential_id: string
}

export type KnowledgeBaseToolNode = {
  id: string
  type: 'knowledge_base_tool'
  payload: KnowledgeBaseToolPayload
}

export function formatKnowledgeBaseMatches(matches: Array<{ chunk_text: string; similarity: number }>): string {
  if (matches.length === 0) return 'Nenhum conteúdo relevante encontrado na base de conhecimento.'
  return matches.map((m, i) => `[Trecho ${i + 1}]\n${m.chunk_text}`).join('\n\n')
}

async function embedQuery(query: string, apiKey: string): Promise<number[]> {
  const res = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ input: query, model: 'text-embedding-3-small' }),
  })
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`OpenAI embeddings error ${res.status}: ${errBody.slice(0, 300)}`)
  }
  const data = await res.json() as { data: Array<{ embedding: number[] }> }
  return data.data[0].embedding
}

export async function executeKnowledgeBaseTool(
  tool: KnowledgeBaseToolNode,
  toolArgs: Record<string, unknown>,
  supabase: ReturnType<typeof createClient>,
  orgId: string,
): Promise<string> {
  const query = String(toolArgs.query ?? '')
  if (!query.trim()) return JSON.stringify({ error: 'Nenhuma pergunta fornecida' })

  try {
    const { data: apiKey } = await supabase.rpc('get_ai_agent_key', {
      p_credential_id: tool.payload.credential_id,
      p_org_id: orgId,
    })
    if (!apiKey) return JSON.stringify({ error: 'Credencial da base de conhecimento não encontrada' })

    const embedding = await embedQuery(query, apiKey as string)

    const { data: matches, error } = await supabase.rpc('match_knowledge_base_chunks', {
      p_org_id: orgId,
      p_query_embedding: embedding,
      p_match_count: 5,
    })
    if (error) throw new Error(error.message)

    const context = formatKnowledgeBaseMatches((matches ?? []) as Array<{ chunk_text: string; similarity: number }>)
    return JSON.stringify({ result: context })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return JSON.stringify({ error: msg })
  }
}
```

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `deno test supabase/functions/flow-processor/knowledgeBaseFormat.test.ts`
Expected: `ok | 3 passed | 0 failed`

- [ ] **Step 5: Adicionar à união `ToolNode`**

Troque:

```ts
export type ToolNode = HttpToolNode | CalculatorToolNode
```

por:

```ts
export type ToolNode = HttpToolNode | CalculatorToolNode | KnowledgeBaseToolNode
```

- [ ] **Step 6: Generalizar `toolDesc`**

Troque:

```ts
function toolDesc(t: ToolNode): string {
  if (t.payload.tool_description) return sanitizeToolText(t.payload.tool_description)
  if (t.type === 'calculator_tool') return 'Calculadora — avalia expressões matemáticas'
  return `Ferramenta HTTP ${(t as HttpToolNode).payload.method ?? 'GET'}`
}
```

por:

```ts
function toolDesc(t: ToolNode): string {
  if (t.payload.tool_description) return sanitizeToolText(t.payload.tool_description)
  if (t.type === 'calculator_tool') return 'Calculadora — avalia expressões matemáticas'
  if (t.type === 'knowledge_base_tool') return 'Busca informações na base de conhecimento da empresa'
  return `Ferramenta HTTP ${(t as HttpToolNode).payload.method ?? 'GET'}`
}
```

- [ ] **Step 7: Adicionar schemas fixos e generalizar os 3 builders**

Logo após `CALCULATOR_PARAMETERS_OPENAI`/`_ANTHROPIC`/`_GEMINI` já existentes, adicione:

```ts
const KB_PARAMETERS_OPENAI = {
  type: 'object' as const,
  properties: {
    query: { type: 'string', description: 'A pergunta ou termo de busca para consultar a base de conhecimento' },
  },
  required: ['query'],
}

const KB_PARAMETERS_ANTHROPIC = {
  type: 'object' as const,
  properties: {
    query: { type: 'string', description: 'A pergunta ou termo de busca para consultar a base de conhecimento' },
  },
  required: ['query'],
}

const KB_PARAMETERS_GEMINI = {
  type: 'OBJECT' as const,
  properties: {
    query: { type: 'STRING', description: 'A pergunta ou termo de busca para consultar a base de conhecimento' },
  },
  required: ['query'],
}
```

Troque os 3 builders (que hoje têm um ternário de 2 opções `calculator_tool`/senão-http) para um `if/else if/else` de 3 opções:

```ts
function buildOpenAiTools(toolNodes: ToolNode[]): OpenAiTool[] {
  return toolNodes.map(t => ({
    type: 'function',
    function: {
      name: toolName(t),
      description: toolDesc(t),
      parameters:
        t.type === 'calculator_tool' ? CALCULATOR_PARAMETERS_OPENAI :
        t.type === 'knowledge_base_tool' ? KB_PARAMETERS_OPENAI :
        TOOL_PARAMETERS_OPENAI,
    },
  }))
}

function buildAnthropicTools(toolNodes: ToolNode[]): AnthropicTool[] {
  return toolNodes.map(t => ({
    name: toolName(t),
    description: toolDesc(t),
    input_schema:
      t.type === 'calculator_tool' ? CALCULATOR_PARAMETERS_ANTHROPIC :
      t.type === 'knowledge_base_tool' ? KB_PARAMETERS_ANTHROPIC :
      TOOL_PARAMETERS_ANTHROPIC,
  }))
}

function buildGeminiTools(toolNodes: ToolNode[]): GeminiTool[] {
  return [{
    function_declarations: toolNodes.map(t => ({
      name: toolName(t),
      description: toolDesc(t),
      parameters:
        t.type === 'calculator_tool' ? CALCULATOR_PARAMETERS_GEMINI :
        t.type === 'knowledge_base_tool' ? KB_PARAMETERS_GEMINI :
        TOOL_PARAMETERS_GEMINI,
    })),
  }]
}
```

- [ ] **Step 8: Rotear os 3 pontos de dispatch**

Cada um dos 3 pontos de dispatch (dentro de `callAiProvider`) hoje tem um `matchedTool.type === 'calculator_tool' ? await executeCalculatorTool(...) : await executeHttpTool(...)`. `executeKnowledgeBaseTool` precisa de `supabase`/`orgId`, que `callAiProvider` **não recebe hoje** — adicione esses 2 parâmetros à assinatura de `callAiProvider`:

```ts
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
  toolNodes?: ToolNode[]
  supabase: ReturnType<typeof createClient>
  orgId: string
}): Promise<{ text: string; model: string; tokens: number }> {
  const { provider, modelId, apiKey, systemPrompt, history, userMessage, maxTokens, temperature, signal, toolNodes, supabase, orgId } = opts
```

Troque os 3 pontos de dispatch — **OpenAI**:

```ts
        const toolResult = matchedTool
          ? matchedTool.type === 'calculator_tool'
            ? await executeCalculatorTool(matchedTool, args)
            : await executeHttpTool(matchedTool, args)
          : JSON.stringify({ error: `Ferramenta '${tc.function.name}' não encontrada` })
```

por:

```ts
        const toolResult = matchedTool
          ? matchedTool.type === 'calculator_tool'
            ? await executeCalculatorTool(matchedTool, args)
            : matchedTool.type === 'knowledge_base_tool'
              ? await executeKnowledgeBaseTool(matchedTool, args, supabase, orgId)
              : await executeHttpTool(matchedTool, args)
          : JSON.stringify({ error: `Ferramenta '${tc.function.name}' não encontrada` })
```

**Anthropic**:

```ts
          const toolResult = matchedTool
            ? matchedTool.type === 'calculator_tool'
              ? await executeCalculatorTool(matchedTool, args)
              : await executeHttpTool(matchedTool, args)
            : JSON.stringify({ error: `Ferramenta '${tuBlock.name!}' não encontrada` })
```

por:

```ts
          const toolResult = matchedTool
            ? matchedTool.type === 'calculator_tool'
              ? await executeCalculatorTool(matchedTool, args)
              : matchedTool.type === 'knowledge_base_tool'
                ? await executeKnowledgeBaseTool(matchedTool, args, supabase, orgId)
                : await executeHttpTool(matchedTool, args)
            : JSON.stringify({ error: `Ferramenta '${tuBlock.name!}' não encontrada` })
```

**Gemini**:

```ts
          const toolResult = matchedTool
            ? matchedTool.type === 'calculator_tool'
              ? await executeCalculatorTool(matchedTool, fc.args ?? {})
              : await executeHttpTool(matchedTool, fc.args ?? {})
            : JSON.stringify({ error: `Ferramenta '${fc.name}' não encontrada` })
```

por:

```ts
          const toolResult = matchedTool
            ? matchedTool.type === 'calculator_tool'
              ? await executeCalculatorTool(matchedTool, fc.args ?? {})
              : matchedTool.type === 'knowledge_base_tool'
                ? await executeKnowledgeBaseTool(matchedTool, fc.args ?? {}, supabase, orgId)
                : await executeHttpTool(matchedTool, fc.args ?? {})
            : JSON.stringify({ error: `Ferramenta '${fc.name}' não encontrada` })
```

- [ ] **Step 9: Passar `supabase`/`orgId` no call site de `callAiProvider` em `index.ts`**

Localize (por conteúdo) a chamada a `callAiProvider(...)` dentro de `executeAiAgentNode` em `index.ts` e adicione os 2 novos campos ao objeto de opções:

```ts
        toolNodes: toolNodes.length > 0 ? toolNodes : undefined,
        supabase,
        orgId,
      })
```

(O `supabase` e `orgId` já existem como variáveis em escopo dentro de `executeAiAgentNode` — são só repassados pra `callAiProvider`, que agora precisa deles.)

- [ ] **Step 10: Ampliar o filtro de `toolNodes` em `index.ts`**

Troque (mesma região já modificada na fase da Calculadora):

```ts
      .map((e: FlowEdge) => nodes.find((n: FlowNode) => n.id === e.source && (n.type === 'http_tool' || n.type === 'calculator_tool')))
      .filter(Boolean)
      .map((n: FlowNode) => ({ id: n.id, type: n.type as 'http_tool' | 'calculator_tool', payload: (n.data?.payload ?? {}) as Record<string, unknown> }))
```

por:

```ts
      .map((e: FlowEdge) => nodes.find((n: FlowNode) => n.id === e.source && (n.type === 'http_tool' || n.type === 'calculator_tool' || n.type === 'knowledge_base_tool')))
      .filter(Boolean)
      .map((n: FlowNode) => ({ id: n.id, type: n.type as 'http_tool' | 'calculator_tool' | 'knowledge_base_tool', payload: (n.data?.payload ?? {}) as Record<string, unknown> }))
```

- [ ] **Step 11: Rodar testes e verificar tipos**

Run: `deno test --no-check supabase/functions/flow-processor/mathEval.test.ts supabase/functions/flow-processor/knowledgeBaseFormat.test.ts`
Expected: `ok | 10 passed | 0 failed` e `ok | 3 passed | 0 failed` respectivamente (a suíte da Calculadora não pode ter sido afetada por estas mudanças).

Run: `deno check supabase/functions/flow-processor/ai-agent-handler.ts supabase/functions/flow-processor/index.ts`
Expected: nenhum erro novo (compare com a contagem baseline pré-existente, via `git stash`/`git stash pop`).

- [ ] **Step 12: Commit**

```bash
git add supabase/functions/flow-processor/ai-agent-handler.ts supabase/functions/flow-processor/index.ts supabase/functions/flow-processor/knowledgeBaseFormat.test.ts
git commit -m "feat(ai-agent): adicionar KnowledgeBaseToolNode e rotear busca por similaridade"
```

---

### Task 4: Frontend — nó visual, painel de configuração (seletor de credencial), wiring

**Files:**
- Modify: `src/components/features/flow-editor/types.ts`
- Create: `src/components/features/flow-editor/nodes/KnowledgeBaseToolNode.tsx`
- Create: `src/components/features/flow-editor/KnowledgeBaseToolConfigPanel.tsx`
- Modify: `src/components/features/flow-editor/PortNodeSelectorPanel.tsx`
- Modify: `src/components/features/flow-editor/FlowEditor.tsx`
- Modify: `src/components/features/flow-editor/FlowConfigPanel.tsx`

**Interfaces:**
- Consumes: nenhuma interface de tarefas anteriores (frontend não importa `ai-agent-handler.ts`).
- Produces: nenhuma interface consumida por outra tarefa.

- [ ] **Step 1: Tipos em `types.ts`**

Leia `src/components/features/flow-editor/types.ts`, localize `HttpToolNodeData`/`HttpToolPayload` e `CalculatorToolNodeData`/`CalculatorToolPayload` (adicionadas na fase da Calculadora) pra replicar o mesmo padrão. Adicione `'knowledge_base_tool'` ao union `FlowNodeType`, e:

```ts
export type KnowledgeBaseToolPayload = {
  tool_name?: string
  tool_description?: string
  credential_id?: string
}

export type KnowledgeBaseToolNodeData = {
  label: string
  payload: KnowledgeBaseToolPayload
}
```

- [ ] **Step 2: Criar `KnowledgeBaseToolNode.tsx`**

Crie `src/components/features/flow-editor/nodes/KnowledgeBaseToolNode.tsx`, seguindo o mesmo padrão visual de `CalculatorToolNode.tsx` (handle `tool-out`, `useFlowRun`/`nodeRunRing`), trocando o ícone e a cor:

```tsx
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Books } from '@phosphor-icons/react'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import type { KnowledgeBaseToolPayload } from '../types'

const ACCENT = '#22c55e'

export function KnowledgeBaseToolNode({ data, selected, id }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id] ?? null
  const isRunning = runStatus === 'running'
  const ringClass = runStatus && !isRunning ? nodeRunRing(runStatus) : ''

  const payload = ((data as Record<string, unknown>).payload ?? {}) as KnowledgeBaseToolPayload
  const toolName = payload.tool_name ?? ((data as Record<string, unknown>).label as string | undefined) ?? 'Base de Conhecimento'

  return (
    <div
      className={`rounded-xl ${ringClass} ${isRunning ? 'flow-node-running' : ''}`}
      style={{ minWidth: 140, maxWidth: 180 }}
    >
      <div
        className="rounded-xl overflow-hidden"
        style={{
          background: '#0a1628',
          border: selected ? `2px solid ${ACCENT}` : `1px solid rgba(34,197,94,0.25)`,
          boxShadow: selected
            ? `0 0 0 1px ${ACCENT}33, 0 8px 24px rgba(0,0,0,0.5)`
            : '0 4px 16px rgba(0,0,0,0.35)',
        }}
      >
        <Handle
          type="source"
          position={Position.Top}
          id="tool-out"
          style={{ top: -5, width: 10, height: 10, background: ACCENT, border: '2px solid #1e293b', boxShadow: `0 0 6px ${ACCENT}80` }}
        />

        <div className="flex items-center gap-2 px-3 pt-3 pb-2">
          <div
            className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.25)' }}
          >
            <Books size={14} color={ACCENT} weight="bold" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[9px] font-medium uppercase tracking-wider" style={{ color: 'rgba(34,197,94,0.6)' }}>
              Ferramenta
            </div>
            <div className="text-[11px] font-semibold text-white truncate">{toolName}</div>
          </div>
        </div>

        <div className="px-3 pb-3">
          <span className="text-[10px] text-slate-400">
            {payload.credential_id ? 'Credencial configurada' : 'Sem credencial'}
          </span>
        </div>
      </div>
    </div>
  )
}
```

- [ ] **Step 3: Criar `KnowledgeBaseToolConfigPanel.tsx`**

Este é o primeiro tool node com configuração de verdade — siga o padrão de query de `src/components/features/flow-editor/LlmModelConfigPanel.tsx` (linhas 57-70: `useQuery` em `ai_agent_credentials` filtrando `org_id`+`provider`) e o `CustomSelect` (linhas 180-188), mas com `provider` fixo em `'openai'` (não escolhido pelo usuário, já que a v1 só suporta OpenAI pra embeddings):

```tsx
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { CustomSelect } from '@/components/ui/custom-select'
import type { DbAiAgentCredential } from '@/types/database'
import type { KnowledgeBaseToolPayload } from './types'

type Props = {
  nodeId: string
  payload: KnowledgeBaseToolPayload
  orgId?: string
  onChangeData: (nodeId: string, newData: Record<string, unknown>) => void
}

export function KnowledgeBaseToolConfigPanel({ nodeId, payload, orgId, onChangeData }: Props) {
  const { data: credentials = [] } = useQuery<DbAiAgentCredential[]>({
    queryKey: ['ai-credentials', orgId, 'openai'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ai_agent_credentials')
        .select('id, org_id, created_by, provider, name, vault_key, created_at')
        .eq('org_id', orgId!)
        .eq('provider', 'openai')
        .order('name')
      if (error) throw error
      return (data ?? []) as DbAiAgentCredential[]
    },
    enabled: !!orgId,
  })

  function patchPayload(partial: Partial<KnowledgeBaseToolPayload>) {
    onChangeData(nodeId, { payload: { ...payload, ...partial } })
  }

  return (
    <div className="flex flex-col gap-2">
      <label className="text-[11px] font-medium text-slate-500">Credencial OpenAI (para gerar embeddings)</label>
      {credentials.length > 0 ? (
        <CustomSelect
          value={payload.credential_id ?? ''}
          onValueChange={(val) => patchPayload({ credential_id: val })}
          options={credentials.map((c) => ({ value: c.id, label: c.name }))}
          placeholder="Selecionar credencial…"
          size="sm"
        />
      ) : (
        <p className="text-[11px] text-amber-600">
          Nenhuma credencial OpenAI cadastrada. Cadastre uma em um nó "Modelo de IA" primeiro, ou na seção Base de Conhecimento em Configurações.
        </p>
      )}
    </div>
  )
}
```

- [ ] **Step 4: Wire no `FlowConfigPanel.tsx`**

Leia `FlowConfigPanel.tsx` e localize onde `http_tool`/`calculator_tool` (se houver algum branch condicional pra eles) — adicione um branch condicional pro tipo novo, seguindo o padrão dos outros branches condicionais por `type` já existentes no arquivo (ex: `{type === 'ai_agent' && (...)}`):

```tsx
{type === 'knowledge_base_tool' && (
  <KnowledgeBaseToolConfigPanel
    nodeId={id}
    payload={(data as Record<string, unknown>)?.payload as KnowledgeBaseToolPayload ?? {}}
    orgId={orgId}
    onChangeData={onChangeData}
  />
)}
```

Importe o componente e o tipo no topo do arquivo:

```ts
import { KnowledgeBaseToolConfigPanel } from './KnowledgeBaseToolConfigPanel'
import type { KnowledgeBaseToolPayload } from './types'
```

(Confirme que `orgId` já está disponível no escopo de `FlowConfigPanel` — já é usado por outras queries do mesmo arquivo, como `groups`/`campaigns`.)

- [ ] **Step 5: Adicionar a opção no `PortNodeSelectorPanel.tsx`**

Adicione `Books` ao import de `@phosphor-icons/react`. Troque:

```ts
const TOOLS_AVAILABLE: Array<{ id: string; label: string; description: string }> = [
  { id: 'http', label: 'HTTP Request', description: 'Requisição HTTP externa' },
  { id: 'calculator', label: 'Calculadora', description: 'Avalia expressões matemáticas (+ − × ÷)' },
]

const TOOL_ICON: Record<string, React.ElementType> = { http: Globe, calculator: Calculator }
const TOOL_ACCENT: Record<string, string> = { http: NODE_ACCENT.http, calculator: '#eab308' }
```

por:

```ts
const TOOLS_AVAILABLE: Array<{ id: string; label: string; description: string }> = [
  { id: 'http', label: 'HTTP Request', description: 'Requisição HTTP externa' },
  { id: 'calculator', label: 'Calculadora', description: 'Avalia expressões matemáticas (+ − × ÷)' },
  { id: 'knowledge_base', label: 'Base de Conhecimento', description: 'Busca em documentos da empresa (RAG)' },
]

const TOOL_ICON: Record<string, React.ElementType> = { http: Globe, calculator: Calculator, knowledge_base: Books }
const TOOL_ACCENT: Record<string, string> = { http: NODE_ACCENT.http, calculator: '#eab308', knowledge_base: '#22c55e' }
```

- [ ] **Step 6: Wire em `FlowEditor.tsx`**

Importe o novo componente. Adicione `knowledge_base_tool: KnowledgeBaseToolNode` em `NODE_TYPES`. Em `handlePortNodeSelect`, adicione um branch pra `provider === 'knowledge_base'` logo após o branch `calculator` já existente:

```ts
    } else if (portType === 'tools' && provider === 'knowledge_base') {
      newNodeType = 'knowledge_base_tool'
      newNodeData = {
        label: 'Base de Conhecimento',
        payload: {
          tool_name: 'base_de_conhecimento',
          tool_description: 'Busca informações nos documentos cadastrados da empresa',
        },
      }
      edgeSourceHandle = 'tool-out'
      edgeColor = '#22c55e'
```

(Ordem final da cadeia: `http → calculator → knowledge_base → simple_memory → llm_model`.)

- [ ] **Step 7: Confirmar fora de `ALIAS_ELIGIBLE_TYPES`**

Leia `nodeDefaults.ts` — `knowledge_base_tool` não deve ser adicionado a `ALIAS_ELIGIBLE_TYPES` (mesmo tratamento dos demais sub-nós). Não editar nada, só confirmar.

- [ ] **Step 8: Rodar build+testes**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: tudo verde (mesma suíte de testes reais já existente, sem regressões).

- [ ] **Step 9: Commit**

```bash
git add src/components/features/flow-editor/types.ts src/components/features/flow-editor/nodes/KnowledgeBaseToolNode.tsx src/components/features/flow-editor/KnowledgeBaseToolConfigPanel.tsx src/components/features/flow-editor/PortNodeSelectorPanel.tsx src/components/features/flow-editor/FlowEditor.tsx src/components/features/flow-editor/FlowConfigPanel.tsx
git commit -m "feat(fluxos-plus): no Base de Conhecimento com painel de credencial"
```

---

### Task 5: Frontend — seção "Base de Conhecimento" em Configurações

**Files:**
- Create: `src/components/features/settings/KnowledgeBaseSection.tsx`
- Modify: `src/pages/Settings.tsx`

**Interfaces:**
- Consumes: Edge Function `knowledge-base-ingest` (Task 2), tabela `ai_agent_credentials` (já existente, mesmo padrão de query da Task 4).
- Produces: nenhuma interface consumida por outra tarefa.

**Nota**: `Settings.tsx` não tem sistema de abas — é uma página de seções empilhadas (`TeamSection`, `TagsSection`, etc., cada uma seu próprio componente, gated por `currentRole === 'owner'` quando aplicável). Esta tarefa segue exatamente esse padrão: uma seção nova, não uma "aba".

- [ ] **Step 1: Criar `KnowledgeBaseSection.tsx`**

Crie `src/components/features/settings/KnowledgeBaseSection.tsx`:

```tsx
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Trash, Plus } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string

type KbDocument = { id: string; title: string; created_at: string; chunk_count: number }
type KbCredential = { id: string; name: string }

export function KnowledgeBaseSection() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const [showForm, setShowForm] = useState(false)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [credentialId, setCredentialId] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  const { data: credentials = [] } = useQuery<KbCredential[]>({
    queryKey: ['ai-credentials', org?.id, 'openai'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ai_agent_credentials')
        .select('id, name')
        .eq('org_id', org!.id)
        .eq('provider', 'openai')
        .order('name')
      if (error) throw error
      return data ?? []
    },
    enabled: !!org?.id,
  })

  const { data: documents = [], isLoading } = useQuery<KbDocument[]>({
    queryKey: ['kb-documents', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('knowledge_base_documents')
        .select('id, title, created_at, knowledge_base_chunks(count)')
        .eq('org_id', org!.id)
        .order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []).map((d) => ({
        id: d.id,
        title: d.title,
        created_at: d.created_at,
        chunk_count: (d as unknown as { knowledge_base_chunks: Array<{ count: number }> }).knowledge_base_chunks?.[0]?.count ?? 0,
      }))
    },
    enabled: !!org?.id,
  })

  async function handleSave() {
    if (!title.trim() || !content.trim() || !credentialId) {
      toast.error('Preencha título, conteúdo e selecione uma credencial')
      return
    }
    setIsSaving(true)
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        toast.error('Sessão expirada. Faça login novamente.')
        return
      }
      const res = await fetch(`${SUPABASE_URL}/functions/v1/knowledge-base-ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ title, content, credential_id: credentialId }),
      })
      const json = await res.json()
      if (!res.ok) {
        toast.error(json.error ?? 'Erro ao processar documento')
        return
      }
      toast.success(`Documento adicionado (${json.chunks_created} pedaços indexados)`)
      setTitle('')
      setContent('')
      setShowForm(false)
      qc.invalidateQueries({ queryKey: ['kb-documents', org?.id] })
    } catch {
      toast.error('Erro de conexão ao processar documento')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleDelete(id: string) {
    const { error } = await supabase.from('knowledge_base_documents').delete().eq('id', id)
    if (error) {
      toast.error('Erro ao apagar documento')
      return
    }
    qc.invalidateQueries({ queryKey: ['kb-documents', org?.id] })
  }

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="px-5 py-4 border-b flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold">Base de Conhecimento</h3>
          <p className="text-xs text-muted-foreground">Documentos que o Agente de IA pode consultar</p>
        </div>
        <button
          onClick={() => setShowForm((v) => !v)}
          className="flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
        >
          <Plus size={14} />
          Adicionar documento
        </button>
      </div>

      {showForm && (
        <div className="p-5 border-b flex flex-col gap-3">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Título do documento"
            className="w-full px-3 py-2 text-sm rounded-lg border"
          />
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Cole o texto do documento aqui…"
            rows={8}
            className="w-full px-3 py-2 text-sm rounded-lg border"
          />
          <select
            value={credentialId}
            onChange={(e) => setCredentialId(e.target.value)}
            className="w-full px-3 py-2 text-sm rounded-lg border"
          >
            <option value="">Selecionar credencial OpenAI…</option>
            {credentials.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <button
            onClick={handleSave}
            disabled={isSaving}
            className="self-start px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
          >
            {isSaving ? 'Processando…' : 'Salvar'}
          </button>
        </div>
      )}

      <div className="p-5 flex flex-col gap-2">
        {isLoading && <p className="text-xs text-muted-foreground">Carregando…</p>}
        {!isLoading && documents.length === 0 && (
          <p className="text-xs text-muted-foreground">Nenhum documento cadastrado ainda.</p>
        )}
        {documents.map((doc) => (
          <div key={doc.id} className="flex items-center justify-between px-3 py-2 rounded-lg border">
            <div>
              <p className="text-sm font-medium">{doc.title}</p>
              <p className="text-xs text-muted-foreground">{doc.chunk_count} pedaços indexados</p>
            </div>
            <button onClick={() => handleDelete(doc.id)} className="text-red-500 hover:text-red-600">
              <Trash size={16} />
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}
```

- [ ] **Step 2: Confirmar `useOrg` e o formato exato do hook de org**

Leia `src/contexts/OrgContext.tsx` e confirme que `useOrg()` retorna `{ org }` com `org.id` (mesmo padrão já usado em `Automations.tsx`/outras seções de Settings) — se o formato divergir do código acima, ajuste `KnowledgeBaseSection.tsx` pra bater com a API real do hook.

- [ ] **Step 3: Inserir a seção em `Settings.tsx`**

Leia `Settings.tsx` e localize onde as outras seções `owner`-only são renderizadas (`{currentRole === 'owner' && <LeadScoringSection />}` etc.) — adicione a seção nova no mesmo padrão, próxima das outras seções de IA/automação se houver algum agrupamento temático, ou junto das demais `owner`-only:

```tsx
{currentRole === 'owner' && <KnowledgeBaseSection />}
```

Importe no topo do arquivo, junto aos outros imports de `src/components/features/settings/`:

```ts
import { KnowledgeBaseSection } from '@/components/features/settings/KnowledgeBaseSection'
```

- [ ] **Step 4: Rodar build+testes**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: tudo verde.

- [ ] **Step 5: Commit**

```bash
git add src/components/features/settings/KnowledgeBaseSection.tsx src/pages/Settings.tsx
git commit -m "feat(settings): secao de gestao de documentos da base de conhecimento"
```

---

### Task 6: Deploy manual guiado

**Files:** nenhum (tarefa operacional).

- [ ] **Step 1: Migration**

Copiar `supabase/migrations/256_knowledge_base.sql` pro servidor via SFTP, rodar via `docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres < arquivo.sql`, confirmar sem erros (extensão, 2 tabelas, 2 índices, RPC criados). Rodar `\d public.knowledge_base_chunks` pra confirmar a coluna `vector(1536)`.

- [ ] **Step 2: Deploy das Edge Functions**

Copiar a pasta `knowledge-base-ingest` inteira (novo diretório) e os arquivos atualizados de `flow-processor` (`index.ts`, `ai-agent-handler.ts`) pro servidor via SFTP, reiniciar o container `functions`, confirmar `Status` = `running`, grep nos logs por erros de import relacionados aos 2 arquivos/pasta novos.

- [ ] **Step 3: Smoke test de boot**

`curl -s -i -X POST https://supabase.vnone.com.br/functions/v1/knowledge-base-ingest` (sem JWT) — esperado `401 Unauthorized` estruturado (prova que a função nova bootou sem crash de import). Mesmo teste pro `flow-processor` já feito nas fases anteriores.

- [ ] **Step 4: Deploy do frontend**

`git push origin main`, "Implantar" no `dizpara-front` do Easypanel, confirmar `### Success` no log e `https://dizpara.com/` respondendo 200.

- [ ] **Step 5: Teste manual funcional completo**

Cadastrar uma credencial OpenAI (se ainda não houver uma pra essa org), colar um documento de teste na nova seção de Configurações, confirmar que os chunks foram criados (contagem exibida na lista), conectar a ferramenta "Base de Conhecimento" num Agente de IA usando essa credencial, perguntar algo respondível só com aquele documento, confirmar que a IA usa a ferramenta e responde com base no conteúdo real.

- [ ] **Step 6: Atualizar o ledger**

Registrar em `.superpowers/sdd/progress.md` a conclusão da ferramenta Base de Conhecimento.
