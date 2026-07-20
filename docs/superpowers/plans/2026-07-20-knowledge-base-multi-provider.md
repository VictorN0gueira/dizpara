# Base de Conhecimento — Múltiplos Providers de Embeddings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A ferramenta Base de Conhecimento passa a suportar 5 providers de embeddings (OpenAI, Gemini, Groq, OpenRouter, DeepSeek) em vez de só OpenAI, com cada organização travada num único provider por vez.

**Architecture:** Um módulo compartilhado (`_shared/embeddings.ts`) implementa duas famílias de chamada de API (OpenAI-compatível, reaproveitada por 4 providers; Gemini, formato próprio) e uma função pura de "travamento de provider". A coluna de embedding vira dimensão-livre (sem HNSW), já que providers diferentes produzem vetores de dimensões diferentes que não são comparáveis entre si.

**Tech Stack:** PostgreSQL + pgvector (migration), Deno (Edge Functions), React + TypeScript (frontend).

## Global Constraints

- Zero chave de API em texto puro em qualquer lugar — sempre via `get_ai_agent_key`, já existente.
- Uma organização só pode usar UM provider de embeddings por vez — trocar exige apagar todos os documentos existentes primeiro.
- Providers suportados: `openai`, `gemini`, `groq`, `openrouter`, `deepseek`. `anthropic` e `grok` ficam fora (sem API de embeddings real).
- URLs base e modelos confirmados via pesquisa (não adivinhados): OpenAI `https://api.openai.com/v1` modelo `text-embedding-3-small` (1536 dims); Groq `https://api.groq.com/openai/v1` modelo `nomic-embed-text-v1_5` (768 dims); OpenRouter `https://openrouter.ai/api/v1` modelo `openai/text-embedding-3-small` (1536 dims); DeepSeek `https://api.deepseek.com/v1` modelo `deepseek-embedding-v2` (768 dims); Gemini endpoint `https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:batchEmbedContents`, header `x-goog-api-key`, modelo `models/text-embedding-004` (768 dims).
- Deploy de migration e Edge Functions é manual via SSH; deploy do frontend é `git push` + "Implantar" no Easypanel.
- `npm run build` é a checagem de tipo autoritativa do frontend; `deno check`/`deno test` pro backend.

---

### Task 1: Migration — coluna sem dimensão fixa, colunas de rastreio de provider, RPC atualizada

**Files:**
- Create: `supabase/migrations/258_knowledge_base_multi_provider.sql`

**Interfaces:**
- Produces: `knowledge_base_documents.embedding_provider`/`embedding_dimension`, RPC `match_knowledge_base_chunks` atualizada (mesma assinatura pública, agora filtrando por dimensão) — consumidos pelas Tasks 3/4.

- [ ] **Step 1: Escrever a migration**

Crie `supabase/migrations/258_knowledge_base_multi_provider.sql`:

```sql
-- Multiplos providers de embeddings na Base de Conhecimento.
-- Cada organizacao fica travada num unico provider por vez, pois embeddings
-- de dimensoes diferentes nao sao comparaveis entre si por cosseno.

-- Remove a dimensao fixa (1536) da coluna — providers diferentes produzem
-- vetores de dimensoes diferentes (768 a 1536 nesta v1). O indice HNSW exige
-- dimensao fixa, entao e removido; a busca passa a ser exata, sempre
-- escopada por org_id primeiro (bases pequenas, custo de scan desprezivel).
ALTER TABLE public.knowledge_base_chunks ALTER COLUMN embedding TYPE vector;
DROP INDEX IF EXISTS public.idx_kb_chunks_embedding_hnsw;

-- Rastreia qual provider/dimensao a organizacao ja usa, pra bloquear a
-- ingestao de um provider diferente antes de gravar (ver Task 3).
ALTER TABLE public.knowledge_base_documents
  ADD COLUMN IF NOT EXISTS embedding_provider text NOT NULL DEFAULT 'openai',
  ADD COLUMN IF NOT EXISTS embedding_dimension int NOT NULL DEFAULT 1536;

ALTER TABLE public.knowledge_base_documents ALTER COLUMN embedding_provider DROP DEFAULT;
ALTER TABLE public.knowledge_base_documents ALTER COLUMN embedding_dimension DROP DEFAULT;

-- Recriada do zero (nao CREATE OR REPLACE) porque o tipo do parametro
-- p_query_embedding muda de vector(1536) pra vector — assinatura diferente.
DROP FUNCTION IF EXISTS public.match_knowledge_base_chunks(uuid, vector, int);

CREATE FUNCTION public.match_knowledge_base_chunks(
  p_org_id uuid,
  p_query_embedding vector,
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
    AND vector_dims(embedding) = vector_dims(p_query_embedding)
  ORDER BY embedding <=> p_query_embedding
  LIMIT p_match_count;
$$;

REVOKE ALL ON FUNCTION public.match_knowledge_base_chunks(uuid, vector, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_knowledge_base_chunks(uuid, vector, int) TO service_role;
```

