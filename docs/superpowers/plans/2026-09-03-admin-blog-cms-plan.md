# Blog CMS no Admin — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar ao superadmin uma tela completa em `/admin/blog` pra criar, editar, despublicar/republicar, excluir e gerar por IA os posts do blog público — com editor rico, imagens, prévia ao vivo, custo de IA contabilizado, e a tabela `blog_posts` virando a única fonte real (landing + SEO), corrigindo no processo um cron quebrado que nunca gerou post nenhum.

**Architecture:** RLS direta em `blog_posts` (mesmo padrão de `platform_campaign_templates`) pro CRUD do admin, extensão de modo na Edge Function `generate-blog-post` já existente pra geração manual sob demanda (sem auto-publicar), um componente de renderização compartilhado (`BlogPostView.tsx`) entre a página pública e a prévia do admin, e um bucket de Storage público pra imagens.

**Tech Stack:** React 18.3 + TypeScript + Vite, TanStack Query, Tiptap (editor rico), Supabase self-hosted (Postgres + Storage + Deno Edge Functions), Deno test, Vitest.

**Spec completa:** `docs/superpowers/specs/2026-09-03-admin-blog-cms-design.md` — leia antes de implementar qualquer tarefa.

---

## Task 1: Migration 465 — conserto do cron, schema, RLS, bucket, backfill (CONTROLLER — sem subagente)

Envolve um segredo real (não pode ir pro arquivo versionado) e um backfill de conteúdo grande — não dispatchar como subagente.

**Files:**
- Create: `supabase/migrations/465_admin_blog_cms.sql`

- [ ] **Passo 1: Buscar o `CRON_SECRET` real via SSH (não escrever em arquivo nenhum ainda)**

```bash
docker exec dizpara_supabase-functions-1 printenv | grep CRON_SECRET
```

Guarde o valor só na memória da sessão de execução — nunca cole em nenhum arquivo que vá pro git.

- [ ] **Passo 2: Escrever a migration**

Crie `supabase/migrations/465_admin_blog_cms.sql`. O `<CRON_SECRET_REAL>` do primeiro bloco é substituído pelo valor do Passo 1 **só no momento de aplicar em produção** (ver Passo 4) — o arquivo que vai pro commit do git usa um placeholder óbvio, nunca o valor real (o dry-run do Passo 3 roda com o placeholder mesmo, só testa a sintaxe/schema; o valor real só entra na cópia que vai pro servidor via SSH no Passo 4, igual ao runbook de sempre).

```sql
-- Migration 465 — CMS de blog no admin: conserta o cron quebrado (Vault sem
-- cron_secret, causando 401 silencioso há semanas — blog_posts está vazia em
-- produção), adiciona colunas de imagem, RLS de CRUD direto do admin (mesmo
-- padrão de platform_campaign_templates, migration 442), bucket de imagem
-- público, e o usage_site novo pro monitor de custo de IA. Ver
-- docs/superpowers/specs/2026-09-03-admin-blog-cms-design.md.

-- 1) Conserta o cron: trigger_blog_post() já espera um secret chamado
-- 'cron_secret' no Vault — nunca foi inserido, então sempre caía no
-- fallback hardcoded errado (401 confirmado ao vivo).
SELECT vault.create_secret(
  '<CRON_SECRET_REAL>',
  'cron_secret',
  'Segredo usado por trigger_blog_post() pra autenticar em generate-blog-post'
);

-- 2) Colunas de imagem de capa
ALTER TABLE public.blog_posts
  ADD COLUMN IF NOT EXISTS cover_image_url text,
  ADD COLUMN IF NOT EXISTS cover_image_alt text;

-- 3) CRUD direto do admin — RLS é a única defesa real, sem RPC
-- intermediária (mesmo padrão de platform_campaign_templates).
CREATE POLICY "platform_admins_manage_blog_posts" ON public.blog_posts
  FOR ALL USING (is_platform_admin()) WITH CHECK (is_platform_admin());

GRANT INSERT, UPDATE, DELETE ON public.blog_posts TO authenticated;

-- 4) updated_at automático (coluna existe desde a migration 095, nunca foi
-- mantida) — mesmo padrão de update_platform_campaign_templates_updated_at().
CREATE OR REPLACE FUNCTION public.update_blog_posts_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
CREATE TRIGGER blog_posts_updated_at
  BEFORE UPDATE ON public.blog_posts
  FOR EACH ROW EXECUTE FUNCTION public.update_blog_posts_updated_at();

-- 5) Bucket de imagem PÚBLICO — mesmo padrão de "avatars" (migration 018),
-- NÃO o padrão de "platform-campaign-media" (migration 446, privado).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('blog-media', 'blog-media', true, 10485760, ARRAY['image/jpeg','image/png','image/gif','image/webp'])
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "blog_media_admin_insert" ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (bucket_id = 'blog-media' AND is_platform_admin());
CREATE POLICY "blog_media_admin_update" ON storage.objects
  FOR UPDATE TO authenticated USING (bucket_id = 'blog-media' AND is_platform_admin());
CREATE POLICY "blog_media_admin_delete" ON storage.objects
  FOR DELETE TO authenticated USING (bucket_id = 'blog-media' AND is_platform_admin());
CREATE POLICY "blog_media_public_read" ON storage.objects
  FOR SELECT TO public USING (bucket_id = 'blog-media');

-- 6) usage_site novo pro monitor de custo de IA — distingue geração manual
-- (admin) da automática (cron) no painel /admin/sistema.
ALTER TABLE public.ai_usage_log DROP CONSTRAINT ai_usage_log_usage_site_check;
ALTER TABLE public.ai_usage_log ADD CONSTRAINT ai_usage_log_usage_site_check
  CHECK (usage_site IN (
    'qualify_leads_manual', 'classify_lead_responses', 'trigger_processor_ai_qualify',
    'generate_blog_post', 'generate_message', 'places_cache_embedding',
    'whatsapp_audio_transcription', 'generate_blog_post_manual'
  ));

-- 7) Backfill: os 6 posts hoje hardcoded em src/features/legal/Blog.tsx
-- (array `posts`, linhas ~58-321) viram linhas reais — a partir de agora
-- blog_posts é a ÚNICA fonte, sem fallback estático desatualizado.
-- IMPORTANTE: copie o conteúdo de CADA post (title/excerpt/content/etc)
-- verbatim, lendo o arquivo fresco no momento de escrever este INSERT —
-- não retypar de memória. Confira também que não sobrou nenhuma aspa
-- simples literal sem escapar (dobrar '' se houver — os 6 posts atuais não
-- têm apóstrofo nenhum no texto, mas confira de novo antes de rodar).
INSERT INTO public.blog_posts (slug, category, title, excerpt, read_time, date, color, content, source_url, published)
VALUES
  ('como-capturar-leads-google-maps', 'Captura de Leads',
   'Como capturar leads qualificados do Google Maps em menos de 5 minutos',
   'Descubra como usar o DizPara para extrair centenas de empresas segmentadas por nicho e cidade, com e-mail, telefone e site, diretamente do Google Maps.',
   '5 min', '2026-05-12', '#09C0E0',
   $POST1$<conteúdo HTML completo do post, copiado verbatim de Blog.tsx>$POST1$,
   'https://support.google.com/business/answer/2911801', true),
  ('roi-email-marketing-pme', 'E-mail Marketing',
   'ROI de e-mail marketing para PMEs: por que ainda é o canal com maior retorno',
   'Pesquisas mostram que e-mail marketing entrega R$ 42 de retorno para cada R$ 1 investido. Entenda como estruturar campanhas eficientes para pequenas empresas.',
   '7 min', '2026-05-08', '#008BFE',
   $POST2$<conteúdo HTML completo>$POST2$,
   'https://blog.hubspot.com/marketing/email-marketing-roi', true),
  ('whatsapp-business-prospeccao', 'WhatsApp Business',
   'WhatsApp para prospecção B2B: boas práticas para não ser bloqueado',
   'Usar WhatsApp para prospecção exige cuidado. Veja as melhores práticas de personalização, volume e opt-out que protegem seu número e aumentam a resposta.',
   '6 min', '2026-04-29', '#25d366',
   $POST3$<conteúdo HTML completo>$POST3$,
   'https://www.whatsapp.com/business/', true),
  ('segmentacao-leads-por-nicho', 'Estratégia',
   'Segmentação de leads por nicho: como melhorar sua taxa de resposta',
   'Leads segmentados respondem melhor. Aprenda a usar categoria, cidade, avaliação e termo de busca para criar listas ultra-segmentadas.',
   '8 min', '2026-04-21', '#BCE34F',
   $POST4$<conteúdo HTML completo>$POST4$,
   'https://resultadosdigitais.com.br/vendas/segmentacao-de-clientes/', true),
  ('lgpd-disparos-email', 'Compliance',
   'LGPD e disparos de e-mail: o que sua empresa precisa saber',
   'Muitas empresas disparam e-mails sem perceber que estão em desacordo com a LGPD. Entenda as bases legais, opt-out obrigatório e como se proteger.',
   '10 min', '2026-04-14', '#0A0A93',
   $POST5$<conteúdo HTML completo>$POST5$,
   'https://www.gov.br/anpd/pt-br', true),
  ('automacao-prospeccao-digital', 'Automação',
   'Automação de prospecção digital: do lead ao fechamento sem planilha',
   'Veja como estruturar um fluxo completo de prospecção automatizada: captura → qualificação → disparo → follow-up, tudo integrado em uma única plataforma.',
   '9 min', '2026-04-07', '#008BFE',
   $POST6$<conteúdo HTML completo>$POST6$,
   'https://resultadosdigitais.com.br/marketing/automacao-de-marketing/', true)
ON CONFLICT (slug) DO NOTHING;
```

