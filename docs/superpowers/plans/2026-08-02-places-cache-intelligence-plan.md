# Cache Inteligente Cross-Org da Places API + Estatísticas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduzir chamadas pagas à Google Places API (New) ampliando o cache cross-org já existente (`lead_search_cache`) com um pipeline de match em cascata (exato → trigram → embedding semântico), e dar visibilidade real de custo/economia numa nova seção do painel `/admin/sistema`.

**Architecture:** `getPlacesWithCache()` em `supabase/functions/collect-leads/index.ts` ganha 2 passos novos entre o hash exato (já existe) e a chamada real ao Google: uma checagem de similaridade de texto via `pg_trgm` (grátis, dentro do banco) e, se essa falhar, uma checagem de similaridade semântica via embedding OpenAI + `pgvector` (a extensão já usada pela Base de Conhecimento). Toda busca — hit ou miss, em qualquer camada — grava 1 linha numa tabela nova (`places_api_usage_log`), consumida por uma RPC `admin_*` (mesmo padrão das outras RPCs do painel) e por um componente novo no `/admin/sistema`, ao vivo via Realtime.

**Tech Stack:** Postgres (`pg_trgm`, `pgvector`/HNSW), Deno Edge Functions, OpenAI `text-embedding-3-small` (via helper já existente `_shared/embeddings.ts`), React + TanStack Query + Supabase Realtime.

---

## Mapa de arquivos

- **Criar:** `supabase/migrations/433_places_cache_intelligence.sql` — extensão `pg_trgm`, coluna de embedding + índices em `lead_search_cache`, tabela `places_api_usage_log`, 3 funções SQL novas (`find_similar_search_cache`, `find_semantic_search_cache`, `admin_places_api_usage`).
- **Criar:** `supabase/functions/_shared/places-cache-matching.ts` — constantes (limiares, custo, TTL) e funções puras de decisão, testáveis sem I/O.
- **Criar:** `supabase/functions/_shared/places-cache-matching.test.ts` — testes das funções puras acima.
- **Modificar:** `supabase/functions/collect-leads/index.ts` — estende `getPlacesWithCache()` com o pipeline de 4 passos; remove a constante local `CACHE_TTL_DAYS` duplicada (passa a vir do módulo compartilhado).
- **Criar:** `src/components/features/admin/PlacesApiUsagePanel.tsx` — nova seção do painel.
- **Modificar:** `src/pages/admin/AdminSystem.tsx` — adiciona a seção nova.

---

### Task 1: Migration — schema e funções SQL

**Files:**
- Create: `supabase/migrations/433_places_cache_intelligence.sql`

- [ ] **Step 1: Escrever a migration completa**

