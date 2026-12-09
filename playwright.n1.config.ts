import { defineConfig, devices } from '@playwright/test';

// N1 回归专用配置：不用 globalSetup（测试自己 API 登录，全文件只登录
// 2 次，在 auth:login 10 次/10 分钟桶内；不要与其它登录测试同窗口跑）。
// 运行：npx playwright test -c playwright.n1.config.ts --project=desktop
export default defineConfig({
  testDir: './e2e',
  timeout: 60000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'retain-on-failure',
    launchOptions: {
      executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`,
      args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    },
  },
  projects: [
    {
      name: 'desktop',
      testMatch: /n1\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
  ],
});
