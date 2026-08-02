import { defineConfig, devices } from '@playwright/test'

// Fase 18.6 (MÉDIO): os specs de e2e/prod/ rodam contra produção real
// (dizpara.com) sem projeto separado nem tag — antes desta correção,
// `pnpm test:e2e` (que roda TODO o testDir, incluindo prod/) podia disparar
// ações reais contra produção por engano, misturado com specs locais que
// esperam localhost:5173. Fix: dois projetos com testMatch mutuamente
// exclusivos — `chromium` (padrão, local, usa o webServer local) ignora
// e2e/prod/**; `prod` (baseURL real, sem webServer local) só roda o que está
// em e2e/prod/**. `pnpm test:e2e` continua rodando só o projeto local por
// padrão (nenhum script existente muda de comportamento); rodar contra
// produção agora exige `--project=prod` explícito.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: 'list',
  projects: [
    {
      name: 'chromium',
      testIgnore: ['**/prod/**'],
      use: {
        ...devices['Desktop Chrome'],
        baseURL: 'http://localhost:5173',
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
      },
    },
    {
      name: 'prod',
      testMatch: ['**/prod/**'],
      use: {
        ...devices['Desktop Chrome'],
        baseURL: 'https://dizpara.com',
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
      },
    },
  ],
  webServer: {
    command: 'pnpm dev',
    url: 'http://localhost:5173',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