```sql
-- Migration 433: cache inteligente cross-org da Places API (match por
-- trigram + embedding semantico) + log de uso pra visibilidade de custo
-- no painel /admin/sistema. Ver docs/superpowers/specs/2026-08-02-places-
-- cache-intelligence-design.md.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS vector;

-- ── lead_search_cache: coluna de embedding + indices ─────────────────────
ALTER TABLE public.lead_search_cache
  ADD COLUMN IF NOT EXISTS niche_embedding vector(1536);

CREATE INDEX IF NOT EXISTS idx_lead_search_cache_trgm_query
  ON public.lead_search_cache USING gin (query_text gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_lead_search_cache_trgm_location
  ON public.lead_search_cache USING gin (location_text gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_lead_search_cache_embedding_hnsw
  ON public.lead_search_cache USING hnsw (niche_embedding vector_cosine_ops)
  WHERE niche_embedding IS NOT NULL;

-- ── find_similar_search_cache(): match por trigram (texto parecido) ─────
-- Chamada só pelo service_role (Edge Function collect-leads, que já tem
-- acesso total à tabela via service role — esta função só encapsula a
-- expressão de similarity(), que o PostgREST não expõe via query builder).
CREATE OR REPLACE FUNCTION public.find_similar_search_cache(
  p_query_text text,
  p_location_text text,
  p_query_threshold real DEFAULT 0.5,
  p_location_threshold real DEFAULT 0.6,
  p_ttl_days int DEFAULT 30
)
RETURNS TABLE (place_data jsonb, similarity_score real)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT
    c.place_data,
    similarity(c.query_text, p_query_text) AS similarity_score
  FROM public.lead_search_cache c
  WHERE c.searched_at > now() - (p_ttl_days || ' days')::interval
    AND jsonb_array_length(c.place_data) > 0
    AND similarity(c.query_text, p_query_text) >= p_query_threshold
    AND similarity(COALESCE(c.location_text, ''), COALESCE(p_location_text, '')) >= p_location_threshold
  ORDER BY similarity(c.query_text, p_query_text) DESC
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.find_similar_search_cache(text, text, real, real, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_similar_search_cache(text, text, real, real, int) TO service_role;

-- ── find_semantic_search_cache(): match por embedding (sinonimos) ───────
CREATE OR REPLACE FUNCTION public.find_semantic_search_cache(
  p_embedding vector(1536),
  p_location_text text,
  p_similarity_threshold real DEFAULT 0.90,
  p_location_threshold real DEFAULT 0.6,
  p_ttl_days int DEFAULT 30
)
RETURNS TABLE (place_data jsonb, similarity_score real)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT
    c.place_data,
    (1 - (c.niche_embedding <=> p_embedding))::real AS similarity_score
  FROM public.lead_search_cache c
  WHERE c.niche_embedding IS NOT NULL
    AND c.searched_at > now() - (p_ttl_days || ' days')::interval
    AND jsonb_array_length(c.place_data) > 0
    AND similarity(COALESCE(c.location_text, ''), COALESCE(p_location_text, '')) >= p_location_threshold
    AND (1 - (c.niche_embedding <=> p_embedding)) >= p_similarity_threshold
  ORDER BY c.niche_embedding <=> p_embedding ASC
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.find_semantic_search_cache(vector, text, real, real, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_semantic_search_cache(vector, text, real, real, int) TO service_role;

-- ── places_api_usage_log ─────────────────────────────────────────────────
CREATE TABLE public.places_api_usage_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  query_text text NOT NULL,
  location_text text,
  match_type text NOT NULL CHECK (match_type IN ('exact', 'trigram', 'embedding', 'miss')),
  similarity_score real,
  cost_usd numeric(10,5) NOT NULL DEFAULT 0.04,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_places_api_usage_log_created ON public.places_api_usage_log (created_at DESC);
CREATE INDEX idx_places_api_usage_log_org ON public.places_api_usage_log (org_id, created_at DESC);

ALTER TABLE public.places_api_usage_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admins_read_places_usage" ON public.places_api_usage_log
  FOR SELECT USING (is_platform_admin());

REVOKE ALL ON public.places_api_usage_log FROM anon, authenticated;
GRANT SELECT ON public.places_api_usage_log TO authenticated; -- gated by RLS acima
GRANT INSERT ON public.places_api_usage_log TO service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.places_api_usage_log;

-- ── admin_places_api_usage() ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_places_api_usage(p_days int DEFAULT 30)
RETURNS TABLE (
  total_searches bigint,
  real_calls bigint,
  cache_hits_exact bigint,
  cache_hits_trigram bigint,
  cache_hits_embedding bigint,
  total_cost_usd numeric,
  total_saved_usd numeric,
  per_org jsonb,
  daily_trend jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE l.match_type = 'miss'),
    COUNT(*) FILTER (WHERE l.match_type = 'exact'),
    COUNT(*) FILTER (WHERE l.match_type = 'trigram'),
    COUNT(*) FILTER (WHERE l.match_type = 'embedding'),
    COALESCE(SUM(l.cost_usd) FILTER (WHERE l.match_type = 'miss'), 0),
    COALESCE(SUM(l.cost_usd) FILTER (WHERE l.match_type != 'miss'), 0),
    (
      SELECT jsonb_agg(jsonb_build_object(
        'org_id', o.org_id,
        'org_name', o.org_name,
        'searches', o.searches,
        'real_calls', o.real_calls,
        'cache_hits', o.cache_hits,
        'cost_usd', o.cost_usd,
        'saved_usd', o.saved_usd
      ) ORDER BY o.searches DESC)
      FROM (
        SELECT
          org.id AS org_id,
          org.name AS org_name,
          COUNT(sub.id) AS searches,
          COUNT(sub.id) FILTER (WHERE sub.match_type = 'miss') AS real_calls,
          COUNT(sub.id) FILTER (WHERE sub.match_type != 'miss') AS cache_hits,
          COALESCE(SUM(sub.cost_usd) FILTER (WHERE sub.match_type = 'miss'), 0) AS cost_usd,
          COALESCE(SUM(sub.cost_usd) FILTER (WHERE sub.match_type != 'miss'), 0) AS saved_usd
        FROM public.places_api_usage_log sub
        JOIN public.organizations org ON org.id = sub.org_id
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY org.id, org.name
      ) o
    ) AS per_org,
    (
      SELECT jsonb_agg(jsonb_build_object(
        'date', d.date,
        'real_calls', d.real_calls,
        'cache_hits', d.cache_hits
      ) ORDER BY d.date)
      FROM (
        SELECT
          DATE(sub.created_at) AS date,
          COUNT(*) FILTER (WHERE sub.match_type = 'miss') AS real_calls,
          COUNT(*) FILTER (WHERE sub.match_type != 'miss') AS cache_hits
        FROM public.places_api_usage_log sub
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY DATE(sub.created_at)
      ) d
    ) AS daily_trend
  FROM public.places_api_usage_log l
  WHERE l.created_at > now() - (p_days || ' days')::interval;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_places_api_usage(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_places_api_usage(int) TO authenticated;
```

