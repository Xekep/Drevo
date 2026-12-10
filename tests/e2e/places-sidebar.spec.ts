import { expect, test } from "@playwright/test";
import { e2eFamily } from "./base-family";

test("уточнённая точка места съёмки сохраняется и открывается после перезагрузки", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  const { startServer } = await import("../../src/server/index.ts");
  const app = await startServer(0, info.outputPath("places.sqlite"), true);
  try {
    const snapshot = await app.archive.read();
    const family = e2eFamily(snapshot.family);
    const photo = { id: "map-photo", title: "На перевале", place: "Старый перевал", url: "/media/map-photo.jpg", tags: [] };
    family.photos = [photo];
    await app.archive.write(family, snapshot.revision);
    await page.route("**/api/places/locate?*", route => route.fulfill({ json: { candidates: [] } }));
    await page.route("**://tile.openstreetmap.org/**", route => route.abort());
    const address = app.server.address();
    if (!address || typeof address === "string") throw new Error("Не назначен порт тестового сервера");
    await page.goto(`http://127.0.0.1:${address.port}/places`);
    const sidebar = page.locator(".places-sidebar");
    await sidebar.getByRole("button", { name: /Старый перевал/ }).click();
    await sidebar.getByLabel("Координаты", { exact: true }).fill("53.45, 67.25");
    await sidebar.getByRole("button", { name: "Сохранить выбранную точку" }).click();
    await expect.poll(async () => (await app.archive.read()).family.photos?.[0].location)
      .toMatchObject({ place: photo.place, lat: 53.45, lon: 67.25 });
    await page.reload();
    await expect(sidebar.getByRole("button", { name: /Старый перевал.*Точка уточнена/ })).toBeVisible();
    await expect(page.locator(".family-map-pin")).toHaveCount(1);
  } finally {
    await page.close();
    await app.close();
  }
});

test("карта использует всю высоту, а список можно скрыть и вернуть без потери места", async ({ page, isMobile }, info) => {
  await page.route("**://tile.openstreetmap.org/**", route => route.abort());
  await page.route("**/api/places/locate?*", route => route.fulfill({ json: {
    automatic: { lat: 55.75, lon: 37.62, name: "Москва", label: "Москва" },
    candidates: [],
  } }));
  await page.goto("/places");
  const panel = page.locator(".places-sidebar");
  const map = page.locator(".family-map-surface");
  await expect(page.locator(".places-heading")).toHaveCount(0);
  await expect(page.locator(".places-count")).toHaveText("1 место · 1 на карте");
  const mapBox = await map.boundingBox();
  const navigationBox = await page.getByRole("banner").boundingBox();
  expect(mapBox!.y - (navigationBox!.y + navigationBox!.height)).toBeLessThan(2);
  if (isMobile) {
    await expect(panel).toBeHidden();
    await page.getByRole("button", { name: "Показать список мест", exact: true }).click();
    await expect(panel).toBeVisible();
    await expect(panel.locator(".places-count")).toBeVisible();
    await page.getByRole("button", { name: "Закрыть список мест", exact: true }).click();
    await expect(panel).toBeHidden();
  } else {
    await expect(panel).toBeVisible();
    const width = mapBox!.width;
    await page.getByRole("button", { name: "Скрыть список мест", exact: true }).click();
    await expect(panel).toBeHidden();
    await expect.poll(async () => (await map.boundingBox())!.width).toBeGreaterThan(width + 319);
    // Choosing a marker opens its details even after the panel was hidden.
    await page.locator(".family-map-pin").first().click();
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Москва", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Скрыть список мест", exact: true }).click();
    await page.getByRole("button", { name: "Показать список мест", exact: true }).click();
    await expect(panel.getByRole("heading", { name: "Москва", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Скрыть список мест", exact: true }).click();
    // Desktop hiding does not disable the independent mobile drawer.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(panel).toBeVisible();
    await page.getByRole("button", { name: "Закрыть список мест", exact: true }).click();
    await page.getByRole("button", { name: "Показать список мест", exact: true }).click();
    await expect(panel.locator(".places-count")).toBeVisible();
  }
  await page.screenshot({ path: info.outputPath("places-panel.png") });
});
