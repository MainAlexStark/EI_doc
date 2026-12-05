import { expect, login, PASSWORD, test } from "./fixtures";

test("неверный пароль — остаёмся на входе с понятной ошибкой", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Почта").fill("manager@ei.test");
  await page.getByLabel("Пароль", { exact: true }).fill(`${PASSWORD}-не-тот`);
  await page.getByRole("button", { name: /Войти/ }).click();
  await expect(page.locator(".login .alert")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Вход" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Разделы" })).toHaveCount(0);
});

test("менеджер входит, видит свой день и может выйти", async ({ page }) => {
  await login(page, "manager@ei.test");
  await expect(page.getByText("Петрова А. И.").first()).toBeVisible();
  await expect(page.getByText("адресов сегодня")).toBeVisible();

  // После перезагрузки сессия сохраняется.
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Разделы" })).toBeVisible();

  await page.locator(".side-me-btn").click();
  await page.getByRole("menuitem", { name: "Выйти" }).click();
  await expect(page.getByRole("heading", { name: "Вход" })).toBeVisible();
});