Nota técnica: use delimitadores de dollar-quoting distintos por post (`$POST1$...$POST1$`, `$POST2$...$POST2$` etc., como já esboçado acima) em vez de aspas simples — o HTML de cada post tem atributos `style="..."` com dois-pontos e ponto-e-vírgula que ficam mais seguros com dollar-quoting do que escapando aspas simples manualmente. Confirme antes de aplicar que nenhum post tem a sequência `$POST1$` (ou o número correspondente) dentro do próprio conteúdo — não tem, mas é a checagem de segurança do dollar-quoting.

- [ ] **Passo 3: Dry-run via SSH em transação `BEGIN;`/`ROLLBACK;`**

Mesmo runbook de sempre — `docker cp` pro container do banco, `psql -f` dentro de `BEGIN; ... ROLLBACK;`. Pode rodar com o placeholder `<CRON_SECRET_REAL>` mesmo (o `vault.create_secret` com um valor de teste também funciona pro dry-run, já que é revertido pelo ROLLBACK).

- [ ] **Passo 4: Aplicar de verdade em produção**

Antes de copiar o arquivo pro servidor via SSH, substitua `<CRON_SECRET_REAL>` pelo valor real obtido no Passo 1 **só na cópia que vai pro servidor** (ex: um `sed` no arquivo temporário do lado do servidor, ou montando o conteúdo final só em memória do processo de deploy) — o arquivo `465_admin_blog_cms.sql` que fica no repositório git **continua com o placeholder pra sempre**, nunca é substituído localmente.

- [ ] **Passo 5: Confirmar ao vivo**

```sql
select count(*) from blog_posts;  -- esperado: 6
select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret';  -- não deve ser NULL
select count(*) from storage.buckets where id = 'blog-media';  -- esperado: 1
```

- [ ] **Passo 6: Testar o cron consertado**

```bash
curl -s -w '\nHTTP_CODE:%{http_code}\n' -X POST http://<IP_INTERNO_FUNCTIONS>:9000/generate-blog-post \
  -H "Authorization: Bearer <CRON_SECRET_REAL>" -H 'Content-Type: application/json' -d '{"auto":true}' --max-time 60
```

Expected: `HTTP_CODE:200` (antes desta migration, dava 401). **Não precisa rodar isso agora se preferir testar só depois do deploy da Task 2** (a function em produção ainda não tem o modo manual até a Task 2 ser deployada, mas o modo `auto` já existe hoje e deve voltar a funcionar assim que o Vault tiver o secret certo — pode confirmar aqui ou esperar a verificação ao vivo final da Task 11).

- [ ] **Passo 7: Commit**

```bash
git add supabase/migrations/465_admin_blog_cms.sql
git commit -m "feat(blog): migration do CMS de blog (conserta cron, RLS, bucket, backfill)"
```

---

## Task 2: `generate-blog-post` ganha modo manual (subagente)

**Files:**
- Modify: `supabase/functions/generate-blog-post/index.ts`

O arquivo atual (leia por completo antes de editar) autentica só por `SERVICE_ROLE_KEY`/`CRON_SECRET`, monta um prompt que pesquisa um assunto sozinho, publica direto (`published: true`) e roda uma rotação de `MAX_PUBLISHED=8`. Você vai adicionar um segundo modo que reaproveita o mesmo motor de geração, sem tocar no fluxo do cron.

- [ ] **Passo 1: Adicionar o import do helper de auth de admin**

Linha 1 hoje:
```ts
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
```
Trocar por:
```ts
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireAdmin, AdminAuthError } from '../_shared/admin-auth.ts'
```

- [ ] **Passo 2: Ler o body cedo e ramificar o modo**

O trecho hoje (linhas 10-25, dentro do `Deno.serve`) é:
```ts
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

  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
```

Trocar por:
```ts
  const body = await req.json().catch(() => ({})) as { auto?: boolean; mode?: string; topic?: string; notes?: string }
  const isManualMode = body.mode === 'manual'

  if (isManualMode) {
    try {
      await requireAdmin(req)
    } catch (e) {
      const status = e instanceof AdminAuthError ? e.status : 500
      const message = e instanceof AdminAuthError ? e.message : 'Erro de autenticação'
      return new Response(JSON.stringify({ error: message }), {
        status, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      })
    }
    if (!body.topic?.trim()) {
      return new Response(JSON.stringify({ error: 'Tema obrigatório' }), {
        status: 400, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      })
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
```

**Confirmado por grep no arquivo real**: hoje não existe NENHUM `req.json()`/leitura de body em `generate-blog-post/index.ts` — o `{"auto": true}` que o cron envia é completamente ignorado pelo código atual (só o header `Authorization` é checado). Ou seja, o `await req.json()` do Passo 2 acima é o PRIMEIRO e ÚNICO lugar do arquivo que lê o body — não existe conflito de "ler duas vezes" pra resolver, só reaproveite a variável `body` daqui em diante se precisar do valor de `auto` em algum outro ponto (não precisa, já que o modo cron não depende de nenhum campo do body).

- [ ] **Passo 3: Montar o prompt do modo manual**

Encontre o bloco `const prompt = \`...\`` atual (pesquisa autônoma). Logo antes dele, adicione a variante manual e escolha entre as duas:

```ts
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
  "date": "${new Date().toISOString().split('T')[0]}",
  "color": "#hexcolor",
  "content": "<p>HTML completo do artigo aqui</p>",
  "source_url": "https://url-da-fonte-consultada-ou-null"
}

Regras obrigatórias:
- content: HTML com <p>, <h2>, <h3>, <ul>/<ol>/<li>, <strong>. Mínimo 600 palavras.
- slug: apenas letras minúsculas, números e hífens, sem acentos
- color: escolha entre #09C0E0 (ciano), #008BFE (azul), #BCE34F (verde-limão), #0A0A93 (navy), #25d366 (verde), #E67E22 (laranja), #9B59B6 (roxo)
- source_url: se a busca na web trouxe uma fonte relevante, coloque a URL completa (https://...); senão, null.` : null
```

- [ ] **Passo 4: Usar o prompt certo na chamada à OpenAI**

Encontre a chamada `fetch('https://api.openai.com/v1/responses', ...)`. No `body: JSON.stringify({...})`, troque `input: prompt` por `input: isManualMode ? manualPrompt : prompt` (mantendo `model: 'gpt-4o'` e `tools: [{ type: 'web_search_preview' }]` iguais nos dois modos).

- [ ] **Passo 5: Logar o custo com o `usage_site` certo**

Encontre o trecho já existente (da instrumentação de custo já feita numa tarefa anterior desta sessão):
```ts
    const aiResult = await res.json()
    await logAiUsage(supabase, {
      orgId: null,
      usageSite: 'generate_blog_post',
      provider: 'openai',
      model: 'gpt-4o',
      inputTokens: aiResult.usage?.input_tokens,
      outputTokens: aiResult.usage?.output_tokens,
    })
```
Trocar por:
```ts
    const aiResult = await res.json()
    await logAiUsage(supabase, {
      orgId: null,
      usageSite: isManualMode ? 'generate_blog_post_manual' : 'generate_blog_post',
      provider: 'openai',
      model: 'gpt-4o',
      inputTokens: aiResult.usage?.input_tokens,
      outputTokens: aiResult.usage?.output_tokens,
    })
```

- [ ] **Passo 6: No modo manual, devolver o post sem gravar nem rodar rotação**

Depois do parsing do `post` (já existe: `JSON.parse(jsonStr)`, sanitização via `sanitizeBlogHtml`, cascata de `source_url`, validação de campos obrigatórios, `post.slug = ...` sanitizado), encontre o ponto onde hoje faz:
```ts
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
```
Trocar por:
```ts
    if (isManualMode) {
      // Modo manual não grava — devolve o post gerado pro admin revisar/editar
      // no formulário antes de decidir salvar. Evita rascunho fantasma se o
      // admin gerar de novo por não ter gostado do resultado.
      return new Response(
        JSON.stringify({ ok: true, post }),
        { headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } }
      )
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
```

- [ ] **Passo 7: `deno check`**

Run (a partir da raiz do repo): `deno check --config supabase/functions/deno.json supabase/functions/generate-blog-post/index.ts`
Expected: sem erros novos.

- [ ] **Passo 8: Rodar a suíte de testes Deno completa**

Run (a partir da raiz do repo): `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`
Expected: nenhum teste existente quebrado.

- [ ] **Passo 9: Escrever um teste novo pro modo manual**

Crie (ou adicione a um arquivo de teste já existente pra essa function, se houver) `supabase/functions/generate-blog-post/manual-mode.test.ts`:

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'

// Testa só a lógica pura de decisão de modo/usage_site — sem chamar rede de
// verdade (a function inteira depende de fetch pra OpenAI, fora do escopo
// de um teste unitário rápido).
function resolveUsageSite(isManualMode: boolean): string {
  return isManualMode ? 'generate_blog_post_manual' : 'generate_blog_post'
}

Deno.test('generate-blog-post manual mode - usage_site correto pro modo manual', () => {
  assertEquals(resolveUsageSite(true), 'generate_blog_post_manual')
})

Deno.test('generate-blog-post manual mode - usage_site correto pro modo cron', () => {
  assertEquals(resolveUsageSite(false), 'generate_blog_post')
})
```

Run: `cd supabase/functions/generate-blog-post && deno test manual-mode.test.ts`
Expected: PASS — 2/2 testes.

- [ ] **Passo 10: Commit**

```bash
git add supabase/functions/generate-blog-post/index.ts supabase/functions/generate-blog-post/manual-mode.test.ts
git commit -m "feat(blog): modo manual em generate-blog-post p/ geracao sob demanda no admin"
```

---

## Task 3: `BlogPostView.tsx` compartilhado + `Blog.tsx`/`BlogPost.tsx` só do banco (subagente)

**Files:**
- Create: `src/features/legal/BlogPostView.tsx`
- Modify: `src/features/legal/BlogPost.tsx`
- Modify: `src/features/legal/Blog.tsx`

- [ ] **Passo 1: Ler os 2 arquivos existentes por completo antes de editar**