- [ ] **Step 2: Dry-run contra produção (SSH, mesmo runbook de sempre)**

```bash
(echo "BEGIN;"; cat 433_places_cache_intelligence.sql; echo "ROLLBACK;") | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
```
Esperado: todas as instruções retornam `CREATE EXTENSION`/`ALTER TABLE`/`CREATE INDEX`/`CREATE FUNCTION`/`CREATE POLICY`/`REVOKE`/`GRANT`/`ALTER PUBLICATION`, terminando em `ROLLBACK`, sem nenhuma linha `ERROR`.

- [ ] **Step 3: Aplicar de verdade (sem BEGIN/ROLLBACK)**

```bash
cat 433_places_cache_intelligence.sql | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
```

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/433_places_cache_intelligence.sql
git commit -m "feat: schema do cache inteligente da Places API (trigram + embedding)"
```

---

### Task 2: Módulo compartilhado de constantes e decisão (testável, sem I/O)

**Files:**
- Create: `supabase/functions/_shared/places-cache-matching.ts`
- Test: `supabase/functions/_shared/places-cache-matching.test.ts`

- [ ] **Step 1: Escrever o módulo**

```typescript
// Constantes e funcoes puras do pipeline de match em cascata da Places API
// (exato -> trigram -> embedding semantico). Ver
// docs/superpowers/specs/2026-08-02-places-cache-intelligence-design.md.
//
// Ajustar os limiares aqui se os dados reais de admin_places_api_usage()
// mostrarem que estao rejeitando matches bons ou aceitando ruins.

export type MatchType = 'exact' | 'trigram' | 'embedding' | 'miss'

// Similaridade minima de trigram (0-1, funcao similarity() do pg_trgm) pra
// aceitar duas strings de nicho como a mesma busca. Pega erro de digitacao
// e singular/plural (ex: "academia"/"academias").
export const TRIGRAM_QUERY_THRESHOLD = 0.5

// Similaridade minima de trigram pra aceitar duas strings de localizacao
// como a mesma cidade (ex: "Recife"/"Recife, PE"). Mais estrito que o do
// nicho porque cidades erradas nunca devem casar.
export const TRIGRAM_LOCATION_THRESHOLD = 0.6

// Similaridade de cosseno minima (0-1) pra aceitar um match semantico via
// embedding. ALTO de proposito: o risco de um limiar permissivo aqui e
// entregar leads de um nicho ERRADO pra uma org, silenciosamente. Melhor
// perder uma economia ocasional do que arriscar isso.
export const EMBEDDING_SIMILARITY_THRESHOLD = 0.90

// Idade maxima (dias) de uma entrada de cache pra ainda ser considerada
// valida, em qualquer uma das 3 camadas de match.
export const CACHE_TTL_DAYS = 30

// Custo de 1 chamada Text Search (Places API New), tier Enterprise +
// Atmosphere (telefone + nota/avaliacoes): US$40/1.000 chamadas =
// US$0,04/chamada. Ver instrucoes/google-places-api.md. Usado tanto pra
// registrar gasto real quanto economia evitada em places_api_usage_log.
export const PLACES_TEXT_SEARCH_COST_USD = 0.04

/**
 * Decide se uma pontuacao de similaridade semantica e alta o suficiente
 * pra confiar no match sem risco de entregar nicho errado. Pura, sem I/O.
 */
export function isEmbeddingMatchAcceptable(similarityScore: number): boolean {
  return similarityScore >= EMBEDDING_SIMILARITY_THRESHOLD
}
```

- [ ] **Step 2: Escrever os testes**

Antes de escrever, rodar `grep -n "deno.land/std" supabase/functions/_shared/log-error.test.ts` (ou outro `.test.ts` do repo) pra confirmar a versão do std já usada no projeto, e usar a MESMA versão abaixo (não introduzir uma segunda versão no lockfile).

```typescript
import { assertEquals } from 'https://deno.land/std@0.208.0/assert/mod.ts' // ajustar versao conforme o grep acima
import { isEmbeddingMatchAcceptable, EMBEDDING_SIMILARITY_THRESHOLD } from './places-cache-matching.ts'

