import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 60000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  // 登录限流 10 次/10 分钟：globalSetup 先 HTTP 登录一次写 storageState，
  // 各用例复用会话，不再每测一登（见 e2e/global.setup.ts）。
  globalSetup: './e2e/global.setup.ts',
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'retain-on-failure',
    storageState: './e2e/.auth/alice.json',
    // Full Chromium 1254 (headless-shell download failed via proxy); use the
    // full build explicitly so headless runs do not depend on the shell build.
    launchOptions: {
      executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`,
      args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], // tests run as root in this sandbox
    },
  },
  projects: [
    {
      name: 'desktop',
      // Phase 2 specs wired in by the coordinator (groups / bots-stickers /
      // channel-stats / calls); calls.spec.ts carries its own fake-media
      // launch args via test.use inside the file.
      testMatch: /chat\.spec\.ts|telegram-1b\.spec\.ts|login\.spec\.ts|groups\.spec\.ts|bots-stickers\.spec\.ts|channel-stats\.spec\.ts|calls\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'mobile',
      use: {
        // iPhone-sized viewport without devices['iPhone 13'] (its
        // defaultBrowserType:'webkit' breaks the chromium launch here).
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      },
      testMatch: /mobile\.spec\.ts|telegram-1b\.spec\.ts/,
    },
  ],
  webServer: {
    // Production build: the custom dev server (server.js + Turbopack) does not
    // hydrate reliably in this sandbox (see KNOWN_ISSUES.md); the production
    // build hydrates correctly, so E2E runs against it.
    command: 'npm run build && NODE_ENV=production node --import tsx server.js',
    url: 'http://localhost:3000',
    reuseExistingServer: false,
    timeout: 180000,
  },
});
