import { storedBranchRootKey } from "./branch-root-ids.ts";
import { createWebSearchService } from "./web-search.ts";
import { dirname, join } from "node:path";
import { finished } from "node:stream/promises";
import { aiAttachmentStore, validateAttachments } from "./ai-attachments.ts";
import type { ResearchAttachment } from "../shared/research-attachments.ts";
import {
  generatedResearchFileStore,
  type GeneratedResearchFileMeta,
} from "./generated-research-files.ts";
import { yandexWebSearchProvider } from "./yandex-web-search.ts";
import { recordModelTokens } from "./ai-research-support.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ArchiveUser, Role } from "../domain/access.ts";
import { exportGedcom } from "../domain/gedcom.ts";
import { lineageReport } from "../domain/lineage-report.ts";
import { isScopedUser, projectFamilyForUser } from "../domain/tree-access.ts";
import { aiChatStore, AiChatLimitError } from "./ai-chats.ts";
import { aiChatFollowups, FollowupError } from "./ai-chat-followups.ts";
import { aiRuntimeConfig, type aiSettingsStore } from "./ai-settings.ts";
import { AiLimitError, type aiUsageStore } from "./ai-usage.ts";
import type { createAuth } from "./auth.ts";
import type { openArchive } from "./database.ts";
import type { ImagePreview } from "./image-previews.ts";
import type { mediaStore } from "./media.ts";
import type { researchCatalogStore } from "./research-catalog.ts";
import { type researchSuggestionStore } from "./research-suggestions.ts";
import { isSameOriginRequest } from "./same-origin.ts";
import { YandexResponseError } from "./yandex-responses.ts";
import { yandexResponsesClient } from "./yandex-responses.ts";
import { accountAiAccess } from "./account-ai-access.ts";
import { branchRootKey, aiProfileRole } from "../domain/access.ts";
import {
  aiChatAccessScopeFromIds,
  aiChatAllowedScopesFromCurrent,
  aiChatAccessScope,
} from "./ai-chat-access-scope.ts";
import { researchPdf } from "./research-pdf.ts";
import type { AiProviderCleanup } from "./ai-provider-cleanup.ts";
import { workQueue, WorkQueueBusyError, type WorkQueue } from "./work-queue.ts";
import {
  preparationAdmission,
  pendingAiAdmission,
  preparationRequest,
  withPreparation,
  PREPARATION_BYTES,
  type PreparationAdmission,
} from "./preparation-admission.ts";
import { scopedArchiveReader } from "./scoped-archive-reader.ts";
import { researchTreeViewContext } from "../shared/research-protocol.ts";

import { createResearchRunner } from "./ai-research-runner.ts";
import {
  modelUsage,
  readJson,
  type ResearchMetrics,
} from "./ai-research-support.ts";
export {
  humanizeResearchAnswer,
  recoverTextToolCalls,
  requesterAccessContext,
  requesterPromptContext,
} from "./ai-research-support.ts";
function sse(res: ServerResponse, event: string, value: unknown) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
}