Deno.test('isEmbeddingMatchAcceptable - aceita score acima do limiar', () => {
  assertEquals(isEmbeddingMatchAcceptable(0.95), true)
})

Deno.test('isEmbeddingMatchAcceptable - rejeita score abaixo do limiar', () => {
  assertEquals(isEmbeddingMatchAcceptable(0.70), false)
})

Deno.test('isEmbeddingMatchAcceptable - rejeita score logo abaixo do limiar exato', () => {
  assertEquals(isEmbeddingMatchAcceptable(EMBEDDING_SIMILARITY_THRESHOLD - 0.001), false)
})

Deno.test('isEmbeddingMatchAcceptable - aceita score igual ao limiar', () => {
  assertEquals(isEmbeddingMatchAcceptable(EMBEDDING_SIMILARITY_THRESHOLD), true)
})
```

- [ ] **Step 3: Rodar os testes**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/_shared/places-cache-matching.test.ts
```
Esperado: `ok | 4 passed | 0 failed`.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/_shared/places-cache-matching.ts supabase/functions/_shared/places-cache-matching.test.ts
git commit -m "feat: constantes e logica de decisao do match fuzzy da Places API"
```

---

### Task 3: Estender `getPlacesWithCache()` com o pipeline de 4 passos

**Files:**
- Modify: `supabase/functions/collect-leads/index.ts:11` (remove `CACHE_TTL_DAYS` local duplicado)
- Modify: `supabase/functions/collect-leads/index.ts:1-4` (imports)
- Modify: `supabase/functions/collect-leads/index.ts:321-379` (`getPlacesWithCache`)

- [ ] **Step 1: Atualizar os imports e remover a constante duplicada**

Substituir (linhas 1-14):
```typescript
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import { resolvePhotoUrl } from '../_shared/place-photo.ts'
import { logError } from '../_shared/log-error.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const CACHE_TTL_DAYS = 30
const SUPABASE_URL_ENV = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
```

Por:
```typescript
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import { resolvePhotoUrl } from '../_shared/place-photo.ts'
import { logError } from '../_shared/log-error.ts'
import { embedTexts } from '../_shared/embeddings.ts'
import {
  CACHE_TTL_DAYS,
  TRIGRAM_QUERY_THRESHOLD,
  TRIGRAM_LOCATION_THRESHOLD,
  EMBEDDING_SIMILARITY_THRESHOLD,
  PLACES_TEXT_SEARCH_COST_USD,
  isEmbeddingMatchAcceptable,
  type MatchType,
} from '../_shared/places-cache-matching.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL_ENV = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY') ?? ''
```

- [ ] **Step 2: Rodar `deno check` pra confirmar baseline antes de editar a função**

```bash
deno check --config supabase/functions/deno.json supabase/functions/collect-leads/index.ts
```
Anote o número de erros (esperado: 0, mesmo baseline de antes — só os imports mudaram, nada usa as novas funções ainda).

- [ ] **Step 3: Adicionar a função de log de uso (antes de `getPlacesWithCache`, logo após `sha256hex`)**

```typescript
// Grava 1 linha por busca (hit ou miss, em qualquer camada) em
// places_api_usage_log, pra alimentar admin_places_api_usage() no painel
// /admin/sistema. NUNCA deve impedir a busca de completar — qualquer falha
// aqui é só um warning no console, a resposta ao usuário segue normal.
async function logPlacesApiUsage(
  // deno-lint-ignore no-explicit-any
  svcClient: any,
  orgId: string,
  queryText: string,
  locationText: string | undefined,
  matchType: MatchType,
  similarityScore: number | null,
): Promise<void> {
  try {
    const { error } = await svcClient.from('places_api_usage_log').insert({
      org_id: orgId,
      query_text: queryText,
      location_text: locationText ?? null,
      match_type: matchType,
      similarity_score: similarityScore,
      cost_usd: PLACES_TEXT_SEARCH_COST_USD,
    })
    if (error) console.warn('[collect-leads] usage log write error:', error.message)
  } catch (e) {
    console.warn('[collect-leads] usage log write exception:', e instanceof Error ? e.message : String(e))
  }
}
```

- [ ] **Step 4: Substituir `getPlacesWithCache` inteira**

Localizar a função atual (linhas ~321-379, entre `async function getPlacesWithCache(` e o `}` que fecha antes do comentário `// ── Lead scoring`, se houver, ou a próxima função) e substituir por:

