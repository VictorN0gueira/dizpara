# Blog CMS no Admin — Design

## Contexto

O blog público (`src/features/legal/Blog.tsx`, `BlogPost.tsx`) já lê de uma tabela real (`blog_posts`, migration 095) via REST direto — o array `posts` hardcoded nesses arquivos só serve de fallback (evita flash antes do fetch responder, ou se o fetch falhar). Não existe hoje nenhuma tela de admin pra gerenciar esses posts — a única forma de escrever na tabela é a Edge Function `generate-blog-post`, que roda sozinha via cron semanal (`pg_cron`), pesquisa um assunto qualquer via `web_search_preview` da OpenAI, escreve o artigo e publica direto, sem revisão humana.

Dois achados reais durante a investigação, que este trabalho corrige por afetarem diretamente o objetivo:

1. **A tabela `blog_posts` está vazia em produção.** O cron reporta "sucesso" toda semana há pelo menos um mês, mas a função `trigger_blog_post()` (PL/pgSQL) autentica com um segredo `cron_secret` que **não existe no Vault** — cai num valor hardcoded que não bate com o `CRON_SECRET` real configurado na Edge Function (confirmado ao vivo: chamada de teste com o valor hardcoded devolve 401). Toda chamada recebe 401 antes de chegar no código que gera e salva o post — silenciosamente, sem nenhum registro de erro (a function não usa `logError`). O blog exibido hoje é 100% o array estático de fallback.
2. **`scripts/generate-seo.mjs`** (sitemap.xml + snapshots estáticos pra crawler de rede social, rodando no `postbuild`) tem um array `BLOG_POSTS` duplicado à mão do array de `Blog.tsx`, com um comentário do próprio autor admitindo a limitação: *"Posts publicados via banco não geram snapshot próprio nem entram no sitemap ainda"*. Um post só na tabela é invisível pro Google e pros cards de compartilhamento.

## Objetivo

Dar ao superadmin uma tela completa em `/admin/blog` pra criar, editar, despublicar/republicar e excluir posts do blog — com editor de texto rico (links, imagens, formatação), upload de imagem de capa, prévia ao vivo idêntica à página pública, e geração de rascunho por IA a partir de um tema dado (contabilizado no monitor de custo de IA já existente). E fazer disso a fonte real e única do blog público, corrigindo os dois achados acima no processo.

### Fora de escopo

- Multiautor/permissão granular — é `is_platform_admin()`, igual todo o resto do `/admin`.
- Comentários, categorias dinâmicas geridas em tela própria (categoria continua um campo de texto livre, como já é).
- Agendamento de publicação futura (publica na hora ou fica rascunho).
- Editor colaborativo em tempo real (um admin por vez, sem lock otimista — risco aceito, mesmo nível de um CMS pequeno).
- Histórico de versões/revisões do conteúdo.

## Arquitetura de dados

### Migration nova: correções + schema

```sql
-- 1) Conserta o cron quebrado: grava o CRON_SECRET real no Vault, no nome
-- que trigger_blog_post() já espera. Mesma mecânica de outros segredos de
-- cron do projeto (storage_supabase_url etc.) — só que este nunca foi
-- inserido, então a function sempre usava o fallback hardcoded errado.
SELECT vault.create_secret(
  '<CRON_SECRET real, obtido do ambiente da função no momento da migration>',
  'cron_secret',
  'Segredo usado por trigger_blog_post() pra autenticar em generate-blog-post'
);

-- 2) Novas colunas em blog_posts — imagem de capa
ALTER TABLE public.blog_posts
  ADD COLUMN IF NOT EXISTS cover_image_url text,
  ADD COLUMN IF NOT EXISTS cover_image_alt text;

-- 3) CRUD direto do admin — mesmo padrão de platform_campaign_templates
-- (migration 442): RLS é a única defesa real, sem RPC intermediária.
CREATE POLICY "platform_admins_manage_blog_posts" ON public.blog_posts
  FOR ALL USING (is_platform_admin()) WITH CHECK (is_platform_admin());

GRANT INSERT, UPDATE, DELETE ON public.blog_posts TO authenticated;
-- SELECT já é concedido a anon/authenticated desde a migration 095 (a
-- policy "Public read blog_posts" já filtra published=true pra quem não é
-- admin; a nova policy acima libera SELECT de tudo, incluindo rascunhos,
-- só pra is_platform_admin()).

-- updated_at automático (a coluna existe desde 095 mas nada a atualizava)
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

-- 4) Backfill: os 6 posts hoje hardcoded em Blog.tsx viram linhas reais
-- (conteúdo idêntico, copiado verbatim) — a partir de agora blog_posts é a
-- ÚNICA fonte, sem fallback estático desatualizado.
INSERT INTO public.blog_posts (slug, category, title, excerpt, read_time, date, color, content, source_url, published)
VALUES
  ('como-capturar-leads-google-maps', 'Captura de Leads', '...', '...', '5 min', '2026-05-12', '#09C0E0', '<p>...</p>', 'https://support.google.com/business/answer/2911801', true),
  -- ... as outras 5, conteúdo integral copiado de Blog.tsx (ver plano — texto
  -- completo não repetido aqui por tamanho)
ON CONFLICT (slug) DO NOTHING;

-- 5) Bucket de imagem público (padrão de "avatars", migration 018 — NÃO o
-- padrão de "platform-campaign-media", que é privado e só admin lê; blog é
-- conteúdo público, qualquer visitante precisa ver a imagem).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('blog-media', 'blog-media', true, 10485760, ARRAY['image/jpeg','image/png','image/gif','image/webp'])
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "blog_media_admin_write" ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (bucket_id = 'blog-media' AND is_platform_admin());
CREATE POLICY "blog_media_admin_update" ON storage.objects
  FOR UPDATE TO authenticated USING (bucket_id = 'blog-media' AND is_platform_admin());
CREATE POLICY "blog_media_admin_delete" ON storage.objects
  FOR DELETE TO authenticated USING (bucket_id = 'blog-media' AND is_platform_admin());
CREATE POLICY "blog_media_public_read" ON storage.objects
  FOR SELECT TO public USING (bucket_id = 'blog-media');

-- 6) Novo usage_site pro monitor de custo de IA (migration 464) — distingue
-- geração manual (admin, sob demanda) da automática (cron semanal) no
-- painel /admin/sistema.
ALTER TABLE public.ai_usage_log DROP CONSTRAINT ai_usage_log_usage_site_check;
ALTER TABLE public.ai_usage_log ADD CONSTRAINT ai_usage_log_usage_site_check
  CHECK (usage_site IN (
    'qualify_leads_manual', 'classify_lead_responses', 'trigger_processor_ai_qualify',
    'generate_blog_post', 'generate_message', 'places_cache_embedding',
    'whatsapp_audio_transcription', 'generate_blog_post_manual'
  ));
```