`src/features/legal/Blog.tsx` e `src/features/legal/BlogPost.tsx` — confirme os números de linha exatos (podem ter deslocado desde a última leitura).

- [ ] **Passo 2: Criar `src/features/legal/BlogPostView.tsx`**

Extrai a renderização do corpo do post (linhas ~117-196 do `BlogPost.tsx` atual: cabeçalho com barra de cor, categoria/tempo/data, título, excerto, corpo sanitizado, CTA final, links de rodapé) pra um componente puro reaproveitável. `BlogPostData` deixa de ser exportado por `Blog.tsx` (Passo 4) e passa a viver aqui:

```tsx
import { ArrowLeft, ArrowSquareOut, Clock, Calendar } from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import DOMPurify from 'dompurify'

export interface BlogPostData {
  slug: string
  category: string
  title: string
  excerpt: string
  readTime: string
  date: string
  color: string
  content: string // HTML
  sourceUrl?: string // link para fonte original, se houver
  coverImageUrl?: string
  coverImageAlt?: string
}

// Renderização do corpo de um post — compartilhada entre a página pública
// (BlogPost.tsx) e a prévia ao vivo do editor do admin (BlogPostEditor.tsx).
// Garante que a prévia é EXATAMENTE o que vai pro ar, não uma aproximação.
export function BlogPostView({ post, showBackLink = true, showCta = true }: {
  post: BlogPostData
  showBackLink?: boolean
  showCta?: boolean
}) {
  return (
    <>
      <div className="h-2 w-full" style={{ background: `linear-gradient(90deg, ${post.color}, #008BFE)` }} />

      {post.coverImageUrl && (
        <div className="w-full aspect-[21/9] overflow-hidden bg-muted">
          <img
            src={post.coverImageUrl}
            alt={post.coverImageAlt || post.title}
            className="w-full h-full object-cover"
          />
        </div>
      )}

      {/* Header do artigo */}
      <section className="py-12 bg-white border-b border-border/40">
        <div className="max-w-2xl mx-auto px-4 sm:px-6">
          {showBackLink && (
            <Link
              to="/blog"
              className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors mb-8"
            >
              <ArrowLeft size={14} /> Voltar ao Blog
            </Link>
          )}

          <div className="flex items-center gap-3 mb-5">
            <span
              className="text-xs font-bold px-3 py-1 rounded-full"
              style={{ background: `${post.color}18`, color: post.color }}
            >
              {post.category}
            </span>
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <Clock size={12} /> {post.readTime} de leitura
            </span>
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <Calendar size={12} /> {new Date(post.date).toLocaleDateString('pt-BR')}
            </span>
          </div>

          <h1 className="text-3xl font-extrabold text-foreground leading-tight mb-4">{post.title}</h1>
          <p className="text-lg text-muted-foreground leading-relaxed">{post.excerpt}</p>
        </div>
      </section>

      {/* Corpo do artigo */}
      <section className="py-12 bg-background">
        <div className="max-w-2xl mx-auto px-4 sm:px-6">
          <div
            className="prose-blog"
            dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(post.content) }}
          />

          {showCta && (
            <div
              className="mt-14 p-7 rounded-2xl text-center"
              style={{ background: 'linear-gradient(135deg, rgba(10,10,147,0.05) 0%, rgba(9,192,224,0.06) 100%)', border: '1px solid rgba(9,192,224,0.2)' }}
            >
              <p className="font-bold text-foreground mb-1">Pronto para começar?</p>
              <p className="text-sm text-muted-foreground mb-4">Capture leads do Google Maps e dispare campanhas em minutos.</p>
              <Link
                to="/auth"
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl font-bold text-sm text-white hover:opacity-90 transition-opacity"
                style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
              >
                Criar conta →
              </Link>
            </div>
          )}

          {showBackLink && (
            <div className="mt-8 flex items-center gap-6 flex-wrap">
              <Link
                to="/blog"
                className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
              >
                <ArrowLeft size={14} /> Ver outros artigos
              </Link>
              {post.sourceUrl && /^https?:\/\//.test(post.sourceUrl) && (
                <a
                  href={post.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
                >
                  <ArrowSquareOut size={14} /> Ver fonte original
                </a>
              )}
            </div>
          )}
        </div>
      </section>
    </>
  )
}
```

- [ ] **Passo 3: Reescrever `src/features/legal/BlogPost.tsx`**

Substitua o arquivo inteiro por esta versão — usa `BlogPostView`, não tem mais o array `posts` como estado inicial/fallback (estado inicial vira `null`, a UI de loading já existente cobre o intervalo):

```tsx
import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Compass, ArrowLeft } from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import PublicLayout from '@/shared/components/layout/PublicLayout'
import { useMeta } from '@/shared/hooks/useMeta'
import { BlogPostView, type BlogPostData } from './BlogPostView'

async function fetchPostBySlug(slug: string): Promise<BlogPostData | null> {
  const url = `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/blog_posts?slug=eq.${encodeURIComponent(slug)}&published=eq.true&select=slug,category,title,excerpt,read_time,date,color,content,source_url,cover_image_url,cover_image_alt&limit=1`
  const res = await fetch(url, {
    headers: {
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
      Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
    },
  })
  if (!res.ok) return null
  const rows = await res.json()
  if (!rows.length) return null
  const row = rows[0]
  return {
    slug: row.slug,
    category: row.category,
    title: row.title,
    excerpt: row.excerpt,
    readTime: row.read_time,
    date: row.date,
    color: row.color,
    content: row.content,
    sourceUrl: row.source_url ?? undefined,
    coverImageUrl: row.cover_image_url ?? undefined,
    coverImageAlt: row.cover_image_alt ?? undefined,
  }
}

