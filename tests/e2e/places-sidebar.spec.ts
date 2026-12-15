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
  await expect(panel.getByText(/Photon|Wikidata/)).toHaveCount(0);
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

test("настройка архива и предварительный выбор защищают координаты группы", async ({ page, isMobile }, info) => {
  test.skip(isMobile, "Правка координат доступна на большом экране");
  const { startServer } = await import("../../src/server/index.ts");
  const app = await startServer(0, info.outputPath("places-preview.sqlite"), true);
  try {
    const { family, revision } = await app.archive.read();
    const sample = e2eFamily(family);
    sample.people[0].birthLocation = { place: "Москва", lat: 55.75, lon: 37.6 };
    sample.people[1].birthLocation = { place: "Москва", lat: 55.8, lon: 37.8 };
    sample.people[2].birthPlace = "Тула, ул. Мира, дом 3";
    await app.archive.write(sample, revision);
    let disabled = false;
    const queries: string[] = [];
    const delayed = Promise.withResolvers<void>();
    await page.route("**/api/places/locate?*", async route => {
      const query = new URL(route.request().url()).searchParams.get("q")!;
      if (disabled) return route.fulfill({ json: { query, candidates: [], disabled: true } });
      queries.push(query);
      if (query === "Казань") await delayed.promise;
      await route.fulfill({ json: { query, candidates: [{ name: query, label: query, lat: 56, lon: 38 }] } });
    });
    await page.route("**://tile.openstreetmap.org/**", route => route.abort());
    const address = app.server.address();
    if (!address || typeof address === "string") throw new Error("Нет адреса сервера");
    await page.goto("http://127.0.0.1:" + address.port + "/places");
    const sidebar = page.locator(".places-sidebar");
    await expect.poll(() => queries).toEqual(["Тула"]);
    await expect(sidebar.getByRole("checkbox", { name: /Внешний поиск/ })).toHaveCount(0);
    disabled = true;
    await page.reload();
    await expect(sidebar.getByText(/Внешний поиск отключён/)).toBeVisible();
    await expect(page.locator(".family-map-pin")).toHaveCount(1);
    expect(queries).toEqual(["Тула"]);
    disabled = false;
    await page.reload();
    await expect.poll(() => queries).toEqual(["Тула", "Тула"]);
    await sidebar.getByRole("button", { name: /Москва/ }).click();
    await expect(sidebar.locator(".place-location-label")).toContainText("55.75, 37.6");
    await sidebar.getByText("Уточнить точку").click();
    const input = sidebar.getByLabel("Название для поиска");
    await input.fill("Казань");
    await sidebar.getByRole("button", { name: "Найти" }).click();
    await expect.poll(() => queries.includes("Казань")).toBe(true);
    await input.fill("Омск");
    const response = page.waitForResponse(r => new URL(r.url()).searchParams.get("q") === "Казань");
    delayed.resolve();
    await response;
    await expect(sidebar.locator(".map-candidates li")).toHaveCount(0);
    await sidebar.getByRole("button", { name: "Найти" }).click();
    await sidebar.getByRole("button", { name: "Омск" }).click();
    await expect(sidebar.getByRole("button", { name: "Казань" })).toHaveCount(0);
    expect((await app.archive.read()).family.people[0].birthLocation?.lat).toBe(55.75);
    await sidebar.getByRole("button", { name: "Сохранить выбранную точку" }).click();
    await expect.poll(async () => (await app.archive.read()).family.people.slice(0, 2)
      .map(person => person.birthLocation?.lat)).toEqual([56, 56]);
  } finally {
    await page.close();
    await app.close();
  }
});

test("рамка миниатюры сохраняет пропорции снимка на карте и в списке", async ({ page }, info) => {
  const { startServer } = await import("../../src/server/index.ts");
  const app = await startServer(0, info.outputPath("place-photos.sqlite"), true);
  try {
    const snapshot = await app.archive.read();
    const family = e2eFamily(snapshot.family);
    const sizes = [[400, 120], [120, 400], [240, 240]];
    family.photos = sizes.map((_, i) => ({
      id: "photo-" + i, title: "Вид " + i, url: "/media/view-" + i + ".jpg", tags: [],
      place: "Место " + i,
      location: { place: "Место " + i, lat: 55, lon: 37 + i, label: "Место " + i },
    }));
    await app.archive.write(family, snapshot.revision);
    await page.route("**://tile.openstreetmap.org/**", route => route.abort());
    await page.route("**/api/places/locate?*", route => route.fulfill({ json: {
      automatic: { lat: 55, lon: 37, name: "Москва", label: "Москва" }, candidates: [],
    } }));
    await page.route("**/media/view-*", route => {
      const index = Number(route.request().url().match(/view-(\d+)/)?.[1]);
      const [width, height] = sizes[index];
      return route.fulfill({ contentType: "image/svg+xml",
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>` });
    });
    const address = app.server.address();
    if (!address || typeof address === "string") throw new Error("Нет адреса сервера");
    await page.goto(`http://127.0.0.1:${address.port}/places`);
    await expect(page.locator(".map-portrait-stack:has(.map-portrait) .map-photo-preview")).toHaveCount(1);
    const thumbnails = page.locator(".map-photo-preview img");
    await expect(thumbnails).toHaveCount(3);
    for (const image of await thumbnails.all()) {
      const dims = await image.evaluate(async (img: HTMLImageElement) => {
        await img.decode();
        const frame = img.parentElement!;
        return [img.width, img.height, frame.clientWidth, frame.clientHeight, img.naturalWidth / img.naturalHeight];
      });
      const [width, height, frameWidth, frameHeight, ratio] = dims;
      expect([width, height]).toEqual([frameWidth, frameHeight]);
      expect(width).toBeLessThanOrEqual(52);
      expect(height).toBeLessThanOrEqual(42);
      expect(Math.abs(width - height * ratio)).toBeLessThan(2);
    }
    await page.locator('.map-photo-preview img[src*="view-1"]').click();
    const thumb = page.locator(".place-photos img");
    await expect(thumb).toBeVisible();
    expect(await thumb.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      return img.width / img.height;
    })).toBeCloseTo(0.3, 1);
  } finally {
    await page.close();
    await app.close();
  }
});
