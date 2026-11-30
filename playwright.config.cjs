'use strict'

const { defineConfig, devices } = require('@playwright/test')

module.exports = defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.cjs',
  outputDir: './e2e/resultados',
  timeout: 30_000,
  expect: { timeout: 7_000 },
  // Cada teste sobe o próprio servidor e banco temporário, então rodar em paralelo é seguro.
  fullyParallel: true,
  workers: process.env.CI ? 2 : undefined,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: [['list'], ['html', { open: 'never', outputFolder: './e2e/relatorio' }]],
  use: {
    ...devices['Desktop Chrome'],
    locale: 'pt-BR',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Câmera e microfone falsos para exercitar o teste de equipamentos do painel médico.
    permissions: ['camera', 'microphone'],
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    },
  },
})