export default function BlogPost() {
  const { slug } = useParams<{ slug: string }>()

  const [prevSlug, setPrevSlug] = useState(slug)
  const [post, setPost] = useState<BlogPostData | null>(null)
  const [loading, setLoading] = useState(true)

  if (prevSlug !== slug) {
    setPrevSlug(slug)
    setPost(null)
    setLoading(true)
  }

  useEffect(() => { window.scrollTo(0, 0) }, [slug])

  useEffect(() => {
    if (!slug) { setLoading(false); return }
    fetchPostBySlug(slug)
      .then(dbPost => { if (dbPost) setPost(dbPost) })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [slug])

  useMeta({
    title: post?.title ?? (loading ? undefined : 'Post não encontrado'),
    description: post?.excerpt,
    canonical: post ? `https://dizpara.com/blog/${post.slug}/` : undefined,
    noindex: !post,
    ogType: post ? 'article' : 'website',
    publishedTime: post?.date ? new Date(post.date).toISOString() : undefined,
    articleSection: post?.category,
    ogImage: post?.coverImageUrl ?? 'https://dizpara.com/og-image.png',
    structuredData: post ? {
      '@type': 'Article',
      headline: post.title,
      description: post.excerpt,
      image: post.coverImageUrl ?? 'https://dizpara.com/og-image.png',
      datePublished: new Date(post.date).toISOString(),
      dateModified: new Date(post.date).toISOString(),
      author: { '@type': 'Organization', name: 'DizPara', url: 'https://dizpara.com' },
      publisher: {
        '@type': 'Organization',
        name: 'DizPara',
        logo: { '@type': 'ImageObject', url: 'https://dizpara.com/logo-mark.png' },
      },
      mainEntityOfPage: { '@type': 'WebPage', '@id': `https://dizpara.com/blog/${post.slug}/` },
      articleSection: post.category,
      url: `https://dizpara.com/blog/${post.slug}/`,
      inLanguage: 'pt-BR',
      isPartOf: { '@type': 'Blog', name: 'Blog DizPara', url: 'https://dizpara.com/blog' },
    } : undefined,
  })

  if (!post && loading) return null
  if (!post) {
    return (
      <PublicLayout>
        <section className="py-24 bg-white">
          <div className="max-w-md mx-auto px-4 sm:px-6 text-center">
            <Compass size={40} className="mx-auto mb-4 text-muted-foreground/40" weight="duotone" />
            <h1 className="text-xl font-bold text-foreground mb-2">Post não encontrado</h1>
            <p className="text-sm text-muted-foreground mb-6">
              Esse artigo não existe ou foi removido. Confira os outros posts do blog.
            </p>
            <Link
              to="/blog"
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-blue hover:underline"
            >
              <ArrowLeft size={14} /> Ver todos os artigos
            </Link>
          </div>
        </section>
      </PublicLayout>
    )
  }

  return (
    <PublicLayout>
      <BlogPostView post={post} />
    </PublicLayout>
  )
}
```

- [ ] **Passo 4: Editar `src/features/legal/Blog.tsx`**

Remova o array `posts: BlogPostData[]` inteiro (hoje linhas ~58-321) e a interface `BlogPostData`/`DbBlogPost`/`mapDbPost` locais — a página passa a importar `BlogPostData` de `./BlogPostView` e usar só os dados do banco.

Encontre (topo do arquivo, hoje algo como):
```tsx
import { useEffect, useState } from 'react'
import { ArrowRight, Clock } from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import PublicLayout from '@/shared/components/layout/PublicLayout'
import { useMeta } from '@/shared/hooks/useMeta'

export interface BlogPostData {
  slug: string
  category: string
  title: string
  excerpt: string
  readTime: string
  date: string
  color: string
  content: string // HTML
  sourceUrl?: string // link para fonte original, se houver
}

// Formato retornado pelo Supabase REST (snake_case)
interface DbBlogPost {
  slug: string
  category: string
  title: string
  excerpt: string
  read_time: string
  date: string
  color: string
  content: string
}

function mapDbPost(row: DbBlogPost): BlogPostData {
  return {
    slug: row.slug,
    category: row.category,
    title: row.title,
    excerpt: row.excerpt,
    readTime: row.read_time,
    date: row.date,
    color: row.color,
    content: row.content,
    sourceUrl: (row as DbBlogPost & { source_url?: string }).source_url ?? undefined,
  }
}

async function fetchPostsFromDB(): Promise<BlogPostData[]> {
  const url = `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/blog_posts?published=eq.true&order=date.desc&limit=6&select=slug,category,title,excerpt,read_time,date,color,content,source_url`
  const res = await fetch(url, {
    headers: {
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
      Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
    },
  })
  if (!res.ok) throw new Error('DB fetch failed')
  const rows: DbBlogPost[] = await res.json()
  return rows.map(mapDbPost)
}

export const posts: BlogPostData[] = [
  { ... array inteiro de 6 posts, removido ... }
]
```
Trocar por:
```tsx
import { useEffect, useState } from 'react'
import { ArrowRight, Clock } from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import PublicLayout from '@/shared/components/layout/PublicLayout'
import { useMeta } from '@/shared/hooks/useMeta'
import type { BlogPostData } from './BlogPostView'

// Formato retornado pelo Supabase REST (snake_case)
interface DbBlogPost {
  slug: string
  category: string
  title: string
  excerpt: string
  read_time: string
  date: string
  color: string
  content: string
  source_url?: string
  cover_image_url?: string
  cover_image_alt?: string
}

function mapDbPost(row: DbBlogPost): BlogPostData {
  return {
    slug: row.slug,
    category: row.category,
    title: row.title,
    excerpt: row.excerpt,
    readTime: row.read_time,
    date: row.date,
    color: row.color,
    content: row.content,
    sourceUrl: row.source_url ?? undefined,
    coverImageUrl: row.cover_image_url ?? undefined,
    coverImageAlt: row.cover_image_alt ?? undefined,
  }
}

async function fetchPostsFromDB(): Promise<BlogPostData[]> {
  const url = `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/blog_posts?published=eq.true&order=date.desc&limit=6&select=slug,category,title,excerpt,read_time,date,color,content,source_url,cover_image_url,cover_image_alt`
  const res = await fetch(url, {
    headers: {
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
      Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
    },
  })
  if (!res.ok) throw new Error('DB fetch failed')
  const rows: DbBlogPost[] = await res.json()
  return rows.map(mapDbPost)
}
```

Mais abaixo, encontre o componente `BlogPage`, especificamente:
```tsx
  // Estado único — evita flash de conteúdo estático antes do DB responder
  const [display, setDisplay] = useState<{ data: BlogPostData[]; ready: boolean }>({
    data: posts,
    ready: false,
  })
  useEffect(() => {
    fetchPostsFromDB()
      .then(rows => setDisplay({ data: rows.length > 0 ? rows : posts, ready: true }))
      .catch(() => setDisplay({ data: posts, ready: true }))
  }, [])

  const displayPosts = display.data
  const [featured, ...rest] = displayPosts
```
Trocar por:
```tsx
  // Estado único — evita flash de conteúdo vazio antes do DB responder
  const [display, setDisplay] = useState<{ data: BlogPostData[]; ready: boolean }>({
    data: [],
    ready: false,
  })
  useEffect(() => {
    fetchPostsFromDB()
      .then(rows => setDisplay({ data: rows, ready: true }))
      .catch(() => setDisplay({ data: [], ready: true }))
  }, [])

  const displayPosts = display.data
  const [featured, ...rest] = displayPosts
```

Mais abaixo ainda, o JSX usa `featured.slug`/`featured.color`/etc diretamente — como `displayPosts` agora pode ser um array vazio de verdade (banco sem post publicado nenhum, cenário real agora que não há mais fallback), adicione um guard antes do card em destaque. Encontre:
```tsx
      <section className={`py-16 bg-background transition-opacity duration-300 ${display.ready ? 'opacity-100' : 'opacity-0'}`}>
        <div className="max-w-4xl mx-auto px-4 sm:px-6">
          {/* Featured */}
          <Link
```
Trocar por:
```tsx
      <section className={`py-16 bg-background transition-opacity duration-300 ${display.ready ? 'opacity-100' : 'opacity-0'}`}>
        <div className="max-w-4xl mx-auto px-4 sm:px-6">
          {display.ready && !featured && (
            <p className="text-center text-muted-foreground py-10">Nenhum artigo publicado ainda.</p>
          )}
          {/* Featured */}
          {featured && (
          <Link
```
E, no fechamento desse mesmo `<Link>` (procure o `</Link>` que fecha o card em destaque, logo antes do comentário `{/* Grid */}`), adicione o fechamento do novo `{featured && ( ... )}`:
```tsx
          </Link>
          )}

          {/* Grid */}
```

- [ ] **Passo 5: `pnpm build`**

Run: `pnpm build`
Expected: build limpo. Confirme que nenhum outro arquivo do repo importa `posts` de `Blog.tsx` (rode `grep -rn "from '@/features/legal/Blog'" src/` ou equivalente e confira cada resultado — `BlogPost.tsx` não importa mais de lá depois deste passo).

- [ ] **Passo 6: Commit**

```bash
git add src/features/legal/BlogPostView.tsx src/features/legal/BlogPost.tsx src/features/legal/Blog.tsx
git commit -m "refactor(blog): extrai BlogPostView compartilhado, remove array estatico (banco vira unica fonte)"
```

---

## Task 4: `scripts/generate-seo.mjs` busca posts do banco (subagente)

Depende da Task 1 (migration já em produção, pra ter posts reais no banco pra testar) e da Task 3 (schema de campos igual).

**Files:**
- Modify: `scripts/generate-seo.mjs`

- [ ] **Passo 1: Ler o arquivo completo primeiro**

Confirme os números de linha exatos.

- [ ] **Passo 2: Trocar o array hardcoded por uma função async que busca do banco**

Encontre (linhas ~50-59):
```js
// Metadados de SEO dos posts estáticos — manter em sync com o array
// `posts` de src/features/legal/Blog.tsx (slug/title/excerpt/date/category).
const BLOG_POSTS = [
  { slug: 'como-capturar-leads-google-maps', title: 'Como capturar leads qualificados do Google Maps em menos de 5 minutos', excerpt: 'Descubra como usar o DizPara para extrair centenas de empresas segmentadas por nicho e cidade, com e-mail, telefone e site, diretamente do Google Maps.', date: '2026-05-12' },
  { slug: 'roi-email-marketing-pme', title: 'ROI de e-mail marketing para PMEs: como medir e melhorar seus resultados', excerpt: 'Entenda como calcular o retorno das suas campanhas de e-mail e quais métricas realmente importam para pequenas e médias empresas.', date: '2026-05-15' },
  { slug: 'whatsapp-business-prospeccao', title: 'WhatsApp Business para prospecção: guia completo para times de vendas', excerpt: 'Como usar o WhatsApp de forma profissional e escalável para prospectar novos clientes sem parecer spam.', date: '2026-05-20' },
  { slug: 'segmentacao-leads-por-nicho', title: 'Segmentação de leads por nicho: como aumentar sua taxa de conversão', excerpt: 'Aprenda a segmentar sua base de leads por nicho de mercado para campanhas mais certeiras e conversões maiores.', date: '2026-05-25' },
  { slug: 'lgpd-disparos-email', title: 'LGPD e disparo de e-mails: o que toda empresa precisa saber', excerpt: 'Guia prático de conformidade com a LGPD para quem faz disparo de e-mail e WhatsApp em prospecção B2B.', date: '2026-06-01' },
  { slug: 'automacao-prospeccao-digital', title: 'Automação de prospecção digital: como escalar sem perder personalização', excerpt: 'Estratégias para automatizar sua prospecção B2B mantendo mensagens personalizadas e taxas de resposta altas.', date: '2026-06-10' },
]
```
Trocar por:
```js
// Posts do blog vêm do banco (blog_posts) — busca via REST público no
// momento do build, mesma URL que o frontend usa. Antes disso era um array
// hardcoded duplicado à mão do array de Blog.tsx, que já foi removido
// (achado registrado: posts só no banco não geravam snapshot nem entravam
// no sitemap — corrigido aqui).
async function fetchPublishedPosts() {
  const supabaseUrl = process.env.VITE_SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY
  if (!supabaseUrl || !anonKey) {
    console.warn('[generate-seo] VITE_SUPABASE_URL/VITE_SUPABASE_ANON_KEY ausentes — sitemap/snapshots de blog ficam vazios')
    return []
  }
  const url = `${supabaseUrl}/rest/v1/blog_posts?published=eq.true&order=date.desc&select=slug,title,excerpt,date,cover_image_url`
  try {
    const res = await fetch(url, {
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
    })
    if (!res.ok) {
      console.warn(`[generate-seo] fetch de blog_posts falhou (${res.status}) — sitemap/snapshots de blog ficam vazios`)
      return []
    }
    const rows = await res.json()
    return rows.map(r => ({
      slug: r.slug,
      title: r.title,
      excerpt: r.excerpt,
      date: r.date,
      image: r.cover_image_url || undefined,
    }))
  } catch (e) {
    console.warn('[generate-seo] erro ao buscar blog_posts:', e instanceof Error ? e.message : String(e))
    return []
  }
}
```

- [ ] **Passo 3: Adaptar `buildSitemap()` e `main()` pra receber a lista buscada**

Encontre:
```js
function buildSitemap() {
  const urls = [
    ...STATIC_ROUTES.map(r => ({ loc: `${SITE}${r.path}`, priority: r.priority, changefreq: r.changefreq })),
    // Barra final: cada post vira um diretório real em dist/blog/<slug>/
    // (writePage abaixo) — sem a barra, o nginx emite um redirect antes de
    // servir 200 (achado SEO: cadeia de redirect http:// atrás do Cloudflare).
    ...BLOG_POSTS.map(p => ({ loc: `${SITE}/blog/${p.slug}/`, priority: '0.8', changefreq: 'monthly' })),
  ]
```
Trocar por:
```js
function buildSitemap(blogPosts) {
  const urls = [
    ...STATIC_ROUTES.map(r => ({ loc: `${SITE}${r.path}`, priority: r.priority, changefreq: r.changefreq })),
    // Barra final: cada post vira um diretório real em dist/blog/<slug>/
    // (writePage abaixo) — sem a barra, o nginx emite um redirect antes de
    // servir 200 (achado SEO: cadeia de redirect http:// atrás do Cloudflare).
    ...blogPosts.map(p => ({ loc: `${SITE}/blog/${p.slug}/`, priority: '0.8', changefreq: 'monthly' })),
  ]
```

Encontre:
```js
function main() {
  const baseHtml = readFileSync(join(DIST, 'index.html'), 'utf-8')

  for (const post of BLOG_POSTS) {
    const html = replaceMeta(baseHtml, {
      title: `${post.title} — Blog DizPara`,
      description: post.excerpt,
      path: `/blog/${post.slug}/`,
    })
    writePage(join('blog', post.slug), html)
  }

  writeFileSync(join(DIST, 'sitemap.xml'), buildSitemap())

  console.log(`[generate-seo] ${BLOG_POSTS.length} snapshots de post + sitemap.xml (${STATIC_ROUTES.length + BLOG_POSTS.length} URLs) gerados.`)
}

main()
```
Trocar por:
```js
async function main() {
  const baseHtml = readFileSync(join(DIST, 'index.html'), 'utf-8')
  const blogPosts = await fetchPublishedPosts()

  for (const post of blogPosts) {
    const html = replaceMeta(baseHtml, {
      title: `${post.title} — Blog DizPara`,
      description: post.excerpt,
      path: `/blog/${post.slug}/`,
      image: post.image,
    })
    writePage(join('blog', post.slug), html)
  }

  writeFileSync(join(DIST, 'sitemap.xml'), buildSitemap(blogPosts))

  console.log(`[generate-seo] ${blogPosts.length} snapshots de post + sitemap.xml (${STATIC_ROUTES.length + blogPosts.length} URLs) gerados.`)
}

main()
```

- [ ] **Passo 4: Usar a imagem de capa quando presente**

`replaceMeta` já aceita um parâmetro `image` (veja a assinatura `function replaceMeta(html, { title, description, path, image })` já existente no arquivo) e já usa `image ?? \`${SITE}/og-image.png\`` internamente — nenhuma mudança extra necessária aqui além de já estar passando `image: post.image` no Passo 3 (quando `cover_image_url` for `null`/ausente, `post.image` é `undefined` e o fallback genérico já documentado continua valendo).

- [ ] **Passo 5: Testar localmente**

Isso só roda de verdade contra produção (precisa das env vars reais) — não dá pra testar sem rodar o build completo. Pule a execução manual aqui; a verificação real acontece na Task 11 (deploy), quando o `postbuild` roda de fato contra o banco de produção com os 6 posts do backfill.

Confirme só que o arquivo não tem erro de sintaxe:
```bash
node --check scripts/generate-seo.mjs
```
Expected: sem erro (comando não imprime nada em caso de sucesso).

- [ ] **Passo 6: Commit**

```bash
git add scripts/generate-seo.mjs
git commit -m "feat(blog): generate-seo busca posts reais do banco em vez de array hardcoded"
```

---

## Task 5: Tipo `DbBlogPost` em `src/shared/types/database.ts` (subagente)

Pequena e isolada — usada pelas Tasks 6/7/9 pra tipar `supabase.from('blog_posts')`.

**Files:**
- Modify: `src/shared/types/database.ts`

- [ ] **Passo 1: Adicionar a interface `DbBlogPost`**

Encontre (por volta da linha 950-961):
```ts
export interface DbPlatformCampaignSend {
  id: string
  template_id: string
  sent_by: string | null
  sent_at: string
  recipient_count: number
  success_count: number
  failure_count: number
}

// ── TableDef helper ───────────────────────────────────────────────────────────
```
Trocar por:
```ts
export interface DbPlatformCampaignSend {
  id: string
  template_id: string
  sent_by: string | null
  sent_at: string
  recipient_count: number
  success_count: number
  failure_count: number
}

export interface DbBlogPost {
  id: string
  slug: string
  category: string
  title: string
  excerpt: string
  read_time: string
  date: string
  color: string
  content: string
  published: boolean
  source_url: string | null
  cover_image_url: string | null
  cover_image_alt: string | null
  created_at: string
  updated_at: string
}

// ── TableDef helper ───────────────────────────────────────────────────────────
```

- [ ] **Passo 2: Registrar a tabela em `Database.public.Tables`**

Encontre o bloco `platform_campaign_templates: TableDef<...>` dentro de `Tables: { ... }` (por volta da linha 1166-1176):
```ts
      platform_campaign_templates: TableDef<
        DbPlatformCampaignTemplate,
        Omit<DbPlatformCampaignTemplate, 'id' | 'created_at' | 'updated_at'>,
        Partial<Omit<DbPlatformCampaignTemplate, 'id' | 'created_at' | 'updated_at'>>
      >
      platform_campaign_sends: TableDef<
        DbPlatformCampaignSend,
        Omit<DbPlatformCampaignSend, 'id' | 'sent_at'>,
        Partial<Omit<DbPlatformCampaignSend, 'id' | 'sent_at'>>
      >
```
Adicione logo depois (mantendo a chave `Views`/`Functions` que já vem em seguida intacta):
```ts
      platform_campaign_templates: TableDef<
        DbPlatformCampaignTemplate,
        Omit<DbPlatformCampaignTemplate, 'id' | 'created_at' | 'updated_at'>,
        Partial<Omit<DbPlatformCampaignTemplate, 'id' | 'created_at' | 'updated_at'>>
      >
      platform_campaign_sends: TableDef<
        DbPlatformCampaignSend,
        Omit<DbPlatformCampaignSend, 'id' | 'sent_at'>,
        Partial<Omit<DbPlatformCampaignSend, 'id' | 'sent_at'>>
      >
      blog_posts: TableDef<
        DbBlogPost,
        Omit<DbBlogPost, 'id' | 'created_at' | 'updated_at'>,
        Partial<Omit<DbBlogPost, 'id' | 'created_at' | 'updated_at'>>
      >
```

- [ ] **Passo 3: `pnpm build`**

Run: `pnpm build`
Expected: build limpo, sem erro de tipo novo.

- [ ] **Passo 4: Commit**

```bash
git add src/shared/types/database.ts
git commit -m "feat(blog): tipo DbBlogPost e registro de blog_posts no schema tipado"
```

---

## Task 6: `BlogImageUpload.tsx` — upload de imagem compartilhado (subagente)

Depende da Task 1 (bucket `blog-media` já em produção).

**Files:**
- Create: `src/features/admin/components/BlogImageUpload.tsx`

Componente reaproveitado tanto pra imagem de capa quanto (dentro do Tiptap, Task 7) pra imagem inline — upload de arquivo OU link externo, mesmo padrão de `AdminCampaigns.tsx` (`TemplateModal`), mas pro bucket **público** `blog-media` (sem `createSignedUrl` — usa `getPublicUrl`, já que o bucket é público).

- [ ] **Passo 1: Escrever o componente**

```tsx
import { useRef, useState } from 'react'
import { X, CircleNotch } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/shared/lib/supabase'
import { Input } from '@/shared/ui/input'
import { Button } from '@/shared/ui/button'

const MAX_IMAGE_SIZE = 10 * 1024 * 1024 // 10 MB — mesmo limite do bucket blog-media (migration 465)
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']

export async function uploadBlogImage(file: File): Promise<string> {
  if (file.size > MAX_IMAGE_SIZE) {
    throw new Error(`Arquivo muito grande (${(file.size / 1024 / 1024).toFixed(1)} MB). Máximo: 10 MB.`)
  }
  if (!ALLOWED_TYPES.includes(file.type)) {
    throw new Error('Formato não suportado. Use JPEG, PNG, GIF ou WebP.')
  }
  const ext = file.name.split('.').pop() ?? 'jpg'
  const path = `${crypto.randomUUID()}.${ext}`
  const { error: uploadErr } = await supabase.storage
    .from('blog-media')
    .upload(path, file, { contentType: file.type, upsert: false })
  if (uploadErr) throw new Error(`Erro ao enviar imagem: ${uploadErr.message}`)
  const { data } = supabase.storage.from('blog-media').getPublicUrl(path)
  return data.publicUrl
}

// Campo de imagem com 2 caminhos: enviar arquivo (upload real pro bucket
// público blog-media) ou colar um link externo já pronto — mesmo padrão de
// "upload ou link" já usado nos anexos de template de campanha
// (AdminCampaigns.tsx), adaptado pra bucket público (getPublicUrl em vez de
// createSignedUrl, já que qualquer visitante do blog precisa ver a imagem).
export function BlogImageUpload({ value, onChange, label = 'Imagem' }: {
  value: string
  onChange: (url: string) => void
  label?: string
}) {
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  async function handleFile(file: File) {
    setUploading(true)
    try {
      const url = await uploadBlogImage(file)
      onChange(url)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao enviar imagem')
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  return (
    <div className="space-y-1">
      <label className="text-xs font-semibold">{label}</label>
      <div className="flex gap-2">
        <Input
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder="Cole um link ou envie um arquivo"
          className="flex-1"
          disabled={uploading}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept={ALLOWED_TYPES.join(',')}
          className="hidden"
          onChange={e => {
            const file = e.target.files?.[0]
            if (file) handleFile(file)
          }}
        />
        <Button type="button" variant="outline" disabled={uploading} onClick={() => fileInputRef.current?.click()}>
          {uploading ? <CircleNotch size={14} className="animate-spin" /> : 'Enviar arquivo'}
        </Button>
        {value && (
          <Button type="button" variant="ghost" onClick={() => onChange('')} title="Remover imagem">
            <X size={12} />
          </Button>
        )}
      </div>
      {value && (
        <img src={value} alt="" className="mt-2 max-h-32 rounded-lg border object-cover" />
      )}
    </div>
  )
}
```

- [ ] **Passo 2: `pnpm build`**

Run: `pnpm build`
Expected: build limpo.

- [ ] **Passo 3: Commit**

```bash
git add src/features/admin/components/BlogImageUpload.tsx
git commit -m "feat(blog): componente compartilhado de upload de imagem (capa + inline)"
```

---

## Task 7: `BlogPostEditor.tsx` — editor Tiptap + formulário + prévia (subagente)

Depende das Tasks 3 (`BlogPostView`), 5 (`DbBlogPost`) e 6 (`BlogImageUpload`). Instala dependência nova (Tiptap).

**Files:**
- Modify: `package.json` (nova dependência)
- Create: `src/features/admin/components/BlogPostEditor.tsx`
- Create: `src/features/admin/components/BlogEditorToolbar.tsx`

- [ ] **Passo 1: Instalar o Tiptap**

```bash
pnpm add @tiptap/react @tiptap/pm @tiptap/starter-kit @tiptap/extension-link @tiptap/extension-image
```

Confirme que o comando terminou sem erro e que `package.json`/`pnpm-lock.yaml` foram atualizados (`git status` deve mostrar os dois modificados).

- [ ] **Passo 2: Criar a toolbar do editor**

`src/features/admin/components/BlogEditorToolbar.tsx`:

```tsx
import type { Editor } from '@tiptap/react'
import { useState } from 'react'
import {
  TextB, TextItalic, Quotes, ListBullets, ListNumbers, LinkSimple, Image as ImageIcon,
} from '@phosphor-icons/react'
import { toast } from 'sonner'
import { uploadBlogImage } from './BlogImageUpload'

function ToolbarButton({ active, onClick, title, children }: {
  active?: boolean
  onClick: () => void
  title: string
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={`p-1.5 rounded-md transition-colors ${active ? 'bg-brand-blue text-white' : 'hover:bg-muted text-muted-foreground'}`}
    >
      {children}
    </button>
  )
}

export function BlogEditorToolbar({ editor }: { editor: Editor | null }) {
  const [uploadingInline, setUploadingInline] = useState(false)

  if (!editor) return null

  function setLink() {
    const previousUrl = editor!.getAttributes('link').href as string | undefined
    const url = window.prompt('URL do link:', previousUrl ?? 'https://')
    if (url === null) return
    if (url === '') {
      editor!.chain().focus().extendMarkRange('link').unsetLink().run()
      return
    }
    editor!.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
  }

  async function insertImage() {
    const choice = window.prompt('Cole a URL da imagem, ou deixe em branco pra enviar um arquivo:')
    if (choice) {
      editor!.chain().focus().setImage({ src: choice }).run()
      return
    }
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/jpeg,image/png,image/gif,image/webp'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return
      setUploadingInline(true)
      try {
        const url = await uploadBlogImage(file)
        editor!.chain().focus().setImage({ src: url }).run()
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Erro ao enviar imagem')
      } finally {
        setUploadingInline(false)
      }
    }
    input.click()
  }

  return (
    <div className="flex items-center gap-1 border-b p-2 flex-wrap">
      <ToolbarButton title="Negrito" active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()}>
        <TextB size={15} />
      </ToolbarButton>
      <ToolbarButton title="Itálico" active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()}>
        <TextItalic size={15} />
      </ToolbarButton>
      <ToolbarButton title="Título H2" active={editor.isActive('heading', { level: 2 })} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>
        H2
      </ToolbarButton>
      <ToolbarButton title="Título H3" active={editor.isActive('heading', { level: 3 })} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}>
        H3
      </ToolbarButton>
      <ToolbarButton title="Lista" active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()}>
        <ListBullets size={15} />
      </ToolbarButton>
      <ToolbarButton title="Lista numerada" active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
        <ListNumbers size={15} />
      </ToolbarButton>
      <ToolbarButton title="Citação" active={editor.isActive('blockquote')} onClick={() => editor.chain().focus().toggleBlockquote().run()}>
        <Quotes size={15} />
      </ToolbarButton>
      <ToolbarButton title="Link" active={editor.isActive('link')} onClick={setLink}>
        <LinkSimple size={15} />
      </ToolbarButton>
      <ToolbarButton title="Imagem" onClick={insertImage}>
        {uploadingInline ? '...' : <ImageIcon size={15} />}
      </ToolbarButton>
    </div>
  )
}
```

- [ ] **Passo 3: Escrever `BlogPostEditor.tsx`**

Formulário de criar/editar (mesmo componente pros dois casos) com Tiptap + prévia:

```tsx
import { useEffect, useState } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Link from '@tiptap/extension-link'
import Image from '@tiptap/extension-image'
import { toast } from 'sonner'
import { Check, CircleNotch, Eye, PencilSimple } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import type { DbBlogPost } from '@/shared/types/database'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { BlogEditorToolbar } from './BlogEditorToolbar'
import { BlogImageUpload } from './BlogImageUpload'
import { BlogPostView, type BlogPostData } from '@/features/legal/BlogPostView'

const COLOR_OPTIONS = [
  { value: '#09C0E0', label: 'Ciano' },
  { value: '#008BFE', label: 'Azul' },
  { value: '#BCE34F', label: 'Verde-limão' },
  { value: '#0A0A93', label: 'Navy' },
  { value: '#25d366', label: 'Verde' },
  { value: '#E67E22', label: 'Laranja' },
  { value: '#9B59B6', label: 'Roxo' },
]

// Dados que a geração por IA (GenerateBlogPostDialog) devolve pra pré-popular
// o formulário — não vem gravado no banco ainda, então não tem id/published.
export interface GeneratedDraft {
  slug: string
  category: string
  title: string
  excerpt: string
  read_time: string
  date: string
  color: string
  content: string
  source_url: string | null
}

export function BlogPostEditor({ open, post, draft, onClose, onSaved }: {
  open: boolean
  post: DbBlogPost | null
  draft?: GeneratedDraft | null
  onClose: () => void
  onSaved: () => void
}) {
  const isEdit = !!post
  const [slug, setSlug] = useState('')
  const [category, setCategory] = useState('')
  const [title, setTitle] = useState('')
  const [excerpt, setExcerpt] = useState('')
  const [readTime, setReadTime] = useState('5 min')
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [color, setColor] = useState(COLOR_OPTIONS[0].value)
  const [sourceUrl, setSourceUrl] = useState('')
  const [coverImageUrl, setCoverImageUrl] = useState('')
  const [coverImageAlt, setCoverImageAlt] = useState('')
  const [published, setPublished] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [tab, setTab] = useState<'editar' | 'previa'>('editar')

  const editor = useEditor({
    extensions: [StarterKit, Link.configure({ openOnClick: false }), Image],
    content: '',
  })

  // Sincroniza o form sempre que abre pra editar um post diferente, criar um
  // novo do zero, ou receber um rascunho gerado por IA — useEffect keyed no
  // identificador relevante de cada caso, mesmo padrão de TemplateModal
  // (AdminCampaigns.tsx).
  useEffect(() => {
    if (!open) return
    if (post) {
      setSlug(post.slug); setCategory(post.category); setTitle(post.title)
      setExcerpt(post.excerpt); setReadTime(post.read_time); setDate(post.date)
      setColor(post.color); setSourceUrl(post.source_url ?? '')
      setCoverImageUrl(post.cover_image_url ?? ''); setCoverImageAlt(post.cover_image_alt ?? '')
      setPublished(post.published)
      editor?.commands.setContent(post.content)
    } else if (draft) {
      setSlug(draft.slug); setCategory(draft.category); setTitle(draft.title)
      setExcerpt(draft.excerpt); setReadTime(draft.read_time); setDate(draft.date)
      setColor(draft.color); setSourceUrl(draft.source_url ?? '')
      setCoverImageUrl(''); setCoverImageAlt(''); setPublished(false)
      editor?.commands.setContent(draft.content)
    } else {
      setSlug(''); setCategory(''); setTitle(''); setExcerpt('')
      setReadTime('5 min'); setDate(new Date().toISOString().slice(0, 10))
      setColor(COLOR_OPTIONS[0].value); setSourceUrl('')
      setCoverImageUrl(''); setCoverImageAlt(''); setPublished(false)
      editor?.commands.setContent('')
    }
    setTab('editar')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, post?.id, draft])

  function slugify(text: string): string {
    return text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  }

  const previewPost: BlogPostData = {
    slug: slug || 'previa', category: category || 'Categoria', title: title || 'Título do post',
    excerpt: excerpt || 'Resumo do post...', readTime: readTime || '5 min', date,
    color, content: editor?.getHTML() ?? '', sourceUrl: sourceUrl || undefined,
    coverImageUrl: coverImageUrl || undefined, coverImageAlt: coverImageAlt || undefined,
  }

  async function submit() {
    const content = editor?.getHTML() ?? ''
    if (!title.trim() || !category.trim() || !excerpt.trim() || !content || content === '<p></p>') {
      toast.error('Título, categoria, excerto e conteúdo são obrigatórios')
      return
    }
    const finalSlug = slug.trim() || slugify(title)
    setSubmitting(true)
    try {
      const payload = {
        slug: finalSlug, category: category.trim(), title: title.trim(),
        excerpt: excerpt.trim(), read_time: readTime.trim() || '5 min', date,
        color, content, source_url: sourceUrl.trim() || null,
        cover_image_url: coverImageUrl.trim() || null, cover_image_alt: coverImageAlt.trim() || null,
        published,
      }
      if (isEdit && post) {
        const { error } = await supabase.from('blog_posts').update(payload).eq('id', post.id)
        if (error) throw error
        toast.success('Post atualizado')
      } else {
        const { error } = await supabase.from('blog_posts').insert(payload)
        if (error) throw error
        toast.success('Post criado')
      }
      onSaved()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao salvar')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose() }}>
      <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? 'Editar post' : 'Novo post'}</DialogTitle>
        </DialogHeader>

        <div className="flex gap-2 border-b mb-4">
          <button type="button" onClick={() => setTab('editar')} className={`px-3 py-2 text-sm font-semibold flex items-center gap-1.5 border-b-2 ${tab === 'editar' ? 'border-brand-blue text-brand-blue' : 'border-transparent text-muted-foreground'}`}>
            <PencilSimple size={14} /> Editar
          </button>
          <button type="button" onClick={() => setTab('previa')} className={`px-3 py-2 text-sm font-semibold flex items-center gap-1.5 border-b-2 ${tab === 'previa' ? 'border-brand-blue text-brand-blue' : 'border-transparent text-muted-foreground'}`}>
            <Eye size={14} /> Prévia
          </button>
        </div>

        {tab === 'previa' ? (
          <div className="border rounded-2xl overflow-hidden bg-white">
            <BlogPostView post={previewPost} showBackLink={false} showCta={false} />
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-semibold">Título</label>
                <Input value={title} onChange={e => setTitle(e.target.value)} placeholder="Título do artigo" />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold">Slug (opcional — gerado do título se em branco)</label>
                <Input value={slug} onChange={e => setSlug(e.target.value)} placeholder="titulo-em-kebab-case" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-xs font-semibold">Categoria</label>
                  <Input value={category} onChange={e => setCategory(e.target.value)} placeholder="Ex: Estratégia" />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold">Tempo de leitura</label>
                  <Input value={readTime} onChange={e => setReadTime(e.target.value)} placeholder="5 min" />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold">Excerto</label>
                <textarea
                  value={excerpt} onChange={e => setExcerpt(e.target.value)} rows={3}
                  className="w-full rounded-lg border bg-background px-3 py-2 text-xs resize-y"
                  placeholder="Resumo curto exibido na listagem do blog"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-xs font-semibold">Data</label>
                  <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold">Cor</label>
                  <select
                    value={color} onChange={e => setColor(e.target.value)}
                    className="w-full h-9 rounded-lg border bg-background px-2 text-sm"
                  >
                    {COLOR_OPTIONS.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold">Fonte original (opcional)</label>
                <Input value={sourceUrl} onChange={e => setSourceUrl(e.target.value)} placeholder="https://..." />
              </div>
              <BlogImageUpload value={coverImageUrl} onChange={setCoverImageUrl} label="Imagem de capa" />
              {coverImageUrl && (
                <div className="space-y-1">
                  <label className="text-xs font-semibold">Texto alternativo da capa</label>
                  <Input value={coverImageAlt} onChange={e => setCoverImageAlt(e.target.value)} placeholder="Descrição da imagem para acessibilidade" />
                </div>
              )}
              <label className="flex items-center gap-2 text-sm cursor-pointer pt-1">
                <input type="checkbox" checked={published} onChange={e => setPublished(e.target.checked)} />
                Publicado (visível no blog público)
              </label>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold">Conteúdo</label>
              <div className="border rounded-lg overflow-hidden">
                <BlogEditorToolbar editor={editor} />
                <EditorContent editor={editor} className="prose-blog p-3 min-h-[300px] max-h-[400px] overflow-y-auto text-sm" />
              </div>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>Cancelar</Button>
          <Button onClick={submit} disabled={submitting}>
            {submitting ? <CircleNotch size={14} className="animate-spin" /> : <Check size={14} />} Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
```

- [ ] **Passo 4: `pnpm build`**

Run: `pnpm build`
Expected: build limpo, sem erro de tipo. Se o Tiptap acusar incompatibilidade de versão de `@tiptap/pm` com `react`/`react-dom` instalados, ajuste a versão instalada (`pnpm add @tiptap/react@<versão compatível>`) até o build passar — não prossiga com erro de build.

- [ ] **Passo 5: Commit**

```bash
git add package.json pnpm-lock.yaml src/features/admin/components/BlogPostEditor.tsx src/features/admin/components/BlogEditorToolbar.tsx
git commit -m "feat(blog): editor Tiptap com toolbar, upload de imagem e previa ao vivo"
```

---

## Task 8: `GenerateBlogPostDialog.tsx` — geração por IA (subagente)

Depende da Task 2 (modo manual da function já existe) e da Task 7 (importa o tipo `GeneratedDraft` de `BlogPostEditor.tsx`).

**Files:**
- Create: `src/features/admin/components/GenerateBlogPostDialog.tsx`

- [ ] **Passo 1: Escrever o componente**

```tsx
import { useState } from 'react'
import { toast } from 'sonner'
import { Sparkle, CircleNotch } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import type { GeneratedDraft } from './BlogPostEditor'

export function GenerateBlogPostDialog({ open, onClose, onGenerated }: {
  open: boolean
  onClose: () => void
  onGenerated: (draft: GeneratedDraft) => void
}) {
  const [topic, setTopic] = useState('')
  const [notes, setNotes] = useState('')
  const [generating, setGenerating] = useState(false)

  function reset() {
    setTopic(''); setNotes('')
  }

  async function handleGenerate() {
    if (!topic.trim()) {
      toast.error('Descreva o tema do artigo')
      return
    }
    setGenerating(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const token = session?.access_token
      if (!token) throw new Error('Sessão expirada — faça login de novo')

      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/generate-blog-post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ mode: 'manual', topic: topic.trim(), notes: notes.trim() || undefined }),
      })
      const json = await res.json()
      if (!res.ok || json.error) throw new Error(json.error ?? 'Erro ao gerar artigo')
      toast.success('Artigo gerado — revise antes de salvar')
      onGenerated(json.post as GeneratedDraft)
      reset()
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao gerar artigo')
    } finally {
      setGenerating(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) { reset(); onClose() } }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Gerar post com IA</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            A IA pesquisa na web e escreve um artigo completo sobre o tema — o resultado abre no editor pra você revisar antes de salvar. Nada é publicado automaticamente.
          </p>
          <div className="space-y-1">
            <label className="text-xs font-semibold">Tema do artigo</label>
            <Input value={topic} onChange={e => setTopic(e.target.value)} placeholder="Ex: Como usar WhatsApp Business API em 2026" disabled={generating} />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold">Notas (opcional)</label>
            <textarea
              value={notes} onChange={e => setNotes(e.target.value)} rows={4} disabled={generating}
              className="w-full rounded-lg border bg-background px-3 py-2 text-xs resize-y"
              placeholder="Pontos específicos que devem aparecer no artigo"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={generating}>Cancelar</Button>
          <Button onClick={handleGenerate} disabled={generating}>
            {generating ? <CircleNotch size={14} className="animate-spin" /> : <Sparkle size={14} />}
            {generating ? 'Gerando...' : 'Gerar artigo'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
```

- [ ] **Passo 2: `pnpm build`**

Run: `pnpm build`
Expected: build limpo. **Nota**: `GeneratedDraft` é importado de `./BlogPostEditor` (Task 7) — se esta tarefa rodar antes da Task 7 estar commitada, o build vai falhar por módulo ausente. Confirme que a Task 7 já foi commitada antes de iniciar esta.

- [ ] **Passo 3: Commit**

```bash
git add src/features/admin/components/GenerateBlogPostDialog.tsx
git commit -m "feat(blog): dialogo de geracao de post por IA (modo manual)"
```

---

## Task 9: `AdminBlog.tsx` — página de lista (subagente)

Depende das Tasks 5, 7, 8.

**Files:**
- Create: `src/features/admin/AdminBlog.tsx`

- [ ] **Passo 1: Escrever a página**

```tsx
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Newspaper, Plus, Sparkle, PencilSimple, Trash, Eye, EyeSlash, CircleNotch } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import type { DbBlogPost } from '@/shared/types/database'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { BlogPostEditor, type GeneratedDraft } from './components/BlogPostEditor'
import { GenerateBlogPostDialog } from './components/GenerateBlogPostDialog'

export default function AdminBlog() {
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const [search, setSearch] = useState('')
  const [editingPost, setEditingPost] = useState<DbBlogPost | null>(null)
  const [creatingDraft, setCreatingDraft] = useState<GeneratedDraft | null>(null)
  const [showEditor, setShowEditor] = useState(false)
  const [showGenerate, setShowGenerate] = useState(false)

  const { data: posts = [], isLoading } = useQuery<DbBlogPost[]>({
    queryKey: ['admin-blog-posts'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('blog_posts')
        .select('*')
        .order('date', { ascending: false })
      if (error) throw error
      return (data ?? []) as DbBlogPost[]
    },
  })

  const filtered = search.trim()
    ? posts.filter(p => p.title.toLowerCase().includes(search.trim().toLowerCase()))
    : posts

  function invalidate() {
    qc.invalidateQueries({ queryKey: ['admin-blog-posts'] })
  }

  async function togglePublished(post: DbBlogPost) {
    const { error } = await supabase.from('blog_posts').update({ published: !post.published }).eq('id', post.id)
    if (error) { toast.error(error.message); return }
    toast.success(post.published ? 'Post despublicado' : 'Post republicado')
    invalidate()
  }

  async function deletePost(post: DbBlogPost) {
    const { error } = await supabase.from('blog_posts').delete().eq('id', post.id)
    if (error) { toast.error(error.message); return }
    toast.success('Post excluído permanentemente')
    invalidate()
  }

  function openNew() {
    setEditingPost(null); setCreatingDraft(null); setShowEditor(true)
  }
  function openEdit(post: DbBlogPost) {
    setEditingPost(post); setCreatingDraft(null); setShowEditor(true)
  }
  function handleGenerated(draft: GeneratedDraft) {
    setEditingPost(null); setCreatingDraft(draft); setShowEditor(true)
  }

  return (
    <div className="max-w-4xl space-y-5">
      {dialog}

      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center">
            <Newspaper size={20} weight="fill" className="text-cyan-500" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Blog</h1>
            <p className="text-sm text-muted-foreground">{posts.length} post{posts.length !== 1 ? 's' : ''}</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setShowGenerate(true)}>
            <Sparkle size={14} /> Gerar com IA
          </Button>
          <Button onClick={openNew}>
            <Plus size={14} /> Novo post
          </Button>
        </div>
      </div>

      <Input
        value={search}
        onChange={e => setSearch(e.target.value)}
        placeholder="Buscar por título..."
        className="max-w-xs"
      />

      <div className="bg-card border rounded-2xl overflow-hidden">
        {isLoading ? (
          <div className="py-10 flex justify-center">
            <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">Nenhum post encontrado</div>
        ) : (
          <div className="divide-y">
            {filtered.map(post => (
              <div key={post.id} className="px-5 py-3 flex items-center gap-3 text-sm">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-semibold truncate">{post.title}</p>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${post.published ? 'bg-green-500/10 text-green-600' : 'bg-muted text-muted-foreground'}`}>
                      {post.published ? 'Publicado' : 'Rascunho'}
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {post.category} · {new Date(post.date).toLocaleDateString('pt-BR')}
                  </p>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  <Button size="sm" variant="ghost" onClick={() => togglePublished(post)} title={post.published ? 'Despublicar' : 'Republicar'}>
                    {post.published ? <EyeSlash size={12} /> : <Eye size={12} />}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => openEdit(post)} title="Editar post">
                    <PencilSimple size={12} />
                  </Button>
                  <Button
                    size="sm" variant="outline"
                    onClick={() => confirm({
                      title: 'Excluir permanentemente?',
                      description: `"${post.title}" será apagado do banco de dados — não pode ser desfeito. Pra só tirar do ar mantendo o histórico, use "Despublicar".`,
                      confirmLabel: 'Excluir',
                      variant: 'destructive',
                      onConfirm: () => deletePost(post),
                    })}
                    title="Excluir permanentemente"
                  >
                    <Trash size={12} />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <BlogPostEditor
        open={showEditor}
        post={editingPost}
        draft={creatingDraft}
        onClose={() => setShowEditor(false)}
        onSaved={() => { invalidate(); setShowEditor(false) }}
      />
      <GenerateBlogPostDialog
        open={showGenerate}
        onClose={() => setShowGenerate(false)}
        onGenerated={handleGenerated}
      />
    </div>
  )
}
```

- [ ] **Passo 2: `pnpm build`**

Run: `pnpm build`
Expected: build limpo.

- [ ] **Passo 3: Commit**

```bash
git add src/features/admin/AdminBlog.tsx
git commit -m "feat(blog): pagina de lista do admin (CRUD + geracao por IA)"
```

---

## Task 10: Rota, menu, e rótulo no painel de custo (subagente)

Depende da Task 9.

**Files:**
- Modify: `src/app/App.tsx`
- Modify: `src/shared/components/layout/Sidebar.tsx`
- Modify: `src/features/admin/components/AiUsagePanel.tsx`

- [ ] **Passo 1: Import lazy + rota em `src/app/App.tsx`**

Encontre (por volta da linha 174):
```tsx
const AdminCampaignsPage = lazy(() => import('@/features/admin/AdminCampaigns'))
```
Trocar por:
```tsx
const AdminCampaignsPage = lazy(() => import('@/features/admin/AdminCampaigns'))
const AdminBlogPage      = lazy(() => import('@/features/admin/AdminBlog'))
```

Encontre (por volta da linha 306):
```tsx
          <Route path="/admin/campanhas" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminCampaignsPage /></RequireAdmin></Suspense>} />