- [ ] **Step 2: Confirmar contra o estado real da tabela**

Compare a definição atual de `knowledge_base_chunks`/`knowledge_base_documents`/`match_knowledge_base_chunks` em `supabase/migrations/256_knowledge_base.sql` — confirme que os nomes de coluna/índice/função usados nesta migration (`idx_kb_chunks_embedding_hnsw`, `embedding`, `match_knowledge_base_chunks`) batem exatamente com o que já existe, já que esta migration os altera em vez de criar do zero.

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/258_knowledge_base_multi_provider.sql
git commit -m "feat(db): remover dimensao fixa do embedding e rastrear provider por organizacao"
```

---

### Task 2: Módulo compartilhado `_shared/embeddings.ts`

**Files:**
- Create: `supabase/functions/_shared/embeddings.ts`
- Create: `supabase/functions/_shared/embeddings.test.ts`

**Interfaces:**
- Produces: `type EmbeddingProvider = 'openai' | 'gemini' | 'groq' | 'openrouter' | 'deepseek'`, `getEmbeddingDimension(provider: EmbeddingProvider): number`, `embedTexts(provider: EmbeddingProvider, apiKey: string, input: string[]): Promise<number[][]>`, `checkProviderLock(existingProvider: string | null, newProvider: string): { allowed: boolean; message?: string }` — consumidos pelas Tasks 3 e 4.

- [ ] **Step 1: Escrever os testes das funções puras (RED)**

Crie `supabase/functions/_shared/embeddings.test.ts`:

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { getEmbeddingDimension, checkProviderLock } from './embeddings.ts'

Deno.test('getEmbeddingDimension - cada provider retorna a dimensão correta', () => {
  assertEquals(getEmbeddingDimension('openai'), 1536)
  assertEquals(getEmbeddingDimension('gemini'), 768)
  assertEquals(getEmbeddingDimension('groq'), 768)
  assertEquals(getEmbeddingDimension('openrouter'), 1536)
  assertEquals(getEmbeddingDimension('deepseek'), 768)
})

Deno.test('checkProviderLock - organização sem documentos permite qualquer provider', () => {
  assertEquals(checkProviderLock(null, 'openai'), { allowed: true })
  assertEquals(checkProviderLock(null, 'gemini'), { allowed: true })
})

Deno.test('checkProviderLock - mesmo provider já em uso é permitido', () => {
  assertEquals(checkProviderLock('openai', 'openai'), { allowed: true })
})

Deno.test('checkProviderLock - provider diferente do já em uso é bloqueado com mensagem', () => {
  const result = checkProviderLock('openai', 'gemini')
  assertEquals(result.allowed, false)
  assertEquals(typeof result.message, 'string')
  assertEquals(result.message!.includes('openai'), true)
  assertEquals(result.message!.includes('gemini'), true)
})
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test supabase/functions/_shared/embeddings.test.ts`
Expected: FAIL — `embeddings.ts` não existe.

- [ ] **Step 3: Implementar `embeddings.ts`**

Crie `supabase/functions/_shared/embeddings.ts`:

