// Espelho server-side (Deno) de src/shared/lib/planFeatures.ts -- Bloco E,
// Task 4 do plano docs/superpowers/plans/2026-09-20-whatsapp-oficial-bloco-e-qualidade-custo.md.
//
// Por que uma cópia em vez de importar o arquivo do frontend: não existe
// nenhum precedente neste projeto de Edge Function (Deno) importando de
// src/shared/ (árvore do Vite) -- confirmado por grep em todo
// supabase/functions/ antes de escrever este arquivo. Deno e o bundler do
// Vite resolvem módulos de formas diferentes; importar através da fronteira
// arriscaria quebrar o deploy da função sem nenhum precedente que garanta
// que funciona. Em vez de replicar a PLAN_FEATURE_MATRIX inteira (que tem
// ~26 linhas, a maioria irrelevante aqui), este arquivo copia só a decisão
// booleana desta feature específica.
//
// ATENÇÃO -- os dois arquivos precisam ser mantidos em sync manualmente:
// se a elegibilidade de plano do canal oficial mudar em
// src/shared/lib/planFeatures.ts (canUseOfficialWhatsApp), replicar a
// mesma mudança aqui. Mesma classe de duplicação já documentada no
// CLAUDE.md pra preço de plano (múltiplas fontes sem constante
// compartilhada) -- aceitável aqui por ser um único valor booleano por
// plano, não um dado que muda com frequência.

const ELIGIBLE_PLANS = new Set(['inicial', 'pro', 'business'])

export function canUseOfficialWhatsApp(plan: string | null | undefined): boolean {
  if (!plan) return false
  return ELIGIBLE_PLANS.has(plan)
}
