import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadDocumentPages } from "../data/document-catalog.ts";
import type { DocumentCatalogPage } from "../shared/document-catalog.ts";
import type { ListedDocument } from "./documents-catalog";

type Page = DocumentCatalogPage<ListedDocument>;
type Scope = { url: string; revision: number };
type View = { scope: Scope; page?: Page; loading: boolean; error?: string };
const empty: ListedDocument[] = [];

export function useDocumentCatalog({
  query, personId = null, revision = 0, enabled = true, pageSize = 30,
}: {
  query: string;
  personId?: string | null;
  revision?: number;
  enabled?: boolean;
  pageSize?: number;
}) {
  const url = "/api/documents?q=" + encodeURIComponent(query.trim()) +
    (personId !== null ? "&personId=" + encodeURIComponent(personId) : "");
  const scope = useMemo(() => ({ url, revision, enabled }), [url, revision, enabled]);
  const [view, setView] = useState<View | null>(null);
  const current = view?.scope === scope ? view : null;
  const request = useRef<AbortController | null>(null);
  const load = useCallback(async (previous?: Page) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setView({ scope, loading: true, page: previous });
    try {
      const page = await loadDocumentPages<ListedDocument>(
        scope.url, signal, (previous?.items.length ?? 0) + pageSize, previous,
      );
      if (!signal.aborted) setView({ scope, page, loading: false });
    } catch (reason) {
      if (!signal.aborted)
        setView({
          scope, page: previous, loading: false,
          error: reason instanceof Error ? reason.message : "Не удалось загрузить документы",
        });
    }
  }, [scope, pageSize]);

  const delay = query.trim() ? 180 : 0;
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => void load(), delay);
    return () => {
      window.clearTimeout(timer);
      request.current?.abort();
    };
  }, [load, delay, enabled]);

  return {
    items: current?.page?.items ?? empty,
    total: current?.page?.total ?? 0,
    loading: !current || current.loading,
    error: current?.error,
    loadMore: () => void load(current?.page),
  };
}