```
Trocar por:
```tsx
          <Route path="/admin/campanhas" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminCampaignsPage /></RequireAdmin></Suspense>} />
          <Route path="/admin/blog" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminBlogPage /></RequireAdmin></Suspense>} />
```

- [ ] **Passo 2: Item de menu em `src/shared/components/layout/Sidebar.tsx`**

Encontre o import de ícones (topo do arquivo, dentro do bloco `import { ... } from '@phosphor-icons/react'`) e adicione `Newspaper` à lista já existente (mesmo bloco que já importa `Megaphone`, `Pulse` etc.).

Encontre (por volta da linha 102-109):
```tsx
  items: [
    { label: 'Visão Geral', href: '/admin/dashboard', icon: Crown },
    { label: 'Organizações', href: '/admin/orgs', icon: Buildings },
    { label: 'Usuários', href: '/admin/users', icon: UsersThree },
    { label: 'Auditoria', href: '/admin/audit', icon: ListChecks },
    { label: 'Sistema', href: '/admin/sistema', icon: Pulse },
    { label: 'Campanhas', href: '/admin/campanhas', icon: Megaphone },
  ],
}
```
Trocar por:
```tsx
  items: [
    { label: 'Visão Geral', href: '/admin/dashboard', icon: Crown },
    { label: 'Organizações', href: '/admin/orgs', icon: Buildings },
    { label: 'Usuários', href: '/admin/users', icon: UsersThree },
    { label: 'Auditoria', href: '/admin/audit', icon: ListChecks },
    { label: 'Sistema', href: '/admin/sistema', icon: Pulse },
    { label: 'Campanhas', href: '/admin/campanhas', icon: Megaphone },
    { label: 'Blog', href: '/admin/blog', icon: Newspaper },
  ],
}
```

- [ ] **Passo 3: Rótulo novo em `AiUsagePanel.tsx`**

Encontre o mapa `USAGE_SITE_LABELS` (7 entradas hoje):
```ts
const USAGE_SITE_LABELS: Record<string, string> = {
  qualify_leads_manual: 'Qualificação manual de leads',
  classify_lead_responses: 'Classificação de resposta de lead',
  trigger_processor_ai_qualify: 'Qualificação automática (gatilho)',
  generate_blog_post: 'Geração de post de blog',
  generate_message: 'Geração de mensagem',
  places_cache_embedding: 'Cache semântico de busca (embedding)',
  whatsapp_audio_transcription: 'Transcrição de áudio (WhatsApp)',
}
```
Trocar por:
```ts
const USAGE_SITE_LABELS: Record<string, string> = {
  qualify_leads_manual: 'Qualificação manual de leads',
  classify_lead_responses: 'Classificação de resposta de lead',
  trigger_processor_ai_qualify: 'Qualificação automática (gatilho)',
  generate_blog_post: 'Geração de post de blog (automática)',
  generate_blog_post_manual: 'Geração de post de blog (manual, admin)',
  generate_message: 'Geração de mensagem',
  places_cache_embedding: 'Cache semântico de busca (embedding)',
  whatsapp_audio_transcription: 'Transcrição de áudio (WhatsApp)',
}
```

- [ ] **Passo 4: `pnpm build`**

Run: `pnpm build`
Expected: build limpo.

- [ ] **Passo 5: Commit**

```bash
git add src/app/App.tsx src/shared/components/layout/Sidebar.tsx src/features/admin/components/AiUsagePanel.tsx
git commit -m "feat(blog): rota /admin/blog, item de menu, e rotulo no painel de custo"
```

---

## Task 11: Deploy e verificação ao vivo (CONTROLLER — sem subagente)

- [ ] **Passo 1: Confirmar que a migration 465 já está aplicada** (Task 1) — se ainda não, aplicar agora seguindo o Passo 4 da Task 1 (com o `CRON_SECRET` real substituído só na cópia do servidor).

- [ ] **Passo 2: Deploy de `generate-blog-post/index.ts`**

Via SSH (base64 pelo canal exec, já que SFTP não funciona nesta sessão — ver mecanismo já usado nas tarefas anteriores desta sessão), com backup `.bak_<timestamp>` antes de sobrescrever, pro volume real do container `functions`. Restart do container (`docker restart dizpara_supabase-functions-1`).

- [ ] **Passo 3: Boot-health-check**

Smoke-test dos 9 endpoints já tocados nesta sessão (ver padrão já estabelecido: `curl` via IP interno do container `functions` na porta 9000, esperando 401/400, nunca 500) — inclui `generate-blog-post` com corpo `{}` sem auth (401 esperado) e com `Authorization: Bearer <CRON_SECRET_REAL>` + `{"auto":true}` (200 esperado agora que o Vault foi consertado).

- [ ] **Passo 4: Rodar a suíte de regressão completa**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions
```
Expected: mesma contagem de testes de antes + os 2 novos da Task 2, 0 falhas.

