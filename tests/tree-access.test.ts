import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { openPromise } from "yauzl";
import { openArchive } from "../src/server/database.ts";
import { startServer } from "../src/server/index.ts";
import {
  validateFamily,
  type Family,
  type Person,
} from "../src/domain/index.ts";
import { projectFamilyForUser } from "../src/domain/tree-access.ts";
import { removePerson } from "../src/domain/mutations.ts";

const person = (id: string, parents: string[] = []): Person => ({
  id,
  name: id,
  surname: "Тестов",
  patronymic: "",
  sex: "u",
  birth: "",
  birthPlace: "",
  parents,
  spouses: [],
  sources: [],
  generation: 1,
  column: 0,
});
const partnerImageName = "11111111-1111-4111-8111-111111111111.png";
const partnerDocumentName = "11111111-1111-4111-8111-111111111112.pdf";
const coParentImageName = "11111111-1111-4111-8111-111111111113.png";
const coParentDocumentName = "11111111-1111-4111-8111-111111111114.pdf";
const family: Family = {
  title: "Проверка доступа",
  description: "",
  demo: false,
  people: [
    person("ancestor"),
    { ...person("me", ["ancestor"]), spouses: ["partner"] },
    person("sibling", ["ancestor"]),
    { ...person("niece", ["sibling", "co-parent"]),
      parentClaims: [{ parentId: "co-parent", confidence: "confirmed" }] },
    { ...person("partner", ["partner-parent"]), spouses: ["me", "partner-other"],
      photo: `/media/${partnerImageName}`,
      sources: [{ title: "Partner record", type: "архив", reference: "",
        url: `/media/${partnerDocumentName}#page=2` }],
      parentClaims: [{ parentId: "partner-parent", confidence: "confirmed" }] },
    person("partner-parent"),
    person("partner-child", ["partner"]),
    { ...person("partner-other"), spouses: ["partner"] },
    { ...person("co-parent", ["co-grandparent"]), spouses: ["co-other"],
      photo: `/media/${coParentImageName}`,
      sources: [{ title: "Co-parent record", type: "архив", reference: "",
        url: `/media/${coParentDocumentName}#page=1` }] },
    person("co-grandparent"),
    person("co-sibling", ["co-grandparent"]),
    person("co-other-child", ["co-parent"]),
    { ...person("co-other"), spouses: ["co-parent"] },
    { ...person("hidden"), photo: "/media/secret.png",
      sources: [{ title: "Hidden record", type: "архив", reference: "",
        url: "/media/secret.pdf#page=2" }] },
  ],
  links: [
    { id: "god", type: "godparent", from: "hidden", to: "me" },
    { id: "visible-god", type: "godparent", from: "sibling", to: "partner" },
    { id: "step-to-partner-child", type: "step_parent", from: "me", to: "partner-child" },
  ],
  unions: [
    { id: "visible-union", type: "marriage", participants: ["me", "partner"] },
    { id: "hidden-union", type: "marriage", participants: ["partner", "partner-other"] },
  ],
  photos: [
    { id: "partner-photo", title: "Супруг на общем снимке", url: `/media/${partnerImageName}`,
      tags: ["partner", "hidden"].map((personId) => ({
        id: `tag-${personId}`, personId, x: 0, y: 0, width: 0.1, height: 0.1,
      })) },
    { id: "hidden-photo", title: "Закрытая ветвь", url: "/media/secret.png",
      tags: [{ id: "secret-tag", personId: "hidden", x: 0, y: 0, width: 0.1, height: 0.1 }] },
  ],
};

const bloodIds = ["ancestor", "me", "sibling", "niece", "partner", "partner-parent", "partner-child", "co-parent"];

