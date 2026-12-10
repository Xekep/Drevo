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

function browserPathname() {
  return typeof window === "undefined" ? "/" : window.location.pathname;
}

// Named archive entities and public links continue to identify a particular archive.
export function isArchiveWorkspacePage(path: string) {
  return path === "/" || /^\/(?:tree|people|families|photos|documents|places|insights|resources|quality|account|manage)\/?$/.test(path);
}

const documentArchiveId = typeof document === "undefined" ? undefined :
  document.querySelector?.<HTMLMetaElement>('meta[name="drevo-archive"]')?.content;

/** The server pins the selected archive to this document for its entire lifetime. */
export function currentArchiveContext() {
  const path = browserPathname();
  const explicit = archiveContextAt(path);
  if (explicit) return explicit;
  return documentArchiveId ? { id: documentArchiveId, innerPath: path } : null;
}

function browserOrigin() {
  return typeof window === "undefined" ? "https://drevo.invalid" : window.location.origin;
}

/** Ordinary navigation stays short. Data requests and shareable entity links use the tab's archive. */
export function scopedArchivePath(path: string, pathname?: string) {
  const shortNavigation = pathname === undefined && !!documentArchiveId && isArchiveWorkspacePage(path);
  const archive = pathname === undefined ? currentArchiveContext() : archiveContextAt(pathname);
  pathname ??= browserPathname();
  const preview = memberPreviewAt(pathname);
  if (!preview && shortNavigation && archive?.id === documentArchiveId) return path;
  return (archive || preview) && path.startsWith("/") &&
      !archiveContextAt(path) && !memberPreviewAt(path)
    ? `${preview?.prefix || `/a/${archive!.id}`}${path}`
    : path;
}

export function archiveResourceUrl(
  url: string,
  pathname?: string,
  origin = browserOrigin(),
) {
  const preview = memberPreviewAt(pathname ?? browserPathname());
  if (preview) {
    const unavailable = `${preview.prefix}/api/unavailable`;
    let resolved: URL;
    try { resolved = new URL(url, origin); } catch { return unavailable; }
    if (resolved.origin !== origin)
      return resolved.protocol === "https:" || resolved.protocol === "http:"
        ? url : unavailable;
    const authority = /^(?:[A-Za-z][A-Za-z0-9+.-]*:)?\/\/[^/?#]*/.exec(url);
    const raw = authority ? url.slice(authority[0].length) : url;
    if (/(?:^|\/)(?:\.|%2e){1,2}(?=\/|[?#]|$)/i.test(raw)) return unavailable;
    const rootResource = /^\/(?:api|media)\//.test(raw);
    const candidate = rootResource ? `${preview.prefix}${raw}` : raw;
    let normalized: URL;
    try { normalized = new URL(candidate, origin); } catch { return unavailable; }
    if (normalized.origin !== origin ||
        !(normalized.pathname.startsWith(`${preview.prefix}/api/`) ||
          normalized.pathname.startsWith(`${preview.prefix}/media/`)))
      return unavailable;
    return `${normalized.pathname}${normalized.search}${normalized.hash}`;
  }
  return /^\/(?:api|media)\//.test(url)
    ? scopedArchivePath(url, pathname)
    : url;
}
