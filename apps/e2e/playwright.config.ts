import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';

/**
 * Testes de ponta a ponta: sobem a aplicação compilada (API + frontend, como em produção)
 * contra um banco próprio e usam um navegador de verdade.
 *
 * Antes: `pnpm build` e um banco vazio em E2E_DATABASE_URL.
 */
const PORT = 3399;
export const OUTBOX_DIR = path.resolve(import.meta.dirname, '.outbox');
const apiDir = path.resolve(import.meta.dirname, '../api');

export default defineConfig({
  testDir: './tests',
  globalSetup: './tests/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'celular', use: { ...devices['Pixel 7'] }, testMatch: /mobile\.spec\.ts/ },
  ],
  webServer: {
    command: 'node dist/db/migrate.js && node dist/server.js',
    cwd: apiDir,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      NODE_ENV: 'development',
      PORT: String(PORT),
      APP_URL: `http://localhost:${PORT}`,
      DATABASE_URL: process.env.E2E_DATABASE_URL ?? 'postgres://zelo:zelo@localhost:5432/zelo_e2e',
      WEB_DIST_DIR: '../web/dist',
      STORAGE_DIR: path.resolve(import.meta.dirname, '.storage'),
      MAIL_OUTBOX_DIR: OUTBOX_DIR,
      JOBS_ENABLED: 'false',
      // A suíte cria uma conta por teste, mais do que o limite de cadastros por minuto.
      RATE_LIMIT_DISABLED: 'true',
      LOG_LEVEL: 'warn',
    },
  },
});
