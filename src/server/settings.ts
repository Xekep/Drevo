import type { StoreDatabase } from "./store-database.ts";
import type { ArchiveUser } from "../domain/access.ts";
import { auditStore } from "./audit.ts";
export type Visibility = {
  publicTree: boolean;
  publicAlbums: boolean;
  reverseTimeline: boolean;
  externalGeocoding?: boolean;
};
export async function settingsStore(db: StoreDatabase) {
  const audit = auditStore(db);
  await db
    .prepare(
      "INSERT OR IGNORE INTO tree_settings(id,reverse_timeline) VALUES(1,0)",
      "INSERT INTO archive_tree_settings(archive_id,reverse_timeline) VALUES(current_setting('drevo.archive_id', true),false) ON CONFLICT DO NOTHING",
    )
    .run();
  await db
    .prepare(
      "INSERT OR IGNORE INTO access_settings(id,public_tree,public_albums) VALUES(1,?,?)",
      "INSERT INTO archive_access_settings(archive_id,public_tree,public_albums) VALUES(current_setting('drevo.archive_id', true),?::integer<>0,?::integer<>0) ON CONFLICT DO NOTHING",
    )
    .run(0, 0);
  // Retire existing whole-archive grants, including legacy environment defaults.
  await db.prepare(
    "UPDATE access_settings SET public_tree=0,public_albums=0 WHERE id=1 AND (public_tree<>0 OR public_albums<>0)",
    "UPDATE archive_access_settings SET public_tree=false,public_albums=false WHERE archive_id=current_setting('drevo.archive_id',true) AND (public_tree OR public_albums)",
  ).run();
  async function read(): Promise<Visibility> {
    const row = (await db.prepare(
      "SELECT reverse_timeline,external_geocoding FROM tree_settings WHERE id=1",
      "SELECT reverse_timeline,external_geocoding FROM runtime_tree_settings WHERE id=1",
    ).get())!;
    return {
      // Stored flags in an imported backup must never reopen anonymous access.
      publicTree: false,
      publicAlbums: false,
      reverseTimeline: !!row.reverse_timeline,
      ...(!row.external_geocoding && { externalGeocoding: false }),
    };
  }
  return {
    read,
    async write(value: unknown, actor?: ArchiveUser) {
      const v = value as Visibility;
      if (
        !v ||
        typeof v.publicTree !== "boolean" ||
        typeof v.publicAlbums !== "boolean" ||
        (v.externalGeocoding !== undefined && typeof v.externalGeocoding !== "boolean") ||
        (v.reverseTimeline !== undefined &&
          typeof v.reverseTimeline !== "boolean")
      )
        throw new Error("Укажите видимость древа и альбомов");
      if (v.publicTree || v.publicAlbums)
        throw new Error("Для общего доступа создайте временную ссылку на выбранных людей");
      const before = await read();
      await db.transaction(async () => {
        await db
          .prepare(
            "UPDATE access_settings SET public_tree=?,public_albums=? WHERE id=1",
            "UPDATE archive_access_settings SET public_tree=(?::integer<>0),public_albums=(?::integer<>0)",
          )
          .run(Number(v.publicTree), Number(v.publicAlbums));
        if (v.externalGeocoding !== undefined)
          await db.prepare(
            "UPDATE tree_settings SET external_geocoding=? WHERE id=1",
            "UPDATE archive_tree_settings SET external_geocoding=(?::integer<>0) WHERE archive_id=current_setting('drevo.archive_id',true)",
          ).run(Number(v.externalGeocoding));
        if (v.reverseTimeline !== undefined) await db
          .prepare(
            "UPDATE tree_settings SET reverse_timeline=? WHERE id=1",
            "UPDATE archive_tree_settings SET reverse_timeline=(?::integer<>0)",
          )
          .run(Number(v.reverseTimeline));
        const after = await read(),
          labels = {
            publicTree: "Публичное древо",
            publicAlbums: "Публичные альбомы",
            reverseTimeline: "Младшие сверху",
            externalGeocoding: "Внешний поиск мест",
          };
        const details = (Object.keys(labels) as (keyof Visibility)[])
          .filter((key) => before[key] !== after[key])
          .map((key) => ({
            field: labels[key],
            before: (before[key] ?? true) ? "Да" : "Нет",
            after: (after[key] ?? true) ? "Да" : "Нет",
          }));
        if (details.length)
          await audit.record(
            {
              action: "Изменены настройки",
              entity: "settings",
              entityId: "archive",
              label: "Настройки архива",
              personIds: [],
              details,
            },
            actor,
          );
      });
      return await read();
    },
  };
}
