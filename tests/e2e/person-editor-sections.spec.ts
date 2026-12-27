import { savePersonDetails, finishPersonDetail } from "./person-editor-actions";
import { e2eFamily } from "./base-family";
import { completeMarriageEndings } from "../../src/domain/family-unions.ts";
import { expect, test, type Page } from "@playwright/test";
import { applyArchiveChanges, type Change } from "../../src/domain/changes.ts";
import { fullName } from "../../src/domain/dates.ts";
import type {
  Family,
  FamilyUnion,
  PersonAward,
} from "../../src/domain/types.ts";

async function editor(
  page: Page,
  unions: FamilyUnion[] = [],
  awards?: PersonAward[],
  historical = false,
) {
  const response = await page.request.get("/api/family?projection=overview");
  const initial = await response.json();
  let family = (await (await page.request.get("/api/family")).json())
    .family as Family;
  family.unions = unions;
  const child = family.people.find((person) => person.id === "e2e-child")!;
  if (historical) child.parents = [];
  if (awards) child.awards = awards;
  child.events = [
    {
      id: "school",
      type: "education",
      date: "1980",
      description: "Школа",
      sources: [{ title: "Аттестат", type: "", reference: "5" }],
    },
    {
      id: "old-marriage",
      type: "marriage",
      date: "1988",
      description: "Импортированная запись",
    },
  ];
  child.sources = [{ title: "Семейная книга", type: "", reference: "12" }];
  let revision = initial.revision as number;
  await page.route("**/api/family?projection=overview", (route) =>
    route.fulfill({
      response,
      json: { ...initial, family, revision, partial: false },
    }),
  );
  await page.route("**/api/family/changes", (route) => {
    const changes = route.request().postDataJSON().changes as Change[];
    const applied = applyArchiveChanges(family, changes);
    expect(applied.conflicts).toEqual([]);
    family = applied.family;
    revision++;
    return route.fulfill({
      json: { family, revision, appliedChanges: changes },
    });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tree");
  await expect(page.locator(".tree-canvas")).toHaveAttribute("aria-busy", "false");
  await page
    .getByTestId("rf__node-e2e-child")
    .locator(".flow-person-content")
    .click();
  await page.locator(".inspector-person-actions .person-edit-button").click();
  return () => family;
}

test("новая дата смерти ограничивает дату развода при сохранении той же карточки", async ({ page }) => {
  const read = await editor(page);
  const form = page.locator(".person-editor-form");
  await form.locator("[data-field=death]").fill("2010");
  const marriage = form.locator(".person-marriages-editor");
  await marriage.locator(":scope > summary").click();
  await marriage.getByRole("combobox", { name: "Супруг / супруга" }).click();
  await marriage.getByRole("option").first().click();
  await marriage.getByLabel("Дата брака", { exact: true }).fill("1990");
  const divorce = marriage.getByLabel("Дата развода", { exact: true });
  await divorce.fill("2015");
  await savePersonDetails(page);
  await expect(form.locator(".form-error")).toContainText("позже смерти супруга");
  await expect(divorce).toHaveValue("2015");
  expect(read().unions).toEqual([]);
  await divorce.fill("2008");
  await savePersonDetails(page);
  await expect(form).toHaveCount(0);
  expect(read().people.find(person => person.id === "e2e-child")?.death).toBe("2010");
  expect(read().unions?.[0].divorce?.date).toBe("2008");
  expect(read().unions?.[0].ending).toBeUndefined();
});

test("старый стиль сохраняет исходную дату и показывает пересчёт после повторного открытия", async ({ page }) => {
  const read = await editor(page);
  const form = page.locator(".person-editor-form");
  await form.locator('[data-field="birth"]').fill("29.2.1900");
  await form.getByRole("checkbox", { name: "Дата рождения по старому стилю" }).check();
  await expect(form.locator('[data-field="birth"]')).not.toHaveAttribute("aria-invalid", "true");
  await expect(form.getByText("Новый стиль: 13.03.1900", { exact: true })).toBeVisible();
  await form.locator('[data-field="birth"]').fill("25.12.1965");
  await expect(form.getByText("Новый стиль: 07.01.1966", { exact: true })).toBeVisible();
  await form.locator('[data-field="death"]').fill("29.2.1900");
  await form.getByRole("checkbox", { name: "Дата смерти по старому стилю" }).check();
  await form.locator('[data-field="death"]').fill("29.2.2000");
  await expect(form.getByText("Новый стиль: 13.03.2000", { exact: true })).toBeVisible();
  await savePersonDetails(page);
  await expect(form).toHaveCount(0);
  const saved = read().people.find((person) => person.id === "e2e-child")!;
  expect(saved).toMatchObject({ birth: "1966-01-07", birthJulian: "1965-12-25", death: "2000-03-13", deathJulian: "2000-02-29" });
  await expect(page.getByText("25.12.1965 по старому стилю", { exact: false })).toBeVisible();
  await page.locator(".inspector-person-actions .person-edit-button").click();
  await expect(form.locator('[data-field="birth"]')).toHaveValue("25.12.1965");
  await expect(form.getByRole("checkbox", { name: "Дата рождения по старому стилю" })).toBeChecked();
  await expect(form.locator('[data-field="death"]')).toHaveValue("29.02.2000");
});

test("византийская эра сохраняется при неполном вводе и повторном открытии", async ({ page }) => {
  const read = await editor(page, [], undefined, true);
  const form = page.locator(".person-editor-form");
  const input = form.locator('[data-field="birth"]');
  await input.fill("12.12.7159");
  const era = form.getByRole("checkbox", { name: "Дата рождения по византийской эре" });
  await expect(era).not.toBeChecked();
  await era.check();
  await input.fill("12.");
  await expect(era).toBeChecked();
  await input.fill("12.12.7159");
  await savePersonDetails(page);
  await expect(form).toHaveCount(0);
  expect(read().people.find(person => person.id === "e2e-child")).toMatchObject({
    birth: "1650-12-22", birthJulian: "1650-12-12", birthByzantine: "7159-12-12",
  });
  await page.locator(".inspector-person-actions .person-edit-button").click();
  await expect(input).toHaveValue("12.12.7159");
  await expect(era).toBeChecked();
});

test("византийская эра начала и конца образования сохраняет календарные оригиналы", async ({ page }) => {
  const read = await editor(page, [], undefined, true);
  const form = page.locator(".person-editor-form");
  await form.locator(".education-editor > summary").click();
  await form.getByRole("button", { name: "Добавить образование", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Образование", exact: true });
  const start = dialog.getByRole("textbox", { name: "Начало учёбы", exact: true });
  const end = dialog.getByRole("textbox", { name: "Окончание учёбы", exact: true });
  await start.fill("12.12.7159");
  await dialog.getByRole("checkbox", { name: "Начало учёбы по византийской эре", exact: true }).check();
  await end.fill("01.01.7160");
  await dialog.getByRole("checkbox", { name: "Окончание учёбы по византийской эре", exact: true }).check();
  await finishPersonDetail(page);
  await savePersonDetails(page);
  await expect(form).toHaveCount(0);
  expect(read().people.find(person => person.id === "e2e-child")!.events!.at(-1)).toMatchObject({
    date: "1650-12-22", dateJulian: "1650-12-12", dateByzantine: "7159-12-12",
    endDate: "1652-01-11", endDateJulian: "1652-01-01", endDateByzantine: "7160-01-01",
  });
});

test("календарь появляется только для исторических дат во всех подформах", async ({ page }) => {
  const read = await editor(page);
  const form = page.locator(".person-editor-form");
  const birth = form.locator('[data-field="birth"]');
  const old = form.getByRole("checkbox", { name: "Дата рождения по старому стилю" });
  await expect(old).toHaveCount(0);
  await birth.fill("");
  await expect(old).toHaveCount(0);
  await birth.fill("01.01.");
  await expect(old).toHaveCount(0);
  await birth.fill("1900");
  await expect(old).toBeVisible();
  await expect(old).not.toBeChecked();
  await birth.fill("1965");
  await expect(old).toHaveCount(0);
  const marriage = form.locator(".person-marriages-editor");
  await marriage.locator(":scope > summary").click();
  await marriage.getByRole("combobox", { name: "Супруг / супруга" }).fill("Елена");
  await marriage.getByRole("option").click();
  const date = marriage.getByLabel("Дата брака", { exact: true });
  const style = marriage.getByRole("checkbox", { name: "Дата брака по старому стилю" });
  await date.fill("1988");
  await expect(style).toHaveCount(0);
  await date.fill("31.1.1918");
  await expect(style).toBeVisible();
  await date.fill("1.2.1918");
  await expect(style).toHaveCount(0);
  await date.fill("1.1.1900");
  await style.check();
  await date.fill("1.1.1988");
  await expect(marriage.getByText("Новый стиль: 14.01.1988", { exact: true })).toBeVisible();
  await form.locator(".education-editor > summary").click();
  await form.locator(".education-editor .life-event-editor > summary").first().click();
  const dialog = page.getByRole("dialog", { name: "Образование", exact: true });
  const eventDate = dialog.getByLabel("Начало учёбы", { exact: true });
  await expect(dialog.getByRole("checkbox", { name: "Начало учёбы по старому стилю", exact: true })).toHaveCount(0);
  await eventDate.fill("1900");
  await dialog.getByRole("checkbox", { name: "Начало учёбы по старому стилю", exact: true }).check();
  await eventDate.fill("1.1.1980");
  await dialog.getByLabel("Окончание учёбы", { exact: true }).fill("1985");
  await expect(dialog.getByRole("checkbox", { name: "Окончание учёбы по старому стилю" })).toHaveCount(0);
  await finishPersonDetail(page);
  await savePersonDetails(page);
  await expect(form).toHaveCount(0);
  expect(read().unions![0].formation).toMatchObject({ date: "1988-01-14", dateJulian: "1988-01-01" });
  expect(read().people.find((person) => person.id === "e2e-child")!.events!.find((event) => event.id === "school"))
    .toMatchObject({ date: "1980-01-14", dateJulian: "1980-01-01" });
  await page.locator(".inspector-person-actions .person-edit-button").click();
  await marriage.locator(":scope > summary").click();
  await marriage.getByRole("combobox", { name: "Супруг / супруга" }).fill("Елена");
  await marriage.getByRole("option").click();
  await expect(date).toHaveValue("01.01.1988");
  await expect(style).toBeChecked();
  await style.click();
  await expect(style).toHaveCount(0);
});

test("compact editor shows hints and errors without clipping or overlapping inputs", async ({ page }, info) => {
  await page.route("**/api/places/locate**", route => route.fulfill({ json: { candidates: [] } }));
  await editor(page);
  const form = page.locator(".person-editor-form");
  await expect(form.locator('[data-field="name"]')).toBeVisible();
  const checkFeedback = async () => {
    const problems = await form.evaluate((element) => {
      const inputs = [...element.querySelectorAll('input:not([type="checkbox"]), select')]
        .filter(input => input.getClientRects().length).map(input => input.getBoundingClientRect());
      return [...element.querySelectorAll('.person-field-feedback, .field-error, .calendar-style-control > small, .place-input-notice')]
        .filter(hint => hint.getClientRects().length && hint.textContent?.trim())
        .filter(hint => {
          const rect = hint.getBoundingClientRect();
          return hint.scrollHeight > hint.clientHeight + 1 || inputs.some(input =>
            rect.left < input.right && rect.right > input.left && rect.top < input.bottom && rect.bottom > input.top);
        }).map(hint => hint.textContent);
    });
    expect(problems).toEqual([]);
  };
  expect(await form.locator('.calendar-date-field > .field-error').first().evaluate(element => element.getBoundingClientRect().height)).toBe(0);
  await form.locator('[data-field="name"]').fill("Александр Иванов");
  await form.locator('[data-field="birth"]').fill("1880");
  await form.getByRole("checkbox", { name: "Дата рождения по старому стилю" }).check();
  await checkFeedback();
  await form.locator('[data-field="birth"]').fill("не дата");
  await form.locator('[data-field="death"]').focus();
  await expect(form.locator('[data-field="birth"]')).toHaveAttribute("aria-invalid", "true");
  await checkFeedback();
  await form.locator('.person-date-group').first().getByLabel("Место", { exact: true }).fill("Неизвестное место");
  await form.locator('[data-field="death"]').focus();
  await expect(form.locator(".place-input-notice").first()).toContainText("Название сохранится");
  await checkFeedback();
  await page.screenshot({ path: info.outputPath("stable-editor-hints.png") });
});

test("событие, образование и источник открываются по центру и применяются только через Готово", async ({ page }, info) => {
  const read = await editor(page);
  const form = page.locator(".person-editor-form");
  const initial = structuredClone(read().people.find((person) => person.id === "e2e-child")!);
  await form.locator(".event-editor > summary").click();
  await form.getByRole("button", { name: "Добавить событие", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "Событие жизни", exact: true });
  const unloadPrevented = () => page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  await expect.poll(unloadPrevented).toBe(false);
  await dialog.getByLabel("Дата", { exact: true }).fill("1991");
  await expect.poll(unloadPrevented).toBe(true);
  await dialog.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect.poll(unloadPrevented).toBe(false);
  await expect(form.locator(".event-editor .life-event-editor")).toHaveCount(0);
  await form.locator(".education-editor > summary").click();
  await form.getByRole("button", { name: "Добавить образование", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Образование", exact: true });
  const bounds = (await dialog.boundingBox())!, viewport = page.viewportSize()!;
  expect(Math.abs(bounds.x + bounds.width / 2 - viewport.width / 2)).toBeLessThan(2);
  expect(bounds.width).toBeLessThanOrEqual(viewport.width - 16);
  await dialog.getByLabel("Учебное заведение").fill("Университет");
  await dialog.getByLabel("Начало учёбы", { exact: true }).fill("1985");
  await expect.poll(unloadPrevented).toBe(true);
  await page.screenshot({ path: info.outputPath("education-dialog.png") });
  await dialog.getByLabel("Начало учёбы", { exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect.poll(unloadPrevented).toBe(true);
  await expect(form).toBeVisible();
  expect(read().people.find((person) => person.id === initial.id)).toEqual(initial);
  await form.locator(".person-sources-editor > summary").click();
  await form.getByRole("button", { name: "+ Источник", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Источник", exact: true });
  await dialog.getByLabel("Название", { exact: true }).fill("Семейная запись");
  await dialog.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(form.locator(".source-editor")).toHaveCount(initial.sources.length);
  await savePersonDetails(page);
  await expect(form).toHaveCount(0);
  expect(read().people.find((person) => person.id === initial.id)!.events)
    .toContainEqual(expect.objectContaining({ type: "education", title: "Университет", date: "1985" }));
});

test("круглый портрет и награды с подписями без перестановки полей", async ({
  page,
  isMobile,
}, info) => {
  const awards: PersonAward[] = [
    {
      id: "courage",
      name: "Медаль «За отвагу»",
      year: "1945",
      awardDefinitionId: "ussr-medal-for-courage",
    },
    {
      id: "labour",
      name: "Медаль «Ветеран труда»",
      year: "1980",
      awardDefinitionId: "ussr-medal-veteran-labour",
    },
    {
      id: "custom",
      name: "Почётная грамота за многолетнюю работу и вклад в развитие предприятия",
      year: "1990",
    },
  ];
  const read = await editor(page, [], awards);
  const form = page.locator(".person-editor-form");
  const portrait = form.getByRole("button", {
    name: "Выбрать портрет из фотографий человека",
  });
  const name = form.locator('input[data-field="name"]');
  const awardEditor = form.locator(".person-editor-portrait-awards");
  for (const width of isMobile ? [320, 390] : [768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await form.evaluate((element) => {
      element.scrollTop = 0;
    });
    const circle = (await portrait.boundingBox())!;
    expect(Math.abs(circle.width - circle.height)).toBeLessThan(1);
    expect(circle.width).toBe(64);
    for (const award of awards) {
      const button = awardEditor.getByRole("button", {
        name: `Редактировать: ${award.name}`,
      });
      await expect(button.locator(".award-editor-label")).toContainText(
        award.name,
      );
      await expect(button.locator("small")).toHaveText(award.year!);
      const bounds = (await button.boundingBox())!;
      expect(bounds.width).toBeGreaterThanOrEqual(160);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      const labelFits = await button
        .locator(".award-editor-label")
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1);
      expect(labelFits).toBe(true);
    }
    const before = (await name.boundingBox())!;
    await awardEditor
      .getByRole("button", { name: `Редактировать: ${awards[0].name}` })
      .click();
    await expect(
      awardEditor.getByRole("combobox", { name: "Название" }),
    ).toBeVisible();
    const after = (await name.boundingBox())!;
    expect(after.x).toBeCloseTo(before.x);
    expect(after.width).toBeCloseTo(before.width);
    expect(
      await form.evaluate(
        (element) => element.scrollWidth <= element.clientWidth + 1,
      ),
    ).toBe(true);
    await page.screenshot({
      path: info.outputPath(`person-awards-edit-${width}.png`),
    });
    await awardEditor
      .getByRole("button", { name: "Закрыть редактирование награды" })
      .click();
    await page.screenshot({
      path: info.outputPath(`person-awards-${width}.png`),
    });
  }
  await savePersonDetails(page);
  await expect(form).toHaveCount(0);
  expect(
    read().people.find((person) => person.id === "e2e-child")!.awards,
  ).toEqual(awards);
});

test("отдельные образование и брак, поиск только супругов и единое сохранение", async ({
  page,
  isMobile,
}, info) => {
  const read = await editor(page);
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
  const form = page.locator(".person-editor-form");
  await expect(form).toBeVisible();
  for (const chip of await form.locator(".award-editor-chip").all()) {
    const box = (await chip.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    const image = chip.locator("img");
    if (await image.count()) {
      const imageBox = (await image.boundingBox())!;
      expect(imageBox.x).toBeGreaterThanOrEqual(box.x);
      expect(imageBox.y).toBeGreaterThanOrEqual(box.y);
      expect(imageBox.x + imageBox.width).toBeLessThanOrEqual(
        box.x + box.width,
      );
      expect(imageBox.y + imageBox.height).toBeLessThanOrEqual(
        box.y + box.height,
      );
    }
  }
  await page.screenshot({
    path: info.outputPath("person-editor-overview.png"),
  });
  await form.locator(".education-editor > summary").click();
  const school = form.locator(".education-editor .life-event-editor");
  await school.locator(":scope > summary").click();
  await school.getByLabel("Начало учёбы", { exact: true }).fill("1982");
  await finishPersonDetail(page);
  await form.locator(".person-marriages-editor > summary").click();
  const marriage = form.locator(".person-marriages-editor");
  const search = marriage.getByRole("combobox", { name: "Супруг / супруга" });
  await search.click();
  const options = marriage.getByRole("option");
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText("Елена");
  await search.fill("Петрович");
  await expect(options).toHaveCount(0);
  await search.fill("Елена");
  await search.press("ArrowDown");
  await search.press("Enter");
  await marriage.getByLabel("Дата брака", { exact: true }).fill("1.5.1990");
  await marriage
    .getByRole("button", { name: "Выбрать другого супруга" })
    .click();
  await search.press("ArrowDown");
  await search.press("Enter");
  await expect(marriage.getByLabel("Дата брака", { exact: true })).toHaveValue(
    "01.05.1990",
  );
  await marriage.getByLabel("Дата развода", { exact: true }).fill("1980");
  await savePersonDetails(page);
  await expect(form.locator(".form-error")).toContainText("раньше заключения");
  expect(read().unions).toEqual([]);
  await marriage.getByLabel("Дата развода", { exact: true }).fill("2001");
  await marriage.locator(":scope > summary").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: info.outputPath("person-editor-marriage.png"),
  });
  await form.getByLabel("Занятие", { exact: true }).fill("Инженер");
  await form
    .locator(".form-details > summary")
    .filter({ hasText: /^Источники$/ })
    .click();
  await expect(form.locator(".source-editor")).not.toHaveAttribute("open", "");
  await form.locator(".source-editor > summary").click();
  await form
    .locator(".source-editor")
    .getByLabel("Примечание", { exact: true })
    .fill("Из семейного архива");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath("person-editor-compact.png") });
  await savePersonDetails(page);
  await expect(form).toHaveCount(0);
  const saved = read().people.find((person) => person.id === "e2e-child")!;
  expect(saved.occupation).toBe("Инженер");
  expect(saved.events!.find((event) => event.id === "school")).toEqual(
    expect.objectContaining({
      date: "1982",
      sources: [{ title: "Аттестат", type: "", reference: "5" }],
    }),
  );
  expect(saved.events!.find((event) => event.id === "old-marriage")?.date).toBe(
    "1988",
  );
  expect(saved.sources[0].note).toBe("Из семейного архива");
  expect(read().unions?.[0]).toEqual(
    expect.objectContaining({
      participants: ["e2e-child", "e2e-spouse"],
      formation: { date: "1990-05-01" },
      divorce: { date: "2001" },
    }),
  );
  await page.locator(".inspector-person-actions .person-edit-button").click();
  await form.locator(".person-marriages-editor > summary").click();
  await search.fill("Елена");
  await search.press("ArrowDown");
  await search.press("Enter");
  await expect(marriage.getByLabel("Дата брака", { exact: true })).toHaveValue(
    "01.05.1990",
  );
  await expect(
    marriage.getByLabel("Дата развода", { exact: true }),
  ).toHaveValue("2001");
});

test("развод до смерти супруга заменяет автоматическое окончание после перезагрузки", async ({ page }, info) => {
  const { startServer } = await import("../../src/server/index.ts");
  const app = await startServer(0, info.outputPath("divorce.sqlite"), true);
  try {
    const snapshot = await app.archive.read();
    const family = e2eFamily(snapshot.family);
    const spouse = family.people.find(p => p.id === "e2e-spouse")!;
    spouse.death = "2011";
    family.unions = [{ id: "marriage", type: "marriage", participants: ["e2e-child", "e2e-spouse"],
      formation: { date: "1990" } }];
    const savedMarriage = completeMarriageEndings(family);
    // Refining a death date leaves the previously recorded year on the union.
    spouse.death = "2011-05-10";
    await app.archive.write(savedMarriage, snapshot.revision);
    const address = app.server.address();
    if (!address || typeof address === "string") throw new Error("Нет адреса сервера");
    await page.emulateMedia({ reducedMotion: "reduce" });
    const tree = `http://127.0.0.1:${address.port}/tree`;
    await page.goto(tree);
    await page.getByTestId("rf__node-e2e-child").locator(".flow-person-content").click();
    await page.locator(".inspector-person-actions .person-edit-button").click();
    const marriage = page.locator(".person-marriages-editor");
    await marriage.locator(":scope > summary").click();
    await marriage.getByRole("button", { name: /Елена.*1990/ }).click();
    await marriage.getByRole("button", { name: "Изменить дату окончания союза" }).click();
    const ending = marriage.getByLabel("Дата окончания союза", { exact: true });
    await expect(ending).toHaveValue("2011");
    await ending.fill("2005");
    await marriage.getByRole("button", { name: "Вернуться к дате развода" }).click();
    const divorce = marriage.getByLabel("Дата развода", { exact: true });
    await expect(divorce).toBeEnabled();
    await expect(divorce).toHaveValue("");
    await divorce.fill("2001");
    await savePersonDetails(page);
    await expect(page.locator(".person-editor-form")).toHaveCount(0);
    const saved = (await app.archive.read()).family;
    expect(saved.unions![0].ending).toBeUndefined();
    expect(saved.unions![0].divorce?.date).toBe("2001");
    expect(saved.people.find(p => p.id === "e2e-spouse")!.death).toBe("2011-05-10");
    await page.reload();
    const shared = page.locator(".person-unions");
    await expect(shared).toContainText("Развод: 2001 год");
    await shared.getByRole("button", { name: /Елена/ }).click();
    await expect(shared.locator(".person-union-partner")).toContainText("Пётр");
    await expect(shared).toContainText("Развод: 2001 год");
    await expect(shared).not.toContainText("Окончание союза");
  } finally {
    await page.close();
    await app.close();
  }
});

test("дату окончания с источником можно исправить без регистрации развода", async ({ page }) => {
  const ending = { date: "2005", sources: [{ title: "Справка", type: "", reference: "1" }] };
  const read = await editor(page, [{ id: "recorded-end", type: "marriage",
    participants: ["e2e-child", "e2e-spouse"], formation: { date: "1990" }, ending }]);
  const panel = page.locator(".person-marriages-editor");
  await panel.locator(":scope > summary").click();
  await panel.getByRole("button", { name: /Елена.*1990/ }).click();
  const date = panel.getByLabel("Дата окончания союза", { exact: true });
  await expect(date).toHaveValue("2005");
  await date.fill("2001");
  await savePersonDetails(page);
  await expect(page.locator(".person-editor-form")).toHaveCount(0);
  expect(read().unions![0].ending).toMatchObject({ ...ending, date: "2001" });
  expect(read().unions![0].divorce).toBeUndefined();
});

test("брак и развод видны в обеих карточках и правка второго супруга обновляет первую", async ({ page }, info) => {
  const read = await editor(page);
  const originalEvents = structuredClone(read().people.map((person) => [person.id, person.events]));
  const first = read().people.find((person) => person.id === "e2e-child")!;
  const second = read().people.find((person) => person.id === "e2e-spouse")!;
  const form = page.locator(".person-editor-form");
  const marriage = form.locator(".person-marriages-editor");
  await marriage.locator(":scope > summary").click();
  await marriage.getByRole("combobox", { name: "Супруг / супруга" }).fill(fullName(second));
  await marriage.getByRole("option").click();
  await marriage.getByLabel("Дата брака", { exact: true }).fill("1990");
  await marriage.getByLabel("Дата развода", { exact: true }).fill("2001");
  await savePersonDetails(page);
  await expect(form).toHaveCount(0);
  const shared = page.locator(".person-unions");
  await expect(shared).toContainText("Заключение брака: 1990 год");
  await expect(shared).toContainText("Развод: 2001 год");
  await shared.locator(".person-union-partner").click();
  await expect(shared.locator(".person-union-partner")).toHaveText(fullName(first));
  await expect(shared).toContainText("Заключение брака: 1990 год");
  await expect(shared).toContainText("Развод: 2001 год");
  await shared.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("marriage-second-profile.png") });
  await page.locator(".inspector-person-actions .person-edit-button").click();
  await marriage.locator(":scope > summary").click();
  await marriage.getByRole("combobox", { name: "Супруг / супруга" }).fill(fullName(first));
  await marriage.getByRole("option").click();
  await expect(marriage.getByLabel("Дата брака", { exact: true })).toHaveValue("1990");
  await marriage.getByLabel("Дата брака", { exact: true }).fill("1991");
  await marriage.getByLabel("Дата развода", { exact: true }).fill("2002");
  await savePersonDetails(page);
  await expect(form).toHaveCount(0);
  await shared.locator(".person-union-partner").click();
  await expect(shared.locator(".person-union-partner")).toHaveText(fullName(second));
  await expect(shared).toContainText("Заключение брака: 1991 год");
  await expect(shared).toContainText("Развод: 2002 год");
  await shared.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("marriage-first-profile.png") });
  expect(read().unions).toHaveLength(1);
  expect(read().unions![0]).toMatchObject({ formation: { date: "1991" }, divorce: { date: "2002" } });
  expect(read().people.map((person) => [person.id, person.events])).toEqual(originalEvents);
});

test("несколько браков одной пары редактируются по отдельности", async ({
  page,
}) => {
  const unions: FamilyUnion[] = [
    {
      id: "first",
      participants: ["e2e-child", "e2e-spouse"],
      type: "marriage",
      formation: { date: "1990" },
      divorce: { date: "1995" },
    },
    {
      id: "second",
      participants: ["e2e-child", "e2e-spouse"],
      type: "marriage",
      formation: { date: "2000" },
      note: "Повторный брак",
    },
  ];
  const read = await editor(page, unions);
  const form = page.locator(".person-editor-form");
  await form.locator(".person-marriages-editor > summary").click();
  const marriage = form.locator(".person-marriages-editor");
  await marriage
    .getByRole("combobox", { name: "Супруг / супруга" })
    .fill("Елена");
  await marriage.getByRole("option").click();
  await marriage.getByLabel("Брак с этим человеком").selectOption("second");
  await marriage.getByLabel("Дата брака", { exact: true }).fill("2002");
  await marriage.getByLabel("Дата развода", { exact: true }).fill("2010");
  await savePersonDetails(page);
  await expect(form).toHaveCount(0);
  expect(read().unions![0]).toEqual(unions[0]);
  expect(read().unions![1]).toEqual({
    ...unions[1],
    formation: { date: "2002", confidence: undefined },
    divorce: { date: "2010", confidence: undefined },
  });
});


test("saved marriages are listed before choosing a spouse and can be removed with the person save", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 720 });
  const read = await editor(page, [{ id: "listed-marriage", type: "marriage",
    participants: ["e2e-child", "e2e-spouse"], formation: { date: "1990" } }]);
  const form = page.locator(".person-editor-form");
  const marriage = form.locator(".person-marriages-editor");
  await marriage.locator(":scope > summary").click();
  const records = marriage.getByRole("list", { name: "Записи о браках" });
  await expect(records.getByRole("button", { name: /1990/ })).toBeVisible();
  expect(await marriage.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await marriage.screenshot({ path: info.outputPath("listed-marriages.png") });
  await records.getByRole("button", { name: /1990/ }).click();
  await expect(marriage.getByLabel("Дата брака", { exact: true })).toHaveValue("1990");
  await records.getByRole("button", { name: /^Удалить запись о браке/ }).click();
  await expect(records).toHaveCount(0);
  expect(read().unions!.some(union => union.id === "listed-marriage")).toBe(true);
  await savePersonDetails(page);
  expect(read().unions!.some(union => union.id === "listed-marriage")).toBe(false);
  await page.locator(".inspector-person-actions .person-edit-button").click();
  await marriage.locator(":scope > summary").click();
  await expect(marriage.getByRole("list", { name: "Записи о браках" })).toHaveCount(0);
});


for (const recorded of [false, true]) test(`spouse links are listed and removable with ${recorded ? "a recorded marriage" : "no marriage dates"}`, async ({ page }) => {
  const read = await editor(page, recorded ? [{ id: "remove-together", type: "marriage",
    participants: ["e2e-child", "e2e-spouse"], formation: { date: "1990" } }] : []);
  const partner = read().people.find(person => person.id === "e2e-spouse")!;
  const marriage = page.locator(".person-marriages-editor");
  await marriage.locator(":scope > summary").click();
  if (recorded) await marriage.getByRole("button", { name: `Удалить запись о браке с ${fullName(partner)}`, exact: true }).click();
  const records = marriage.getByRole("list", { name: "Связи супругов без записи о браке" });
  await expect(records.getByRole("button", { name: `${fullName(partner)} · Даты не указаны`, exact: true })).toBeVisible();
  await records.getByRole("button", { name: `Удалить связь супругов с ${fullName(partner)}`, exact: true }).click();
  await savePersonDetails(page);
  expect(read().people.find(person => person.id === "e2e-child")!.spouses).not.toContain(partner.id);
  expect(read().people.find(person => person.id === partner.id)!.spouses).not.toContain("e2e-child");
  expect(read().unions!.some(union => union.id === "remove-together")).toBe(false);
});

test("старое однострочное описание переносится в специальность; новый источник необязателен", async ({ page }) => {
  const read = await editor(page);
  const form = page.locator(".person-editor-form");
  await form.locator(".education-editor > summary").click();
  await form.locator(".education-editor .life-event-editor > summary").click();
  const dialog = page.getByRole("dialog", { name: "Образование", exact: true });
  await dialog.getByRole("button", {
    name: "Перенести старое описание в направление",
  }).click();
  await expect(dialog.getByLabel("Направление", { exact: true })).toHaveValue("Школа");
  await dialog.getByLabel("Направление", { exact: true }).fill("Программная инженерия");
  await dialog.locator(".event-extra > summary").click();
  await dialog.getByLabel("Квалификация / степень").fill("Бакалавр");
  await expect(dialog.getByLabel("Результат обучения").getByRole("option", { name: "Окончил", exact: true })).toHaveCount(1);
  await dialog.getByLabel("Результат обучения").selectOption("completed");
  await dialog.getByRole("button", { name: /Добавить источник \(ссылка или документ/ }).click();
  const source = dialog.locator(".event-source-editor").last();
  await source.getByLabel("Источник", { exact: true }).fill("Учебная справка");
  await source.getByLabel("Ссылка", { exact: true }).fill("https://example.org/study");
  await finishPersonDetail(page);
  await savePersonDetails(page);
  const event = read().people.find((person) => person.id === "e2e-child")!.events!
    .find((item) => item.id === "school")!;
  expect(event.educationField).toBe("Программная инженерия");
  expect(event.educationQualification).toBe("Бакалавр");
  expect(event.educationStatus).toBe("completed");
  await expect(page.locator(".person-events")).toContainText("Направление: Программная инженерия");
  await expect(page.locator(".person-events")).toContainText("Результат: окончил");
  expect(event.description).toBeUndefined();
  expect(event.sources).toEqual([
    { title: "Аттестат", type: "", reference: "5" },
    expect.objectContaining({ title: "Учебная справка", url: "https://example.org/study" }),
  ]);
});

test("смена типа события показывает его поля и сохраняет введённый диапазон", async ({ page }) => {
  const read = await editor(page);
  const form = page.locator(".person-editor-form");
  const dialog = page.getByRole("dialog", { name: "Событие жизни", exact: true });
  const type = dialog.getByRole("combobox", { name: "Событие", exact: true });
  const end = dialog.getByLabel("Конец периода", { exact: true });
  await form.locator(".legacy-marriage-editor > summary").click();
  await form.locator(".legacy-marriage-editor .life-event-editor > summary").click();
  await expect(dialog.getByLabel("Дата брака", { exact: true })).toHaveValue("1988");
  await expect(dialog.getByLabel("Место заключения брака")).toBeVisible();
  await type.selectOption("divorce");
  await expect(dialog.getByLabel("Дата развода", { exact: true })).toHaveValue("1988");
  await expect(dialog.getByLabel("Место развода")).toBeVisible();
  await expect(end).toBeHidden();
  await dialog.getByRole("button", { name: "Отмена", exact: true }).click();
  await form.locator(".event-editor > summary").click();
  await form.getByRole("button", { name: "Добавить событие" }).click();
  await expect(dialog.getByLabel("Место проживания")).toBeVisible();
  await expect(end).toBeVisible();
  await type.selectOption("military");
  await expect(dialog.getByLabel("Начало службы", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("Окончание службы", { exact: true })).toBeVisible();
  for (const [kind, date, place] of [
    ["move", "Дата переезда", "Куда переехал(а)"], ["burial", "Дата захоронения", "Место захоронения"],
    ["other", "Дата", "Место"], ["baptism", "Дата крещения", "Место крещения"],
  ]) {
    await type.selectOption(kind);
    await expect(dialog.getByLabel(date, { exact: true })).toBeVisible();
    await expect(dialog.getByLabel(place, { exact: true })).toBeVisible();
    await expect(dialog.getByLabel("Откуда переехал(а)")).toHaveCount(kind === "move" ? 1 : 0);
    await expect(dialog.getByLabel("Что произошло")).toHaveCount(kind === "other" ? 1 : 0);
    await expect(dialog.getByLabel("Воинское звание")).toHaveCount(0);
    await expect(end).toBeHidden();
  }
  await dialog.getByLabel("Дата крещения", { exact: true }).fill("1981");
  await dialog.locator(".event-extra > summary").click();
  await expect(end).toBeHidden();
  await dialog.getByText("Указать период", { exact: true }).click();
  await end.fill("1982");
  await finishPersonDetail(page);
  await form.locator(".event-editor .life-event-editor > summary").filter({ hasText: "Крещение" }).click();
  await expect(end).toBeVisible();
  await expect(end).toHaveValue("1982");
  await end.clear();
  await expect(end).toBeFocused();
  await end.fill("1983");
  await savePersonDetails(page);
  expect(read().people.find(person => person.id === "e2e-child")!.events)
    .toContainEqual(expect.objectContaining({ type: "baptism", date: "1981", endDate: "1983" }));
});

test("для работы и военной службы показываются собственные поля", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 780 });
  const read = await editor(page);
  const form = page.locator(".person-editor-form");
  await form.locator(".event-editor > summary").click();
  await form.getByRole("button", { name: "Добавить событие" }).click();
  const dialog = page.getByRole("dialog", { name: "Событие жизни", exact: true });
  await dialog.getByRole("combobox", { name: "Событие", exact: true }).selectOption("work");
  await dialog.getByLabel("Организация", { exact: true }).fill("Завод");
  await dialog.getByLabel("Должность / профессия").fill("Инженер");
  await dialog.getByLabel("Населённый пункт или адрес").fill("Тула");
  const start = dialog.getByLabel("Начало работы", { exact: true });
  const end = dialog.getByLabel("Окончание работы", { exact: true });
  await expect(start).toBeVisible();
  await expect(end).toBeVisible();
  const [left, right] = await Promise.all([start.boundingBox(), end.boundingBox()]);
  expect(Math.abs(right!.y - left!.y)).toBeLessThan(2);
  expect(right!.x).toBeGreaterThanOrEqual(left!.x + left!.width);
  await start.fill("2005");
  const eventType = dialog.getByRole("combobox", { name: "Событие", exact: true });
  await eventType.selectOption("other");
  await expect(dialog.getByRole("status")).toContainText("организация, должность");
  await eventType.selectOption("work");
  await expect(dialog.getByLabel("Организация", { exact: true })).toHaveValue("Завод");
  await expect(dialog.getByLabel("Должность / профессия")).toHaveValue("Инженер");
  await expect(start).toHaveValue("2005");
  await finishPersonDetail(page);
  await form.locator(".event-editor .life-event-editor > summary").filter({ hasText: "Завод" }).click();
  await expect(start).toHaveValue("2005");
  await expect(end).toHaveValue("");
  await end.fill("15.06.2014");
  await dialog.screenshot({ path: info.outputPath("work-period.png") });
  await finishPersonDetail(page);
  await form.getByRole("button", { name: "Добавить событие" }).click();
  await dialog.getByRole("combobox", { name: "Событие", exact: true }).selectOption("military");
  await dialog.getByLabel("Воинская часть / подразделение").fill("544-й стрелковый полк");
  await dialog.getByLabel("Воинское звание").fill("Красноармеец");
  await finishPersonDetail(page);
  await savePersonDetails(page);
  const events = read().people.find((person) => person.id === "e2e-child")!.events!;
  expect(events).toContainEqual(expect.objectContaining({ type: "work",
    organization: "Завод", position: "Инженер", date: "2005", endDate: "2014-06-15", place: "Тула" }));
  expect(events).toContainEqual(expect.objectContaining({ type: "military",
    militaryUnit: "544-й стрелковый полк", militaryRank: "Красноармеец" }));
});