O `vault.create_secret` do item 1 precisa do valor real do `CRON_SECRET` — a implementação lê isso do ambiente da própria Edge Function em produção (via SSH, não fica hardcoded na migration versionada).

## Backend: geração por IA (extensão de `generate-blog-post`)

A function já existente ganha um segundo modo, sem tocar no que já funciona pro cron:

- **Modo cron (inalterado):** `Authorization: Bearer <SERVICE_ROLE_KEY ou CRON_SECRET>`, `{"auto": true}` — pesquisa um tema sozinha, escreve, publica, roda a rotação de `MAX_PUBLISHED`.
- **Modo manual (novo):** `Authorization: Bearer <JWT do admin logado>`, body `{"mode": "manual", "topic": string, "notes"?: string}`. Usa `requireAdmin()` (helper já existente em `_shared/admin-auth.ts` — valida JWT + `is_platform_admin()`, mesmo helper usado por outras ações administrativas sensíveis do projeto) em vez do gate `SERVICE_ROLE_KEY`/`CRON_SECRET`. O prompt muda de "escolha um assunto em alta" pra "escreva sobre exatamente este tema", mas continua usando `web_search_preview` pra trazer dados/fontes reais — só que sobre o tema dado, não um sorteado.
- **Diferença crucial: o modo manual NÃO grava em `blog_posts`.** Devolve o post gerado (título, slug sugerido, excerto, conteúdo HTML, `source_url`) na resposta HTTP, pro admin revisar/editar no formulário antes de decidir salvar — evita rascunho fantasma se o admin gerar de novo por não ter gostado do resultado. Salvar é uma ação separada e explícita (INSERT normal em `blog_posts` pelo frontend, coberto pela RLS acima). Também não roda a rotação de `MAX_PUBLISHED` (isso só faz sentido pro fluxo de auto-publicação do cron).
- **Custo:** loga via `logAiUsage` com `usageSite: 'generate_blog_post_manual'` (em vez de `'generate_blog_post'`), `orgId: null` (ação de plataforma, sem org — mesmo raciocínio do modo cron), `model: 'gpt-4o'`.

## Frontend: `/admin/blog`

Nova rota lazy (`RequireAdmin`, mesmo padrão de `/admin/sistema`/`/admin/campanhas`), novo item "Blog" no menu do superadmin (`Sidebar.tsx`).

