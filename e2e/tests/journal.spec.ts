import { expect, login, openSection, test } from "./fixtures";

test("журнал: протоколы из демо-данных, поиск по заводскому номеру", async ({ page }) => {
  await login(page, "manager@ei.test");
  await openSection(page, "journal");

  const table = page.locator("main table").first();
  await expect(table.getByRole("columnheader", { name: "№ протокола" })).toBeVisible();
  await expect(table.getByRole("cell", { name: "ЕИ-03-02-00001" })).toBeVisible();
  const allRows = await table.locator("tbody tr").count();
  expect(allRows).toBeGreaterThanOrEqual(6);

  await page.getByPlaceholder("Заводской номер, тип СИ, адрес, № протокола").fill("8308739К19");
  await expect(table.getByRole("cell", { name: "ЕИ-03-02-00005" })).toBeVisible();
  await expect(table.getByRole("cell", { name: "ЕИ-03-02-00001" })).toHaveCount(0);
});
