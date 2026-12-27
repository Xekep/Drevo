import type { DocumentCatalogPage } from "../shared/document-catalog.ts";
import { storedBranchRootKey } from "./branch-root-ids.ts";
import { enforceUserStorageLimit } from "./storage-limits.ts";
import { httpByteRange } from "./http-byte-range.ts";
import {
  documentFileTypeFromMime,
  storedDocumentFileType,
} from "../shared/document-file.ts";
import {
  documentImageExtension,
  tiffDocumentPages,
  tiffDocumentRenderer,
} from "./document-images.ts";
import sharp from "sharp";
import { readPreparedFile } from "./prepared-file.ts";
import { pdfDocumentPages } from "./document-pdf.ts";
import {
  pdfDecodeCoordinator,
  PdfDecodeBusyError,
} from "./pdf-decode-coordinator.ts";
import { WorkQueueBusyError } from "./work-queue.ts";
import {
  preparationAdmission,
  preparationRequest,
  withPreparation,
  PREPARATION_BYTES,
  type PreparationAdmission,
} from "./preparation-admission.ts";
import { documentReferenceStore } from "./document-reference-store.ts";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, mkdirSync } from "node:fs";
import { open, rename, stat, statfs, unlink } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { createAuth } from "./auth.ts";
import type { openArchive } from "./database.ts";
import type { mediaStore } from "./media.ts";
import { fullName } from "../domain/index.ts";
import { CONNECTION_NAMES } from "../domain/mutations.ts";
import type {
  FamilyLink,
  FamilyUnion,
  Person,
  Source,
} from "../domain/types.ts";
import {
  parseDocumentEventLinks,
  parseDocumentPages,
} from "../shared/document-links.ts";
import { isScopedUser, projectFamilyForUser } from "../domain/tree-access.ts";
import {
  assertMemberPreviewDelivery,
  memberPreviewTarget,
} from "./member-preview-access.ts";
import { isSameOriginRequest } from "./same-origin.ts";
import {
  owns,
  branchRootKey,
  canAssessArchiveEvidence,
  canEditArchive,
} from "../domain/access.ts";
import {
  validAnnotationSelection,
  type AnnotationSelection,
  type DocumentAnnotation,
} from "../shared/document-annotations.ts";
import { auditStore } from "./audit.ts";
import {
  assertActiveAccountSession,
  AccountSessionBusy,
  AccountSessionExpired,
} from "./account-session-guard.ts";
import { sourceCatalogStore } from "./source-catalog-store.ts";
import { uploadQuota, UploadQuotaError } from "./upload-quota.ts";
import type { MediaUsageLedger } from "./media-usage-ledger.ts";
import { enforcePostgresMediaQuota } from "./postgres-media-quota.ts";
import {
  documentSearchText,
  parseDocumentDetails,
  type DocumentDetails,
} from "../shared/document-details.ts";
import {
  documentSearchQuery,
  documentSearchPeople,
  normalizeDocumentQuery,
} from "./document-search-query.ts";

async function readJsonBody(
  req: IncomingMessage,
  limit: number,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("Слишком большой запрос");
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

type Row = {
  id: string;
  title: string;
  document_type: string;
  document_date: string;
  place: string;
  description: string;
  provenance: string;
  file_name: string;
  file_size: number;
  created_at: string;
  uploaded_by: string;
  annotations: string;
  event_links: string;
  pages: string;
};

const deliveredDocumentFields = [
  "id",
  "title",
  "document_type",
  "document_date",
  "place",
  "description",
  "provenance",
  "file_name",
  "file_size",
  "created_at",
  "uploaded_by",
  "annotations",
  "event_links",
  "pages",
] as const satisfies readonly (keyof Row)[];

function rowDetails(row: Row): DocumentDetails {
  return {
    documentType: row.document_type,
    documentDate: row.document_date,
    place: row.place,
    description: row.description,
    provenance: row.provenance,
  };
}

type DocumentVersion = DocumentDetails & { title: string };

function parsedVersion(value: unknown): DocumentVersion | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const details = parseDocumentDetails(input);
  return title && title.length <= 160 && details ? { title, ...details } : null;
}

function personIdsInput(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 30 &&
    value.every((id) => typeof id === "string" && !!id && id.length <= 200) &&
    new Set(value).size === value.length
  );
}

const editableFields: Array<[keyof DocumentVersion, string]> = [
  ["title", "Название"],
  ["documentType", "Тип"],
  ["documentDate", "Дата или период"],
  ["place", "Место"],
  ["description", "Описание"],
  ["provenance", "Происхождение"],
];

type ReverseSource = {
  personId: string;
  personName: string;
  eventId?: string;
  eventTitle?: string;
  title: string;
  reference: string;
  page?: number;
  assertions: string[];
};

const unionNames: Record<FamilyUnion["type"], string> = {
  marriage: "Брак",
  civil_union: "Гражданский союз",
  partnership: "Партнёрство",
};

function reverseDocumentSources(
  documentId: string,
  people: Person[],
  unions: FamilyUnion[],
  links: FamilyLink[],
  parents: Array<{ from: string; to: string; sources: Source[] }> = [],
): ReverseSource[] {
  const names = new Map(people.map((person) => [person.id, fullName(person)]));
  const found = new Map<string, ReverseSource>();
  const add = (
    context: string,
    personId: string,
    personName: string,
    source: Source,
    assertion: string,
    event?: { id: string; title: string },
  ) => {
    if (source.documentId !== documentId) return;
    const key = JSON.stringify([
      context,
      source.catalogId,
      source.title,
      source.type,
      source.reference,
      source.url,
      source.note,
      source.documentPage,
      source.repository,
    ]);
    const existing = found.get(key);
    if (existing) {
      if (!existing.assertions.includes(assertion))
        existing.assertions.push(assertion);
      return;
    }
    found.set(key, {
      personId,
      personName,
      ...(event ? { eventId: event.id, eventTitle: event.title } : {}),
      title: source.title,
      reference: source.reference,
      ...(source.documentPage ? { page: source.documentPage } : {}),
      assertions: [assertion],
    });
  };
  for (const person of people) {
    const name = names.get(person.id)!;
    const cite = (
      source: Source,
      assertion: string,
      event?: { id: string; title: string },
    ) => add(`person:${person.id}`, person.id, name, source, assertion, event);
    for (const source of person.sources) cite(source, "Карточка");
    for (const [label, claim] of [
      ["Дата рождения", person.birthDateClaim],
      ["Дата смерти", person.deathDateClaim],
      ["Место рождения", person.birthPlaceClaim],
      ["Место смерти", person.deathPlaceClaim],
      ["Фамилия при рождении", person.maidenNameClaim],
      ["Занятие", person.occupationClaim],
    ] as const)
      for (const source of claim?.sources || []) cite(source, label);
    const alternativeNames = {
      birth: "Другая дата рождения",
      death: "Другая дата смерти",
      birthPlace: "Другое место рождения",
      deathPlace: "Другое место смерти",
      maidenName: "Другая фамилия при рождении",
      occupation: "Другое занятие",
    } as const;
    for (const alternative of person.factAlternatives || [])
      for (const source of alternative.sources)
        cite(
          source,
          `${alternativeNames[alternative.field]}: ${alternative.value}`,
        );
    for (const award of person.awards || [])
      for (const source of award.sources || [])
        cite(source, `Награда: ${award.name}`);
    for (const event of person.events || []) {
      const title = event.title?.trim() || event.type;
      const identity = { id: event.id, title };
      for (const source of event.sources || [])
        cite(source, `Событие: ${title}`, identity);
      for (const source of event.dateClaim?.sources || [])
        cite(source, `Дата события: ${title}`, identity);
      for (const source of event.placeClaim?.sources || [])
        cite(source, `Место события: ${title}`, identity);
      for (const alternative of event.alternatives || [])
        for (const source of alternative.sources)
          cite(
            source,
            `${alternative.field === "date" ? "Другая дата" : "Другое место"} события: ${alternative.value}`,
            identity,
          );
    }
  }
  for (const union of unions) {
    const [first, second] = union.participants;
    if (!names.has(first) || !names.has(second)) continue;
    const name = `${names.get(first)} · ${names.get(second)}`;
    const label = unionNames[union.type];
    const cite = (source: Source, assertion: string) =>
      add(`union:${union.id}`, first, name, source, assertion);
    for (const source of union.sources || []) cite(source, label);
    for (const [stage, sources] of [
      ["образование", union.formation?.sources],
      ["окончание", union.ending?.sources],
      ["развод", union.divorce?.sources],
      ["продолжение", union.ongoing?.sources],
    ] as const)
      for (const source of sources || []) cite(source, `${label} · ${stage}`);
  }
  for (const link of links) {
    if (!names.has(link.from) || !names.has(link.to)) continue;
    const name = `${names.get(link.from)} · ${names.get(link.to)}`;
    for (const source of link.sources || [])
      add(
        `link:${link.id}`,
        link.from,
        name,
        source,
        CONNECTION_NAMES[link.type],
      );
  }
  for (const parent of parents) {
    if (!names.has(parent.from) || !names.has(parent.to)) continue;
    const name = `${names.get(parent.from)} · ${names.get(parent.to)}`;
    for (const source of parent.sources)
      add(
        `parent:${parent.from}:${parent.to}`,
        parent.to,
        name,
        source,
        "Прямое родительство",
      );
  }
  return [...found.values()];
}

