import { expect } from "@playwright/test";
import { test } from "./fixtures/document-server";
import type { ListedDocument } from "../../src/components/documents-catalog";

test("каталог сохраняет порядок поиска и показывает документ один раз", async ({
  page,
}) => {
  const documents: ListedDocument[] = [
    {
      id: "exact",
      title: "Точное совпадение",
      people: [
        { id: "z", name: "Яковлев Павел" },
        { id: "a", name: "Антонов Иван" },
      ],
    },
    {
      id: "partial",
      title: "Частичное совпадение",
      people: [{ id: "a", name: "Антонов Иван" }],
    },
    { id: "metadata", title: "Совпадение в описании", people: [] },
  ].map((item) => ({
    ...item,
    url: `/api/documents/${item.id}/file`,
    size: 100,
    createdAt: "2026-01-01",
    documentType: "",
    documentDate: "",
    place: "",
    description: "",
    provenance: "",
    eventLinks: [],
    pages: [],
    sources: [],
  }));
  await page.route("**/api/documents?**", (route) => {
    const query = new URL(route.request().url()).searchParams.get("q");
    return route.fulfill({
      json: {
        total: query === "нет совпадений" ? 0 : documents.length,
        items: query === "нет совпадений" ? [] : documents,
      },
    });
  });
  await page.goto("/documents");
  const input = page.getByRole("textbox", {
    name: "Найти документ или человека",
  });
  await expect(page.locator(".documents-group-heading h2")).toHaveText([
    "Антонов Иван",
    "Без привязки",
    "Яковлев Павел",
  ]);
  await input.fill("чепчугов павел");
  await expect(
    page.getByRole("heading", { name: "Результаты поиска" }),
  ).toBeVisible();
  await expect(page.locator(".document-item strong")).toHaveText(
    documents.map((document) => document.title),
  );
  await input.fill("нет совпадений");
  await expect(page.getByText("По запросу ничего не найдено.")).toBeVisible();
  await expect(page.locator(".documents-group")).toHaveCount(0);
  await input.press("Control+a");
  await input.press("Backspace");
  await expect(input).toBeFocused();
  await page.keyboard.type("test");
  await expect(input).toHaveValue("test");
  await page
    .getByRole("button", { name: "Очистить поиск", exact: true })
    .click();
  await expect(input).toBeFocused();
  await expect(page.locator(".documents-group-heading h2")).toHaveText([
    "Антонов Иван",
    "Без привязки",
    "Яковлев Павел",
  ]);
});

test("снятие фильтра сохраняет древо в текущей и новой вкладках", async ({ page }) => {
  const archive = "/a/first-tree";
  await page.route("**/a/first-tree/**", async route => {
    const response = await route.fetch({ url: route.request().url().replace(archive, "") });
    await route.fulfill({ response });
  });
  await page.goto(archive + "/documents/person/e2e-child");
  const clear = page.getByRole("link", { name: "Показать все документы" });
  await expect(clear).toHaveAttribute("href", archive + "/documents");
  const unfiltered = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname.endsWith("/api/documents") && !url.searchParams.has("personId");
  });
  await clear.click();
  await expect(page).toHaveURL(/\/a\/first-tree\/documents$/);
  expect(new URL((await unfiltered).url()).pathname).toBe(archive + "/api/documents");
  await page.goBack();
  await expect(clear).toBeVisible();
});

const entry = (id: number) => ({
  id: String(id),
  title: "Свидетельство об образовании №" + id,
  size: 100,
  people: [],
  canDelete: true,
});

test("после добавления другим участником догрузка сохраняет порядок без повторов", async ({
  page,
}, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 640 });
  const entries = Array.from({ length: 31 }, (_, i) => entry(31 - i));
  let conflicts = 0;
  await page.route("**/api/documents?**", route => {
    const params = new URL(route.request().url()).searchParams;
    const offset = Number(params.get("offset"));
    const limit = Number(params.get("limit"));
    const version = "v" + entries.length;
    if (params.has("version") && params.get("version") !== version) {
      conflicts++;
      return route.fulfill({ status: 409, json: { code: "DOCUMENT_LIST_CHANGED" } });
    }
    return route.fulfill({
      json: { total: entries.length, items: entries.slice(offset, offset + limit), version },
    });
  });
  await page.goto("/documents");
  const titles = page.locator(".document-item strong");
  await expect(titles).toHaveCount(30);
  if (info.project.name === "mobile") {
    const title = await titles.first().evaluate(node => ({
      width: node.clientWidth, fits: node.scrollHeight <= node.clientHeight,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    }));
    expect(title.width).toBeGreaterThanOrEqual(260);
    expect(title.fits).toBe(true);
    expect(title.overflow).toBe(false);
  }
  entries.unshift(entry(32));
  await page.locator(".documents-more").click();
  await expect(titles).toHaveText(entries.map(item => item.title));
  expect(conflicts).toBe(1);
  await expect(page.locator(".documents-more")).toHaveCount(0);
});

test("поздний ответ на удаление обновляет текущий поиск", async ({ page }) => {
  const deleted = Promise.withResolvers<void>();
  const queries: string[] = [];
  await page.route("**/api/documents?**", route => {
    const query = new URL(route.request().url()).searchParams.get("q") || "";
    queries.push(query);
    const items = query === "32" ? [entry(32)] : [entry(31), entry(32)];
    return route.fulfill({ json: { items, total: items.length } });
  });
  await page.route("**/api/documents/31", async route => {
    await deleted.promise;
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto("/documents");
  const pending = page.waitForRequest(request => request.method() === "DELETE");
  await page.locator(".document-delete").first().click();
  await page.locator(".document-delete.is-confirming").click();
  await pending;
  const input = page.getByRole("textbox", { name: "Найти документ или человека" });
  const titles = page.locator(".document-item strong");
  try {
    await input.fill("32");
    await expect(titles).toHaveText([entry(32).title]);
  } finally {
    deleted.resolve();
  }
  await expect.poll(() => queries.length).toBeGreaterThanOrEqual(3);
  expect(queries.at(-1)).toBe("32");
  await expect(input).toHaveValue("32");
  await expect(titles).toHaveText([entry(32).title]);
});
