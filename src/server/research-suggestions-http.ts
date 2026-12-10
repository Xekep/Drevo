import { storedBranchRootKey } from "./branch-root-ids.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { createAuth } from "./auth.ts";
import { fullName } from "../domain/dates.ts";
import { ConflictError, type openArchive } from "./database.ts";
import {
  applyResearchSuggestion,
  researchSuggestionStore,
} from "./research-suggestions.ts";
import { isSameOriginRequest } from "./same-origin.ts";
import { ForbiddenError } from "./users.ts";
import { accountAiAccess } from "./account-ai-access.ts";
import { branchRootKey, type ArchiveUser } from "../domain/access.ts";
import { scopedArchiveReader } from "./scoped-archive-reader.ts";
import { isScopedUser } from "../domain/tree-access.ts";

export function researchSuggestionsHttp({
  archive,
  auth,
  suggestions,
  publicOrigin,
}: {
  archive: Awaited<ReturnType<typeof openArchive>>;
  auth: Awaited<ReturnType<typeof createAuth>>;
  suggestions: ReturnType<typeof researchSuggestionStore>;
  publicOrigin?: string;
}) {
  const scopedIds = scopedArchiveReader(archive);
  const json = (res: ServerResponse, status: number, value: unknown) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(value));
    return true;
  };

  /** Call only inside a short delivery/write transaction. */
  const lockedCurrentAiActor = async (req: IncomingMessage, actor: ArchiveUser) => {
    const current = await auth.currentUser(req);
    if (!current?.approved || current.id !== actor.id ||
        current.approved !== actor.approved || current.role !== actor.role ||
        current.personId !== actor.personId ||
        branchRootKey(current.branchRootIds) !== branchRootKey(actor.branchRootIds) ||
        current.treeAccess !== actor.treeAccess ||
        !(await auth.canEdit(req))) return null;
    if (archive.db.kind === "postgres" && !auth.local) {
      const session = await auth.accountSession(req);
      if (!session || session.accountId !== current.id) return null;
      const lockedSession = await archive.db.prepare("", `SELECT user_id,expires_at
        FROM account_sessions WHERE token_hash=? FOR SHARE SKIP LOCKED`)
        .get(session.tokenHash);
      if (lockedSession?.user_id !== current.id ||
          Number(lockedSession.expires_at) <= Date.now()) return null;
      const membership = await archive.db.prepare("", `SELECT role,approved,person_id,tree_access,branch_root_ids
        FROM archive_memberships WHERE archive_id=? AND user_id=? FOR SHARE`)
        .get(archive.db.archiveId || "", current.id);
      if (!membership?.approved || membership.role !== current.role ||
          (membership.person_id || "") !== (current.personId || "") ||
          storedBranchRootKey(membership.branch_root_ids) !== branchRootKey(current.branchRootIds) ||
          membership.tree_access !== (current.treeAccess || "all")) return null;
    }
    if (!(await accountAiAccess(archive.db, current.id, auth.local, true)))
      return null;
    return current;
  };

  return async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<boolean> => {
    if (
      url.pathname !== "/api/research/suggestions" &&
      !url.pathname.startsWith("/api/research/suggestions/")
    )
      return false;

    const actor = await auth.currentUser(req);
    if (!actor || !(await auth.canEdit(req)))
      return json(res, actor ? 403 : 401, {
        error: "Предложения доступны пользователям с правом редактирования",
      });
    if (!(await accountAiAccess(archive.db, actor.id, auth.local)))
      return json(res, 403, { error: "ИИ-функции недоступны этому аккаунту" });

    if (url.pathname === "/api/research/suggestions" && req.method === "GET") {
      const revision = Number((await archive.db.prepare("SELECT revision FROM archive WHERE id=1", "SELECT revision FROM archives WHERE id=current_setting('drevo.archive_id',true)").get())?.revision);
      const pending = await suggestions.list(actor);
      const referenced = new Set(pending.flatMap(suggestion => suggestion.kind === "relation" ? [suggestion.personId, suggestion.payload.fromPersonId, suggestion.payload.toPersonId] : [suggestion.personId]));
      const visible = isScopedUser(actor) ? await scopedIds(actor) : null;
      const allowed = [...referenced].filter(id => !visible || visible.has(id));
      const people = new Map((await archive.db.prepare(
        "SELECT id,json_extract(data,'$.name') AS name,json_extract(data,'$.surname') AS surname,json_extract(data,'$.patronymic') AS patronymic FROM people WHERE id IN (SELECT value FROM json_each(?))",
        "SELECT id,data->>'name' AS name,data->>'surname' AS surname,data->>'patronymic' AS patronymic FROM people WHERE id IN (SELECT jsonb_array_elements_text(?::jsonb))",
      ).all(JSON.stringify(allowed))).map(row => [String(row.id), { name: String(row.name || ""), surname: String(row.surname || ""), patronymic: String(row.patronymic || "") }]));
      const listed = pending.filter(suggestion => suggestion.kind === "person_create" || !visible || (visible.has(suggestion.personId) && (suggestion.kind !== "relation" || (visible.has(suggestion.payload.fromPersonId) && visible.has(suggestion.payload.toPersonId))))).map((suggestion) => ({
        ...suggestion,
        personName:
          suggestion.kind === "person_create"
            ? fullName(suggestion.payload.person)
            : people.has(suggestion.personId)
              ? fullName(people.get(suggestion.personId)!)
              : "Удалённая карточка",
        ...(suggestion.kind === "relation"
          ? {
              fromName: people.has(suggestion.payload.fromPersonId)
                ? fullName(people.get(suggestion.payload.fromPersonId)!)
                : "Удалённая карточка",
              toName: people.has(suggestion.payload.toPersonId)
                ? fullName(people.get(suggestion.payload.toPersonId)!)
                : "Удалённая карточка",
            }
          : {}),
      }));
      // The list can wait on storage after the first tier check. Never
      // deliver stored AI proposals after a tier, role or scope change. Keep
      // the locks only through the final response, not through the list read.
      const delivered = await archive.db.transaction(async () => {
        if (!(await lockedCurrentAiActor(req, actor))) return false;
        const currentRevision = Number((await archive.db.prepare("SELECT revision FROM archive WHERE id=1", "SELECT revision FROM archives WHERE id=current_setting('drevo.archive_id',true)").get())?.revision);
        if (currentRevision !== revision) return false;
        json(res, 200, { suggestions: listed });
        return true;
      }, false, { archiveLock: "share", graphReadOnly: true });
      if (!delivered)
        return json(res, 403, { error: "Доступ к предложениям изменился" });
      return true;
    }

    if (req.method !== "POST")
      return json(res, 405, { error: "Ожидается POST" });
    if (!isSameOriginRequest(req, publicOrigin))
      return json(res, 403, { error: "Invalid origin" });

    const match =
      /^\/api\/research\/suggestions\/([^/]+)\/(accept|reject)$/.exec(
        url.pathname,
      );
    if (!match) return json(res, 404, { error: "Предложение не найдено" });

    try {
      const id = decodeURIComponent(match[1]);
      if (match[2] === "reject") {
        const rejected = await archive.db.transaction(async () => {
          const current = await lockedCurrentAiActor(req, actor);
          if (!current) return false;
          await suggestions.mark(current, id, "rejected");
          return true;
        });
        if (!rejected)
          return json(res, 403, { error: "Доступ к предложениям изменился" });
        // Confirm only the committed status; the proposal payload is private
        // and may no longer be deliverable after the transaction releases locks.
        return json(res, 200, { suggestion: { id, status: "rejected" } });
      }

      const suggestion = await suggestions.get(actor, id);
      if (!suggestion) throw new Error("Предложение не найдено");
      if (suggestion.status !== "pending")
        throw new ConflictError("Предложение уже обработано");
      let accepted = suggestion;
      const current = await archive.read(),
        next = applyResearchSuggestion(current.family, suggestion),
        saved = await archive.write(next, current.revision, actor, {
          operation: "research_suggestion_accept",
          knownPrevious: current.family,
          afterWrite: async (db) => {
            // The initial HTTP check may predate an administrator's downgrade.
            // Hold both tier rows through the same transaction that applies
            // the suggestion, so it cannot commit after access was revoked.
            if (!(await accountAiAccess(db, actor.id, auth.local, true)))
              throw new ForbiddenError("ИИ-функции больше недоступны этому аккаунту");
            accepted = await researchSuggestionStore(db).mark(actor, id, "accepted");
          },
        });
      return json(res, 200, {
        suggestion: accepted,
        revision: saved.revision,
      });
    } catch (error) {
      // PostgreSQL failures are server errors, never user validation errors.
      // In particular, a failed status write must not expose SQL diagnostics.
      if (typeof (error as { code?: unknown })?.code === "string") throw error;
      const status =
        error instanceof ConflictError
          ? 409
          : error instanceof ForbiddenError
            ? 403
            : /изменилась после/.test((error as Error).message)
              ? 409
              : 400;
      return json(res, status, { error: (error as Error).message });
    }
  };
}