function listedDocument(
  row: Row,
  linkedIds: string[],
  people: Map<string, string>,
  canDelete: boolean,
  visiblePeople: Person[] = [],
  visibleUnions: FamilyUnion[] = [],
  visibleLinks: FamilyLink[] = [],
  visibleParents: Array<{ from: string; to: string; sources: Source[] }> = [],
) {
  const eventLinks = (
    parseDocumentEventLinks(JSON.parse(row.event_links || "[]")) || []
  )
    .filter(
      (link) =>
        linkedIds.includes(link.personId) &&
        visiblePeople.some(
          (person) =>
            person.id === link.personId &&
            person.events?.some((event) => event.id === link.eventId),
        ),
    )
    .map((link) => {
      const person = visiblePeople.find((item) => item.id === link.personId)!;
      const event = person.events!.find((item) => item.id === link.eventId)!;
      return {
        ...link,
        personName: fullName(person),
        eventTitle: event.title || event.type,
      };
    });
  const sources = reverseDocumentSources(
    row.id,
    visiblePeople,
    visibleUnions,
    visibleLinks,
    visibleParents,
  );
  return {
    id: row.id,
    title: row.title,
    documentType: row.document_type,
    documentDate: row.document_date,
    place: row.place,
    description: row.description,
    provenance: row.provenance,
    size: row.file_size,
    mimeType: storedDocumentFileType(row.file_name)?.mime || "application/pdf",
    createdAt: row.created_at,
    canDelete,
    url: `/api/documents/${row.id}/file`,
    people: linkedIds
      .filter((id) => people.has(id))
      .map((id) => ({ id, name: people.get(id)! })),
    eventLinks,
    pages: parseDocumentPages(JSON.parse(row.pages || "[]")) || [],
    sources,
  };
}

