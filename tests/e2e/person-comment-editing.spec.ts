import { expect, test, type Page, type Locator } from "@playwright/test";

const endpoint = "/api/people/e2e-child/discussion";

function warnsOnUnload(page: Page) {
  return page.evaluate(() =>
    !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
}

test("черновик и вложения переживают вкладки и закрытие карточки, после отправки очищаются", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const marker = "Мой черновик";
  const file = { name: "источник.txt", mimeType: "text/plain", buffer: Buffer.from("текст") };
  const item = {
    id: 411, text: "Исходный текст", author: "Автор", createdAt: new Date().toISOString(),
    editedAt: null, canEdit: true, canDelete: true, attachments: [],
  };
  await page.route(`**${endpoint}`, async route => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      expect(body.text).toBe(marker);
      expect(body.attachments.files[0].name).toBe(file.name);
      return route.fulfill({ status: 201, json: { item: { ...item, id: 412, text: marker }, total: 2 } });
    }
    return route.fulfill({ json: { items: [item], nextBefore: null, total: 1 } });
  });
  const section = await openDiscussion(page);
  const editor = section.getByRole("textbox", { name: "Сообщение для обсуждения" });
  const attachment = section.getByRole("button", { name: "Убрать вложение: источник.txt" });
  const draftSize = section.locator(":scope > form .person-discussion-compose-footer small");
  await expect(section.getByRole("button", { name: "Редактировать сообщение" })).toBeEnabled();
  await replaceText(page, editor, marker);
  await section.locator("input[type=file]").setInputFiles(file);
  await page.getByRole("tab", { name: "Источники" }).click();
  await expect.poll(() => warnsOnUnload(page)).toBe(true);
  await page.getByRole("tab", { name: "Обсуждение" }).click();
  await expect(draftSize).toHaveText(`${marker.length}/4000`);
  await expect(attachment).toBeVisible();
  await section.getByRole("button", { name: "Редактировать сообщение" }).click();
  const edit = section.getByRole("textbox", { name: "Редактирование сообщения" });
  await replaceText(page, edit, "Новое содержание");
  await page.getByRole("button", { name: "Закрыть панель", exact: true }).click();
  await expect(section).not.toBeVisible();
  await expect.poll(() => warnsOnUnload(page)).toBe(true);
  await page.locator('.flow-person[data-person-id="e2e-child"] .flow-person-content').first().click();
  await page.getByRole("tab", { name: "Обсуждение" }).click();
  await expect(edit).toContainText("Новое содержание");
  await section.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(attachment).toBeVisible();
  await section.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(section.locator("article")).toHaveCount(2);
  await expect(draftSize).toHaveText("0/4000");
  await expect(attachment).toHaveCount(0);
  await expect.poll(() => warnsOnUnload(page)).toBe(false);
});

test("черновик привязан к архиву и снимается при смене пользователя", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const section = await openDiscussion(page);
  await replaceText(page, section.getByRole("textbox", { name: "Сообщение для обсуждения" }), "Личные записи");
  await expect.poll(() => warnsOnUnload(page)).toBe(true);
  const second = await page.context().newPage();
  try {
    await second.route("**/a/another-tree/**", route =>
      route.continue({ url: route.request().url().replace("/a/another-tree", "") }));
    await second.goto("/a/another-tree/people/e2e-child#discussion");
    await expect(second.locator(".person-discussion > form .person-discussion-compose-footer small"))
      .toHaveText("0/4000");
    expect(await warnsOnUnload(second)).toBe(false);
  } finally {
    await second.close();
  }
  await page.route("**/api/session", async route => {
    const response = await route.fetch();
    const session = await response.json();
    await route.fulfill({ response, json: { ...session, user: { ...session.user, approved: true, id: "another-user" } } });
  });
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect(section).not.toBeVisible();
  await expect.poll(() => warnsOnUnload(page)).toBe(false);
});

test("ошибка счётчика убирает ожидание до открытия обсуждения, ноль виден", async ({ page }) => {
  await page.route(`**${endpoint}?count=1`, route => route.fulfill({ status: 503 }));
  await page.route(`**${endpoint}`, route => route.fulfill({ json: { items: [], nextBefore: null, total: 0 } }));
  await page.goto("/people/e2e-child");
  const tab = page.getByRole("tab", { name: "Обсуждение" });
  await expect(tab).toBeVisible();
  await expect(tab.locator(".count-badge")).toHaveCount(0);
  await tab.click();
  await expect(tab.locator(".count-badge")).toHaveText("0");
});

