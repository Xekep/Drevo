import { useCallback, useEffect, useRef, useState } from "react";
import { archiveResourceUrl } from "../../data/archive-context.ts";

export function useDiscussionCount(personId: string, enabled: boolean) {
  const url = archiveResourceUrl(
    `/api/people/${encodeURIComponent(personId)}/discussion?count=1`,
  );
  const [result, setResult] = useState<{ url: string; total: number | null } | null>(
    null,
  );
  const serial = useRef(0);
  const update = useCallback(
    (total: number) => {
      serial.current += 1;
      setResult({ url, total });
    },
    [url],
  );
  useEffect(() => {
    if (!enabled) return;
    const request = ++serial.current;
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal, cache: "no-store" })
      .then(async (response) =>
        response.ok ? ((await response.json()) as { total?: number }) : null,
      )
      .catch(() => null)
      .then((data) => {
        if (controller.signal.aborted || request !== serial.current) return;
        const total = data?.total;
        setResult({
          url,
          total: typeof total === "number" && Number.isSafeInteger(total) && total >= 0 ? total : null,
        });
      });
    return () => controller.abort();
  }, [url, enabled]);
  return { count: result?.url === url ? result.total : undefined, update };
}
