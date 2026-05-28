# Blog Auto-Generation — Geração Semanal com Tendências em Alta

**Data:** 2026-05-28 | **Status:** Implementado

---

## Objetivo

Gerar automaticamente um artigo novo por semana para o blog do DizPara, baseado em tendências reais do mercado B2B brasileiro, sem nenhuma ação manual.

---

## Arquitetura

### Edge Function: `generate-blog-post`

**Localização:** `supabase/functions/generate-blog-post/index.ts`

**Fluxo:**
1. Busca os últimos 15 títulos do banco para evitar repetição de temas
2. Chama a **OpenAI Responses API** com `gpt-4o` + tool `web_search_preview`
3. O modelo pesquisa tendências B2B no Brasil desta semana, escreve o artigo e retorna JSON
4. O JSON é sanitizado (slug sem acentos), inserido via upsert na tabela `blog_posts`
5. Se houver mais de 8 posts publicados, os mais antigos são marcados como `published=false`
6. O `source_url` é extraído das anotações de web search ou do próprio JSON retornado

**Modelo:** `gpt-4o` com `web_search_preview` (OpenAI Responses API `POST /v1/responses`)

**Segredos necessários:** `OPENAI_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (todos já configurados)

**Deploy:** `--no-verify-jwt` — chamada pelo cron, não por usuários autenticados

---

### Cron: semanal toda segunda-feira

**Job:** `dizpara-generate-blog-post`
**Schedule:** `0 11 * * 1` — toda segunda-feira às 11:00 UTC (08:00 BRT)
**Mecanismo:** `pg_cron` + `net.http_post` → chama a edge function com o service_role key no header

---

### Tabela: `public.blog_posts`

| Coluna | Tipo | Notas |
|--------|------|-------|
| id | UUID PK | gen_random_uuid() |
| slug | TEXT UNIQUE | kebab-case, sem acentos |
| category | TEXT | |
| title | TEXT | |
| excerpt | TEXT | ≤ 200 chars |
| read_time | TEXT | ex: "7 min" |
| date | DATE | YYYY-MM-DD |
| color | TEXT | hex da cor temática |
| content | TEXT | HTML completo |
| source_url | TEXT | URL da fonte consultada (nullable) |
| published | BOOLEAN | true = visível no blog |
| created_at | TIMESTAMPTZ | |
| updated_at | TIMESTAMPTZ | |

**RLS:** habilitado. Política pública de leitura para `published = true`.

---

### Frontend

**Blog.tsx** — busca `/rest/v1/blog_posts?published=eq.true&order=date.desc&limit=6` em background. Posts estáticos exibidos imediatamente como fallback. Quando DB responde, substitui silenciosamente.

**BlogPost.tsx** — busca post individual por slug. Mesmo padrão: estático → DB em background. Quando `source_url` não é nulo, exibe link "Ver fonte original" com ícone `ArrowSquareOut`.

**Cards do blog** — todos os cards (featured + grid) exibem link de leitura com cor temática.

---

## Rotação de Posts

Máximo de 8 posts publicados simultaneamente. Ao inserir um novo, se o total ultrapassar 8, os mais antigos por data são despublicados (`published = false`). Posts despublicados permanecem no banco para histórico mas não aparecem no blog.

---

## Custos estimados

| Item | Valor |
|------|-------|
| GPT-4o Responses API por call | ~$0,03–0,05 |
| 52 calls/ano (semanal) | ~$1,50–2,60/ano |
| Diferença vs. gpt-4o-mini anterior | +~$1,00/ano |

---

## Decisões tomadas

- **OpenAI Responses API** escolhida sobre NewsAPI (sem registro adicional) e Google Trends RSS (tópicos irrelevantes)
- **Frequência semanal** — toda segunda-feira às 08:00 BRT
- **Máximo 8 posts publicados** — rotação automática, posts antigos arquivados não deletados
- **source_url** — preenchido automaticamente pelas anotações do web search ou pelo JSON do modelo
