import type { IncomingMessage, ServerResponse } from "node:http";
import type { createAuth } from "./auth.ts";
import type { userStore } from "./users.ts";
import { BranchRootsChanged, ForbiddenError } from "./users.ts";
import type { settingsStore } from "./settings.ts";
import type { Role, TreeAccess } from "../domain/access.ts";
import { isSameOriginRequest } from "./same-origin.ts";
import type { StoreDatabase } from "./store-database.ts";
import { readStorageLimits, writeStorageLimits, writePlatformStorageLimits } from "./storage-limits.ts";
import { DEFAULT_STORAGE_LIMITS, parseStorageLimits } from "../shared/storage-limits.ts";
import { AccountSessionBusy, AccountSessionExpired } from "./account-session-guard.ts";
import { assertCurrentPlatformAdmin, PlatformAccessBusy, PlatformAccessDenied } from "./platform-access.ts";

async function readJson(req: IncomingMessage, maxBytes = 4096) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new RangeError("Request too large");
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function adminAccessHttp({
  db,
  auth,
  users,
  visibility,
  publicOrigin,
}: {
  db: StoreDatabase;
  auth: Awaited<ReturnType<typeof createAuth>>;
  users: Awaited<ReturnType<typeof userStore>>;
  visibility: Awaited<ReturnType<typeof settingsStore>>;
  publicOrigin?: string;
}) {
  const json = (res: ServerResponse, status: number, value: unknown) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(value));
    return true;
  };

  return async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<boolean> => {
    const path = url.pathname;
    if (
      path !== "/api/settings" &&
      path !== "/api/settings/storage" &&
      path !== "/api/users" &&
      !path.startsWith("/api/users/")
    )
      return false;

    if (path === "/api/settings/storage") {
      const session = await auth.accountSession(req);
      if ((!auth.local && !session) || !(await auth.isPlatformAdmin(req)))
        return json(res, session ? 403 : 401, {
          error: "Только администратор платформы может менять лимиты хранилища",
        });
      if (req.method === "GET")
        return json(res, 200, await readStorageLimits(db));
      if (req.method !== "PUT")
        return json(res, 405, { error: "Ожидается PUT" });
      if (!isSameOriginRequest(req, publicOrigin))
        return json(res, 403, { error: "Недопустимый источник запроса" });
      if (!req.headers["content-type"]?.startsWith("application/json"))
        return json(res, 415, { error: "Ожидается JSON" });
      try {
        const body = await readJson(req);
        const expected = parseStorageLimits(body?.expected),
          next = parseStorageLimits(body?.next);
        if (!expected || !next)
          return json(res, 400, {
            error: "Укажите лимиты от 0 до 10240 МБ или оставьте поле пустым",
          });
        const result = db.kind === "postgres" ?
          await db.postgresTransaction!(async (client) => {
            await assertCurrentPlatformAdmin(client, session!.accountId, session!.tokenHash);
            const row = await client.query<{ data: string }>(
              "SELECT data FROM platform_upload_limits WHERE id=1 FOR UPDATE",
            );
            const current = row.rows[0] ?
              parseStorageLimits(JSON.parse(row.rows[0].data)) :
              { ...DEFAULT_STORAGE_LIMITS };
            if (JSON.stringify(current) !== JSON.stringify(expected))
              return {
                status: 409,
                error: "Лимиты изменились. Обновите страницу перед сохранением",
              };
            await writePlatformStorageLimits(client, next, session!.accountId);
            return { status: 200 };
          }) :
          await db.transaction(async () => {
            if (!(await auth.isPlatformAdmin(req)))
              return { status: 403, error: "Нет прав на настройку хранилища" };
            if (JSON.stringify(await readStorageLimits(db)) !== JSON.stringify(expected))
              return {
                status: 409,
                error: "Лимиты изменились. Обновите страницу перед сохранением",
              };
            await writeStorageLimits(db, next, (await auth.currentUser(req))!);
            return { status: 200 };
          });
        return json(
          res,
          result.status,
          result.error ? { error: result.error } : next,
        );
      } catch (error) {
        const status = error instanceof RangeError ? 413 :
          error instanceof SyntaxError ? 400 :
          error instanceof ForbiddenError || error instanceof PlatformAccessDenied ? 403 :
          error instanceof PlatformAccessBusy ? 409 : 500;
        return json(res, status, {
          error: "Не удалось сохранить лимиты хранилища",
        });
      }
    }

    if (!(await auth.isAdmin(req)))
      return json(res, (await auth.currentUser(req)) ? 403 : 401, {
        error:
          path === "/api/settings"
            ? "Only administrators can change visibility"
            : "Only administrators can manage access",
      });

    if (path === "/api/users" && req.method === "GET") {
      try {
        const rawLimit = url.searchParams.get("limit") || "20";
        const limit = Number(rawLimit);
        const cursor = url.searchParams.get("cursor") || undefined;
        if (
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > 50 ||
          (cursor && cursor.length > 512)
        )
          throw new Error("Некорректный размер страницы участников");
        return json(res, 200, await users.listPage(limit, cursor));
      } catch (error) {
        return json(res, 400, { error: (error as Error).message });
      }
    }

    if (path.startsWith("/api/users/") && req.method === "PATCH") {
      if (!isSameOriginRequest(req, publicOrigin))
        return json(res, 403, { error: "Invalid origin" });
      if (!req.headers["content-type"]?.startsWith("application/json"))
        return json(res, 415, { error: "JSON required" });
      try {
        const body = await readJson(req, 128 * 1024);
        const actor = await auth.currentUser(req);
        const actorSession = db.kind === "postgres" && !auth.local
          ? await auth.accountSession(req) : null;
        if (!actor || (db.kind === "postgres" && !auth.local &&
            (!actorSession || actorSession.accountId !== actor.id)))
          return json(res, 401, { error: "Сеанс завершён" });
        const id = decodeURIComponent(path.slice("/api/users/".length));
        const identity =
          body.personId !== undefined || body.treeAccess !== undefined || body.branchRootIds !== undefined;
        if (body.expectedBranchRootIds !== undefined && body.branchRootIds === undefined)
          throw new Error("Передайте новый список дополнительных ветвей");
        if (
          (body.approved !== undefined && typeof body.approved !== "boolean") ||
          (body.fullAccess !== undefined &&
            typeof body.fullAccess !== "boolean") ||
          Number(body.approved !== undefined) +
            Number(body.role !== undefined) +
            Number(identity) +
            Number(body.fullAccess !== undefined) !==
            1
        )
          throw new Error(
            "Изменяйте допуск, роль, привязку или уровень отдельно",
          );
        if (body.fullAccess !== undefined) {
          if (!(await auth.isPlatformAdmin(req)))
            return json(res, 403, {
              error: "Возможности аккаунта меняет администратор платформы",
            });
          const user = await users.setFullAccess(
            (await auth.currentUser(req))!,
            id,
            body.fullAccess,
            actorSession?.tokenHash,
          );
          return json(res, 200, { user });
        }
        if (typeof body.approved === "boolean")
          await users.setApproved(
            actor,
            id,
            body.approved,
            actorSession?.tokenHash,
          );
        if (body.role !== undefined)
          await users.setRole(
            actor,
            id,
            body.role as Role,
            actorSession?.tokenHash,
          );
        if (identity) {
          await users.setIdentity(
            actor,
            id,
            { personId: body.personId, treeAccess: body.treeAccess as TreeAccess | undefined,
              branchRootIds: body.branchRootIds, expectedBranchRootIds: body.expectedBranchRootIds },
            actorSession?.tokenHash,
          );
        }
        return json(res, 200, { user: await users.get(id) });
      } catch (error) {
        if (error instanceof RangeError)
          return json(res, 413, { error: error.message });
        if (error instanceof BranchRootsChanged)
          return json(res, 409, { error: error.message });
        if (error instanceof AccountSessionBusy || error instanceof AccountSessionExpired)
          return json(res, error instanceof AccountSessionBusy ? 409 : 401,
            { error: "Сеанс изменился. Обновите страницу" });
        if (error instanceof PlatformAccessBusy || error instanceof PlatformAccessDenied)
          return json(res, error instanceof PlatformAccessBusy ? 409 : 403,
            { error: "Права администратора платформы изменились" });
        return json(res, error instanceof ForbiddenError ? 403 : 400, {
          error: (error as Error).message,
        });
      }
    }

    if (path.startsWith("/api/users/") && req.method === "DELETE") {
      if (!isSameOriginRequest(req, publicOrigin))
        return json(res, 403, { error: "Invalid origin" });
      try {
        const actor = await auth.currentUser(req);
        const actorSession = db.kind === "postgres" && !auth.local
          ? await auth.accountSession(req) : null;
        if (!actor || (db.kind === "postgres" && !auth.local &&
            (!actorSession || actorSession.accountId !== actor.id)))
          return json(res, 401, { error: "Сеанс завершён" });
        await users.remove(
          actor,
          decodeURIComponent(path.slice("/api/users/".length)),
          actorSession?.tokenHash,
        );
        return json(res, 200, { deleted: true });
      } catch (error) {
        if (error instanceof AccountSessionBusy || error instanceof AccountSessionExpired)
          return json(res, error instanceof AccountSessionBusy ? 409 : 401,
            { error: "Сеанс изменился. Обновите страницу" });
        return json(res, error instanceof ForbiddenError ? 403 : 400, {
          error: (error as Error).message,
        });
      }
    }

    if (path === "/api/settings" && req.method === "GET")
      return json(res, 200, await visibility.read());

    if (path === "/api/settings" && req.method === "PUT") {
      if (!isSameOriginRequest(req, publicOrigin))
        return json(res, 403, { error: "Invalid origin" });
      if (!req.headers["content-type"]?.startsWith("application/json"))
        return json(res, 415, { error: "JSON required" });
      try {
        const body = await readJson(req);
        if (!(await auth.isAdmin(req)))
          return json(res, 403, { error: "Access revoked" });
        return json(
          res,
          200,
          await visibility.write(body, (await auth.currentUser(req))!),
        );
      } catch (error) {
        if (error instanceof RangeError)
          return json(res, 413, { error: error.message });
        return json(res, 400, { error: (error as Error).message });
      }
    }

    return json(res, 405, { error: "Method not allowed" });
  };
}
