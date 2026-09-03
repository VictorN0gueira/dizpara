// index.ts roda Deno.serve() no top-level (exige --allow-net, fora do comando
// padrão de suíte do projeto), então importamos a função pura direto de
// _shared/blog-usage-site.ts em vez do módulo inteiro da Edge Function.
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { resolveBlogUsageSite } from '../_shared/blog-usage-site.ts'

Deno.test('generate-blog-post manual mode - usage_site correto pro modo manual', () => {
  assertEquals(resolveBlogUsageSite(true), 'generate_blog_post_manual')
})

Deno.test('generate-blog-post manual mode - usage_site correto pro modo cron', () => {
  assertEquals(resolveBlogUsageSite(false), 'generate_blog_post')
})