```typescript
async function getPlacesWithCache(
  searchQuery: string,
  queryText: string,
  locationText: string | undefined,
  orgId: string,
  // deno-lint-ignore no-explicit-any
  svcClient: any,
  mapsKey: string,
): Promise<PlaceLookupResult> {
  const hash = await sha256hex(`${queryText.toLowerCase().trim()}|${(locationText ?? '').toLowerCase().trim()}`)

  // Fase 14 da auditoria (achado 14.2, decisão do usuário): cache GLOBAL
  // entre orgs — o resultado da Text Search é dado público do Google, então
  // duas orgs buscando a mesma query+localização compartilham o cache em vez
  // de cada uma pagar a própria chamada. Migration 398 trocou o UNIQUE de
  // (org_id, query_hash) pra (query_hash) e travou a tabela pra
  // service_role-only — sem filtro de org_id aqui de propósito.
  //
  // 1/4 — Match exato.
  const { data: cached, error: cacheReadErr } = await svcClient
    .from('lead_search_cache')
    .select('place_data, searched_at')
    .eq('query_hash', hash)
    .maybeSingle()

  if (cacheReadErr) console.warn('[collect-leads] cache read error:', cacheReadErr.message)

  if (cached?.place_data?.length > 0) {
    const ageDays = (Date.now() - new Date(cached.searched_at).getTime()) / 86_400_000
    if (ageDays < CACHE_TTL_DAYS) {
      await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'exact', null)
      return { places: cached.place_data as PlaceFull[], fromCache: true, apiCalled: false }
    }
  }

  // 2/4 — Match por trigram (texto parecido: erro de digitação, plural,
  // "Recife" vs "Recife, PE"). Roda inteiramente no banco, grátis. Qualquer
  // falha aqui é tratada como miss — nunca impede a busca de completar.
  try {
    const { data: trgmMatch, error: trgmErr } = await svcClient.rpc('find_similar_search_cache', {
      p_query_text: queryText,
      p_location_text: locationText ?? '',
      p_query_threshold: TRIGRAM_QUERY_THRESHOLD,
      p_location_threshold: TRIGRAM_LOCATION_THRESHOLD,
      p_ttl_days: CACHE_TTL_DAYS,
    })
    if (trgmErr) throw trgmErr
    const trgmRow = Array.isArray(trgmMatch) ? trgmMatch[0] : trgmMatch
    if (trgmRow?.place_data?.length > 0) {
      await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'trigram', trgmRow.similarity_score)
      return { places: trgmRow.place_data as PlaceFull[], fromCache: true, apiCalled: false }
    }
  } catch (e) {
    await logError(svcClient, { functionName: 'collect-leads', error: e, orgId, context: { stage: 'trigram-match' } })
  }

  // 3/4 — Match semântico (sinônimo de nicho, ex: "dentista" ~ "clínica
  // odontológica") via embedding OpenAI + pgvector. Só aceita acima de um
  // limiar alto (EMBEDDING_SIMILARITY_THRESHOLD) — nunca arrisca entregar
  // nicho errado silenciosamente. Qualquer falha (chave ausente, rede,
  // rate limit do provider) é tratada como miss.
  if (OPENAI_API_KEY) {
    try {
      const [embedding] = await embedTexts('openai', OPENAI_API_KEY, [queryText])
      const { data: semMatch, error: semErr } = await svcClient.rpc('find_semantic_search_cache', {
        p_embedding: embedding,
        p_location_text: locationText ?? '',
        p_similarity_threshold: EMBEDDING_SIMILARITY_THRESHOLD,
        p_location_threshold: TRIGRAM_LOCATION_THRESHOLD,
        p_ttl_days: CACHE_TTL_DAYS,
      })
      if (semErr) throw semErr
      const semRow = Array.isArray(semMatch) ? semMatch[0] : semMatch
      if (semRow?.place_data?.length > 0 && isEmbeddingMatchAcceptable(semRow.similarity_score)) {
        await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'embedding', semRow.similarity_score)
        return { places: semRow.place_data as PlaceFull[], fromCache: true, apiCalled: false }
      }
    } catch (e) {
      await logError(svcClient, { functionName: 'collect-leads', error: e, orgId, context: { stage: 'embedding-match' } })
    }
  }

  // 4/4 — Chamada real (comportamento atual, inalterado).
  const places = await textSearch(searchQuery, mapsKey)

  if (places.length > 0) {
    // Fase 14 da auditoria (achado 14.A): guarda o objeto JÁ COMPLETO (a
    // Places API New devolve telefone/site/foto/endereço numa chamada só —
    // ver textSearch()). Antes só guardava um subconjunto (nome/endereço/
    // rating/tipos) porque telefone/site vinham de uma chamada de Details
    // SEPARADA, feita depois, por lead — cachear tudo aqui garante que um
    // HIT de cache também tenha telefone/site/foto, sem precisar de nenhuma
    // segunda chamada.
    const placeData: PlaceFull[] = places.map(p => ({
      place_id: p.place_id, name: p.name,
      formatted_address: p.formatted_address, rating: p.rating, types: p.types,
      user_ratings_total: p.user_ratings_total, business_status: p.business_status,
      formatted_phone_number: p.formatted_phone_number,
      international_phone_number: p.international_phone_number,
      website: p.website, photo_reference: p.photo_reference,
      city: p.city, state: p.state,
    }))

    // Calcula o embedding do nicho pra alimentar matches semânticos
    // futuros (inclusive de outras orgs). Falha aqui não impede o cache
    // exato de ser salvo — só fica sem embedding (próxima busca com texto
    // diferente não vai achar via camada 3, mas o hash exato continua
    // funcionando normalmente).
    let embeddingVector: number[] | null = null
    if (OPENAI_API_KEY) {
      try {
        const [emb] = await embedTexts('openai', OPENAI_API_KEY, [queryText])
        embeddingVector = emb
      } catch (e) {
        await logError(svcClient, { functionName: 'collect-leads', error: e, orgId, context: { stage: 'embedding-store' } })
      }
    }

    const { error: cacheWriteErr } = await svcClient.from('lead_search_cache').upsert(
      {
        org_id: orgId, query_hash: hash, query_text: queryText, location_text: locationText ?? null,
        place_data: placeData, searched_at: new Date().toISOString(), niche_embedding: embeddingVector,
      },
      { onConflict: 'query_hash' },
    )
    if (cacheWriteErr) console.warn('[collect-leads] cache write error:', cacheWriteErr.message)
  }

  await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'miss', null)
  return { places, fromCache: false, apiCalled: true }
}
```

