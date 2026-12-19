import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests/storybook',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:6006',
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'light',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  expect: {
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      maxDiffPixels: 0
    }
  },
  webServer: [
    {
      command:
        'node node_modules/sirv-cli/bin.js storybook-static --port 6006 --single --host 127.0.0.1',
      url: 'http://127.0.0.1:6006',
      reuseExistingServer: false,
      timeout: 120_000
    },
    {
      command:
        'vp build && vp preview --host 127.0.0.1 --port 5174 --strictPort',
      env: {
        VITE_SUPABASE_URL: 'https://playwright.supabase.invalid',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'test-only',
        SUPABASE_URL: '',
        SUPABASE_SECRET_KEY: ''
      },
      url: 'http://127.0.0.1:5174',
      reuseExistingServer: false,
      timeout: 120_000
    }
  ],
  projects: [
    ...(['chromium', 'firefox', 'webkit'] as const).map((browserName) => ({
      name: `app-${browserName}`,
      testDir: './tests/app',
      testMatch: /hydration\.e2e\.ts/,
      use: {
        browserName,
        baseURL: 'http://127.0.0.1:5174'
      }
    })),
    {
      name: 'visual-chromium',
      testMatch: /visual\.e2e\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1
      }
    },
    {
      name: 'visual-firefox',
      testMatch: /visual\.e2e\.ts/,
      grep: /@cross-browser-visual/,
      use: {
        ...devices['Desktop Firefox'],
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1
      }
    },
    {
      name: 'visual-webkit',
      testMatch: /visual\.e2e\.ts/,
      grep: /@cross-browser-visual/,
      use: {
        ...devices['Desktop Safari'],
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1
      }
    },
    {
      name: 'behavior-chromium',
      testMatch: /behavior\.e2e\.ts/,
      use: { ...devices['Desktop Chrome'] }
    },
    {
      name: 'behavior-firefox',
      testMatch: /behavior\.e2e\.ts/,
      use: { ...devices['Desktop Firefox'] }
    },
    {
      name: 'behavior-webkit',
      testMatch: /behavior\.e2e\.ts/,
      use: { ...devices['Desktop Safari'] }
    }
  ]
})
