import type { StoreDatabase } from "./store-database.ts";
import type { ArchiveUser } from "../domain/access.ts";
import { isArchiveOwner } from "../domain/access.ts";
import type { Family, FamilyLink, FamilyUnion, Person } from "../domain/types.ts";
import { validateChangedUnionEndings } from "../domain/family-unions.ts";
import {
  applyArchiveChanges,
  archiveChanges,
  inverseChanges,
  type Change,
} from "../domain/changes.ts";
import { validateFamily } from "../domain/validation.ts";
import { normalizeArchivePersonText, normalizePersonTextChanges } from "../domain/person-text.ts";
import { ConflictError } from "./archive-errors.ts";
import { ForbiddenError, assertCurrentArchiveActor } from "./users.ts";
import { auditStore } from "./audit.ts";
import { authorizeMediaReferences } from "./media-access.ts";
import {
  enforcePostgresMediaQuota,
  postgresMediaBytes,
  releaseAttachedMediaGrants,
} from "./postgres-media-quota.ts";

// Sources, events and awards need the full citation/evidence and catalog-link checks.
const fields = new Set([
  "name",
  "surname",
  "patronymic",
  "sex",
  "birth",
  "death",
  "deceased",
  "needsReview",
  "birthPlace",
  "deathPlace",
  "birthLocation",
  "deathLocation",
  "maidenName",
  "occupation",
  "biography",
  "photo",
  "parentageComplete",
  "generation",
  "column",
]);

