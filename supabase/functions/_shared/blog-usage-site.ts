// Função pura extraída pra ser testável sem importar o módulo inteiro de
// generate-blog-post/index.ts — esse index.ts roda Deno.serve() no top-level,
// o que exige --allow-net (fora do comando padrão de suíte do projeto,
// que roda só com --allow-env) e faria o teste falhar tentando abrir porta de
// verdade. Mantendo essa função aqui, tanto index.ts quanto o teste importam
// a implementação real, sem duplicar lógica solta.
export function resolveBlogUsageSite(isManualMode: boolean): 'generate_blog_post' | 'generate_blog_post_manual' {
  return isManualMode ? 'generate_blog_post_manual' : 'generate_blog_post'
}