test("повторное открытие обсуждения дожидается отправки без дублирования", async ({ page }) => {
  const item = {
    id: 19, text: "Отправляю один раз", author: "Автор", createdAt: new Date().toISOString(),
    editedAt: null, canEdit: true, canDelete: true, attachments: [],
  };
  let sent = false;
  let posts = 0;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**${endpoint}`, async route => {
    if (route.request().method() === "POST") {
      posts++;
      await pending;
      sent = true;
      return route.fulfill({ status: 201, json: { item, total: 1 } });
    }
    return route.fulfill({ json: { items: sent ? [item] : [], total: sent ? 1 : 0, nextBefore: null } });
  });
  const section = await openDiscussion(page);
  const send = section.getByRole("button", { name: "Отправить", exact: true });
  try {
    await replaceText(page, section.getByRole("textbox", { name: "Сообщение для обсуждения" }), item.text);
    await send.click();
    await expect.poll(() => posts).toBe(1);
    await page.getByRole("tab", { name: "О человеке" }).click();
    await page.getByRole("tab", { name: "Обсуждение" }).click();
    await expect(send).toBeDisabled();
  } finally {
    release();
  }
  await expect(section.locator("article")).toContainText(item.text);
  await expect(section.locator(":scope > form .person-discussion-compose-footer small")).toHaveText("0/4000");
  expect(posts).toBe(1);
});

test("правка после возвращения отличает актуальный текст от сокращённого превью", async ({ page }) => {
  const item = {
    id: 52, text: "Первая версия", author: "Автор", createdAt: new Date().toISOString(),
    editedAt: null, canEdit: true, canDelete: true, attachments: [],
  };
  const updated = {
    ...item, editedAt: new Date().toISOString(),
    text: "а".repeat(2000) + " Конец новой версии",
  };
  let changed = false;
  let fullLoads = 0;
  await page.route(`**${endpoint}`, route => route.fulfill({ json: {
    items: [changed ? { ...updated, text: updated.text.slice(0, 2000), textTruncated: true } : item],
    total: 1, nextBefore: null,
  } }));
  await page.route(`**${endpoint}/${item.id}`, route => {
    fullLoads++;
    return route.fulfill({ json: { item: updated } });
  });
  const section = await openDiscussion(page);
  await section.getByRole("button", { name: "Редактировать сообщение" }).click();
  const editor = section.getByRole("textbox", { name: "Редактирование сообщения" });
  await replaceText(page, editor, "Мой черновик");
  await page.getByRole("tab", { name: "О человеке" }).click();
  changed = true;
  await page.getByRole("tab", { name: "Обсуждение" }).click();
  await expect(editor).toContainText("Мой черновик");
  await section.getByRole("button", { name: "Загрузить актуальный текст" }).click();
  await expect(editor).toContainText("Конец новой версии");
  expect(fullLoads).toBe(1);
});

test("discussion expands a preview on demand, retries failures and edits the full message", async ({ page }) => {
  const preview = "Начало ".repeat(250).padEnd(2000, "а");
  const full = preview + " Хвост полного сообщения";
  const item = { id: 990001, text: preview, textTruncated: true, textLength: full.length,
    author: "Автор", createdAt: new Date().toISOString(), editedAt: null, canEdit: true,
    canDelete: true, attachments: [] };
  let details = 0;
  await page.route(`**${endpoint}`, route => route.fulfill({ json: { items: [item], nextBefore: null, total: 1 } }));
  await page.route(`**${endpoint}/${item.id}`, async route => {
    details++;
    if (details === 1) return route.fulfill({ status: 503, json: { error: "Повторить" } });
    return route.fulfill({ json: { item: { ...item, text: full, textTruncated: false } } });
  });
  const section = await openDiscussion(page);
  await expect(section.getByText("Хвост полного сообщения", { exact: false })).toHaveCount(0);
  expect(details).toBe(0);
  await section.getByRole("button", { name: "Читать далее" }).click();
  await expect(section.getByRole("alert")).toBeVisible();
  await section.getByRole("button", { name: "Читать далее" }).click();
  await expect(section.getByText(/Хвост полного сообщения/)).toBeVisible();
  expect(details).toBe(2);
  await section.getByRole("button", { name: "Редактировать сообщение" }).click();
  await expect(section.getByRole("textbox", { name: "Редактирование сообщения" })).toContainText("Хвост полного сообщения");
});

test("discussion loads older messages when scrolling to the end without duplicates", async ({ page }) => {
  const item = (id: number) => ({ id, text: `Сообщение ${id} ` + "Текст ".repeat(30), author: "Автор",
    createdAt: new Date().toISOString(), editedAt: null, canEdit: false, canDelete: false, attachments: [] });
  let pages = 0;
  await page.route(`**${endpoint}*`, async route => {
    if (new URL(route.request().url()).searchParams.has("before")) {
      pages++;
      return route.fulfill({ json: { items: [item(11), item(10)], nextBefore: null, total: 21 } });
    }
    return route.fulfill({ json: { items: Array.from({ length: 20 }, (_, i) => item(30-i)), nextBefore: 11, total: 21 } });
  });
  const section = await openDiscussion(page);
  expect(pages).toBe(0);
  await section.getByRole("button", { name: "Показать старые сообщения" }).scrollIntoViewIfNeeded();
  await expect(section.getByText(/^Сообщение 10 /)).toBeVisible();
  expect(pages).toBe(1);
  await expect(section.getByText(/^Сообщение 11 /)).toHaveCount(1);
});

test("comment author names navigate to the linked person while unlinked authors stay plain text", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(`**${endpoint}`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({
      json: {
        items: [
          {
            id: 910001,
            text: "Воспоминание автора: [Архив](https://example.com/archive), [Карточка](/people/e2e-child)",
            author: "Тестов Иван Петрович",
            authorPersonId: "e2e-memorial-person",
            createdAt: new Date().toISOString(),
            editedAt: null,
            canEdit: false,
            canDelete: false,
          },
          {
            id: 910002,
            text: "Автор без карточки",
            author: "Другой участник",
            authorPersonId: null,
            createdAt: new Date().toISOString(),
            editedAt: null,
            canEdit: false,
            canDelete: false,
          },
        ],
        nextBefore: null,
      },
    });
  });
  const section = await openDiscussion(page);
  const author = section.getByRole("link", {
    name: "Тестов Иван Петрович",
    exact: true,
  });
  await expect(author).toHaveAttribute("href", "/people/e2e-memorial-person");
  const external = section.getByRole("link", { name: "Архив", exact: true });
  await expect(external).toHaveAttribute("target", "_blank");
  await expect(external).toHaveAttribute("rel", "nofollow noopener noreferrer");
  const local = section.getByRole("link", { name: "Карточка", exact: true });
  await expect(local).not.toHaveAttribute("target");
  await expect(local).not.toHaveAttribute("rel");
  await expect(
    section.getByRole("link", { name: "Другой участник" }),
  ).toHaveCount(0);
  await author.click();
  await expect(page).toHaveURL(/\/people\/e2e-memorial-person$/);
  await expect(page.getByRole("heading", { name: /Иван Петрович/ })).toBeVisible();
});
async function replaceText(page: Page, editor: Locator, text: string) {
  await editor.click();
  await editor.press("ControlOrMeta+A");
  await page.keyboard.insertText(text);
}
async function openDiscussion(page: Page) {
  await page.goto("/tree");
  await page
    .locator('.flow-person[data-person-id="e2e-child"] .flow-person-content')
    .first()
    .click();
  await page.getByRole("tab", { name: "Обсуждение" }).click();
  const section = page.getByRole("region", { name: "Обсуждение человека" });
  await expect(
    section.getByRole("textbox", { name: "Сообщение для обсуждения" }),
  ).toBeVisible();
  return section;
}

test("comments show Markdown and LaTeX in the editor, support author edits and retain their edit date", async ({
  page,
  request,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const marker = `Воспоминание ${info.project.name} ${Date.now()}`;
  let id: number | undefined;
  try {
    const section = await openDiscussion(page);
    const editor = section.getByRole("textbox", {
      name: "Сообщение для обсуждения",
    });
    await replaceText(page, editor, `**${marker}** и $x^2$ конец`);
    // The formula appears inside the actively edited field, without a second preview pane.
    await expect(
      section.locator(".comment-editor .comment-math-preview .katex"),
    ).toHaveCount(1);
    await expect(section.getByRole("button", { name: "Исходный текст" })).toHaveCount(0);
    await expect(section.locator(".comment-editor-hint")).toHaveCount(0);
    const source = `## ${marker}\n\n**Проверено** и $x^2$.\n\n- Первый\n- Второй\n\n$$\n\\frac{1}{2}\n$$\n\nПродолжение`;
    await replaceText(page, editor, source);
    await expect(section.locator(".comment-editor .katex")).toHaveCount(2);
    await expect(section.locator(".comment-block-preview h2")).toContainText(
      marker,
    );
    await section
      .locator(".comment-editor .cm-scroller")
      .evaluate((element) => {
        element.scrollTop = 0;
      });
    await section
      .locator(".comment-editor")
      .first()
      .screenshot({
        path: info.outputPath("live-comment-editor.png"),
      });
    const sent = page.waitForResponse(
      (response) =>
        response.url().endsWith(endpoint) &&
        response.request().method() === "POST",
    );
    await section
      .getByRole("button", { name: "Отправить", exact: true })
      .click();
    const response = await sent;
    expect(response.status()).toBe(201);
    const original = (await response.json()).item;
    id = original.id;
    expect(original.text).toBe(source);
    expect(original.editedAt).toBeNull();
    let article = section.locator(`article[data-comment-id="${id}"]`);
    await expect(article.locator("h2")).toContainText(marker);
    await expect(article.locator(".katex")).toHaveCount(2);
    await expect(article.locator(".person-discussion-edited")).toHaveCount(0);
    await replaceText(page, editor, "Неотправленный новый комментарий");
    await article
      .getByRole("button", { name: "Редактировать сообщение" })
      .click();
    const editing = section.getByRole("textbox", {
      name: "Редактирование сообщения",
    });
    await replaceText(page, editing, "Отменяемая правка");
    await article.getByRole("button", { name: "Отмена", exact: true }).click();
    await expect(article.locator(".person-discussion-edited")).toHaveCount(0);
    await expect(editor).toContainText("Неотправленный новый комментарий");
    await article
      .getByRole("button", { name: "Редактировать сообщение" })
      .click();
    const editedSource = `**${marker} — исправлено** и $z^2$`;
    await replaceText(page, editing, editedSource);
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith(`${endpoint}/${id}`) &&
        response.request().method() === "PATCH",
    );
    await article
      .getByRole("button", { name: "Сохранить", exact: true })
      .click();
    const savedResponse = await saved;
    expect(savedResponse.status()).toBe(200);
    const edited = (await savedResponse.json()).item;
    expect(edited.text).toBe(editedSource);
    expect(edited.createdAt).toBe(original.createdAt);
    expect(Date.parse(edited.editedAt)).toBeGreaterThan(
      Date.parse(original.createdAt),
    );
    await expect(article.locator(".person-discussion-edited")).toHaveText(
      "изменено",
    );
    await expect(article.locator(".comment-markdown strong")).toContainText(
      "исправлено",
    );
    await expect(article.locator(".katex")).toHaveCount(1);
    const reopened = await openDiscussion(page);
    article = reopened.locator(`article[data-comment-id="${id}"]`);
    await expect(article.locator(".person-discussion-edited")).toHaveAttribute(
      "datetime",
      edited.editedAt,
    );
    await expect(article.locator(".katex")).toHaveCount(1);
    await reopened.screenshot({
      path: info.outputPath("formatted-comment.png"),
    });
    expect(errors).toEqual([]);
  } finally {
    if (id) await request.delete(`${endpoint}/${id}`);
  }
});