- [ ] **Step 5: `deno check` de novo — não pode ter erro novo vs. o baseline do Step 2**

```bash
deno check --config supabase/functions/deno.json supabase/functions/collect-leads/index.ts
```

- [ ] **Step 6: `deno test` do arquivo inteiro (não deve quebrar nada existente)**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env supabase/functions/
```
Esperado: todos os testes que já passavam continuam passando (baseline de 360 + os 4 novos de `places-cache-matching.test.ts` = 364).

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/collect-leads/index.ts
git commit -m "feat: pipeline de match trigram+embedding em getPlacesWithCache"
```

---

### Task 4: Painel `/admin/sistema` — seção "Uso da Places API"

**Files:**
- Create: `src/components/features/admin/PlacesApiUsagePanel.tsx`
- Modify: `src/pages/admin/AdminSystem.tsx`

- [ ] **Step 1: Consultar a skill `dataviz` antes de estilizar o gráfico de tendência** (mesma exigência já seguida nas seções anteriores do painel — chamar a skill e seguir a orientação recebida sobre cor/proporção/rótulo antes de escrever o JSX do gráfico).

- [ ] **Step 2: Criar o componente**

```tsx
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { CircleNotch, Warning, MagnifyingGlass } from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'

// Contrato exato de admin_places_api_usage() (migration 433) — snake_case
// ponta a ponta, sem renomear campos aqui.
interface OrgUsageRow {
  org_id: string
  org_name: string
  searches: number
  real_calls: number
  cache_hits: number
  cost_usd: number
  saved_usd: number
}
interface DailyTrendRow {
  date: string
  real_calls: number
  cache_hits: number
}
interface PlacesApiUsage {
  total_searches: number
  real_calls: number
  cache_hits_exact: number
  cache_hits_trigram: number
  cache_hits_embedding: number
  total_cost_usd: number
  total_saved_usd: number
  per_org: OrgUsageRow[] | null
  daily_trend: DailyTrendRow[] | null
}

const REFETCH_INTERVAL_MS = 30_000
const USD_TO_BRL = 5.75 // ver Acessos/Custos/Custos - DizPARA

function formatBRL(usd: number): string {
  return (usd * USD_TO_BRL).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

export function PlacesApiUsagePanel() {
  const queryClient = useQueryClient()

  const { data, isLoading, isError } = useQuery<PlacesApiUsage>({
    queryKey: ['admin-places-api-usage'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_places_api_usage' as never, { p_days: 30 })
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return row as PlacesApiUsage
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  // Ao vivo: qualquer busca nova (hit ou miss) grava em places_api_usage_log —
  // invalida a query pra refletir sem esperar o próximo poll de 30s.
  useEffect(() => {
    const channel = supabase
      .channel('admin-places-api-usage')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'places_api_usage_log' }, () => {
        queryClient.invalidateQueries({ queryKey: ['admin-places-api-usage'] })
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [queryClient])

  if (isLoading) {
    return (
      <div className="py-10 flex justify-center">
        <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
      </div>
    )
  }

  if (isError || !data) {
    return (
      <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={20} className="text-amber-500" />
        Não foi possível carregar o uso da Places API.
      </div>
    )
  }

  const cacheHitsTotal = data.cache_hits_exact + data.cache_hits_trigram + data.cache_hits_embedding
  const maxDailyCalls = Math.max(1, ...(data.daily_trend ?? []).map(d => d.real_calls + d.cache_hits))

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Chamadas reais (30d)</p>
          <p className="text-xl font-bold tabular-nums">{data.real_calls}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Economizadas por cache</p>
          <p className="text-xl font-bold tabular-nums text-green-600">{cacheHitsTotal}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Custo estimado</p>
          <p className="text-xl font-bold tabular-nums">{formatBRL(data.total_cost_usd)}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Economia estimada</p>
          <p className="text-xl font-bold tabular-nums text-green-600">{formatBRL(data.total_saved_usd)}</p>
        </div>
      </div>

      <div className="flex items-center gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1"><MagnifyingGlass size={12} /> Exato: {data.cache_hits_exact}</span>
        <span>Trigram: {data.cache_hits_trigram}</span>
        <span>Semântico: {data.cache_hits_embedding}</span>
      </div>

      {data.daily_trend && data.daily_trend.length > 0 && (
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground mb-2">Tendência diária (últimos 30 dias)</p>
          <div className="flex items-end gap-1 h-24">
            {data.daily_trend.map(d => (
              <div key={d.date} className="flex-1 flex flex-col justify-end gap-0.5" title={`${d.date}: ${d.real_calls} reais, ${d.cache_hits} cache`}>
                <div
                  className="bg-amber-400 dark:bg-amber-500 rounded-t-sm"
                  style={{ height: `${(d.real_calls / maxDailyCalls) * 100}%` }}
                />
                <div
                  className="bg-green-400 dark:bg-green-500 rounded-t-sm"
                  style={{ height: `${(d.cache_hits / maxDailyCalls) * 100}%` }}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {data.per_org && data.per_org.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="py-1.5 pr-2">Organização</th>
                <th className="py-1.5 pr-2 text-right">Buscas</th>
                <th className="py-1.5 pr-2 text-right">Reais</th>
                <th className="py-1.5 pr-2 text-right">Cache</th>
                <th className="py-1.5 text-right">Economia</th>
              </tr>
            </thead>
            <tbody>
              {data.per_org.map(o => (
                <tr key={o.org_id} className="border-b border-border/50">
                  <td className="py-1.5 pr-2 truncate max-w-[160px]">{o.org_name}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{o.searches}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{o.real_calls}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums text-green-600">{o.cache_hits}</td>
                  <td className="py-1.5 text-right tabular-nums text-green-600">{formatBRL(o.saved_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
```

