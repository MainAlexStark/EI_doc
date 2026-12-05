import { expect, login, openSection, test } from "./fixtures";

test("приёмка: заказчик сдал прибор — карточка появилась на доске", async ({ page }) => {
  await login(page, "manager@ei.test");
  await openSection(page, "intake");

  await page.getByRole("button", { name: /^Приёмка/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Новая приёмка")).toBeVisible();

  await dialog.getByRole("button", { name: "ООО «ТеплоСервис»" }).click();
  await dialog.getByLabel("Кто сдал").fill("Механик Сквозной");

  const type = dialog.getByPlaceholder("Начните: СГВ, ВСКМ, 12345-06…");
  await type.click();
  await type.pressSequentially("СХВ");
  await dialog.locator(".it-suggest").getByRole("option").first().click();
  await dialog.getByPlaceholder("номер или сканер").fill("E2E-0001");

  await dialog.getByRole("button", { name: /^Принять · 1/ }).click();
  await expect(dialog.getByText(/^Приёмка № \d+$/)).toBeVisible();
  await expect(dialog.getByText("ООО «ТеплоСервис» · принято 1")).toBeVisible();

  await dialog.getByRole("button", { name: "Готово" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Новая приёмка с прибором — больше не «приборы не внесены».
  const card = page.locator("main").getByText("ООО «ТеплоСервис»");
  await expect(card.first()).toBeVisible();
  await expect(page.locator("main").getByText("приборы не внесены")).toHaveCount(3);
});
