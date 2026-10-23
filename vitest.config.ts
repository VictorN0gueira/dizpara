import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: [],
    // Placeholders — mesmo motivo do job `frontend` em ci.yml: src/shared/lib/supabase.ts
    // lança na falta deles em import.meta.env, e qualquer teste que importe algo
    // que puxe esse módulo transitivamente (ex.: app/providers/OrgContext.tsx) quebra
    // sem isso, mesmo sem nenhuma chamada de rede real acontecer.
    env: {
      VITE_SUPABASE_URL: 'https://test-placeholder.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'test-placeholder',
    },
    // supabase/functions/**/*.test.ts são testes Deno (import 'https://esm.sh/...'),
    // incompatíveis com o loader ESM do Node — vitest sempre os reportava como
    // "failed" (33 arquivos), mascarando falhas reais nos testes de src/. Essas
    // functions são cobertas por `deno test`/`deno check`, não por este runner.
    // .claude/worktrees/** são cópias isoladas do repo criadas por subagentes
    // (Agent tool, isolation:"worktree") -- quando um worktree não é limpo
    // depois do merge, o diretório físico continua dentro da árvore do repo
    // principal e o `node_modules` dele traz uma instância PRÓPRIA de
    // react/react-dom, diferente da instância carregada pelos testes do repo
    // principal -- vitest descobria os `*.test.tsx` de lá como se fossem
    // testes reais e falhava com "Invalid hook call" (dois React
    // coexistindo). Achado ao vivo em 2026-09-25 (Bloco 6b-1).
    // .worktrees/** (raiz do projeto) são os worktrees isolados criados por
    // `git worktree add` para execução paralela de planos via subagentes —
    // mesma classe de problema que `.claude/worktrees/** já documentava acima:
    // cada um tem seu próprio node_modules com instância própria de React.
    exclude: ['**/node_modules/**', '**/e2e/**', '**/supabase/functions/**', '**/.claude/worktrees/**', '**/.worktrees/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json'],
      include: ['src/shared/lib/**/*.ts'],
      exclude: ['src/shared/lib/supabase.ts', 'src/shared/lib/analytics.ts', 'src/shared/lib/sentry.ts'],
      // Piso = estado atual (44/42/48/45%) com uma margem pequena, não meta
      // artificial de 80% — o objetivo é travar REGRESSÃO (alguém apagar um
      // módulo bem testado), não perseguir um número. Sobe a cada PR que
      // adicionar teste novo; nunca desce sem justificativa no PR.
      thresholds: {
        statements: 40,
        branches: 38,
        functions: 44,
        lines: 42,
      },
    },
  },
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
})