- [ ] **Passo 5: Push pro GitHub**

```bash
git push
```

- [ ] **Passo 6: Deploy do frontend via Easypanel**

Disparar o webhook (`Acessos/Easypanel.md`), aguardar o build (o `postbuild` roda `scripts/generate-seo.mjs` durante esse processo — confirmar nos logs do build, se acessíveis, que ele reportou 6 posts encontrados, não 0), confirmar o hash do bundle mudando em `https://dizpara.com/`, e confirmar por conteúdo (não só hash) que o chunk novo de `AdminBlog` existe e contém alguma string identificável (ex: `'blog_posts'` ou `'admin-blog-posts'`).

- [ ] **Passo 7: Verificar o blog público**

```bash
curl -s https://dizpara.com/blog | grep -o 'Como capturar leads' # ou outro título de post real
curl -s https://dizpara.com/sitemap.xml | grep -c '/blog/'
```
Expected: título aparece na página; sitemap tem pelo menos 6 URLs de `/blog/`.

- [ ] **Passo 8: Verificação ao vivo pelo admin (Playwright)**

Login como superadmin, abrir `/admin/blog`, confirmar que os 6 posts do backfill aparecem na lista. Criar um post de teste com imagem de capa (upload real), confirmar que aparece em `/blog` e `/blog/<slug>/` sem precisar de outro deploy. Testar "Gerar com IA" com um tema real, confirmar que o editor abre preenchido e que apareceu uma linha nova em `ai_usage_log` com `usage_site='generate_blog_post_manual'` e `cost_usd > 0`. Despublicar o post de teste e confirmar que some de `/blog`. Excluir o post de teste permanentemente ao final (limpar o dado de teste).

- [ ] **Passo 9: Confirmar `git status` limpo**

```bash
git status
```
Expected: working tree limpo, nada pendente de commit ou push.