- [ ] **Step 3: Adicionar a seção em `AdminSystem.tsx`**

Adicionar o import (junto dos outros de `@/components/features/admin/`):
```tsx
import { PlacesApiUsagePanel } from '@/components/features/admin/PlacesApiUsagePanel'
```

Adicionar `MagnifyingGlass` na lista de imports de ícones de `@phosphor-icons/react` já existente no topo do arquivo (linha 3).

Adicionar a seção logo após a de "Erros (ao vivo)" (depois do `</SectionCard>` que fecha essa seção):
```tsx
      <SectionCard icon={<MagnifyingGlass size={16} className="text-amber-500" />} title="Uso da Places API">
        <PlacesApiUsagePanel />
      </SectionCard>
```

- [ ] **Step 4: `pnpm lint` e `pnpm build`**

```bash
pnpm lint
pnpm build
```
Esperado: 0 erros novos em ambos (warnings pré-existentes, se houver, não relacionados aos arquivos tocados).

- [ ] **Step 5: Commit**

```bash
git add src/components/features/admin/PlacesApiUsagePanel.tsx src/pages/admin/AdminSystem.tsx
git commit -m "feat: secao 'Uso da Places API' no painel /admin/sistema"
```

---

### Task 5: Verificação ao vivo em produção (a mais importante — cobre o pedido explícito do usuário)

Esta task só começa depois que as Tasks 1-4 estiverem commitadas. Nenhuma delas foi deployada ainda neste ponto — o deploy acontece dentro desta task, na ordem certa (migration → Edge Function → frontend), com verificação real entre cada passo.

**Files:** nenhum arquivo novo — só comandos de deploy e verificação via SSH/psql/curl/navegador, seguindo `instrucoes/deploy-backend-vps.md`.

