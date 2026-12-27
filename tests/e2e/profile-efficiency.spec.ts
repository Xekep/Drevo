import { expect, test } from "@playwright/test";

test("источники показывают первую страницу и сверяют версию при повторном открытии", async ({ page }) => {
  const requests: Array<{ offset: number; limit: number; version: string | null }> = [];
  let version = "v1";
  let continueLoading!: () => void;
  const pending = new Promise<void>((resolve) => { continueLoading = resolve; });
  await page.route("**/api/documents?personId=e2e-child&**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const offset = Number(params.get("offset"));
    const limit = Number(params.get("limit"));
    const expected = params.get("version");
    requests.push({ offset, limit, version: expected });
    if (expected && expected !== version)
      return route.fulfill({ status: 409, json: { code: "DOCUMENT_LIST_CHANGED" } });
    if (offset === 30) await pending;
    const total = 201;
    return route.fulfill({
      json: {
        total, version,
        items: Array.from({ length: Math.min(limit, total - offset) }, (_, i) => ({
          id: String(i + offset), title: `Документ ${version} №${i + offset}`,
        })),
      },
    });
  });
  await page.goto("/people/e2e-child");
  const sources = page.getByRole("tab", { name: /Источники/ });
  const bio = page.getByRole("tab", { name: /О человеке/ });
  const titles = page.locator(".source-card h3").filter({ hasText: /^Документ v/ });
  await expect.poll(async () => Number(await sources.locator(".count-badge").textContent())).toBeGreaterThanOrEqual(201);
  await sources.click();
  await expect(titles).toHaveCount(30);
  expect(requests.filter(({ limit }) => limit > 1)).toEqual([
    { offset: 0, limit: 30, version: null },
  ]);
  try {
    await page.locator(".inspector-dock .load-more").scrollIntoViewIfNeeded();
    await expect.poll(() => requests.at(-1)).toEqual({ offset: 30, limit: 30, version: "v1" });
    await expect(titles).toHaveCount(30);
  } finally {
    continueLoading();
  }
  await expect(titles).toHaveCount(60);
  await bio.click();
  await sources.click();
  await expect.poll(() => requests.at(-1)).toEqual({ offset: 0, limit: 1, version: "v1" });
  await expect(titles).toHaveCount(60);
  expect(requests.filter(({ limit }) => limit > 1)).toHaveLength(2);

  await bio.click();
  version = "v2";
  await sources.click();
  await expect(titles.first()).toHaveText("Документ v2 №0");
  await expect(titles).toHaveCount(30);
  await expect(titles.filter({ hasText: "v1" })).toHaveCount(0);
});

test("при изменении списка между страницами источник открывает актуальный документ", async ({ page }, testInfo) => {
  let changed = false;
  let conflicts = 0;
  const archive = testInfo.project.name === "desktop" ? "/a/first-tree" : "";
  if (archive) {
    await page.route("**/people/e2e-child", async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        "<head>", '<head><meta name="drevo-archive" content="first-tree">',
      );
      await route.fulfill({ response, body });
    });
    await page.route("**/a/first-tree/**", (route) =>
      route.continue({ url: route.request().url().replace(archive, "") }),
    );
  }
  const documentId = (index: number) =>
    `7b001883-33a4-42f9-abd6-${String(index).padStart(12, "0")}`;
  await page.route("**/api/documents?personId=e2e-child&**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const offset = Number(params.get("offset"));
    const limit = Number(params.get("limit"));
    if (changed && params.get("version") === "initial") {
      conflicts++;
      return route.fulfill({ status: 409, json: { code: "DOCUMENT_LIST_CHANGED" } });
    }
    const total = 31;
    const items = Array.from({ length: Math.min(limit, total - offset) }, (_, i) => {
      const index = offset + i + (changed ? 1 : 0);
      return { id: documentId(index), title: `Запись №${index}` };
    });
    return route.fulfill({ json: { items, total, version: changed ? "updated" : "initial" } });
  });
  if (archive) {
    await page.goto("/people/e2e-child#drevo-source-aaaa");
    await expect(page).toHaveURL(archive + "/people/e2e-child#drevo-source-aaaa");
  } else {
    await page.goto("/people/e2e-child");
    await expect(page.getByRole("tab", { name: /Источники/ })).toBeVisible();
    await page.evaluate(() => { window.location.hash = "drevo-source-aaaa"; });
  }
  const titles = page.locator(".source-card h3").filter({ hasText: /^Запись №/ });
  await expect(titles).toHaveCount(30);
  await expect(titles.first()).toHaveText("Запись №0");
  changed = true;
  await page.locator(".inspector-dock .load-more").scrollIntoViewIfNeeded();
  await expect(titles).toHaveCount(31);
  expect(conflicts).toBe(1);
  await expect(titles.first()).toHaveText("Запись №1");
  await expect(titles.last()).toHaveText("Запись №31");
  const url = archive + "/documents/person/e2e-child/" + documentId(31);
  const link = titles.last().locator("..").getByRole("link", { name: "Открыть файл" });
  await expect(link).toHaveAttribute("href", url);
  await page.route(url, (route) => route.fulfill({ body: "Документ" }));
  await link.click();
  await expect(page).toHaveURL(url);
});

test("при уменьшении движения загружается только неподвижный голубь", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const images: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("memorial-dove")) images.push(request.url());
  });
  const still = page.waitForResponse(/memorial-dove-still.*\.webp/);
  await page.goto("/people/e2e-memorial-person");
  const dove = page.locator(".memorial-dove");
  await expect(dove).toBeVisible();
  await expect(dove).toHaveCSS("animation-name", "none");
  const image = await still;
  expect(image.ok()).toBe(true);
  expect((await image.body()).length).toBeLessThan(25_000);
  await expect(dove.locator("image")).toHaveAttribute("href", /memorial-dove-still/);
  expect(images).toEqual([image.url()]);
  await dove.screenshot({ path: testInfo.outputPath("memorial-still.png") });
});
