const selectedArchive = /^\/a\/([A-Za-z0-9][A-Za-z0-9-]{2,63})(?=\/|$)/;

/** The primary archive uses root routes; other archives keep their own scope. */
export function archivePagePath(
  archiveId: string | undefined,
  path = "/tree",
  primaryArchiveId?: string,
) {
  return archiveId && archiveId !== primaryArchiveId
    ? `/a/${encodeURIComponent(archiveId)}${path}`
    : path;
}

export function archiveContextAt(pathname: string) {
  const match = selectedArchive.exec(pathname);
  if (!match) return null;
  return {
    id: match[1],
    innerPath: pathname.slice(match[0].length) || "/",
  };
}

/** A view-as URL is scoped to one selected archive and one participant. */
export function memberPreviewAt(pathname: string) {
  const archive = archiveContextAt(pathname);
  const match = /^\/preview\/([^/]{1,1200})(?=\/|$)/.exec(archive?.innerPath || pathname);
  if (!match) return null;
  try {
    const memberId = decodeURIComponent(match[1]);
    if (!memberId || memberId.length > 200 || memberId === "." || memberId === ".." ||
        /[\p{Cc}/%\\]/u.test(memberId)) return null;
    return {
      archiveId: archive?.id || null,
      memberId,
      prefix: `${archive ? `/a/${archive.id}` : ""}/preview/${encodeURIComponent(memberId)}`,
      innerPath: (archive?.innerPath || pathname).slice(match[0].length) || "/",
    };
  } catch { return null; }
}

export function memberPreviewPath(archiveId: string | null, memberId: string) {
  if ((archiveId && !/^[A-Za-z0-9][A-Za-z0-9-]{2,63}$/.test(archiveId)) ||
      !memberId || memberId.length > 200 || memberId === "." || memberId === ".." ||
      /[\p{Cc}/%\\]/u.test(memberId))
    throw new Error("Invalid preview target");
  return `${archiveId ? `/a/${archiveId}` : ""}/preview/${encodeURIComponent(memberId)}/tree`;
}

// Named archive entities and public links continue to identify a particular archive.
export function isArchiveWorkspacePage(path: string) {
  return path === "/" || /^\/(?:tree|people|families|photos|documents|places|insights|resources|quality|account|manage)\/?$/.test(path);
}
