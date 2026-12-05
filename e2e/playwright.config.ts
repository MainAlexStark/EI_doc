import { defineConfig, devices } from "@playwright/test";

// Сквозные сценарии кабинета: Django с демо-базой + собранный фронт, см. serve.sh.
// Локально: cd e2e && npm ci && npx playwright install chromium && PYTHON=../.venv/bin/python npx playwright test
const PORT = Number(process.env.PORT ?? 8000);

export default defineConfig({
  testDir: "./tests",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1, // одна SQLite-база на все сценарии
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: "ru-RU",
    timezoneId: "Europe/Kirov",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1400, height: 900 } } }],
  webServer: {
    command: "./serve.sh",
    url: `http://127.0.0.1:${PORT}/healthz`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    stdout: "ignore",
    stderr: process.env.CI ? "pipe" : "ignore",
  },
});