test("звание из справочника сохраняется отдельно от наград и военной службы", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 750 });
  const read = await editor(page);
  const existing = read().people.find(p => p.id === "e2e-child")!.awards;
  const form = page.locator(".person-editor-form");
  await form.getByRole("button", { name: "Добавить звание" }).click();
  const dialog = page.getByRole("dialog", { name: "Воинское звание", exact: true });
  await dialog.getByLabel("Государство").selectOption("ussr");
  await dialog.getByLabel("Звание или чин").fill("мл лейт мед");
  const title = "Младший лейтенант медицинской службы";
  await dialog.getByRole("button", { name: title, exact: true }).click();
  await dialog.getByRole("combobox", {name: "Статус", exact: true }).selectOption("liable");
  await dialog.getByLabel("Дата присвоения", { exact: true }).fill("1987");
  await dialog.screenshot({ path: info.outputPath("rank.png") });
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await finishPersonDetail(page);
  await form.locator(".rank-editor summary").filter({ hasText: title }).first().click();
  await expect(dialog.getByLabel("Звание или чин")).toHaveValue(title);
  await savePersonDetails(page);
  await expect(page.locator(".rank-summary")).toContainText(title);
  await expect(page.locator(".rank-summary summary, .rank-summary svg")).toHaveCount(0);
  const person = read().people.find(p => p.id === "e2e-child")!;
  expect(person.awards).toEqual(existing);
  expect(person.events?.filter(e => e.type === "rank" || e.type === "military")).toEqual([
    expect.objectContaining({ type: "rank", title, date: "1987", rankStatus: "liable", rankEra: "ussr" }),
  ]);
});
