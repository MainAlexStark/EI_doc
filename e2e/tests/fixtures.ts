import { test as base, expect, type Page } from "@playwright/test";

export const PASSWORD = "demo12345";

// Любая непойманная ошибка в браузере роняет сценарий: те же ошибки в бою
// уходят в мониторинг (src/errorReport.ts), здесь их видно до выкатки.
export const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(`${error.name}: ${error.message}`));
    await use(page);
    expect(errors, "ошибки JavaScript на странице").toEqual([]);
  },
});

export { expect };

export async function login(page: Page, email: string) {
  await page.goto("/");
  await page.getByLabel("Почта").fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: /Войти/ }).click();
  await expect(page.getByRole("navigation", { name: "Разделы" })).toBeVisible();
}

export async function openSection(page: Page, key: string) {
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, key);
}
