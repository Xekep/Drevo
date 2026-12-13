import { storeDatabase } from "../src/server/store-database.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { openArchive } from "../src/server/database.ts";
import type { createAuth } from "../src/server/auth.ts";
import { settingsStore } from "../src/server/settings.ts";
import {
  geocodingStore,
  type GeocodingStore,
} from "../src/server/geocoding.ts";
import { initializeArchiveSchema } from "../src/server/schema.ts";
import { placesHttp } from "../src/server/places-http.ts";
import type { Family } from "../src/domain/types.ts";

const family: Family = {
  title: "Места",
  description: "",
  demo: false,
  people: [
    {
      id: "person",
      surname: "Тестов",
      name: "Иван",
      patronymic: "",
      sex: "m",
      birth: "1950",
      birthPlace: "Москва",
      parents: [],
      spouses: [],
      sources: [],
      generation: 1,
      column: 0,
    },
  ],
};

test("places HTTP searches only visible family places and rechecks access after locate", async () => {
  const archive = await openArchive(":memory:", family);
  let publicTree = true,
    calls = 0,
    revokeOnLocate = false;
  const auth = {
      currentUser: () => null,
      canRead: () => false,
      canEdit: () => false,
    } as unknown as Awaited<ReturnType<typeof createAuth>>,
    visibility = {
      read: () => ({
        publicTree,
        publicAlbums: false,
        reverseTimeline: false,
      }),
    } as unknown as Awaited<ReturnType<typeof settingsStore>>,
    geocoding: GeocodingStore = {
      async locate(query) {
        calls++;
        if (revokeOnLocate) publicTree = false;
        return { query, candidates: [] };
      },
      close() {},
    },
    handler = placesHttp({
      archive,
      auth,
      visibility,
      geocoding,
    }),
    server = createServer(async (req, res) => {
      if (await handler(req, res, new URL(req.url || "/", "http://localhost")))
        return;
      res.writeHead(404).end();
    });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    let response = await fetch(
      base + "/api/places/locate?q=" + encodeURIComponent("Москва"),
      { headers: { "X-Drevo-Map": "1" } },
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).query, "Москва");
    assert.equal(calls, 1);

    response = await fetch(
      base + "/api/places/locate?q=" + encodeURIComponent("Неизвестно"),
      { headers: { "X-Drevo-Map": "1" } },
    );
    assert.equal(response.status, 403);
    assert.equal(calls, 1, "скрытое место не уходит во внешний geocoder");

    publicTree = true;
    revokeOnLocate = true;
    response = await fetch(
      base + "/api/places/locate?q=" + encodeURIComponent("Москва"),
      { headers: { "X-Drevo-Map": "1" } },
    );
    assert.equal(response.status, 403);
    assert.equal(calls, 2);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await archive.close();
  }
});

test("closed geocoding store rejects further work", async () => {
  const db = new DatabaseSync(":memory:");
  initializeArchiveSchema(db);
  const store = geocodingStore(
    storeDatabase(db),
    async () => Response.json({ features: [] }),
    0,
  );
  try {
    store.close();
    await assert.rejects(store.locate("Москва"), /остановлен/);
  } finally {
    db.close();
  }
});

test("индекс мест учитывает допуск, ревизию и отключение внешнего поиска", async () => {
  const archive = await openArchive(":memory:", { ...family, people: [
    { ...family.people[0], birthPlace: "Москва, ул. Мира, дом 5" },
    { ...family.people[0], id: "second", birthPlace: "Тула" },
  ] });
  const settings = await settingsStore(archive.db);
  let reads = 0;
  const read = archive.read;
  archive.read = async () => { reads++; return read(); };
  const user = { id: "user", role: "reader", personId: "person", approved: true,
    treeAccess: "common_ancestors", branchRootIds: [] as string[] };
  const auth = {
    currentUser: () => user, canRead: () => true, canEdit: () => false,
  } as unknown as Awaited<ReturnType<typeof createAuth>>;
  const queries: string[] = [];
  const handler = placesHttp({ archive, auth, visibility: settings,
    geocoding: { async locate(query) {
      queries.push(query);
      if (query === "Тула") user.branchRootIds = [];
      return { query, candidates: [] };
    }, close() {} },
  });
  const server = createServer(async (req, res) => {
    await handler(req, res, new URL(req.url!, "http://localhost"));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const locate = (q: string) => fetch("http://127.0.0.1:" + address.port +
    "/api/places/locate?q=" + encodeURIComponent(q), { headers: { "X-Drevo-Map": "1" } });
  try {
    assert.equal((await locate("Москва, ул. Мира, дом 5")).status, 200);
    assert.equal((await locate("Москва")).status, 200);
    assert.equal((await locate("Тула")).status, 403);
    assert.deepEqual(queries, ["Москва", "Москва"]);
    assert.equal(reads, 1);
    user.branchRootIds = ["second"];
    assert.equal((await locate("Тула")).status, 403, "ветвь отозвана во время ожидания");
    assert.deepEqual(queries, ["Москва", "Москва", "Тула"]);
    const snapshot = await read();
    snapshot.family.people[0].birthPlace = "Омск";
    await archive.write(snapshot.family, snapshot.revision);
    assert.equal((await locate("Москва")).status, 403);
    assert.equal((await locate("Омск")).status, 200);
    await settings.write({ publicTree: false, publicAlbums: false, externalGeocoding: false });
    assert.equal((await (await locate("Омск")).json()).disabled, true);
    assert.equal(queries.length, 4);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await archive.close();
  }
});
