import { expect, test } from "@playwright/test";
import type { Family } from "../../src/domain/types";
import { e2eFamily } from "./base-family";

test("сноски биографии ведут к примечанию и обратно внутри карточки", async ({ page }, info) => {
  const biography = [
    "Призван в 1941 году. Воинское звание — рядовой.[^1]",
    "",
    "Погиб в бою за деревню Осипово.[^архив] Повторная ссылка.[^архив]",
    "",
    "[^1]\\: ГААОСО. Ф. Р-185. Оп. 1. Д. 3. Л. 143.",
    "[^архив]\\: ЦАМО РФ. Ф. 58. Оп. 818883. Д. 488. Л. 8.",
  ].join("\\\n");
  await page.route("**/api/family?projection=overview", async route => {
    const response = await route.fetch(), data = await response.json();
    const family = e2eFamily(data.family);
    family.people.find(p => p.id === "e2e-child")!.biography = biography;
    await route.fulfill({ response, json: { ...data, family, partial: false } });
  });
  await page.goto("/people/e2e-child");
  const bio = page.locator(".inspector-dock .person-biography-text");
  await expect(bio.getByRole("heading", { name: "Примечания" })).toBeVisible();
  await expect(bio).not.toContainText("\\");
  await expect(bio).not.toContainText("[^");
  await expect(bio.locator("a[target='_blank']")).toHaveCount(0);
  const url = page.url();
  const first = bio.getByRole("link", { name: "Сноска 1" });
  const second = bio.getByRole("link", { name: "Сноска 2" }).last();
  const notes = bio.getByRole("listitem");
  await first.click();
  await expect(notes.first()).toBeFocused();
  await expect(notes.first()).toContainText("ГААОСО");
  await notes.first().getByRole("link").click();
  await expect(first).toBeFocused();
  await second.press("Enter");
  await expect(notes.last()).toBeFocused();
  await expect(notes.last()).toContainText("ЦАМО РФ");
  await expect(notes.last()).toBeInViewport();
  await bio.screenshot({ path: info.outputPath("footnotes.png") });
  await bio.getByRole("link", { name: "Вернуться к сноске 2, упоминание 2" }).click();
  await expect(second).toBeFocused();
  await expect(page).toHaveURL(url);
  expect(page.context().pages()).toHaveLength(1);
  expect(await bio.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
});

test("saved biography renders Markdown and line breaks without executing HTML", async ({
  page,
  request,
}, info) => {
  const initial = await (await request.get("/api/family")).json();
  const person = (initial.family as Family).people.find(
    (p) => p.id === "e2e-child",
  )!;
  const biography =
    "**Семейная история** и *воспоминания*\nСледующая строка\n\n## Документы\n\n- Первый пункт\n- Второй пункт\n\n> Из семейного архива\n\n[Источник](https://example.com/archive)\n\n| Год | Место |\n| --- | --- |\n| 1900 | Посёлок |\n\n<script>window.biographyUnsafe = true</script>\n\n[Опасная ссылка](javascript:alert(1))";
  const open = async () => {
    await page
      .getByTestId("rf__node-e2e-child")
      .locator(".flow-person-content")
      .click();
    await expect(
      page.locator(".inspector-person-actions .person-edit-button"),
    ).toBeVisible();
  };
  const verify = async () => {
    const content = page.locator(".inspector-dock .person-biography-text");
    await expect(content.locator("strong")).toHaveText("Семейная история");
    await expect(content.locator("em")).toHaveText("воспоминания");
    await expect(
      content.getByRole("heading", { name: "Документы" }),
    ).toBeVisible();
    await expect(content.locator("li")).toHaveCount(2);
    await expect(content.locator("ul")).toHaveCSS("list-style-type", "disc");
    await expect(content.locator("blockquote")).toContainText(
      "Из семейного архива",
    );
    await expect(content.locator("table")).toContainText("1900");
    const paragraph = content.locator("p").first();
    await expect(paragraph).toHaveCSS("white-space", "pre-wrap");
    expect(await paragraph.textContent()).toBe(
      "Семейная история и воспоминания\nСледующая строка",
    );
    const lineTops = await paragraph.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].map((rect) => rect.top);
    });
    expect(new Set(lineTops).size).toBeGreaterThan(1);
    await expect(
      content.locator("script, [onerror], a[href^='javascript:']"),
    ).toHaveCount(0);
    await expect(
      content.getByRole("link", { name: "Источник", exact: true }),
    ).toHaveAttribute("href", "https://example.com/archive");
    await expect(
      content.getByRole("link", { name: "Источник", exact: true }),
    ).toHaveAttribute("rel", "nofollow noopener noreferrer");
    await expect(
      content.getByRole("link", { name: "Источник", exact: true }),
    ).toHaveAttribute("target", "_blank");
    expect(await page.evaluate(() => "biographyUnsafe" in window)).toBe(false);
    expect(
      await content.evaluate(
        (node) => node.scrollWidth <= node.clientWidth + 1,
      ),
    ).toBe(true);
  };
  try {
    await page.goto("/tree");
    await open();
    await page.locator(".inspector-person-actions .person-edit-button").click();
    await page.getByText("Жизнь и занятия", { exact: true }).click();
    await page
      .getByRole("textbox", { name: "История человека" })
      .fill(biography);
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Редактировать человека" }),
    ).toHaveCount(0);
    await verify();
    await page.reload();
    // The profile URL restores the open sheet; on mobile it covers the card.
    await expect(
      page.locator(".inspector-person-actions .person-edit-button"),
    ).toBeVisible();
    await verify();
    await page.locator(".person-biography-text").scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath("person-biography-markdown.png"),
    });
    await page.locator(".inspector-person-actions .person-edit-button").click();
    await page.getByText("Жизнь и занятия", { exact: true }).click();
    const editor = page.getByRole("textbox", { name: "История человека" });
    await editor.click();
    await expect(page.locator(".biography-editor .cm-editor")).toBeVisible();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText("\nДополнение после открытия");
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect
      .poll(async () => {
        const next = await (await request.get("/api/family")).json();
        return next.family.people.find(
          (p: { id: string }) => p.id === person.id,
        ).biography;
      })
      .toBe(biography + "\nДополнение после открытия");
  } finally {
    const current = await (await request.get("/api/family")).json();
    const stored = (current.family as Family).people.find(
      (p) => p.id === person.id,
    )!;
    const restored = await request.post("/api/family/changes", {
      headers: { "If-Match": String(current.revision) },
      data: {
        changes: [
          {
            collection: "people",
            id: person.id,
            field: "biography",
            before: stored.biography,
            after: person.biography,
          },
        ],
      },
    });
    expect(restored.status()).toBe(200);
  }
});