```ts
// Chamadas de embeddings pros 5 providers suportados pela Base de
// Conhecimento. OpenAI/Groq/OpenRouter/DeepSeek expoem o mesmo formato de
// request/response no estilo OpenAI (so mudam URL base e modelo); Gemini tem
// formato proprio (batchEmbedContents, header x-goog-api-key).

export type EmbeddingProvider = 'openai' | 'gemini' | 'groq' | 'openrouter' | 'deepseek'

type OpenAiCompatibleProvider = 'openai' | 'groq' | 'openrouter' | 'deepseek'

const OPENAI_COMPATIBLE: Record<OpenAiCompatibleProvider, { baseUrl: string; model: string; dimension: number }> = {
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'text-embedding-3-small', dimension: 1536 },
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'nomic-embed-text-v1_5', dimension: 768 },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/text-embedding-3-small', dimension: 1536 },
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-embedding-v2', dimension: 768 },
}

const GEMINI_MODEL = 'models/text-embedding-004'
const GEMINI_DIMENSION = 768
const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:batchEmbedContents'

export function getEmbeddingDimension(provider: EmbeddingProvider): number {
  if (provider === 'gemini') return GEMINI_DIMENSION
  return OPENAI_COMPATIBLE[provider].dimension
}

async function embedOpenAiCompatible(baseUrl: string, apiKey: string, model: string, input: string[]): Promise<number[][]> {
  const res = await fetch(`${baseUrl}/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ input, model }),
  })
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`Embeddings error ${res.status}: ${errBody.slice(0, 300)}`)
  }
  const data = await res.json() as { data: Array<{ embedding: number[]; index: number }> }
  return data.data.sort((a, b) => a.index - b.index).map((d) => d.embedding)
}

async function embedGemini(apiKey: string, input: string[]): Promise<number[][]> {
  const res = await fetch(GEMINI_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      requests: input.map((text) => ({ model: GEMINI_MODEL, content: { parts: [{ text }] } })),
    }),
  })
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`Gemini embeddings error ${res.status}: ${errBody.slice(0, 300)}`)
  }
  const data = await res.json() as { embeddings: Array<{ values: number[] }> }
  return data.embeddings.map((e) => e.values)
}

export async function embedTexts(provider: EmbeddingProvider, apiKey: string, input: string[]): Promise<number[][]> {
  if (provider === 'gemini') return embedGemini(apiKey, input)
  const config = OPENAI_COMPATIBLE[provider]
  return embedOpenAiCompatible(config.baseUrl, apiKey, config.model, input)
}

export function checkProviderLock(
  existingProvider: string | null,
  newProvider: string,
): { allowed: boolean; message?: string } {
  if (!existingProvider) return { allowed: true }
  if (existingProvider === newProvider) return { allowed: true }
  return {
    allowed: false,
    message: `Esta organização já tem documentos usando o provider "${existingProvider}". Para usar "${newProvider}", apague todos os documentos existentes primeiro.`,
  }
}
```

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `deno test supabase/functions/_shared/embeddings.test.ts`
Expected: `ok | 4 passed | 0 failed`

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/embeddings.ts supabase/functions/_shared/embeddings.test.ts
git commit -m "feat(knowledge-base): modulo compartilhado de embeddings multi-provider"
```

---

### Task 3: `knowledge-base-ingest` — generalizar pra 5 providers + travamento

**Files:**
- Modify: `supabase/functions/knowledge-base-ingest/index.ts`

**Interfaces:**
- Consumes: `embedTexts`, `getEmbeddingDimension`, `checkProviderLock` (Task 2).
- Produces: nenhuma interface nova consumida por outra tarefa.

- [ ] **Step 1: Trocar a validação fixa de `provider !== 'openai'` pela lista de 5 e o travamento por org**

Localize em `supabase/functions/knowledge-base-ingest/index.ts` o bloco:

```ts
    // Valida que a credencial pertence a esta org e é OpenAI (única suportada pra embeddings na v1)
    const { data: credential } = await supabase
      .from('ai_agent_credentials')
      .select('id, provider')
      .eq('id', credentialId)
      .eq('org_id', orgId)
      .single()
    if (!credential) return json({ error: 'Credencial não encontrada para esta organização' }, 404, origin)
    if (credential.provider !== 'openai') {
      return json({ error: 'Só credenciais OpenAI são suportadas para embeddings nesta versão' }, 400, origin)
    }
```

Troque por:

