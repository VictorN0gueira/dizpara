import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: [],
    // supabase/functions/**/*.test.ts são testes Deno (import 'https://esm.sh/...'),
    // incompatíveis com o loader ESM do Node — vitest sempre os reportava como
    // "failed" (33 arquivos), mascarando falhas reais nos testes de src/. Essas
    // functions são cobertas por `deno test`/`deno check`, não por este runner.
    exclude: ['**/node_modules/**', '**/e2e/**', '**/supabase/functions/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json'],
      include: ['src/lib/**/*.ts'],
      exclude: ['src/lib/supabase.ts', 'src/lib/analytics.ts', 'src/lib/sentry.ts'],
    },
  },
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
})