- **Lista:** tabela com todos os posts (publicados e rascunhos, com badge de status), busca por título, botão "Novo post" e "Gerar com IA".
- **"Gerar com IA":** abre um diálogo pedindo tema + notas opcionais, chama o modo manual da function, e ao voltar abre o editor já preenchido com o resultado — pronto pra revisar antes de salvar.
- **Editor** (criação e edição usam o mesmo formulário): campos de título/categoria/excerto/data/cor/fonte, upload de imagem de capa (arquivo ou link — mesmo padrão de "upload ou link externo" já usado nos anexos de template de campanha) com campo de texto alternativo, e o corpo do artigo num editor **Tiptap** (`@tiptap/react` + `starter-kit` + extensões `Link` e `Image`) com toolbar: negrito, itálico, títulos H2/H3, lista, citação, link, imagem inline (mesmas duas opções de upload/link do campo de capa).
- **Prévia ao vivo:** aba ao lado do editor que renderiza o post exatamente como a página pública mostraria. Pra garantir que "exatamente" seja literal (não uma aproximação que pode divergir), extraio o corpo de `BlogPost.tsx` (cabeçalho + `DOMPurify.sanitize` + `dangerouslySetInnerHTML` + estilos) pra um componente compartilhado `BlogPostView.tsx`, que passa a ser importado tanto pela página pública quanto pela prévia do admin.
- **Ações da lista:** "Despublicar"/"Republicar" (`UPDATE ... SET published = ...`) e "Excluir permanentemente" (`DELETE`, com confirmação — ação secundária, distinta do botão principal de despublicar).

## Conexão com a landing (fecha o "contato direto" pedido)

- `Blog.tsx`/`BlogPost.tsx`: removido o array `posts` e toda lógica de fallback pra ele — o estado inicial vira lista vazia / post nulo, e a UI já tem tratamento de carregamento (`ready`/`loading`) que cobre esse intervalo sem tela quebrada.
- `scripts/generate-seo.mjs`: o array `BLOG_POSTS` hardcoded é substituído por uma chamada `fetch` real pra `blog_posts` (mesmo endpoint REST público que o frontend já usa) no momento do `postbuild` — sitemap.xml e os snapshots estáticos por post passam a refletir o que está de fato publicado no banco, sem precisar copiar nada à mão nunca mais.
- Imagem de capa (`cover_image_url`), quando definida, substitui o `og-image.png` genérico no Open Graph daquele post específico (`BlogPost.tsx`'s `useMeta`) e no snapshot gerado pelo script de SEO.

## Segurança

- Toda escrita em `blog_posts`/`blog-media` passa por `is_platform_admin()` — RLS na tabela, RLS no bucket. Mesmo modelo de `platform_campaign_templates`.
- Conteúdo HTML do editor é gravado como veio do Tiptap (que só produz as tags que sua própria toolbar permite — não é um textarea livre) e, na leitura pública, continua passando pelo `DOMPurify.sanitize()` já existente em `BlogPost.tsx`/`BlogPostView.tsx` antes de qualquer `dangerouslySetInnerHTML` — defesa em profundidade já presente, sem necessidade de sanitização adicional no caminho de escrita (autor confiável: só superadmin escreve).
- Modo manual de geração por IA usa `requireAdmin()` (JWT + `is_platform_admin()`), nunca aceita `CRON_SECRET` como credencial de admin nem vice-versa — os dois modos de auth continuam mutuamente exclusivos.
- Upload de imagem: `allowed_mime_types` restrito a formatos de imagem, `file_size_limit` de 10MB no bucket — mesma proteção de custo/abuso já usada em `avatars`.

## Testes

- `_shared` (Deno): teste do branch novo de `generate-blog-post` — modo manual monta o prompt certo a partir de `topic`/`notes`, não chama a rotação de `MAX_PUBLISHED`, não grava em `blog_posts`, loga `usage_site: 'generate_blog_post_manual'`.
- Frontend (Vitest): `BlogPostView.tsx` renderiza igual a partir do mesmo objeto de post (garante que a prévia do admin e a página pública nunca divergem por acidente).
- Migration: dry-run `BEGIN;`/`ROLLBACK;` de praxe; confirmar ao vivo que os 6 posts entraram certos e que o cron dispara 200 (não mais 401) na próxima execução manual de teste.
- Verificação ao vivo pós-deploy: criar um post de teste pelo admin (com imagem), confirmar que aparece em `/blog` e `/blog/<slug>/` na hora; gerar um rascunho por IA de verdade e confirmar linha nova em `ai_usage_log` com `usage_site='generate_blog_post_manual'` e custo > 0; disparar `generate-blog-post` manualmente com o `CRON_SECRET` real e confirmar 200 (conserto do cron).

## Resumo do que muda

- 1 migration: conserto do Vault, 2 colunas novas, RLS de CRUD, bucket `blog-media` + suas 4 policies, backfill dos 6 posts, trigger de `updated_at`, ampliação do `CHECK` de `ai_usage_log`.
- `generate-blog-post/index.ts`: modo manual novo, reaproveitando o motor de geração já existente.
- `_shared/ai-pricing.ts`/`AiUsagePanel.tsx`: nenhuma mudança de lógica — só o rótulo novo do `usage_site` no mapa de labels.
- Frontend: rota + página `/admin/blog` nova, editor Tiptap, componente `BlogPostView.tsx` compartilhado (extraído de `BlogPost.tsx`), `Blog.tsx`/`BlogPost.tsx` perdem o array estático.
- `scripts/generate-seo.mjs`: busca posts do banco em vez de array hardcoded.
