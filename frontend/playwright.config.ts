import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

/*
 * Run `npm run build` first: the dashboards are tested as the Python service serves them.
 * That service starts here with an empty database in a temporary folder.
 * E2E_PYTHON  the interpreter that has requirements.txt installed (default: python3)
 * E2E_CHROME  a Chromium binary to use instead of Playwright's own
 */
process.env.E2E_RUNTIME ??= mkdtempSync(join(tmpdir(), 'ecopark-e2e-'))
const executablePath = process.env.E2E_CHROME || undefined

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  use: { headless: true, launchOptions: { executablePath } },
  projects: [
    { name: 'live', testMatch: 'app.spec.ts', use: { baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5173' } },
    { name: 'dashboards', testMatch: 'dashboards.spec.ts', use: { baseURL: 'http://127.0.0.1:8141' } },
    { name: 'console', testMatch: 'console.spec.ts', use: { baseURL: 'http://127.0.0.1:5191' } },
  ],
  webServer: [
    {
      command: `${process.env.E2E_PYTHON || 'python3'} -m uvicorn backend.local:app --port 8141`,
      cwd: '..',
      url: 'http://127.0.0.1:8141/',
      env: { ECOPARK_RUNTIME_DIR: process.env.E2E_RUNTIME },
      timeout: 90_000,
    },
    {
      command: 'npx vite --host 127.0.0.1 --port 5191 --strictPort',
      url: 'http://127.0.0.1:5191/',
      env: { VITE_SUPABASE_URL: 'http://supabase.test', VITE_SUPABASE_PUBLISHABLE_KEY: 'test', VITE_ECOPARK_DASHBOARDS: '', VITE_SITE_CODE: 'CCP-01' },
    },
  ],
})