export function aiResearchHttp({
  archive,
  auth,
  suggestions,
  aiSettings,
  usage,
  media,
  previewImage,
  researchCatalog,
  publicOrigin,
  fetcher = fetch,
  uploadsDirectory,
  beforeChatDelivery,
  beforeAnswerDelivery,
  beforeGeneratedFileInstall,
  beforeAttachmentCommit,
  beforeAttachmentDelivery,
  beforeBufferedDelivery,
  attachmentDeliveryDeadlineMs = 30_000,
  renderPdf,
  providerCleanup,
  executionQueue,
  preparation,
  pendingAdmission,
}: {
  archive: Awaited<ReturnType<typeof openArchive>>;
  auth: Awaited<ReturnType<typeof createAuth>>;
  suggestions: ReturnType<typeof researchSuggestionStore>;
  aiSettings: Awaited<ReturnType<typeof aiSettingsStore>>;
  usage: ReturnType<typeof aiUsageStore>;
  media: ReturnType<typeof mediaStore>;
  previewImage: ImagePreview;
  researchCatalog: ReturnType<typeof researchCatalogStore>;
  publicOrigin?: string;
  fetcher?: typeof fetch;
  uploadsDirectory?: string;
  beforeChatDelivery?: () => Promise<void>;
  beforeAnswerDelivery?: () => Promise<void>;
  beforeGeneratedFileInstall?: () => Promise<void>;
  beforeAttachmentCommit?: () => Promise<void>;
  beforeAttachmentDelivery?: () => Promise<void>;
  beforeBufferedDelivery?: (path: string) => Promise<void>;
  attachmentDeliveryDeadlineMs?: number;
  renderPdf?: typeof researchPdf;
  providerCleanup?: AiProviderCleanup;
  executionQueue?: WorkQueue;
  preparation?: PreparationAdmission;
  pendingAdmission?: PreparationAdmission;
}) {
  const queue = executionQueue ?? workQueue(4, 32);
  const budget = preparation ?? preparationAdmission();
  const pendingBudget = pendingAdmission ?? pendingAiAdmission();
  const visibleIds = scopedArchiveReader(archive);
  const preparing = new Map<AbortController, Promise<void>>();
  const chats = aiChatStore(archive.db, providerCleanup);
  const followups = aiChatFollowups(archive.db, chats);
  const attachments = aiAttachmentStore(
    uploadsDirectory || join(dirname(archive.db.file), "uploads"),
    chats,
  );
  const pruneAttachments = () =>
    void attachments
      .prune()
      .catch(() =>
        console.warn(JSON.stringify({ event: "ai.attachment_cleanup_failed" })),
      );
  pruneAttachments();
  const attachmentFileCleanup = setInterval(pruneAttachments, 60 * 60_000);
  attachmentFileCleanup.unref();
  const activeRuns = new Map<
    string,
    { controller: AbortController; done: Promise<void> }
  >();
  let activeFileDeliveries = 0;
  async function stopChat(id: string, userId: string) {
    await chats.requestStop(id, userId);
    const run = activeRuns.get(id);
    if (!run) {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && (await chats.isBusy(id)))
        await new Promise((resolve) => setTimeout(resolve, 50));
      return;
    }
    run.controller.abort();
    // Keep the lease until the runner exits: a stopped turn must not write
    // after deletion or overlap a new turn.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        run.done,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 2000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  const responses = yandexResponsesClient(fetcher);
  const accessScope = async (user: ArchiveUser) => {
    if (!isScopedUser(user)) return aiChatAccessScopeFromIds(user);
    const people = await visibleIds(user);
    // Creator-owned or tagged-visible photos match projectFamilyForUser exactly.
    const photos = await archive.db
      .prepare(
        `SELECT id FROM photos WHERE json_extract(data,'$.createdBy')=? OR EXISTS
       (SELECT 1 FROM photo_tags t WHERE t.photo_id=photos.id AND
        t.person_id IN (SELECT value FROM json_each(?)))`,
        `SELECT id FROM photos WHERE data->>'createdBy'=? OR EXISTS
       (SELECT 1 FROM photo_tags t WHERE t.archive_id=photos.archive_id AND
        t.photo_id=photos.id AND t.person_id IN
        (SELECT value FROM jsonb_array_elements_text(?::jsonb)))`,
      )
      .all(user.id, JSON.stringify([...(people ?? [])]));
    return aiChatAccessScopeFromIds(
      user,
      people ?? [],
      photos.map((row) => String(row.id)),
    );
  };
  const allowedChatScopes = async (user: ArchiveUser) =>
    aiChatAllowedScopesFromCurrent(user, await accessScope(user));
  const canReadChatScope = async (user: ArchiveUser, scope: string) =>
    (await allowedChatScopes(user)).includes(scope);
  const lockedChatReader = async (
    req: IncomingMessage,
    expectedUserId?: string,
    expectedProfile?: Role,
  ) => {
    const current = await auth.currentUser(req);
    if (!current || (expectedUserId && current.id !== expectedUserId))
      return null;
    if (archive.db.kind === "postgres" && !auth.local) {
      const session = await auth.accountSession(req);
      if (!session || session.accountId !== current.id) return null;
      const account = await archive.db
        .prepare(
          "",
          `SELECT id FROM accounts
        WHERE id=? FOR SHARE NOWAIT`,
        )
        .get(current.id);
      if (!account) return null;
      // Account deletion locks the session before the archive. Do not wait on
      // it while the archive row is already locked by this transaction.
      const lockedSession = await archive.db
        .prepare(
          "",
          `SELECT user_id,expires_at
        FROM account_sessions WHERE token_hash=? FOR SHARE SKIP LOCKED`,
        )
        .get(session.tokenHash);
      if (
        lockedSession?.user_id !== current.id ||
        Number(lockedSession.expires_at) <= Date.now()
      )
        return null;
      const membership = await archive.db
        .prepare(
          "",
          `SELECT role,approved,person_id,tree_access,branch_root_ids
        FROM archive_memberships WHERE archive_id=? AND user_id=? FOR SHARE`,
        )
        .get(archive.db.archiveId || "", current.id);
      if (
        !membership?.approved ||
        membership.role !== current.role ||
        (membership.person_id || "") !== (current.personId || "") ||
        storedBranchRootKey(membership.branch_root_ids) !== branchRootKey(current.branchRootIds) ||
        membership.tree_access !== (current.treeAccess || "all")
      )
        return null;
      if (expectedProfile) {
        const admin = await archive.db
          .prepare(
            "",
            `SELECT account_id FROM platform_admins
          WHERE account_id=? FOR SHARE NOWAIT`,
          )
          .get(current.id);
        const researcher = await archive.db
          .prepare(
            "",
            `SELECT account_id FROM platform_researchers
          WHERE account_id=? FOR SHARE NOWAIT`,
          )
          .get(current.id);
        const profile =
          membership.role === "reader"
            ? "reader"
            : admin
              ? "admin"
              : researcher
                ? "researcher"
                : String(membership.role);
        if (profile !== expectedProfile) return null;
      }
    }
    return (await auth.canRead(req)) ? current : null;
  };
  const canDeliverAiData = async (
    req: IncomingMessage,
    expectedScope: string,
    expectedUserId?: string,
    lockAccess = false,
    expectedProfile?: Role,
  ) => {
    const current = lockAccess
      ? await lockedChatReader(req, expectedUserId, expectedProfile)
      : await auth.currentUser(req);
    if (!current || (expectedUserId && current.id !== expectedUserId))
      return false;
    if (expectedProfile && aiProfileRole(current) !== expectedProfile)
      return false;
    if (lockAccess) {
      // Transactional callers already hold session and membership locks. Keep
      // the established tier-before-scope order; the tier lock lasts through
      // the remaining read and write until that transaction commits.
      return (
        (await accountAiAccess(archive.db, current.id, auth.local, true)) &&
        (await canReadChatScope(current, expectedScope))
      );
    }
    if (
      !(await auth.canRead(req)) ||
      !(await canReadChatScope(current, expectedScope))
    )
      return false;
    // A scoped archive read can wait while the account tier or membership
    // changes. Refresh the actor and leave the tier decision as the final await.
    const latest = await auth.currentUser(req);
    return (
      !!latest?.approved &&
      latest.id === current.id &&
      latest.role === current.role &&
      latest.archiveOwner === current.archiveOwner &&
      (!expectedProfile || aiProfileRole(latest) === expectedProfile) &&
      latest.personId === current.personId &&
      branchRootKey(latest.branchRootIds) === branchRootKey(current.branchRootIds) &&
      latest.treeAccess === current.treeAccess &&
      (await auth.canRead(req)) &&
      (await canReadChatScope(latest, expectedScope)) &&
      (await accountAiAccess(archive.db, latest.id, auth.local, lockAccess))
    );
  };
  const generatedFiles = generatedResearchFileStore(
    archive.db,
    uploadsDirectory || join(dirname(archive.db.file), "uploads"),
    chats,
    { beforeInstall: beforeGeneratedFileInstall },
  );
  void generatedFiles
    .prune()
    .catch(() =>
      console.warn(
        JSON.stringify({ event: "ai.generated_file_cleanup_failed" }),
      ),
    );
  const generatedFileCleanup = setInterval(
    () =>
      void generatedFiles
        .prune()
        .catch(() =>
          console.warn(
            JSON.stringify({ event: "ai.generated_file_cleanup_failed" }),
          ),
        ),
    60_000,
  );
  generatedFileCleanup.unref();
  const json = (res: ServerResponse, status: number, value: unknown) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(value));
    return true;
  };
  const deliverChatJson = async (
    req: IncomingMessage,
    res: ServerResponse,
    user: ArchiveUser,
    expectedScope: string,
    fullValue: unknown,
    cleanupValue?: () => Promise<unknown>,
  ) => {
    const fullBody = JSON.stringify(fullValue);
    const outcome = await archive.db.transaction(async () => {
      const current = await lockedChatReader(req, user.id);
      if (!current) return "denied";
      // A basic account may still see chat IDs to delete old history, but
      // titles and messages require the current locked tier and scope.
      const showPrivate =
        (await accountAiAccess(archive.db, current.id, auth.local, true)) &&
        (await canReadChatScope(current, expectedScope));
      if (!showPrivate && !cleanupValue) return "denied";
      const body = showPrivate
        ? fullBody
        : JSON.stringify(await cleanupValue!());
      if (res.destroyed) return "sent";
      const delivered = finished(res, { cleanup: true });
      const timeout = setTimeout(() => res.destroy(), 5_000);
      timeout.unref();
      try {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "private, no-store",
        });
        res.end(body);
        await delivered;
      } catch (error) {
        const disconnected = res.destroyed;
        res.destroy();
        await delivered.catch(() => {});
        if (!disconnected && !res.headersSent) throw error;
      } finally {
        clearTimeout(timeout);
      }
      return "sent";
    });
    return outcome === "sent" || res.headersSent || res.destroyed
      ? true
      : json(res, 403, { error: "Доступ к диалогам изменился" });
  };

  const deliverAttachment = async (
    req: IncomingMessage,
    res: ServerResponse,
    user: ArchiveUser,
    chatId: string,
    expectedScope: string,
    expectedRevision: number,
    item: { file: ResearchAttachment; bytes: Buffer },
  ) => {
    const session = await auth.accountSession(req);
    if (!session || session.accountId !== user.id)
      return json(res, 401, { error: "Сессия завершена" });
    let outcome: "sent" | "session" | "access" | "missing" | "changed";
    try {
      outcome = await archive.db.postgresTransaction!(async (client) => {
        // Keep only access and chat rows locked through the short response.
        // Archive writes remain available while the buffered file is sent.
        const activeSession = await client.query<{ expires_at: string }>(
          `SELECT expires_at FROM account_sessions
           WHERE token_hash=$1 AND user_id=$2 FOR SHARE NOWAIT`,
          [session.tokenHash, user.id],
        );
        if (
          !activeSession.rows[0] ||
          Number(activeSession.rows[0].expires_at) <= Date.now()
        )
          return "session";
        const membership = await client.query<{
          role: string;
          approved: boolean;
          person_id: string | null;
          tree_access: string;
          branch_root_ids: string[];
        }>(
          `SELECT role,approved,person_id,tree_access,branch_root_ids FROM archive_memberships
           WHERE archive_id=$1 AND user_id=$2 FOR SHARE NOWAIT`,
          [archive.db.archiveId, user.id],
        );
        const member = membership.rows[0];
        if (
          !member ||
          !member.approved ||
          member.role !== user.role ||
          (member.person_id || "") !== (user.personId || "") ||
          storedBranchRootKey(member.branch_root_ids) !== branchRootKey(user.branchRootIds) ||
          member.tree_access !== (user.treeAccess || "all")
        )
          return "access";
        const owner = await client.query<{ user_id: string }>(
          `SELECT user_id FROM archive_owners WHERE archive_id=$1 FOR SHARE NOWAIT`,
          [archive.db.archiveId],
        );
        const ownerId = owner.rows[0]?.user_id;
        if (!ownerId) return "access";
        if ((ownerId === user.id) !== (user.archiveOwner === true))
          return "access";
        const tiers = await client.query<{
          account_id: string;
          full_access: boolean;
        }>(
          `SELECT account_id,full_access FROM account_tiers
           WHERE account_id=ANY($1::text[]) ORDER BY account_id FOR SHARE NOWAIT`,
          [[user.id, ownerId]],
        );
        if (
          ![user.id, ownerId].every((id) =>
            tiers.rows.some(
              (tier) => tier.account_id === id && tier.full_access,
            ),
          )
        )
          return "access";
        const currentChat = await client.query<{ access_scope: string }>(
          `SELECT access_scope FROM ai_chats
           WHERE archive_id=$1 AND id=$2 AND user_id=$3 FOR SHARE NOWAIT`,
          [archive.db.archiveId, chatId, user.id],
        );
        if (currentChat.rows[0]?.access_scope !== expectedScope)
          return "missing";
        if (res.destroyed) return "sent";
        // Scope fingerprints depend on the visible graph. Hold the archive
        // only until the first byte is handed off, then release its row lock
        // while the access and chat locks protect the remaining response.
        await client.query("SAVEPOINT attachment_handoff");
        const currentArchive = await client.query<{ revision: number }>(
          "SELECT revision FROM archives WHERE id=$1 FOR SHARE NOWAIT",
          [archive.db.archiveId],
        );
        if (Number(currentArchive.rows[0]?.revision) !== expectedRevision)
          return "changed";
        const delivered = finished(res, { cleanup: true });
        const timeout = setTimeout(
          () => res.destroy(),
          attachmentDeliveryDeadlineMs,
        );
        timeout.unref();
        try {
          res.writeHead(200, {
            "Content-Type": item.file.type,
            "Content-Length": item.bytes.length,
            "Content-Disposition": `attachment; filename="attachment"; filename*=UTF-8''${encodeURIComponent(item.file.name)}`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          });
          if (item.bytes.length) res.write(item.bytes.subarray(0, 1));
          else res.flushHeaders();
          await client.query("ROLLBACK TO SAVEPOINT attachment_handoff");
          await client.query("RELEASE SAVEPOINT attachment_handoff");
          res.end(item.bytes.subarray(1));
          await delivered;
        } catch (error) {
          const disconnected = res.destroyed;
          res.destroy();
          await delivered.catch(() => {});
          if (!disconnected && !res.headersSent) throw error;
        } finally {
          clearTimeout(timeout);
        }
        return "sent";
      });
    } catch (error) {
      if ((error as { code?: string }).code === "55P03")
        return res.destroyed
          ? true
          : json(res, 409, { error: "Доступ занят другим действием" });
      throw error;
    }
    if (outcome === "sent" || res.destroyed) return true;
    if (outcome === "session")
      return json(res, 401, { error: "Сессия завершена" });
    if (outcome === "missing")
      return json(res, 404, { error: "Вложение не найдено" });
    if (outcome === "changed")
      return json(res, 409, { error: "Архив изменился. Повторите скачивание" });
    return json(res, 403, { error: "Доступ к данным изменился" });
  };

  const deliverBufferedAiFile = async (
    req: IncomingMessage,
    res: ServerResponse,
    user: ArchiveUser,
    expectedRevision: number,
    bytes: Buffer,
    headers: Record<string, string | number>,
    chat?: { id: string; scope: string },
  ) => {
    const session = await auth.accountSession(req);
    if (!session || session.accountId !== user.id)
      return json(res, 401, { error: "Сессия завершена" });
    let outcome: "sent" | "session" | "access" | "missing" | "changed";
    try {
      outcome = await archive.db.postgresTransaction!(async (client) => {
        const account = await client.query(
          "SELECT id FROM accounts WHERE id=$1 FOR SHARE NOWAIT",
          [user.id],
        );
        if (!account.rows[0]) return "access";
        const activeSession = await client.query<{ expires_at: string }>(
          `SELECT expires_at FROM account_sessions
           WHERE token_hash=$1 AND user_id=$2 FOR SHARE NOWAIT`,
          [session.tokenHash, user.id],
        );
        if (
          !activeSession.rows[0] ||
          Number(activeSession.rows[0].expires_at) <= Date.now()
        )
          return "session";
        const membership = await client.query<{
          role: string;
          approved: boolean;
          person_id: string | null;
          tree_access: string;
          branch_root_ids: string[];
        }>(
          `SELECT role,approved,person_id,tree_access,branch_root_ids FROM archive_memberships
            WHERE archive_id=$1 AND user_id=$2 FOR SHARE NOWAIT`,
          [archive.db.archiveId, user.id],
        );
        const member = membership.rows[0];
        if (
          !member ||
          !member.approved ||
          member.role !== user.role ||
          (member.person_id || "") !== (user.personId || "") ||
          storedBranchRootKey(member.branch_root_ids) !== branchRootKey(user.branchRootIds) ||
          member.tree_access !== (user.treeAccess || "all")
        )
          return "access";
        const owner = await client.query<{ user_id: string }>(
          "SELECT user_id FROM archive_owners WHERE archive_id=$1 FOR SHARE NOWAIT",
          [archive.db.archiveId],
        );
        const ownerId = owner.rows[0]?.user_id;
        if (!ownerId || (ownerId === user.id) !== (user.archiveOwner === true))
          return "access";
        const tiers = await client.query<{
          account_id: string;
          full_access: boolean;
        }>(
          `SELECT account_id,full_access FROM account_tiers
           WHERE account_id=ANY($1::text[]) ORDER BY account_id FOR SHARE NOWAIT`,
          [[user.id, ownerId]],
        );
        if (
          ![user.id, ownerId].every((id) =>
            tiers.rows.some(
              (tier) => tier.account_id === id && tier.full_access,
            ),
          )
        )
          return "access";
        if (chat) {
          const currentChat = await client.query<{ access_scope: string }>(
            `SELECT access_scope FROM ai_chats WHERE archive_id=$1 AND id=$2
             AND user_id=$3 FOR SHARE NOWAIT`,
            [archive.db.archiveId, chat.id, user.id],
          );
          if (currentChat.rows[0]?.access_scope !== chat.scope)
            return "missing";
        }
        if (res.destroyed) return "sent";
        // The archive snapshot is needed only until the first byte is sent.
        // Access rows and the chat stay locked for the bounded response.
        await client.query("SAVEPOINT ai_buffered_handoff");
        const currentArchive = await client.query<{ revision: number }>(
          "SELECT revision FROM archives WHERE id=$1 FOR SHARE NOWAIT",
          [archive.db.archiveId],
        );
        if (Number(currentArchive.rows[0]?.revision) !== expectedRevision)
          return "changed";
        const delivered = finished(res, { cleanup: true });
        const timeout = setTimeout(
          () => res.destroy(),
          attachmentDeliveryDeadlineMs,
        );
        timeout.unref();
        try {
          res.writeHead(200, headers);
          if (bytes.length) res.write(bytes.subarray(0, 1));
          else res.flushHeaders();
          await client.query("ROLLBACK TO SAVEPOINT ai_buffered_handoff");
          await client.query("RELEASE SAVEPOINT ai_buffered_handoff");
          res.end(bytes.subarray(1));
          await delivered;
        } catch (error) {
          const disconnected = res.destroyed;
          res.destroy();
          await delivered.catch(() => {});
          if (!disconnected && !res.headersSent) throw error;
        } finally {
          clearTimeout(timeout);
        }
        return "sent";
      });
    } catch (error) {
      if ((error as { code?: string }).code === "55P03")
        return res.destroyed
          ? true
          : json(res, 409, { error: "Доступ занят другим действием" });
      throw error;
    }
    if (outcome === "sent" || res.headersSent || res.destroyed) return true;
    if (outcome === "session")
      return json(res, 401, { error: "Сессия завершена" });
    if (outcome === "missing")
      return json(res, 404, { error: "Файл не найден" });
    if (outcome === "changed")
      return json(res, 409, { error: "Архив изменился. Повторите скачивание" });
    return json(res, 403, { error: "Доступ к данным изменился" });
  };

  const runResearch = createResearchRunner({
    preparation: budget,
    archive,
    suggestions,
    media,
    previewImage,
    researchCatalog,
    fetcher,
    chats,
    generatedFiles,
    attachments,
    providerCleanup,
    renderPdf,
    webSearch: (runtime, metrics, assertAiAccess, responseClient) =>
      runtime.webSearchEnabled && runtime.webSearchProvider === "yandex"
        ? createWebSearchService({
            provider: yandexWebSearchProvider({
              client: responseClient,
              runtime,
              assertAiAccess,
              onUsage: (usage) =>
                recordModelTokens(
                  metrics,
                  runtime.modelUri,
                  usage.inputTokens,
                  usage.outputTokens,
                ),
            }),
            sources: researchCatalog.webSearchSources,
            timeoutMs: runtime.webSearchTimeoutMs,
          })
        : undefined,
  });

  let closing = false;
  const handle = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<boolean> => {
    const path = url.pathname,
      stream = path === "/api/ai/chat/stream";
    if (path.startsWith("/api/ai/export/")) {
      if (req.method !== "GET")
        return json(res, 405, { error: "Ожидается GET" });
      const actor = await auth.currentUser(req);
      if (!actor || !(await auth.canRead(req)))
        return json(res, actor ? 403 : 401, { error: "Нет доступа к архиву" });
      if (!(await accountAiAccess(archive.db, actor.id, auth.local)))
        return json(res, 403, {
          error: "ИИ-функции недоступны этому аккаунту",
        });
      return await withPreparation(
        req,
        res,
        budget,
        PREPARATION_BYTES.export,
        async (signal) => {
          const snapshot = await archive.read();
          signal.throwIfAborted();
          const requestedScope = aiChatAccessScope(
            actor,
            isScopedUser(actor) ? snapshot.family : undefined,
          );
          const source = snapshot.family;
          const family = isScopedUser(actor)
            ? projectFamilyForUser(source, actor)
            : source;
          let content: string;
          let filename: string;
          let contentType: string;
          if (path === "/api/ai/export/gedcom") {
            const format = url.searchParams.get("format");
            if (format !== "gedcom7" && format !== "gedcom551")
              return json(res, 400, { error: "Неизвестный формат GEDCOM" });
            content = exportGedcom(family, {
              version: format === "gedcom7" ? "7.0" : "5.5.1",
              media: [],
            });
            filename = format === "gedcom7" ? "drevo-7.ged" : "drevo-5.5.1.ged";
            contentType = "text/vnd.familysearch.gedcom; charset=utf-8";
          } else if (path === "/api/ai/export/lineage") {
            const personId = url.searchParams.get("personId") || "";
            const direction = url.searchParams.get("direction");
            if (
              !family.people.some((person) => person.id === personId) ||
              (direction !== "ancestors" && direction !== "descendants")
            )
              return json(res, 404, {
                error: "Человек или направление не найдены",
              });
            content = lineageReport(family, personId, direction, 8);
            filename = `drevo-lineage-${direction}.txt`;
            contentType = "text/plain; charset=utf-8";
          } else return json(res, 404, { error: "Формат экспорта не найден" });
          const bytes = Buffer.from(content);
          if (!(await canDeliverAiData(req, requestedScope)))
            return json(res, 403, { error: "Доступ к данным изменился" });
          const headers = {
            "Content-Type": contentType,
            "Content-Length": bytes.length,
            "Content-Disposition": `attachment; filename="${filename}"`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          };
          await beforeBufferedDelivery?.(path);
          if (
            archive.db.kind === "postgres" &&
            !auth.local &&
            archive.db.postgresTransaction
          ) {
            if (activeFileDeliveries >= 3)
              return json(res, 429, {
                error: "Слишком много одновременных скачиваний",
              });
            activeFileDeliveries++;
            try {
              return await deliverBufferedAiFile(
                req,
                res,
                actor,
                snapshot.revision,
                bytes,
                headers,
              );
            } finally {
              activeFileDeliveries--;
            }
          }
          res.writeHead(200, headers);
          res.end(bytes);
          return true;
        },
      );
    }
    if (path.startsWith("/api/ai/files/")) {
      if (req.method !== "GET")
        return json(res, 405, { error: "Ожидается GET" });
      if (!(await auth.canRead(req)))
        return json(res, 401, { error: "Войдите в архив" });
      const fileUser = await auth.currentUser(req);
      if (
        !fileUser ||
        !(await accountAiAccess(archive.db, fileUser.id, auth.local))
      )
        return json(res, 403, {
          error: "ИИ-функции недоступны этому аккаунту",
        });
      const fileRevision = (await archive.meta()).revision;
      const shared =
        /^\/api\/ai\/files\/([a-f0-9-]{36})\/([a-f0-9-]{36})$/i.exec(path);
      const legacy = shared
        ? undefined
        : generatedFiles.local(path.slice("/api/ai/files/".length));
      const chatId = shared?.[1] || legacy?.chatId;
      const chat = chatId && (await chats.read(chatId, fileUser.id));
      if (!chat || !(await canReadChatScope(fileUser, chat.accessScope)))
        return json(res, 404, {
          error: "Файл не найден или срок ссылки истёк",
        });
      if (!(await canDeliverAiData(req, chat.accessScope)))
        return json(res, 403, { error: "Доступ к данным изменился" });
      return await withPreparation(
        req,
        res,
        budget,
        PREPARATION_BYTES.export,
        async (signal) => {
          const metadata = shared
            ? await archive.db
                .prepare(
                  `SELECT item.value AS metadata FROM ai_chat_messages m,
          json_each(CASE WHEN json_type(m.data,'$.generatedFileMeta')='array'
            THEN json_extract(m.data,'$.generatedFileMeta') ELSE '[]' END) item
         WHERE m.chat_id=? AND json_extract(m.data,'$.hidden') IS NOT 1
           AND json_extract(item.value,'$.url')=? LIMIT 1`,
                  `SELECT item.value::text AS metadata FROM ai_chat_messages m,
          LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(m.data->'generatedFileMeta')='array'
            THEN m.data->'generatedFileMeta' ELSE '[]'::jsonb END) item(value)
         WHERE m.chat_id=? AND (m.data->>'hidden') IS DISTINCT FROM 'true'
           AND item.value->>'url'=? LIMIT 1`,
                )
                .get(chat.id, path)
            : undefined;
          const meta = metadata
            ? (JSON.parse(
                String(metadata.metadata),
              ) as GeneratedResearchFileMeta)
            : undefined;
          signal.throwIfAborted();
          const bytes =
            shared && meta
              ? await generatedFiles.read(shared[1], shared[2], meta)
              : legacy &&
                  legacy.expires >= Date.now() &&
                  legacy.ownerId === fileUser.id
                ? legacy.bytes
                : null;
          signal.throwIfAborted();
          if (!bytes)
            return json(res, 404, {
              error: "Файл не найден или срок ссылки истёк",
            });
          const name = meta?.name || legacy?.name || "result.bin";
          const contentType =
            meta?.contentType ||
            legacy?.contentType ||
            "application/octet-stream";
          const currentChat = await chats.read(chat.id, fileUser.id);
          if (!currentChat || currentChat.accessScope !== chat.accessScope)
            return json(res, 404, {
              error: "Файл не найден или срок ссылки истёк",
            });
          if (!(await canDeliverAiData(req, chat.accessScope)))
            return json(res, 403, { error: "Доступ к данным изменился" });
          const headers = {
            "Content-Type": contentType,
            "Content-Length": bytes.length,
            "Content-Disposition": `attachment; filename="drevo-result.${
              name
                .split(".")
                .at(-1)
                ?.replace(/[^a-z0-9]/gi, "") || "bin"
            }"; filename*=UTF-8''${encodeURIComponent(name)}`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          };
          await beforeBufferedDelivery?.(path);
          if (
            archive.db.kind === "postgres" &&
            !auth.local &&
            archive.db.postgresTransaction
          ) {
            if (activeFileDeliveries >= 3)
              return json(res, 429, {
                error: "Слишком много одновременных скачиваний",
              });
            activeFileDeliveries++;
            try {
              return await deliverBufferedAiFile(
                req,
                res,
                fileUser,
                fileRevision,
                bytes,
                headers,
                { id: chat.id, scope: chat.accessScope },
              );
            } finally {
              activeFileDeliveries--;
            }
          }
          res.writeHead(200, headers);
          res.end(bytes);
          return true;
        },
      );
    }
    if (
      path !== "/api/ai/status" &&
      path !== "/api/ai/chat" &&
      path !== "/api/ai/chat/stream" &&
      path !== "/api/ai/chats" &&
      !path.startsWith("/api/ai/attachments/") &&
      !path.startsWith("/api/ai/chats/")
    )
      return false;
    if (!(await auth.canRead(req)))
      return json(res, (await auth.currentUser(req)) ? 403 : 401, {
        error: "Войдите в архив для работы с ИИ-исследователем",
      });
    const aiUser = (await auth.currentUser(req))!;
    const ownHistoryCleanup =
      (req.method === "DELETE" &&
        /^\/api\/ai\/chats\/[a-f0-9-]{36}$/i.test(path)) ||
      (req.method === "POST" &&
        /^\/api\/ai\/chats\/[a-f0-9-]{36}\/stop$/i.test(path));
    const aiAvailable = await accountAiAccess(
      archive.db,
      aiUser.id,
      auth.local,
    );
    const ownHistoryList = path === "/api/ai/chats" && req.method === "GET";
    if (!aiAvailable && !ownHistoryCleanup && !ownHistoryList) {
      if (path === "/api/ai/status")
        return json(res, 200, {
          enabled: false,
          canPropose: false,
          streaming: true,
        });
      return json(res, 403, { error: "ИИ-функции недоступны этому аккаунту" });
    }

    if (path === "/api/ai/status") {
      if (req.method !== "GET")
        return json(res, 405, { error: "Ожидается GET" });
      const user = (await auth.currentUser(req))!;
      const runtime = await aiRuntimeConfig(aiSettings, aiProfileRole(user));
      return json(res, 200, {
        enabled: runtime.active,
        canPropose: runtime.capabilities.proposals && (await auth.canEdit(req)),
        streaming: true,
        attachments: {
          photoAnalysis: runtime.capabilities.photoAnalysis,
          codeInterpreter: runtime.capabilities.codeInterpreter,
        },
      });
    }

    if (path.startsWith("/api/ai/attachments/")) {
      if (req.method !== "GET")
        return json(res, 405, { error: "Ожидается GET" });
      const match =
        /^\/api\/ai\/attachments\/([a-f0-9-]{36})\/([a-f0-9-]{36})$/i.exec(
          path,
        );
      const chat = match && (await chats.read(match[1], aiUser.id));
      if (!chat || !(await canReadChatScope(aiUser, chat.accessScope)))
        return json(res, 404, { error: "Вложение не найдено" });
      return await withPreparation(
        req,
        res,
        budget,
        PREPARATION_BYTES.export,
        async (signal) => {
          const item = await attachments
            .download(chat.id, aiUser.id, path, signal)
            .catch(() => null);
          if (!item) return json(res, 404, { error: "Вложение не найдено" });
          const deliveryRevision = (await archive.meta()).revision;
          if (!(await canDeliverAiData(req, chat.accessScope)))
            return json(res, 403, { error: "Доступ к данным изменился" });
          await beforeAttachmentDelivery?.();
          if (
            archive.db.kind === "postgres" &&
            !auth.local &&
            archive.db.postgresTransaction
          ) {
            if (activeFileDeliveries >= 3)
              return json(res, 429, {
                error: "Слишком много одновременных скачиваний",
              });
            activeFileDeliveries++;
            try {
              return await deliverAttachment(
                req,
                res,
                aiUser,
                chat.id,
                chat.accessScope,
                deliveryRevision,
                item,
              );
            } finally {
              activeFileDeliveries--;
            }
          }
          res.writeHead(200, {
            "Content-Type": item.file.type,
            "Content-Length": item.bytes.length,
            "Content-Disposition": `attachment; filename="attachment"; filename*=UTF-8''${encodeURIComponent(item.file.name)}`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(item.bytes);
          return true;
        },
      );
    }

    if (path === "/api/ai/chats" && req.method === "GET") {
      const user = (await auth.currentUser(req))!;
      const scope = await accessScope(user);
      const chatsForScope = await chats.list(
        user.id,
        aiAvailable ? await allowedChatScopes(user) : "history-cleanup-only",
      );
      if (archive.db.kind === "postgres")
        return deliverChatJson(
          req,
          res,
          user,
          scope,
          { chats: chatsForScope },
          async () => ({
            chats: await chats.list(user.id, "history-cleanup-only"),
          }),
        );
      const currentUser = await auth.currentUser(req);
      if (!currentUser?.approved || currentUser.id !== user.id)
        return json(res, 403, { error: "Доступ к диалогам изменился" });
      const canShowTitles =
        aiAvailable && (await canDeliverAiData(req, scope, user.id));
      return json(res, 200, {
        chats: canShowTitles
          ? chatsForScope
          : aiAvailable
            ? await chats.list(user.id, "history-cleanup-only")
            : chatsForScope,
      });
    }
    if (path.startsWith("/api/ai/chats/")) {
      const stopRequested = path.endsWith("/stop");
      const followupRequested = path.endsWith("/followup");
      const id = path.slice("/api/ai/chats/".length).replace(/\/(?:stop|followup)$/, "");
      const user = (await auth.currentUser(req))!;
      if (!/^[a-f0-9-]{36}$/i.test(id))
        return json(res, 404, { error: "Диалог не найден" });
      if (followupRequested) {
        if (req.method !== "POST") return json(res, 405, { error: "Ожидается POST" });
        if (!isSameOriginRequest(req, publicOrigin)) return json(res, 403, { error: "Invalid origin" });
        try {
          const input = await readJson(req, 32 * 1024) as { requestId?: unknown; message?: unknown };
          if (!input || typeof input.requestId !== "string" || typeof input.message !== "string")
            return json(res, 400, { error: "Некорректное уточнение" });
          const result = await followups.enqueue(id, user.id, input.requestId, input.message.trim(),
            scope => canDeliverAiData(req, scope, user.id, true));
          return json(res, 202, result);
        } catch (error) {
          return json(res, error instanceof FollowupError ? error.status : error instanceof RangeError ? 413 : error instanceof SyntaxError ? 400 : 500,
            { error: error instanceof FollowupError ? error.message : "Не удалось сохранить уточнение" });
        }
      }
      if (stopRequested) {
        if (req.method !== "POST")
          return json(res, 405, { error: "Ожидается POST" });
        if (!isSameOriginRequest(req, publicOrigin))
          return json(res, 403, { error: "Invalid origin" });
        const chat = await chats.read(id, user.id);
        if (!chat) return json(res, 404, { error: "Диалог не найден" });
        await stopChat(id, user.id);
        return json(res, 200, { busy: !!(await chats.isBusy(id)) });
      }
      if (req.method === "GET") {
        const chat = await chats.read(id, user.id);
        if (!chat || !(await canReadChatScope(user, chat.accessScope)))
          return json(res, 404, { error: "Диалог не найден" });
        const versionValue = url.searchParams.get("version");
        const version = versionValue === null ? null : Number(versionValue);
        const beforeValue = url.searchParams.get("before");
        const before = beforeValue === null ? undefined : Number(beforeValue);
        if (
          (versionValue !== null &&
            (!/^(0|[1-9][0-9]*)$/.test(versionValue) ||
              !Number.isSafeInteger(version))) ||
          (beforeValue !== null &&
            (!/^[1-9][0-9]*$/.test(beforeValue) ||
              !Number.isSafeInteger(before))) ||
          (before !== undefined && version !== null)
        )
          return json(res, 400, { error: "Некорректный курсор диалога" });
        const sendChat = async () => {
          const busy = !!(await chats.isBusy(id));
          const head = await chats.head(id, user.id);
          if (!head) return json(res, 404, { error: "Диалог не найден" });
          const changed =
            version !== null && head.version > version
              ? await chats.changesAfter(id, user.id, version)
              : null;
          const history =
            version === null
              ? await chats.historyPage(id, user.id, before)
              : null;
          const messages =
            version !== null
              ? (changed?.messages ?? [])
              : (history?.messages ?? []);
          const latestMessageId = Math.max(
            head.lastMessageId,
            history?.latestMessageId ?? 0,
            ...messages.map((message) => message.id ?? 0),
          );
          const latestVersion = changed
            ? changed.lastVersion
            : history
              ? history.latestVersion
              : head.version;
          const nextBefore = history?.nextBefore ?? null;
          const hasMore = changed?.hasMore ?? history?.hasMore ?? false;
          await beforeChatDelivery?.();
          if (archive.db.kind === "postgres")
            return deliverChatJson(req, res, user, chat.accessScope, {
              chat: {
                id: chat.id,
                createdAt: chat.createdAt,
                updatedAt: chat.updatedAt,
                busy,
                lastMessageId: latestMessageId,
              },
              messages,
              latestMessageId,
              latestVersion,
              nextBefore,
              hasMore,
            });
          if (!(await canDeliverAiData(req, chat.accessScope)))
            return json(res, 403, { error: "Доступ к диалогу изменился" });
          return json(res, 200, {
            chat: {
              id: chat.id,
              createdAt: chat.createdAt,
              updatedAt: chat.updatedAt,
              busy,
              lastMessageId: latestMessageId,
            },
            messages,
            latestMessageId,
            latestVersion,
            nextBefore,
            hasMore,
          });
        };
        return version === null
          ? await withPreparation(
              req,
              res,
              budget,
              PREPARATION_BYTES.export,
              sendChat,
            )
          : await sendChat();
      }
      if (req.method === "DELETE") {
        if (!isSameOriginRequest(req, publicOrigin))
          return json(res, 403, { error: "Invalid origin" });
        const existing = await chats.read(id, user.id);
        if (!existing) return json(res, 404, { error: "Диалог не найден" });
        await stopChat(id, user.id);
        if (await chats.isBusy(id))
          return json(res, 409, {
            error: "Дождитесь завершения ответа перед удалением диалога",
          });
        const chat = await chats.delete(id, user.id);
        if (!chat) return json(res, 404, { error: "Диалог не найден" });
        await attachments
          .deleteChat(id)
          .catch(() =>
            console.warn(
              JSON.stringify({ event: "ai.attachment_cleanup_failed" }),
            ),
          );
        await generatedFiles
          .deleteChat(id)
          .catch(() =>
            console.warn(
              JSON.stringify({ event: "ai.generated_file_cleanup_failed" }),
            ),
          );
        const remoteId =
          chat.yandexConversationId || existing.yandexConversationId;
        if (
          remoteId &&
          !chat.providerCleanupRef &&
          !existing.providerCleanupRef
        ) {
          void responses
            .deleteConversation(await aiRuntimeConfig(aiSettings), remoteId)
            .catch((error) =>
              console.warn(
                JSON.stringify({
                  event: "ai.remote_conversation_delete_failed",
                  localConversationId: id,
                  status:
                    error instanceof YandexResponseError
                      ? error.status
                      : undefined,
                }),
              ),
            );
        }
        return json(res, 200, { deleted: true });
      }
      return json(res, 405, { error: "Ожидается GET или DELETE" });
    }

    if (req.method !== "POST")
      return json(res, 405, { error: "Ожидается POST" });
    if (!isSameOriginRequest(req, publicOrigin))
      return json(res, 403, { error: "Invalid origin" });
    if (!req.headers["content-type"]?.startsWith("application/json"))
      return json(res, 415, { error: "JSON required" });

    const input = preparationRequest(req, res, 30_000);
    const preparingController = new AbortController();
    let finishPreparing: () => void = () => {};
    preparing.set(
      preparingController,
      new Promise<void>((resolve) => {
        finishPreparing = resolve;
      }),
    );
    const inputSignal = AbortSignal.any([
      input.signal,
      preparingController.signal,
    ]);
    let preparationSlot: (() => void) | undefined;
    let pendingSlot: (() => void) | undefined;
    try {
      const admissionRuntime = await aiRuntimeConfig(
        aiSettings,
        aiProfileRole(aiUser),
      );
      if (!admissionRuntime.active)
        return json(res, 503, { error: "ИИ-исследователь сейчас недоступен" });
      preparationSlot = await budget.acquire(PREPARATION_BYTES.ai, inputSignal);
      inputSignal.throwIfAborted();
      let body: Record<string, unknown>;
      try {
        body = (await readJson(req, 14 * 1024 * 1024)) as Record<
          string,
          unknown
        >;
        if (!body || typeof body !== "object" || Array.isArray(body))
          throw new Error("Некорректный запрос");
        // Do not retain arbitrary JSON or huge view-context arrays in a pending turn.
        for (const key of Object.keys(body))
          if (
            ![
              "attachments",
              "message",
              "chatId",
              "selectedPersonId",
              "context",
            ].includes(key)
          )
            delete body[key];
        const rawContext =
          body.context &&
          typeof body.context === "object" &&
          !Array.isArray(body.context)
            ? (body.context as Record<string, unknown>)
            : {};
        body.context = Object.fromEntries(
          ["view", "openPersonId", "openPhotoId", "timeZone"]
            .filter(
              (key) =>
                typeof rawContext[key] === "string" &&
                (rawContext[key] as string).length <= 200,
            )
            .map((key) => [key, rawContext[key]]),
        );
        (body.context as Record<string, unknown>).personIds = Array.isArray(
          rawContext.personIds,
        )
          ? rawContext.personIds
              .filter((id) => typeof id === "string" && id.length <= 200)
              .slice(0, 2)
          : [];
        const treeView = researchTreeViewContext(rawContext.treeView);
        if (treeView) (body.context as Record<string, unknown>).treeView = treeView;
      } catch (error) {
        return json(res, error instanceof RangeError ? 413 : 400, {
          error:
            error instanceof Error
              ? error.message
              : "Некорректный JSON запроса",
        });
      }
      const user = await auth.currentUser(req);
      if (!user?.approved)
        return json(res, 403, { error: "Доступ к архиву отозван" });
      // A large attachment may arrive after the owner's tier was downgraded.
      if (!(await accountAiAccess(archive.db, user.id, auth.local)))
        return json(res, 403, {
          error: "ИИ-функции недоступны этому аккаунту",
        });
      const turnProfile = aiProfileRole(user);
      const runtime = await aiRuntimeConfig(aiSettings, turnProfile);
      if (!runtime.active)
        return json(res, 503, {
          error: runtime.configured
            ? "ИИ-исследователь отключён администратором"
            : "ИИ-исследователь не настроен: задайте API-ключ, Folder ID и модель",
        });
      const canPropose =
        runtime.capabilities.proposals && (await auth.canEdit(req));
      let preparedAttachments;
      try {
        preparedAttachments = await validateAttachments(
          body.attachments,
          runtime.capabilities,
          inputSignal,
        );
        delete body.attachments;
      } catch (error) {
        if (inputSignal.aborted) throw error;
        return json(res, 400, {
          error:
            error instanceof RangeError
              ? error.message
              : "Не удалось прочитать вложения",
        });
      }
      const selectedPersonId = body.selectedPersonId;
      if (
        selectedPersonId !== undefined &&
        (typeof selectedPersonId !== "string" ||
          !selectedPersonId ||
          selectedPersonId.length > 200)
      )
        return json(res, 400, { error: "Некорректный выбор человека" });
      const typedMessage =
        typeof body.message === "string" && body.message.trim()
          ? body.message.trim()
          : preparedAttachments.length
            ? "Изучи прикреплённые файлы."
            : "";
      if (
        typedMessage.length > 8000 ||
        (selectedPersonId && typedMessage) ||
        (!selectedPersonId && !typedMessage)
      )
        return json(res, 400, { error: "Некорректный текст запроса" });
      const requestedChatId =
        typeof body.chatId === "string" ? body.chatId : "";
      body.chatId = requestedChatId;
      if (requestedChatId.length > 200)
        return json(res, 400, { error: "Некорректный диалог" });
      if (selectedPersonId && !requestedChatId)
        return json(res, 400, { error: "Выберите диалог для уточнения" });
      const selectedVisible =
        !selectedPersonId ||
        !isScopedUser(user) ||
        (await visibleIds(user)).has(selectedPersonId);
      const selectedPerson =
        selectedPersonId && selectedVisible
          ? await archive.db
              .prepare(
                "SELECT json_extract(data,'$.surname') AS surname,json_extract(data,'$.name') AS name,json_extract(data,'$.patronymic') AS patronymic FROM people WHERE id=?",
                "SELECT data->>'surname' AS surname,data->>'name' AS name,data->>'patronymic' AS patronymic FROM people WHERE id=?",
              )
              .get(selectedPersonId)
          : null;
      if (selectedPersonId && !selectedPerson)
        return json(res, 404, { error: "Человек не найден" });
      const message = selectedPerson
        ? `Уточнение к предыдущему вопросу: речь о ${[selectedPerson.surname, selectedPerson.name, selectedPerson.patronymic].filter(Boolean).join(" ") || "Человек без имени"}. Продолжи ответ.`
        : typedMessage;
      body.message = message;
      // Reserve pending capacity before creating a chat or persisting any input.
      // The input lease still covers decoded bytes; the pending lease covers only
      // compact request metadata and references after those bytes are released.
      const pendingBytes =
        Buffer.byteLength(JSON.stringify(body)) +
        Buffer.byteLength(message) +
        Buffer.byteLength(
          JSON.stringify(
            preparedAttachments.map((file) => ({
              name: file.name,
              type: file.type,
              size: file.bytes.length,
            })),
          ),
        ) +
        preparedAttachments.length * 256 +
        4096;
      pendingSlot = await pendingBudget.acquire(pendingBytes, inputSignal);
      try {
        await usage.check(user.id, runtime.limits);
        if (runtime.userLimits)
          await usage.check(user.id, runtime.userLimits, "user");
      } catch (error) {
        if (error instanceof AiLimitError) {
          if (error.retryAfterSeconds)
            res.setHeader("Retry-After", String(error.retryAfterSeconds));
          return json(res, 429, { error: error.message });
        }
        throw error;
      }

      let chat;
      try {
        chat = requestedChatId
          ? await chats.read(requestedChatId, user.id)
          : await chats.create(user.id, await accessScope(user));
      } catch (error) {
        if (error instanceof AiChatLimitError)
          return json(res, 409, {
            code: "AI_CHAT_LIMIT",
            error: error.message,
          });
        throw error;
      }
      if (!chat || !(await canReadChatScope(user, chat.accessScope)))
        return json(res, 404, { error: "Диалог не найден" });
      if (closing)
        return json(res, 503, {
          error: "Сервер перезапускается. Повторите запрос.",
        });
      inputSignal.throwIfAborted();
      const lockToken = await chats.acquire(chat.id);
      if (!lockToken)
        return json(res, 409, {
          error: "Дождитесь завершения предыдущего ответа в этом диалоге",
        });
      let usageRun: Awaited<ReturnType<typeof usage.begin>>;
      let savedAttachments: ResearchAttachment[] = [];
      let appended = false;
      try {
        if (closing) throw new Error("Сервер перезапускается");
        if (!(await accountAiAccess(archive.db, user.id, auth.local))) {
          await chats.release(chat.id, lockToken);
          return json(res, 403, {
            error: "ИИ-функции недоступны этому аккаунту",
          });
        }
        const oldFiles =
          (await chats.attachmentInventory(chat.id, user.id)) || [];
        if (
          preparedAttachments.length &&
          oldFiles.length + preparedAttachments.length > 100
        ) {
          await chats.release(chat.id, lockToken);
          return json(res, 400, {
            error: "В библиотеке уже 100 файлов. Создайте новый диалог.",
          });
        }
        if (
          preparedAttachments.length &&
          oldFiles.reduce((size, file) => size + file.size, 0) +
            preparedAttachments.reduce(
              (size, file) => size + file.bytes.length,
              0,
            ) >
            100 * 1024 * 1024
        ) {
          await chats.release(chat.id, lockToken);
          return json(res, 400, {
            error: "В диалоге уже 100 МБ вложений. Создайте новый диалог.",
          });
        }
        try {
          inputSignal.throwIfAborted();
          savedAttachments = await attachments.save(
            chat.id,
            preparedAttachments,
          );
        } catch {
          await chats.release(chat.id, lockToken);
          return json(res, 503, {
            error:
              "Не удалось сохранить вложения. Попробуйте позже или обратитесь к администратору.",
          });
        }
        if (savedAttachments.length) await beforeAttachmentCommit?.();
        // File writes can outlive the tier check above. Admit the input message
        // only while the current access rows are locked; a failed admission
        // removes the staged attachments below.
        const accepted = await archive.db.transaction(async () => {
          inputSignal.throwIfAborted();
          if (
            !(await canDeliverAiData(
              req,
              chat.accessScope,
              user.id,
              true,
              turnProfile,
            ))
          )
            return null;
          const current = await auth.currentUser(req);
          if (!current || current.id !== user.id) return null;
          const currentScope = await accessScope(current);
          if (chat.accessScope !== currentScope) {
            // The former remote conversation may hold context from the old
            // profile. Clear it and rekey under this lease before admission;
            // the runner rebuilds bounded local history with current rules.
            if (
              !(await chats.setRemote(chat.id, null, lockToken)) ||
              !(await chats.updateScope(
                chat.id,
                user.id,
                chat.accessScope,
                currentScope,
                lockToken,
              ))
            )
              throw new Error("AI chat scope changed during admission");
          }
          const admitted = await usage.admit(
            user.id,
            runtime.model,
            runtime.limits,
            runtime.userLimits ?? undefined,
          );
          await chats.append(
            chat.id,
            "user",
            message,
            selectedPerson
              ? { hidden: true }
              : {
                  ...(savedAttachments.length
                    ? { attachments: savedAttachments }
                    : {}),
                },
          );
          return { admitted, currentScope };
        });
        if (!accepted) {
          await attachments.removeFiles(savedAttachments);
          savedAttachments = [];
          await chats.release(chat.id, lockToken);
          return json(res, 403, { error: "Доступ к ИИ отключён" });
        }
        appended = true;
        // From this committed point a tab change/disconnect only detaches SSE.
        input.dispose();
        preparedAttachments.length = 0;
        preparationSlot?.();
        preparationSlot = undefined;
        usageRun = accepted.admitted;
        chat.accessScope = accepted.currentScope;
      } catch (error) {
        if (!appended) await attachments.removeFiles(savedAttachments);
        await chats.release(chat.id, lockToken);
        if (error instanceof AiLimitError) {
          if (error.retryAfterSeconds)
            res.setHeader("Retry-After", String(error.retryAfterSeconds));
          return json(res, 429, { error: error.message });
        }
        throw error;
      }
      const metrics: ResearchMetrics = {
          providerCalls: 0,
          agentIterations: 0,
          compactionAvailable: null,
          toolCallCount: 0,
          cachedTokens: 0,
          responseId: "",
          inputTokens: 0,
          outputTokens: 0,
          models: new Map(),
        },
        controller = new AbortController();
      const assertTurnRunning = async (lockForCommit = false) => {
        const status = await chats.turnStatus(
          chat.id,
          lockToken,
          lockForCommit,
        );
        if (status === "lost") leaseLost = true;
        if (status !== "active") controller.abort();
        if (controller.signal.aborted)
          throw new DOMException("Ответ остановлен", "AbortError");
      };
      let renewing = false;
      let leaseLost = false;
      let accessRevoked = false;
      const lockRenewal = setInterval(() => {
        if (renewing) return;
        renewing = true;
        void accountAiAccess(archive.db, user.id, auth.local)
          .then((allowed) => {
            if (!allowed) {
              accessRevoked = true;
              controller.abort();
              return false;
            }
            return chats.renew(chat.id, lockToken);
          })
          .then((held) => {
            if (!held && !accessRevoked) {
              leaseLost = true;
              controller.abort();
            } else if (held && stream && !res.writableEnded && !res.destroyed) {
              res.write(": keep-alive\n\n");
            }
          })
          .catch(() => {
            leaseLost = true;
            controller.abort();
            console.warn(
              JSON.stringify({
                event: "ai.chat_lease_lost",
                localConversationId: chat.id,
              }),
            );
          })
          .finally(() => {
            renewing = false;
          });
      }, 20_000);
      lockRenewal.unref();
      let stopCheck: Promise<void> | undefined;
      const cancellationPoll = setInterval(() => {
        if (stopCheck || controller.signal.aborted) return;
        stopCheck = chats
          .turnStatus(chat.id, lockToken)
          .then((status) => {
            if (status === "lost") leaseLost = true;
            if (status !== "active") controller.abort();
          })
          .catch(() => {
            leaseLost = true;
            controller.abort();
          })
          .finally(() => {
            stopCheck = undefined;
          });
      }, 1000);
      cancellationPoll.unref();
      let finishRun: () => void = () => {};
      const done = new Promise<void>((resolve) => {
        finishRun = resolve;
      });
      activeRuns.set(chat.id, { controller, done });
      preparing.delete(preparingController);
      finishPreparing();
      if (closing) controller.abort();
      // The turn belongs to the saved chat, not to this browser connection.
      // Reload/disconnect detaches delivery; explicit stop/delete cancels work.

      if (stream) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        res.flushHeaders?.();
        sse(res, "chat", { chatId: chat.id });
        if (savedAttachments.length)
          sse(res, "attachments", { attachments: savedAttachments });
      }

      let releaseExecution: (() => void) | undefined;
      let confirmedProviderTokens = 0;
      let uncertainTokens = 0;
      let heldWindow = 0;
      try {
        if (
          stream &&
          queue.diagnostics().active >= queue.diagnostics().concurrency
        )
          sse(res, "status", { message: "Ожидаю свободное место для ответа…" });
        releaseExecution = await queue.acquire(controller.signal);
        pendingSlot?.();
        pendingSlot = undefined;
        await assertTurnRunning();
        if (!(await accountAiAccess(archive.db, user.id, auth.local))) {
          accessRevoked = true;
          throw new DOMException("Доступ к ИИ отключён", "AbortError");
        }
        const run = (nextMessage: string, additionalInput: string[] = []) => runResearch({
          body: { ...body, message: nextMessage },
          additionalInput,
          user,
          canPropose,
          runtime: { ...runtime, maxToolIterations: Math.max(1, runtime.maxToolIterations - metrics.agentIterations) },
          stream,
          metrics,
          beforeProviderCall: async () => {
            await assertTurnRunning();
            heldWindow = await usage.advance(usageRun.id, user.id, metrics.inputTokens, metrics.outputTokens,
              runtime.limits, runtime.userLimits ?? undefined, uncertainTokens);
          },
          onUnconfirmedProviderCall: (estimatedTokens) => {
            uncertainTokens += Math.max(0, heldWindow - estimatedTokens);
          },
          onProviderTokens: (tokens) => { confirmedProviderTokens += tokens; },
          // The browser does not consume deltas. Delivering them before the
          // final access check would leak an answer after a tier downgrade.
          onDelta: () => {},
          onStatus: (status) => {
            if (stream) sse(res, "status", { message: status });
          },
          signal: controller.signal,
          chatId: chat.id,
          turnToken: lockToken,
          takeFollowups: () => followups.take(chat.id, user.id, lockToken),
          assertAiAccess: async () => {
            await assertTurnRunning();
            if (
              await canDeliverAiData(
                req,
                chat.accessScope,
                user.id,
                false,
                turnProfile,
              )
            )
              return;
            accessRevoked = true;
            controller.abort();
            throw new DOMException("Доступ к ИИ отключён", "AbortError");
          },
          assertGeneratedFileInstall: async () => {
            await assertTurnRunning(true);
            if (
              await canDeliverAiData(
                req,
                chat.accessScope,
                user.id,
                true,
                turnProfile,
              )
            )
              return;
            accessRevoked = true;
            controller.abort();
            throw new DOMException("Доступ к ИИ отключён", "AbortError");
          },
          commitSuggestion: async (name, _actor, family, revision, args) =>
            archive.db.transaction(async () => {
              await assertTurnRunning(true);
              if (
                !(await canDeliverAiData(
                  req,
                  chat.accessScope,
                  user.id,
                  true,
                  turnProfile,
                ))
              ) {
                accessRevoked = true;
                controller.abort();
                throw new DOMException("AI profile changed", "AbortError");
              }
              const latest = await auth.currentUser(req);
              if (
                controller.signal.aborted ||
                !latest ||
                latest.id !== user.id ||
                !latest.approved ||
                !(await auth.canEdit(req))
              ) {
                accessRevoked = true;
                controller.abort();
                throw new DOMException(
                  "Доступ к предложению отозван",
                  "AbortError",
                );
              }
              if (archive.db.kind === "postgres") {
                const membership = await archive.db
                  .prepare(
                    "",
                    `SELECT role,approved
                FROM archive_memberships WHERE archive_id=? AND user_id=? FOR SHARE`,
                  )
                  .get(archive.db.archiveId || "", user.id);
                if (
                  !membership?.approved ||
                  String(membership.role) !== "relative"
                ) {
                  accessRevoked = true;
                  controller.abort();
                  throw new DOMException(
                    "Доступ к предложению отозван",
                    "AbortError",
                  );
                }
              }
              if (
                !(await accountAiAccess(archive.db, user.id, auth.local, true))
              ) {
                accessRevoked = true;
                controller.abort();
                throw new DOMException("Доступ к ИИ отозван", "AbortError");
              }
              if (controller.signal.aborted)
                throw new DOMException("Запрос остановлен", "AbortError");
              return suggestions.createFromTool(
                name,
                latest,
                family,
                revision,
                args,
              );
            }),
        });
        let result = await run(message);
        // Seal under the same chat-row lock as admission. A last-moment accepted
        // followup must be handled too, rather than silently falling past done.
        for (;;) {
          const pending = await followups.take(chat.id, user.id, lockToken, true);
          if (!pending.length) break;
          if (metrics.agentIterations >= runtime.maxToolIterations) {
            result = { answer: "Уточнение сохранено, но лимит шагов текущего ответа исчерпан. Продолжите новым запросом.", references: [], suggestionIds: [], uiActions: [], files: [] };
            continue;
          }
          result = await run(pending[0], pending.slice(1));
        }
        if (controller.signal.aborted)
          throw new DOMException("Запрос остановлен", "AbortError");
        const generatedFileMeta = generatedFiles.metadata(result.files);
        const answerSaved = await archive.db.transaction(async () => {
          await assertTurnRunning(true);
          if (
            !(await canDeliverAiData(
              req,
              chat.accessScope,
              user.id,
              true,
              turnProfile,
            ))
          )
            return false;
          await chats.append(chat.id, "assistant", result.answer, {
            references: result.references,
            suggestionIds: result.suggestionIds,
            files: result.files,
            generatedFileMeta,
          });
          const referencedIds = result.references
            .filter((item) => item.kind === "person")
            .map((item) => item.id);
          const candidates = [...new Set([...referencedIds, ...chat.sessionState.activePersonIds])];
          // Finalization owns the archive lock, but needs only person existence
          // and visibility, never the full graph with biographies and albums.
          const accessiblePeople = isScopedUser(user)
            ? await visibleIds(user)
            : new Set((candidates.length ? await archive.db.prepare(
                "SELECT id FROM people WHERE id IN (SELECT value FROM json_each(?))",
                "SELECT id FROM people WHERE id IN (SELECT value FROM jsonb_array_elements_text(?::jsonb))",
              ).all(JSON.stringify(candidates)) : []).map(row => String(row.id)));
          const currentPeople = referencedIds.filter((id) => accessiblePeople.has(id));
          // A new subject replaces the previous subject set. Accumulating every
          // person mentioned in a chat biases later pronouns toward stale people.
          const activeIds = [...new Set(currentPeople.length
            ? currentPeople : chat.sessionState.activePersonIds)]
            .filter((id) => accessiblePeople.has(id));
          await chats.setActivePeople(chat.id, activeIds);
          return true;
        });
        if (!answerSaved) {
          accessRevoked = true;
          controller.abort();
          throw new DOMException("Доступ к ИИ отключён", "AbortError");
        }
        const assertAnswerDelivery = async () => {
          await assertTurnRunning();
          const allowed = await canDeliverAiData(
            req,
            chat.accessScope,
            user.id,
            false,
            turnProfile,
          );
          controller.signal.throwIfAborted();
          if (allowed) return;
          accessRevoked = true;
          controller.abort();
          throw new DOMException("Доступ к ИИ отключён", "AbortError");
        };
        await beforeAnswerDelivery?.();
        await assertAnswerDelivery();
        await usage.finish(usageRun.id, usageRun.started, {
          status: "ok",
          uncertainTokens: uncertainTokens + Math.max(0, confirmedProviderTokens - metrics.inputTokens - metrics.outputTokens),
          providerCalls: metrics.providerCalls,
          inputTokens: metrics.inputTokens,
          outputTokens: metrics.outputTokens,
          cachedInputTokens: metrics.cachedTokens,
          models: modelUsage(metrics),
        });
        console.info(
          JSON.stringify({
            event: "ai.turn_completed",
            localConversationId: chat.id,
            providerCalls: metrics.providerCalls,
            agentIterations: metrics.agentIterations,
            toolCallCount: metrics.toolCallCount,
            inputTokens: metrics.inputTokens,
            outputTokens: metrics.outputTokens,
            cachedTokens: metrics.cachedTokens,
            compactionEnabled: runtime.compactionEnabled,
            compactionAvailable: metrics.compactionAvailable,
            compactThreshold: runtime.compactThresholdTokens,
            truncationMode: runtime.automaticTruncation ? "auto" : "disabled",
            latencyMs: Date.now() - usageRun.started,
          }),
        );

        // The last access decision and HTTP handoff share one short lock window.
        // A completed role revoke cannot slip between that decision and bytes.
        await archive.db.transaction(async () => {
          await assertTurnRunning(true);
          if (
            !(await canDeliverAiData(
              req,
              chat.accessScope,
              user.id,
              true,
              turnProfile,
            ))
          ) {
            accessRevoked = true;
            controller.abort();
            throw new DOMException("AI profile changed", "AbortError");
          }
          if (res.destroyed) return;
          const delivered = finished(res, { cleanup: true });
          const deadline = setTimeout(() => res.destroy(), 5_000);
          deadline.unref();
          try {
            if (stream) {
              sse(res, "done", {
                chatId: chat.id,
                answer: result.answer,
                references: result.references,
                suggestionIds: result.suggestionIds,
                uiActions: result.uiActions,
                files: result.files,
                generatedFileMeta,
              });
              res.end();
            } else json(res, 200, { ...result, chatId: chat.id, generatedFileMeta });
            await delivered;
          } catch (error) {
            res.destroy();
            await delivered.catch(() => {});
            throw error;
          } finally {
            clearTimeout(deadline);
          }
        });
        return true;
      } catch (error) {
        // A provider can fail immediately after a tier downgrade, before the
        // periodic lease check runs. Error handling is still part of this turn.
        const canReportError = async () => {
          try {
            return await canDeliverAiData(
              req,
              chat.accessScope,
              user.id,
              false,
              turnProfile,
            );
          } catch {
            return false;
          }
        };
        if (!(await canReportError())) {
          accessRevoked = true;
          controller.abort();
        }
        await chats.setRemote(chat.id, null, lockToken);
        const errorMessage = accessRevoked
          ? "Доступ к ИИ отключён. Ответ не сохранён."
          : leaseLost
            ? "Соединение с архивом прервано. Повторите запрос после восстановления связи."
            : controller.signal.aborted
              ? "Ответ остановлен"
              : error instanceof Error &&
                  (error.name === "TimeoutError" ||
                    /aborted due to timeout|timed out/i.test(error.message))
                ? "ИИ не ответил вовремя. Попробуйте повторить запрос."
                : error instanceof YandexResponseError
                  ? error.status === 401 || error.status === 403
                    ? "Yandex AI отклонил доступ. Администратору нужно проверить API-ключ и права на модель и диалоги в разделе Yandex AI."
                    : (error.status === 400 || error.status === 422) &&
                        savedAttachments.length
                      ? "Модель ИИ не приняла вложение. Для PDF нужна модель с поддержкой файлов; проверьте её в настройках ИИ или отправьте текст/изображение страницы. Файлы сохранены в диалоге."
                      : error.status === 429
                        ? "Yandex AI ограничил частоту запросов. Повторите немного позже."
                        : error.code === "provider_timeout"
                          ? "Yandex AI не завершил ответ вовремя. История диалога сохранена; запрос можно повторить."
                          : error.code === "incomplete_max_output_tokens"
                            ? "ИИ исчерпал лимит генерации и не завершил ответ. История сохранена; запрос можно повторить."
                            : error.code === "incomplete_content_filter"
                              ? "Yandex AI остановил ответ фильтром содержимого. Это не означает, что в архиве нет нужных данных. Попробуйте уточнить запрос."
                              : "Сервис ИИ не смог завершить ответ. История диалога сохранена; запрос можно повторить."
                  : error instanceof Error
                    ? error.message
                    : "Не удалось получить ответ ИИ";
        console.warn(
          JSON.stringify({
            event: "ai.turn_failed",
            localConversationId: chat.id,
            agentIterations: metrics.agentIterations,
            toolCallCount: metrics.toolCallCount,
            providerStatus:
              error instanceof YandexResponseError ? error.status : undefined,
            errorType: error instanceof Error ? error.name : "unknown",
            latencyMs: Date.now() - usageRun.started,
          }),
        );
        await usage.finish(usageRun.id, usageRun.started, {
          status: "error",
          uncertainTokens: uncertainTokens + Math.max(0, confirmedProviderTokens - metrics.inputTokens - metrics.outputTokens),
          providerCalls: metrics.providerCalls,
          inputTokens: metrics.inputTokens,
          outputTokens: metrics.outputTokens,
          cachedInputTokens: metrics.cachedTokens,
          models: modelUsage(metrics),
        });
        if (
          !accessRevoked &&
          !leaseLost &&
          !controller.signal.aborted &&
          (error instanceof YandexResponseError ||
            (error instanceof Error && error.name === "TimeoutError"))
        ) {
          // Keep a safe operational fact for the next turn, never upstream text.
          // The visible error is delivered separately through HTTP/SSE.
          const recorded = await archive.db.transaction(async () => {
            if (
              !(await canDeliverAiData(
                req,
                chat.accessScope,
                user.id,
                true,
                turnProfile,
              ))
            )
              return false;
            await chats.append(
              chat.id,
              "assistant",
              `Служебный статус предыдущего ответа: ${errorMessage}`,
              { hidden: true },
            );
            return true;
          });
          if (!recorded) accessRevoked = true;
        }
        if (!(await canReportError())) accessRevoked = true;
        const deliveredError = accessRevoked
          ? "Доступ к ИИ отключён. Ответ не сохранён."
          : errorMessage;
        if (res.destroyed) return true;
        if (stream) {
          sse(res, "error", { error: deliveredError });
          res.end();
          return true;
        }
        if (res.headersSent) {
          res.destroy();
          return true;
        }
        return json(
          res,
          accessRevoked
            ? 403
            : error instanceof AiLimitError
              ? 429
            : error instanceof WorkQueueBusyError
              ? 503
              : error instanceof RangeError
                ? 400
                : 502,
          {
            error: deliveredError,
          },
        );
      } finally {
        releaseExecution?.();
        clearInterval(lockRenewal);
        clearInterval(cancellationPoll);
        await stopCheck;
        try {
          await chats.release(chat.id, lockToken);
        } finally {
          if (activeRuns.get(chat.id)?.controller === controller)
            activeRuns.delete(chat.id);
          finishRun();
        }
      }
    } catch (error) {
      if (res.destroyed) return true;
      if (
        (error instanceof WorkQueueBusyError || inputSignal.aborted) &&
        !res.headersSent
      ) {
        res.setHeader("Retry-After", "2");
        return json(res, 503, {
          error:
            error instanceof WorkQueueBusyError
              ? error.message
              : "Подготовка запроса превысила ограничение времени. Повторите запрос.",
        });
      }
      throw error;
    } finally {
      preparationSlot?.();
      pendingSlot?.();
      preparing.delete(preparingController);
      finishPreparing();
      input.dispose();
    }
  };
  return Object.assign(handle, {
    async close() {
      closing = true;
      if (!executionQueue) queue.close();
      if (!preparation) budget.close();
      if (!pendingAdmission) pendingBudget.close();
      const inputPreparations = [...preparing.entries()];
      for (const [controller] of inputPreparations) controller.abort();
      await Promise.all(inputPreparations.map(([, done]) => done));
      clearInterval(attachmentFileCleanup);
      clearInterval(generatedFileCleanup);
      const runs = [...activeRuns.values()];
      for (const run of runs) run.controller.abort();
      await Promise.all(runs.map((run) => run.done));
      generatedFiles.close();
    },
  });
}
