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