test("кровные доступны со вторым родителем без брака, без его предков и боковых ветвей", () => {
  const user = {
    id: "relative",
    name: "Участник",
    role: "relative" as const,
    approved: true,
    createdAt: "",
    personId: "me",
    treeAccess: "common_ancestors" as const,
  };
  const projected = projectFamilyForUser(family, user);
  assert.deepEqual(
    projected.people.map((p) => p.id),
    bloodIds,
  );
  const partner = projected.people.find((p) => p.id === "partner")!;
  assert.deepEqual(projected.people.find((p) => p.id === "niece")!.parents, ["sibling", "co-parent"]);
  assert.deepEqual(projected.people.find((p) => p.id === "niece")!.parentClaims,
    [{ parentId: "co-parent", confidence: "confirmed" }]);
  assert.deepEqual(projected.people.find((p) => p.id === "co-parent")!.parents, []);
  assert.deepEqual(projected.people.find((p) => p.id === "co-parent")!.spouses, []);
  assert.deepEqual(partner.parents, ["partner-parent"]);
  assert.deepEqual(partner.parentClaims, [{ parentId: "partner-parent", confidence: "confirmed" }]);
  assert.deepEqual(partner.spouses, ["me"]);
  assert.deepEqual(projected.links?.map((link) => link.id), ["visible-god", "step-to-partner-child"]);
  assert.deepEqual(projected.unions?.map((union) => union.id), ["visible-union"]);
  assert.deepEqual(projected.photos?.map((photo) => photo.id), ["partner-photo"]);
  assert.deepEqual(projected.photos?.[0].tags.map((tag) => tag.personId), ["partner"]);
  validateFamily(projected);
  assert.deepEqual(family.people.find((p) => p.id === "partner")?.parents, ["partner-parent"]);
  assert.deepEqual(family.people.find((p) => p.id === "partner")?.spouses, ["me", "partner-other"]);
  assert.equal(family.photos?.[0].tags.length, 2,
    "projection removes inaccessible references without changing archive records");
  const withOwn = {
    ...family,
    people: [...family.people, { ...person("new-branch", ["hidden"]),
      createdBy: user.id, spouses: ["partner-other"],
      parentClaims: [{ parentId: "hidden", confidence: "confirmed" as const }] }],
  };
  const ownProjection = projectFamilyForUser(withOwn, user);
  assert.deepEqual(ownProjection.people.map((p) => p.id), [...bloodIds, "new-branch"]);
  const own = ownProjection.people.at(-1)!;
  assert.deepEqual(own.parents, []);
  assert.deepEqual(own.parentClaims, []);
  assert.deepEqual(own.spouses, []);
  validateFamily(ownProjection);
  assert.deepEqual(projectFamilyForUser(withOwn, { ...user, personId: undefined })
    .people.map((p) => p.id), ["new-branch"],
  "an unlinked own card does not seed a blood or spouse network");
  assert.deepEqual(projectFamilyForUser(family, { ...user, treeAccess: "all" }).people,
    family.people, "full archive access is unchanged");
});

test("кровный доступ включает явные партнёрства без открытия других союзов партнёра", () => {
  const data: Family = {
    ...family,
    people: [...family.people, person("civil-partner", ["hidden"]), person("partnership-partner"),
      person("partner-another-union"), { ...person("own-isolated"), createdBy: "relative" },
      person("own-isolated-partner")],
    unions: [
      ...(family.unions || []),
      { id: "civil", type: "civil_union", participants: ["me", "civil-partner"] },
      { id: "partnership", type: "partnership", participants: ["partnership-partner", "sibling"] },
      { id: "partner-chain", type: "partnership", participants: ["civil-partner", "partner-another-union"] },
      { id: "own-chain", type: "partnership", participants: ["own-isolated", "own-isolated-partner"] },
    ],
  };
  const before = structuredClone(data);
  const user = { id: "relative", name: "Relative", role: "reader" as const, approved: true,
    createdAt: "", personId: "me", treeAccess: "common_ancestors" as const };
  const projected = projectFamilyForUser(data, user);
  assert.deepEqual(projected.people.map((person) => person.id),
    [...bloodIds, "hidden", "civil-partner", "partnership-partner", "own-isolated"]);
  assert.deepEqual(projected.people.find((person) => person.id === "civil-partner")?.parents, ["hidden"]);
  assert.deepEqual(projected.unions?.map((union) => union.id), ["visible-union", "civil", "partnership"]);
  validateFamily(projected);
  assert.deepEqual(data, before);
});

