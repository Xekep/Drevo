import { expect, test, type Page } from "@playwright/test";
import { randomFamily } from "../layout-fixtures";
import { crowdedFamily, spaceSize } from "../local-family-space-fixture";
import { localTreeLayout } from "../../src/domain/local-tree-layout";

for (const reverse of [false, true]) test(`saved crowded scene opens a partner slot through the real Worker (reverse=${reverse})`, async ({ page }) => {
  // Reuse a real server fixture ID so opening its profile exercises the actual
  // revision-conflict refresh rather than the unavailable-person screen.
  const fixture = JSON.parse(JSON.stringify(crowdedFamily(205, 2, reverse)).replaceAll("anchor", "e2e-child")) as ReturnType<typeof crowdedFamily>;
  let phase = false, invalidated = false;
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/api/family**", async route => {
    const url = new URL(route.request().url());
    if (phase && !invalidated && url.searchParams.get("projection") === "details") {
      invalidated = true;
      return route.fulfill({ status: 409, json: { error: "Changed concurrently" } });
    }
    if (url.searchParams.get("projection") !== "overview") return route.continue();
    const response = await route.fetch(), data = await response.json();
    const sample = data.family.people[0];
    data.family.people = (phase ? fixture.next : fixture.input).people.map(p => ({ ...sample, ...p,
      name: p.id, awards: [], sources: [], photos: [], events: [] }));
    data.family.links = [];
    data.user.personId = null;
    data.reverseTimeline = reverse;
    data.treePreferences = { ...data.treePreferences, reverseTimeline: reverse };
    await route.fulfill({ response, json: data });
  });
  // Seed a deliberate, valid saved layout. All subsequent computation is the
  // production Worker: the test doesn't replace its local update result.
  await page.addInitScript(seed => {
    const responses: { kind: string; positions: [string, { x: number; y: number }][] }[] = [];
    Object.assign(window, { __spaceLayouts: responses });
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      private layout: boolean;
      private seeded = false;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.layout = String(url).includes("layout.worker");
        if (this.layout) this.addEventListener("message", e => {
          if (e.data.geometry) responses.push({ kind: e.data.updateKind, positions: e.data.geometry.positions });
        });
      }
      postMessage(message: unknown) {
        const body = message as { people: unknown[]; links: unknown[]; previousInput?: unknown };
        if (this.layout && !this.seeded && !body.previousInput) {
          this.seeded = true;
          super.postMessage({ ...body, previousInput: { people: body.people, links: body.links }, previousGeometry: seed });
        } else super.postMessage(message);
      }
    };
  }, fixture.geometry);
  const results = () => page.evaluate(() => (window as typeof window & {
    __spaceLayouts: { kind: string; positions: [string, { x: number; y: number }][] }[];
  }).__spaceLayouts);
  await page.goto("/tree");
  const canvas = page.locator(".tree-canvas");
  await expect(canvas).toHaveAttribute("data-layout-ready", "true");
  await expect(canvas).not.toHaveClass(/is-grow|is-layout-settling/);
  const before = (await results()).at(-1)!;
  expect(before.positions).toEqual(fixture.geometry.positions);
  phase = true;
  await page.evaluate(() => { history.pushState(null, "", "/people/e2e-child"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect(canvas).toHaveAttribute("data-layout-update", "local");
  const after = (await results()).at(-1)!, points = new Map(after.positions);
  expect(before.positions.filter(([id, p]) => p.x !== points.get(id)!.x).map(([id]) => id)).toEqual(["left-1", "left-2"]);
  for (const [id, p] of before.positions) expect(points.get(id)!.y).toBe(p.y);
  expect(points.get("partner")!.x).toBe(-252);
  await expect(canvas).not.toHaveClass(/is-grow|is-layout-settling/);
  expect(errors).toEqual([]);
});

for (const reverse of [false, true]) test(`large live overview grows a family without resetting existing card positions (reverse=${reverse})`, async ({ page }) => {
  let phase = 0, invalidated = 0;
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/family**", async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("projection") === "details" && phase > invalidated) {
      invalidated = phase;
      await route.fulfill({ status: 409, json: { error: "Changed concurrently" } });
      return;
    }
    if (url.searchParams.get("projection") !== "overview") return route.continue();
    const response = await route.fetch(), data = await response.json();
    // A family with a free sibling slot plus unrelated people exercises the
    // large-graph path. Dense/crossing families are covered by full-solve tests.
    data.family.people = data.family.people.filter((p: { id: string }) =>
      ["e2e-child", "e2e-spouse", "e2e-grandchild", "e2e-memorial-person"].includes(p.id));
    data.family.links = [];
    data.reverseTimeline = reverse;
    data.treePreferences = { ...data.treePreferences, reverseTimeline: reverse };
    const sample = data.family.people.find((p: { id: string }) => p.id === "e2e-child");
    sample.parents = [];
    data.family.people.find((p: { id: string }) => p.id === "e2e-grandchild").parents = ["e2e-child", "e2e-spouse"];
    if (phase) sample.birth = "1966-02-03";
    data.family.people.push(...Array.from({ length: 210 }, (_, i) => ({ ...sample,
      id: `isolated-${i}`, name: `Тест ${i}`, birth: "", parents: [], spouses: [], awards: [] })));
    if (phase >= 2) data.family.people.push({ ...sample, id: "new-leaf", name: "Новый потомок", birth: "1995",
      parents: ["e2e-child", "e2e-spouse"], spouses: [], awards: [] });
    data.user.personId = null;
    if (phase >= 3) {
      const anchor = data.family.people.find((p: { id: string }) => p.id === "e2e-grandchild");
      anchor.spouses = ["new-partner"];
      data.family.people.push({ ...sample, id: "new-partner", name: "Новый супруг", birth: "1990",
        parents: [], spouses: [anchor.id], awards: [] },
      ...[1, 2].map(i => ({ ...sample, id: `new-child-${i}`, name: `Ребёнок ${i}`, birth: "2020",
        parents: [anchor.id, "new-partner"], spouses: [], awards: [] })));
    }
    if (phase >= 4) data.user.id = "different-account";
    await route.fulfill({ response, json: data });
  });
  await page.addInitScript(() => {
    const responses: { kind: string; positions: unknown[] }[] = [];
    Object.assign(window, { __localLayouts: responses });
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (String(url).includes("layout.worker")) this.addEventListener("message", event => {
          if (event.data.geometry) responses.push({ kind: event.data.updateKind, positions: event.data.geometry.positions });
        });
      }
    };
  });
  const results = () => page.evaluate(() => (window as typeof window & {
    __localLayouts: { kind: string; positions: [string, { x: number; y: number }][] }[];
  }).__localLayouts);
  const canvas = page.locator(".tree-canvas");
  await page.goto("/tree");
  await expect(canvas).toHaveAttribute("data-layout-ready", "true");
  await expect(canvas).not.toHaveClass(/is-grow|is-layout-settling/);
  const before = (await results())[0];
  expect(before.positions.length).toBeGreaterThan(200);
  phase = 1;
  await page.evaluate(() => { history.pushState(null, "", "/people/e2e-child"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect(canvas).toHaveAttribute("data-layout-update", "retained");
  expect((await results()).at(-1)!.positions).toEqual(before.positions);
  phase = 2;
  await page.evaluate(() => { history.pushState(null, "", "/people/e2e-memorial-person"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect(canvas).toHaveAttribute("data-layout-update", "local");
  const local = (await results()).at(-1)!;
  expect(local.positions.filter(([id]) => id !== "new-leaf")).toEqual(before.positions);
  expect(local.positions.some(([id]) => id === "new-leaf")).toBe(true);
  phase = 3;
  await page.evaluate(() => { history.pushState(null, "", "/people/e2e-spouse"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect.poll(async () => (await results()).at(-1)!.positions.length).toBe(local.positions.length + 3);
  await expect(canvas).toHaveAttribute("data-layout-update", "local");
  expect((await results()).at(-1)!.positions.filter(([id]) => !["new-partner", "new-child-1", "new-child-2"].includes(id))).toEqual(local.positions);
  phase = 4;
  await page.evaluate(() => { history.pushState(null, "", "/people/e2e-child"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect(canvas).toHaveAttribute("data-layout-update", "full");
  expect((await results()).at(-1)!.kind).toBe("full");
  expect(errors).toEqual([]);
});

for (const winner of ["worker", "server"] as const) test(`reopening after a collaborator adds a partner uses the first ready ${winner} layout`, async ({ page }) => {
  const fixture = crowdedFamily(205, 2, false);
  const geometry = localTreeLayout(fixture.next, fixture.input, fixture.geometry, spaceSize)!.geometry;
  let changed = false;
  let releaseShared!: () => void;
  const delayed = new Promise<void>(resolve => { releaseShared = resolve; });
  await page.route("**/api/tree-layout", async route => {
    if (!changed) return route.fulfill({ json: { geometry: null } });
    await delayed;
    const hash = route.request().postDataJSON().hash;
    // The client can abort this request after the Worker wins.
    if (winner === "worker") return route.fulfill({ json: { hash, geometry } }).catch(() => {});
    await route.fulfill({ json: { hash, geometry } });
  });
  await page.route("**/api/family?projection=overview", async route => {
    const response = await route.fetch(), data = await response.json();
    const sample = data.family.people[0];
    data.family.people = (changed ? fixture.next : fixture.input).people.map(p => ({ ...sample, ...p,
      name: p.id, awards: [], sources: [], photos: [], events: [] }));
    data.family.links = [];
    data.user.personId = null;
    data.treePreferences = { ...data.treePreferences, fragmentThreshold: 0, reverseTimeline: false };
    data.reverseTimeline = false;
    await route.fulfill({ response, json: data });
  });
  await page.addInitScript(seed => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      private layout: boolean;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options); this.layout = String(url).includes("layout.worker");
      }
      postMessage(message: unknown) {
        const body = message as { people: unknown[]; links: unknown[]; previousInput?: unknown };
        if (this.layout && !sessionStorage.getItem("history-seeded") && !body.previousInput) {
          sessionStorage.setItem("history-seeded", "yes");
          super.postMessage({ ...body, previousInput: { people: body.people, links: body.links }, previousGeometry: seed });
        } else if (this.layout && body.previousInput) {
          Object.assign(window, { releaseHistory: () => super.postMessage(message) });
        } else super.postMessage(message);
      }
    };
  }, fixture.geometry);
  const canvas = page.locator(".tree-canvas");
  await page.goto("/tree");
  await expect(canvas).toHaveAttribute("data-layout-ready", "true");
  await expect.poll(() => stored(page)).toBe(1);
  changed = true;
  const sent = page.waitForRequest(request => new URL(request.url()).pathname === "/api/tree-layout");
  try {
    await page.reload();
    await sent;
    await expect.poll(() => page.evaluate(() => "releaseHistory" in window)).toBe(true);
    if (winner === "worker") await page.evaluate(() => (window as typeof window & { releaseHistory: () => void }).releaseHistory());
    else releaseShared();
    const update = winner === "worker" ? "local" : "cached";
    await expect(canvas).toHaveAttribute("data-layout-ready", "true");
    await expect(canvas).toHaveAttribute("data-layout-update", update);
    releaseShared();
    await expect.poll(() => stored(page)).toBe(2);
    await expect(canvas).toHaveAttribute("data-layout-update", update);
  } finally {
    releaseShared();
  }
});

test("medium tree edits pass the previous geometry to the layout worker", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop");
  const people = randomFamily(5, 4);
  await page.route("**/api/family?projection=overview", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.family.people = people.map((person) => ({
      ...person,
      name: person.id,
      surname: "Тестов",
      patronymic: "",
      sex: "m",
      birthPlace: "",
      sources: [],
      generation: 1,
      column: 0,
    }));
    data.family.links = [];
    data.family.photos = [];
    data.partial = false;
    data.user.personId = null;
    await route.fulfill({ response, json: data });
  });
  await page.addInitScript(() => {
    const requests: { people: number; previous: number }[] = [];
    Object.assign(window, { __layoutHistoryRequests: requests });
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      postMessage(message: unknown, transfer: Transferable[] | StructuredSerializeOptions = []) {
        if (message && typeof message === "object" && "people" in message && "mode" in message) {
          const request = message as { people: unknown[]; previousGeometry?: { positions: unknown[] } };
          requests.push({ people: request.people.length, previous: request.previousGeometry?.positions.length || 0 });
        }
        if (Array.isArray(transfer)) super.postMessage(message, transfer);
        else super.postMessage(message, transfer);
      }
    };
  });
  const requests = () => page.evaluate(() =>
    (window as typeof window & { __layoutHistoryRequests: { people: number; previous: number }[] })
      .__layoutHistoryRequests);
  // Open the ancestor at a readable scale: the distant overview deliberately
  // omits individual branch controls, so it is not an editing surface.
  await page.goto("/people/g-0-0");
  await expect(page.locator(".tree-canvas")).not.toHaveClass(/is-grow|is-layout-settling/, { timeout: 30_000 });
  await expect.poll(async () => (await requests()).length).toBe(1);
  const collapse = page.getByTestId("rf__node-g-0-0").getByRole("button", { name: /Свернуть/ });
  await collapse.click();
  await expect.poll(async () => (await requests()).length).toBe(2);
  const history = await requests();
  expect(history[0].people).toBeGreaterThan(100);
  expect(history[1].people).toBeGreaterThan(100);
  expect(history[1].people).toBeLessThanOrEqual(200);
  expect(history[1].previous).toBeGreaterThan(100);
});

async function observeLayouts(page: Page) {
  // These scenarios exercise browser storage and its local Worker fallback.
  // The independent shared-cache suite exercises successful server hits.
  await page.route("**/api/tree-layout", route => route.fulfill({ json: { geometry: null } }));
  await page.addInitScript(() => {
    const state = { requests: 0 };
    Object.assign(window, { __layoutCacheTest: state });
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      postMessage(
        message: unknown,
        transfer: Transferable[] | StructuredSerializeOptions = [],
      ) {
        if (
          message &&
          typeof message === "object" &&
          "people" in message &&
          "mode" in message
        )
          state.requests++;
        if (Array.isArray(transfer)) super.postMessage(message, transfer);
        else super.postMessage(message, transfer);
      }
    };
  });
}
const requests = (page: Page) =>
  page.evaluate(
    () =>
      (window as typeof window & { __layoutCacheTest: { requests: number } })
        .__layoutCacheTest.requests,
  );
const stored = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open("drevo-layout-cache", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction("layouts");
          const count = tx.objectStore("layouts").count();
          count.onsuccess = () => resolve(count.result);
          tx.oncomplete = () => db.close();
        };
      }),
  );
