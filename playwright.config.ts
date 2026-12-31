import { defineConfig } from '@playwright/test'
const baseURL = process.env.VERITY_TEST_SERVER
if (!baseURL) throw Error('Run npm run test:e2e to create an isolated test database.')

// Build with npm run build first. Never reuse a running workspace server.
export default defineConfig({
  testDir: './tests',
  outputDir: 'test-results',
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 12_000 },
  use: {
    browserName: 'chromium',
    channel: 'chrome',
    baseURL,
    viewport: { width: 1440, height: 960 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
})
