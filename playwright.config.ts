import { existsSync } from 'node:fs'
import path from 'node:path'
import { defineConfig } from '@playwright/test'

// Credenciales locales de QA (ignorado por git, ver .gitignore `.env.*.local`).
const e2eEnvFile = path.join(__dirname, '.env.e2e.local')
if (!process.env.E2E_LOCAL_FIXTURES && existsSync(e2eEnvFile)) process.loadEnvFile(e2eEnvFile)

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:3000'
const target = new URL(baseURL)
const isLocalTarget = target.hostname === 'localhost' || target.hostname === '127.0.0.1'

if (!isLocalTarget && (process.env.E2E_ENV !== 'staging' || process.env.E2E_STAGING_HOSTNAME !== target.hostname)) {
  throw new Error(
    'E2E remoto bloqueado: usa E2E_ENV=staging y E2E_STAGING_HOSTNAME coincidente; nunca ejecutes contra producción.',
  )
}

export default defineConfig({
  testDir: './e2e',
  globalSetup: process.env.E2E_LOCAL_FIXTURES ? './e2e/helpers/local-accounts.ts' : undefined,
  forbidOnly: !!process.env.CI,
  fullyParallel: true,
  // Las sesiones con MFA comparten cuenta y se invalidan al cambiar de dispositivo.
  projects: [
    { name: 'admin', testMatch: ['**/admin-*.spec.ts', '**/broadcast.spec.ts'], workers: 1, fullyParallel: false },
    { name: 'general', testIgnore: ['**/admin-*.spec.ts', '**/broadcast.spec.ts'] },
    ...(isLocalTarget && process.env.E2E_CRASH_MARKER
      ? [{ name: 'recuperacion', testMatch: '**/caida-servidor.e008.ts', workers: 1 }]
      : []),
  ],
  retries: 0,
  workers: process.env.CI ? 1 : undefined,
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL,
    trace: 'off',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  reporter: process.env.CI ? [['dot'], ['html', { open: 'never' }]] : [['list']],
})
