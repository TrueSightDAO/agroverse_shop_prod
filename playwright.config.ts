import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright configuration for Agroverse.shop consistency tests
 */
export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  fullyParallel: false, // Run sequentially to avoid conflicts
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0, // No retries locally to see failures immediately
  workers: 1, // Single worker for better console output and debugging
  timeout: 60000, // 60 second timeout per test
  reporter: process.env.CI 
    ? [['html'], ['github'], ['list']] // GitHub Actions format + HTML report + list
    : [['list'], ['html']], // Local: list (console) + HTML report
  
  use: {
    // Priority: BASE_URL env var > CI check > localhost:8000
    // For local testing, always use localhost:8000 unless BASE_URL is explicitly set
    baseURL: process.env.BASE_URL 
      ? process.env.BASE_URL
      : (process.env.CI && process.env.GITHUB_ACTIONS === 'true'
          ? (process.env.GITHUB_REPOSITORY === 'TrueSightDAO/agroverse_shop_prod'
              ? 'https://www.agroverse.shop' // Production repo → production URL
              : 'https://beta.agroverse.shop') // Beta repo → beta URL
          : 'http://localhost:8000'), // Local development server (default)
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    // Default to headless mode unless HEADED=true is explicitly set
    headless: process.env.HEADED !== 'true',
    viewport: { width: 1920, height: 1080 },
    // Increase timeout for CI (network may be slower)
    actionTimeout: process.env.CI ? 30000 : 10000,
    navigationTimeout: process.env.CI ? 60000 : 30000,
  },

  projects: [
    {
      name: 'chromium',
      // The WebKit-only guard spec must NOT run here: it asserts
      // navigator.vendor === 'Apple Computer, Inc.', which is false on Chromium
      // by definition. Without this ignore it is collected by BOTH projects and
      // fails CI on the default engine.
      testIgnore: /kan-234-webview-webkit\.spec\.ts/,
      use: { 
        ...devices['Desktop Chrome'],
        // Default to headless mode unless HEADED=true is explicitly set
        headless: process.env.HEADED !== 'true',
      },
    },
    {
      // Genuine WebKit ENGINE coverage for the auth / mobile-gate spec only.
      //
      // Scoped on purpose. The other 28 specs drive the LIVE beta site and are
      // not network-stubbed, so running them under a second engine would fail
      // for reasons that have nothing to do with this change. This spec stubs
      // Edgar with page.route, so it is engine-agnostic by construction.
      //
      // Why it matters: the device tests in this spec override the USER AGENT,
      // so a "mobile Safari" test can run on Chromium and look green while the
      // label lies. This project makes the engine real, and the spec asserts
      // navigator.vendor to prove it -- a value a UA override cannot fake.
      name: 'webkit-auth',
      testMatch: /kan-234-webview-webkit\.spec\.ts/,
      use: {
        ...devices['iPhone 13'],
        headless: process.env.HEADED !== 'true',
      },
    },
  ],

  // Local development server - start when not in actual GitHub Actions CI
  // Can be disabled by setting START_SERVER=false
  webServer: (process.env.CI && process.env.GITHUB_ACTIONS === 'true') || process.env.START_SERVER === 'false' ? undefined : {
    command: 'python3 -m http.server 8000 --bind 127.0.0.1',
    port: 8000,
    reuseExistingServer: true, // Reuse if already running (local only)
    timeout: 120000, // 2 minutes to start server
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