```ts
    // Valida que a credencial pertence a esta org e é de um provider com suporte a embeddings
    const { data: credential } = await supabase
      .from('ai_agent_credentials')
      .select('id, provider')
      .eq('id', credentialId)
      .eq('org_id', orgId)
      .single()
    if (!credential) return json({ error: 'Credencial não encontrada para esta organização' }, 404, origin)
    const EMBEDDING_PROVIDERS = new Set(['openai', 'gemini', 'groq', 'openrouter', 'deepseek'])
    if (!EMBEDDING_PROVIDERS.has(credential.provider)) {
      return json({ error: 'Este provider não suporta embeddings. Use OpenAI, Gemini, Groq, OpenRouter ou DeepSeek.' }, 400, origin)
    }
    const provider = credential.provider as EmbeddingProvider

    // Trava a organização num único provider por vez (embeddings de dimensões
    // diferentes não são comparáveis entre si).
    const { data: existingDocs } = await supabase
      .from('knowledge_base_documents')
      .select('embedding_provider')
      .eq('org_id', orgId)
      .limit(1)
    const existingProvider = existingDocs && existingDocs.length > 0 ? existingDocs[0].embedding_provider : null
    const lockCheck = checkProviderLock(existingProvider, provider)
    if (!lockCheck.allowed) return json({ error: lockCheck.message }, 400, origin)
```

Adicione o import no topo do arquivo:

```ts
import { embedTexts, getEmbeddingDimension, checkProviderLock, type EmbeddingProvider } from '../_shared/embeddings.ts'
```

- [ ] **Step 2: Trocar `embedBatch` (função local, só OpenAI) pela chamada genérica**

Remova a função `embedBatch` inteira (ela chamava só a API da OpenAI, agora substituída pelo módulo compartilhado):

```ts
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
```

Localize a chamada `const embeddings = await embedBatch(chunks, apiKey as string)` e troque por:

```ts
    const embeddings = await embedTexts(provider, apiKey as string, chunks)
```

- [ ] **Step 3: Gravar `embedding_provider`/`embedding_dimension` no documento**

Localize o insert de `knowledge_base_documents`:

```ts
    const { data: doc, error: docErr } = await supabase
      .from('knowledge_base_documents')
      .insert({ org_id: orgId, created_by: user.id, title, content })
      .select('id')
      .single()
```

Troque por:

```ts
    const { data: doc, error: docErr } = await supabase
      .from('knowledge_base_documents')
      .insert({
        org_id: orgId,
        created_by: user.id,
        title,
        content,
        embedding_provider: provider,
        embedding_dimension: getEmbeddingDimension(provider),
      })
      .select('id')
      .single()
```

- [ ] **Step 4: Verificar tipos**

