import { useRef, useState, type MouseEvent } from "react";

// Opening a switcher link in a separate tab addresses that specific archive.
export const archiveChoiceHref = (href: string) => href === "/tree" ? "/tree?archive=primary" : href;

export function useArchiveChoice(accountId?: string, beforeLeave?: () => boolean) {
  const [choiceError, setError] = useState("");
  const pending = useRef(false);
  async function chooseArchive(event: MouseEvent<HTMLAnchorElement>, archiveId: string) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey ||
        event.shiftKey || event.altKey) return;
    if (pending.current || (beforeLeave && !beforeLeave())) {
      event.preventDefault();
      return;
    }
    if (!accountId) return;
    event.preventDefault();
    pending.current = true;
    setError("");
    try {
      const response = await fetch("/api/account/active-archive", {
        method: "POST", headers: { "X-Drevo-Account": encodeURIComponent(accountId), "X-Drevo-Archive": archiveId },
      });
      if (!response.ok) throw new Error();
      window.location.assign("/tree");
    } catch {
      pending.current = false;
      setError("Не удалось переключить древо. Обновите страницу и попробуйте ещё раз.");
    }
  }
  return { chooseArchive, choiceError };
}
