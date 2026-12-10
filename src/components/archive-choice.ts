import type { MouseEvent } from "react";
import { archiveChoiceCookie } from "../shared/archive-choice.ts";

export function chooseArchive(event: MouseEvent<HTMLAnchorElement>, accountId: string | undefined,
  archiveId: string, beforeLeave?: () => boolean) {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey ||
      event.shiftKey || event.altKey) return;
  if (beforeLeave && !beforeLeave()) {
    event.preventDefault();
    return;
  }
  if (accountId) {
    const cookie = archiveChoiceCookie(accountId, archiveId, location.protocol === "https:");
    if (cookie) document.cookie = cookie;
  }
}
