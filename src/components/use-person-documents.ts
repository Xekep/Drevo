import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { archiveResourceUrl } from "../data/archive-context.ts";
import { loadDocumentPages, readDocumentPage } from "../data/document-catalog.ts";
import type { Person } from "../domain/types.ts";
import type { DocumentCatalogPage } from "../shared/document-catalog.ts";

type Entry = { id: string; title: string };
type Scope = { url: string; people: Person[] };
type View = {
  scope: Scope;
  page?: DocumentCatalogPage<Entry>;
  count: number;
  error?: string;
  loadingMore?: boolean;
};
const PAGE_SIZE = 30;

/** Кеш живёт в открытой карточке и ограничен текущим снимком доступных людей. */
export function usePersonDocuments(personId: string, people: Person[], enabled: boolean, open: boolean) {
  const url = enabled ? archiveResourceUrl("/api/documents?personId=" + encodeURIComponent(personId)) : "";
  const scope = useMemo(() => ({ url, people }), [url, people]);
  const [view, setView] = useState<View | null>(null);
  const current = view?.scope === scope ? view : null;
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async (mode: "count" | "open" | "more", saved: View | null) => {
    if (!scope.url) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const previous = saved?.page;
    const append = mode === "more" ? previous : undefined;
    try {
      // При возврате во вкладку достаточно проверить версию одной короткой выборкой.
      if (mode === "count" || (mode === "open" && previous?.version)) {
        const check = await readDocumentPage<Entry>(scope.url, 0, 1, previous?.version, signal);
        if (signal.aborted) return;
        if (mode === "count") {
          setView({ scope, count: check?.total ?? 0 });
          return;
        }
        if (previous && check?.total === previous.total) {
          setView({ scope, page: previous, count: previous.total });
          return;
        }
        setView({ scope, count: 0 });
      }
      const data = await loadDocumentPages<Entry>(
        scope.url, signal, (append?.items.length ?? 0) + PAGE_SIZE, append,
      );
      if (signal.aborted) return;
      const items = data.items.map(({ id, title }) => ({ id, title }));
      setView({ scope, page: { ...data, items }, count: data.total });
    } catch (reason) {
      if (!signal.aborted && mode !== "count")
        setView({
          scope, count: 0,
          error: reason instanceof Error ? reason.message : "Не удалось загрузить документы",
        });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [scope]);

  const enter = useEffectEvent(() => {
    if (open) void load("open", current);
    else if (!current) void load("count", null);
  });
  useEffect(() => {
    // Не отправляем запрос для сразу же размонтированной панели.
    let active = true;
    queueMicrotask(() => { if (active) enter(); });
    const resume = () => {
      if (!document.hidden && !request.current) enter();
    };
    if (open) document.addEventListener("visibilitychange", resume);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", resume);
      request.current?.abort();
      request.current = null;
    };
  }, [scope, open]);

  const items = current?.page?.items || [];
  const count = current?.count || 0;
  return {
    count, items, error: current?.error,
    loading: enabled && !current?.page && !current?.error,
    loadingMore: !!current?.loadingMore,
    hasMore: !!current?.page && items.length < count,
    more: () => {
      if (!current?.page || request.current) return;
      setView({ ...current, loadingMore: true });
      void load("more", current);
    },
    retry: () => {
      setView({ scope, count: 0 });
      void load("open", null);
    },
  };
}