export function documentsHttp({
  archive,
  auth,
  media,
  uploadsDirectory,
  publicOrigin,
  beforeFileDelivery,
  beforeLockedFileDelivery,
  beforeStreamRemainder,
  pdfPages,
  beforeMetadataDelivery,
  beforeLockedMetadataDelivery,
  preparation,
  tiffRenderer,
  mediaUsage,
}: {
  archive: Awaited<ReturnType<typeof openArchive>>;
  auth: Awaited<ReturnType<typeof createAuth>>;
  media: ReturnType<typeof mediaStore>;
  uploadsDirectory: string;
  publicOrigin?: string;
  beforeFileDelivery?: () => Promise<void>;
  beforeLockedFileDelivery?: () => Promise<void>;
  beforeStreamRemainder?: () => Promise<void>;
  pdfPages?: ReturnType<typeof pdfDocumentPages>;
  beforeMetadataDelivery?: () => Promise<void>;
  beforeLockedMetadataDelivery?: () => Promise<void>;
  preparation?: PreparationAdmission;
  tiffRenderer?: ReturnType<typeof tiffDocumentRenderer>;
  mediaUsage?: MediaUsageLedger;
}) {
  mkdirSync(uploadsDirectory, { recursive: true });
  const db = archive.db;
  const quota = uploadQuota(db, { mediaUsage });
  const budget = preparation ?? preparationAdmission();
  const renderTiff = tiffRenderer ?? tiffDocumentRenderer(budget);
  const readTiffPages = pdfDocumentPages(
    join(uploadsDirectory, ".reader-cache"),
    async (path, signal) => {
      const release = await budget.acquire(PREPARATION_BYTES.image, signal);
      try {
        return await tiffDocumentPages(
          path,
          AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
        );
      } finally {
        release();
      }
    },
  );
  const ownPdfDecoder = pdfPages
    ? undefined
    : pdfDecodeCoordinator(undefined, 5000, budget);
  const readPdfPages =
    pdfPages ??
    pdfDocumentPages(
      join(uploadsDirectory, ".reader-cache"),
      ownPdfDecoder!.decode,
    );
  const audit = auditStore(db);
  const checkedWriteSession = async (
    actorId: string,
    session: Awaited<ReturnType<typeof auth.accountSession>>,
  ) => {
    if (db.kind !== "postgres" || auth.local) return;
    if (!session || session.accountId !== actorId)
      throw new AccountSessionExpired("Сессия завершена. Войдите снова");
    await assertActiveAccountSession(db, actorId, session.tokenHash);
  };
  const writeWithSession = async <T>(work: () => Promise<T>) => {
    try {
      return await db.transaction(work);
    } catch (error) {
      if (error instanceof AccountSessionExpired)
        return { status: 401 as const, error: error.message };
      if (error instanceof AccountSessionBusy)
        return { status: 409 as const, error: error.message };
      throw error;
    }
  };
  const json = (res: ServerResponse, status: number, value: unknown) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
    });
    res.end(JSON.stringify(value));
    return true;
  };
  const accessScope = (user: Awaited<ReturnType<typeof auth.currentUser>>) =>
    user?.approved
      ? JSON.stringify([user.id, user.role, user.treeAccess, user.personId, branchRootKey(user.branchRootIds)])
      : null;
  const visible = async (req: IncomingMessage, includePeople: boolean | "ids" = true) => {
    const user = await auth.currentUser(req);
    const scope = accessScope(user);
    const scoped = isScopedUser(user);
    const snapshot =
      scope && includePeople !== "ids" && (scoped || includePeople) ? await archive.read() : null;
    // File/range/304 delivery needs only access IDs. Read them and their revision
    // in one SQL snapshot; the final delivery guard still rechecks that revision.
    const minimal = scope && scoped && includePeople === "ids"
      ? await db.transaction(async () => ({
          revision: (await archive.meta()).revision,
          ids: [...await archive.visibleIds(user)],
        }), true)
      : null;
    const family = snapshot
      ? scoped
        ? projectFamilyForUser(snapshot.family, user)
        : snapshot.family
      : null;
    const people = family?.people || [];
    return {
      user,
      userId: user?.id,
      scope,
      scoped,
      revision: minimal?.revision ?? snapshot?.revision,
      people,
      unions: family?.unions || [],
      links: family?.links || [],
      parents:
        family?.people.flatMap((child) =>
          (child.parentClaims || [])
            .filter((claim) => child.parents.includes(claim.parentId))
            .map((claim) => ({
              from: claim.parentId,
              to: child.id,
              sources: claim.sources || [],
            })),
        ) || [],
      ids: minimal?.ids ?? people.map((person) => person.id),
    };
  };
  const accessStillCurrent = async (
    req: IncomingMessage,
    access: Awaited<ReturnType<typeof visible>>,
  ) =>
    !!access.scope && accessScope(await auth.currentUser(req)) === access.scope;
  const { linkedPersons, citedEntities, referencingPeople } =
    documentReferenceStore(db);
  const readerCitations = async (
    access: Awaited<ReturnType<typeof visible>>,
    documentIds: string[],
    linkedIds: string[],
  ) => {
    if (access.scoped)
      return {
        people: access.people,
        unions: access.unions,
        links: access.links,
        parents: access.parents,
      };
    const cited = await citedEntities(documentIds);
    const names = await linkedPersons([
      ...linkedIds,
      ...cited.unions.flatMap((union) => union.participants),
      ...cited.links.flatMap((link) => [link.from, link.to]),
      ...cited.parents.flatMap((parent) => [parent.from, parent.to]),
    ]);
    return {
      ...cited,
      people: [
        ...new Map(
          [...cited.people, ...names].map((person) => [person.id, person]),
        ).values(),
      ],
    };
  };
  const referencedByCatalog = (documentId: string) =>
    sourceCatalogStore(db).usesDocument(documentId);
  const canSee = (
    access: Awaited<ReturnType<typeof visible>>,
    row: Row,
    ids: string[],
  ) =>
    !!access.scope &&
    (!access.scoped ||
      ids.some((id) => access.ids.includes(id)) ||
      (!ids.length && row.uploaded_by === access.userId));
  const associations = async (ids: string[]) => {
    if (!ids.length) return new Map<string, string[]>();
    const rows = (await db
      .prepare(
        `SELECT document_id,person_id FROM document_people
       WHERE document_id IN (${ids.map(() => "?").join(",")})
       ORDER BY person_id`,
        `SELECT document_id,person_id FROM document_people
       WHERE document_id IN (${ids.map(() => "?").join(",")})
       ORDER BY person_id`,
      )
      .all(...ids)) as Array<{ document_id: string; person_id: string }>;
    const result = new Map<string, string[]>();
    for (const row of rows)
      result.set(row.document_id, [
        ...(result.get(row.document_id) || []),
        row.person_id,
      ]);
    return result;
  };
  const canDeliverFile = async (
    req: IncomingMessage,
    access: Awaited<ReturnType<typeof visible>>,
    row: Row,
  ) => {
    if (!(await accessStillCurrent(req, access))) return false;
    // Deleting a document removes its catalogue row before unlinking the
    // original. A request that started before deletion must not stream it.
    const current = (await db
      .prepare(
        "SELECT * FROM documents WHERE id=?",
        "SELECT * FROM documents WHERE id=?",
      )
      .get(row.id)) as Row | undefined;
    if (!current || current.file_name !== row.file_name) return false;
    if (!access.scoped) return true;
    // The graph and document associations can change separately while a file
    // or rendered TIFF page is being prepared. Check both before responding.
    if ((await archive.meta()).revision !== access.revision) return false;
    return canSee(
      access,
      current,
      (await associations([row.id])).get(row.id) || [],
    );
  };
  const deliverFile = async (
    req: IncomingMessage,
    res: ServerResponse,
    access: Awaited<ReturnType<typeof visible>>,
    row: Row,
    send: () => void,
  ) => {
    await beforeFileDelivery?.();
    if (db.kind !== "postgres" || !db.postgresTransaction) {
      if (!(await canDeliverFile(req, access, row))) return "denied";
      send();
      return "sent";
    }
    // Resolve an expired session before acquiring the archive lock: sessionFor
    // may delete it, while account deletion uses the opposite lock order.
    const session = auth.local ? null : await auth.accountSession(req);
    if (
      !auth.local &&
      (!session ||
        (!memberPreviewTarget(req) && session.accountId !== access.userId))
    )
      return "denied";
    const archiveId = db.archiveId;
    if (!archiveId) return "denied";
    try {
      return await db.postgresTransaction(async (client) => {
        let previewExpiresAt: number | null = null;
        await client.query("SELECT set_config('drevo.archive_id',$1,true)", [
          archiveId,
        ]);
        // Concurrent downloads can share this row. Archive writes take it
        // FOR UPDATE before graph, membership and document changes.
        const archiveRow = await client.query(
          "SELECT revision FROM archives WHERE id=$1 FOR SHARE NOWAIT",
          [archiveId],
        );
        if (!archiveRow.rowCount) return "denied";
        if (memberPreviewTarget(req)) {
          if (!access.user || !session) return "denied";
          previewExpiresAt = await assertMemberPreviewDelivery(
            client,
            archiveId,
            session,
            access.user,
          );
          if (!previewExpiresAt) return "denied";
        }
        if (!auth.local && !memberPreviewTarget(req)) {
          await client.query("SELECT set_config('drevo.account_id',$1,true)", [
            session!.accountId,
          ]);
          // Account deletion locks the session before the archive. Never wait
          // for that reverse order while holding the archive row.
          const activeSession = await client.query(
            `SELECT expires_at FROM account_sessions WHERE token_hash=$1 AND user_id=$2
             FOR SHARE NOWAIT`,
            [session!.tokenHash, session!.accountId],
          );
          if (
            !activeSession.rowCount ||
            Number(activeSession.rows[0].expires_at) <= Date.now()
          )
            return "denied";
          const membership = await client.query(
            `SELECT role,approved,tree_access,person_id,branch_root_ids FROM archive_memberships
             WHERE archive_id=$1 AND user_id=$2
             FOR SHARE NOWAIT`,
            [archiveId, session!.accountId],
          );
          const member = membership.rows[0];
          if (
            member?.approved !== true ||
            JSON.stringify([
              session!.accountId,
              member.role,
              member.tree_access || "all",
              member.person_id,
              storedBranchRootKey(member.branch_root_ids),
            ]) !== access.scope
          )
            return "denied";
        }
        const document = await client.query(
          `SELECT file_name,uploaded_by FROM documents WHERE id=$1 FOR SHARE NOWAIT`,
          [row.id],
        );
        const current = document.rows[0];
        if (!current || current.file_name !== row.file_name) return "denied";
        if (access.scoped) {
          if (Number(archiveRow.rows[0].revision) !== access.revision)
            return "denied";
          const links = await client.query(
            `SELECT person_id FROM document_people WHERE document_id=$1 FOR SHARE NOWAIT`,
            [row.id],
          );
          const linkedIds = links.rows.map((link) => String(link.person_id));
          if (
            !linkedIds.some((id) => access.ids.includes(id)) &&
            (linkedIds.length || current.uploaded_by !== access.userId)
          )
            return "denied";
        }
        await beforeLockedFileDelivery?.();
        if (res.destroyed) return "sent";
        if (previewExpiresAt && Date.now() >= previewExpiresAt) return "denied";
        // Hand the first bytes to HTTP synchronously while authorization is
        // held. The rest of a large file may stream after commit, without
        // keeping archive writes blocked by a slow reader.
        send();
        return "sent";
      });
    } catch (error) {
      if ((error as { code?: string }).code === "55P03") return "busy";
      throw error;
    }
  };
  const deliverMetadata = async (
    req: IncomingMessage,
    res: ServerResponse,
    access: Awaited<ReturnType<typeof visible>>,
    rows: Row[],
    links: Map<string, string[]>,
    value: unknown,
    countCheck?: { where: string; args: string[]; total: number },
    status = 200,
  ) => {
    // Build the entire bounded page before locking. res.end only hands the
    // bytes to HTTP; a slow socket does not retain a PostgreSQL connection.
    const body = JSON.stringify(value);
    await beforeMetadataDelivery?.();
    const send = () => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "private, no-store",
      });
      res.end(body);
    };
    if (db.kind !== "postgres" || !db.postgresTransaction) {
      if (!(await accessStillCurrent(req, access))) return "denied";
      if (res.destroyed) return "sent";
      send();
      return "sent";
    }
    // Do not call the pooled auth/store helpers inside postgresTransaction.
    const session = auth.local ? null : await auth.accountSession(req);
    if (
      !auth.local &&
      (!session ||
        (!memberPreviewTarget(req) && session.accountId !== access.userId))
    )
      return "denied";
    const archiveId = db.archiveId;
    if (!archiveId) return "denied";
    try {
      return await db.postgresTransaction(async (client) => {
        let previewExpiresAt: number | null = null;
        await client.query("SELECT set_config('drevo.archive_id',$1,true)", [
          archiveId,
        ]);
        // Only a scoped reader relies on a projected graph snapshot. Ordinary
        // document readers need the membership and selected document rows, not
        // the archive-wide write lock used by unrelated family edits.
        const archiveRow = access.scoped
          ? await client.query(
              "SELECT revision FROM archives WHERE id=$1 FOR SHARE NOWAIT",
              [archiveId],
            )
          : null;
        if (access.scoped && !archiveRow?.rowCount) return "denied";
        if (memberPreviewTarget(req)) {
          if (!access.user || !session) return "denied";
          previewExpiresAt = await assertMemberPreviewDelivery(
            client,
            archiveId,
            session,
            access.user,
          );
          if (!previewExpiresAt) return "denied";
        }
        if (!auth.local && !memberPreviewTarget(req)) {
          await client.query("SELECT set_config('drevo.account_id',$1,true)", [
            session!.accountId,
          ]);
          // Account deletion can lock session before archive; never wait on it.
          const activeSession = await client.query(
            `SELECT expires_at FROM account_sessions WHERE token_hash=$1 AND user_id=$2
             FOR SHARE NOWAIT`,
            [session!.tokenHash, session!.accountId],
          );
          if (
            !activeSession.rowCount ||
            Number(activeSession.rows[0].expires_at) <= Date.now()
          )
            return "denied";
          const membership = await client.query(
            `SELECT role,approved,tree_access,person_id,branch_root_ids FROM archive_memberships
             WHERE archive_id=$1 AND user_id=$2 FOR SHARE NOWAIT`,
            [archiveId, session!.accountId],
          );
          const member = membership.rows[0];
          if (
            member?.approved !== true ||
            JSON.stringify([
              session!.accountId,
              member.role,
              member.tree_access || "all",
              member.person_id,
              storedBranchRootKey(member.branch_root_ids),
            ]) !== access.scope
          )
            return "denied";
        }
        if (
          access.scoped &&
          Number(archiveRow!.rows[0].revision) !== access.revision
        )
          return "denied";
        if (access.scoped && countCheck) {
          let index = 0;
          const where = countCheck.where.replace(/\?/g, () => `$${++index}`);
          const counted = await client.query(
            `SELECT count(*) AS count FROM documents d${where}`,
            countCheck.args,
          );
          if (Number(counted.rows[0]?.count) !== countCheck.total)
            return "denied";
        }
        if (rows.length) {
          const documents = await client.query(
            `SELECT * FROM documents
             WHERE id=ANY($1::text[]) FOR SHARE NOWAIT`,
            [rows.map((row) => row.id)],
          );
          const current = new Map(
            (documents.rows as Row[]).map((row) => [row.id, row]),
          );
          if (
            rows.some((row) => {
              const found = current.get(row.id);
              return (
                !found ||
                deliveredDocumentFields.some(
                  (field) => found[field] !== row[field],
                )
              );
            })
          )
            return "denied";
          if (access.scoped) {
            const associations = await client.query(
              `SELECT document_id,person_id FROM document_people
               WHERE document_id=ANY($1::text[]) ORDER BY document_id,person_id FOR SHARE NOWAIT`,
              [rows.map((row) => row.id)],
            );
            const currentLinks = new Map<string, string[]>();
            for (const link of associations.rows) {
              const id = String(link.document_id);
              currentLinks.set(id, [
                ...(currentLinks.get(id) || []),
                String(link.person_id),
              ]);
            }
            if (
              rows.some(
                (row) =>
                  JSON.stringify(currentLinks.get(row.id) || []) !==
                    JSON.stringify(links.get(row.id) || []) ||
                  !canSee(access, row, currentLinks.get(row.id) || []),
              )
            )
              return "denied";
          }
        }
        await beforeLockedMetadataDelivery?.();
        if (res.destroyed) return "sent";
        if (previewExpiresAt && Date.now() >= previewExpiresAt) return "denied";
        send();
        return "sent";
      });
    } catch (error) {
      if ((error as { code?: string }).code === "55P03") return "busy";
      throw error;
    }
  };
  const deliverCommittedDocument = async (
    req: IncomingMessage,
    res: ServerResponse,
    access: Awaited<ReturnType<typeof visible>>,
    row: Row,
    personIds: string[],
    value: unknown,
    status = 200,
  ) => {
    try {
      const delivery = await deliverMetadata(
        req,
        res,
        access,
        [row],
        new Map([[row.id, personIds]]),
        value,
        undefined,
        status,
      );
      if (delivery === "sent") return true;
    } catch (error) {
      console.error(
        "Не удалось проверить доступ к сохранённому документу",
        error,
      );
    }
    // The write already committed. Never imply a rollback or invite a retry,
    // but withhold its private document body after a completed access change.
    if (res.destroyed || res.headersSent) return true;
    return json(res, status, { committed: true, accessChanged: true });
  };

  const handle = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<boolean> => {
    const list = url.pathname === "/api/documents";
    const file = /^\/api\/documents\/([a-f0-9-]{36})\/file$/.exec(url.pathname);
    const item = /^\/api\/documents\/([a-f0-9-]{36})$/.exec(url.pathname);
    const annotations =
      /^\/api\/documents\/([a-f0-9-]{36})\/annotations(?:\/([a-f0-9-]{36}))?$/.exec(
        url.pathname,
      );
    if (!list && !file && !item && !annotations) return false;
    if (!(await auth.canRead(req)))
      return json(res, 401, { error: "Войдите, чтобы открыть документы" });

    if (list && req.method === "GET") {
      const offset = Number(url.searchParams.get("offset") || 0),
        limit = Number(url.searchParams.get("limit") || 30),
        personId = url.searchParams.get("personId"),
        query = normalizeDocumentQuery(url.searchParams.get("q") || "");
      if (
        !Number.isInteger(offset) ||
        offset < 0 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        (personId !== null && (!personId || personId.length > 200)) ||
        query.length > 100
      )
        return json(res, 400, { error: "Некорректная страница" });
      const access = await visible(req, false);
      if (!access.scope)
        return json(res, 403, { error: "Доступ к документам изменился" });
      if (personId !== null && access.scoped && !access.ids.includes(personId))
        return json(res, 200, { total: 0, items: [] });
      const conditions: string[] = [];
      const args: string[] = [];
      if (personId !== null) {
        conditions.push(
          "EXISTS (SELECT 1 FROM document_people dp WHERE dp.document_id=d.id AND dp.person_id=?)",
        );
        args.push(personId);
      }
      if (access.scoped) {
        conditions.push(
          db.kind === "postgres"
            ? "(EXISTS (SELECT 1 FROM document_people dp WHERE dp.document_id=d.id AND dp.person_id IN (SELECT value FROM jsonb_array_elements_text(?::jsonb))) OR (d.uploaded_by=? AND NOT EXISTS (SELECT 1 FROM document_people dp WHERE dp.document_id=d.id)))"
            : "(EXISTS (SELECT 1 FROM document_people dp WHERE dp.document_id=d.id AND dp.person_id IN (SELECT value FROM json_each(?))) OR (d.uploaded_by=? AND NOT EXISTS (SELECT 1 FROM document_people dp WHERE dp.document_id=d.id)))",
        );
        args.push(JSON.stringify(access.ids), access.userId || "");
      }
      const requestedVersion = url.searchParams.get("version");
      // Count, relevance and rows must all describe the same database snapshot.
      const page = await db.transaction(async () => {
        const search = query
          ? documentSearchQuery(
              query,
              access.scoped ? access.people : await documentSearchPeople(db),
              db.kind,
            )
          : null;
        if (search) {
          conditions.push(search.condition);
          args.push(...search.args);
        }
        const where = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
        const order = `${search ? `${search.order},` : ""}d.created_at DESC,d.id DESC`;
        const orderArgs = search?.orderArgs || [];
        // Include the actual order, not just the count: a delete and an insert
        // can cancel each other out, and a title edit can change relevance.
        const summary = await db.prepare(
          `SELECT count(*) AS count,
            group_concat(json_array(d.id,d.title),'' ORDER BY ${order}) AS stamp
            FROM documents d${where}`,
          `SELECT count(*) AS count,
            md5(string_agg(md5(json_build_array(d.id,d.title)::text),'' ORDER BY ${order})) AS stamp
            FROM documents d${where}`,
        ).get(...orderArgs, ...args);
        const total = Number(summary!.count);
        const version = createHash("sha256")
          .update(JSON.stringify([db.archiveId, access.scope, personId, query, total]))
          .update(String(summary!.stamp ?? ""))
          .digest("hex");
        if (requestedVersion && requestedVersion !== version) return null;
        const sql = `SELECT d.* FROM documents d${where} ORDER BY ${order} LIMIT ? OFFSET ?`;
        const rows = (await db.prepare(sql, sql)
          .all(...args, ...orderArgs, limit, offset)) as Row[];
        return { rows, total, version, where };
      }, true);
      if (!page)
        return json(res, 409, {
          code: "DOCUMENT_LIST_CHANGED",
          error: "Список документов изменился. Обновите результаты.",
        });
      const { rows, total, version, where } = page;
      const links = await associations(rows.map((row) => row.id));
      const citations = await readerCitations(
        access,
        rows.map((row) => row.id),
        [...links.values()].flat(),
      );
      const related = citations.people;
      const people = new Map(
        related.map((person) => [person.id, fullName(person)]),
      );
      const actor = await auth.currentUser(req),
        mayEdit = await auth.canEdit(req);
      if (!(await accessStillCurrent(req, access)))
        return json(res, 403, { error: "Доступ к документам изменился" });
      const value = {
        total,
        version,
        items: rows.map((row) =>
          listedDocument(
            row,
            links.get(row.id) || [],
            people,
            mayEdit && owns(actor, { createdBy: row.uploaded_by }),
            related,
            citations.unions,
            citations.links,
            citations.parents,
          ),
        ),
      } satisfies DocumentCatalogPage<ReturnType<typeof listedDocument>>;
      const result = await deliverMetadata(
        req,
        res,
        access,
        rows,
        links,
        value,
        { where, args, total },
      );
      if (result === "denied")
        return json(res, 403, { error: "Доступ к документам изменился" });
      if (result === "busy")
        return json(res, 409, { error: "Доступ к документам временно занят" });
      return true;
    }

    if (item && req.method === "GET") {
      const row = (await db
        .prepare(
          "SELECT * FROM documents WHERE id=?",
          "SELECT * FROM documents WHERE id=?",
        )
        .get(item[1])) as Row | undefined;
      if (!row) return json(res, 404, { error: "Документ не найден" });
      const access = await visible(req, false);
      const linkedIds = (await associations([row.id])).get(row.id) || [];
      if (!canSee(access, row, linkedIds))
        return json(res, 404, { error: "Документ не найден" });
      const citations = await readerCitations(access, [row.id], linkedIds);
      const related = citations.people;
      const people = new Map(
        related.map((person) => [person.id, fullName(person)]),
      );
      const actor = await auth.currentUser(req);
      const mayEdit = await auth.canEdit(req);
      if (!(await accessStillCurrent(req, access)))
        return json(res, 404, { error: "Документ не найден" });
      const value = listedDocument(
        row,
        linkedIds,
        people,
        mayEdit && owns(actor, { createdBy: row.uploaded_by }),
        related,
        citations.unions,
        citations.links,
        citations.parents,
      );
      const result = await deliverMetadata(
        req,
        res,
        access,
        [row],
        new Map([[row.id, linkedIds]]),
        value,
      );
      if (result === "denied")
        return json(res, 404, { error: "Документ не найден" });
      if (result === "busy")
        return json(res, 409, { error: "Доступ к документу временно занят" });
      return true;
    }

    if (item && req.method === "PATCH") {
      if (!isSameOriginRequest(req, publicOrigin))
        return json(res, 403, { error: "Недопустимый источник запроса" });
      if (!(await auth.canEdit(req)))
        return json(res, 403, { error: "Нет прав на изменение документа" });
      if (
        req.headers["content-type"]?.split(";")[0].trim() !== "application/json"
      )
        return json(res, 415, { error: "Ожидается JSON" });
      let body: unknown;
      try {
        body = await readJsonBody(req, 32_768);
      } catch {
        return json(res, 400, { error: "Некорректные сведения о документе" });
      }
      const input =
        body && typeof body === "object"
          ? (body as Record<string, unknown>)
          : {};
      const expected = parsedVersion(input.expected);
      const requestedNext = parsedVersion(input.next);
      const links = input.people as
        { expected?: unknown; next?: unknown } | undefined;
      const eventInput = input.eventLinks as
        { expected?: unknown; next?: unknown } | undefined;
      const pageInput = input.pages as
        { expected?: unknown; next?: unknown } | undefined;
      const expectedEvents =
        eventInput && parseDocumentEventLinks(eventInput.expected);
      const requestedEvents =
        eventInput && parseDocumentEventLinks(eventInput.next);
      const expectedPages = pageInput && parseDocumentPages(pageInput.expected);
      const requestedPages = pageInput && parseDocumentPages(pageInput.next);
      if (
        (input.expected !== undefined || input.next !== undefined) &&
        (!expected || !requestedNext)
      )
        return json(res, 400, {
          error: "Проверьте название и сведения о документе",
        });
      if (
        (!expected && !links && !eventInput && !pageInput) ||
        (links &&
          (!personIdsInput(links.expected) || !personIdsInput(links.next))) ||
        (eventInput && (!expectedEvents || !requestedEvents)) ||
        (pageInput && (!expectedPages || !requestedPages))
      )
        return json(res, 400, { error: "Некорректные привязки документа" });
      const issuingSession =
        db.kind === "postgres" && !auth.local
          ? await auth.accountSession(req)
          : null;
      const result = await writeWithSession(async () => {
        const actor = await auth.currentUser(req);
        if (!actor?.approved || !(await auth.canEdit(req)))
          return {
            status: 403 as const,
            error: "Нет прав на изменение документа",
          };
        await checkedWriteSession(actor.id, issuingSession);
        const row = (await db
          .prepare(
            "SELECT * FROM documents WHERE id=?",
            "SELECT * FROM documents WHERE id=?",
          )
          .get(item[1])) as Row | undefined;
        if (!row) return { status: 404 as const, error: "Документ не найден" };
        const access = await visible(req);
        const personIds = (await associations([row.id])).get(row.id) || [];
        if (!canSee(access, row, personIds))
          return { status: 404 as const, error: "Документ не найден" };
        if (!owns(actor, { createdBy: row.uploaded_by }))
          return {
            status: 403 as const,
            error: "Изменить документ может его автор или администратор",
          };
        const previous: DocumentVersion = {
          title: row.title,
          ...rowDetails(row),
        };
        const next = requestedNext || previous;
        if (
          expected &&
          editableFields.some(([field]) => previous[field] !== expected[field])
        )
          return {
            status: 409 as const,
            error: "Документ изменился. Откройте его заново",
          };
        const visibleIds = personIds.filter((id) => access.ids.includes(id));
        let nextIds = personIds;
        if (links) {
          const expectedIds = links.expected as string[],
            requestedIds = links.next as string[];
          if (
            [...expectedIds, ...requestedIds].some(
              (id) => !access.ids.includes(id),
            )
          )
            return {
              status: 403 as const,
              error: "Нет доступа к выбранному человеку",
            };
          if (
            JSON.stringify([...expectedIds].sort()) !==
            JSON.stringify([...visibleIds].sort())
          )
            return {
              status: 409 as const,
              error: "Привязки изменились. Откройте документ заново",
            };
          // A scoped editor cannot remove or learn about links to hidden people.
          nextIds = [
            ...personIds.filter((id) => !access.ids.includes(id)),
            ...requestedIds,
          ];
          if (nextIds.length > 30)
            return {
              status: 400 as const,
              error: "Документ можно связать не более чем с 30 людьми",
            };
        }
        const linksChanged =
          JSON.stringify([...personIds].sort()) !==
          JSON.stringify([...nextIds].sort());
        const previousEvents =
          parseDocumentEventLinks(JSON.parse(row.event_links || "[]")) || [];
        const validEvents = previousEvents.filter(
          (link) =>
            !access.ids.includes(link.personId) ||
            access.people.some(
              (person) =>
                person.id === link.personId &&
                person.events?.some((event) => event.id === link.eventId),
            ),
        );
        const visibleEvents = validEvents.filter((link) =>
          access.ids.includes(link.personId),
        );
        if (
          expectedEvents &&
          JSON.stringify(expectedEvents) !== JSON.stringify(visibleEvents)
        )
          return {
            status: 409 as const,
            error: "Связи с событиями изменились. Откройте документ заново",
          };
        const nextEvents = requestedEvents
          ? [
              ...validEvents.filter(
                (link) => !access.ids.includes(link.personId),
              ),
              ...requestedEvents,
            ]
          : validEvents;
        if (
          nextEvents.length > 100 ||
          nextEvents.some((link) => !nextIds.includes(link.personId)) ||
          (requestedEvents || []).some(
            (link) =>
              !access.people.some(
                (person) =>
                  person.id === link.personId &&
                  person.events?.some((event) => event.id === link.eventId),
              ),
          )
        )
          return {
            status: 400 as const,
            error: "Свяжите событие с видимым человеком документа",
          };
        const previousPages =
          parseDocumentPages(JSON.parse(row.pages || "[]")) || [];
        if (
          expectedPages &&
          JSON.stringify(expectedPages) !== JSON.stringify(previousPages)
        )
          return {
            status: 409 as const,
            error: "Страницы изменились. Откройте документ заново",
          };
        const nextPages = requestedPages || previousPages;
        const eventsChanged =
          JSON.stringify(previousEvents) !== JSON.stringify(nextEvents);
        const pagesChanged =
          JSON.stringify(previousPages) !== JSON.stringify(nextPages);
        if (
          !linksChanged &&
          !eventsChanged &&
          !pagesChanged &&
          editableFields.every(([field]) => previous[field] === next[field])
        ) {
          await checkedWriteSession(actor.id, issuingSession);
          return {
            status: 200 as const,
            access,
            row,
            personIds,
            item: listedDocument(
              row,
              personIds,
              new Map(
                access.people.map((person) => [person.id, fullName(person)]),
              ),
              true,
              access.people,
            ),
          };
        }
        if (linksChanged) {
          const citedBy = await referencingPeople(row.id);
          if (
            citedBy.some(
              (id) => personIds.includes(id) && !nextIds.includes(id),
            )
          )
            return {
              status: 409 as const,
              error:
                "Сначала уберите ссылку на документ из связанных фактов и источников.",
            };
          await db
            .prepare(
              "DELETE FROM document_people WHERE document_id=?",
              "DELETE FROM document_people WHERE document_id=?",
            )
            .run(row.id);
          const insert = db.prepare(
            "INSERT INTO document_people(document_id,person_id) VALUES(?,?)",
            "INSERT INTO document_people(document_id,person_id) VALUES(?,?)",
          );
          for (const id of nextIds) await insert.run(row.id, id);
        }
        await db
          .prepare(
            "UPDATE documents SET title=?,title_search=?,document_type=?,document_date=?,place=?,description=?,provenance=?,event_links=?,pages=? WHERE id=?",
            "UPDATE documents SET title=?,title_search=?,document_type=?,document_date=?,place=?,description=?,provenance=?,event_links=?,pages=? WHERE id=?",
          )
          .run(
            next.title,
            documentSearchText(next.title, next),
            next.documentType,
            next.documentDate,
            next.place,
            next.description,
            next.provenance,
            JSON.stringify(nextEvents),
            JSON.stringify(nextPages),
            row.id,
          );
        await audit.record(
          {
            action: "Изменён документ",
            entity: "document",
            entityId: row.id,
            label: next.title,
            personIds: [...new Set([...personIds, ...nextIds])],
            details: [
              ...editableFields
                .filter(([field]) => previous[field] !== next[field])
                .map(([field, label]) => ({
                  field: label,
                  before: previous[field],
                  after: next[field],
                })),
              ...(linksChanged
                ? [
                    {
                      field: "Привязки к людям",
                      before: visibleIds
                        .map((id) =>
                          fullName(access.people.find((p) => p.id === id)!),
                        )
                        .join(", "),
                      after: nextIds
                        .filter((id) => access.ids.includes(id))
                        .map((id) =>
                          fullName(access.people.find((p) => p.id === id)!),
                        )
                        .join(", "),
                    },
                  ]
                : []),
              ...(eventsChanged
                ? [
                    {
                      field: "Связи с событиями",
                      before: String(visibleEvents.length),
                      after: String(
                        nextEvents.filter((link) =>
                          access.ids.includes(link.personId),
                        ).length,
                      ),
                    },
                  ]
                : []),
              ...(pagesChanged
                ? [
                    {
                      field: "Описания страниц",
                      before: String(previousPages.length),
                      after: String(nextPages.length),
                    },
                  ]
                : []),
            ],
          },
          actor,
        );
        const updated = {
          ...row,
          title: next.title,
          document_type: next.documentType,
          document_date: next.documentDate,
          place: next.place,
          description: next.description,
          provenance: next.provenance,
          event_links: JSON.stringify(nextEvents),
          pages: JSON.stringify(nextPages),
        };
        await checkedWriteSession(actor.id, issuingSession);
        return {
          status: 200 as const,
          access,
          row: updated,
          personIds: nextIds,
          item: listedDocument(
            updated,
            nextIds,
            new Map(
              access.people.map((person) => [person.id, fullName(person)]),
            ),
            true,
            access.people,
          ),
        };
      });
      return "error" in result
        ? json(res, result.status, { error: result.error })
        : deliverCommittedDocument(
            req,
            res,
            result.access,
            result.row,
            result.personIds,
            result.item,
          );
    }

    if (annotations) {
      const row = (await db
        .prepare(
          "SELECT * FROM documents WHERE id=?",
          "SELECT * FROM documents WHERE id=?",
        )
        .get(annotations[1])) as Row | undefined;
      if (!row) return json(res, 404, { error: "Документ не найден" });
      const access = await visible(req, false);
      const personIds = (await associations([row.id])).get(row.id) || [];
      if (!canSee(access, row, personIds))
        return json(res, 404, { error: "Документ не найден" });
      const canDeleteAnnotation = (
        actor: Awaited<ReturnType<typeof auth.currentUser>>,
        authorId: string,
      ) =>
        actor?.approved === true &&
        (canAssessArchiveEvidence(actor) ||
          owns(actor, { createdBy: authorId }));
      const canEditAnnotation = (
        actor: Awaited<ReturnType<typeof auth.currentUser>>,
        authorId: string,
      ) =>
        actor?.approved === true &&
        actor.id === authorId &&
        canEditArchive(actor);
      const visibleItems = async (
        items: DocumentAnnotation[],
        actor: Awaited<ReturnType<typeof auth.currentUser>>,
        currentAccess: Awaited<ReturnType<typeof visible>>,
      ) => {
        const ids = [
          ...new Set(items.map((item) => item.authorId).filter(Boolean)),
        ];
        // Resolve all authors in one archive-scoped query; document reads do
        // not need to load the entire graph for unrestricted participants.
        const rows = ids.length
          ? await db
              .prepare(
                `SELECT u.id,p.id AS person_id,p.data FROM users u
           JOIN people p ON p.id=u.person_id
           WHERE u.id IN (SELECT value FROM json_each(?))`,
                `SELECT m.user_id AS id,p.id AS person_id,p.data FROM archive_memberships m
           JOIN people p ON p.archive_id=m.archive_id AND p.id=m.person_id
           WHERE m.archive_id=current_setting('drevo.archive_id',true)
             AND m.user_id IN (SELECT value FROM jsonb_array_elements_text(?::jsonb))`,
              )
              .all(JSON.stringify(ids))
          : [];
        const allowed = new Set(currentAccess.ids);
        const names = new Map(
          rows.flatMap((row) => {
            if (currentAccess.scoped && !allowed.has(String(row.person_id)))
              return [];
            const person = (
              typeof row.data === "string" ? JSON.parse(row.data) : row.data
            ) as Person;
            const name = fullName(person).trim();
            return name ? [[String(row.id), name] as const] : [];
          }),
        );
        return items.map((item) => ({
          ...item,
          authorName: names.get(item.authorId) || item.authorName,
          canDelete:
            !memberPreviewTarget(req) &&
            canDeleteAnnotation(actor, item.authorId),
          canEdit:
            !memberPreviewTarget(req) &&
            canEditAnnotation(actor, item.authorId),
        }));
      };
      if (req.method === "GET" && !annotations[2]) {
        const actor = await auth.currentUser(req);
        if (!(await accessStillCurrent(req, access)))
          return json(res, 404, { error: "Документ не найден" });
        const value = {
          items: await visibleItems(JSON.parse(row.annotations), actor, access),
        };
        const delivered = await deliverMetadata(
          req,
          res,
          access,
          [row],
          new Map([[row.id, personIds]]),
          value,
        );
        if (delivered === "denied")
          return json(res, 404, { error: "Документ не найден" });
        if (delivered === "busy")
          return json(res, 409, { error: "Доступ к документу временно занят" });
        return true;
      }
      if (!isSameOriginRequest(req, publicOrigin))
        return json(res, 403, { error: "Недопустимый источник запроса" });
      if (!(await auth.canEdit(req)))
        return json(res, 403, { error: "Нет прав на комментарии" });
      let selection: AnnotationSelection | undefined;
      let edit: { expected: string; text: string } | undefined;
      if (req.method === "POST" && !annotations[2]) {
        let body: unknown;
        try {
          if (req.headers["content-type"]?.split(";")[0] !== "application/json")
            return json(res, 415, { error: "Ожидается JSON" });
          body = await readJsonBody(req, 4096);
        } catch {
          return json(res, 400, { error: "Некорректный комментарий" });
        }
        if (!validAnnotationSelection(body))
          return json(res, 400, {
            error: "Выделите фрагмент и введите комментарий",
          });
        selection = body;
      } else if (req.method === "PATCH" && annotations[2]) {
        if (req.headers["content-type"]?.split(";")[0] !== "application/json")
          return json(res, 415, { error: "Ожидается JSON" });
        let body: Record<string, unknown>;
        try {
          body = (await readJsonBody(req, 32768)) as Record<string, unknown>;
        } catch {
          return json(res, 400, { error: "Некорректный комментарий" });
        }
        if (
          !body ||
          typeof body.expected !== "string" ||
          body.expected.length > 2000 ||
          typeof body.text !== "string" ||
          !body.text.trim() ||
          body.text.trim().length > 2000
        )
          return json(res, 400, {
            error: "Введите комментарий до 2000 символов",
          });
        edit = { expected: body.expected, text: body.text.trim() };
      } else if (req.method !== "DELETE" || !annotations[2])
        return json(res, 405, { error: "Метод не поддерживается" });
      const issuingSession =
        db.kind === "postgres" && !auth.local
          ? await auth.accountSession(req)
          : null;
      const result = await writeWithSession(async () => {
        const current = (await db
          .prepare(
            "SELECT * FROM documents WHERE id=?",
            "SELECT * FROM documents WHERE id=?",
          )
          .get(row.id)) as Row | undefined;
        if (!current) return { status: 404, error: "Документ не найден" };
        const latest = await auth.currentUser(req);
        if (!latest?.approved || !(await auth.canEdit(req)))
          return { status: 403, error: "Нет прав на комментарии" };
        await checkedWriteSession(latest.id, issuingSession);
        const latestAccess = await visible(req, false);
        const linked = (await associations([row.id])).get(row.id) || [];
        if (!canSee(latestAccess, current, linked))
          return { status: 404, error: "Документ не найден" };
        const items = JSON.parse(current.annotations) as DocumentAnnotation[];
        let status = 201;
        if (req.method === "POST") {
          if (!selection)
            return { status: 400, error: "Некорректный комментарий" };
          if (items.length >= 500)
            return { status: 400, error: "Достигнут лимит комментариев" };
          items.push({
            page: selection.page,
            x: selection.x,
            y: selection.y,
            width: selection.width,
            height: selection.height,
            text: selection.text.trim(),
            id: randomUUID(),
            authorId: latest.id,
            authorName: latest.name,
            createdAt: new Date().toISOString(),
          });
        } else {
          const index = items.findIndex((item) => item.id === annotations[2]);
          if (index < 0) return { status: 404, error: "Комментарий не найден" };
          if (req.method === "PATCH") {
            if (!canEditAnnotation(latest, items[index].authorId))
              return {
                status: 403,
                error: "Изменить комментарий может только его автор",
              };
            if (!edit)
              return { status: 400, error: "Некорректный комментарий" };
            if (items[index].text !== edit.expected)
              return {
                status: 409,
                error:
                  "Комментарий уже изменён. Отмените правку и откройте редактор заново.",
                current: items[index].text,
                access: latestAccess,
                row: current,
                personIds: linked,
              };
            items[index] = { ...items[index], text: edit.text };
          } else {
            if (!canDeleteAnnotation(latest, items[index].authorId))
              return {
                status: 403,
                error:
                  "Удалить комментарий может его автор, исследователь или администратор",
              };
            items.splice(index, 1);
          }
          status = 200;
        }
        await db
          .prepare(
            "UPDATE documents SET annotations=? WHERE id=?",
            "UPDATE documents SET annotations=? WHERE id=?",
          )
          .run(JSON.stringify(items), row.id);
        await audit.record(
          {
            action:
              status === 201
                ? "Добавлен комментарий к документу"
                : req.method === "PATCH"
                  ? "Изменён комментарий к документу"
                  : "Удалён комментарий к документу",
            entity: "document",
            entityId: row.id,
            label: row.title,
            personIds: linked,
            details: [],
          },
          latest,
        );
        await checkedWriteSession(latest.id, issuingSession);
        return {
          status,
          items: await visibleItems(items, latest, latestAccess),
          access: latestAccess,
          row: { ...current, annotations: JSON.stringify(items) },
          personIds: linked,
        };
      });
      if ("error" in result) {
        if (
          "current" in result &&
          result.access &&
          result.row &&
          result.personIds
        ) {
          const delivered = await deliverMetadata(
            req,
            res,
            result.access,
            [result.row],
            new Map([[result.row.id, result.personIds]]),
            { error: result.error, current: result.current },
            undefined,
            result.status,
          );
          if (delivered === "sent" || res.destroyed) return true;
        }
        return json(res, result.status, { error: result.error });
      }
      return deliverCommittedDocument(
        req,
        res,
        result.access,
        result.row,
        result.personIds,
        { items: result.items },
        result.status,
      );
    }

    if (item && req.method === "DELETE") {
      if (!(await auth.canEdit(req)))
        return json(res, 403, { error: "Нет прав на удаление документа" });
      if (!isSameOriginRequest(req, publicOrigin))
        return json(res, 403, { error: "Недопустимый источник запроса" });
      const issuingSession =
        db.kind === "postgres" && !auth.local
          ? await auth.accountSession(req)
          : null;
      const result = await writeWithSession(async () => {
        // Recheck access and existence after acquiring the archive write lock.
        // Another request can delete the document or revoke access while we wait.
        if (!(await auth.canEdit(req)))
          return {
            status: 403 as const,
            error: "Нет прав на удаление документа",
          };
        const row = (await db
          .prepare(
            "SELECT * FROM documents WHERE id=?",
            "SELECT * FROM documents WHERE id=?",
          )
          .get(item[1])) as Row | undefined;
        if (!row) return { status: 404 as const, error: "Документ не найден" };
        const access = await visible(req, false);
        const personIds = (await associations([row.id])).get(row.id) || [];
        if (!canSee(access, row, personIds))
          return { status: 404 as const, error: "Документ не найден" };
        const actor = await auth.currentUser(req);
        if (!owns(actor, { createdBy: row.uploaded_by }))
          return {
            status: 403 as const,
            error: "Удалить документ может его автор или администратор",
          };
        await checkedWriteSession(actor!.id, issuingSession);
        if (
          (await referencingPeople(row.id)).length ||
          (await referencedByCatalog(row.id))
        )
          return {
            status: 409 as const,
            error:
              "Документ используется как источник. Сначала уберите ссылки на него из фактов и каталога источников.",
          };
        const deleted = await db
          .prepare(
            "DELETE FROM documents WHERE id=?",
            "DELETE FROM documents WHERE id=?",
          )
          .run(row.id);
        if (deleted.changes !== 1)
          return { status: 404 as const, error: "Документ не найден" };
        await audit.record(
          {
            action: "Удалён документ",
            entity: "document",
            entityId: row.id,
            label: row.title,
            personIds,
            details: [],
          },
          actor!,
        );
        await checkedWriteSession(actor!.id, issuingSession);
        return { status: 200 as const, row };
      });
      if (result.status !== 200)
        return json(res, result.status, { error: result.error });
      const { row } = result;
      // The committed catalogue removal revokes access first. A filesystem
      // cleanup failure must not expose the file again or report a false rollback.
      if (storedDocumentFileType(row.file_name)) {
        await unlink(join(uploadsDirectory, row.file_name)).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT")
              console.error("Не удалось удалить файл документа", {
                id: row.id,
                code: error.code,
              });
          },
        );
      }
      return json(res, 200, { deleted: true });
    }

    if (file && req.method === "GET") {
      const row = (await db
        .prepare(
          "SELECT * FROM documents WHERE id=?",
          "SELECT * FROM documents WHERE id=?",
        )
        .get(file[1])) as Row | undefined;
      if (!row) return json(res, 404, { error: "Документ не найден" });
      const fileType = storedDocumentFileType(row.file_name);
      if (!fileType)
        return json(res, 404, { error: "Файл документа не найден" });
      const access = await visible(req, "ids");
      if (
        !canSee(access, row, (await associations([row.id])).get(row.id) || [])
      )
        return json(res, 404, { error: "Документ не найден" });
      const path = join(uploadsDirectory, row.file_name);
      try {
        const info = await stat(path);
        if (!info.isFile())
          return json(res, 404, { error: "Файл документа не найден" });
        if (!(await canDeliverFile(req, access, row)))
          return json(res, 404, { error: "Документ не найден" });
        const deliver = async (send: () => void) => {
          const result = await deliverFile(req, res, access, row, send);
          if (res.destroyed) return true;
          if (result === "denied")
            return json(res, 404, { error: "Документ не найден" });
          if (result === "busy")
            return json(res, 409, {
              error: "Права доступа меняются. Повторите запрос",
            });
          return true;
        };
        const readerView = url.searchParams.get("reader");
        if (readerView) {
          if (fileType.extension === "pdf" && readerView === "pages") {
            const pages = await readPdfPages(path);
            return await deliver(() => {
              json(res, 200, { pages });
            });
          }
          if (fileType.extension !== "tif")
            return json(res, 400, {
              error: "Постраничный просмотр доступен для TIFF",
            });
          if (readerView === "pages") {
            const pages = await readTiffPages(path);
            return await deliver(() => {
              res.setHeader("Cache-Control", "private, no-store");
              json(res, 200, { pages });
            });
          }
          const index = Number(url.searchParams.get("page")) - 1;
          if (
            readerView !== "page" ||
            !Number.isInteger(index) ||
            index < 0 ||
            index >= 2000
          )
            return json(res, 400, { error: "Некорректная страница TIFF" });
          const count = (await readTiffPages(path)).length;
          if (index >= count)
            return json(res, 400, { error: "Некорректная страница TIFF" });
          const request = preparationRequest(req, res);
          let bytes: Buffer;
          try {
            bytes = await renderTiff(path, index, request.signal);
          } finally {
            request.dispose();
          }
          return await deliver(() => {
            res.writeHead(200, {
              "Content-Type": "image/webp",
              "Content-Length": String(bytes.length),
              "Cache-Control": "private, no-store",
              "X-Content-Type-Options": "nosniff",
            });
            res.end(bytes);
          });
        }
        // Originals are immutable. Revalidate every reuse through deliverFile:
        // logout, narrowed membership and document removal still revoke access.
        const etag = `"${createHash("sha256").update(`${row.file_name}:${info.size}:${info.mtimeMs}`).digest("hex")}"`;
        const range = req.headers["if-range"] && req.headers["if-range"] !== etag
          ? undefined
          : httpByteRange(req.headers.range, info.size);
        const headers = {
          "Content-Type": fileType.mime,
          "Content-Disposition": `inline; filename="document.${fileType.extension}"`,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, no-cache, must-revalidate",
          ETag: etag,
          Vary: "Cookie",
          "Accept-Ranges": "bytes",
        };
        if (!req.headers.range && req.headers["if-none-match"]?.split(",").some(value =>
          value.trim().replace(/^W\//, "") === etag || value.trim() === "*")) {
          return await deliver(() => { res.writeHead(304, headers).end(); });
        }
        if (range === "unsatisfiable") {
          return await deliver(() => {
            res
              .writeHead(416, {
                ...headers,
                "Content-Range": `bytes */${info.size}`,
                "Content-Length": "0",
              })
              .end();
          });
        }
        const start = range ? range.start : 0;
        const end = range ? range.end : info.size - 1;
        const remaining = end - start + 1;
        const handle = await open(path, "r");
        try {
          const first = Buffer.alloc(Math.min(64 * 1024, remaining));
          const { bytesRead } = await handle.read(
            first,
            0,
            first.length,
            start,
          );
          if (remaining > 0 && bytesRead === 0)
            throw new Error("Document file changed");
          const sent = await deliver(() => {
            res.writeHead(range ? 206 : 200, {
              ...headers,
              "Content-Length": String(remaining),
              ...(range
                ? { "Content-Range": `bytes ${start}-${end}/${info.size}` }
                : {}),
            });
            if (bytesRead === remaining) res.end(first.subarray(0, bytesRead));
            else res.write(first.subarray(0, bytesRead));
          });
          if (!res.headersSent || res.writableEnded || res.destroyed)
            return sent;
          await beforeStreamRemainder?.();
          if (!res.destroyed)
            await pipeline(
              handle.createReadStream({
                start: start + bytesRead,
                end,
                autoClose: false,
              }),
              res,
              { signal: AbortSignal.timeout(120_000) },
            );
          return sent;
        } finally {
          await handle.close();
        }
      } catch (error) {
        if (res.destroyed) return true;
        if (
          !res.headersSent &&
          (error instanceof PdfDecodeBusyError ||
            error instanceof WorkQueueBusyError)
        ) {
          res.setHeader("Retry-After", "2");
          return json(res, 503, { error: error.message });
        }
        if (!res.headersSent)
          return json(res, 404, { error: "Файл документа не найден" });
        if (!res.destroyed) res.destroy(error as Error);
      }
      return true;
    }

    if (list && req.method === "POST") {
      if (!(await auth.canEdit(req)))
        return json(res, 403, { error: "Нет прав на загрузку" });
      if (!isSameOriginRequest(req, publicOrigin))
        return json(res, 403, { error: "Недопустимый источник запроса" });
      const fileType = documentFileTypeFromMime(
        req.headers["content-type"]?.split(";")[0].trim() || "",
      );
      if (!fileType)
        return json(res, 415, {
          error: "Загрузите PDF или изображение TIFF, JPEG, PNG, WebP, GIF",
        });
      const sizeLimitMessage = ["pdf", "tif"].includes(fileType.extension)
        ? `${fileType.extension === "pdf" ? "PDF" : "TIFF"} должен быть не больше ${fileType.maxBytes / 1024 / 1024} МБ`
        : `Изображение должно быть не больше ${fileType.maxBytes / 1024 / 1024} МБ`;
      if (Number(req.headers["content-length"] || 0) > fileType.maxBytes)
        return json(res, 413, { error: sizeLimitMessage });
      let metadata: {
        title?: unknown;
        personIds?: unknown;
        eventLinks?: unknown;
        pages?: unknown;
      };
      try {
        const header = String(req.headers["x-document-metadata"] || "");
        const raw = header.startsWith("base64:")
          ? Buffer.from(header.slice(7), "base64").toString("utf8")
          : decodeURIComponent(header);
        metadata = JSON.parse(raw);
      } catch {
        return json(res, 400, { error: "Некорректное описание документа" });
      }
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
        return json(res, 400, { error: "Некорректное описание документа" });
      const title =
        typeof metadata.title === "string" ? metadata.title.trim() : "";
      const ids = metadata.personIds;
      const details = parseDocumentDetails(metadata);
      const eventLinks = parseDocumentEventLinks(metadata.eventLinks ?? []);
      const pages = parseDocumentPages(metadata.pages ?? []);
      if (
        !title ||
        title.length > 160 ||
        !details ||
        !eventLinks ||
        !pages ||
        !Array.isArray(ids) ||
        ids.length > 30 ||
        ids.some((id) => typeof id !== "string" || !id || id.length > 200) ||
        new Set(ids).size !== ids.length
      )
        return json(res, 400, { error: "Укажите название документа" });
      return await withPreparation(
        req,
        res,
        budget,
        PREPARATION_BYTES.image,
        async (signal) => {
          const access = await visible(req),
            allowed = new Set(access.ids);
          if (ids.some((id) => !allowed.has(id)))
            return json(res, 403, {
              error: "Нет доступа к выбранному человеку",
            });
          if (
            eventLinks.some(
              (link) =>
                !ids.includes(link.personId) ||
                !access.people.some(
                  (person) =>
                    person.id === link.personId &&
                    person.events?.some((event) => event.id === link.eventId),
                ),
            )
          )
            return json(res, 400, {
              error: "Свяжите событие с выбранным человеком",
            });

          const id = randomUUID(),
            name = `${id}.${fileType.extension}`,
            temporary = join(uploadsDirectory, `.${id}.upload`),
            target = join(uploadsDirectory, name);
          const issuingSession =
            db.kind === "postgres" && !auth.local
              ? await auth.accountSession(req)
              : null;
          let size = 0;
          let release: (() => Promise<unknown>) | undefined;
          const header: Buffer[] = [];
          let headerSize = 0;
          // Stage the result: no HTTP response may escape before the upload's
          // temporary files and quota reservation have been cleaned up.
          const receive = async () => {
            try {
              const uploader = await auth.currentUser(req);
              if (!uploader?.approved || !(await auth.canEdit(req)))
                return { status: 403, error: "Право загрузки отозвано" };
              release = await quota.acquire(
                uploader.id,
                Number(req.headers["content-length"]) > 0
                  ? Math.min(
                      Number(req.headers["content-length"]),
                      fileType.maxBytes,
                    )
                  : fileType.maxBytes,
                async () => {
                  const disk = await statfs(uploadsDirectory);
                  return disk.bavail * disk.bsize;
                },
                () => media.usage(true),
                signal,
              );
              const guard = new Transform({
                transform(chunk: Buffer, _encoding, callback) {
                  size += chunk.length;
                  if (size > fileType.maxBytes)
                    return callback(new Error(sizeLimitMessage));
                  if (headerSize < 12) {
                    const part = chunk.subarray(0, 12 - headerSize);
                    header.push(part);
                    headerSize += part.length;
                  }
                  callback(null, chunk);
                },
              });
              await pipeline(
                req,
                guard,
                createWriteStream(temporary, { flags: "wx" }),
                {
                  signal: AbortSignal.any([
                    signal,
                    AbortSignal.timeout(120_000),
                  ]),
                },
              );
              const signature = Buffer.concat(header);
              if (fileType.extension === "pdf") {
                if (size < 8 || signature.toString("ascii", 0, 5) !== "%PDF-")
                  return { status: 415, error: "Файл не является PDF" };
              } else {
                try {
                  if (documentImageExtension(signature) !== fileType.extension)
                    throw new Error("Тип файла не совпадает с содержимым");
                  // Buffer input releases the temporary OS handle before Sharp.
                  // libvips may otherwise retain a path loader and block rename on Windows.
                  const original = await readPreparedFile(
                    temporary,
                    fileType.maxBytes,
                    signal,
                  );
                  if (fileType.extension === "tif")
                    await tiffDocumentPages(original, signal);
                  await sharp(original, { limitInputPixels: 50_000_000 })
                    .timeout({ seconds: 25 })
                    .rotate()
                    .resize({ width: 1, height: 1, fit: "inside" })
                    .toBuffer();
                  signal.throwIfAborted();
                } catch {
                  return {
                    status: 415,
                    error: "Файл не является поддерживаемым изображением",
                  };
                }
              }
              signal.throwIfAborted();
              await rename(temporary, target);
              const latest = await auth.currentUser(req);
              const latestPeople = (await visible(req)).people;
              const latestVisible = new Set(
                latestPeople.map((person) => person.id),
              );
              if (
                !latest?.approved ||
                !(await auth.canEdit(req)) ||
                latest.id !== uploader.id ||
                ids.some(
                  (personId) => !latestVisible.has(personId as string),
                ) ||
                eventLinks.some(
                  (link) =>
                    !latestPeople.some(
                      (person) =>
                        person.id === link.personId &&
                        person.events?.some(
                          (event) => event.id === link.eventId,
                        ),
                    ),
                )
              )
                return {
                  status: 403,
                  error: "Доступ к выбранным людям изменился",
                };
              const committed = await writeWithSession(async () => {
                signal.throwIfAborted();
                const current = await auth.currentUser(req);
                const currentAccess = await visible(req);
                const currentPeople = currentAccess.people;
                const currentVisible = new Set(
                  currentPeople.map((person) => person.id),
                );
                if (
                  !current?.approved ||
                  !(await auth.canEdit(req)) ||
                  current.id !== uploader.id ||
                  ids.some(
                    (personId) => !currentVisible.has(personId as string),
                  ) ||
                  eventLinks.some(
                    (link) =>
                      !currentPeople.some(
                        (person) =>
                          person.id === link.personId &&
                          person.events?.some(
                            (event) => event.id === link.eventId,
                          ),
                      ),
                  )
                )
                  return false;
                await checkedWriteSession(current.id, issuingSession);
                signal.throwIfAborted();
                await db
                  .prepare(
                    "INSERT INTO documents(id,title,title_search,file_name,file_size,uploaded_by,created_at,document_type,document_date,place,description,provenance,event_links,pages) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    "INSERT INTO documents(id,title,title_search,file_name,file_size,uploaded_by,created_at,document_type,document_date,place,description,provenance,event_links,pages) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                  )
                  .run(
                    id,
                    title,
                    documentSearchText(title, details),
                    name,
                    size,
                    uploader.id,
                    new Date().toISOString(),
                    details.documentType,
                    details.documentDate,
                    details.place,
                    details.description,
                    details.provenance,
                    JSON.stringify(eventLinks),
                    JSON.stringify(pages),
                  );
                const link = db.prepare(
                  "INSERT INTO document_people(document_id,person_id) VALUES(?,?)",
                  "INSERT INTO document_people(document_id,person_id) VALUES(?,?)",
                );
                for (const personId of ids as string[])
                  await link.run(id, personId);
                await enforcePostgresMediaQuota(db);
                await enforceUserStorageLimit(db, uploader.id);
                await checkedWriteSession(current.id, issuingSession);
                const row = (await db
                  .prepare(
                    "SELECT * FROM documents WHERE id=?",
                    "SELECT * FROM documents WHERE id=?",
                  )
                  .get(id)) as Row;
                return { access: currentAccess, row };
              });
              if (
                committed &&
                typeof committed === "object" &&
                "error" in committed
              )
                return committed;
              if (!committed)
                return { status: 403, error: "Доступ к документу изменился" };
              // Prepare once at upload. Older originals fill the same cache on demand.
              // A damaged or encrypted PDF retains the existing upload behaviour.
              // The pending manifest owns its lifecycle. Do not await a second
              // preparation lease while this upload still owns its input budget.
              if (fileType.extension === "pdf")
                void readPdfPages(target).catch(() => {});
              return committed;
            } catch (error) {
              if (res.destroyed) return;
              if (error instanceof UploadQuotaError) {
                if (error.status === 429) res.setHeader("Retry-After", "60");
                return { status: error.status, error: error.message };
              }
              if (size > fileType.maxBytes)
                return { status: 413, error: sizeLimitMessage };
              console.error("Не удалось сохранить загруженный документ", error);
              return { status: 500, error: "Не удалось сохранить документ" };
            } finally {
              await release?.();
              await unlink(temporary).catch(() => {});
              if (
                !(await db
                  .prepare(
                    "SELECT 1 FROM documents WHERE id=?",
                    "SELECT 1 FROM documents WHERE id=?",
                  )
                  .get(id))
              )
                await unlink(target).catch(() => {});
            }
          };
          const result = await receive();
          if (!result || res.destroyed) return true;
          if ("error" in result)
            return json(res, result.status, { error: result.error });
          return deliverCommittedDocument(
            req,
            res,
            result.access,
            result.row,
            ids as string[],
            { id },
            201,
          );
        },
      );
    }
    return json(res, 405, { error: "Метод не поддерживается" });
  };
  return Object.assign(handle, {
    async close() {
      await readTiffPages.close();
      if (!tiffRenderer) await renderTiff.close();
      if (!pdfPages) await readPdfPages.close();
      await ownPdfDecoder?.close();
      if (!preparation) budget.close();
    },
  });
}