/** Existing card fields only. Structural changes retain whole-graph validation. */
export async function patchPeople(
  db: StoreDatabase,
  changes: Change[],
  expected: number,
  actor: ArchiveUser,
  options: { withinTransaction?: boolean } = {},
) {
  // Scoped writes retain the complete visibility/relationship authorization.
  if (!isArchiveOwner(actor) && actor.treeAccess === "common_ancestors")
    return null;
  if (
    !changes.length ||
    !changes.every(
      (c) =>
        c.collection === "people" && c.id && c.field && fields.has(c.field),
    )
  )
    return null;
  const ids = [...new Set(changes.map((c) => c.id!))];
  if (ids.length > 500) return null;
  if (actor.role === "reader" || !actor.approved)
    throw new ForbiddenError("Доступен только просмотр архива");
  const apply = async () => {
    await assertCurrentArchiveActor(db, actor);
    const revision = Number(
      (await db
        .prepare(
          "SELECT revision FROM archive WHERE id=1",
          "SELECT revision FROM archives WHERE id=current_setting('drevo.archive_id', true)",
        )
        .get())!.revision,
    );
    if (expected > revision)
      throw new ConflictError("Некорректная версия архива");
    const selected = new Set(ids),
      related = new Set(ids);
    const placeholders = ids.map(() => "?").join(",");
    const relations = await db
      .prepare(
        `SELECT * FROM relations WHERE source IN (${placeholders}) OR target IN (${placeholders})`,
        `SELECT * FROM relations WHERE source IN (${placeholders}) OR target IN (${placeholders})`,
      )
      .all(...ids, ...ids);
    for (const row of relations) {
      related.add(String(row.source));
      related.add(String(row.target));
    }
    // A recorded union need not have a separate spouse relation.
    const unionRows = changes.some(change => change.field === "death")
      ? await db.prepare(
          `SELECT data FROM family_unions WHERE participant_a IN (${placeholders}) OR participant_b IN (${placeholders})`,
          `SELECT data FROM family_unions WHERE participant_a IN (${placeholders}) OR participant_b IN (${placeholders})`,
        ).all(...ids, ...ids)
      : [];
    const unions = unionRows.map(({ data }) =>
      (typeof data === "string" ? JSON.parse(data) : data) as FamilyUnion);
    for (const union of unions) for (const id of union.participants) related.add(id);
    // One indexed set lookup instead of one network round trip per relative.
    // A JSON parameter avoids a growing SQL statement / binding-count limit.
    const rows = await db
      .prepare(
        "SELECT id,data FROM people WHERE id IN (SELECT value FROM json_each(?))",
        "SELECT id,data FROM people WHERE id IN (SELECT value FROM jsonb_array_elements_text(?::jsonb))",
      )
      .all(JSON.stringify([...related]));
    const byId = new Map(rows.map((row) => [String(row.id), row]));
    const people = [...related].map((id) => {
      const row = byId.get(id);
      if (!row) throw new ConflictError("Карточка удалена другим участником");
      return {
        ...JSON.parse(String(row.data)),
        parents: [],
        spouses: [],
      } as Person;
    });
    const map = new Map(people.map((p) => [p.id, p]));
    for (const id of ids)
      if (!isArchiveOwner(actor) && map.get(id)!.createdBy !== actor.id)
        throw new ForbiddenError("Можно редактировать только свои карточки");
    const links: FamilyLink[] = [];
    for (const row of relations) {
      const from = String(row.source),
        to = String(row.target);
      if (row.type === "parent") {
        const child = map.get(to)!;
        child.parents.push(from);
        const sources = typeof row.sources === "string" ? JSON.parse(row.sources) : row.sources;
        if ((Array.isArray(sources) && sources.length) || row.confidence) {
          child.parentClaims ||= [];
          child.parentClaims.push({ parentId: from,
            ...(Array.isArray(sources) && sources.length ? { sources } : {}),
            ...(row.confidence ? { confidence: String(row.confidence) as FamilyLink["confidence"] } : {}) });
        }
      }
      else if (row.type === "spouse") {
        map.get(from)!.spouses.push(to);
        map.get(to)!.spouses.push(from);
      } else
        links.push({
          id: String(row.id),
          from,
          to,
          type: row.type as FamilyLink["type"],
        });
    }
    const before: Family = {
      title: "",
      description: "",
      demo: false,
      people,
      links,
      ...(unions.length ? { unions } : {}),
    };
    const merged = applyArchiveChanges(before, normalizePersonTextChanges(changes));
    if (merged.conflicts.length)
      throw new ConflictError(
        "Изменяемые сведения уже обновлены другим участником",
      );
    // All incident date constraints are checked, including children outside the edited set.
    const after = validateFamily(normalizeArchivePersonText(merged.family, before));
    validateChangedUnionEndings(before, after);
    const appliedChanges = archiveChanges(before, after);
    if (appliedChanges.length) {
      const photoChanged = appliedChanges.some(
        (change) => change.field === "photo",
      );
      const mediaChanged = appliedChanges.some(
        (change) =>
          change.field === "photo" ||
          change.field === "sources" ||
          change.field === "events",
      );
      if (photoChanged)
        await authorizeMediaReferences(db, before, after, actor);
      const measuredAt = Date.now();
      const mediaBytesBefore = mediaChanged
        ? await postgresMediaBytes(db, measuredAt)
        : 0;
      const update = db.prepare(
        "UPDATE people SET data=? WHERE id=?",
        "UPDATE people SET data=? WHERE id=?",
      );
      for (const person of after.people) {
        if (!selected.has(person.id)) continue;
        await update.run(
          JSON.stringify({ ...person, parents: undefined, parentClaims: undefined,
            spouses: undefined }),
          person.id,
        );
      }
      if (mediaChanged) await releaseAttachedMediaGrants(db);
      if (mediaChanged)
        await enforcePostgresMediaQuota(db, mediaBytesBefore, measuredAt);
      await db
        .prepare(
          "INSERT INTO history(revision,data) VALUES(?,?)",
          "INSERT INTO history(revision,data) VALUES(?,?)",
        )
        .run(
          revision,
          JSON.stringify({
            format: "drevo-person-patches-v1",
            changes: inverseChanges(appliedChanges),
          }),
        );
      await auditStore(db).archive(before, after, actor, revision + 1);
      await db
        .prepare(
          "UPDATE archive SET revision=? WHERE id=1",
          "UPDATE archives SET revision=? WHERE id=current_setting('drevo.archive_id', true)",
        )
        .run(revision + 1);
      await db.exec(
        "DELETE FROM history WHERE revision NOT IN (SELECT revision FROM history ORDER BY revision DESC LIMIT 50)",
        "DELETE FROM history WHERE revision NOT IN (SELECT revision FROM history ORDER BY revision DESC LIMIT 50)",
      );
    }

    return {
      revision: revision + Number(appliedChanges.length > 0),
      baseRevision: revision,
      appliedChanges,
    };
  };
  // A trusted caller may add its own checks and metadata in the same archive
  // transaction. The normal HTTP path still owns the transaction here.
  if (options.withinTransaction) {
    if (!db.inTransaction()) throw new Error("Ожидается транзакция архива");
    return await apply();
  }
  return await db.transaction(apply);
}