test("родня бывшего супруга и явная ветвь доступны без перехода по цепочке браков", () => {
  const data: Family = {
    ...family,
    people: [...family.people, person("ex", ["ex-parent"]), person("ex-parent"), person("ex-sibling", ["ex-parent"])],
    unions: [...family.unions!, { id: "ended", type: "marriage", participants: ["me", "ex"], divorce: { date: "1990" } }],
  };
  const user = { id: "reader", name: "", createdAt: "", role: "reader" as const,
    treeAccess: "common_ancestors" as const, personId: "me" };
  const read = (roots?: string[]) => new Set(projectFamilyForUser(data, { ...user, branchRootIds: roots }).people.map(p => p.id));
  const ordinary = read();
  assert.ok(ordinary.has("ex-sibling") && ordinary.has("ex-parent"));
  assert.ok(ordinary.has("co-parent") && !ordinary.has("co-sibling"));
  const extra = read(["co-parent", "co-parent"]);
  assert.ok(extra.has("co-sibling") && extra.has("co-grandparent") && extra.has("co-other"));
  assert.ok(!extra.has("partner-other") && !extra.has("hidden"));
  assert.deepEqual(read(["unknown"]), ordinary);
});

test("привязка аккаунта и область видимости действуют во всех основных HTTP-маршрутах", async () => {
  const dir = mkdtempSync(join(tmpdir(), "drevo-tree-access-"));
  const path = join(dir, "drevo.sqlite");
  const original = Object.fromEntries(
    [
      "PUBLIC_ORIGIN",
      "YANDEX_CLIENT_ID",
      "YANDEX_CLIENT_SECRET",
      "ARCHIVE_PRIVATE",
    ].map((key) => [key, process.env[key]]),
  );
  process.env.PUBLIC_ORIGIN = "https://drevo.kiiko.ru";
  process.env.YANDEX_CLIENT_ID = "test-client";
  process.env.YANDEX_CLIENT_SECRET = "test-secret";
  process.env.ARCHIVE_PRIVATE = "1";
  let app: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    await (await openArchive(path, family)).close();
    mkdirSync(join(dir, "uploads"));
    writeFileSync(
      join(dir, "uploads", "secret.png"),
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    writeFileSync(join(dir, "uploads", "secret.pdf"), "%PDF-1.4\n%%EOF\n");
    writeFileSync(join(dir, "uploads", partnerImageName),
      await sharp({ create: { width: 2, height: 2, channels: 3, background: "blue" } })
        .png().toBuffer());
    writeFileSync(join(dir, "uploads", partnerDocumentName), "%PDF-1.4\n%%EOF\n");
    writeFileSync(join(dir, "uploads", coParentImageName),
      await sharp({ create: { width: 4, height: 4, channels: 3, background: "#aabfa0" } }).png().toBuffer());
    writeFileSync(join(dir, "uploads", coParentDocumentName), "%PDF-1.4\n%%EOF\n");
    const provider: typeof fetch = async (url, options) =>
      String(url).includes("/token")
        ? Response.json({
            access_token: (options!.body as URLSearchParams).get("code"),
          })
        : Response.json({
            id: (
              options!.headers as Record<string, string>
            ).Authorization.slice(6),
            display_name: "Участник",
          });
    app = await startServer(0, path, true, provider);
    const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    const request = (
      route: string,
      cookie = "",
      method = "GET",
      body?: unknown,
      revision?: number,
    ) =>
      fetch(base + route, {
        method,
        headers: {
          Cookie: cookie,
          Origin: "https://drevo.kiiko.ru",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(revision === undefined ? {} : { "If-Match": String(revision) }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const login = async (id: string) => {
      const start = await fetch(base + "/auth/yandex", { redirect: "manual" });
      const state = new URL(start.headers.get("location")!).searchParams.get(
        "state",
      );
      const response = await fetch(
        base + `/auth/yandex/callback?state=${state}&code=${id}`,
        {
          headers: { Cookie: start.headers.getSetCookie()[0].split(";")[0] },
          redirect: "manual",
        },
      );
      assert.equal(response.status, 303);
      return response.headers
        .getSetCookie()
        .find((item) => item.startsWith("drevo_session="))!
        .split(";")[0];
    };
    const admin = await login("admin"),
      relative = await login("relative"),
      reader = await login("reader");
    assert.equal(
      (await request("/api/users/reader", admin, "PATCH", { role: "reader" }))
        .status,
      200,
    );
    assert.equal(
      (
        await request("/api/users/relative", admin, "PATCH", {
          role: "relative",
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await request("/api/users/relative", admin, "PATCH", {
          personId: "me",
          treeAccess: "common_ancestors",
        })
      ).status,
      200,
    );
    const session = await request("/api/session", relative).then((res) =>
      res.json(),
    );
    assert.equal(session.user.personId, "me");
    assert.equal(session.user.treeAccess, "common_ancestors");
    assert.equal(
      (
        await request("/api/users/relative", admin, "PATCH", {
          personId: "missing",
          treeAccess: "common_ancestors",
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await request("/api/users/admin", admin, "PATCH", {
          personId: "me",
          treeAccess: "all",
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await request("/api/settings", admin, "PUT", {
          publicTree: true,
          publicAlbums: false,
          reverseTimeline: false,
        })
      ).status,
      400,
    );
    const overview = await request(
      "/api/family?projection=overview",
      relative,
    ).then((res) => res.json());
    assert.deepEqual(
      overview.family.people.map((p: Person) => p.id),
      bloodIds,
    );
    assert.equal(overview.totals.people, bloodIds.length);
    const page = await request(
      `/api/family?projection=page&collection=people&offset=0&token=${encodeURIComponent(overview.pageToken)}`,
      relative,
    ).then((res) => res.json());
    assert.deepEqual(
      page.items.map((p: Person) => p.id),
      bloodIds,
    );
    const complete = await request("/api/family", relative).then((res) =>
      res.json(),
    );
    assert.deepEqual(complete.family.people.map((p: Person) => p.id), bloodIds);
    assert.deepEqual(complete.family.people.find((p: Person) => p.id === "co-parent").parents,
      [], "an unmarried co-parent does not expose their own ancestry in the HTTP snapshot");
    assert.deepEqual(complete.family.people.find((p: Person) => p.id === "partner")
      .parents, ["partner-parent"]);
    assert.deepEqual(complete.family.people.find((p: Person) => p.id === "partner")
      .spouses, ["me"]);
    assert.deepEqual(complete.family.links.map((link: { id: string }) => link.id),
      ["visible-god", "step-to-partner-child"]);
    assert.deepEqual(complete.family.unions.map((union: { id: string }) => union.id),
      ["visible-union"]);
    assert.deepEqual(complete.family.photos.map((photo: { id: string }) => photo.id),
      ["partner-photo"]);
    assert.deepEqual(complete.family.photos[0].tags.map((tag: { personId: string }) => tag.personId),
      ["partner"]);
    validateFamily(complete.family);
    assert.equal((await request("/api/family/changes", relative, "POST", {
      changes: [{ collection: "people", id: "partner", field: "name",
        before: "partner", after: "Подмена имени супруга" }],
    }, complete.revision)).status, 403,
    "being allowed to read a spouse does not grant ownership of their record");
    assert.equal((await app.archive.meta()).revision, complete.revision);
    assert.equal(
      (
        await request(
          "/api/offline/export?scope=family&anchor=hidden",
          relative,
        )
      ).status,
      404,
    );
    const offline = await request("/api/offline/export?scope=all", relative);
    assert.equal(offline.status, 200);
    const offlinePath = join(dir, "scoped-offline.zip");
    writeFileSync(offlinePath, Buffer.from(await offline.arrayBuffer()));
    const zip = await openPromise(offlinePath);
    let exportedFamily: Family | undefined;
    const exportedEntries: string[] = [];
    for await (const entry of zip.eachEntry()) {
      exportedEntries.push(entry.fileName);
      if (entry.fileName !== "family.json") continue;
      const chunks: Buffer[] = [];
      for await (const chunk of await zip.openReadStreamPromise(entry))
        chunks.push(Buffer.from(chunk));
      exportedFamily = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    }
    assert.deepEqual(
      exportedFamily?.people.map((p) => p.id),
      bloodIds,
    );
    assert.ok(!JSON.stringify(exportedFamily).includes("hidden"));
    assert.ok(exportedEntries.some((name) => name.endsWith(partnerImageName)),
      "a visible spouse's original photograph is exported");
    assert.ok(exportedEntries.some((name) => name.endsWith(partnerDocumentName)),
      "a visible spouse's cited PDF is exported");
    for (const name of [coParentImageName, coParentDocumentName])
      assert.ok(exportedEntries.some((entry) => entry.endsWith(name)),
        "an unmarried co-parent's portrait and source are included in the scoped export");
    assert.ok(exportedEntries.every((name) => !name.includes("secret")),
      "hidden media is excluded from the exported archive");
    const partnerSearch = await request("/api/people/search?q=partner", relative)
      .then((res) => res.json());
    assert.deepEqual(new Set(partnerSearch.people.map((p: Person) => p.id)), new Set(["partner", "partner-parent", "partner-child"]));
    for (const id of ["co-parent"])
      assert.ok((await request(`/api/people/search?q=${id}`, relative)
        .then((res) => res.json())).people.some((p: Person) => p.id === id),
      `${id} is searchable without a recorded marriage`);
    for (const id of ["co-grandparent", "co-sibling", "co-other-child", "co-other"])
      assert.ok((await request(`/api/people/search?q=${id}`, relative)
        .then((res) => res.json())).people.every((p: Person) =>
        !["co-grandparent", "co-sibling", "co-other-child", "co-other"].includes(p.id)),
      `${id} remains private through the added co-parent`);
    for (const id of ["hidden", "partner-other"])
      assert.equal((await request(`/api/people/search?q=${id}`, relative)
        .then((res) => res.json())).people.length, 0,
      `${id} must remain inaccessible in person search`);
    const exported = await request("/api/export.json", relative).then((res) => res.json());
    assert.deepEqual(exported.people.map((p: Person) => p.id), bloodIds);
    assert.deepEqual(exported.people.find((p: Person) => p.id === "partner").parents, ["partner-parent"]);
    assert.deepEqual(exported.people.find((p: Person) => p.id === "partner").spouses, ["me"]);
    const fullExport = await request("/api/export", relative).then((res) => res.json());
    assert.deepEqual(fullExport.people.map((p: Person) => p.id), bloodIds);
    validateFamily(fullExport);
    assert.deepEqual(fullExport.unions.map((union: { id: string }) => union.id), ["visible-union"]);
    assert.deepEqual(fullExport.photos[0].tags.map((tag: { personId: string }) => tag.personId), ["partner"]);
    assert.equal((await request(`/media/${partnerImageName}`, relative)).status, 200);
    assert.equal((await request(`/media/${partnerDocumentName}`, relative)).status, 200);
    assert.equal((await request(`/media/${coParentImageName}`, relative)).status, 200);
    assert.equal((await request(`/media/${coParentDocumentName}`, relative)).status, 200);
    assert.equal((await request("/media/secret.png", relative)).status, 401);
    assert.equal((await request("/media/secret.pdf", relative)).status, 401);
    assert.equal((await request("/media/secret.png", admin)).status, 200);
    assert.equal((await request("/media/secret.png", reader)).status, 200);
    await app.archive.db
      .prepare(
        "INSERT INTO face_descriptors(id,person_id,data,model) VALUES(?,?,?,?)",
      )
      .run(
        "hidden-face",
        "hidden",
        JSON.stringify(Array(128).fill(0.1)),
        "face-api-1.7.15",
      );
    const face = { descriptor: Array(128).fill(0.1) };
    assert.deepEqual(
      (
        await request("/api/faces/match", relative, "POST", face).then((res) =>
          res.json(),
        )
      ).match,
      null,
    );
    assert.equal(
      (
        await request("/api/faces/match", admin, "POST", face).then((res) =>
          res.json(),
        )
      ).match.personId,
      "hidden",
    );
    assert.equal(
      (
        await request(
          "/api/family",
          relative,
          "PUT",
          complete.family,
          complete.revision,
        )
      ).status,
      403,
    );

    const fresh = person("new-branch");
    const saved = await request(
      "/api/family/changes",
      relative,
      "POST",
      { changes: [{ collection: "people", id: fresh.id, after: fresh }] },
      complete.revision,
    );
    assert.equal(saved.status, 200);
    const own = await saved.json();
    assert.deepEqual(
      own.family.people.map((p: Person) => p.id),
      [...bloodIds, "new-branch"],
    );
    assert.equal(own.family.people.at(-1).createdBy, "relative");
    for (const change of [
      {
        collection: "people",
        id: "new-branch",
        field: "photo",
        after: "/media/secret.png",
      },
      {
        collection: "photos",
        id: "copied-secret",
        after: {
          id: "copied-secret",
          title: "Copy",
          url: "/media/secret.png",
          tags: [],
        },
      },
    ]) {
      const denied = await request(
        "/api/family/changes",
        relative,
        "POST",
        { changes: [change] },
        own.revision,
      );
      assert.equal(
        denied.status,
        403,
        "assigning a known hidden URL must not grant access",
      );
      assert.equal((await app.archive.meta()).revision, own.revision);
    }
    const historyBeforeCitations = (await app.archive.db.prepare(
      "SELECT count(*) AS count FROM history",
    ).get())?.count;
    for (const url of ["/media/secret.png", "/media/secret.pdf#page=2"]) {
      const denied = await request(
        "/api/family/changes", relative, "POST",
        { changes: [{ collection: "people", id: "new-branch", field: "sources",
          before: [], after: [{ title: "Forged", type: "архив", reference: "", url }] }] },
        own.revision,
      );
      assert.equal(denied.status, 403,
        "an own inline citation must not attach previously hidden media");
      assert.equal((await app.archive.meta()).revision, own.revision);
      assert.equal((await request(url.split(/[?#]/, 1)[0], relative)).status, 401);
    }
    assert.equal((await app.archive.db.prepare(
      "SELECT count(*) AS count FROM history",
    ).get())?.count, historyBeforeCitations);
    assert.deepEqual((await app.archive.read()).family.people.find(
      (item) => item.id === "new-branch")?.sources, []);
    assert.equal((await request("/media/secret.png", relative)).status, 401);
    assert.equal(
      (
        await request(
          "/api/family/changes",
          relative,
          "POST",
          {
            changes: [
              {
                collection: "people",
                id: "new-branch",
                field: "parents",
                before: [],
                after: ["hidden"],
              },
            ],
          },
          own.revision,
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await request(
          "/api/family/changes",
          relative,
          "POST",
          {
            changes: [
              {
                collection: "people",
                id: "hidden",
                field: "name",
                before: "hidden",
                after: "Подмена",
              },
            ],
          },
          own.revision,
        )
      ).status,
      403,
    );
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "green" },
    })
      .png()
      .toBuffer();
    const upload = await fetch(base + "/api/portraits", {
      method: "POST",
      headers: {
        Cookie: relative,
        Origin: "https://drevo.kiiko.ru",
        "Content-Type": "image/png",
        "X-Drevo-Upload": "1",
        "If-Match": String(own.revision),
      },
      body: new Uint8Array(png).buffer,
    });
    assert.equal(upload.status, 201);
    const uploaded = await upload.json();
    writeFileSync(join(dir, "uploads", "orphan.png"), png);
    assert.equal(
      (await request(uploaded.url, relative)).status,
      200,
      "own pending portrait is readable before assignment",
    );
    for (const route of [
      uploaded.url,
      `${uploaded.url}?variant=thumb`,
      `${uploaded.url}?variant=tiny`,
      `${uploaded.url}?variant=avatar`,
      "/media/orphan.png",
    ])
      assert.equal(
        (await request(route, reader)).status,
        401,
        "a full-archive reader cannot read another user's pending or orphaned media",
      );
    assert.equal((await request(uploaded.url)).status, 401);
    const attached = await request(
      "/api/family/changes",
      relative,
      "POST",
      {
        changes: [
          {
            collection: "people",
            id: "new-branch",
            field: "photo",
            after: uploaded.url,
          },
        ],
      },
      own.revision,
    );
    assert.equal(attached.status, 200);
    await app.archive.db.prepare("DELETE FROM media_upload_grants").run();
    assert.equal((await request(uploaded.url, reader)).status, 200);
    assert.equal(
      (await request(uploaded.url, relative)).status,
      200,
      "assigned portrait uses regular scope checks",
    );
    assert.equal(
      (
        await request("/api/users/relative", admin, "PATCH", {
          treeAccess: "all",
        })
      ).status,
      200,
    );
    assert.equal(
      (await request("/api/family", relative).then((res) => res.json())).family
        .people.length,
      family.people.length + 1,
    );
    assert.equal(
      (
        await request("/api/settings", admin, "PUT", {
          publicTree: true,
          publicAlbums: false,
          reverseTimeline: false,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await request("/api/users/relative", admin, "PATCH", {
          treeAccess: "common_ancestors",
        })
      ).status,
      200,
    );
    const beforeRemoval = await app.archive.read();
    await app.archive.write(
      {
        ...beforeRemoval.family,
        people: beforeRemoval.family.people.map((person) =>
          person.id === "new-branch" ? { ...person, photo: undefined } : person,
        ),
      },
      beforeRemoval.revision,
    );
    assert.equal((await request(uploaded.url, reader)).status, 401);
    const patchRoots = (cookie: string, fields: Record<string, unknown>) =>
      request("/api/users/relative", cookie, "PATCH", fields);
    const setRoots = { branchRootIds: ["hidden"], expectedBranchRootIds: [] };
    assert.equal((await patchRoots(relative, setRoots)).status, 403);
    assert.equal((await patchRoots(admin, { branchRootIds: ["missing"] })).status, 400);
    assert.equal((await patchRoots(admin, { branchRootIds: ["hidden", "hidden"] })).status, 400);
    const grant = await patchRoots(admin, setRoots);
    assert.equal(grant.status, 200);
    assert.deepEqual((await grant.json()).user.branchRootIds, ["hidden"]);
    assert.equal((await patchRoots(admin, { branchRootIds: [], expectedBranchRootIds: [] })).status, 409);
    const readScope = async (route = "/api/family?projection=overview", cookie = relative) =>
      (await request(route, cookie)).json();
    const granted = await readScope();
    assert.ok(granted.family.people.some((person: Person) => person.id === "hidden"));
    const preview = await readScope("/preview/relative/api/family?projection=overview", admin);
    assert.deepEqual(preview.family.people, granted.family.people);
    assert.deepEqual((await readScope("/api/session")).user.branchRootIds, ["hidden"]);
    assert.equal((await patchRoots(admin, { treeAccess: "all" })).status, 200);
    assert.equal((await patchRoots(admin, { treeAccess: "common_ancestors" })).status, 200);
    assert.deepEqual((await readScope("/api/session")).user.branchRootIds, ["hidden"]);
    assert.equal((await patchRoots(admin, { branchRootIds: [], expectedBranchRootIds: ["hidden"] })).status, 200);
    assert.ok(!(await readScope()).family.people.some((person: Person) => person.id === "hidden"));
    assert.equal((await patchRoots(admin, setRoots)).status, 200);
    const beforeEdit = await app.archive.read();
    const afterEdit = await app.archive.write({ ...beforeEdit.family,
      people: beforeEdit.family.people.map(p => p.id === "hidden" ? { ...p, name: "Изменённое имя" } : p),
    }, beforeEdit.revision);
    assert.deepEqual((await readScope("/api/session")).user.branchRootIds, ["hidden"],
      "writing the whole tree preserves roots whose cards still exist");
    const afterDeletion = await app.archive.write(removePerson(afterEdit.family, "hidden"), afterEdit.revision);
    await app.archive.write({ ...afterDeletion.family, people: [...afterDeletion.family.people, person("hidden")] }, afterDeletion.revision);
    assert.deepEqual((await readScope("/api/session")).user.branchRootIds ?? [], [],
      "reusing the deleted person's id must not revive their branch grant");
  } finally {
    await app?.close();
    for (const [key, value] of Object.entries(original))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    rmSync(dir, { recursive: true, force: true });
  }
});
