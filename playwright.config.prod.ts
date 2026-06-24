import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './e2e/prod',
  fullyParallel: false,
  retries: 1,
  workers: 1,
  reporter: [['html', { outputFolder: 'playwright-report-prod', open: 'never' }], ['list']],
  use: {
    baseURL: 'https://dizpara.com',
    trace: 'retain-on-failure',
    screenshot: 'on',
    video: 'retain-on-failure',
    actionTimeout: 20_000,
    navigationTimeout: 30_000,
  },
  projects: [
    {
      name: 'setup',
      testMatch: '**/auth.setup.ts',
    },
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        storageState: 'e2e/prod/.auth/state.json',
      },
      dependencies: ['setup'],
    },
  ],
})