async function ready(page: Page) {
  await expect(page.getByTestId("rf__node-e2e-child")).toBeAttached();
  await expect(page.locator(".tree-canvas")).not.toHaveClass(
    /is-grow|is-layout-settling/,
  );
}

test("selection does not recalculate and reopening a branch reuses complete geometry", async ({
  page,
}) => {
  await observeLayouts(page);
  await page.goto("/people/e2e-child");
  await ready(page);
  expect(await requests(page)).toBe(1);
  await expect.poll(() => stored(page)).toBe(1);
  await page.evaluate(() => {
    history.pushState(null, "", "/people/e2e-memorial-person");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.locator(".inspector-dock")).toContainText("Иван");
  await page.evaluate(() => {
    history.pushState(null, "", "/people/e2e-child");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.locator(".inspector-dock")).toContainText("Пётр");
  expect(await requests(page)).toBe(1);
  const child = page.getByTestId("rf__node-e2e-child");
  await page.locator(".inspector-dock")
    .getByRole("button", { name: "Закрыть панель", exact: true }).click();
  await child
    .getByRole("button", { name: /Свернуть (потомков|ветвь)/ })
    .click();
  await expect(page.getByTestId("rf__node-e2e-grandchild")).toHaveCount(0);
  await ready(page);
  expect(await requests(page)).toBe(2);
  await child
    .getByRole("button", { name: /Развернуть (потомков|ветвь)/ })
    .click();
  await expect(page.getByTestId("rf__node-e2e-grandchild")).toBeAttached();
  await ready(page);
  expect(await requests(page)).toBe(2);
});

test("reload uses persistent geometry; changed birth and access policy require fresh layouts", async ({
  page,
}) => {
  await observeLayouts(page);
  let change: "none" | "birth" | "access" = "none";
  await page.route("**/api/family?projection=overview", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    if (change === "birth")
      data.family.people.find(
        (p: { id: string }) => p.id === "e2e-child",
      ).birth = "1966-02-03";
    if (change === "access") data.user.id = "different-user";
    await route.fulfill({ response, json: data });
  });
  await page.goto("/people/e2e-child");
  await ready(page);
  await expect.poll(() => stored(page)).toBe(1);
  await page.reload();
  await ready(page);
  expect(await requests(page)).toBe(0);
  change = "birth";
  await page.reload();
  await ready(page);
  expect(await requests(page)).toBe(1);
  change = "access";
  await page.reload();
  await ready(page);
  expect(await requests(page)).toBe(1);
});

test("damaged persistent geometry falls back to a fresh calculation", async ({
  page,
}) => {
  await observeLayouts(page);
  await page.goto("/people/e2e-child");
  await ready(page);
  await expect.poll(() => stored(page)).toBe(1);
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("drevo-layout-cache", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction("layouts", "readwrite");
          const store = tx.objectStore("layouts");
          const records = store.getAll();
          records.onsuccess = () => {
            for (const record of records.result)
              store.put({ ...record, value: "broken" });
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  await ready(page);
  expect(await requests(page)).toBe(1);
});

test("disabled IndexedDB does not prevent rendering the tree", async ({
  page,
}) => {
  await observeLayouts(page);
  await page.addInitScript(() => {
    indexedDB.open = () => {
      throw new Error("Storage disabled");
    };
  });
  await page.goto("/people/e2e-child");
  await ready(page);
  expect(await requests(page)).toBe(1);
});

test("a stalled IndexedDB open cannot hold up the tree", async ({ page }) => {
  await observeLayouts(page);
  await page.addInitScript(() => {
    indexedDB.open = () => ({}) as IDBOpenDBRequest;
  });
  await page.goto("/people/e2e-child");
  await ready(page);
  expect(await requests(page)).toBe(1);
});