- [ ] **Step 1: Deploy da migration 433** (dry-run com `BEGIN`/`ROLLBACK` já feito na Task 1 — aqui é só reaplicar o apply real se ainda não foi feito, ou confirmar que já está aplicada).

- [ ] **Step 2: Deploy da Edge Function `collect-leads` e dos 2 arquivos novos em `_shared/`** — subir os 3 arquivos (`collect-leads/index.ts`, `_shared/places-cache-matching.ts`, e confirmar que `_shared/embeddings.ts` já está no servidor, já que é reaproveitado sem alteração) via SFTP, reiniciar só o container `functions` (`docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions`), confirmar `docker inspect dizpara_supabase-functions-1 --format "{{.State.Status}}"` = `running`.

- [ ] **Step 3: Boot-health check** — `curl -s -o /dev/null -w "%{http_code}\n" -X POST https://api.dizpara.com/functions/v1/collect-leads -H "Content-Type: application/json" -d "{}"` deve voltar 401 (não autorizado), nunca 500.

- [ ] **Step 4: Teste positivo — match exato (regressão)** — via psql, confirmar que uma entrada já existente em `lead_search_cache` (ou uma inserida manualmente com `query_text='zzz-teste-exato'`) continua sendo encontrada pela query de hash exato sem regressão. Limpar a linha de teste depois.

- [ ] **Step 5: Teste positivo — trigram** — inserir manualmente (via psql, como service role simulado) uma linha sintética em `lead_search_cache` com `query_text='academias', location_text='Recife'` (`place_data` com pelo menos 1 item fake pra passar o `jsonb_array_length > 0`). Chamar `find_similar_search_cache('academia', 'Recife')` (singular) diretamente via psql e confirmar que retorna a linha (similarity_score >= 0.5). Limpar a linha depois.

- [ ] **Step 6: Teste positivo — embedding semântico** — inserir uma linha sintética com `query_text='dentista', location_text='Recife'` e um `niche_embedding` calculado de verdade (chamar a Edge Function/endpoint OpenAI diretamente ou rodar um script local que chama `embedTexts` pra gerar o vetor real do texto "dentista"). Calcular o embedding de `'clínica odontológica'` da mesma forma e chamar `find_semantic_search_cache(<embedding de clínica odontológica>, 'Recife')` via psql — confirmar que a similaridade retornada é >= 0.90 e a linha é encontrada. Limpar depois.

- [ ] **Step 7: Teste NEGATIVO — o mais crítico** — com a mesma linha sintética de "dentista" ainda no ar (ou recriada), calcular o embedding de um nicho genuinamente diferente (ex: `'academia de ginástica'` ou `'restaurante japonês'`) e chamar `find_semantic_search_cache` com esse embedding — **confirmar que NÃO retorna nenhuma linha** (similaridade abaixo de 0.90). Se retornar, o limiar está errado e precisa subir antes de continuar — não prosseguir pro deploy do frontend até este teste passar limpo.

- [ ] **Step 8: Teste end-to-end real** — usando o navegador (login como o admin de teste), abrir "Buscar Leads", fazer uma busca real com um nicho/cidade não usado antes (ex: "clínica veterinária" em uma cidade pequena não testada), confirmar que retorna resultados normalmente (chamada real, `match_type='miss'`). Repetir a MESMA busca (deve bater no hash exato agora). Confirmar via psql que `places_api_usage_log` tem 2 linhas pra essa query: uma `miss`, uma `exact`.

- [ ] **Step 9: Deploy do frontend** — build local (`pnpm build`) já validado na Task 4, push pro GitHub (`git push origin main`), disparar o deploy do serviço `dizpara-front` no Easypanel (deploymentUrl via API, mesmo padrão já usado nesta sessão), aguardar o novo container ficar `healthy`.

- [ ] **Step 10: Confirmação visual no navegador** — abrir `/admin/sistema`, confirmar que a seção "Uso da Places API" aparece com os números reais das buscas de teste do Step 8 (pelo menos 1 chamada real e mostrada). Gerar mais uma busca sintética com a página aberta (sem recarregar) e confirmar que os números atualizam sozinhos via Realtime — mesmo teste de "aparece sem F5" já feito com sucesso pras outras seções do painel nesta sessão.

- [ ] **Step 11: Limpeza final** — apagar todas as linhas sintéticas de teste inseridas nos Steps 4-8 (`lead_search_cache` e `places_api_usage_log`) que não representem buscas reais de usuário, pra não poluir as estatísticas nem o cache com dados fake.

- [ ] **Step 12: Atualizar a memória do projeto** com o resumo desta feature (o que foi encontrado — cache cross-org já existia — e o que foi construído, mesmo padrão das outras entradas de memória desta sessão).