test("a stale edit retains its draft and foreign comments have no edit action", async ({
  page,
  request,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const marker = `Конфликт ${info.project.name} ${Date.now()}`;
  const created = await request.post(endpoint, { data: { text: marker } });
  expect(created.status()).toBe(201);
  const original = (await created.json()).item;
  try {
    await page.route(`**${endpoint}`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      const data = await response.json();
      data.items.push({
        id: 999_999_999,
        text: "Чужой комментарий",
        author: "Другой автор",
        createdAt: new Date().toISOString(),
        editedAt: null,
        canDelete: true,
        canEdit: false,
      });
      await route.fulfill({ response, json: data });
    });
    const section = await openDiscussion(page);
    const foreign = section
      .locator("article")
      .filter({ hasText: "Чужой комментарий" });
    await expect(
      foreign.getByRole("button", { name: "Редактировать сообщение" }),
    ).toHaveCount(0);
    await expect(
      foreign.getByRole("button", { name: "Удалить сообщение" }),
    ).toBeVisible();
    const article = section.locator(
      `article[data-comment-id="${original.id}"]`,
    );
    await article
      .getByRole("button", { name: "Редактировать сообщение" })
      .click();
    const editor = section.getByRole("textbox", {
      name: "Редактирование сообщения",
    });
    const draft = "Мой сохранённый черновик";
    await replaceText(page, editor, draft);
    const remote = `${marker} — другая вкладка`;
    expect(
      (
        await request.patch(`${endpoint}/${original.id}`, {
          data: { text: remote, editedAt: null },
        })
      ).status(),
    ).toBe(200);
    await article
      .getByRole("button", { name: "Сохранить", exact: true })
      .click();
    await expect(section.getByRole("alert")).toContainText("уже изменено");
    await expect(editor).toContainText(draft);
    await expect(article.locator(".person-discussion-conflict")).toContainText(
      remote,
    );
    await article
      .getByRole("button", { name: "Загрузить актуальный текст" })
      .click();
    await expect(editor).toContainText(remote);
    await expect(section.getByRole("alert")).toHaveCount(0);
    await article.getByRole("button", { name: "Отмена", exact: true }).click();
    const stored = (await (await request.get(endpoint)).json()).items.find(
      (item: { id: number }) => item.id === original.id,
    );
    expect(stored.text).toBe(remote);
  } finally {
    await request.delete(`${endpoint}/${original.id}`);
  }
});
