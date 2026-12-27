import type { DocumentCatalogPage } from "../shared/document-catalog.ts";
import { archiveFetch } from "./archive-fetch.ts";

export async function readDocumentPage<T>(
  url: string, offset: number, limit: number, version: string | undefined, signal: AbortSignal,
): Promise<DocumentCatalogPage<T> | null> {
  const token = version ? "&version=" + encodeURIComponent(version) : "";
  const response = await archiveFetch(`${url}&offset=${offset}&limit=${limit}${token}`, {
    signal, cache: "no-store",
  });
  if (response.status === 409 && version &&
      (await response.json()).code === "DOCUMENT_LIST_CHANGED") return null;
  if (!response.ok) throw new Error("Не удалось загрузить документы");
  const data: DocumentCatalogPage<T> = await response.json();
  return version && data.version !== version ? null : data;
}

export async function loadDocumentPages<T extends { id: string }>(
  url: string, signal: AbortSignal, target: number, previous?: DocumentCatalogPage<T>,
): Promise<DocumentCatalogPage<T>> {
  // При сдвиге выдачи один раз восстанавливаем весь запрошенный диапазон.
  for (let attempt = 0; attempt < 2; attempt++) {
    const base = attempt === 0 ? previous : undefined;
    const items = base ? [...base.items] : [];
    const ids = new Set(items.map(item => item.id));
    let version = base?.version;
    let total = base?.total;
    while (items.length < Math.min(target, total ?? Infinity)) {
      signal.throwIfAborted();
      const page = await readDocumentPage<T>(
        url, items.length, Math.min(target - items.length, 100), version, signal,
      );
      if (!page || (total !== undefined && page.total !== total)) break;
      total = page.total;
      version = page.version;
      if (!page.items.length && items.length < total) break;
      for (const item of page.items) ids.add(item.id);
      if (ids.size !== items.length + page.items.length) break;
      items.push(...page.items);
      if (items.length > total) break;
      if (items.length >= Math.min(target, total)) return { items, total, version };
    }
  }
  throw new Error("Список документов изменился. Обновите результаты.");
}
