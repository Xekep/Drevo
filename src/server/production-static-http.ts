import type { IncomingMessage, ServerResponse } from "node:http";
import { open as openFile } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { archiveViewAt, invitationAt, discoveryPageAt } from "../domain/archive-routes.ts";
import { memberPreviewAt } from "../domain/archive-context.ts";
import { staticAssetsHttp } from "./static-assets-http.ts";
import { notFoundHtml } from "../shared/not-found-page.ts";

export function selectedArchiveHtml(html: string, archiveId: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{2,63}$/.test(archiveId)) throw new Error("Invalid archive scope");
  return html.replace("<head>", `<head><meta name="drevo-archive" content="${archiveId}">`);
}

const defaultDistDirectory = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../dist",
);

const staticTypes: Record<string, string> = {
  ".avif": "image/avif",
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function jsonError(res: ServerResponse, status: number, error: string) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify({ error }));
  return true;
}

/**
 * Production static fallback без синхронного дискового I/O.
 * Dev-запросы остаются у Vite, а /assets сохраняет отдельный быстрый handler.
 */
export function productionStaticHttp(
  distDirectory = defaultDistDirectory,
  enabled = process.env.NODE_ENV === "production",
) {
  const root = resolve(distDirectory);
  const serveAsset = staticAssetsHttp(resolve(root, "assets"));

  return async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    selectedArchiveId?: string,
  ): Promise<boolean> => {
    if (await serveAsset(req, res, url)) return true;
    if (!enabled) return false;
    const pathname = url.pathname;
    if (pathname.startsWith("/api/") || pathname.startsWith("/auth/"))
      return false;

    const missing = () => {
      if ((req.method === "GET" || req.method === "HEAD") &&
          (req.headers.accept?.includes("text/html") || req.headers["sec-fetch-dest"] === "document")) {
        res.writeHead(404, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": String(Buffer.byteLength(notFoundHtml)),
          "Cache-Control": "no-store",
          "X-Robots-Tag": "noindex, nofollow",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(req.method === "HEAD" ? undefined : notFoundHtml);
        return true;
      }
      return jsonError(res, 404, "Страница не найдена");
    };

    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return missing();
    }
    if (decoded.includes("\0"))
      return missing();

    const invitation = Boolean(invitationAt(pathname));
    const shared =
      /^\/(?:a\/[A-Za-z0-9][A-Za-z0-9-]{2,63}\/)?s\/[A-Za-z0-9_-]{43}$/.test(
        pathname,
      );
    const linkedBranch =
      /^\/discover\/linked\/[A-Za-z0-9-]{3,64}\/[a-f0-9-]{36}\/[^/]{1,1200}$/.test(pathname);
    const discovery = Boolean(discoveryPageAt(pathname, url.search) || linkedBranch);
    if (pathname.startsWith("/discover") && !discovery) return missing();
    const privateView = archiveViewAt(pathname, url.search);
    const previewView = memberPreviewAt(pathname);
    const filePath =
      privateView ||
      shared ||
      invitation ||
      discovery
        ? resolve(root, "index.html")
        : resolve(root, "." + decoded);
    if (filePath !== root && !filePath.startsWith(root + sep))
      return jsonError(res, 403, "Недоступный путь");

    let handle;
    try {
      handle = await openFile(filePath, "r");
      const stat = await handle.stat();
      if (!stat.isFile()) {
        await handle.close();
        return missing();
      }
      // A removed or unknown route remains 404 for every method. Only an
      // existing page/file can reject an otherwise unsupported method.
      if (req.method !== "GET" && req.method !== "HEAD") {
        await handle.close();
        return jsonError(res, 405, "Метод не поддерживается");
      }
      if (shared || invitation || linkedBranch || previewView ||
          privateView === "account" || privateView === "admin" || privateView === "manage") {
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
      }
      const html = selectedArchiveId && privateView
        ? selectedArchiveHtml(await handle.readFile("utf8"), selectedArchiveId) : undefined;
      res.writeHead(200, {
        "Content-Type":
          staticTypes[extname(filePath).toLowerCase()] ||
          "application/octet-stream",
        "Content-Length": String(html === undefined ? stat.size : Buffer.byteLength(html)),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control":
          pathname.startsWith("/assets/") || pathname.startsWith("/models/")
            ? "public, max-age=31536000, immutable"
            : html !== undefined ? "private, no-store" : invitation ? "no-store" : "no-cache",
      });
      if (req.method === "HEAD") {
        await handle.close();
        res.end();
        return true;
      }
      if (html !== undefined) {
        await handle.close();
        res.end(html);
        return true;
      }
      try {
        await pipeline(handle.createReadStream({ autoClose: false }), res);
      } catch {
        if (!res.destroyed) res.destroy();
      } finally {
        await handle.close().catch(() => {});
      }
      return true;
    } catch {
      if (handle) await handle.close().catch(() => {});
      if (res.headersSent) {
        if (!res.destroyed) res.destroy();
        return true;
      }
      return missing();
    }
  };
}