Run: `deno check supabase/functions/knowledge-base-ingest/index.ts`
Expected: sem erros.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/knowledge-base-ingest/index.ts
git commit -m "feat(knowledge-base): suportar 5 providers de embeddings na ingestao, com travamento por org"
```

---

### Task 4: `flow-processor` — `executeKnowledgeBaseTool` generalizado

**Files:**
- Modify: `supabase/functions/flow-processor/ai-agent-handler.ts`

**Interfaces:**
- Consumes: `embedTexts` (Task 2).
- Produces: nenhuma interface nova consumida por outra tarefa.

- [ ] **Step 1: Adicionar o import**

Adicione no topo de `ai-agent-handler.ts`, junto aos outros imports:

```ts
import { embedTexts, type EmbeddingProvider } from '../_shared/embeddings.ts'
```

- [ ] **Step 2: Remover `embedQuery` (só OpenAI) e buscar o provider da credencial**

Remova a função `embedQuery`:

```ts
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
```

Localize `executeKnowledgeBaseTool` e troque:

```ts
  try {
    const { data: apiKey } = await supabase.rpc('get_ai_agent_key', {
      p_credential_id: tool.payload.credential_id,
      p_org_id: orgId,
    })
    if (!apiKey) return JSON.stringify({ error: 'Credencial da base de conhecimento não encontrada' })

    const embedding = await embedQuery(query, apiKey as string)
```

por:

```ts
  try {
    const { data: credential } = await supabase
      .from('ai_agent_credentials')
      .select('provider')
      .eq('id', tool.payload.credential_id)
      .eq('org_id', orgId)
      .single()
    if (!credential) return JSON.stringify({ error: 'Credencial da base de conhecimento não encontrada' })

    const { data: apiKey } = await supabase.rpc('get_ai_agent_key', {
      p_credential_id: tool.payload.credential_id,
      p_org_id: orgId,
    })
    if (!apiKey) return JSON.stringify({ error: 'Credencial da base de conhecimento não encontrada' })

    const [embedding] = await embedTexts(credential.provider as EmbeddingProvider, apiKey as string, [query])
```

- [ ] **Step 3: Rodar testes e verificar tipos**

Run: `deno test --no-check supabase/functions/flow-processor/mathEval.test.ts supabase/functions/flow-processor/knowledgeBaseFormat.test.ts supabase/functions/flow-processor/mcpToolFormat.test.ts`
Expected: `10 passed`, `3 passed`, `8 passed` — nenhuma suíte já existente pode ter sido afetada.

Run: `deno check supabase/functions/flow-processor/ai-agent-handler.ts supabase/functions/flow-processor/index.ts`
Expected: nenhum erro novo além dos já pré-existentes (compare a contagem antes/depois via `git stash`/`git stash pop`).

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/flow-processor/ai-agent-handler.ts
git commit -m "feat(ai-agent): despachar embeddings da Base de Conhecimento por provider"
```

---

### Task 5: Frontend — seletor "Provedor → Credencial" nos 2 lugares, com travamento visual

**Files:**
- Modify: `src/components/features/flow-editor/KnowledgeBaseToolConfigPanel.tsx`
- Modify: `src/components/features/settings/KnowledgeBaseSection.tsx`

**Interfaces:**
- Consumes: nenhuma interface de tarefas anteriores (frontend não importa `_shared/embeddings.ts`).
- Produces: nenhuma interface consumida por outra tarefa.

- [ ] **Step 1: Reescrever `KnowledgeBaseToolConfigPanel.tsx`**

Substitua o conteúdo completo de `src/components/features/flow-editor/KnowledgeBaseToolConfigPanel.tsx`:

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

const EMBEDDING_PROVIDERS = [
  { key: 'openai', label: 'OpenAI' },
  { key: 'gemini', label: 'Google Gemini' },
  { key: 'groq', label: 'Groq' },
  { key: 'openrouter', label: 'OpenRouter' },
  { key: 'deepseek', label: 'DeepSeek' },
]

export function KnowledgeBaseToolConfigPanel({ nodeId, payload, orgId, onChangeData }: Props) {
  const { data: lockedProvider } = useQuery<string | null>({
    queryKey: ['kb-locked-provider', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('knowledge_base_documents')
        .select('embedding_provider')
        .eq('org_id', orgId!)
        .limit(1)
      if (error) throw error
      return data && data.length > 0 ? data[0].embedding_provider : null
    },
    enabled: !!orgId,
  })

  const selectedProvider = lockedProvider ?? payload.provider ?? ''

  const { data: credentials = [] } = useQuery<DbAiAgentCredential[]>({
    queryKey: ['ai-credentials', orgId, selectedProvider],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ai_agent_credentials')
        .select('id, org_id, created_by, provider, name, vault_secret_id, created_at')
        .eq('org_id', orgId!)
        .eq('provider', selectedProvider)
        .order('name')
      if (error) throw error
      return (data ?? []) as DbAiAgentCredential[]
    },
    enabled: !!orgId && !!selectedProvider,
  })

  function patchPayload(partial: Partial<KnowledgeBaseToolPayload>) {
    onChangeData(nodeId, { payload: { ...payload, ...partial } })
  }

  function handleProviderChange(providerKey: string) {
    patchPayload({ provider: providerKey, credential_id: undefined })
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <label className="text-[11px] font-medium text-slate-500">Provedor de embeddings</label>
        {lockedProvider ? (
          <>
            <div className="text-xs px-3 py-2 rounded-lg border bg-slate-50 text-slate-600">
              {EMBEDDING_PROVIDERS.find((p) => p.key === lockedProvider)?.label ?? lockedProvider}
            </div>
            <p className="text-[10px] text-amber-600">
              Esta organização já tem documentos usando este provider. Apague-os na seção Base de Conhecimento em Configurações pra trocar.
            </p>
          </>
        ) : (
          <CustomSelect
            value={selectedProvider}
            onValueChange={handleProviderChange}
            options={EMBEDDING_PROVIDERS.map((p) => ({ value: p.key, label: p.label }))}
            placeholder="Selecionar provedor…"
            size="sm"
          />
        )}
      </div>

      {selectedProvider && (
        <div className="flex flex-col gap-2">
          <label className="text-[11px] font-medium text-slate-500">Credencial</label>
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
              Nenhuma credencial cadastrada para este provedor. Cadastre uma em um nó "Modelo de IA" primeiro, ou na seção Base de Conhecimento em Configurações.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
```

- [ ] **Step 2: Adicionar `provider` ao tipo `KnowledgeBaseToolPayload` em `types.ts`**

Localize `KnowledgeBaseToolPayload` em `src/components/features/flow-editor/types.ts` e adicione o campo `provider`:

```ts
export type KnowledgeBaseToolPayload = {
  tool_name?: string
  tool_description?: string
  provider?: string
  credential_id?: string
}
```

- [ ] **Step 3: Reescrever `KnowledgeBaseSection.tsx`**

Substitua o conteúdo completo de `src/components/features/settings/KnowledgeBaseSection.tsx`:

```tsx
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Trash, Plus, Eye, EyeSlash, Lock } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import { CustomSelect } from '@/components/ui/custom-select'

const inputCls =
  'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300'
const labelCls = 'block text-xs font-medium text-slate-600 mb-1'
const fieldCls = 'flex flex-col'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string

const EMBEDDING_PROVIDERS = [
  { key: 'openai', label: 'OpenAI' },
  { key: 'gemini', label: 'Google Gemini' },
  { key: 'groq', label: 'Groq' },
  { key: 'openrouter', label: 'OpenRouter' },
  { key: 'deepseek', label: 'DeepSeek' },
]

type KbDocument = { id: string; title: string; created_at: string; chunk_count: number }
type KbCredential = { id: string; name: string }

export function KnowledgeBaseSection() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const [showForm, setShowForm] = useState(false)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [provider, setProvider] = useState('')
  const [credentialId, setCredentialId] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  // Inline credential form state (mirrors LlmModelConfigPanel.tsx)
  const [showAddCred, setShowAddCred] = useState(false)
  const [credName, setCredName] = useState('')
  const [apiKeyVisible, setApiKeyVisible] = useState(false)
  const [savingCred, setSavingCred] = useState(false)
  const [apiKeyFieldId] = useState(() => `kb-api-key-${crypto.randomUUID()}`)

  const { data: lockedProvider } = useQuery<string | null>({
    queryKey: ['kb-locked-provider', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('knowledge_base_documents')
        .select('embedding_provider')
        .eq('org_id', org!.id)
        .limit(1)
      if (error) throw error
      return data && data.length > 0 ? data[0].embedding_provider : null
    },
    enabled: !!org?.id,
  })

  const selectedProvider = lockedProvider ?? provider

  function handleProviderChange(providerKey: string) {
    setProvider(providerKey)
    setCredentialId('')
  }

  const { data: credentials = [], refetch: refetchCredentials } = useQuery<KbCredential[]>({
    queryKey: ['ai-credentials', org?.id, selectedProvider],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ai_agent_credentials')
        .select('id, name')
        .eq('org_id', org!.id)
        .eq('provider', selectedProvider)
        .order('name')
      if (error) throw error
      return data ?? []
    },
    enabled: !!org?.id && !!selectedProvider,
  })

  async function handleSaveCredential() {
    if (!credName.trim()) {
      toast.error('Informe um nome para a credencial')
      return
    }
    const apiKeyInput = document.getElementById(apiKeyFieldId) as HTMLInputElement | null
    const apiKeyValue = apiKeyInput?.value ?? ''
    if (!apiKeyValue.trim()) {
      toast.error('Informe a chave de API')
      return
    }
    if (!org?.id) {
      toast.error('Organização não encontrada')
      return
    }
    setSavingCred(true)
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        toast.error('Sessão expirada. Faça login novamente.')
        return
      }
      const res = await fetch(`${SUPABASE_URL}/functions/v1/save-ai-credential`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: selectedProvider, name: credName.trim(), api_key: apiKeyValue }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        toast.error(body.error ?? 'Erro ao salvar credencial')
        return
      }
      const result = (await res.json()) as { id?: string }
      await refetchCredentials()
      if (result.id) setCredentialId(result.id)
      setCredName('')
      if (apiKeyInput) apiKeyInput.value = ''
      setShowAddCred(false)
      toast.success('Credencial salva com segurança no Vault')
    } catch {
      toast.error('Erro ao salvar credencial')
    } finally {
      setSavingCred(false)
    }
  }

  const { data: documents = [], isLoading } = useQuery<KbDocument[]>({
    queryKey: ['kb-documents', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('knowledge_base_documents')
        .select('id, title, created_at, knowledge_base_chunks(count)')
        .eq('org_id', org!.id)
        .order('created_at', { ascending: false })
      if (error) throw error
      const rows = (data ?? []) as unknown as Array<{
        id: string
        title: string
        created_at: string
        knowledge_base_chunks: Array<{ count: number }>
      }>
      return rows.map((d) => ({
        id: d.id,
        title: d.title,
        created_at: d.created_at,
        chunk_count: d.knowledge_base_chunks?.[0]?.count ?? 0,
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
      setCredentialId('')
      setShowForm(false)
      qc.invalidateQueries({ queryKey: ['kb-documents', org?.id] })
      qc.invalidateQueries({ queryKey: ['kb-locked-provider', org?.id] })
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
    qc.invalidateQueries({ queryKey: ['kb-locked-provider', org?.id] })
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

          <div className={fieldCls}>
            <label className={labelCls}>Provedor de embeddings</label>
            {lockedProvider ? (
              <>
                <div className="text-xs px-3 py-2 rounded-lg border bg-slate-50 text-slate-600">
                  {EMBEDDING_PROVIDERS.find((p) => p.key === lockedProvider)?.label ?? lockedProvider}
                </div>
                <p className="text-[10px] text-amber-600 mt-1">
                  Esta organização já tem documentos usando este provider. Apague todos pra trocar.
                </p>
              </>
            ) : (
              <CustomSelect
                value={selectedProvider}
                onValueChange={handleProviderChange}
                options={EMBEDDING_PROVIDERS.map((p) => ({ value: p.key, label: p.label }))}
                placeholder="Selecionar provedor…"
                size="sm"
              />
            )}
          </div>

          {selectedProvider && (
            <div className={fieldCls}>
              <label className={labelCls}>Credencial</label>
              {credentials.length > 0 ? (
                <CustomSelect
                  value={credentialId}
                  onValueChange={setCredentialId}
                  options={credentials.map((c) => ({ value: c.id, label: c.name }))}
                  placeholder="Selecionar credencial…"
                  size="sm"
                />
              ) : (
                <p className="text-xs text-slate-400 bg-slate-50 rounded-lg px-3 py-2">
                  Nenhuma credencial cadastrada para este provedor.
                </p>
              )}

              {!showAddCred && (
                <button
                  type="button"
                  onClick={() => setShowAddCred(true)}
                  className="mt-1.5 text-xs text-blue-600 hover:text-blue-800 self-start"
                >
                  + Adicionar credencial
                </button>
              )}

              {showAddCred && (
                <div className="mt-2 flex flex-col gap-2 border border-slate-200 rounded-lg p-3 bg-slate-50">
                  <div className={fieldCls}>
                    <label className={labelCls}>Nome da credencial</label>
                    <input
                      className={inputCls}
                      type="text"
                      placeholder="Ex.: Minha chave OpenAI"
                      value={credName}
                      onChange={(e) => setCredName(e.target.value)}
                    />
                  </div>
                  <div className={fieldCls}>
                    <label className={labelCls}>Chave de API</label>
                    <div className="relative">
                      <input
                        id={apiKeyFieldId}
                        className={`${inputCls} pr-10`}
                        type={apiKeyVisible ? 'text' : 'password'}
                        placeholder="sk-…"
                        autoComplete="off"
                      />
                      <button
                        type="button"
                        onClick={() => setApiKeyVisible((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        aria-label={apiKeyVisible ? 'Ocultar chave' : 'Mostrar chave'}
                      >
                        {apiKeyVisible ? <EyeSlash size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                    <p className="flex items-center gap-1 mt-1 text-[11px] text-slate-400">
                      <Lock size={11} />
                      Chave armazenada com segurança (Vault). Nunca aparece nos logs.
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleSaveCredential}
                      disabled={savingCred}
                      className="flex-1 text-xs bg-blue-600 text-white rounded-lg py-1.5 hover:bg-blue-700 disabled:opacity-50 transition-colors"
                    >
                      {savingCred ? 'Salvando…' : 'Salvar'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowAddCred(false)
                        setCredName('')
                      }}
                      className="flex-1 text-xs border border-slate-200 rounded-lg py-1.5 hover:bg-slate-100 transition-colors"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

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

Nota das mudanças em relação ao arquivo atual: `provider` (novo estado) + `lockedProvider`/`selectedProvider` substituem o `provider = 'openai'` fixo da query de credenciais; `handleProviderChange` reseta `credentialId` ao trocar; `handleSaveCredential` envia `provider: selectedProvider` em vez de `'openai'` hardcoded; `handleSave`/`handleDelete` invalidam também `['kb-locked-provider', org?.id]`, já que criar o primeiro documento ou apagar o último muda se o seletor de provedor fica travado.

- [ ] **Step 4: Rodar build+testes**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: tudo verde (mesma suíte de testes reais já existente, sem regressões).

- [ ] **Step 5: Commit**

```bash
git add src/components/features/flow-editor/KnowledgeBaseToolConfigPanel.tsx src/components/features/flow-editor/types.ts src/components/features/settings/KnowledgeBaseSection.tsx
git commit -m "feat(fluxos-plus): seletor de provedor de embeddings nos 2 paineis da Base de Conhecimento"
```

---

### Task 6: Deploy manual guiado

**Files:** nenhum (tarefa operacional).

- [ ] **Step 1: Migration**

Copiar `supabase/migrations/258_knowledge_base_multi_provider.sql` pro servidor via SFTP, rodar via `docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres < arquivo.sql`, confirmar sem erros. Rodar `\d public.knowledge_base_chunks` (confirmar `embedding` sem dimensão fixa) e `\d public.knowledge_base_documents` (confirmar `embedding_provider`/`embedding_dimension`).

- [ ] **Step 2: Deploy do módulo compartilhado + Edge Functions**

Copiar `_shared/embeddings.ts` e os arquivos atualizados de `knowledge-base-ingest`/`flow-processor` pro servidor via SFTP (mesmo caminho relativo de `_shared/` já usado pelo MCP), reiniciar o container `functions`, confirmar `running`, grep nos logs por erros de import (`embeddings`, `knowledge-base-ingest`, `flow-processor`).

- [ ] **Step 3: Smoke test de boot**

`curl -s -i -X POST https://supabase.vnone.com.br/functions/v1/knowledge-base-ingest` (sem JWT) — esperado `401 Unauthorized` estruturado. Mesmo teste pro `flow-processor`.

- [ ] **Step 4: Deploy do frontend**

`git push origin main`, "Implantar" no `dizpara-front` do Easypanel, confirmar `Success` no log e `https://dizpara.com/` respondendo 200.

- [ ] **Step 5: Teste manual funcional**

Cadastrar uma credencial de um provider diferente de OpenAI (ex.: Gemini), tentar cadastrar um documento na Base de Conhecimento com essa credencial numa org que já tem documentos OpenAI — confirmar que é bloqueado com a mensagem certa. Numa org nova (sem documentos), cadastrar um documento com Gemini, confirmar que a ingestão funciona e a busca via Agente de IA retorna resultados corretos.

- [ ] **Step 6: Atualizar o ledger**

Registrar em `.superpowers/sdd/progress.md` a conclusão do suporte a múltiplos providers na Base de Conhecimento.
