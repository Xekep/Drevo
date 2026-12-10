import { useEffect, useMemo, useRef, useState } from "react";
import type { Family } from "../../domain/types";
import type { TreeGeometry, TreeMode } from "../../domain/tree-layout";
import { MAX_INCREMENTAL_LAYOUT_PEOPLE, MAX_LOCAL_LAYOUT_PEOPLE } from "../../domain/tree-layout-constants";
import { projectTree } from "../../domain/family-neighborhood";
import type { TaggedLayoutWorkerResponse } from "./layout-worker-protocol";
import type { LayoutWorkerRequest } from "./layout-worker-protocol";
import { createLayoutMemoryCache, layoutCacheKey } from "./layout-cache";
import { readLayout, readLayoutHistory, writeLayout } from "./layout-storage";
import { readSharedLayout } from "./shared-layout-cache";

const SHARED_LAYOUT_HEAD_START_MS = 650;

export function useTreeLayout(
  family: Family,
  visible: ReadonlySet<string>,
  mode: TreeMode,
  reverse: boolean,
  cacheScope: string | null = null,
  projection = "default",
) {
  const { people, links } = family;
  // Выделение человека, фотография и текстовая правка не перезапускают геометрию,
  // если состав видимой семейной проекции остался прежним.
  const projected = useMemo(
    () => projectTree({ people, links }, visible),
    [people, links, visible],
  );
  const key = useMemo(
    () => layoutCacheKey({ ...projected, mode, reverse }),
    [projected, mode, reverse],
  );
  // Stabilize by content, not React object identity. Preserve the input order
  // because ELK's model-order constraint is part of the layout contract.
  const input = useMemo(
    () => (JSON.parse(key) as { input: LayoutWorkerRequest }).input,
    [key],
  );
  const layoutVisible = useMemo(
    () => new Set(input.people.map((p) => p.id)),
    [input],
  );
  const cache = useMemo(() => {
    // A different account/access policy owns a different in-memory cache.
    void cacheScope;
    return createLayoutMemoryCache();
  }, [cacheScope]);
  const [result, setResult] = useState<{
    key: string;
    geometry: TreeGeometry | null;
    visible: ReadonlySet<string>;
    error: string;
    scope: string | null;
    updateKind?: "retained" | "local" | "full";
  }>({ key: "", geometry: null, visible, error: "", scope: cacheScope });
  const [busy, setBusy] = useState(false);
  const [loadingPhase, setLoadingPhase] = useState<"loading" | "calculating">("loading");
  const workerRef = useRef<Worker | null>(null);
  const requestRef = useRef(0);
  const pendingRef = useRef(false);
  const lastGeometryRef = useRef<{
    key: string;
    scope: string | null;
    geometry: TreeGeometry;
    input: Pick<LayoutWorkerRequest, "people" | "links" | "mode" | "reverse">;
    projection: string;
  } | null>(null);

  useEffect(
    () => () => {
      workerRef.current?.terminate();
      workerRef.current = null;
      pendingRef.current = false;
    },
    [],
  );

  useEffect(() => {
    // Свободный worker переиспользуем. Если предыдущий ELK ещё считает уже
    // устаревшую геометрию, terminate дешевле, чем разрешать двум layout идти
    // параллельно и конкурировать за CPU.
    if (pendingRef.current && workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
      pendingRef.current = false;
    }
    const requestId = ++requestRef.current;
    const last = lastGeometryRef.current;
    const changingProjection = last !== null && last.scope === cacheScope && last.projection !== projection;
    // Another projection owns its own layout. Carrying its slots into a cache
    // miss would make the result depend on which view was opened beforehand.
    const localHistory = !changingProjection && mode === "generations" && last !== null && last.scope === cacheScope && last.key !== key &&
      last.geometry.mode === mode && last.geometry.reverse === reverse &&
      input.people.length > MAX_INCREMENTAL_LAYOUT_PEOPLE && input.people.length <= MAX_LOCAL_LAYOUT_PEOPLE &&
      last.geometry.positions.length <= 6000 ? last : undefined;
    const previousGeometry = localHistory?.geometry || (
      !changingProjection && mode === "generations" &&
      input.people.length <= MAX_INCREMENTAL_LAYOUT_PEOPLE &&
      last !== null &&
      last.scope === cacheScope &&
      last.key !== key &&
      last.geometry.mode === mode &&
      last.geometry.reverse === reverse &&
      last.geometry.positions.length <= 300
        ? {
            nodeSize: last.geometry.nodeSize,
            mode: last.geometry.mode,
            reverse: last.geometry.reverse,
            start: last.geometry.start,
            offset: last.geometry.offset,
            positions: last.geometry.positions,
            occurrences: last.geometry.occurrences,
          }
        : undefined);
    let cancelled = false;
    let calculating = false;
    let settled = false;
    let waitingForShared = false;
    let localFailure: TaggedLayoutWorkerResponse | undefined;
    let localTimer: ReturnType<typeof setTimeout> | undefined;
    const sharedRequest = new AbortController();
    let detach = () => {};
    const timer = setTimeout(() => {
      if (requestRef.current === requestId) {
        setLoadingPhase(calculating ? "calculating" : "loading");
        setBusy(true);
      }
    }, 80);
    const finish = (data: TaggedLayoutWorkerResponse) => {
      if (
        cancelled || settled ||
        data.requestId !== requestId ||
        requestRef.current !== requestId
      )
        return;
      if ("error" in data && waitingForShared) {
        pendingRef.current = false;
        localFailure = data;
        return;
      }
      settled = true;
      clearTimeout(timer);
      clearTimeout(localTimer);
      sharedRequest.abort();
      pendingRef.current = false;
      setBusy(false);
      if (!("error" in data))
        lastGeometryRef.current = { key, scope: cacheScope, geometry: data.geometry, input, projection };
      setResult((previous) =>
        "error" in data
          ? {
              ...previous,
              key,
              error: data.error,
              scope: cacheScope,
              updateKind: undefined,
              geometry:
                previous.scope === cacheScope ? previous.geometry : null,
            }
          : {
              key,
              geometry: data.geometry,
              visible: layoutVisible,
              error: "",
              scope: cacheScope,
              updateKind: data.updateKind,
            },
      );
    };
    const calculate = (history?: Awaited<ReturnType<typeof readLayoutHistory>>) => {
      if (cancelled) return;
      calculating = true;
      setLoadingPhase("calculating");
      try {
        const worker =
          workerRef.current ||
          new Worker(new URL("./layout.worker.ts", import.meta.url), {
            type: "module",
          });
        workerRef.current = worker;
        pendingRef.current = true;
        const onMessage = (event: MessageEvent<TaggedLayoutWorkerResponse>) => {
          const data = event.data;
          if (cancelled || settled || data.requestId !== requestId) return;
          if (!("error" in data)) {
            cache.set(key, data.geometry);
            if (cacheScope) void writeLayout(cacheScope, key, data.geometry, projection);
          }
          finish(data);
        };
        const onError = () => {
          worker.terminate();
          if (workerRef.current === worker) workerRef.current = null;
          finish({
            requestId,
            error:
              "Не удалось рассчитать расположение. Переключите представление, чтобы повторить.",
          });
        };
        worker.addEventListener("message", onMessage);
        worker.addEventListener("error", onError);
        detach = () => {
          worker.removeEventListener("message", onMessage);
          worker.removeEventListener("error", onError);
        };
        const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
        const parallelCandidates = window.innerWidth >= 1024 &&
          window.matchMedia("(pointer: fine)").matches &&
          navigator.hardwareConcurrency >= 8 && memory !== undefined && memory >= 8;
        worker.postMessage({ requestId, ...input,
          previousGeometry: previousGeometry || history?.geometry,
          previousInput: localHistory?.input || (!previousGeometry ? history?.input : undefined),
          parallelCandidates });
      } catch {
        finish({
          requestId,
          error:
            "Не удалось рассчитать расположение. Переключите представление, чтобы повторить.",
        });
      }
    };
    const cached = cache.get(key);
    if (cached) finish({ requestId, geometry: cached });
    else if (cacheScope) {
      void readLayout(cacheScope, key).then((geometry) => {
        if (cancelled) return;
        if (geometry) {
          cache.set(key, geometry);
          finish({ requestId, geometry });
        } else if (mode === "generations" && (changingProjection || !previousGeometry)) {
          void (changingProjection ? Promise.resolve(undefined) : readLayoutHistory(cacheScope, key, projection)).then(async history => {
            if (cancelled) return;
            // Keep a displayed scene stable during live edits. On first paint,
            // race the saved history against an exact shared layout instead.
            if (history && last?.scope === cacheScope) return calculate(history);
            waitingForShared = true;
            let localStarted = false;
            const startLocal = () => {
              if (localStarted || cancelled || settled) return;
              localStarted = true;
              calculate(history);
            };
            // Give a fast cache hit time to arrive, then use whichever result
            // is ready first. Never replace a layout that is already displayed.
            if (history) startLocal();
            else localTimer = setTimeout(startLocal, SHARED_LAYOUT_HEAD_START_MS);
            const shared = await readSharedLayout(input, key, sharedRequest.signal);
            if (cancelled || settled) return;
            waitingForShared = false;
            if (shared) {
              if (pendingRef.current && workerRef.current) {
                detach();
                workerRef.current.terminate();
                workerRef.current = null;
              }
              cache.set(key, shared);
              void writeLayout(cacheScope, key, shared, projection);
              finish({ requestId, geometry: shared });
            } else if (localFailure) finish(localFailure);
            else startLocal();
          });
        } else calculate();
      });
    } else calculate();

    return () => {
      clearTimeout(timer);
      clearTimeout(localTimer);
      cancelled = true;
      sharedRequest.abort();
      detach();
    };
  }, [key, input, layoutVisible, cache, cacheScope, mode, reverse, projection]);

  const sameScope = result.scope === cacheScope;
  return {
    geometry: sameScope ? result.geometry : null,
    renderVisible: sameScope && result.geometry ? result.visible : visible,
    ready: sameScope && result.key === key && !result.error,
    problem: sameScope && result.key === key ? result.error : "",
    layoutBusy: busy,
    loadingPhase: busy ? loadingPhase : "loading",
    layoutKey: key,
    updateKind: sameScope && result.key === key ? result.updateKind : undefined,
  };
}
