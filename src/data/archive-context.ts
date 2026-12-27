import { archiveContextAt, memberPreviewAt, isArchiveWorkspacePage } from "../domain/archive-context.ts";
export { archiveContextAt, memberPreviewAt, memberPreviewPath, archivePagePath } from "../domain/archive-context.ts";

function browserPathname() {
  return typeof window === "undefined" ? "/" : window.location.pathname;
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

/** A new tab cannot inherit the archive pinned to the current document. */
export function pinnedArchivePath(path: string) {
  const pathname = browserPathname();
  const archiveId = currentArchiveContext()?.id;
  return scopedArchivePath(path, memberPreviewAt(pathname) || !archiveId ? pathname : `/a/${archiveId}`);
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
