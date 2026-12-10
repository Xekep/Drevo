import { verifyPlatformBackupsHttp } from "./postgres-platform-backups-http.ts";
import { verifyPortablePublicationBackup } from "./postgres-portable-publications.ts";
import { discoveryArchiveId } from "../../src/server/discovery-archive-id.ts";
import { readStorageLimits, enforceUserStorageLimit } from "../../src/server/storage-limits.ts";
import { DEFAULT_STORAGE_LIMITS } from "../../src/shared/storage-limits.ts";
import assert from "node:assert/strict";
import type { ArchiveUser } from "../../src/domain/access.ts";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer, get as httpGet, type IncomingMessage } from "node:http";
import { vkAuthSettingsStore } from "../../src/server/vk-auth-settings.ts";
import { createWriteStream, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { statfs, symlink, unlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import PDFDocument from "pdfkit";
import sharp from "sharp";
import { openPromise } from "yauzl";
import {
  newSessionToken,
  sessionTokenHash,
  SESSION_MAX_AGE,
} from "../../src/server/session-token.ts";
import { openPostgresDatabase } from "../../src/server/store-database.ts";
import { initializePostgresRuntimeSchema } from "../../src/server/postgres-runtime-schema.ts";
import { initializePlatformConfiguration } from "../../src/server/platform-configuration.ts";
import { backupCoordinator } from "../../src/server/backup-coordinator.ts";
import { verifyManagedBackupDelivery } from "./postgres-managed-backup-delivery.ts";
import { verifyManagedBackupStatusDelivery } from "./postgres-managed-backup-status-delivery.ts";
import { verifyManagedBackupSettingsRevocation } from "./postgres-managed-backup-settings-revocation.ts";
import { verifyManagedBackupCheckRevocation } from "./postgres-managed-backup-check-revocation.ts";
import { verifyManagedBackupPreviewRevocation } from "./postgres-managed-backup-preview-revocation.ts";
import { verifyRestorePreviewDelivery } from "./postgres-restore-preview-delivery.ts";
import { verifyRestoreGuard } from "./postgres-restore-guard.ts";
import { verifyImportRestoreQuota } from "./postgres-import-restore-quota.ts";
import { databaseBackupHttp } from "../../src/server/database-backup-http.ts";
import { createAuth } from "../../src/server/auth.ts";
import { openArchive } from "../../src/server/database.ts";
import { assertCurrentArchiveActor, ForbiddenError, userStore } from "../../src/server/users.ts";
import { settingsStore } from "../../src/server/settings.ts";
import {
  aiSettingsStore,
  aiRuntimeConfig,
  defaultAiRoleProfile,
} from "../../src/server/ai-settings.ts";
import { aiChatStore, AiChatLimitError } from "../../src/server/ai-chats.ts";
import { aiProviderCleanup } from "../../src/server/ai-provider-cleanup.ts";
import { aiAttachmentStore } from "../../src/server/ai-attachments.ts";
import { adminAiHttp } from "../../src/server/admin-ai-http.ts";
import { aiUsageStore } from "../../src/server/ai-usage.ts";
import { aiResearchHttp } from "../../src/server/ai-research-http.ts";
import { preparationAdmission, PREPARATION_BYTES } from "../../src/server/preparation-admission.ts";
import { researchPdf } from "../../src/server/research-pdf.ts";
import { accountAiAccess } from "../../src/server/account-ai-access.ts";
import { aiChatAccessScope } from "../../src/server/ai-chat-access-scope.ts";
import { generatedResearchFileStore } from "../../src/server/generated-research-files.ts";
import { verifyGeneratedFileCache } from "./generated-file-cache-test.ts";
import { verifyGeneratedFileGlobalCap } from "./generated-file-cap-test.ts";
import { verifyPortablePreviewGlobalCap } from "./portable-preview-cap.ts";
import { verifyPlatformAiOrphanSweep } from "./platform-ai-orphan-sweep.ts";
import { verifyOwnerTransferGetRevocation } from "./postgres-owner-transfer-reads.ts";
import { verifySourceCatalogDelivery } from "./postgres-source-catalog-delivery.ts";
import { verifyAiTokenBudget } from "./postgres-ai-token-budget.ts";
import { verifyInvitationAcceptSessionRevocation } from "./postgres-invitation-accept-session.ts";
import { verifyInvitationPreviewDelivery } from "./postgres-invitation-preview-delivery.ts";
import { verifyInvitationScopeAndMembershipRemoval } from "./postgres-invitation-scope.ts";
import { verifyOpaqueInvitations } from "./postgres-opaque-invitations.ts";
import { verifyAccountArchiveCreateSessionRevocation } from "./postgres-account-archive-create-session.ts";
import { verifyAccountArchivesReadSessionRevocation } from "./postgres-account-archives-read-session.ts";
import { verifySessionDelivery } from "./postgres-session-delivery.ts";
import { verifyAccountExportDelivery } from "./postgres-account-export-delivery.ts";
import { verifyPersonalResearchHttp } from "./postgres-personal-research-http.ts";
import { verifyOfflineExportDelivery } from "./postgres-offline-export-delivery.ts";
import { verifyAiAttachmentDelivery } from "./postgres-ai-attachment-delivery.ts";
import { verifyDiscussionAttachmentDelivery } from "./postgres-discussion-attachment-delivery.ts";
import { verifyAiTurnCoordination } from "./postgres-ai-turn-coordination.ts";
import { verifyAiProviderCleanup, verifyAiProviderDeleteRoute } from "./postgres-ai-provider-cleanup.ts";
import { verifyAiInputFileCleanup } from "./postgres-ai-input-file-cleanup.ts";
import { verifyAiProviderActiveOrphanBackfill } from "./postgres-ai-provider-active-orphan-backfill.ts";
import { verifyDeployAiKeyPreflight } from "./postgres-deploy-ai-key-preflight.ts";
import { acceptWithDecisionNote, rejectWithStableDecisionNote,
  verifyRejectedDecisionNote, verifyRejectedNoteUnchanged,
  verifyLateNoteDenied, verifyRevocableDecisionNote, verifyRevokedDecisionNote,
  verifyWithdrawnDecisionNotes, verifyLegacyDecisionCannotReopen,
  verifyNoteHiddenAfterPublicationChange } from "./postgres-match-decision-notes.ts";
import { verifyAiProviderCleanupStatus } from "./postgres-ai-provider-status.ts";
import { verifyPlatformStaffRoles } from "./postgres-platform-staff-roles.ts";
import { verifyPlatformTiers } from "./postgres-platform-tiers.ts";
import { verifyFaceSessionMutation } from "./postgres-face-session.ts";
import { verifyGlobalStaffMigrationStartup } from "./postgres-global-staff-migration-startup.ts";
import { verifyGlobalRoleFinalization } from "./postgres-global-role-finalization.ts";
import { verifyAwardCitationActivation } from "./postgres-award-citation-runtime.ts";
import { verifyAiProviderCleanupRetry } from "./postgres-ai-provider-retry.ts";
import { verifyPlatformAiCleanup } from "./postgres-platform-ai-cleanup.ts";
import { verifyDocumentWriteSessionRevocation } from "./postgres-document-write-revocation.ts";
import { verifyPersonSourceFastguard } from "./postgres-person-source-fastguard.ts";
import { verifyPlatformConfigurationMigration, verifyPlatformConfigurationRevocation,
  verifySharedPlatformConfiguration } from "./postgres-platform-configuration.ts";
import { researchSuggestionStore } from "../../src/server/research-suggestions.ts";
import { researchCatalogStore } from "../../src/server/research-catalog.ts";
import { mediaStore } from "../../src/server/media.ts";
import { documentsHttp } from "../../src/server/documents-http.ts";
import { personDiscussionHttp } from "../../src/server/person-discussion-http.ts";
import { discussionAttachmentStore, prepareCommentFile } from "../../src/server/discussion-attachments.ts";
import { sampleTiff } from "../fixtures/tiff.ts";
import { imagePreviews } from "../../src/server/image-previews.ts";
import { accountCapacity } from "../../src/server/account-capacity.ts";
import { accountDataExport, AccountJsonTooLarge } from "../../src/server/account-data-export.ts";
import { accountSelfDeletion } from "../../src/server/account-self-deletion.ts";
import { accountSelfDeletionHttp } from "../../src/server/account-self-deletion-http.ts";
import { archiveOwnerTransferHttp } from "../../src/server/archive-owner-transfer-http.ts";
import { archiveDeletionHttp } from "../../src/server/archive-deletion-http.ts";
import { accountDataExportHttp } from "../../src/server/account-data-export-http.ts";
import { accountAttachmentExportHttp } from "../../src/server/account-attachment-export-http.ts";
import { gedcomHttp } from "../../src/server/gedcom-http.ts";
import { verifyFamilyWriteAccess } from "./postgres-family-write-access.ts";
import { sharesStore } from "../../src/server/shares.ts";
import { adminSharingHttp } from "../../src/server/admin-sharing-http.ts";
import { archiveInvitationsHttp } from "../../src/server/archive-invitations-http.ts";
import { archiveQueryHttp } from "../../src/server/archive-query-http.ts";
import { publicShareAccess } from "../../src/server/public-share-access.ts";
import { publicSharingHttp } from "../../src/server/public-sharing-http.ts";
import { treePreferencesStore } from "../../src/server/tree-preferences.ts";
import { publishedPeopleStore } from "../../src/server/published-people.ts";
import { publishedPeopleHttp } from "../../src/server/published-people-http.ts";
import { discoveryPeopleHttp } from "../../src/server/discovery-people-http.ts";
import { discoveryCardShareHttp } from "../../src/server/discovery-card-share-http.ts";
import { discoveryBranchShareHttp } from "../../src/server/discovery-branch-share-http.ts";
import { verifyDiscoveryBranchDepth } from "./postgres-discovery-branch-depth.ts";
import { discoveryMatchesHttp } from "../../src/server/discovery-matches-http.ts";
import { accountArchiveDirectory } from "../../src/server/account-archives.ts";
import { completePostgresOAuthLoginInTransaction } from "../../src/server/postgres-yandex-login.ts";
import { verifyEmailAccounts } from "./postgres-email.ts";
import { verifyAccountSessionManagement } from "./postgres-account-sessions.ts";
import { verifyCoreAccountGetRevocation } from "./postgres-core-account-reads.ts";
import { verifyPostgresMediaReadDelivery } from "./postgres-media-read-delivery.ts";
import { verifyMemberPreview } from "./postgres-member-preview.ts";
import { verifyPostgresScopedCitationMedia } from "./postgres-scoped-citation-media.ts";
import { verifyPostgresCommentEdits } from "./postgres-comment-edits.ts";
import { verifyAtomicSuggestionAcceptance } from "./postgres-suggestion-accept.ts";
import { importSqliteSnapshot } from "../../ops/postgres/import-sqlite.ts";
import { discoveryNamePartsBatch } from "../../ops/postgres/backfill-discovery-name-parts.ts";
import { writeDatabaseBackup } from "../../src/server/backup.ts";
import { restoreStore } from "../../src/server/restore.ts";
import { startServer } from "../../src/server/index.ts";
import { adaptLegacyAiFake as adaptLegacyAiTransport } from "../legacy-ai-fake.ts";

// These fixtures exercise permission barriers, not unknown provider billing.
// Report a small explicit synthetic cost so preceding successful calls cannot
// exhaust the conservative missing-usage budget before reaching those barriers.
const fixtureAiUsage = { input_tokens: 20, output_tokens: 10 };
const adaptLegacyAiFake = (legacy: typeof fetch) =>
  adaptLegacyAiTransport(legacy, { usageWhenAbsent: fixtureAiUsage });
import { verifyAiLegacyChatRekey } from "./postgres-ai-legacy-rekey.ts";
import { verifyAiBufferedDelivery } from "./postgres-ai-buffered-delivery.ts";
import {
  BASIC_MEDIA_BYTES,
  enforcePostgresMediaQuota,
  releaseAttachedMediaGrants,
} from "../../src/server/postgres-media-quota.ts";
import { uploadQuota, UploadQuotaError } from "../../src/server/upload-quota.ts";
import { archiveChanges } from "../../src/domain/changes.ts";
import { sourceCatalogStore } from "../../src/server/source-catalog-store.ts";
import { sourceCitation } from "../../src/shared/source-catalog.ts";
import { PLATFORM_DISK_LOCK, reservePlatformDisk } from "../../src/server/platform-disk-reservation.ts";
import { registerMediaUpload } from "../../src/server/media-access.ts";
import type { Family } from "../../src/domain/types.ts";
import { planAdditions } from "../../src/domain/additions-import.ts";
import { listAdditionBatches, planUndoAdditions } from "../../src/server/additions-undo.ts";
import { auditStore } from "../../src/server/audit.ts";
import { writePortablePackage, type PortableSnapshot } from "../../src/server/portable-package.ts";
import { portableDomainFixture, assertPortableSecondPgRoundtrip } from "./portable-domain-roundtrip.ts";
import { portableExportHttp } from "../../src/server/portable-http.ts";
import { portableImportHttp } from "../../src/server/portable-import-http.ts";
import { createSharedRequestLimiter } from "../../src/server/shared-request-rate-limit.ts";
import { assertPostgresDemandDetails } from "./postgres-demand-details.ts";
import { verifyPublicationReadConcurrency } from "./postgres-publication-read-concurrency.ts";

if (!/^drevo_migration_runtime_[a-z0-9_]+$/.test(process.env.PGDATABASE || ""))
  throw new Error("Use a NEW disposable drevo_migration_runtime_* database");
const client = new pg.Client();
await client.connect();
assert.equal(
  (await client.query("SELECT current_database() AS name")).rows[0].name,
  process.env.PGDATABASE,
);
assert.equal(
  (
    await client.query(
      "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public'",
    )
  ).rows[0].n,
  0,
);
assert.equal((await client.query("SELECT has_database_privilege(current_user,current_database(),'CREATE') AS allowed")).rows[0].allowed, true,
  "the runtime database owner must be able to install trusted pg_trgm");
assert.equal((await client.query("SELECT 1 FROM pg_extension WHERE extname='pg_trgm'")).rowCount, 0,
  "the runtime migration must install pg_trgm in a fresh database");
const directory = mkdtempSync(join(tmpdir(), "drevo-pg-runtime-"));
const source = join(directory, "source.sqlite"),
  uploads = join(directory, "uploads");
mkdirSync(uploads);
const family: Family = {
  title: "Изолированная проверка",
  description: "",
  demo: false,
  photos: [],
  links: [],
  people: [
    {
      id: "person-a",
      surname: "Тестов",
      name: "Иван",
      patronymic: "",
      sex: "m",
      birth: "1990",
      birthPlace: "",
      parents: [],
      spouses: [],
      sources: [],
      generation: 1,
      column: 0,
      createdBy: "owner",
    },
  ],
};
let live: Awaited<ReturnType<typeof openArchive>> | undefined;
let app: Awaited<ReturnType<typeof startServer>> | undefined;
let otherApp: Awaited<ReturnType<typeof startServer>> | undefined;
try {
  delete process.env.DATABASE_BACKEND;
  const sqlite = await openArchive(source, family);
  const users = await userStore(sqlite.db, { initialAdminId: "owner" });
  await users.register("owner", "Владелец");
  await users.register("vk:42", "Участник VK");
  await users.setRole((await users.get("owner"))!, "vk:42", "researcher");
  await settingsStore(sqlite.db);
  await aiSettingsStore(sqlite.db);
  const primaryCategory = (await researchCatalogStore(sqlite.db).list())[0];
  await researchCatalogStore(sqlite.db).createResource(primaryCategory.id, {
    name: "Primary custom resource", url: "https://primary-resource.invalid/",
    description: "Custom resource retained during the global catalog migration",
  }, (await users.get("owner"))!);
  await sqlite.db.prepare("INSERT INTO person_comments(person_id,author_id,author_name,created_ms,text,updated_ms) VALUES('person-a','owner','Владелец',1000,'Правка до переноса',2000),('person-a','owner','Владелец',1001,'Без правок',NULL)").run();
  const before = await sqlite.read();
  await sqlite.close();
  const imported = await importSqliteSnapshot(
    source,
    uploads,
    "runtime-test",
    client,
    "owner",
  );
  console.log(
    "runtime_import",
    imported.counts.people,
    Object.keys(imported.services).length,
  );
  await client.query("BEGIN");
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',true)");
  assert.deepEqual((await client.query("SELECT text,updated_ms FROM person_comments WHERE archive_id='runtime-test' ORDER BY id")).rows,
    [{ text: "Правка до переноса", updated_ms: "2000" }, { text: "Без правок", updated_ms: null }]);
  await client.query("DELETE FROM person_comments WHERE archive_id='runtime-test'");
  await client.query("COMMIT");
  process.env.DATABASE_BACKEND = "postgres";
  process.env.ARCHIVE_ID = "runtime-test";
  // Simulate the deployed schema before the additive VK extension.
  await client.query("DROP TABLE vk_auth_settings");
  await client.query("ALTER TABLE ai_settings DROP COLUMN role_profiles");
  await client.query("ALTER TABLE documents DROP COLUMN annotations");
  // 090 runs as the non-BYPASSRLS application owner. A legacy grant in a
  // different archive must not make its global NOT VALID check abort startup.
  await client.query("BEGIN");
  await client.query("SELECT set_config('drevo.archive_id','role-legacy-archive',true)");
  await client.query(`INSERT INTO archives(id,title,description,demo,revision,sqlite_schema_version)
    VALUES('role-legacy-archive','Legacy roles','',false,0,18)`);
  await client.query(`INSERT INTO accounts(id,name,created_at) VALUES
    ('role-legacy-owner','Legacy owner',now()),
    ('role-legacy-member','Legacy member',now())`);
  await client.query(`INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access)
    VALUES('role-legacy-archive','role-legacy-owner','admin',true,'all'),
          ('role-legacy-archive','role-legacy-member','researcher',true,'all')`);
  await client.query(`INSERT INTO archive_owners(archive_id,user_id)
    VALUES('role-legacy-archive','role-legacy-owner')`);
  await client.query("COMMIT");
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  live = await openArchive(source, family);
  await verifyPlatformConfigurationMigration(live.db, client);
  assert.equal(live.db.kind, "postgres");
  await verifyGlobalStaffMigrationStartup(client, "runtime-test", source);
  console.log("runtime_global_staff_concurrent_startup_ok");
  await client.query("SELECT set_config('drevo.archive_id','role-legacy-archive',false)");
  assert.deepEqual((await client.query(`SELECT user_id,role FROM archive_memberships
    WHERE archive_id='role-legacy-archive' ORDER BY user_id`)).rows,
    [{ user_id: "role-legacy-member", role: "researcher" },
     { user_id: "role-legacy-owner", role: "admin" }]);
  await client.query(`UPDATE archive_memberships SET approved=false
    WHERE archive_id='role-legacy-archive' AND user_id='role-legacy-member'`);
  assert.equal((await client.query(`SELECT role FROM archive_memberships
    WHERE archive_id='role-legacy-archive' AND user_id='role-legacy-member'`)).rows[0].role,
    "relative", "the 090 trigger normalizes a legacy role on a non-role update");
  const legacyRoleArchive = await openPostgresDatabase("role-legacy-archive", source);
  await legacyRoleArchive.close();
  assert.equal((await client.query(`SELECT role FROM archive_memberships
    WHERE archive_id='role-legacy-archive' AND user_id='role-legacy-owner'`)).rows[0].role,
    "relative", "opening a second archive lazily normalizes its former owner grant");
  await client.query("DELETE FROM archives WHERE id='role-legacy-archive'");
  await client.query("DELETE FROM accounts WHERE id IN ('role-legacy-owner','role-legacy-member')");
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  console.log("runtime_global_roles_two_archive_migration_ok");
  assert.equal((await client.query(`SELECT 1 FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='runtime_visible_person_comments'
      AND column_name='updated_ms'`)).rowCount, 1,
  "the clean PostgreSQL runtime applies person comment schema 053 before grant schema 054");
  assert.equal((await client.query("SELECT to_regclass('discovery_linked_card_grants') AS name")).rows[0].name,
    "discovery_linked_card_grants");
  assert.equal((await client.query(`SELECT count(*)::int AS count FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='discovery_linked_card_grants'
      AND column_name='expires_at'`)).rows[0].count, 1,
  "a clean database applies finite card consent schema 063 after 054");
  assert.equal((await client.query("SELECT to_regclass('discovery_branch_members') AS name")).rows[0].name,
    "discovery_branch_members", "a clean database applies branch grant schema 055");
  assert.equal((await client.query(`SELECT count(*)::int AS count FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='discovery_branch_grants'
      AND column_name='expires_at'`)).rows[0].count, 1,
  "a clean database applies finite branch consent schema 062 after 055");
  assert.equal((await client.query(`SELECT count(*)::int AS count FROM pg_constraint
    WHERE conrelid=to_regclass('discovery_branch_members')
      AND conname='discovery_branch_members_via_fkey'`)).rows[0].count, 1,
  "a clean database ties a second-generation grant to its selected intermediary");
  await client.query("DROP TABLE discovery_branch_members");
  await client.query("DROP TABLE discovery_branch_grants");
  await initializePostgresRuntimeSchema(live.db);
  assert.equal((await client.query(`SELECT relforcerowsecurity FROM pg_class
    WHERE oid=to_regclass('discovery_branch_members')`)).rows[0]?.relforcerowsecurity,
  true, "upgrading schema 054 installs the FORCE RLS branch projection as 055");
  assert.match((await client.query(`SELECT qual FROM pg_policies WHERE schemaname=current_schema()
    AND tablename='discovery_branch_members' AND policyname='discovery_branch_members_read'`))
    .rows[0]?.qual || "", /expires_at/,
  "reinstalling 055 also restores the active-consent RLS gate as 062");
  assert.match((await client.query(`SELECT qual FROM pg_policies WHERE schemaname=current_schema()
    AND tablename='discovery_branch_grants' AND policyname='discovery_branch_grants_read'`))
    .rows[0]?.qual || "", /expires_at/,
  "reinstalling 055 also closes expired grant metadata to recipients as 064");
  assert.equal((await client.query(`SELECT count(*)::int AS count FROM pg_constraint
    WHERE conrelid=to_regclass('discovery_branch_members')
      AND conname='discovery_branch_members_via_fkey'`)).rows[0].count, 1,
  "reinstalling the branch tables reapplies the dependent-member constraint");
  await client.query(readFileSync(new URL("../../ops/postgres/055_discovery_branch_grants.sql", import.meta.url), "utf8"));
  assert.equal((await client.query(`SELECT count(*)::int AS count FROM pg_policies
    WHERE schemaname=current_schema() AND tablename IN
      ('discovery_branch_grants','discovery_branch_members')
      AND policyname LIKE 'discovery_branch_%'`)).rows[0].count, 7);
  await client.query("DROP TABLE discovery_linked_card_grants");
  await initializePostgresRuntimeSchema(live.db);
  assert.equal((await client.query(`SELECT relforcerowsecurity FROM pg_class
    WHERE oid=to_regclass('discovery_linked_card_grants')`)).rows[0]?.relforcerowsecurity,
  true, "upgrading a database at schema 053 installs the FORCE RLS grant table as 054");
  assert.match((await client.query(`SELECT qual FROM pg_policies WHERE schemaname=current_schema()
    AND tablename='discovery_linked_card_grants' AND policyname='discovery_linked_card_read'`))
    .rows[0]?.qual || "", /expires_at/,
  "reinstalling 054 also restores the active-consent RLS gate as 063");
  await client.query(readFileSync(new URL("../../ops/postgres/054_discovery_linked_card_grants.sql", import.meta.url), "utf8"));
  assert.equal((await client.query(`SELECT count(*)::int AS count FROM pg_policies
    WHERE schemaname=current_schema() AND tablename='discovery_linked_card_grants'
      AND policyname IN ('discovery_linked_card_read','discovery_linked_card_insert',
        'discovery_linked_card_update','discovery_linked_card_delete')`)).rows[0].count,
  4, "a repeated 054 migration keeps all four access policies exactly once");
  assert.equal((await client.query(`SELECT relforcerowsecurity FROM pg_class
    WHERE oid=to_regclass('discovery_copied_fields')`)).rows[0]?.relforcerowsecurity,
  true, "a clean database installs recipient-only transfer provenance as 061");
  assert.equal((await client.query(`SELECT count(*)::int AS count
    FROM information_schema.columns WHERE table_schema=current_schema()
      AND table_name='relations' AND column_name='sources'`)).rows[0].count,
  1, "a clean database applies family link sources 060 before copy provenance 061");
  await client.query("DROP TABLE discovery_copied_fields");
  await initializePostgresRuntimeSchema(live.db);
  assert.equal((await client.query(`SELECT count(*)::int AS count FROM pg_trigger
    WHERE tgrelid=to_regclass('people')
      AND tgname='clear_changed_discovery_copy_provenance' AND NOT tgisinternal`))
    .rows[0].count, 1, "upgrading to 061 restores the provenance invalidation trigger");
  await client.query(readFileSync(new URL("../../ops/postgres/061_discovery_copied_fields.sql", import.meta.url), "utf8"));
  assert.equal((await client.query(`SELECT count(*)::int AS count FROM pg_policies
    WHERE schemaname=current_schema() AND tablename='discovery_copied_fields'`)).rows[0].count,
  1, "reapplying 061 keeps one archive-scoped RLS policy");
  const authorIndex = () => client.query(`SELECT indexdef FROM pg_indexes
    WHERE schemaname=current_schema() AND tablename='person_comments'
      AND indexname='person_comments_author'`);
  assert.match((await authorIndex()).rows[0]?.indexdef || "",
    /\(archive_id, author_id, id\)/,
    "account comment export has an author-ordered index");
  await client.query("DROP INDEX person_comments_author");
  await initializePostgresRuntimeSchema(live.db);
  assert.match((await authorIndex()).rows[0]?.indexdef || "",
    /\(archive_id, author_id, id\)/,
    "upgrading an older database installs the export index without a new import");
  assert.equal((await client.query("SELECT 1 FROM pg_extension WHERE extname='pg_trgm'")).rowCount, 1,
    "the non-superuser runtime migration installs trusted pg_trgm");
  assert.equal((await client.query(`SELECT to_regclass('discovery_relative_names') AS name`)).rows[0].name,
    null, "the obsolete relation projection is removed, not merely hidden from the API");
  await client.query(readFileSync(new URL("../../ops/postgres/075_private_discovery_relations.sql", import.meta.url), "utf8"));
  assert.equal((await client.query(`SELECT to_regclass('discovery_relative_names') AS name`)).rows[0].name,
    null, "the privacy migration is safe to reapply");
  const adminClient = process.env.PGADMINUSER
    ? new pg.Client({ user: process.env.PGADMINUSER, password: process.env.PGADMINPASSWORD })
    : client;
  if (adminClient !== client) await adminClient.connect();
  try {
    await adminClient.query(readFileSync(new URL("../../ops/postgres/install-account-history-anonymization.sql", import.meta.url), "utf8"));
    const runtimeRole = process.env.PGUSER || "";
    assert.match(runtimeRole, /^[a-z_][a-z0-9_]*$/);
    await adminClient.query(`GRANT EXECUTE ON FUNCTION public.runtime_anonymize_deleted_account_history(text) TO ${runtimeRole}`);
    await adminClient.query(`GRANT EXECUTE ON FUNCTION public.runtime_redact_deleted_account_comments(text) TO ${runtimeRole}`);
    await client.query("INSERT INTO accounts(id,name,created_at) VALUES('union-upgrade-gate','Upgrade gate',now())");
    await client.query("INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES('union-upgrade-session','union-upgrade-gate',$1)",
      [Date.now() + 60_000]);
    await assert.rejects(
      accountSelfDeletion(live.db, true).remove("union-upgrade-gate",
        { name: "Upgrade gate", leaveSharedArchives: true }, "union-upgrade-session"),
      /058/, "the old privileged function cannot delete an account with unredacted union authorship",
    );
    assert.equal((await client.query("SELECT count(*)::int AS n FROM deleted_account_tombstones WHERE id='union-upgrade-gate'")).rows[0].n,
      0, "the migration gate fails before creating a deletion tombstone");
    await client.query("DELETE FROM accounts WHERE id='union-upgrade-gate'");
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    await client.query(`INSERT INTO people(archive_id,id,ordinal,data)
      SELECT 'runtime-test','old-union-peer',
        (SELECT COALESCE(max(ordinal),0)+1 FROM people WHERE archive_id='runtime-test'),
        jsonb_set(data,'{id}',to_jsonb('old-union-peer'::text))
      FROM people WHERE id='person-a'`);
    await client.query("INSERT INTO deleted_account_tombstones(id) VALUES('old-union-author'),('reused-union-author')");
    await client.query("INSERT INTO accounts(id,name,created_at) VALUES('reused-union-author','Reused ID',now())");
    for (const [id, createdBy] of [
      ["old-union-backfill", "old-union-author"],
      ["reused-union-review", "reused-union-author"],
      ["unrelated-union-backfill", "owner"],
    ]) await client.query(`INSERT INTO family_unions(archive_id,id,participant_a,participant_b,data)
      VALUES('runtime-test',$1,'person-a','old-union-peer',$2::jsonb)`,
    [id, JSON.stringify({ id, participants: ["person-a", "old-union-peer"], type: "partnership", createdBy, note: "Keep" })]);
    const migration058 = readFileSync(new URL("../../ops/postgres/058_deleted_account_union_authors.sql", import.meta.url), "utf8");
    if (adminClient !== client) {
      await assert.rejects(client.query(migration058), /BYPASSRLS/,
        "the app role cannot run the privileged migration");
      await client.query("ROLLBACK");
    }
    await adminClient.query(migration058);
    await adminClient.query(migration058);
    if (adminClient !== client) {
      await client.query("INSERT INTO accounts(id,name,created_at) VALUES('first-union-author','First union',now())");
      await client.query(`INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access)
        VALUES('runtime-test','first-union-author','researcher',true,'all')`);
      await client.query("INSERT INTO deleted_account_tombstones(id) VALUES('first-union-author')");
      const writerPid = (await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      const cleanupPid = (await adminClient.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await client.query("BEGIN");
      await client.query("SELECT set_config('drevo.archive_id','runtime-test',true)");
      await client.query("SELECT id FROM archives WHERE id='runtime-test' FOR UPDATE");
      await client.query(`INSERT INTO family_unions(archive_id,id,participant_a,participant_b,data)
        VALUES('runtime-test','first-union','person-a','old-union-peer',
          '{"id":"first-union","participants":["person-a","old-union-peer"],"type":"partnership","createdBy":"first-union-author"}'::jsonb)`);
      const cleanup = adminClient.query("SELECT public.runtime_anonymize_deleted_account_unions('first-union-author')");
      let writerCommitted = false;
      try {
        let blocked = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          const blockers = (await client.query("SELECT pg_blocking_pids($1) AS pids", [cleanupPid])).rows[0].pids as number[];
          if (blockers.includes(writerPid)) { blocked = true; break; }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.equal(blocked, true,
          "union cleanup waits for an in-flight first union from a current member, even though its row is not committed");
        await client.query("COMMIT");
        writerCommitted = true;
        await cleanup;
      } finally {
        if (!writerCommitted) await client.query("ROLLBACK");
        await cleanup.catch(() => undefined);
      }
      assert.equal((await client.query("SELECT data->>'createdBy' AS author FROM family_unions WHERE id='first-union'")).rows[0].author,
        "deleted-account", "the first in-flight union is redacted after its writer commits");
      await client.query("DELETE FROM family_unions WHERE id='first-union'");
      await client.query("DELETE FROM archive_memberships WHERE user_id='first-union-author'");
      await client.query("DELETE FROM accounts WHERE id='first-union-author'");
      await client.query("DELETE FROM deleted_account_tombstones WHERE id='first-union-author'");
    }
    assert.deepEqual((await client.query("SELECT id,data->>'createdBy' AS author FROM family_unions WHERE id LIKE '%union-%' ORDER BY id")).rows,
      [{ id: "old-union-backfill", author: "deleted-account" },
        { id: "reused-union-review", author: "reused-union-author" },
        { id: "unrelated-union-backfill", author: "owner" }],
    "migration 058 only backfills tombstoned IDs without an active account and leaves unrelated unions unchanged");
    await client.query("DELETE FROM family_unions WHERE id IN ('old-union-backfill','reused-union-review','unrelated-union-backfill')");
    await client.query("DELETE FROM people WHERE id='old-union-peer'");
    await client.query("DELETE FROM accounts WHERE id='reused-union-author'");
    await client.query("DELETE FROM deleted_account_tombstones WHERE id IN ('old-union-author','reused-union-author')");
    await client.query("INSERT INTO accounts(id,name,created_at) VALUES('annotation-upgrade-gate','Upgrade gate',now())");
    await client.query("INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES('annotation-upgrade-session','annotation-upgrade-gate',$1)",
      [Date.now() + 60_000]);
    await assert.rejects(
      accountSelfDeletion(live.db, true).remove("annotation-upgrade-gate",
        { name: "Upgrade gate", leaveSharedArchives: true }, "annotation-upgrade-session"),
      /059/, "deletion cannot leave document annotation author IDs behind before migration 059",
    );
    assert.equal((await client.query("SELECT count(*)::int AS n FROM deleted_account_tombstones WHERE id='annotation-upgrade-gate'")).rows[0].n,
      0, "the annotation migration gate fails before writing a deletion tombstone");
    await client.query("DELETE FROM accounts WHERE id='annotation-upgrade-gate'");
    const backfillDocumentId = "11111111-1111-4111-8111-111111111159";
    const annotation = (id: string, authorId: string, authorName: string) => ({
      id, page: 1, x: 0.1, y: 0.1, width: 0.2, height: 0.2,
      text: "Keep note", authorId, authorName, createdAt: "2026-01-01T00:00:00.000Z",
    });
    const backfillAnnotations = [
      annotation("old", "old-annotation-author", "Former name"),
      annotation("reused", "reused-annotation-author", "Active name"),
      annotation("other", "owner", "Owner"),
    ];
    await client.query("INSERT INTO deleted_account_tombstones(id) VALUES('old-annotation-author'),('reused-annotation-author')");
    await client.query("INSERT INTO accounts(id,name,created_at) VALUES('reused-annotation-author','Active name',now())");
    await client.query(`INSERT INTO documents(archive_id,id,ordinal,title,title_search,file_name,file_size,uploaded_by,created_at,annotations)
      VALUES('runtime-test',$1,(SELECT COALESCE(max(ordinal),0)+1 FROM documents WHERE archive_id='runtime-test'),
        'Annotation backfill','annotation backfill','annotation-backfill.pdf',1,'owner',now(),$2)`,
    [backfillDocumentId, JSON.stringify(backfillAnnotations)]);
    const migration059 = readFileSync(new URL("../../ops/postgres/059_deleted_account_annotation_authors.sql", import.meta.url), "utf8");
    if (adminClient !== client) {
      await assert.rejects(client.query(migration059), /BYPASSRLS/,
        "the app role cannot replace the privileged annotation function");
      await client.query("ROLLBACK");
    }
    await adminClient.query(migration059);
    await adminClient.query(migration059);
    const alreadyBackfilled = JSON.parse((await client.query(
      "SELECT annotations FROM documents WHERE id=$1", [backfillDocumentId],
    )).rows[0].annotations);
    assert.deepEqual(alreadyBackfilled,
      [{ ...backfillAnnotations[0], authorId: "deleted-account", authorName: "Удалённый участник" },
        backfillAnnotations[1], backfillAnnotations[2]],
    "059 backfills only an unambiguously deleted author and preserves other annotations");
    if (adminClient !== client) {
      await client.query("INSERT INTO accounts(id,name,created_at) VALUES('first-annotation-author','First annotation',now())");
      await client.query(`INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access)
        VALUES('runtime-test','first-annotation-author','researcher',true,'all')`);
      await client.query("INSERT INTO deleted_account_tombstones(id) VALUES('first-annotation-author')");
      const writerPid = (await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      const cleanupPid = (await adminClient.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await client.query("BEGIN");
      await client.query("SELECT set_config('drevo.archive_id','runtime-test',true)");
      await client.query("SELECT id FROM archives WHERE id='runtime-test' FOR UPDATE");
      await client.query("UPDATE documents SET annotations=$2 WHERE id=$1",
        [backfillDocumentId, JSON.stringify([...alreadyBackfilled,
          annotation("first", "first-annotation-author", "First annotation")])]);
      const cleanup = adminClient.query("SELECT public.runtime_anonymize_deleted_account_annotations('first-annotation-author')");
      let writerCommitted = false;
      try {
        let blocked = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          const blockers = (await client.query("SELECT pg_blocking_pids($1) AS pids", [cleanupPid])).rows[0].pids as number[];
          if (blockers.includes(writerPid)) { blocked = true; break; }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.equal(blocked, true, "annotation cleanup waits for an in-flight first annotation from a current member");
        await client.query("COMMIT");
        writerCommitted = true;
        await cleanup;
      } finally {
        if (!writerCommitted) await client.query("ROLLBACK");
        await cleanup.catch(() => undefined);
      }
      assert.deepEqual(JSON.parse((await client.query("SELECT annotations FROM documents WHERE id=$1", [backfillDocumentId])).rows[0].annotations)[3],
        { ...annotation("first", "first-annotation-author", "First annotation"),
          authorId: "deleted-account", authorName: "Удалённый участник" });
      await client.query("DELETE FROM archive_memberships WHERE user_id='first-annotation-author'");
      await client.query("DELETE FROM accounts WHERE id='first-annotation-author'");
      await client.query("DELETE FROM deleted_account_tombstones WHERE id='first-annotation-author'");
    }
    assert.deepEqual(JSON.parse((await client.query("SELECT annotations FROM documents WHERE id=$1", [backfillDocumentId])).rows[0].annotations),
      [...alreadyBackfilled,
        ...(adminClient !== client ? [{ ...annotation("first", "first-annotation-author", "First annotation"),
          authorId: "deleted-account", authorName: "Удалённый участник" }] : [])],
    "the concurrent first annotation is redacted without reverting the earlier backfill");
    await client.query("DELETE FROM documents WHERE id=$1", [backfillDocumentId]);
    await client.query("DELETE FROM accounts WHERE id='reused-annotation-author'");
    await client.query("DELETE FROM deleted_account_tombstones WHERE id IN ('old-annotation-author','reused-annotation-author')");
    await adminClient.query(`GRANT EXECUTE ON FUNCTION public.runtime_anonymize_deleted_account_history(text) TO ${runtimeRole}`);
    await adminClient.query(`GRANT EXECUTE ON FUNCTION public.runtime_redact_deleted_account_comments(text) TO ${runtimeRole}`);
  } finally {
    if (adminClient !== client) await adminClient.end();
  }
  const runtimePrivileges = (await client.query(`SELECT
    has_function_privilege(current_user,'public.runtime_anonymize_deleted_account_history(text)','EXECUTE') AS entrypoint,
    has_function_privilege(current_user,'public.runtime_redact_deleted_account_comments(text)','EXECUTE') AS comment_redaction,
    has_function_privilege(current_user,'public.runtime_anonymize_account_history_rows(text)','EXECUTE') AS internal,
    has_function_privilege(current_user,'public.runtime_anonymize_deleted_account_unions(text)','EXECUTE') AS unions_internal,
    has_function_privilege(current_user,'public.runtime_anonymize_deleted_account_annotations(text)','EXECUTE') AS annotations_internal,
    has_function_privilege(current_user,'public.runtime_redact_account_attribution(jsonb,text)','EXECUTE') AS helper,
    (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user) AS privileged`)).rows[0];
  if (!runtimePrivileges.privileged) {
    assert.equal(runtimePrivileges.entrypoint, true);
    assert.equal(runtimePrivileges.comment_redaction, true);
    assert.equal(runtimePrivileges.internal, false);
    assert.equal(runtimePrivileges.unions_internal, false);
    assert.equal(runtimePrivileges.annotations_internal, false);
    assert.equal(runtimePrivileges.helper, false);
  }
  await assert.rejects(
    client.query("SELECT public.runtime_anonymize_deleted_account_history('owner')"),
    (error: unknown) => (error as { code?: string }).code === "42501",
    "the privileged entry point rejects a call outside account deletion",
  );
  assert.equal(
    (
      await live.db
        .prepare("", "SELECT 1 AS allowed FROM platform_admins WHERE account_id=?")
        .get("owner")
    )?.allowed,
    1,
  );
  assert.equal(
    await live.db
      .prepare("", "SELECT 1 AS allowed FROM platform_admins WHERE account_id=?")
      .get("vk:42"),
    undefined,
  );
  assert.deepEqual(await live.read(), before);
  await live.db
    .prepare("", "INSERT INTO media_originals(url,size_bytes) VALUES(?,?)")
    .run("/media/original.png", 123);
  assert.equal(
    (await live.db.prepare("", "SELECT size_bytes FROM media_originals").get())
      ?.size_bytes,
    123,
  );
  await client.query(
    "SELECT set_config('drevo.archive_id','runtime-test',false)",
  );
  assert.equal(
    (
      await client.query(
        "SELECT subject FROM account_identities WHERE account_id='vk:42' AND provider='vk'",
      )
    ).rows[0]?.subject,
    "42",
  );
  // A second archive has the same local person ID. Even the table owner must
  // see only the archive selected by its connection, including import shadows.
  await client.query(
    "SELECT set_config('drevo.archive_id','other-archive',false)",
  );
  await client.query(
    "INSERT INTO archives(id,title,description,demo,revision,sqlite_schema_version) VALUES('other-archive','Other','',false,0,18)",
  );
  await client.query("INSERT INTO people(id,data) VALUES('person-a',$1)", [
    JSON.stringify({ ...family.people[0], name: "Чужой" }),
  ]);
  const other = await openPostgresDatabase("other-archive", source);
  await verifyAiTokenBudget(live.db, other, client);
  try {
    await verifyPortablePreviewGlobalCap(client, directory);
    const diskOptions = {
      bytes: 1_000,
      freeReserve: 10,
      requestsPerHour: 100,
      concurrent: 100,
    };
    const firstUpload = uploadQuota(live.db, diskOptions);
    const otherUpload = uploadQuota(other, diskOptions);
    const reservations = await Promise.allSettled([
      firstUpload.acquire("first-uploader", 70, 100),
      otherUpload.acquire("other-uploader", 70, 100),
    ]);
    assert.equal(reservations.filter((result) => result.status === "fulfilled").length, 1,
      "two archives cannot reserve the same physical free space concurrently");
    const rejectedReservation = reservations.find((result) => result.status === "rejected");
    assert.ok(rejectedReservation?.status === "rejected" &&
      rejectedReservation.reason instanceof UploadQuotaError &&
      rejectedReservation.reason.status === 507);
    const grantedReservation = reservations.find((result) => result.status === "fulfilled");
    assert.ok(grantedReservation?.status === "fulfilled");
    await grantedReservation.value();
    assert.equal((await client.query("SELECT count(*)::int AS n FROM platform_upload_reservations")).rows[0].n, 0,
      "finishing an upload releases the platform reservation");
    await (await (reservations[0].status === "rejected" ?
      firstUpload.acquire("first-uploader", 70, 100) :
      otherUpload.acquire("other-uploader", 70, 100)))();

    // The archive's physical-file scan must occur after the shared lock is
    // granted. A second process can finish writing originals while this
    // reservation waits for that lock.
    let imageFiles = 0;
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [PLATFORM_DISK_LOCK]);
    const waitingUpload = uploadQuota(live.db, {
      ...diskOptions, files: 20_000,
    }).acquire("late-original-uploader", 1, 100, async () => ({
      files: imageFiles, bytes: 0,
    }));
    try {
      let waiting = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        waiting = Number((await client.query(`SELECT count(*)::int AS n FROM pg_locks
          WHERE locktype='advisory' AND NOT granted`)).rows[0].n) > 0;
        if (waiting) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(waiting, true, "the upload reaches the shared lock");
      imageFiles = 20_000;
    } finally {
      await client.query("COMMIT");
    }
    await assert.rejects(waitingUpload,
      (error) => error instanceof UploadQuotaError && error.status === 507,
      "an original added while waiting must count toward the technical file limit");

    let uploadClock = Date.now();
    const longUpload = uploadQuota(live.db, {
      ...diskOptions,
      reservationMs: 5_000,
      renewEveryMs: 25,
      now: () => uploadClock,
    });
    const releaseLongUpload = await longUpload.acquire("long-uploader", 70, 100);
    try {
      const initialExpiry = Number((await client.query(
        "SELECT expires_ms FROM platform_upload_reservations",
      )).rows[0].expires_ms);
      uploadClock += 2_500;
      let renewedExpiry = initialExpiry;
      for (let attempt = 0; attempt < 40 && renewedExpiry === initialExpiry; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        renewedExpiry = Number((await client.query(
          "SELECT expires_ms FROM platform_upload_reservations",
        )).rows[0].expires_ms);
      }
      assert.ok(renewedExpiry > initialExpiry,
        "a long-running import renews the shared platform reservation");
      await releaseLongUpload.assertValid();
      await assert.rejects(otherUpload.acquire("cross-archive", 70, 100),
        (error) => error instanceof UploadQuotaError && error.status === 507);
    } finally {
      await releaseLongUpload();
    }
    await assert.rejects(releaseLongUpload.assertValid(), UploadQuotaError);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM platform_upload_reservations")).rows[0].n, 0);

    const previewSpace = await reservePlatformDisk(live.db, 40, async () => 100, {
      freeReserve: 10,
    });
    try {
      await previewSpace.grow(40);
      await previewSpace.assertValid();
      await assert.rejects(previewSpace.grow(15),
        (error) => error instanceof UploadQuotaError && error.status === 507);
      await assert.rejects(otherUpload.acquire("other-preview", 30, 100),
        (error) => error instanceof UploadQuotaError && error.status === 507,
        "a temporary preview reserves physical disk space against other archives");
    } finally {
      await previewSpace.release();
    }
    await assert.rejects(previewSpace.assertValid(), UploadQuotaError);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM platform_upload_reservations")).rows[0].n, 0);
    await (await otherUpload.acquire("after-preview", 30, 100))();

    const firstBudget = createSharedRequestLimiter(live.db, "runtime-shared-test", { windowMs: 60_000, limit: 3 });
    const secondBudget = createSharedRequestLimiter(other, "runtime-shared-test", { windowMs: 60_000, limit: 3 });
    const attempts = await Promise.all(Array.from({ length: 8 }, (_, index) =>
      (index % 2 ? firstBudget : secondBudget).allow("one-account")));
    assert.equal(attempts.filter(Boolean).length, 3,
      "parallel archive runtimes share exactly one atomic request budget");
    assert.equal(await secondBudget.allow("one-account"), false);
    assert.equal(await secondBudget.allow("another-account"), true);
    assert.equal(await createSharedRequestLimiter(other, "another-scope", { windowMs: 60_000, limit: 1 }).allow("one-account"), true);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM request_rate_limits WHERE key_hash='one-account'")).rows[0].n, 0,
      "the rate-limit table stores a digest, not a raw account or IP");
    await client.query("UPDATE request_rate_limits SET started_at=0 WHERE scope='runtime-shared-test'");
    assert.equal(await firstBudget.allow("one-account"), true,
      "an expired window starts a new budget");
    const sameArchive = await openPostgresDatabase("runtime-test", source);
    try {
      const taskDb = live.db;
      let owners = 0,
        releaseOwners!: () => void;
      const allOwners = new Promise<void>((resolve) => {
        releaseOwners = resolve;
      });
      let readyOwners!: () => void;
      const tasksReady = new Promise<void>((resolve) => {
        readyOwners = resolve;
      });
      const pendingTasks = Promise.all(
        ["task-one", "task-two", "task-three"].map((task) =>
          taskDb.withExclusivePlatformTask!(task, async () => {
            if (++owners === 2) readyOwners();
            await allOwners;
            assert.equal(taskDb.inTransaction(), false);
            return await taskDb.withExclusivePlatformTask!(
              "nested-" + task,
              async () => {
                assert.equal(
                  (await taskDb.prepare("", "SELECT 1 AS value").get())?.value,
                  1,
                );
                return await taskDb.postgresTransaction!(async (session) => {
                  assert.equal(taskDb.inTransaction(), true);
                  return (await session.query("SELECT 2 AS value")).rows[0]
                    .value;
                });
              },
            );
          }),
        ),
      );
      await tasksReady;
      try {
        assert.equal(
          (await taskDb.prepare("", "SELECT 3 AS value").get())?.value,
          3,
          "ordinary requests still execute while two long task locks are held",
        );
      } finally {
        releaseOwners();
      }
      const taskResults = await pendingTasks;
      assert.deepEqual(
        taskResults,
        [2, 2, 2],
        "three advisory task owners perform SQL and nested locks without extra pool clients",
      );
      assert.equal(live.db.poolDiagnostics!().waiting, 0);
      let entered!: () => void;
      let release!: () => void;
      const active = new Promise<void>((resolve) => { entered = resolve; });
      const held = new Promise<void>((resolve) => { release = resolve; });
      const firstExport = live.db.withExclusiveArchiveTask!("offline-export", async () => {
        entered();
        await held;
        return "first";
      });
      void firstExport.then(entered, entered);
      try {
        await active;
        assert.deepEqual(await sameArchive.withExclusiveArchiveTask!("offline-export", async () => "second"),
          { acquired: false }, "another backend cannot export the same archive concurrently");
        assert.deepEqual(await other.withExclusiveArchiveTask!("offline-export", async () => "other tree"),
          { acquired: true, value: "other tree" }, "another archive has an independent export lock");
      } finally {
        release();
      }
      assert.deepEqual(await firstExport, { acquired: true, value: "first" });
      assert.deepEqual(await sameArchive.withExclusiveArchiveTask!("offline-export", async () => "second"),
        { acquired: true, value: "second" }, "the lock is released after export");
    } finally {
      await sameArchive.close();
    }
    const primaryPublished = publishedPeopleStore(live.db);
    const otherPublished = publishedPeopleStore(other);
    await primaryPublished.publish("person-a", "owner");
    assert.equal(Boolean(await primaryPublished.getFields("person-a")), true);
    assert.equal((await primaryPublished.entries()).has("person-a"), true);
    assert.equal(Boolean(await otherPublished.getFields("person-a")), false);
    await otherPublished.publish("person-a", "owner");
    assert.equal((await otherPublished.entries()).has("person-a"), true);
    await primaryPublished.unpublish("person-a");
    assert.equal(Boolean(await primaryPublished.getFields("person-a")), false);
    assert.equal(Boolean(await otherPublished.getFields("person-a")), true);
    await otherPublished.unpublish("person-a");
    // Explicit archive selection keeps same-ID people in separate snapshots.
    const otherArchive = await openArchive(source, family, "other-archive");
    try {
      const [firstSnapshot, secondSnapshot] = await Promise.all([
        live.read(),
        otherArchive.read(),
      ]);
      assert.equal(firstSnapshot.family.people[0].name, "Иван");
      assert.equal(secondSnapshot.family.people[0].name, "Чужой");
      assert.equal(otherArchive.db.archiveId, "other-archive");
      assert.equal(live.db.archiveId, "runtime-test");
      const changed = structuredClone(secondSnapshot.family);
      changed.people[0].name = "Исправленный сосед";
      await otherArchive.write(changed, secondSnapshot.revision);
      assert.equal(
        (await otherArchive.read()).family.people[0].name,
        "Исправленный сосед",
      );
      assert.equal((await live.read()).family.people[0].name, "Иван");
    } finally {
      await otherArchive.close();
    }
    assert.equal(
      (await other.prepare("", "SELECT count(*) AS n FROM people").get())?.n,
      1,
    );
    assert.equal(
      (
        await other
          .prepare("", "SELECT count(*) AS n FROM media_originals")
          .get()
      )?.n,
      0,
    );
    await assert.rejects(
      other
        .prepare(
          "",
          "INSERT INTO media_originals(archive_id,url,size_bytes) VALUES('runtime-test','/media/forbidden.png',1)",
        )
        .run(),
      /row-level security/,
    );
    assert.equal(
      (
        await other
          .prepare("", "SELECT count(*) AS n FROM service_snapshot_rows")
          .get()
      )?.n,
      0,
    );
    assert.equal(
      (await live.db.prepare("", "SELECT count(*) AS n FROM archives").get())
        ?.n,
      1,
    );
    await assert.rejects(
      live.db
        .prepare(
          "",
          "INSERT INTO people(archive_id,id,data) VALUES('other-archive','forbidden','{}')",
        )
        .run(),
      /row-level security/,
    );
    assert.equal((await live.read()).family.people[0].name, "Иван");
  } finally {
    await other.close();
  }
  await client.query(
    "SELECT set_config('drevo.archive_id','runtime-test',false)",
  );
  const runtimeUsers = await userStore(live.db);
  assert.deepEqual(((await runtimeUsers.get("owner")) && {
    treeRole: (await runtimeUsers.get("owner"))?.treeRole,
    globalRole: (await runtimeUsers.get("owner"))?.globalRole,
    archiveOwner: (await runtimeUsers.get("owner"))?.archiveOwner,
  }), { treeRole: "relative", globalRole: "admin", archiveOwner: true });
  assert.deepEqual(((await runtimeUsers.get("vk:42")) && {
    treeRole: (await runtimeUsers.get("vk:42"))?.treeRole,
    globalRole: (await runtimeUsers.get("vk:42"))?.globalRole,
    archiveOwner: (await runtimeUsers.get("vk:42"))?.archiveOwner,
  }), { treeRole: "relative", globalRole: null, archiveOwner: false });
  assert.deepEqual(await accountCapacity(live.db, "vk:42"), {
    available: true,
    owned: false,
  });
  assert.deepEqual(await accountCapacity(live.db, "owner"), {
    available: true,
    owned: true,
    fullAccess: true,
    people: 1,
    emptyArchive: false,
    peopleLimit: 150,
    mediaBytes: 0,
    mediaLimitBytes: 500_000_000,
  });
  await runtimeUsers.register("reader", "Читатель");
  const owner = (await runtimeUsers.get("owner"))!;
  const aiSettings = await aiSettingsStore(live.db);
  const commonAi = await aiSettings.read();
  await aiSettings.write(
    {
      ...commonAi,
      roleProfiles: {
        ...commonAi.roleProfiles,
        researcher: {
          ...defaultAiRoleProfile(commonAi),
          model: "gpt://test/researcher",
          pdfEnabled: false,
        },
      },
    },
    owner,
  );
  assert.equal(
    (await aiRuntimeConfig(aiSettings, "researcher")).modelUri,
    "gpt://test/researcher",
  );
  await runtimeUsers.setRole(owner, "reader", "reader");
  assert.equal((await runtimeUsers.list()).length, 3);
  assert.equal((await runtimeUsers.get("reader"))?.fullAccess, false);
  await assert.rejects(
    runtimeUsers.setFullAccess((await runtimeUsers.get("vk:42"))!, "reader", true),
    /администратор платформы/,
  );
  assert.equal((await runtimeUsers.get("reader"))?.fullAccess, false);
  assert.equal((await runtimeUsers.setFullAccess(owner, "reader", true)).fullAccess, true);
  assert.equal((await runtimeUsers.listPage(20)).users.find((user) => user.id === "reader")?.fullAccess, true);
  await runtimeUsers.setFullAccess(owner, "reader", false);
  await assert.rejects(
    runtimeUsers.remove({ ...owner, id: "local" }, "owner"),
    /владельца/,
  );
  const preferences = treePreferencesStore(live.db);
  await live.db.prepare("", "INSERT INTO platform_upload_limits(id,data) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data")
    .run(JSON.stringify({ ...DEFAULT_STORAGE_LIMITS, admin: 0 }));
  assert.equal((await readStorageLimits(live.db)).admin, 0);
  await assert.rejects(enforceUserStorageLimit(live.db, "owner", 1), UploadQuotaError);
  const vkSettings = vkAuthSettingsStore(live.db, "https://archive.invalid");
  assert.equal((await vkSettings.read()).available, true);
  const isolatedVk = await openPostgresDatabase("other-archive", source);
  try {
    await assert.rejects(initializePlatformConfiguration(isolatedVk, "runtime-test"),
      /primary archive/,
      "a selected archive cannot become the migration source");
    assert.equal((await readStorageLimits(isolatedVk)).admin, 0,
      "the upload cap is shared across archives");
    await assert.rejects(isolatedVk.prepare("", "INSERT INTO upload_limits(archive_id,id,data) VALUES('runtime-test',1,'{}')").run(), /row-level security/);
    const isolatedAi = await aiSettingsStore(isolatedVk);
    assert.deepEqual((await isolatedAi.read()).roleProfiles.researcher,
      (await aiSettings.read()).roleProfiles.researcher,
      "AI role profiles are platform-wide rather than tenant-specific");
    await assert.rejects(
      isolatedVk
        .prepare(
          "",
          "INSERT INTO ai_settings(archive_id,id) VALUES('runtime-test',1)",
        )
        .run(),
      /row-level security/,
    );
    assert.equal(
      (await vkAuthSettingsStore(isolatedVk, "https://archive.invalid").read())
        .available,
      true,
      "VK sign-in configuration is shared across archives",
    );
    await assert.rejects(
      isolatedVk
        .prepare(
          "",
          "INSERT INTO vk_auth_settings(archive_id,id,enabled,client_id) VALUES('runtime-test',1,1,'1')",
        )
        .run(),
      /row-level security/,
    );
  } finally {
    await isolatedVk.close();
  }
  await live.db.prepare("", "UPDATE platform_upload_limits SET data=? WHERE id=1")
    .run(JSON.stringify(DEFAULT_STORAGE_LIMITS));
  await preferences.write("owner", {
    reverseTimeline: false,
    cardVariant: "portrait",
    colorScheme: "white",
  });
  assert.equal((await preferences.read("owner")).colorScheme, "white");
  assert.equal((await preferences.read("owner")).animateOnLoad, true,
    "existing native preference records retain startup animation by default");
  await preferences.write("owner", { reverseTimeline: false, animateOnLoad: false });
  assert.equal((await preferences.read("owner")).animateOnLoad, false);
  assert.equal((await preferences.read("reader")).animateOnLoad, true,
    "turning off one account's startup animation does not affect another account");
  const generationLimits = { anchorId: "runtime-person", ancestors: 7, descendants: 50, collateral: 2 };
  await preferences.write("owner", { reverseTimeline: false, generationLimits });
  assert.deepEqual((await preferences.read("owner")).generationLimits, generationLimits);
  assert.equal((await preferences.read("reader")).generationLimits, undefined);
  await assert.rejects(preferences.write("owner", { reverseTimeline: false, generationLimits: { ...generationLimits, collateral: 3 } }), /Некорректные/);
  await preferences.write("owner", { reverseTimeline: false, generationLimits: null });
  assert.equal((await preferences.read("owner")).generationLimits, undefined);
  assert.equal((await preferences.read("owner")).animateOnLoad, false,
    "legacy native preference writes do not reset the animation choice");
  await preferences.write("owner", { reverseTimeline: false, animateOnLoad: true });
  await verifyAiTurnCoordination(live.db);
  await verifyAiProviderCleanup(live.db, source);
  await verifyAiInputFileCleanup(live.db, source);
  await verifyAiProviderActiveOrphanBackfill(live.db, source);
  await verifyDeployAiKeyPreflight(live.db, source);
  const chats = aiChatStore(live.db);
  const chat = await chats.create("owner", "all");
  await chats.append(chat.id, "user", "Проверка");
  assert.equal((await chats.list("owner", "all"))[0].title, "Проверка");
  const [lease1, lease2] = await Promise.all([
    chats.acquire(chat.id),
    chats.acquire(chat.id),
  ]);
  assert.equal([lease1, lease2].filter(Boolean).length, 1);
  await chats.release(chat.id, (lease1 || lease2)!);
  const chatAttempts = await Promise.allSettled(
    Array.from({ length: 10 }, () => chats.create("owner", "all")),
  );
  const createdChats = chatAttempts.filter(
    (item) => item.status === "fulfilled",
  );
  assert.equal(
    createdChats.length,
    9,
    "concurrent PostgreSQL requests cannot exceed ten chats",
  );
  const rejectedChat = chatAttempts.find(
    (item) => item.status === "rejected",
  ) as PromiseRejectedResult;
  assert.ok(rejectedChat.reason instanceof AiChatLimitError);
  for (const item of createdChats) await chats.delete(item.value.id, "owner");
  const usage = aiUsageStore(live.db),
    turn = await usage.begin("owner", "test-model");
  await usage.finish(turn.id, turn.started, {
    status: "ok",
    providerCalls: 1,
    inputTokens: 12,
    outputTokens: 3,
  });
  assert.equal((await usage.summary()).today.totalTokens, 15);
  const result = await live.write(
    { ...family, description: "PostgreSQL" },
    before.revision,
    owner,
  );
  assert.equal(result.revision, before.revision + 1);
  await assert.rejects(
    live.write(family, before.revision, owner),
    /другой вкладке/,
  );
  const snapshot = await live.read();
  await runtimeUsers.setRole(owner, "vk:42", "relative");
  const staleActor = (await runtimeUsers.get("vk:42"))!;
  await client.query("BEGIN");
  await client.query(
    "SELECT id FROM archives WHERE id='runtime-test' FOR UPDATE",
  );
  const delayedWrite = assert.rejects(
    live.write(snapshot.family, snapshot.revision, staleActor),
    /Права доступа изменились/,
  );
  await client.query(
    "UPDATE archive_memberships SET role='reader' WHERE user_id='vk:42'",
  );
  await client.query("COMMIT");
  await delayedWrite;
  const second = await openArchive(source, family);
  const results = await Promise.allSettled([
    second.write(
      { ...snapshot.family, description: "A" },
      snapshot.revision,
      owner,
    ),
    live.write(
      { ...snapshot.family, description: "B" },
      snapshot.revision,
      owner,
    ),
  ]);
  await second.close();
  assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
  await assert.rejects(
    live.db.transaction(async () => {
      await live!.db
        .prepare("", "UPDATE archives SET description='rollback'")
        .run();
      assert.equal((await live!.read()).family.description, "rollback");
      throw new Error("Intentional rollback");
    }),
    /Intentional rollback/,
  );
  assert.notEqual((await live.read()).family.description, "rollback");
  await assert.rejects(
    live.write(
      family,
      snapshot.revision + 1,
      (await runtimeUsers.get("reader"))!,
    ),
    /просмотр|измен|прав|доступ/i,
  );
  const portable = join(directory, "portable.sqlite");
  await aiChatStore(live.db).setRemote(chat.id, "portable-provider-id");
  await writeDatabaseBackup(live.db, portable);
  await live.close();
  live = undefined;
  delete process.env.DATABASE_BACKEND;
  const restored = await openArchive(portable, family);
  assert.equal(
    (await vkAuthSettingsStore(restored.db, "https://archive.invalid").read())
      .clientId,
    "12345",
    "the legacy root row remains intact for historical archive backups",
  );
  assert.equal((await restored.read()).revision, snapshot.revision + 1);
  assert.equal(
    (await aiChatStore(restored.db).messages(chat.id, "owner"))?.length,
    1,
  );
  assert.equal((await aiChatStore(restored.db).read(chat.id, "owner"))?.yandexConversationId,
    null, "portable restore starts a fresh native provider context while retaining local messages");
  assert.equal((await aiChatStore(restored.db).read(chat.id, "owner"))?.providerCleanupRef,
    null, "portable TAR does not carry a live platform cleanup binding");
  await restored.close();
  process.env.DATABASE_BACKEND = "postgres";
  app = await startServer(0, source, true);
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  await verifyOwnerTransferGetRevocation(app.archive.db, client);
  await verifySourceCatalogDelivery(app.archive, client);
  await verifyInvitationAcceptSessionRevocation(app.archive.db, client);
  await verifyInvitationPreviewDelivery(app.archive.db, client);
  await verifyInvitationScopeAndMembershipRemoval(app.archive.db, client);
  await verifyOpaqueInvitations(app.archive.db, client);
  await verifyAccountArchiveCreateSessionRevocation(app.archive.db, client);
  await verifyAccountArchivesReadSessionRevocation(app.archive.db, client);
  await verifyOfflineExportDelivery(app.archive, client, uploads);
  await verifyAiAttachmentDelivery(app.archive, client);
  await verifyDiscussionAttachmentDelivery(app.archive, client, uploads);
  {
    // A revoked session must not receive the deletion plan after its initial
    // HTTP authentication has completed.
    const accountId = "preview-revoke-account";
    const token = newSessionToken();
    const tokenHash = sessionTokenHash(token);
    const activeToken = newSessionToken();
    const activeHash = sessionTokenHash(activeToken);
    await client.query("INSERT INTO accounts(id,name,created_at) VALUES($1,'Private preview name',$2)",
      [accountId, new Date().toISOString()]);
    await client.query(
      `INSERT INTO account_sessions(token_hash,user_id,expires_at)
       VALUES($1,$3,$4),($2,$3,$4)`,
      [tokenHash, activeHash, accountId, Date.now() + 600_000],
    );
    const origin = "https://preview-revoke.invalid";
    const previewAuth = await createAuth(await userStore(app.archive.db), app.archive.db, origin);
    let reachedAuth!: () => void;
    let resumeAuth!: () => void;
    const authReached = new Promise<void>((resolve) => { reachedAuth = resolve; });
    const authGate = new Promise<void>((resolve) => { resumeAuth = resolve; });
    const previewHandler = accountSelfDeletionHttp(app.archive.db, {
      ...previewAuth,
      accountSession: async (req) => {
        const session = await previewAuth.accountSession(req);
        if (session?.tokenHash === tokenHash) {
          reachedAuth();
          await authGate;
        }
        return session;
      },
    }, true, origin);
    const previewServer = createServer((req, res) => {
      void previewHandler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => previewServer.listen(0, "127.0.0.1", resolve));
    try {
      const port = (previewServer.address() as { port: number }).port;
      const currentPreview = await fetch(`http://127.0.0.1:${port}/api/account/deletion`, {
        headers: { Cookie: `drevo_session=${activeToken}` },
      });
      assert.equal(currentPreview.status, 200);
      assert.deepEqual(await currentPreview.json(), {
        name: "Private preview name", ownedArchives: 0, sharedArchives: 0,
        canRedactComments: true,
      });
      const stalePreview = fetch(`http://127.0.0.1:${port}/api/account/deletion`, {
        headers: { Cookie: `drevo_session=${token}` },
      });
      await Promise.race([
        authReached,
        stalePreview.then(() => { throw new Error("Deletion preview completed before auth barrier"); }),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(new Error("Deletion preview missed auth barrier")), 30_000);
          timer.unref();
        }),
      ]);
      await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [tokenHash]);
      resumeAuth();
      const response = await stalePreview;
      assert.equal(response.status, 401,
        "revoked session cannot receive a prepared account deletion preview");
      assert.doesNotMatch(await response.text(), /Private preview name|ownedArchives|sharedArchives/);
      console.log("account_deletion_preview_revoke_verified");
    } finally {
      resumeAuth();
      previewServer.closeAllConnections();
      await new Promise<void>((resolve) => previewServer.close(() => resolve()));
      await client.query("DELETE FROM accounts WHERE id=$1", [accountId]);
    }
  }
  for (const path of [
    "/api/health",
    "/api/session",
    "/api/account/capacity",
    "/api/family",
    "/api/ai/chats",
    "/api/documents?limit=20",
    "/api/backups",
    "/api/settings",
    "/api/users?limit=20",
    "/api/audit",
    "/api/shares",
    "/api/admin/ai",
    "/api/admin/research-resources",
    "/api/tree-preferences",
    "/api/people/search?q=Иван",
  ]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, `${path}: ${await response.text()}`);
  }
  const runtimeHttpUsers = await userStore(app.archive.db);
  const tierChange = await fetch(base + "/api/users/reader", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fullAccess: true }),
  });
  assert.equal(tierChange.status, 200, await tierChange.clone().text());
  assert.equal((await tierChange.json()).user.fullAccess, true);
  assert.equal((await runtimeHttpUsers.get("reader"))?.fullAccess, true);
  const mixedTierChange = await fetch(base + "/api/users/reader", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fullAccess: false, role: "admin" }),
  });
  assert.equal(mixedTierChange.status, 400);
  assert.equal((await runtimeHttpUsers.get("reader"))?.fullAccess, true);
  await runtimeHttpUsers.setFullAccess(
    (await runtimeHttpUsers.get("owner"))!,
    "reader",
    false,
  );
  // A page must retain the revision from its REPEATABLE READ snapshot even
  // when another connection commits between checking the token and reading rows.
  const concurrent = await openArchive(source, family);
  const pageBefore = await app.archive.read();
  const overview = await fetch(base + "/api/family?projection=overview").then(
    (r) => r.json(),
  );
  await assertPostgresDemandDetails(base, app.archive, owner.id);
  const peoplePage = app.archive.peoplePage;
  let intervened = false;
  app.archive.peoplePage = async (offset, limit) => {
    if (!intervened) {
      intervened = true;
      const changed = structuredClone(pageBefore.family);
      changed.people[0].biography = "Committed while the page was loading";
      await concurrent.write(changed, pageBefore.revision, owner);
    }
    return await peoplePage(offset, limit);
  };
  try {
    const path =
      base +
      "/api/family?projection=page&collection=people&offset=0&token=" +
      encodeURIComponent(overview.pageToken);
    const response = await fetch(path);
    assert.equal(response.status, 200);
    const page = await response.json();
    assert.equal(
      page.items[0].biography,
      pageBefore.family.people[0].biography,
    );
    assert.equal(page.pageToken, overview.pageToken);
    assert.equal((await fetch(path)).status, 409);
    assert.equal(
      (await app.archive.read()).family.people[0].biography,
      "Committed while the page was loading",
    );
  } finally {
    app.archive.peoplePage = peoplePage;
    await concurrent.close();
  }
  const pdf = new PDFDocument();
  const chunks: Buffer[] = [];
  const pdfReady = new Promise<Buffer>((resolve, reject) => {
    pdf.on("data", (block) => chunks.push(block));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });
  pdf.text("Isolated PostgreSQL document");
  pdf.end();
  const pdfBytes = await pdfReady;
  const uploaded = await fetch(base + "/api/documents", {
    method: "POST",
    headers: {
      "Content-Type": "application/pdf",
      "X-Document-Metadata": encodeURIComponent(
        JSON.stringify({
          title: "Семейная запись",
          personIds: ["person-a"],
          documentType: "metrical record",
          documentDate: "1887",
          place: "Rezh",
          description: "Register page 12",
          provenance: "GASO F6 Op13 D104",
        }),
      ),
    },
    body: new Uint8Array(pdfBytes),
  });
  assert.equal(uploaded.status, 201, await uploaded.text());
  const documents = await fetch(
    base + "/api/documents?q=" + encodeURIComponent("семейная"),
  ).then((r) => r.json());
  assert.equal(documents.total, 1);
  const annotationUrl = `${base}/api/documents/${documents.items[0].id}/annotations`;
  const annotated = await fetch(annotationUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      page: 1,
      x: 0.1,
      y: 0.1,
      width: 0.3,
      height: 0.2,
      text: "Важная запись",
    }),
  });
  assert.equal(annotated.status, 201, await annotated.clone().text());
  const fileResponse = await fetch(base + documents.items[0].url);
  assert.deepEqual(Buffer.from(await fileResponse.arrayBuffer()), pdfBytes);
  const backupCatalogCreated = await fetch(base + "/api/sources", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Источник из бэкапа", documentIds: [documents.items[0].id] }),
  });
  assert.equal(backupCatalogCreated.status, 201, await backupCatalogCreated.clone().text());
  const backupCatalog = (await backupCatalogCreated.json()).source;
  const backupClaimBefore = await app.archive.read();
  const backupClaimFamily = structuredClone(backupClaimBefore.family);
  backupClaimFamily.people.find((person) => person.id === "person-a")!.birthDateClaim = {
    value: "1990", sources: [{ catalogId: backupCatalog.id, title: backupCatalog.title,
      type: "", reference: "", documentId: documents.items[0].id }],
  };
  await app.archive.write(backupClaimFamily, backupClaimBefore.revision);
  const citedDocumentUrl = `${base}/api/documents/${documents.items[0].id}`;
  const citedDetail = await fetch(citedDocumentUrl).then((response) => response.json());
  const citedList = await fetch(base + "/api/documents?limit=20")
    .then((response) => response.json());
  for (const item of [citedDetail, citedList.items.find((entry: { id: string }) =>
    entry.id === documents.items[0].id)]) {
    assert.deepEqual(item.sources.find((source: { title: string }) =>
      source.title === backupCatalog.title)?.assertions, ["Дата рождения"],
    "PostgreSQL list and detail retain the exact claim behind a document citation");
  }
  const fullBackup = await fetch(base + "/api/backup/full");
  assert.equal(fullBackup.status, 200);
  const backupBytes = await fullBackup.arrayBuffer();
  const restoreBytes = Buffer.from(backupBytes);
  // A system copy contains the old membership snapshot. Applying it to this
  // archive must restore tree content without rolling back current access or
  // changing another archive with the same local person IDs.
  const ownMemberships = () => app!.archive.db.prepare("", `SELECT user_id,role,approved,tree_access
    FROM archive_memberships ORDER BY user_id`).all();
  const ownOwner = () => app!.archive.db.prepare("", `SELECT user_id FROM archive_owners`).all();
  const readerBefore = (await ownMemberships()).find((row) => row.user_id === "reader");
  assert.ok(readerBefore, "restore rehearsal requires the existing reader membership");
  const priorReaderRole = String(readerBefore.role);
  const changedReaderRole = priorReaderRole === "reader" ? "researcher" : "reader";
  await app.archive.db.prepare("", "UPDATE archive_memberships SET role=? WHERE user_id='reader'")
    .run(changedReaderRole);
  const changedAfterBackup = await app.archive.read();
  await app.archive.write(
    { ...changedAfterBackup.family, title: "Изменено после системной копии" },
    changedAfterBackup.revision,
  );
  const currentMemberships = await ownMemberships();
  const currentOwner = await ownOwner();
  const neighborState = async () => {
    const neighbor = await openArchive(source, family, "other-archive");
    try {
      return {
        snapshot: await neighbor.read(),
        memberships: await neighbor.db.prepare("", `SELECT user_id,role,approved,tree_access
          FROM archive_memberships ORDER BY user_id`).all(),
        owner: await neighbor.db.prepare("", "SELECT user_id FROM archive_owners").all(),
      };
    } finally {
      await neighbor.close();
    }
  };
  const neighborBeforeRestore = await neighborState();
  const stagingRoot = join(dirname(source), "staging");
  const reservationCount = async () => Number((await app!.archive.db
    .prepare("", "SELECT count(*) AS count FROM platform_upload_reservations")
    .get())?.count || 0);
  const blockRestoreSpace = async (id: string) => {
    // Free space can grow between this fixture and the HTTP request as other CI
    // processes delete files. Reserving the volume's entire capacity guarantees
    // rejection even if every other file disappears; no physical bytes are written.
    const disk = await statfs(stagingRoot);
    const bytes = disk.blocks * disk.bsize;
    assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
    await app!.archive.db.prepare("", `INSERT INTO platform_upload_reservations
      (id,reserved_bytes,expires_ms) VALUES(?,?,?)`).run(id, bytes, Date.now() + 5 * 60_000);
  };
  const firstRestores = restoreStore(app.archive, source);
  const secondRestores = restoreStore(app.archive, source);
  let unblockFirst!: () => void;
  let firstChunkReady!: () => void;
  const firstChunk = new Promise<void>((resolve) => { firstChunkReady = resolve; });
  const firstGate = new Promise<void>((resolve) => { unblockFirst = resolve; });
  let heldPreview: Promise<Awaited<ReturnType<typeof firstRestores.previewStream>>> | undefined;
  const stageNamesBefore = readdirSync(stagingRoot).filter((name) => name.startsWith("restore-"));
  const reservationsBefore = await reservationCount();
  try {
    heldPreview = firstRestores.previewStream(Readable.from((async function* () {
      yield restoreBytes.subarray(0, 1024);
      firstChunkReady();
      await firstGate;
      yield restoreBytes.subarray(1024);
    })()), owner);
    await firstChunk;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await reservationCount() > reservationsBefore) break;
      if (attempt === 99) throw new Error("First restore did not reserve disk space");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // Fill the remaining capacity only after the first stream owns its lease.
    await blockRestoreSpace("restore-preview-blocker");
    await assert.rejects(
      secondRestores.previewStream(Readable.from([restoreBytes]), owner),
      (error: unknown) => error instanceof UploadQuotaError && error.status === 507,
      "a concurrent restore must respect another archive's disk reservation",
    );
    assert.equal(readdirSync(stagingRoot).filter((name) => name.startsWith("restore-")).length,
      stageNamesBefore.length + 1,
      "a rejected preview removes its partial staging directory");
  } finally {
    await app.archive.db.prepare("", "DELETE FROM platform_upload_reservations WHERE id='restore-preview-blocker'").run();
    unblockFirst();
    try {
      const held = await heldPreview;
      if (held) await firstRestores.discard(held.token);
    } finally {
      await firstRestores.close();
      await secondRestores.close();
    }
  }
  assert.deepEqual(readdirSync(stagingRoot).filter((name) => name.startsWith("restore-")), stageNamesBefore);
  assert.equal(await reservationCount(), reservationsBefore, "completed previews release disk reservations");
  const interruptedRestores = restoreStore(app.archive, source);
  try {
    let interruptUpload!: () => void;
    const interruptGate = new Promise<void>((resolve) => { interruptUpload = resolve; });
    const interrupted = interruptedRestores.previewStream(Readable.from((async function* () {
      yield restoreBytes.subarray(0, 1024);
      await interruptGate;
      throw new Error("Interrupted restore stream");
    })()), owner);
    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await reservationCount() > reservationsBefore) break;
        if (attempt === 99) throw new Error("Interrupted restore did not reserve disk space");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    } finally {
      interruptUpload();
    }
    await assert.rejects(
      interrupted,
      /Interrupted restore stream/,
    );
    assert.deepEqual(readdirSync(stagingRoot).filter((name) => name.startsWith("restore-")), stageNamesBefore,
      "an interrupted upload removes its partial stage");
    assert.equal(await reservationCount(), reservationsBefore, "an interrupted upload releases its reservation");
    await assert.rejects(
      interruptedRestores.previewStream(Readable.from([restoreBytes.subarray(0, restoreBytes.length - 1)]), owner),
    );
    assert.deepEqual(readdirSync(stagingRoot).filter((name) => name.startsWith("restore-")), stageNamesBefore,
      "an unpack failure removes its partial stage");
    assert.equal(await reservationCount(), reservationsBefore, "an unpack failure releases its reservation");
  } finally {
    await interruptedRestores.close();
  }
  const preview = await fetch(base + "/api/restore/preview", {
    method: "POST",
    headers: { "X-Drevo-Restore": "1" },
    body: backupBytes,
  });
  assert.equal(preview.status, 200);
  const previewData = await preview.json();
  assert.equal(previewData.documents, 1);
  // PDF metadata warming creates this derived-cache directory asynchronously.
  // Include it in the baseline so the strict rollback checks below compare
  // originals and directories without racing the independent reader worker.
  mkdirSync(join(uploads, ".reader-cache"), { recursive: true });
  const uploadsBefore = readdirSync(uploads).sort();
  await blockRestoreSpace("restore-apply-blocker");
  try {
    const blockedApply = await fetch(base + "/api/restore/apply", {
      method: "POST",
      headers: { "X-Drevo-Restore": "1" },
      body: JSON.stringify({ token: previewData.token, confirm: true }),
    });
    assert.equal(blockedApply.status, 507, await blockedApply.text());
  } finally {
    await app.archive.db.prepare("", "DELETE FROM platform_upload_reservations WHERE id='restore-apply-blocker'").run();
  }
  assert.equal((await app.archive.db.prepare("", "SELECT count(*) AS count FROM workflow_stages WHERE kind='restore' AND token=?").get(previewData.token))?.count, 1,
    "a rejected apply keeps the validated stage available for retry");
  assert.deepEqual(readdirSync(uploads).sort(), uploadsBefore,
    "a rejected apply does not leave partial media copies");
  assert.equal(await reservationCount(), reservationsBefore, "a rejected apply releases its reservation");
  assert.equal(await app.archive.db.prepare("", "SELECT 1 FROM platform_admins WHERE account_id=?").get("local"),
    undefined, "single-user PostgreSQL mode restores without a platform grant row");
  const restore = await fetch(base + "/api/restore/apply", {
    method: "POST",
    headers: { "X-Drevo-Restore": "1" },
    body: JSON.stringify({ token: previewData.token, confirm: true }),
  });
  assert.equal(restore.status, 200, await restore.text());
  assert.equal((await app.archive.read()).family.title, backupClaimFamily.title,
    "restore must recover the selected archive's saved family data");
  assert.deepEqual(await ownMemberships(), currentMemberships,
    "restoring archive data must retain current membership roles, not old backup roles");
  assert.deepEqual(await ownOwner(), currentOwner,
    "restoring archive data must retain the current owner");
  assert.deepEqual(await neighborState(), neighborBeforeRestore,
    "restoring one archive must not change another archive or its rights");
  await app.archive.db.prepare("", "UPDATE archive_memberships SET role=? WHERE user_id='reader'")
    .run(priorReaderRole);
  assert.equal(
    (await (await aiSettingsStore(app.archive.db)).read()).roleProfiles
      .researcher?.pdfEnabled,
    false,
  );
  const afterDocuments = await fetch(base + "/api/documents").then((r) =>
    r.json(),
  );
  assert.equal(afterDocuments.total, 1);
  assert.equal(afterDocuments.items[0].documentType, "metrical record");
  assert.equal(afterDocuments.items[0].provenance, "GASO F6 Op13 D104");
  assert.notEqual(afterDocuments.items[0].id, documents.items[0].id);
  const restoredClaim = (await app.archive.read()).family.people.find((person) => person.id === "person-a")!
    .birthDateClaim?.sources[0];
  assert.equal(restoredClaim?.catalogId, backupCatalog.id);
  assert.equal(restoredClaim?.documentId, afterDocuments.items[0].id);
  const restoredSource = await fetch(base + "/api/sources/" + backupCatalog.id);
  assert.equal(restoredSource.status, 200);
  const restoredCatalog = (await restoredSource.json()).source;
  assert.deepEqual(restoredCatalog.documentIds, [afterDocuments.items[0].id]);
  assert.ok(restoredCatalog.version > backupCatalog.version);
  const staleCatalogEdit = await fetch(base + "/api/sources/" + backupCatalog.id, {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version: backupCatalog.version, title: "Устаревшая правка" }),
  });
  assert.equal(staleCatalogEdit.status, 409);
  const removeBackupClaim = await app.archive.read();
  const withoutBackupClaim = structuredClone(removeBackupClaim.family);
  delete withoutBackupClaim.people.find((person) => person.id === "person-a")!.birthDateClaim;
  await app.archive.write(withoutBackupClaim, removeBackupClaim.revision);
  const removeBackupSource = await fetch(base + "/api/sources/" + backupCatalog.id, {
    method: "DELETE", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version: restoredCatalog.version }),
  });
  assert.equal(removeBackupSource.status, 200, await removeBackupSource.clone().text());
  const restoredAnnotations = await fetch(
    `${base}/api/documents/${afterDocuments.items[0].id}/annotations`,
  ).then((r) => r.json());
  assert.equal(restoredAnnotations.items[0].text, "Важная запись");
  const annotationEditPath = `${base}/api/documents/${afterDocuments.items[0].id}/annotations/${restoredAnnotations.items[0].id}`;
  assert.equal(restoredAnnotations.items[0].canEdit, true);
  const editedAnnotation = await fetch(annotationEditPath, {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expected: "Важная запись", text: "Уточнённая запись" }),
  });
  assert.equal(editedAnnotation.status, 200, await editedAnnotation.clone().text());
  assert.deepEqual((await editedAnnotation.json()).items[0], {
    ...restoredAnnotations.items[0], text: "Уточнённая запись",
  });
  const staleAnnotation = await fetch(annotationEditPath, {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expected: "Важная запись", text: "Устаревшая запись" }),
  });
  assert.equal(staleAnnotation.status, 409);
  assert.deepEqual(
    Buffer.from(
      await (await fetch(base + afterDocuments.items[0].url)).arrayBuffer(),
    ),
    pdfBytes,
  );
  const failedRestores = restoreStore(app.archive, source);
  try {
    const failedStage = await failedRestores.preview(restoreBytes, owner);
    const beforeFailedApply = readdirSync(uploads).sort();
    const originalWrite = app.archive.write;
    app.archive.write = async () => { throw new Error("Simulated restore apply failure"); };
    try {
      await assert.rejects(failedRestores.apply(failedStage.token, owner, async () => {}), /Simulated restore apply failure/);
    } finally {
      app.archive.write = originalWrite;
    }
    assert.deepEqual(readdirSync(uploads).sort(), beforeFailedApply,
      "failed apply rolls back already copied originals");
    assert.equal(await reservationCount(), reservationsBefore,
      "failed apply releases its copy reservation");
    assert.equal((await app.archive.db.prepare("", "SELECT count(*) AS count FROM workflow_stages WHERE token=?")
      .get(failedStage.token))?.count, 1, "failed apply leaves its stage available for retry");
    await failedRestores.discard(failedStage.token);
  } finally {
    await failedRestores.close();
  }
  const documentId = afterDocuments.items[0].id;
  const claimedBefore = await app.archive.read();
  const claimedFamily = structuredClone(claimedBefore.family);
  claimedFamily.people.find((person) => person.id === "person-a")!.birthDateClaim = {
    value: "1990", sources: [{ title: "Метрическая книга", type: "archive",
      reference: "л. 12", documentId, documentPage: 2 }],
  };
  await app.archive.write(claimedFamily, claimedBefore.revision);
  assert.equal((await fetch(base + "/api/documents/" + documentId, { method: "DELETE" })).status,
    409, "a PostgreSQL document cannot be deleted while an exact date cites it");
  const claimUnlink = await fetch(base + "/api/documents/" + documentId, {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ people: { expected: ["person-a"], next: [] } }),
  });
  assert.equal(claimUnlink.status, 409, "a PostgreSQL citation keeps its person association");
  const clearedClaim = await app.archive.read();
  const clearedFamily = structuredClone(clearedClaim.family);
  delete clearedFamily.people.find((person) => person.id === "person-a")!.birthDateClaim;
  await app.archive.write(clearedFamily, clearedClaim.revision);
  const catalogCreated = await fetch(base + "/api/sources", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Метрическая книга", documentIds: [documentId] }),
  });
  assert.equal(catalogCreated.status, 201, await catalogCreated.clone().text());
  const catalogSource = (await catalogCreated.json()).source;
  assert.equal((await fetch(base + "/api/documents/" + documentId, { method: "DELETE" })).status,
    409, "a PostgreSQL catalog attachment keeps the document");
  const catalogDetached = await fetch(base + "/api/sources/" + catalogSource.id, {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version: catalogSource.version, documentIds: [] }),
  });
  assert.equal(catalogDetached.status, 200, await catalogDetached.clone().text());
  const catalogRemoved = await fetch(base + "/api/sources/" + catalogSource.id, {
    method: "DELETE", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version: catalogSource.version + 1 }),
  });
  assert.equal(catalogRemoved.status, 200, await catalogRemoved.clone().text());
  const linkedBefore = await app.archive.read();
  const linkedFamily = structuredClone(linkedBefore.family);
  linkedFamily.people.find((person) => person.id === "person-a")!.sources.push({
    title: "Семейная запись",
    type: "PDF",
    reference: "",
    documentId,
  });
  await app.archive.write(linkedFamily, linkedBefore.revision);
  assert.equal(
    (await fetch(base + "/api/documents/" + documentId, { method: "DELETE" })).status,
    409,
  );
  const unlinkedBefore = await app.archive.read();
  const unlinkedFamily = structuredClone(unlinkedBefore.family);
  unlinkedFamily.people.find((person) => person.id === "person-a")!.sources =
    linkedBefore.family.people.find((person) => person.id === "person-a")!.sources;
  await app.archive.write(unlinkedFamily, unlinkedBefore.revision);
  const deleted = await Promise.all(
    [0, 1].map(() =>
      fetch(base + "/api/documents/" + documentId, { method: "DELETE" }),
    ),
  );
  assert.deepEqual(
    deleted.map((response) => response.status).sort(),
    [200, 404],
  );
  assert.equal(
    Number(
      (await app.archive.db
        .prepare(
          "SELECT count(*) AS n FROM audit_entries WHERE entity='document' AND entity_id=? AND action='Удалён документ'",
          "SELECT count(*) AS n FROM archive_audit_entries WHERE entity='document' AND entity_id=? AND action='Удалён документ'",
        )
        .get(documentId))!.n,
    ),
    1,
  );
  assert.equal(
    (await fetch(base + "/api/documents").then((r) => r.json())).total,
    0,
  );
  const unlinkedUpload = await fetch(base + "/api/documents", {
    method: "POST",
    headers: {
      "Content-Type": "application/pdf",
      "X-Document-Metadata": encodeURIComponent(
        JSON.stringify({
          title: "Документ без привязки",
          personIds: [],
          documentType: "metrical record",
          documentDate: "1887",
          place: "Rezh",
          description: "Register page 12",
          provenance: "GASO F6 Op13 D104",
        }),
      ),
    },
    body: new Uint8Array(pdfBytes),
  });
  assert.equal(unlinkedUpload.status, 201, await unlinkedUpload.clone().text());
  const unlinkedId = (await unlinkedUpload.json()).id;
  const unlinkedDocument = await fetch(base + `/api/documents/${unlinkedId}`).then((r) => r.json());
  assert.deepEqual(unlinkedDocument.people, []);
  assert.equal(unlinkedDocument.provenance, "GASO F6 Op13 D104");
  assert.equal(unlinkedDocument.documentDate, "1887");
  const expectedDetails = {
    title: unlinkedDocument.title,
    documentType: unlinkedDocument.documentType,
    documentDate: unlinkedDocument.documentDate,
    place: unlinkedDocument.place,
    description: unlinkedDocument.description,
    provenance: unlinkedDocument.provenance,
  };
  const updatedDetails = { ...expectedDetails, provenance: "GASO F6 Op13 D105" };
  const updateDocument = () => fetch(base + `/api/documents/${unlinkedId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expected: expectedDetails, next: updatedDetails }),
  });
  assert.equal((await updateDocument()).status, 200);
  assert.equal((await updateDocument()).status, 409);
  assert.equal(
    (await fetch(base + `/api/documents/${unlinkedId}`, { method: "DELETE" }))
      .status,
    200,
  );
  await app.close();
  app = undefined;
  // Local PostgreSQL mode uses the trusted "local" identity without an archive
  // membership row. A completed model answer must still pass the commit guard.
  const localAiKeys = ["YANDEX_AI_API_KEY", "YANDEX_AI_FOLDER_ID",
    "YANDEX_AI_MODEL", "YANDEX_AI_BASE_URL"] as const;
  const savedLocalAiEnvironment = localAiKeys.map((key) => process.env[key]);
  process.env.YANDEX_AI_API_KEY = "local-test-key";
  process.env.YANDEX_AI_FOLDER_ID = "local-test-folder";
  process.env.YANDEX_AI_MODEL = "local-test-model";
  process.env.YANDEX_AI_BASE_URL = "https://local-ai.invalid/v1";
  const localAnswer = "Ответ локального PostgreSQL архива";
  let localModelCalls = 0;
  let localDeletes = 0;
  const localAiFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://local-ai.invalid");
    if (init?.method === "DELETE") {
      assert.equal(url.pathname, "/v1/conversations/local-test-conversation");
      assert.equal((init.headers as Record<string, string>).Authorization, "Api-Key local-test-key");
      localDeletes++;
      return new Response(null, { status: 204 });
    }
    assert.equal(init?.method, "POST");
    if (url.pathname === "/v1/conversations")
      return Response.json({ id: "local-test-conversation" });
    assert.equal(url.pathname, "/v1/responses");
    localModelCalls++;
    return Response.json({ id: "local-test-response", status: "completed",
      output_text: localAnswer, output: [],
      usage: { input_tokens: 1, output_tokens: 1 } });
  };
  try {
    app = await startServer(0, source, true, undefined, localAiFetch);
    assert.equal((await client.query(`SELECT count(*)::int AS n FROM archive_memberships
      WHERE archive_id='runtime-test' AND user_id='local'`)).rows[0].n, 0);
    const localBase = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    const response = await fetch(localBase + "/api/ai/chat", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Проверь локальный архив" }),
    });
    const raw = await response.text();
    assert.equal(response.status, 200, raw);
    const { chatId, answer } = JSON.parse(raw) as { chatId: string; answer: string };
    assert.equal(answer, localAnswer);
    assert.ok(localModelCalls >= 1, "the answer must pass through the fake provider");
    const history = await fetch(localBase + `/api/ai/chats/${chatId}`);
    assert.equal(history.status, 200, await history.clone().text());
    assert.match(await history.text(), /Ответ локального PostgreSQL архива/);
    await verifyAiProviderDeleteRoute(app.archive.db, source, localBase,
      localAiFetch, chatId, () => localDeletes);
    await app.archive.db.prepare("", "DELETE FROM platform_ai_usage WHERE user_id='local'").run();
  } finally {
    await app?.close();
    app = undefined;
    for (const [index, key] of localAiKeys.entries()) {
      const oldValue = savedLocalAiEnvironment[index];
      if (oldValue === undefined) delete process.env[key];
      else process.env[key] = oldValue;
    }
  }
  // Production-style authentication and persisted sessions across restart.
  process.env.PUBLIC_ORIGIN = "https://migration-check.invalid";
  process.env.INITIAL_ADMIN_YANDEX_ID = "owner";
  let releaseAiProvider: (() => void) | undefined;
  let notifyAiProvider: (() => void) | undefined;
  const aiProviderStarted = new Promise<void>((resolve) => { notifyAiProvider = resolve; });
  const aiProviderGate = new Promise<void>((resolve) => { releaseAiProvider = resolve; });
  app = await startServer(0, source, true, undefined, adaptLegacyAiFake(async () => {
    notifyAiProvider?.();
    await aiProviderGate;
    return new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: "Недоступный ответ" } }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "Content-Type": "text/event-stream" } },
    );
  }));
  const securedBase = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  await verifyPlatformConfigurationRevocation(app.archive.db, client);
  const token = newSessionToken();
  await app.archive.db
    .prepare(
      "",
      "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES(?,'reader',?)",
    )
    .run(sessionTokenHash(token), Date.now() + 60000);
  const headers = {
    Cookie: `drevo_session=${token}`,
    Origin: process.env.PUBLIC_ORIGIN,
    "Content-Type": "application/json",
  };
  assert.equal(
    (
      await fetch(securedBase + "/api/session", { headers }).then((r) =>
        r.json(),
      )
    ).user.id,
    "reader",
  );
  await verifySessionDelivery(app.archive.db, client);
  await verifyAccountExportDelivery(app.archive.db);
  await verifyPublicationReadConcurrency(app.archive, uploads);
  assert.equal(await accountAiAccess(app.archive.db, "reader"), false);
  assert.equal(
    (await fetch(securedBase + "/api/ai/status", { headers }).then((r) =>
      r.json(),
    )).enabled,
    false,
  );
  const basicHistoryResponse = await fetch(securedBase + "/api/ai/chats", { headers });
  assert.equal(basicHistoryResponse.status, 200);
  assert.deepEqual((await basicHistoryResponse.json()).chats, []);
  const aiOwnerToken = newSessionToken();
  await app.archive.db
    .prepare(
      "",
      "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES(?,'owner',?)",
    )
    .run(sessionTokenHash(aiOwnerToken), Date.now() + 10 * 60_000);
  const ownerHeaders = {
    ...headers,
    Cookie: `drevo_session=${aiOwnerToken}`,
  };
  await verifyPersonalResearchHttp(securedBase, ownerHeaders, headers);
  await verifyPlatformBackupsHttp(securedBase, ownerHeaders, headers, client);
  await verifyFaceSessionMutation(app.archive, client, process.env.PUBLIC_ORIGIN!, source);
  await verifyPlatformTiers(client, app.archive.db, securedBase,
    process.env.PUBLIC_ORIGIN!, ownerHeaders);
  await verifyDocumentWriteSessionRevocation(app.archive, client,
    securedBase, process.env.PUBLIC_ORIGIN!, uploads);
  await verifyPlatformStaffRoles(client, securedBase,
    ownerHeaders, process.env.PUBLIC_ORIGIN!);
  await verifyAiProviderCleanupStatus(app.archive.db, securedBase, ownerHeaders, headers);
  await verifyAiProviderCleanupRetry(app.archive.db, headers);
  await verifyPlatformAiCleanup(app.archive.db, client, securedBase, process.env.PUBLIC_ORIGIN!);
  // A temporary portrait grant must become a permanent citation reference at
  // attachment time. Removing that last citation must immediately free quota.
  const citationImage = await sharp({ create: { width: 1, height: 1,
    channels: 3, background: "white" } }).png().toBuffer();
  const citationMedia = mediaStore(uploads);
  const citationFile = await citationMedia.addStream(Readable.from([citationImage]), 1024);
  const pendingFile = await citationMedia.addStream(Readable.from([citationImage]), 1024);
  const citationUrl = citationFile.url;
  const pendingUrl = pendingFile.url;
  const beforeCitation = await app.archive.read();
  const mediaBeforeCitation = (await accountCapacity(app.archive.db, "owner")).mediaBytes!;
  await registerMediaUpload(app.archive.db, citationUrl, "owner", citationFile.size);
  await registerMediaUpload(app.archive.db, pendingUrl, "owner", pendingFile.size);
  const withCitation = structuredClone(beforeCitation.family);
  withCitation.people[0].sources.push({
    title: "Citation grant release", type: "archive", reference: "page 1",
    url: `${citationUrl}#page=1`,
  });
  const changeCitation = (before: typeof beforeCitation,
    next: typeof before.family) => fetch(securedBase + "/api/family/changes", {
    method: "POST",
    headers: { ...ownerHeaders, "If-Match": String(before.revision) },
    body: JSON.stringify({ changes: archiveChanges(before.family, next) }),
  });
  const attachedCitation = await changeCitation(beforeCitation, withCitation);
  assert.equal(attachedCitation.status, 200, await attachedCitation.text());
  assert.equal((await app.archive.db.prepare("", "SELECT count(*) AS n FROM media_upload_grants WHERE url=?")
    .get(citationUrl))?.n, 0,
  "attaching a citation releases the temporary upload grant");
  assert.equal((await app.archive.db.prepare("", "SELECT count(*) AS n FROM media_upload_grants WHERE url=?")
    .get(pendingUrl))?.n, 1,
  "an unattached original retains its temporary grant");
  const afterCitation = await app.archive.read();
  const withoutCitation = structuredClone(afterCitation.family);
  withoutCitation.people[0].sources = withoutCitation.people[0].sources.filter(
    (source) => source.url !== `${citationUrl}#page=1`);
  const removedCitation = await changeCitation(afterCitation, withoutCitation);
  assert.equal(removedCitation.status, 200, await removedCitation.text());
  assert.equal((await accountCapacity(app.archive.db, "owner")).mediaBytes,
    mediaBeforeCitation + pendingFile.size,
  "removing the last citation immediately frees its bytes");
  await app.archive.db.prepare("", "DELETE FROM media_upload_grants WHERE url=?")
    .run(pendingUrl);
  await app.archive.db.prepare("", "DELETE FROM media_originals WHERE url=?")
    .run(citationUrl);
  await app.archive.db.prepare("", "DELETE FROM media_originals WHERE url=?")
    .run(pendingUrl);
  // The live citation is gone, but archive history still references this
  // original. Keep it until the outer disposable-directory cleanup: a tree
  // backup must preserve historical evidence, not silently omit missing files.
  assert.equal(existsSync(join(uploads, citationUrl.slice("/media/".length))), true);
  await pendingFile.undo();
  // A scoped AI export awaits the thin visible-ID reader while checking its
  // final scope. Downgrading the account during that await must prevent delivery.
  await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='reader'");
  await client.query(`UPDATE archive_memberships
    SET tree_access='common_ancestors',person_id='person-a'
    WHERE archive_id='runtime-test' AND user_id='reader'`);
  let releaseExportRead!: () => void;
  let reachedExportRead!: () => void;
  const atExportRead = new Promise<void>((resolve) => { reachedExportRead = resolve; });
  const continueExportRead = new Promise<void>((resolve) => { releaseExportRead = resolve; });
  let exportScopeReads = 0;
  const exportArchive = {
    ...app.archive,
    visibleIds: Object.assign(async (user: ArchiveUser) => {
      if (++exportScopeReads === 2) {
        reachedExportRead();
        await continueExportRead;
      }
      return app!.archive.visibleIds(user);
    }, { close: app.archive.visibleIds.close }),
  };
  const exportAi = aiResearchHttp({
    archive: exportArchive,
    auth: await createAuth(await userStore(app.archive.db), app.archive.db,
      process.env.PUBLIC_ORIGIN),
    suggestions: researchSuggestionStore(app.archive.db),
    aiSettings: await aiSettingsStore(app.archive.db),
    usage: aiUsageStore(app.archive.db),
    media: mediaStore(join(dirname(source), "uploads")),
    previewImage: imagePreviews(join(dirname(source), "previews")),
    researchCatalog: researchCatalogStore(app.archive.db),
    publicOrigin: process.env.PUBLIC_ORIGIN,
  });
  const exportServer = createServer((req, res) => {
    void exportAi(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => exportServer.listen(0, "127.0.0.1", resolve));
  try {
    const exportPort = (exportServer.address() as { port: number }).port;
    const pendingExport = fetch(`http://127.0.0.1:${exportPort}/api/ai/export/gedcom?format=gedcom7`,
      { headers });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([atExportRead, new Promise<void>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("AI export did not reach the final scope read")), 10_000);
      })]);
    } finally { clearTimeout(timeout); }
    await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='reader'");
    assert.equal(await accountAiAccess(app.archive.db, "reader"), false);
    releaseExportRead();
    const response = await pendingExport;
    assert.equal(response.status, 403,
      "a tier downgrade during the final scope read must withhold the AI export");
    assert.doesNotMatch(await response.text(), /Тестов|INDI/);
  } finally {
    releaseExportRead();
    await new Promise<void>((resolve) => exportServer.close(() => resolve()));
    await exportAi.close();
    await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='reader'");
    await client.query(`UPDATE archive_memberships
      SET tree_access='all',person_id=NULL
      WHERE archive_id='runtime-test' AND user_id='reader'`);
  }
  await verifyAccountSessionManagement(app.archive.db, securedBase, ownerHeaders, headers);
  await verifyCoreAccountGetRevocation(app.archive, client);
  await verifyPostgresMediaReadDelivery(app.archive, client);
  await verifyMemberPreview(app, client, securedBase, uploads);
  await verifyPostgresScopedCitationMedia(app.archive);
  const generatedChats = aiChatStore(app.archive.db);
  const generatedStore = generatedResearchFileStore(
    app.archive.db, join(dirname(source), "uploads"), generatedChats,
  );
  const stagedUsers = await userStore(app.archive.db);
  // The HTTP permission snapshot can precede an ownership transfer. Revoke
  // must reject the former admin after that transfer commits.
  const staleShareAdmin = await stagedUsers.get("owner");
  assert.equal(staleShareAdmin?.role, "relative");
  assert.equal(staleShareAdmin?.archiveOwner, true);
  const staleShareId = randomUUID();
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  await client.query(
    `INSERT INTO share_links(id,token_hash,title,anchor_id,person_ids,created_at,expires_at,created_by,created_name)
     VALUES($1,$2,'Former owner link','person-a','["person-a"]'::jsonb,$3,$4,'owner','Owner')`,
    [staleShareId, createHash("sha256").update(staleShareId).digest("hex"),
      new Date().toISOString(), new Date(Date.now() + 60_000).toISOString()],
  );
  await client.query("UPDATE archive_owners SET user_id='reader' WHERE archive_id='runtime-test'");
  try {
    const staleAuth = { currentUser: async () => staleShareAdmin } as unknown as Awaited<ReturnType<typeof createAuth>>;
    const handler = adminSharingHttp({
      archive: app.archive,
      auth: staleAuth,
      shares: sharesStore(app.archive.db),
      audit: auditStore(app.archive.db),
      publicOrigin: process.env.PUBLIC_ORIGIN,
    });
    let status = 0;
    const request = { method: "DELETE", headers: { origin: process.env.PUBLIC_ORIGIN } } as unknown as import("node:http").IncomingMessage;
    const response = {
      writeHead(code: number) { status = code; },
      end() {},
    } as unknown as import("node:http").ServerResponse;
    const getRequest = { method: "GET", headers: {} } as unknown as import("node:http").IncomingMessage;
    assert.equal(await handler(getRequest, response,
      new URL("https://mydrevo.org/api/shares")), true);
    assert.equal(status, 403, "the former owner cannot list share metadata after transfer");
    status = 0;
    const invitationHandler = archiveInvitationsHttp(app.archive.db, staleAuth, process.env.PUBLIC_ORIGIN);
    assert.equal(await invitationHandler(getRequest, response,
      new URL("https://mydrevo.org/api/invitations")), true);
    assert.equal(status, 403, "the former owner cannot list invitations after transfer");
    status = 0;
    assert.equal(await handler(request, response,
      new URL(`https://mydrevo.org/api/shares/${staleShareId}`)), true);
    assert.equal(status, 403, "the former owner cannot revoke a share after losing admin rights");
    assert.equal((await client.query("SELECT revoked_at FROM share_links WHERE id=$1", [staleShareId]))
      .rows[0]?.revoked_at, null);
  } finally {
    await client.query("UPDATE archive_owners SET user_id='owner' WHERE archive_id='runtime-test'");
    await client.query("DELETE FROM share_links WHERE id=$1", [staleShareId]);
  }
  // A downgrade can commit while a generated file is staged but not installed.
  // The tier decision must be made under a lock at the install boundary.
  const stagedChat = await generatedChats.create("owner", JSON.stringify(["admin", "all", ""]));
  let reachedInstall!: () => void;
  let releaseInstall!: () => void;
  const atInstall = new Promise<void>((resolve) => { reachedInstall = resolve; });
  const continueInstall = new Promise<void>((resolve) => { releaseInstall = resolve; });
  const stagedStore = generatedResearchFileStore(app.archive.db,
    join(dirname(source), "uploads"), generatedChats,
    { beforeInstall: async () => { reachedInstall(); await continueInstall; } });
  const stagedPath = join(dirname(source), "ai-generated-files", stagedChat.id);
  const stagedSave = stagedStore.save({ ownerId: "owner", chatId: stagedChat.id,
    name: "staged.pdf", contentType: "application/pdf",
    bytes: Buffer.from("%PDF- staged before tier downgrade"),
    expires: Date.now() + 30 * 60_000 }).then(
    (value) => ({ value }), (error: unknown) => ({ error }));
  try {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([atInstall, new Promise<void>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Generated file did not reach install barrier")), 10_000);
      })]);
    } finally { clearTimeout(timeout); }
    assert.equal(readdirSync(stagedPath).length, 1,
      "the file must be staged before access is downgraded");
    await stagedUsers.setFullAccess((await stagedUsers.get("owner"))!, "owner", false);
    assert.equal(await accountAiAccess(app.archive.db, "owner"), false);
    releaseInstall();
    const result = await stagedSave;
    if ("error" in result && !(result.error instanceof ForbiddenError)) throw result.error;
    assert.equal("value" in result ? result.value : null, null,
      "downgrade during staging cannot install a generated file");
    assert.deepEqual(readdirSync(stagedPath), [],
      "rejected installation must also remove its staged bytes");
  } finally {
    releaseInstall();
    await stagedSave;
    await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
    await stagedStore.deleteChat(stagedChat.id).catch(() => {});
    stagedStore.close();
    await generatedChats.delete(stagedChat.id, "owner").catch(() => {});
  }
  // Once admission holds the tier lock, revocation must wait for the short
  // install transaction and then complete without a lock-order deadlock.
  const lockedChat = await generatedChats.create("owner", JSON.stringify(["admin", "all", ""]));
  let reachedTierGate!: () => void;
  let releaseTierGate!: () => void;
  const atTierGate = new Promise<void>((resolve) => { reachedTierGate = resolve; });
  const continueTierGate = new Promise<void>((resolve) => { releaseTierGate = resolve; });
  const lockedStore = generatedResearchFileStore(app.archive.db,
    join(dirname(source), "uploads"), generatedChats,
    { afterTierCheck: async () => { reachedTierGate(); await continueTierGate; } });
  const lockedSave = lockedStore.save({ ownerId: "owner", chatId: lockedChat.id,
    name: "locked.pdf", contentType: "application/pdf",
    bytes: Buffer.from("%PDF- admitted before tier downgrade"),
    expires: Date.now() + 30 * 60_000 }).then(
    (value) => ({ value }), (error: unknown) => ({ error }));
  let downgrade: Promise<{ error?: unknown }> | undefined;
  try {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([atTierGate, new Promise<void>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Generated file did not acquire tier lock")), 10_000);
      })]);
    } finally { clearTimeout(timeout); }
    downgrade = stagedUsers.setFullAccess((await stagedUsers.get("owner"))!, "owner", false)
      .then(() => ({}), (error: unknown) => ({ error }));
    assert.equal(await Promise.race([
      downgrade.then(() => "revoked"),
      new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 100)),
    ]), "waiting", "tier downgrade waits for the installed file's short transaction");
    releaseTierGate();
    const admitted = await lockedSave;
    if ("error" in admitted) throw admitted.error;
    assert.ok(admitted.value, "the file admitted before downgrade is installed");
    const revoked = await downgrade;
    if (revoked.error) throw revoked.error;
    assert.equal(await accountAiAccess(app.archive.db, "owner"), false);
  } finally {
    releaseTierGate();
    await lockedSave;
    await downgrade;
    await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
    await lockedStore.deleteChat(lockedChat.id).catch(() => {});
    lockedStore.close();
    await generatedChats.delete(lockedChat.id, "owner").catch(() => {});
  }
  const generatedChat = await generatedChats.create("owner", JSON.stringify(["admin", "all", ""]));
  const generatedBytes = Buffer.from("%PDF- synthetic private report");
  const generatedLink = await generatedStore.save({
    ownerId: "owner", chatId: generatedChat.id, name: "Проверка.pdf",
    contentType: "application/pdf", bytes: generatedBytes,
    expires: Date.now() + 30 * 60_000,
  });
  assert.ok(generatedLink);
  await generatedChats.append(generatedChat.id, "assistant", "Отчёт готов.", {
    files: [generatedLink], generatedFileMeta: await verifyGeneratedFileCache(
      generatedStore, app.archive.db, join(dirname(source), "uploads"),
      generatedChat.id, generatedLink, generatedBytes,
    ),
  });
  const generatedUrl = securedBase + generatedLink.url;
  const ownGenerated = await fetch(generatedUrl, { headers: ownerHeaders });
  assert.equal(ownGenerated.status, 200, await ownGenerated.clone().text());
  assert.deepEqual(Buffer.from(await ownGenerated.arrayBuffer()), generatedBytes);
  await verifyAiBufferedDelivery(app.archive, client, source, ownerHeaders,
    generatedLink.url, process.env.PUBLIC_ORIGIN!);
  const generatedHistory = await fetch(securedBase + `/api/ai/chats/${generatedChat.id}`,
    { headers: ownerHeaders });
  assert.equal(generatedHistory.status, 200);
  assert.doesNotMatch(await generatedHistory.text(), /ai-generated-files|outside-generated-sentinel/,
    "chat metadata must not disclose physical storage paths");
  assert.equal((await fetch(generatedUrl, { headers })).status, 403,
    "a basic account cannot read another user's generated PDF");
  await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
  assert.equal((await fetch(generatedUrl, { headers: ownerHeaders })).status, 403,
    "downgrading the owner blocks a previously generated file");
  await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
  await client.query("UPDATE archive_memberships SET approved=false WHERE archive_id='runtime-test' AND user_id='owner'");
  assert.ok([401, 403, 404].includes((await fetch(generatedUrl, { headers: ownerHeaders })).status),
    "revoked archive membership cannot read a generated file");
  await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='runtime-test' AND user_id='owner'");
  const generatedId = generatedLink.url.split("/").at(-1)!;
  const generatedPath = join(dirname(source), "ai-generated-files", generatedChat.id, generatedId);
  const symlinkTarget = join(directory, "outside-generated-sentinel");
  writeFileSync(symlinkTarget, Buffer.alloc(generatedBytes.length, 0x58));
  await unlink(generatedPath);
  await symlink(symlinkTarget, generatedPath);
  assert.equal((await fetch(generatedUrl, { headers: ownerHeaders })).status, 404,
    "generated-file reads must refuse a symlink even with matching size");
  assert.equal((await fetch(securedBase + `/api/ai/files/${generatedChat.id}/%2e%2e`,
    { headers: ownerHeaders })).status, 404, "traversal is not a file ID");
  const deletedGenerated = await fetch(securedBase + `/api/ai/chats/${generatedChat.id}`, {
    method: "DELETE", headers: ownerHeaders,
  });
  assert.equal(deletedGenerated.status, 200, await deletedGenerated.clone().text());
  assert.equal((await fetch(generatedUrl, { headers: ownerHeaders })).status, 404);
  assert.equal(existsSync(generatedPath), false, "chat deletion removes generated bytes");
  const orphanChat = await generatedChats.create("owner", JSON.stringify(["admin", "all", ""]));
  const orphanLink = await generatedStore.save({
    ownerId: "owner", chatId: orphanChat.id, name: "orphan.pdf",
    contentType: "application/pdf", bytes: generatedBytes,
    expires: Date.now() + 30 * 60_000,
  });
  assert.ok(orphanLink);
  const orphanPath = join(dirname(source), "ai-generated-files", orphanChat.id,
    orphanLink.url.split("/").at(-1)!);
  await generatedChats.delete(orphanChat.id, "owner");
  const restartedStore = generatedResearchFileStore(
    app.archive.db, join(dirname(source), "uploads"), generatedChats,
  );
  await restartedStore.prune();
  assert.equal(existsSync(orphanPath), false,
    "startup cleanup removes files whose chat was deleted by another process");
  restartedStore.close();
  generatedStore.close();
  await verifyGeneratedFileGlobalCap(app.archive.db, source);
  await client.query(
    "INSERT INTO account_email_credentials(account_id,email,password_hash) VALUES('reader','reader-export@example.invalid','secret-hash-sentinel')",
  );
  await client.query(
    "INSERT INTO account_identities(provider,subject,account_id) VALUES('email','reader-export@example.invalid','reader')",
  );
  const ownerExportChatId = randomUUID();
  const readerExportChatId = randomUUID();
  const staleExportChatId = randomUUID();
  await client.query(
    `INSERT INTO ai_chats(archive_id,id,user_id,access_scope,yandex_conversation_id)
     VALUES('runtime-test',$1,'owner',$4,'remote-conversation-secret'),
           ('runtime-test',$2,'reader',$5,NULL),
           ('runtime-test',$3,'reader','former-scope',NULL)`,
    [ownerExportChatId, readerExportChatId, staleExportChatId,
      JSON.stringify(["admin", "all", ""]), JSON.stringify(["reader", "all", ""])],
  );
  const readerAiAttachmentBytes = Buffer.from("reader-owned-ai-attachment");
  const chatAttachmentExportStore = aiAttachmentStore(
    join(dirname(source), "uploads"), aiChatStore(app.archive.db),
  );
  const [readerAiAttachment, hiddenAiAttachment] = await chatAttachmentExportStore.save(
    readerExportChatId, [{
    name: "research.txt", type: "text/plain", bytes: readerAiAttachmentBytes,
  }, { name: "hidden.txt", type: "text/plain", bytes: Buffer.from("hidden-ai-original") }]);
  assert.equal(existsSync(join(dirname(source), "uploads", "ai-chat-files", readerExportChatId,
    readerAiAttachment.url.split("/").at(-1)!)), true);
  const [staleAiAttachment] = await chatAttachmentExportStore.save(staleExportChatId,
    [{ name: "stale.txt", type: "text/plain", bytes: Buffer.from("former-scope-ai-original") }]);
  const [ownerAiAttachment] = await chatAttachmentExportStore.save(ownerExportChatId,
    [{ name: "owner.txt", type: "text/plain", bytes: Buffer.from("other-account-ai-original") }]);
  await client.query(
    `INSERT INTO ai_chat_messages(archive_id,chat_id,role,content,data)
     VALUES('runtime-test',$1,'user','owner-export-chat-text',$7::jsonb),
           ('runtime-test',$2,'assistant','reader-export-chat-text',$4::jsonb),
           ('runtime-test',$2,'user','hidden-internal-prompt',$5::jsonb),
           ('runtime-test',$3,'user','former-scope-secret',$6::jsonb)`,
    [ownerExportChatId, readerExportChatId, staleExportChatId,
      JSON.stringify({ attachments: [readerAiAttachment] }),
      JSON.stringify({ hidden: true, token: "internal-token", attachments: [hiddenAiAttachment] }),
      JSON.stringify({ attachments: [staleAiAttachment] }),
      JSON.stringify({ attachments: [ownerAiAttachment] })],
  );
  const readerTierBeforeExport = (await client.query(
    "SELECT full_access FROM account_tiers WHERE account_id='reader'",
  )).rows[0].full_access === true;
  const ownerTierBeforeExport = (await client.query(
    "SELECT full_access FROM account_tiers WHERE account_id='owner'",
  )).rows[0].full_access === true;
  await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='reader'");
  const accountExportUrl = securedBase + "/api/account/export";
  assert.equal((await fetch(accountExportUrl)).status, 401);
  assert.equal((await fetch(accountExportUrl, { method: "POST", headers: ownerHeaders })).status, 405);
  try {
  const accountExports = await Promise.all(
    Array.from({ length: 6 }, (_, index) =>
      fetch(accountExportUrl, { headers: index % 2 ? headers : ownerHeaders }),
    ),
  );
  for (const [index, response] of accountExports.entries()) {
    assert.equal(response.status, 200, await response.clone().text());
    assert.match(response.headers.get("content-disposition") || "", /attachment/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const raw = await response.text();
    assert.doesNotMatch(raw, /secret-hash-sentinel|password_hash|token_hash|drevo_session|remote-conversation-secret|hidden-internal-prompt|internal-token|former-scope-secret/);
    assert.equal(raw.includes(readerAiAttachment.url), false,
      "the JSON export identifies the message without exposing its internal download path");
    const exported = JSON.parse(raw);
    assert.equal(exported.format, "drevo-account-data");
    assert.equal(exported.version, 5);
    assert.equal(exported.account.id, index % 2 ? "reader" : "owner");
    assert.equal(exported.account.verifiedEmail, index % 2 ? "reader-export@example.invalid" : null);
    assert.equal(exported.account.identities.some((identity: { provider: string; subject: string }) =>
      identity.provider === "vk" && identity.subject === "42"), false,
    "another account's linked provider subject must not appear in the download");
    if (index % 2)
      assert.deepEqual(exported.account.identities,
        [{ provider: "email", subject: "reader-export@example.invalid" },
          { provider: "yandex", subject: "reader" }],
      "the account download includes only the reader's linked login identifiers");
    assert.deepEqual(exported.archives.map((item: { id: string }) => item.id), ["runtime-test"]);
    assert.equal(exported.archives[0].role, index % 2 ? "reader" : "relative");
    assert.equal(exported.archives[0].owned, index % 2 === 0);
    assert.equal(exported.archives[0].preferences?.colorScheme, index % 2 ? undefined : "white");
    assert.deepEqual(exported.archives[0].ownComments, []);
    const ownAiChats = exported.archives[0].ownAiChats as Array<{ id: string;
      messages: Array<{ id: string; role: string; content: string }> }>;
    assert.ok(ownAiChats.some((chat) => chat.id === (index % 2 ? readerExportChatId : ownerExportChatId)));
    assert.equal(ownAiChats.some((chat) => chat.id === (index % 2 ? ownerExportChatId : readerExportChatId)), false,
      "the account download excludes another account's AI chat");
    assert.deepEqual(ownAiChats.find((chat) => chat.id === (index % 2 ? readerExportChatId : ownerExportChatId))?.messages
      .map((message) => ({ role: message.role, content: message.content })),
    index % 2
      ? [{ role: "assistant", content: "reader-export-chat-text" }]
      : [{ role: "user", content: "owner-export-chat-text" }]);
    assert.equal(typeof ownAiChats.find((chat) => chat.id === readerExportChatId)?.messages[0]?.id,
      index % 2 ? "string" : "undefined",
      "message IDs connect the personal JSON with the attachment ZIP manifest");
  }
  await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='reader'");
  const basicAccountExport = await fetch(accountExportUrl, { headers }).then((response) => response.text());
  assert.equal(JSON.parse(basicAccountExport).archives[0].ownAiChats, null);
  assert.doesNotMatch(basicAccountExport, /reader-export-chat-text/,
    "downgrading the viewer hides existing AI chat content from account export");
  await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='reader'");
  await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
  const basicOwnerExport = await fetch(accountExportUrl, { headers }).then((response) => response.text());
  assert.equal(JSON.parse(basicOwnerExport).archives[0].ownAiChats, null);
  assert.doesNotMatch(basicOwnerExport, /reader-export-chat-text/,
    "downgrading the archive owner also hides AI chats from account export");
  } finally {
    await client.query("UPDATE account_tiers SET full_access=$1 WHERE account_id='owner'", [ownerTierBeforeExport]);
    await client.query("UPDATE account_tiers SET full_access=$1 WHERE account_id='reader'", [readerTierBeforeExport]);
  }
  const oversizedExportChatId = randomUUID();
  try {
    await client.query(
      `INSERT INTO ai_chats(archive_id,id,user_id,access_scope)
       VALUES('runtime-test',$1,'owner',$2)`,
      [oversizedExportChatId, JSON.stringify(["admin", "all", ""])],
    );
    const oversizedContent = "x".repeat(16 * 1024 * 1024 + 1);
    await client.query(
      `INSERT INTO ai_chat_messages(archive_id,chat_id,role,content,data)
       VALUES('runtime-test',$1,'user',$2,'{"hidden":true}'::jsonb)`,
      [oversizedExportChatId, oversizedContent],
    );
    const hiddenOnlyExport = await fetch(accountExportUrl, { headers: ownerHeaders });
    assert.equal(hiddenOnlyExport.status, 200,
      "hidden AI messages do not count toward the visible export limit");
    assert.equal((await hiddenOnlyExport.text()).includes(oversizedContent), false);
    await client.query(
      `INSERT INTO ai_chat_messages(archive_id,chat_id,role,content)
       VALUES('runtime-test',$1,'user',$2)`,
      [oversizedExportChatId, oversizedContent],
    );
    const oversizedExport = await fetch(accountExportUrl, { headers: ownerHeaders });
    assert.equal(oversizedExport.status, 413,
      "the account export rejects visible AI history before materializing an oversized JSON response");
    const oversizedError = await oversizedExport.json();
    assert.equal(oversizedError.error,
      "Экспорт не сформирован: история ИИ превышает текущий лимит. Данные не изменены.");
    assert.doesNotMatch(JSON.stringify(oversizedError), /\d+ МиБ|x{100}|bytes/i,
      "the size response does not reveal the content or byte count");
    const oversizedAuth = await createAuth(
      await userStore(app.archive.db), app.archive.db, process.env.PUBLIC_ORIGIN,
    );
    const revokedOversizedToken = newSessionToken();
    const revokedOversizedHash = sessionTokenHash(revokedOversizedToken);
    await client.query(
      "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'owner',$2)",
      [revokedOversizedHash, Date.now() + 60_000],
    );
    let revokeOversizedSession = false;
    const oversizedEndpoint = accountDataExportHttp(app.archive.db, oversizedAuth, async () => {
      if (revokeOversizedSession)
        await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [revokedOversizedHash]);
      else
        await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
    });
    const oversizedServer = createServer((req, res) => {
      void oversizedEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => oversizedServer.listen(0, "127.0.0.1", resolve));
    try {
      const oversizedUrl = `http://127.0.0.1:${(oversizedServer.address() as { port: number }).port}/api/account/export`;
      const tierChanged = await fetch(oversizedUrl, { headers: ownerHeaders });
      assert.equal(tierChanged.status, 409,
        "a downgrade after the size preflight cannot reveal the AI history size");
      await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
      revokeOversizedSession = true;
      const sessionChanged = await fetch(oversizedUrl, {
        headers: { Cookie: `drevo_session=${revokedOversizedToken}` },
      });
      assert.equal(sessionChanged.status, 401,
        "a revoked session after the size preflight cannot receive the 413 hint");
    } finally {
      oversizedServer.closeAllConnections();
      await new Promise<void>((resolve) => oversizedServer.close(() => resolve()));
    }
    await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='reader'");
    assert.equal((await fetch(accountExportUrl, { headers })).status, 200,
      "another account's oversized chat cannot block this account's export");
    await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
    const downgradedExport = await fetch(accountExportUrl, { headers: ownerHeaders });
    assert.equal(downgradedExport.status, 200,
      "a downgraded account does not inspect inaccessible AI history");
    assert.equal((await downgradedExport.json()).archives[0].ownAiChats, null);
  } finally {
    await client.query("UPDATE account_tiers SET full_access=$1 WHERE account_id='owner'", [ownerTierBeforeExport]);
    await client.query("UPDATE account_tiers SET full_access=$1 WHERE account_id='reader'", [readerTierBeforeExport]);
    await client.query("DELETE FROM ai_chats WHERE archive_id='runtime-test' AND id=$1", [oversizedExportChatId]);
  }
  const manyMessagesChatId = randomUUID();
  try {
    await client.query(
      `INSERT INTO ai_chats(archive_id,id,user_id,access_scope)
       VALUES('runtime-test',$1,'owner',$2)`,
      [manyMessagesChatId, JSON.stringify(["admin", "all", ""])],
    );
    await client.query(
      `INSERT INTO ai_chat_messages(archive_id,chat_id,role,content,data)
       SELECT 'runtime-test',$1,'user','','{"hidden":true}'::jsonb
       FROM generate_series(1,50001)`,
      [manyMessagesChatId],
    );
    const hiddenCountExport = await fetch(accountExportUrl, { headers: ownerHeaders });
    assert.equal(hiddenCountExport.status, 200,
      "hidden messages do not consume the visible AI message count");
    const hiddenCountChats = (await hiddenCountExport.json()).archives[0].ownAiChats;
    assert.deepEqual(hiddenCountChats.find((chat: { id: string }) =>
      chat.id === manyMessagesChatId).messages, []);
    await client.query(
      `UPDATE ai_chat_messages SET data='{}'::jsonb
       WHERE archive_id='runtime-test' AND chat_id=$1`,
      [manyMessagesChatId],
    );
    const manyMessagesExport = await fetch(accountExportUrl, { headers: ownerHeaders });
    assert.equal(manyMessagesExport.status, 413,
      "50,001 empty visible AI messages cannot bypass the byte preflight");
    assert.equal((await manyMessagesExport.json()).error,
      "Экспорт не сформирован: история ИИ превышает текущий лимит. Данные не изменены.");
  } finally {
    await client.query("DELETE FROM ai_chats WHERE archive_id='runtime-test' AND id=$1", [manyMessagesChatId]);
  }
  assert.equal((await fetch(accountExportUrl, { headers: ownerHeaders })).status, 200,
    "ordinary account export remains available after the large history is removed");
  const revokedExportToken = newSessionToken();
  const revokedExportHash = sessionTokenHash(revokedExportToken);
  await client.query(
    "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'reader',$2)",
    [revokedExportHash, Date.now() + 60_000],
  );
  const revokedExportAuth = await createAuth(
    await userStore(app.archive.db), app.archive.db, process.env.PUBLIC_ORIGIN,
  );
  let exportPrepared = false;
  const revokedExportEndpoint = accountDataExportHttp(
    app.archive.db, revokedExportAuth, async () => {
      exportPrepared = true;
      await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [revokedExportHash]);
    },
  );
  const revokedExportServer = createServer((req, res) => {
    void revokedExportEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => revokedExportServer.listen(0, "127.0.0.1", resolve));
  try {
    const revokedExportPort = (revokedExportServer.address() as { port: number }).port;
    const response = await fetch(
      `http://127.0.0.1:${revokedExportPort}/api/account/export`,
      { headers: { Cookie: `drevo_session=${revokedExportToken}` } },
    );
    assert.equal(exportPrepared, true, "session is revoked after the export snapshot");
    assert.equal(response.status, 401, "revoked session cannot download prepared account data");
    assert.doesNotMatch(await response.text(), /reader-export@example.invalid|drevo-account-data/);
  } finally {
    await new Promise<void>((resolve) => revokedExportServer.close(() => resolve()));
  }
  await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='reader'");
  const tierExportAuth = await createAuth(
    await userStore(app.archive.db), app.archive.db, process.env.PUBLIC_ORIGIN,
  );
  let tierChangedAfterRead = false;
  const tierExportEndpoint = accountDataExportHttp(
    app.archive.db, tierExportAuth, async () => {
      await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='reader'");
      tierChangedAfterRead = true;
    },
  );
  const tierExportServer = createServer((req, res) => {
    void tierExportEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => tierExportServer.listen(0, "127.0.0.1", resolve));
  try {
    const tierExportPort = (tierExportServer.address() as { port: number }).port;
    const response = await fetch(
      `http://127.0.0.1:${tierExportPort}/api/account/export`,
      { headers },
    );
    assert.equal(tierChangedAfterRead, true);
    assert.equal(response.status, 409,
      "a tier downgrade after preparing a chat export prevents delivery");
    assert.doesNotMatch(await response.text(), /reader-export-chat-text/);
  } finally {
    await client.query("UPDATE account_tiers SET full_access=$1 WHERE account_id='reader'", [readerTierBeforeExport]);
    await new Promise<void>((resolve) => tierExportServer.close(() => resolve()));
  }
  const deliveryToken = newSessionToken();
  const deliveryHash = sessionTokenHash(deliveryToken);
  await client.query(
    "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'reader',$2)",
    [deliveryHash, Date.now() + 60_000],
  );
  const deliverySnapshot = await accountDataExport(app.archive.db).read("reader");
  assert.ok(deliverySnapshot);
  assert.ok(deliverySnapshot.accessScopes.some((scope) => scope.archiveId === "runtime-test"),
    "even an unapproved archive represented in the account JSON has a delivery scope");
  let reachDelivery!: () => void;
  let releaseDelivery!: () => void;
  const deliveryReached = new Promise<void>((resolve) => { reachDelivery = resolve; });
  const deliveryGate = new Promise<void>((resolve) => { releaseDelivery = resolve; });
  const delivering = accountDataExport(app.archive.db).deliverWithCurrentSession(
    "reader", deliveryHash, deliverySnapshot.accessScopes,
    async () => { reachDelivery(); await deliveryGate; },
  );
  const revokingClient = new pg.Client();
  try {
    await deliveryReached;
    await revokingClient.connect();
    const revokerPid = (await revokingClient.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const revocation = revokingClient.query(
      "DELETE FROM account_sessions WHERE token_hash=$1", [deliveryHash],
    );
    let blocked = false;
    for (let attempt = 0; attempt < 100 && !blocked; attempt++) {
      const lock = await client.query(
        "SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked", [revokerPid],
      );
      blocked = lock.rows[0].blocked === true;
      if (!blocked) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(blocked, true, "logout waits while the account export is handed off");
    releaseDelivery();
    assert.equal(await delivering, "sent");
    assert.equal((await revocation).rowCount, 1);
    assert.equal(await accountDataExport(app.archive.db).deliverWithCurrentSession(
      "reader", deliveryHash, deliverySnapshot.accessScopes, () => {
        throw new Error("a revoked session must not reach delivery");
      },
    ), "session-expired");
  } finally {
    releaseDelivery();
    await delivering.catch(() => {});
    await revokingClient.end().catch(() => {});
  }
  const scopeLockToken = newSessionToken();
  const scopeLockHash = sessionTokenHash(scopeLockToken);
  await client.query(
    "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'reader',$2)",
    [scopeLockHash, Date.now() + 60_000],
  );
  let reachScopeDelivery!: () => void;
  let releaseScopeDelivery!: () => void;
  const scopeDeliveryReached = new Promise<void>((resolve) => { reachScopeDelivery = resolve; });
  const scopeDeliveryGate = new Promise<void>((resolve) => { releaseScopeDelivery = resolve; });
  const scopeDelivery = accountDataExport(app.archive.db).deliverWithCurrentSession(
    "reader", scopeLockHash, deliverySnapshot.accessScopes,
    async () => { reachScopeDelivery(); await scopeDeliveryGate; },
  );
  const membershipWriter = new pg.Client();
  const revisionWriter = new pg.Client();
  const ownerWriter = new pg.Client();
  try {
    await scopeDeliveryReached;
    await membershipWriter.connect();
    await revisionWriter.connect();
    await ownerWriter.connect();
    const membershipPid = (await membershipWriter.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const revisionPid = (await revisionWriter.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const ownerPid = (await ownerWriter.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    await membershipWriter.query("BEGIN");
    await revisionWriter.query("BEGIN");
    await ownerWriter.query("BEGIN");
    await membershipWriter.query("SELECT set_config('drevo.archive_id','runtime-test',true)");
    await revisionWriter.query("SELECT set_config('drevo.archive_id','runtime-test',true)");
    await ownerWriter.query("SELECT set_config('drevo.archive_id','runtime-test',true)");
    const changeMembership = membershipWriter.query(
      "UPDATE archive_memberships SET role=role WHERE archive_id='runtime-test' AND user_id='reader'",
    );
    const changeRevision = revisionWriter.query(
      "UPDATE archives SET revision=revision+1 WHERE id='runtime-test'",
    );
    const lockOwner = ownerWriter.query(
      "SELECT user_id FROM archive_owners WHERE archive_id='runtime-test' FOR UPDATE",
    );
    let allBlocked = false;
    for (let attempt = 0; attempt < 100 && !allBlocked; attempt++) {
      const locks = await client.query(
        `SELECT cardinality(pg_blocking_pids($1)) > 0 AS membership_blocked,
                cardinality(pg_blocking_pids($2)) > 0 AS revision_blocked,
                cardinality(pg_blocking_pids($3)) > 0 AS owner_blocked`,
        [membershipPid, revisionPid, ownerPid],
      );
      allBlocked = locks.rows[0].membership_blocked === true &&
        locks.rows[0].revision_blocked === true && locks.rows[0].owner_blocked === true;
      if (!allBlocked) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(allBlocked, true,
      "membership, owner, and graph changes wait for the final export handoff");
    releaseScopeDelivery();
    assert.equal(await scopeDelivery, "sent");
    assert.equal((await changeMembership).rowCount, 1);
    assert.equal((await changeRevision).rowCount, 1);
    assert.equal((await lockOwner).rowCount, 1);
  } finally {
    releaseScopeDelivery();
    await scopeDelivery.catch(() => {});
    await membershipWriter.query("ROLLBACK").catch(() => {});
    await revisionWriter.query("ROLLBACK").catch(() => {});
    await ownerWriter.query("ROLLBACK").catch(() => {});
    await membershipWriter.end().catch(() => {});
    await revisionWriter.end().catch(() => {});
    await ownerWriter.end().catch(() => {});
  }
  await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [scopeLockHash]);
  const deletionOrderToken = newSessionToken();
  const deletionOrderHash = sessionTokenHash(deletionOrderToken);
  await client.query(
    "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'reader',$2)",
    [deletionOrderHash, Date.now() + 60_000],
  );
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('drevo.account_id','reader',true)");
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',true)");
    await client.query(
      "SELECT token_hash FROM account_sessions WHERE token_hash=$1 FOR UPDATE",
      [deletionOrderHash],
    );
    assert.equal(await accountDataExport(app.archive.db).deliverWithCurrentSession(
      "reader", deletionOrderHash, deliverySnapshot.accessScopes, () => {
        throw new Error("a deletion-held session must not reach delivery");
      },
    ), "access-busy", "export releases archive locks while account deletion holds the session");
    assert.equal((await client.query(
      "SELECT id FROM archives WHERE id='runtime-test' FOR UPDATE NOWAIT",
    )).rowCount, 1, "account deletion can acquire the archive after the export backs off");
  } finally {
    await client.query("ROLLBACK");
  }
  assert.equal(await accountDataExport(app.archive.db).deliverWithCurrentSession(
    "reader", deletionOrderHash, deliverySnapshot.accessScopes, () => {},
  ), "sent", "the same export can be retried after the other transaction releases its locks");
  await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [deletionOrderHash]);
  const chatToDeleteAfterDowngrade = await aiChatStore(app.archive.db).create("owner", "[]");
  const aiOwner = await (await userStore(app.archive.db)).get("owner");
  assert.ok(aiOwner);
  const delayedChat = await aiChatStore(app.archive.db).create("owner",
    aiChatAccessScope(aiOwner));
  await aiChatStore(app.archive.db).append(delayedChat.id, "assistant", "downgrade-private-answer");
  const visibleBeforeDowngrade = await fetch(
    securedBase + `/api/ai/chats/${delayedChat.id}`, { headers: ownerHeaders },
  );
  assert.equal(visibleBeforeDowngrade.status, 200);
  assert.match(await visibleBeforeDowngrade.text(), /downgrade-private-answer/);
  const delayedAuth = await createAuth(await userStore(app.archive.db), app.archive.db,
    process.env.PUBLIC_ORIGIN);
  let downgradedBeforeDelivery = false;
  const delayedAi = aiResearchHttp({
    archive: app.archive,
    auth: delayedAuth,
    suggestions: researchSuggestionStore(app.archive.db),
    aiSettings: await aiSettingsStore(app.archive.db),
    usage: aiUsageStore(app.archive.db),
    media: mediaStore(join(dirname(source), "uploads")),
    previewImage: imagePreviews(join(dirname(source), "previews")),
    researchCatalog: researchCatalogStore(app.archive.db),
    publicOrigin: process.env.PUBLIC_ORIGIN,
    beforeChatDelivery: async () => {
      await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
      downgradedBeforeDelivery = true;
    },
  });
  const delayedServer = createServer((req, res) => {
    void delayedAi(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => delayedServer.listen(0, "127.0.0.1", resolve));
  try {
    const delayedPort = (delayedServer.address() as { port: number }).port;
    const response = await fetch(
      `http://127.0.0.1:${delayedPort}/api/ai/chats/${delayedChat.id}`,
      { headers: ownerHeaders },
    );
    assert.equal(downgradedBeforeDelivery, true);
    assert.equal(response.status, 403,
      "a tier downgrade after loading messages blocks the old answer");
    assert.doesNotMatch(await response.text(), /downgrade-private-answer/);
  } finally {
    await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
    await aiChatStore(app.archive.db).delete(delayedChat.id, "owner");
    await new Promise<void>((resolve) => delayedServer.close(() => resolve()));
    await delayedAi.close();
  }
  // A final identity check is insufficient if the session or membership can
  // be revoked after writeHead and before a private chat response is ended.
  await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='reader'");
  const chatReader = await (await userStore(app.archive.db)).get("reader");
  assert.ok(chatReader);
  const privateChat = await aiChatStore(app.archive.db).create("reader",
    aiChatAccessScope(chatReader));
  await aiChatStore(app.archive.db).append(privateChat.id, "user", "private-chat-title-marker");
  await aiChatStore(app.archive.db).append(privateChat.id, "assistant", "private-chat-answer-marker");
  const chatReadAuth = await createAuth(await userStore(app.archive.db), app.archive.db,
    process.env.PUBLIC_ORIGIN);
  const chatBarrierTimeout = (message: string) => new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), 10_000);
    timer.unref();
  });
  const raceChatDelivery = async (path: string, readHeaders: typeof headers,
    revoke: () => Promise<Response>, expectedBody: RegExp, nextStatus: number) => {
    let reached!: () => void, release!: () => void;
    const atEnd = new Promise<void>((resolve) => { reached = resolve; });
    const endGate = new Promise<void>((resolve) => { release = resolve; });
    const handler = aiResearchHttp({
      archive: app!.archive, auth: chatReadAuth,
      suggestions: researchSuggestionStore(app!.archive.db),
      aiSettings: await aiSettingsStore(app!.archive.db),
      usage: aiUsageStore(app!.archive.db),
      media: mediaStore(join(dirname(source), "uploads")),
      previewImage: imagePreviews(join(dirname(source), "previews")),
      researchCatalog: researchCatalogStore(app!.archive.db),
      publicOrigin: process.env.PUBLIC_ORIGIN,
    });
    const server = createServer((req, res) => {
      if (req.method === "GET" && req.url === path) {
        const end = res.end.bind(res);
        res.end = ((body: string) => {
          reached();
          void endGate.then(() => end(body));
          return res;
        }) as typeof res.end;
      }
      void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const localBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const pending = fetch(localBase + path, { headers: readHeaders });
    let revoking: Promise<Response> | undefined;
    try {
      await Promise.race([atEnd, chatBarrierTimeout("AI chat GET missed response barrier")]);
      revoking = revoke();
      const revokeOrder = await Promise.race([revoking.then(() => "completed"),
        new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 250))]);
      release();
      const response = await pending;
      assert.equal(response.status, 200);
      assert.match(await response.text(), expectedBody);
      assert.equal(revokeOrder, "waiting",
        "a completed revocation must not precede private chat bytes");
      assert.equal((await revoking).status, 200);
      assert.equal((await fetch(localBase + path, { headers: readHeaders })).status, nextStatus);
    } finally {
      release();
      server.closeAllConnections();
      await pending.catch(() => {});
      await revoking?.catch(() => {});
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await handler.close();
    }
  };
  try {
    const chatSessionToken = newSessionToken();
    const chatSessionHash = sessionTokenHash(chatSessionToken);
    await client.query("INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'reader',$2)",
      [chatSessionHash, Date.now() + 60_000]);
    const chatSessionHeaders = { ...headers, Cookie: `drevo_session=${chatSessionToken}` };
    await raceChatDelivery(`/api/ai/chats/${privateChat.id}`, chatSessionHeaders,
      () => fetch(securedBase + "/auth/logout", {
        method: "POST", headers: chatSessionHeaders,
      }), /private-chat-answer-marker/, 401);
    await raceChatDelivery("/api/ai/chats", headers,
      () => fetch(securedBase + "/api/users/reader", {
        method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
      }), /private-chat-title-marker/, 403);
    await client.query(`UPDATE archive_memberships SET approved=true
      WHERE archive_id='runtime-test' AND user_id='reader'`);
    for (const closeReason of ["abort", "timeout"] as const) {
      let reached!: () => void;
      const atEnd = new Promise<void>((resolve) => { reached = resolve; });
      const handler = aiResearchHttp({
        archive: app.archive, auth: chatReadAuth,
        suggestions: researchSuggestionStore(app.archive.db),
        aiSettings: await aiSettingsStore(app.archive.db),
        usage: aiUsageStore(app.archive.db),
        media: mediaStore(join(dirname(source), "uploads")),
        previewImage: imagePreviews(join(dirname(source), "previews")),
        researchCatalog: researchCatalogStore(app.archive.db),
        publicOrigin: process.env.PUBLIC_ORIGIN,
      });
      let stallNextChat = true;
      const server = createServer((req, res) => {
        if (stallNextChat && req.method === "GET" &&
            req.url === `/api/ai/chats/${privateChat.id}`) {
          stallNextChat = false;
          const end = res.end.bind(res);
          res.end = ((body: string) => {
            reached();
            const timer = setTimeout(() => end(body), 20_000);
            timer.unref();
            res.once("close", () => clearTimeout(timer));
            return res;
          }) as typeof res.end;
        }
        void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
          .catch((error) => { res.destroy(error); });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const localBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const controller = new AbortController();
      const pending = fetch(localBase + `/api/ai/chats/${privateChat.id}`,
        { headers, signal: controller.signal }).then((response) => response.text());
      try {
        await Promise.race([atEnd, chatBarrierTimeout("AI chat GET missed close barrier")]);
        if (closeReason === "abort") controller.abort();
        await assert.rejects(Promise.race([pending,
          chatBarrierTimeout("AI chat delivery did not close")]),
        "a closed AI chat response must reject rather than hang");
        const revokeAfterClose = await fetch(securedBase + "/api/users/reader", {
          method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
        });
        assert.equal(revokeAfterClose.status, 200,
          `${closeReason} must release the AI chat delivery lock`);
        assert.equal((await fetch(localBase + `/api/ai/chats/${privateChat.id}`,
          { headers })).status, 403);
      } finally {
        controller.abort();
        server.closeAllConnections();
        await pending.catch(() => {});
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await handler.close();
        await client.query(`UPDATE archive_memberships SET approved=true
          WHERE archive_id='runtime-test' AND user_id='reader'`);
      }
    }
    console.log("runtime_ai_chat_read_delivery_revocation_ok");
  } finally {
    await client.query(`UPDATE archive_memberships SET approved=true
      WHERE archive_id='runtime-test' AND user_id='reader'`);
    await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='reader'");
    await aiChatStore(app.archive.db).delete(privateChat.id, "reader");
  }
  const aiKeys = ["YANDEX_AI_API_KEY", "YANDEX_AI_FOLDER_ID", "YANDEX_AI_MODEL"] as const;
  const previousAiEnvironment = aiKeys.map((key) => process.env[key]);
  process.env.YANDEX_AI_API_KEY = "test-key";
  process.env.YANDEX_AI_FOLDER_ID = "folder-1";
  process.env.YANDEX_AI_MODEL = "yandexgpt/rc";
  try {
    let notifyVisionPreparation!: () => void;
    let releaseVisionPreparation!: () => void;
    const visionPreparationStarted = new Promise<void>((resolve) => { notifyVisionPreparation = resolve; });
    const visionPreparationGate = new Promise<void>((resolve) => { releaseVisionPreparation = resolve; });
    const visionBudget = preparationAdmission();
    let visionProviderCalls = 0;
    let visionSubmissions = 0;
    const visionAi = aiResearchHttp({
      archive: app.archive,
      auth: await createAuth(await userStore(app.archive.db), app.archive.db,
        process.env.PUBLIC_ORIGIN),
      suggestions: researchSuggestionStore(app.archive.db),
      aiSettings: await aiSettingsStore(app.archive.db),
      usage: aiUsageStore(app.archive.db),
      media: mediaStore(join(dirname(source), "uploads")),
      previewImage: imagePreviews(join(dirname(source), "previews")),
      researchCatalog: researchCatalogStore(app.archive.db),
      publicOrigin: process.env.PUBLIC_ORIGIN,
      preparation: {
        ...visionBudget,
        acquire: async (weight, signal) => {
          // HTTP admission has already released its smaller AI lease. Pause the
          // actual image-preparation stage, before any image reaches a model.
          if (weight === PREPARATION_BYTES.image) {
            notifyVisionPreparation();
            await visionPreparationGate;
          }
          return visionBudget.acquire(weight, signal);
        },
      },
      fetcher: async (url) => {
        visionProviderCalls++;
        if (String(url).endsWith("/chat/completions")) {
          visionSubmissions++;
          return Response.json({ choices: [{ message: { content: "private image analysis" } }] });
        }
        throw new Error(`Unexpected provider call: ${url}`);
      },
    });
    const visionServer = createServer((req, res) => {
      void visionAi(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => visionServer.listen(0, "127.0.0.1", resolve));
    let readingImage: Promise<Response> | undefined;
    try {
      const image = await sharp({
        create: { width: 2, height: 2, channels: 3, background: "white" },
      }).png().toBuffer();
      const visionPort = (visionServer.address() as { port: number }).port;
      readingImage = fetch(`http://127.0.0.1:${visionPort}/api/ai/chat`, {
        method: "POST", headers: ownerHeaders,
        body: JSON.stringify({ message: "Опиши приложенное фото", attachments: [
          { name: "photo.png", data: image.toString("base64") },
        ] }),
      });
      await Promise.race([visionPreparationStarted, readingImage.then(async (early) => {
        throw new Error(`Vision stopped before image preparation: ${early.status} ${await early.clone().text()}`);
      }), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Vision image preparation did not start")), 15_000))]);
      assert.equal(visionProviderCalls, 0, "image preparation must precede all provider calls");
      await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
      releaseVisionPreparation();
      const blockedVision = await readingImage;
      assert.equal(blockedVision.status, 403, await blockedVision.clone().text());
      assert.equal(visionSubmissions, 0,
        "a downgraded account cannot submit its image after queued image preparation");
      assert.equal(visionProviderCalls, 0, "revocation must prevent paid calls and outbound image data");
      assert.equal(visionBudget.diagnostics().active, 0, "revocation must release the preparation lease");
      assert.equal(visionBudget.diagnostics().queued, 0);
    } finally {
      releaseVisionPreparation();
      await readingImage?.catch(() => {});
      await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
      await new Promise<void>((resolve) => visionServer.close(() => resolve()));
      await visionAi.close();
      visionBudget.close();
      await visionBudget.drain();
    }

    let reachedAttachmentCommit!: () => void;
    let releaseAttachmentCommit!: () => void;
    const attachmentStaged = new Promise<void>((resolve) => { reachedAttachmentCommit = resolve; });
    const attachmentGate = new Promise<void>((resolve) => { releaseAttachmentCommit = resolve; });
    const attachmentRoot = mkdtempSync(join(tmpdir(), "drevo-ai-attachment-tier-"));
    let attachmentProviderCalls = 0;
    const attachmentAi = aiResearchHttp({
      archive: app.archive,
      auth: await createAuth(await userStore(app.archive.db), app.archive.db,
        process.env.PUBLIC_ORIGIN),
      suggestions: researchSuggestionStore(app.archive.db),
      aiSettings: await aiSettingsStore(app.archive.db),
      usage: aiUsageStore(app.archive.db),
      media: mediaStore(join(dirname(source), "uploads")),
      previewImage: imagePreviews(join(dirname(source), "previews")),
      researchCatalog: researchCatalogStore(app.archive.db),
      publicOrigin: process.env.PUBLIC_ORIGIN,
      uploadsDirectory: join(attachmentRoot, "uploads"),
      beforeAttachmentCommit: async () => {
        reachedAttachmentCommit();
        await attachmentGate;
      },
      fetcher: async () => { attachmentProviderCalls++; throw new Error("AI provider must not run after downgrade"); },
    });
    const attachmentServer = createServer((req, res) => {
      void attachmentAi(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => attachmentServer.listen(0, "127.0.0.1", resolve));
    const attachmentMessage = "attachment tier race sentinel";
    const attachmentChatsBefore = new Set((await client.query(
      "SELECT id FROM ai_chats WHERE user_id='owner'",
    )).rows.map((row) => row.id as string));
    try {
      const port = (attachmentServer.address() as { port: number }).port;
      const request = fetch(`http://127.0.0.1:${port}/api/ai/chat`, {
        method: "POST", headers: ownerHeaders,
        body: JSON.stringify({ message: attachmentMessage, attachments: [{
          name: "evidence.txt", data: Buffer.from("private attachment before tier downgrade").toString("base64"),
        }] }),
      });
      await Promise.race([attachmentStaged, request.then(async (early) => {
        throw new Error(`Attachment stopped before save barrier: ${early.status} ${await early.clone().text()}`);
      }), new Promise<never>((_, reject) => setTimeout(() =>
        reject(new Error("AI attachment did not reach save barrier")), 15_000))]);
      const filesRoot = join(attachmentRoot, "uploads", "ai-chat-files");
      assert.equal(readdirSync(filesRoot, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile()).length, 1,
      "the attachment is physically staged before tier downgrade");
      await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
      assert.equal(await accountAiAccess(app.archive.db, "owner"), false);
      releaseAttachmentCommit();
      const denied = await request;
      assert.equal(denied.status, 403, await denied.clone().text());
      assert.equal(attachmentProviderCalls, 0);
      assert.equal(readdirSync(filesRoot, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile()).length, 0,
      "downgrade during attachment save cannot retain private bytes");
      assert.equal(Number((await client.query(
        "SELECT count(*) AS n FROM ai_chat_messages WHERE content=$1", [attachmentMessage],
      )).rows[0].n), 0,
      "downgrade during attachment save cannot append the user message");
    } finally {
      releaseAttachmentCommit();
      await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
      const newChats = (await client.query("SELECT id FROM ai_chats WHERE user_id='owner'"))
        .rows.map((row) => row.id as string).filter((id) => !attachmentChatsBefore.has(id));
      for (const chatId of newChats) await aiChatStore(app.archive.db).delete(chatId, "owner");
      await new Promise<void>((resolve) => attachmentServer.close(() => resolve()));
      await attachmentAi.close();
      rmSync(attachmentRoot, { recursive: true, force: true });
    }

    let notifyToolCatalog!: () => void;
    let releaseToolCatalog!: () => void;
    const toolCatalogStarted = new Promise<void>((resolve) => { notifyToolCatalog = resolve; });
    const toolCatalogGate = new Promise<void>((resolve) => { releaseToolCatalog = resolve; });
    const toolFilesRoot = mkdtempSync(join(tmpdir(), "drevo-ai-tool-tier-"));
    const catalog = researchCatalogStore(app.archive.db);
    const toolBatchAi = aiResearchHttp({
      archive: app.archive,
      auth: await createAuth(await userStore(app.archive.db), app.archive.db,
        process.env.PUBLIC_ORIGIN),
      suggestions: researchSuggestionStore(app.archive.db),
      aiSettings: await aiSettingsStore(app.archive.db),
      usage: aiUsageStore(app.archive.db),
      media: mediaStore(join(dirname(source), "uploads")),
      previewImage: imagePreviews(join(dirname(source), "previews")),
      researchCatalog: {
        ...catalog,
        searchAny: async (...args: Parameters<typeof catalog.searchAny>) => {
          notifyToolCatalog();
          await toolCatalogGate;
          return catalog.searchAny(...args);
        },
      },
      publicOrigin: process.env.PUBLIC_ORIGIN,
      uploadsDirectory: join(toolFilesRoot, "uploads"),
      fetcher: async (url, init) => {
        if (String(url).endsWith("/conversations") && init?.method === "POST")
          return Response.json({ id: "tool-tier-conversation" });
        if (String(url).endsWith("/responses"))
          return Response.json({ id: "tool-tier-response", status: "completed", output: [
            { type: "function_call", call_id: "resources", name: "find_research_resources",
              arguments: JSON.stringify({ query: "семейная история" }) },
            { type: "function_call", call_id: "pdf", name: "create_pdf",
              arguments: JSON.stringify({ title: "Семейный отчёт", content: "# Семейный отчёт\nТест" }) },
          ] });
        if (init?.method === "DELETE") return Response.json({ deleted: true });
        throw new Error(`Unexpected provider call: ${url}`);
      },
    });
    const toolBatchServer = createServer((req, res) => {
      void toolBatchAi(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => toolBatchServer.listen(0, "127.0.0.1", resolve));
    try {
      const toolBatchPort = (toolBatchServer.address() as { port: number }).port;
      const runningTools = fetch(`http://127.0.0.1:${toolBatchPort}/api/ai/chat`, {
        method: "POST", headers: ownerHeaders,
        body: JSON.stringify({ message: "Создай PDF отчёт о семье" }),
      });
      await Promise.race([toolCatalogStarted, runningTools.then(async (response) => {
        throw new Error(`AI tools stopped before the catalogue: ${response.status} ${await response.clone().text()}`);
      }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("First AI tool did not start")), 15_000))]);
      await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
      releaseToolCatalog();
      const blockedTools = await runningTools;
      assert.equal(blockedTools.status, 403, await blockedTools.clone().text());
      const generatedRoot = join(toolFilesRoot, "ai-generated-files");
      assert.equal(existsSync(generatedRoot)
        ? readdirSync(generatedRoot, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile()).length : 0,
        0, "downgrade between AI tools cannot create a PDF for a basic account");
    } finally {
      releaseToolCatalog();
      await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
      await new Promise<void>((resolve) => toolBatchServer.close(() => resolve()));
      await toolBatchAi.close();
      rmSync(toolFilesRoot, { recursive: true, force: true });
    }

    let notifyPdfRender!: () => void;
    let releasePdfRender!: () => void;
    const pdfRenderStarted = new Promise<void>((resolve) => { notifyPdfRender = resolve; });
    const pdfRenderGate = new Promise<void>((resolve) => { releasePdfRender = resolve; });
    const pdfFilesRoot = mkdtempSync(join(tmpdir(), "drevo-ai-pdf-tier-"));
    const pdfUsageBefore = Number((await client.query(
      "SELECT coalesce(max(id),0) AS id FROM platform_ai_usage WHERE archive_id='runtime-test' AND user_id='owner'",
    )).rows[0].id);
    const pdfAi = aiResearchHttp({
      archive: app.archive,
      auth: await createAuth(await userStore(app.archive.db), app.archive.db,
        process.env.PUBLIC_ORIGIN),
      suggestions: researchSuggestionStore(app.archive.db),
      aiSettings: await aiSettingsStore(app.archive.db),
      usage: aiUsageStore(app.archive.db),
      media: mediaStore(join(dirname(source), "uploads")),
      previewImage: imagePreviews(join(dirname(source), "previews")),
      researchCatalog: researchCatalogStore(app.archive.db),
      publicOrigin: process.env.PUBLIC_ORIGIN,
      uploadsDirectory: join(pdfFilesRoot, "uploads"),
      renderPdf: async (...args) => {
        notifyPdfRender();
        await pdfRenderGate;
        return researchPdf(...args);
      },
      fetcher: async (url, init) => {
        if (String(url).endsWith("/conversations") && init?.method === "POST")
          return Response.json({ id: "pdf-tier-conversation" });
        if (String(url).endsWith("/responses"))
          return Response.json({ id: "pdf-tier-response", status: "completed", output: [
            { type: "function_call", call_id: "pdf", name: "create_pdf",
              arguments: JSON.stringify({ title: "Семейный отчёт", content: "# Семейный отчёт\nТест" }) },
          ] });
        if (init?.method === "DELETE") return Response.json({ deleted: true });
        throw new Error(`Unexpected provider call: ${url}`);
      },
    });
    const pdfServer = createServer((req, res) => {
      void pdfAi(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => pdfServer.listen(0, "127.0.0.1", resolve));
    try {
      const pdfPort = (pdfServer.address() as { port: number }).port;
      const runningPdf = fetch(`http://127.0.0.1:${pdfPort}/api/ai/chat`, {
        method: "POST", headers: ownerHeaders,
        body: JSON.stringify({ message: "Создай PDF отчёт о семье" }),
      });
      await Promise.race([pdfRenderStarted, runningPdf.then(async (response) => {
        throw new Error(`AI PDF stopped before rendering: ${response.status} ${await response.clone().text()}`);
      }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("PDF rendering did not start")), 15_000))]);
      await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
      releasePdfRender();
      const blockedPdf = await runningPdf;
      assert.equal(blockedPdf.status, 403, await blockedPdf.clone().text());
      const generatedRoot = join(pdfFilesRoot, "ai-generated-files");
      assert.equal(existsSync(generatedRoot)
        ? readdirSync(generatedRoot, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile()).length : 0,
        0, "downgrade during PDF rendering cannot persist a generated file");
    } finally {
      releasePdfRender();
      await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
      await new Promise<void>((resolve) => pdfServer.close(() => resolve()));
      await pdfAi.close();
      rmSync(pdfFilesRoot, { recursive: true, force: true });
      await client.query("DELETE FROM platform_ai_usage WHERE archive_id='runtime-test' AND user_id='owner' AND id>$1",
        [pdfUsageBefore]);
    }

    let notifyAdminConversation!: () => void;
    let releaseAdminConversation!: () => void;
    const adminConversationStarted = new Promise<void>((resolve) => { notifyAdminConversation = resolve; });
    const adminConversationGate = new Promise<void>((resolve) => { releaseAdminConversation = resolve; });
    let notifyRoleConversation!: () => void;
    let releaseRoleConversation!: () => void;
    const roleConversationStarted = new Promise<void>((resolve) => { notifyRoleConversation = resolve; });
    const roleConversationGate = new Promise<void>((resolve) => { releaseRoleConversation = resolve; });
    let notifyAdminResponse!: () => void;
    let releaseAdminResponse!: () => void;
    const adminResponseStarted = new Promise<void>((resolve) => { notifyAdminResponse = resolve; });
    const adminResponseGate = new Promise<void>((resolve) => { releaseAdminResponse = resolve; });
    let notifyAdminModels!: () => void;
    let releaseAdminModels!: () => void;
    const adminModelsStarted = new Promise<void>((resolve) => { notifyAdminModels = resolve; });
    const adminModelsGate = new Promise<void>((resolve) => { releaseAdminModels = resolve; });
    let notifySettingsModels!: () => void;
    let releaseSettingsModels!: () => void;
    const settingsModelsStarted = new Promise<void>((resolve) => { notifySettingsModels = resolve; });
    const settingsModelsGate = new Promise<void>((resolve) => { releaseSettingsModels = resolve; });
    let notifySettingsRead!: () => void;
    let releaseSettingsRead!: () => void;
    const settingsReadStarted = new Promise<void>((resolve) => { notifySettingsRead = resolve; });
    const settingsReadGate = new Promise<void>((resolve) => { releaseSettingsRead = resolve; });
    let notifyWriteStatusModels!: () => void;
    let releaseWriteStatusModels!: () => void;
    const writeStatusModelsStarted = new Promise<void>((resolve) => { notifyWriteStatusModels = resolve; });
    const writeStatusModelsGate = new Promise<void>((resolve) => { releaseWriteStatusModels = resolve; });
    let notifySettingsWrite!: () => void;
    let releaseSettingsWrite!: () => void;
    const settingsWriteStarted = new Promise<void>((resolve) => { notifySettingsWrite = resolve; });
    const settingsWriteGate = new Promise<void>((resolve) => { releaseSettingsWrite = resolve; });
    let holdAdminResponse = false;
    let holdRoleConversation = false;
    let holdSettingsModels = false;
    let holdSettingsRead = false;
    let holdWriteStatusModels = false;
    let holdSettingsWrite = false;
    let settingsWriteCompleted = false;
    let holdModelBody = false;
    let notifyModelBody!: () => void;
    let releaseModelBody!: () => void;
    const modelBodyStarted = new Promise<void>((resolve) => { notifyModelBody = resolve; });
    const modelBodyGate = new Promise<void>((resolve) => { releaseModelBody = resolve; });
    let adminResponseCalls = 0;
    let adminModelCalls = 0;
    const actualAiSettings = await aiSettingsStore(app.archive.db);
    const adminSettingsBefore = await actualAiSettings.read();
    const guardedAdminAi = adminAiHttp({
      auth: await createAuth(await userStore(app.archive.db), app.archive.db,
        process.env.PUBLIC_ORIGIN),
      db: app.archive.db,
      settings: {
        ...actualAiSettings,
        read: async () => {
          const value = await actualAiSettings.read();
          if (holdSettingsRead) {
            notifySettingsRead();
            await settingsReadGate;
          }
          return value;
        },
        write: async (...args: Parameters<typeof actualAiSettings.write>) => {
          if (holdSettingsWrite) {
            notifySettingsWrite();
            await settingsWriteGate;
          }
          const result = await actualAiSettings.write(...args);
          settingsWriteCompleted = true;
          return result;
        },
      },
      usage: aiUsageStore(app.archive.db),
      providerCleanup: await aiProviderCleanup(app.archive.db, source),
      publicOrigin: process.env.PUBLIC_ORIGIN,
      fetcher: async (url, init) => {
        const path = String(url);
        if (path.endsWith("/conversations") && init?.method === "POST") {
          notifyAdminConversation();
          await adminConversationGate;
          if (holdRoleConversation) {
            notifyRoleConversation();
            await roleConversationGate;
          }
          return Response.json({ id: "admin-tier-test", object: "conversation" });
        }
        if (path.endsWith("/responses")) {
          adminResponseCalls++;
          if (holdAdminResponse) {
            notifyAdminResponse();
            await adminResponseGate;
          }
          return Response.json({ id: "admin-tier-response", status: "completed", output_text: "OK" });
        }
        if (path.endsWith("/models")) {
          adminModelCalls++;
          if (holdSettingsModels) {
            notifySettingsModels();
            await settingsModelsGate;
          }
          if (holdWriteStatusModels) {
            notifyWriteStatusModels();
            await writeStatusModelsGate;
          }
          notifyAdminModels();
          await adminModelsGate;
          return Response.json({ data: [{ id: "gpt://test/hidden-after-revocation" }] });
        }
        return Response.json({ deleted: true });
      },
    });
    const guardedAdminServer = createServer((req, res) => {
      if (holdModelBody && req.url === "/api/admin/ai/models") {
        const originalIterator = req[Symbol.asyncIterator].bind(req);
        req[Symbol.asyncIterator] = async function* () {
          notifyModelBody();
          await modelBodyGate;
          yield* originalIterator();
          return undefined;
        };
      }
      void guardedAdminAi(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => guardedAdminServer.listen(0, "127.0.0.1", resolve));
    try {
      const adminPort = (guardedAdminServer.address() as { port: number }).port;
      const checking = fetch(`http://127.0.0.1:${adminPort}/api/admin/ai/test`, {
        method: "POST", headers: ownerHeaders,
      });
      await Promise.race([adminConversationStarted,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Admin AI conversation did not start")), 15_000))]);
      await client.query("DELETE FROM platform_admins WHERE account_id='owner'");
      releaseAdminConversation();
      assert.equal((await checking).status, 403,
        "an admin revoked during conversation creation cannot run the model");
      assert.equal(adminResponseCalls, 0, "the model is never called after the revocation");
      await client.query("INSERT INTO platform_admins(account_id) VALUES('owner') ON CONFLICT DO NOTHING");
      holdAdminResponse = true;
      const answering = fetch(`http://127.0.0.1:${adminPort}/api/admin/ai/test`, {
        method: "POST", headers: ownerHeaders,
      });
      await Promise.race([adminResponseStarted,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Admin AI response did not start")), 15_000))]);
      await client.query("DELETE FROM platform_admins WHERE account_id='owner'");
      releaseAdminResponse();
      const hidden = await answering;
      assert.equal(hidden.status, 403,
        "a revoked admin cannot receive a completed connection-check answer");
      assert.doesNotMatch(await hidden.text(), /OK/);
      await client.query("INSERT INTO platform_admins(account_id) VALUES('owner') ON CONFLICT DO NOTHING");
      const listing = fetch(`http://127.0.0.1:${adminPort}/api/admin/ai/models`, {
        method: "POST", headers: ownerHeaders,
        body: JSON.stringify({ folderId: "folder-1", apiKey: "test-key" }),
      });
      await Promise.race([adminModelsStarted,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Admin AI model discovery did not start")), 15_000))]);
      await client.query("DELETE FROM platform_admins WHERE account_id='owner'");
      releaseAdminModels();
      const modelResponse = await listing;
      assert.equal(modelResponse.status, 403,
        "a revoked admin cannot receive models fetched before the revocation");
      assert.doesNotMatch(await modelResponse.text(), /hidden-after-revocation/);
      await client.query("INSERT INTO platform_admins(account_id) VALUES('owner') ON CONFLICT DO NOTHING");
      holdModelBody = true;
      const callsBeforeRoleChange = adminModelCalls;
      const modelRequest = fetch(`http://127.0.0.1:${adminPort}/api/admin/ai/models`, {
        method: "POST", headers: ownerHeaders,
        body: JSON.stringify({ folderId: "folder-1", apiKey: "test-key" }),
      });
      await Promise.race([modelBodyStarted,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Admin AI model request body did not start")), 15_000))]);
      await client.query("DELETE FROM platform_admins WHERE account_id='owner'");
      releaseModelBody();
      assert.equal((await modelRequest).status, 403,
        "a revoked platform admin cannot query the external model catalogue after waiting for the request body");
      assert.equal(adminModelCalls, callsBeforeRoleChange,
        "a revoked platform admin must not start model discovery");
      await client.query("INSERT INTO platform_admins(account_id) VALUES('owner') ON CONFLICT DO NOTHING");
      holdModelBody = false;
      holdRoleConversation = true;
      const responsesBeforeRoleChange = adminResponseCalls;
      const roleChecking = fetch(`http://127.0.0.1:${adminPort}/api/admin/ai/test`, {
        method: "POST", headers: ownerHeaders,
      });
      await Promise.race([roleConversationStarted,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Admin AI role test conversation did not start")), 15_000))]);
      await client.query("DELETE FROM platform_admins WHERE account_id='owner'");
      releaseRoleConversation();
      assert.equal((await roleChecking).status, 403,
        "a revoked platform admin cannot run the connection-check model after conversation creation");
      assert.equal(adminResponseCalls, responsesBeforeRoleChange,
        "the connection-check model must not run after admin role revocation");
      await client.query("INSERT INTO platform_admins(account_id) VALUES('owner') ON CONFLICT DO NOTHING");
      holdRoleConversation = false;
      // This scenario must cross the provider boundary, not reuse the catalog
      // cached by the earlier explicit refresh with the same credential/folder.
      await actualAiSettings.write({ ...await actualAiSettings.read(),
        folderId: "catalog-get-revocation-fixture" }, owner);
      holdSettingsModels = true;
      const loadingSettings = fetch(`http://127.0.0.1:${adminPort}/api/admin/ai`, {
        headers: ownerHeaders,
      });
      await Promise.race([settingsModelsStarted,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("AI settings model lookup did not start")), 15_000))]);
      await client.query("DELETE FROM platform_admins WHERE account_id='owner'");
      releaseSettingsModels();
      const hiddenSettings = await loadingSettings;
      assert.equal(hiddenSettings.status, 403,
        "a revoked admin cannot receive AI settings after a model lookup");
      assert.doesNotMatch(await hiddenSettings.text(), /hidden-after-revocation/);
      holdSettingsModels = false;
      await client.query("INSERT INTO platform_admins(account_id) VALUES('owner') ON CONFLICT DO NOTHING");
      holdSettingsRead = true;
      const modelsBeforeSettingsRead = adminModelCalls;
      const readingBeforeCatalog = fetch(`http://127.0.0.1:${adminPort}/api/admin/ai`, {
        headers: ownerHeaders,
      });
      await Promise.race([settingsReadStarted, readingBeforeCatalog.then(async (response) => {
        throw new Error(`AI settings stopped before reading configuration: ${response.status} ${await response.clone().text()}`);
      }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("AI settings read did not start")), 15_000))]);
      await client.query("DELETE FROM platform_admins WHERE account_id='owner'");
      releaseSettingsRead();
      const blockedBeforeCatalog = await readingBeforeCatalog;
      assert.equal(blockedBeforeCatalog.status, 403,
        "a revoked admin cannot receive AI settings after configuration loads");
      assert.equal(adminModelCalls, modelsBeforeSettingsRead,
        "a revoked platform admin cannot start model discovery after waiting for AI settings");
      holdSettingsRead = false;
      await client.query("INSERT INTO platform_admins(account_id) VALUES('owner') ON CONFLICT DO NOTHING");
      holdSettingsWrite = true;
      const savingSettings = fetch(`http://127.0.0.1:${adminPort}/api/admin/ai`, {
        method: "PUT", headers: ownerHeaders,
        body: JSON.stringify({ ...await actualAiSettings.read(), apiKey: "" }),
      });
      await Promise.race([settingsWriteStarted,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("AI settings write did not start")), 15_000))]);
      const revocation = client.query("DELETE FROM platform_admins WHERE account_id='owner'");
      const revokedBeforeWrite = await Promise.race([revocation.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200))]);
      assert.equal(revokedBeforeWrite, false,
        "platform grant revocation waits until the authorized settings write commits");
      releaseSettingsWrite();
      const savedResponse = await savingSettings;
      const savedText = await savedResponse.text();
      // COMMIT lets the waiting revocation acquire the grant row. Delivery's
      // FOR SHARE NOWAIT can then report busy (409) before that DELETE commits;
      // after it commits the same protection reports denied (403).
      assert.ok([200, 403, 409].includes(savedResponse.status),
        `settings write failed: ${savedResponse.status} ${savedText}`);
      if (savedResponse.status !== 200)
        assert.deepEqual(Object.keys(JSON.parse(savedText)), ["error"],
          "a busy or revoked admin receives no settings payload");
      assert.equal(settingsWriteCompleted, true,
        "settings persist before a concurrent revocation can commit");
      await revocation;
      holdSettingsWrite = false;
      await client.query("INSERT INTO platform_admins(account_id) VALUES('owner') ON CONFLICT DO NOTHING");
      holdWriteStatusModels = true;
      const waitingForStatus = fetch(`http://127.0.0.1:${adminPort}/api/admin/ai`, {
        method: "PUT", headers: ownerHeaders,
        // A different folder deliberately misses the GET scenario's catalog
        // cache so revocation is checked after a real post-write model lookup.
        body: JSON.stringify({ ...await actualAiSettings.read(), apiKey: "",
          folderId: "catalog-put-revocation-fixture" }),
      });
      await Promise.race([writeStatusModelsStarted,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("AI settings status lookup did not start")), 15_000))]);
      await client.query("DELETE FROM platform_admins WHERE account_id='owner'");
      releaseWriteStatusModels();
      const hiddenWriteStatus = await waitingForStatus;
      assert.equal(hiddenWriteStatus.status, 403,
        "a revoked admin cannot receive the written settings response");
      assert.doesNotMatch(await hiddenWriteStatus.text(), /hidden-after-revocation/);
    } finally {
      releaseAdminConversation();
      releaseRoleConversation();
      releaseAdminResponse();
      releaseAdminModels();
      releaseSettingsModels();
      releaseSettingsRead();
      releaseSettingsWrite();
      releaseWriteStatusModels();
      releaseModelBody();
      await client.query("INSERT INTO platform_admins(account_id) VALUES('owner') ON CONFLICT DO NOTHING");
      await actualAiSettings.write(adminSettingsBefore, owner);
      await new Promise<void>((resolve) => guardedAdminServer.close(() => resolve()));
    }

    const startedAnswer = await fetch(securedBase + "/api/ai/chat/stream", {
      method: "POST", headers: ownerHeaders,
      body: JSON.stringify({ message: "Расскажи о родословной" }),
    });
    assert.equal(startedAnswer.status, 200);
    await Promise.race([
      aiProviderStarted,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("AI provider did not start")), 15_000)),
    ]);
    await app.archive.db
      .prepare("", "UPDATE account_tiers SET full_access=false WHERE account_id=?")
      .run("owner");
    releaseAiProvider?.();
    const frames = await startedAnswer.text();
    assert.match(frames, /event: error/);
    assert.match(frames, /Доступ к ИИ отключён/);
    assert.doesNotMatch(frames, /event: done|Недоступный ответ/);
    assert.equal(
      (await app.archive.db.prepare("", "SELECT count(*)::int AS count FROM ai_chat_messages WHERE content=?").get("Недоступный ответ"))?.count,
      0,
    );
    await app.archive.db
      .prepare("", "UPDATE account_tiers SET full_access=true WHERE account_id=?")
      .run("owner");
    const proposalMember = "ai-proposal-member";
    const proposalToken = newSessionToken();
    await client.query("INSERT INTO accounts(id,name,created_at) VALUES($1,'AI proposal member',now())", [proposalMember]);
    await client.query("INSERT INTO account_tiers(account_id,full_access) VALUES($1,true)", [proposalMember]);
    await client.query(`INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access)
      VALUES('runtime-test',$1,'researcher',true,'all')`, [proposalMember]);
    await client.query("INSERT INTO platform_researchers(account_id) VALUES($1)", [proposalMember]);
    await app.archive.db.prepare("", "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)")
      .run(sessionTokenHash(proposalToken), proposalMember, Date.now() + 10 * 60_000);
    const proposalHeaders = { ...ownerHeaders, Cookie: `drevo_session=${proposalToken}` };
    const runDeferredAnswer = async (
      label: string,
      changeAccess: () => Promise<void>,
      restoreAccess: () => Promise<void>,
      allowed: boolean,
      revokeAfterWrite = false,
    ) => {
      let notify!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((resolve) => { notify = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const answer = `Deferred AI answer ${label}`;
      const fake = adaptLegacyAiFake(async (url) => {
        if (String(url).endsWith("/models"))
          return Response.json({ data: [{ id: "gpt://folder-1/yandexgpt/rc", owned_by: "Yandex" }] });
        notify();
        await gate;
        return Response.json({ choices: [{ message: { role: "assistant", content: answer } }] });
      });
      const handler = aiResearchHttp({
        archive: app!.archive,
        auth: await createAuth(await userStore(app!.archive.db), app!.archive.db,
          process.env.PUBLIC_ORIGIN),
        suggestions: researchSuggestionStore(app!.archive.db),
        aiSettings: await aiSettingsStore(app!.archive.db),
        usage: aiUsageStore(app!.archive.db),
        media: mediaStore(join(dirname(source), "uploads")),
        previewImage: imagePreviews(join(dirname(source), "previews")),
        researchCatalog: researchCatalogStore(app!.archive.db),
        publicOrigin: process.env.PUBLIC_ORIGIN,
        fetcher: fake,
        beforeAnswerDelivery: revokeAfterWrite ? changeAccess : undefined,
      });
      const server = createServer((req, res) => {
        void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
          .catch((error) => { res.destroy(error); });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const oldChats = new Set((await client.query("SELECT id FROM ai_chats WHERE user_id=$1", [proposalMember]))
        .rows.map((row) => row.id as string));
      const usageBefore = Number((await client.query(
        "SELECT coalesce(max(id),0) AS id FROM platform_ai_usage WHERE archive_id='runtime-test' AND user_id=$1",
        [proposalMember],
      )).rows[0].id);
      try {
        const port = (server.address() as { port: number }).port;
        const request = fetch(`http://127.0.0.1:${port}/api/ai/chat`, {
          method: "POST", headers: proposalHeaders,
          body: JSON.stringify({ message: `Проверь отложенный ответ ${label}` }),
        });
        await Promise.race([entered, request.then(async (response) => {
          throw new Error(`Deferred AI stopped before provider: ${response.status} ${await response.clone().text()}`);
        }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("AI provider did not start")), 15000))]);
        if (!revokeAfterWrite) await changeAccess();
        release();
        const response = await request;
        const body = await response.text();
        assert.equal(response.status, allowed ? 200 : 403, body);
        assert.equal(body.includes(answer), allowed, "revoked access cannot receive the model answer");
        assert.equal((await client.query("SELECT count(*)::int AS n FROM ai_chat_messages WHERE content=$1", [answer])).rows[0].n,
          allowed || revokeAfterWrite ? 1 : 0,
          "the durable answer follows the membership and tier lock order");
      } finally {
        release();
        await restoreAccess();
        const newChats = (await client.query("SELECT id FROM ai_chats WHERE user_id=$1", [proposalMember]))
          .rows.map((row) => row.id as string).filter((id) => !oldChats.has(id));
        for (const chatId of newChats) await aiChatStore(app!.archive.db).delete(chatId, proposalMember);
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await handler.close();
        await client.query("DELETE FROM platform_ai_usage WHERE archive_id='runtime-test' AND user_id=$1 AND id>$2",
          [proposalMember, usageBefore]);
      }
    };
    const proposalReason = (label: string) => `AI proposal guard ${label}`;
    const runProposal = async (
      actorHeaders: typeof ownerHeaders,
      actorId: string,
      label: string,
      duringProvider: (release: () => void) => Promise<void>,
      allowed: boolean,
    ) => {
      let notify!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((resolve) => { notify = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const reason = proposalReason(label);
      const fake = adaptLegacyAiFake(async (url, init) => {
        if (String(url).endsWith("/models"))
          return Response.json({ data: [{ id: "gpt://folder-1/yandexgpt/rc", owned_by: "Yandex" }] });
        const request = JSON.parse(String(init?.body));
        if (request.messages.some((item: { role: string }) => item.role === "tool"))
          return Response.json({ choices: [{ message: { role: "assistant", content: "Предложение обработано." } }] });
        assert.ok(request.tools.some((item: { function: { name: string } }) =>
          item.function.name === "propose_person_create"));
        notify();
        await gate;
        return Response.json({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{
          id: `proposal-${label}`, type: "function", function: {
            name: "propose_person_create", arguments: JSON.stringify({
              person: { surname: "Проверка", name: label, sex: "m", birth: "1991" },
              reason, evidence: ["Данные участника"],
            }),
          },
        }] } }] });
      });
      const handler = aiResearchHttp({
        archive: app!.archive, auth: await createAuth(await userStore(app!.archive.db), app!.archive.db,
          process.env.PUBLIC_ORIGIN), suggestions: researchSuggestionStore(app!.archive.db),
        aiSettings: await aiSettingsStore(app!.archive.db), usage: aiUsageStore(app!.archive.db),
        media: mediaStore(join(dirname(source), "uploads")),
        previewImage: imagePreviews(join(dirname(source), "previews")),
        researchCatalog: researchCatalogStore(app!.archive.db),
        publicOrigin: process.env.PUBLIC_ORIGIN, fetcher: fake,
      });
      const server = createServer((req, res) => {
        void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
          .catch((error) => { res.destroy(error); });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      try {
        const port = (server.address() as { port: number }).port;
        const oldChats = new Set((await client.query("SELECT id FROM ai_chats WHERE user_id=$1", [actorId]))
          .rows.map((row) => row.id as string));
        const request = fetch(`http://127.0.0.1:${port}/api/ai/chat`, {
          method: "POST", headers: actorHeaders,
          body: JSON.stringify({ message: "Добавь новую карточку человека" }),
        });
        await Promise.race([entered, request.then(async (response) => {
          throw new Error(`Proposal stopped before provider: ${response.status} ${await response.clone().text()}`);
        }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Proposal provider did not start")), 15000))]);
        await duringProvider(release);
        release();
        const response = await request;
        const body = await response.text();
        assert.equal(response.status, allowed ? 200 : 403, body);
        if (!allowed) assert.doesNotMatch(body, /Предложение обработано/);
        assert.equal((await client.query("SELECT count(*)::int AS n FROM research_suggestions WHERE reason=$1", [reason])).rows[0].n,
          allowed ? 1 : 0, "the proposal write obeys the current account tier and archive role");
        const chatId = (await client.query("SELECT id FROM ai_chats WHERE user_id=$1", [actorId]))
          .rows.map((row) => row.id as string).find((id) => !oldChats.has(id));
        assert.ok(chatId);
        await aiChatStore(app!.archive.db).delete(chatId, actorId);
      } finally {
        release();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await handler.close();
      }
    };
    try {
      await runDeferredAnswer("allowed", async () => {}, async () => {}, true);
      {
        let notify!: () => void;
        let release!: () => void;
        const waitingToDeliver = new Promise<void>((resolve) => { notify = resolve; });
        const deliveryGate = new Promise<void>((resolve) => { release = resolve; });
        const answer = "Committed answer cancelled before SSE delivery";
        const actor = await (await userStore(app!.archive.db)).get(proposalMember);
        assert.ok(actor);
        const chat = await aiChatStore(app!.archive.db).create(proposalMember,
          aiChatAccessScope(actor));
        const handler = aiResearchHttp({
          archive: app!.archive,
          auth: await createAuth(await userStore(app!.archive.db), app!.archive.db,
            process.env.PUBLIC_ORIGIN),
          suggestions: researchSuggestionStore(app!.archive.db),
          aiSettings: await aiSettingsStore(app!.archive.db),
          usage: aiUsageStore(app!.archive.db),
          media: mediaStore(join(dirname(source), "uploads")),
          previewImage: imagePreviews(join(dirname(source), "previews")),
          researchCatalog: researchCatalogStore(app!.archive.db),
          publicOrigin: process.env.PUBLIC_ORIGIN,
          fetcher: adaptLegacyAiFake(async (url) => {
            if (String(url).endsWith("/models"))
              return Response.json({ data: [{ id: "gpt://folder-1/yandexgpt/rc", owned_by: "Yandex" }] });
            return Response.json({ choices: [{ message: { role: "assistant", content: answer } }] });
          }),
          beforeAnswerDelivery: async () => { notify(); await deliveryGate; },
        });
        const server = createServer((req, res) => {
          void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
            .catch((error) => { res.destroy(error); });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        try {
          const port = (server.address() as { port: number }).port;
          const stream = await fetch(`http://127.0.0.1:${port}/api/ai/chat/stream`, {
            method: "POST", headers: proposalHeaders,
            body: JSON.stringify({ chatId: chat.id, message: "Tell me about this archive" }),
          });
          assert.equal(stream.status, 200);
          await Promise.race([waitingToDeliver,
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error("AI answer did not reach delivery gate")), 15_000))]);
          const committed = await aiChatStore(app!.archive.db).messages(chat.id, proposalMember);
          const committedAnswer = committed?.findLast((message) => message.role === "assistant")?.content;
          assert.ok(committedAnswer, "an assistant answer was committed before cancellation");
          const stopped = await fetch(`http://127.0.0.1:${port}/api/ai/chats/${chat.id}/stop`, {
            method: "POST", headers: proposalHeaders,
          });
          assert.equal(stopped.status, 200, await stopped.clone().text());
          assert.equal((await stopped.json()).busy, true,
            "the server turn remains at the delivery gate after cancellation");
          release();
          const frames = await stream.text();
          assert.match(frames, /event: error/);
          assert.doesNotMatch(frames, /event: done/,
            "stop must not deliver a committed answer on the cancelled stream");
          assert.ok(!frames.includes(committedAnswer),
            "cancelled SSE must not contain the committed answer text");
          const saved = await aiChatStore(app!.archive.db).messages(chat.id, proposalMember);
          assert.equal(saved?.filter((message) => message.role === "assistant" && message.content === committedAnswer).length,
            1, "stop after the durable commit does not erase an already committed answer");
        } finally {
          release();
          await new Promise<void>((resolve) => server.close(() => resolve()));
          await handler.close();
          await aiChatStore(app!.archive.db).delete(chat.id, proposalMember);
        }
      }
      {
        let notify!: () => void;
        let release!: () => void;
        const entered = new Promise<void>((resolve) => { notify = resolve; });
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const fake = adaptLegacyAiFake(async () => {
          notify();
          await gate;
          return Response.json({ error: { message: "Provider rate limited" } }, { status: 429 });
        });
        const handler = aiResearchHttp({
          archive: app!.archive,
          auth: await createAuth(await userStore(app!.archive.db), app!.archive.db,
            process.env.PUBLIC_ORIGIN),
          suggestions: researchSuggestionStore(app!.archive.db),
          aiSettings: await aiSettingsStore(app!.archive.db),
          usage: aiUsageStore(app!.archive.db),
          media: mediaStore(join(dirname(source), "uploads")),
          previewImage: imagePreviews(join(dirname(source), "previews")),
          researchCatalog: researchCatalogStore(app!.archive.db),
          publicOrigin: process.env.PUBLIC_ORIGIN, fetcher: fake,
        });
        const server = createServer((req, res) => {
          void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
            .catch((error) => { res.destroy(error); });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const oldChats = new Set((await client.query("SELECT id FROM ai_chats WHERE user_id=$1", [proposalMember]))
          .rows.map((row) => row.id as string));
        try {
          const port = (server.address() as { port: number }).port;
          const request = fetch(`http://127.0.0.1:${port}/api/ai/chat`, {
            method: "POST", headers: proposalHeaders,
            body: JSON.stringify({ message: "Check provider failure after downgrade" }),
          });
          await Promise.race([entered,
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error("AI provider did not start")), 15_000))]);
          await client.query("UPDATE account_tiers SET full_access=false WHERE account_id=$1", [proposalMember]);
          release();
          const response = await request;
          const body = await response.text();
          assert.equal(response.status, 403,
            `a failed queued provider response must observe the tier downgrade: ${body}`);
          const newChats = (await client.query("SELECT id FROM ai_chats WHERE user_id=$1", [proposalMember]))
            .rows.map((row) => row.id as string).filter((id) => !oldChats.has(id));
          assert.equal(newChats.length, 1);
          const assistantCount = await client.query(
            "SELECT count(*)::int AS n FROM ai_chat_messages WHERE chat_id=$1 AND role='assistant'",
            [newChats[0]],
          );
          assert.equal(assistantCount.rows[0].n, 0,
            "provider failure after downgrade must not persist a hidden assistant message");
        } finally {
          release();
          await client.query("UPDATE account_tiers SET full_access=true WHERE account_id=$1", [proposalMember]);
          const newChats = (await client.query("SELECT id FROM ai_chats WHERE user_id=$1", [proposalMember]))
            .rows.map((row) => row.id as string).filter((id) => !oldChats.has(id));
          for (const chatId of newChats) await aiChatStore(app!.archive.db).delete(chatId, proposalMember);
          await new Promise<void>((resolve) => server.close(() => resolve()));
          await handler.close();
        }
      }
      await runDeferredAnswer("membership-revoked", async () => {
        await client.query("UPDATE archive_memberships SET approved=false WHERE archive_id='runtime-test' AND user_id=$1",
          [proposalMember]);
      }, async () => {
        await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='runtime-test' AND user_id=$1",
          [proposalMember]);
      }, false);
      await runDeferredAnswer("tier-downgraded", async () => {
        await client.query("UPDATE account_tiers SET full_access=false WHERE account_id=$1", [proposalMember]);
      }, async () => {
        await client.query("UPDATE account_tiers SET full_access=true WHERE account_id=$1", [proposalMember]);
      }, false);
      await runDeferredAnswer("global-profile-revoked", async () => {
        await client.query("DELETE FROM platform_researchers WHERE account_id=$1", [proposalMember]);
      }, async () => {
        await client.query("INSERT INTO platform_researchers(account_id) VALUES($1) ON CONFLICT DO NOTHING",
          [proposalMember]);
      }, false);
      await verifyAiLegacyChatRekey(app!.archive, client, source,
        process.env.PUBLIC_ORIGIN!, proposalMember, proposalHeaders);
      {
        let modelCalls = 0;
        const forbiddenAnswer = "Answer from a model called after downgrade";
        const fake = adaptLegacyAiFake(async (url) => {
          if (String(url).endsWith("/models"))
            return Response.json({ data: [{ id: "gpt://folder-1/yandexgpt/rc", owned_by: "Yandex" }] });
          modelCalls++;
          if (modelCalls > 1)
            return Response.json({ choices: [{ message: { role: "assistant", content: forbiddenAnswer } }] });
          // The first provider response asks for another model round after the tier changes.
          await client.query("UPDATE account_tiers SET full_access=false WHERE account_id=$1", [proposalMember]);
          return Response.json({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{
            id: "time-after-downgrade", type: "function",
            function: { name: "get_current_time", arguments: "{}" },
          }] } }] });
        });
        const handler = aiResearchHttp({
          archive: app!.archive,
          auth: await createAuth(await userStore(app!.archive.db), app!.archive.db,
            process.env.PUBLIC_ORIGIN),
          suggestions: researchSuggestionStore(app!.archive.db),
          aiSettings: await aiSettingsStore(app!.archive.db),
          usage: aiUsageStore(app!.archive.db),
          media: mediaStore(join(dirname(source), "uploads")),
          previewImage: imagePreviews(join(dirname(source), "previews")),
          researchCatalog: researchCatalogStore(app!.archive.db),
          publicOrigin: process.env.PUBLIC_ORIGIN, fetcher: fake,
        });
        const server = createServer((req, res) => {
          void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
            .catch((error) => { res.destroy(error); });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const oldChats = new Set((await client.query("SELECT id FROM ai_chats WHERE user_id=$1", [proposalMember]))
          .rows.map((row) => row.id as string));
        try {
          const port = (server.address() as { port: number }).port;
          const response = await fetch(`http://127.0.0.1:${port}/api/ai/chat`, {
            method: "POST", headers: proposalHeaders,
            body: JSON.stringify({ message: "Который сейчас час?" }),
          });
          const body = await response.text();
          assert.equal(response.status, 403, body);
          assert.equal(modelCalls, 1,
            "a downgraded account cannot start the next provider round");
          assert.doesNotMatch(body, /Answer from a model called after downgrade/);
          assert.equal((await client.query("SELECT count(*)::int AS n FROM ai_chat_messages WHERE content=$1",
            [forbiddenAnswer])).rows[0].n, 0);
        } finally {
          await client.query("UPDATE account_tiers SET full_access=true WHERE account_id=$1", [proposalMember]);
          const newChats = (await client.query("SELECT id FROM ai_chats WHERE user_id=$1", [proposalMember]))
            .rows.map((row) => row.id as string).filter((id) => !oldChats.has(id));
          for (const chatId of newChats) await aiChatStore(app!.archive.db).delete(chatId, proposalMember);
          await new Promise<void>((resolve) => server.close(() => resolve()));
          await handler.close();
        }
      }
      {
        const previousInterpreter = (await client.query(
          "SELECT code_interpreter_enabled,role_profiles FROM platform_ai_settings WHERE id=1",
        )).rows[0];
        const interpreterProfiles = JSON.parse(previousInterpreter.role_profiles);
        interpreterProfiles.researcher = {
          ...defaultAiRoleProfile(await actualAiSettings.read()),
          ...interpreterProfiles.researcher,
          codeInterpreterEnabled: true,
        };
        await client.query("UPDATE platform_ai_settings SET code_interpreter_enabled=1,role_profiles=$1 WHERE id=1",
          [JSON.stringify(interpreterProfiles)]);
        let calculationCalls = 0;
        let uploads = 0;
        let returnCalculationFile = false;
        let notifyCleanup!: () => void;
        let releaseCleanup!: () => void;
        const cleanupStarted = new Promise<void>((resolve) => { notifyCleanup = resolve; });
        const cleanupGate = new Promise<void>((resolve) => { releaseCleanup = resolve; });
        let notifyInstall!: () => void;
        let releaseFileInstall!: () => void;
        const installStarted = new Promise<void>((resolve) => { notifyInstall = resolve; });
        const installGate = new Promise<void>((resolve) => { releaseFileInstall = resolve; });
        let pauseInstall = false;
        let notifySessionInstall!: () => void;
        let releaseSessionInstall!: () => void;
        const sessionInstallStarted = new Promise<void>((resolve) => { notifySessionInstall = resolve; });
        const sessionInstallGate = new Promise<void>((resolve) => { releaseSessionInstall = resolve; });
        let pauseSessionInstall = false;
        const calculationFilesRoot = mkdtempSync(join(tmpdir(), "drevo-ai-calculation-tier-"));
        let fileTestUsageBefore = 0;
        const adapted = adaptLegacyAiFake(async (url, init) => {
          if (String(url).endsWith("/models"))
            return Response.json({ data: [{ id: "gpt://folder-1/yandexgpt/rc", owned_by: "Yandex" }] });
          const request = JSON.parse(String(init?.body));
          if (request.messages.some((item: { role: string }) => item.role === "tool"))
            return Response.json({ choices: [{ message: { role: "assistant", content: "Расчёт завершён" } }] });
          assert.ok(request.tools.some((item: { function: { name: string } }) =>
            item.function.name === "run_code_interpreter"));
          return Response.json({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{
            id: "calculation-tier-race", type: "function",
            function: { name: "run_code_interpreter", arguments: JSON.stringify({
              task: "Посчитай людей по годам рождения", fields: ["birth"],
            }) },
          }] } }] });
        });
        const fake: typeof fetch = async (url, init) => {
          if (String(url).endsWith("/files") && init?.method === "POST") {
            uploads++;
            if (!returnCalculationFile)
              await client.query("UPDATE account_tiers SET full_access=false WHERE account_id=$1", [proposalMember]);
            return Response.json({ id: "uploaded-before-tier-change" });
          }
          if (String(url).endsWith("/files/file-output/content") && init?.method === "GET")
            return new Response("year,count\n1900,2\n", { headers: { "content-type": "text/csv" } });
          if (String(url).includes("/files/") && init?.method === "DELETE") {
            if (returnCalculationFile && String(url).endsWith("/files/file-output")) {
              notifyCleanup();
              await cleanupGate;
            }
            return Response.json({ deleted: true });
          }
          if (String(url).endsWith("/responses") &&
            JSON.parse(String(init?.body)).tools?.some((tool: { type: string }) => tool.type === "code_interpreter")) {
            calculationCalls++;
            if (returnCalculationFile)
              return Response.json({ status: "completed", usage: fixtureAiUsage, output: [
                { type: "code_interpreter_call", status: "completed", container_id: "container-new" },
                { type: "message", content: [{ type: "output_text", text: "Расчёт завершён", annotations: [
                  { type: "container_file_citation", container_id: "container-new",
                    file_id: "file-output", filename: "result.csv" },
                ] }] },
              ] });
            return Response.json({ status: "completed", usage: fixtureAiUsage, output: [] });
          }
          return adapted(url, init);
        };
        const handler = aiResearchHttp({
          archive: app!.archive,
          auth: await createAuth(await userStore(app!.archive.db), app!.archive.db,
            process.env.PUBLIC_ORIGIN),
          suggestions: researchSuggestionStore(app!.archive.db),
          aiSettings: await aiSettingsStore(app!.archive.db),
          usage: aiUsageStore(app!.archive.db),
          media: mediaStore(join(dirname(source), "uploads")),
          previewImage: imagePreviews(join(dirname(source), "previews")),
          researchCatalog: researchCatalogStore(app!.archive.db),
          publicOrigin: process.env.PUBLIC_ORIGIN, fetcher: fake,
          uploadsDirectory: join(calculationFilesRoot, "uploads"),
          beforeGeneratedFileInstall: async () => {
            if (pauseInstall) { notifyInstall(); await installGate; }
            if (pauseSessionInstall) { notifySessionInstall(); await sessionInstallGate; }
          },
        });
        const server = createServer((req, res) => {
          void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
            .catch((error) => { res.destroy(error); });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const oldChats = new Set((await client.query("SELECT id FROM ai_chats WHERE user_id=$1", [proposalMember]))
          .rows.map((row) => row.id as string));
        try {
          const port = (server.address() as { port: number }).port;
          const response = await fetch(`http://127.0.0.1:${port}/api/ai/chat`, {
            method: "POST", headers: proposalHeaders,
            body: JSON.stringify({ message: "Построй график рождений" }),
          });
          assert.equal(response.status, 403, await response.text());
          assert.equal(uploads, 1, "the tier changes after a real provider upload");
          assert.equal(calculationCalls, 0,
            "the Code Interpreter model is not called after tier downgrade");
          await client.query("UPDATE account_tiers SET full_access=true WHERE account_id=$1", [proposalMember]);
          fileTestUsageBefore = Number((await client.query(
            "SELECT coalesce(max(id),0) AS id FROM platform_ai_usage WHERE archive_id='runtime-test' AND user_id=$1",
            [proposalMember],
          )).rows[0].id);
          returnCalculationFile = true;
          const waitingForCleanup = fetch(`http://127.0.0.1:${port}/api/ai/chat`, {
            method: "POST", headers: proposalHeaders,
            body: JSON.stringify({ message: "Построй график рождений и сохрани CSV" }),
          });
          await Promise.race([cleanupStarted, waitingForCleanup.then(async (early) => {
            throw new Error(`Calculation stopped before file cleanup: ${early.status} ${await early.clone().text()}`);
          }),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Calculation file cleanup did not start")), 15_000))]);
          await client.query("UPDATE account_tiers SET full_access=false WHERE account_id=$1", [proposalMember]);
          releaseCleanup();
          const blockedFile = await waitingForCleanup;
          assert.equal(blockedFile.status, 403, await blockedFile.clone().text());
          const generatedRoot = join(calculationFilesRoot, "ai-generated-files");
          assert.equal(existsSync(generatedRoot)
            ? readdirSync(generatedRoot, { recursive: true, withFileTypes: true })
              .filter((entry) => entry.isFile()).length : 0,
            0, "downgrade during calculation cleanup cannot persist a generated file");
          await client.query("UPDATE account_tiers SET full_access=true WHERE account_id=$1", [proposalMember]);
          pauseInstall = true;
          const waitingForInstall = fetch(`http://127.0.0.1:${port}/api/ai/chat`, {
            method: "POST", headers: proposalHeaders,
            body: JSON.stringify({ message: "Сохрани CSV расчёта после подготовки файла" }),
          });
          await Promise.race([installStarted, waitingForInstall.then(async (early) => {
            throw new Error(`Calculation stopped before file install: ${early.status} ${await early.clone().text()}`);
          }), new Promise<never>((_, reject) => setTimeout(() =>
            reject(new Error("Calculation file did not reach install barrier")), 15_000))]);
          assert.equal(readdirSync(generatedRoot, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile()).length, 1,
          "the HTTP calculation file is staged before downgrade");
          await client.query("UPDATE account_tiers SET full_access=false WHERE account_id=$1", [proposalMember]);
          releaseFileInstall();
          const deniedInstall = await waitingForInstall;
          assert.equal(deniedInstall.status, 403, await deniedInstall.clone().text());
          assert.equal(readdirSync(generatedRoot, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile()).length, 0,
          "downgrade during generated file staging cannot persist a file");
          await client.query("DELETE FROM platform_ai_usage WHERE archive_id='runtime-test' AND user_id=$1 AND id>$2",
            [proposalMember, fileTestUsageBefore]);
          await client.query("UPDATE account_tiers SET full_access=true WHERE account_id=$1", [proposalMember]);
          pauseInstall = false;
          pauseSessionInstall = true;
          const waitingForRevokedSession = fetch(`http://127.0.0.1:${port}/api/ai/chat`, {
            method: "POST", headers: proposalHeaders,
            body: JSON.stringify({ message: "Сохрани CSV после отзыва сеанса" }),
          });
          await Promise.race([sessionInstallStarted, waitingForRevokedSession.then(async (early) => {
            throw new Error(`Calculation stopped before session install: ${early.status} ${await early.clone().text()}`);
          }), new Promise<never>((_, reject) => setTimeout(() =>
            reject(new Error("Calculation file did not reach session barrier")), 15_000))]);
          await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [sessionTokenHash(proposalToken)]);
          releaseSessionInstall();
          const deniedSession = await waitingForRevokedSession;
          assert.equal(deniedSession.status, 403, await deniedSession.clone().text());
          assert.equal(readdirSync(generatedRoot, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile()).length, 0,
          "a completed session revoke cannot install an unreferenced generated file");
          console.log("runtime_ai_generated_install_session_revoke_ok");
        } finally {
          releaseCleanup();
          releaseFileInstall();
          releaseSessionInstall();
          await client.query("INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
            [sessionTokenHash(proposalToken), proposalMember, Date.now() + 60000]);
          await client.query("UPDATE account_tiers SET full_access=true WHERE account_id=$1", [proposalMember]);
          await client.query("UPDATE platform_ai_settings SET code_interpreter_enabled=$1,role_profiles=$2 WHERE id=1",
            [previousInterpreter.code_interpreter_enabled, previousInterpreter.role_profiles]);
          const newChats = (await client.query("SELECT id FROM ai_chats WHERE user_id=$1", [proposalMember]))
            .rows.map((row) => row.id as string).filter((id) => !oldChats.has(id));
          for (const chatId of newChats) await aiChatStore(app!.archive.db).delete(chatId, proposalMember);
          await new Promise<void>((resolve) => server.close(() => resolve()));
          await handler.close();
          if (fileTestUsageBefore)
            await client.query("DELETE FROM platform_ai_usage WHERE archive_id='runtime-test' AND user_id=$1 AND id>$2",
              [proposalMember, fileTestUsageBefore]);
          rmSync(calculationFilesRoot, { recursive: true, force: true });
        }
      }
      await runDeferredAnswer("session-revoked", async () => {
        await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [sessionTokenHash(proposalToken)]);
      }, async () => {
        await client.query("INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)",
          [sessionTokenHash(proposalToken), proposalMember, Date.now() + 60000]);
      }, false);
      await runDeferredAnswer("delivery-revoked", async () => {
        await client.query("UPDATE archive_memberships SET approved=false WHERE archive_id='runtime-test' AND user_id=$1",
          [proposalMember]);
      }, async () => {
        await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='runtime-test' AND user_id=$1",
          [proposalMember]);
      }, false, true);
      await runDeferredAnswer("global-profile-delivery-revoked", async () => {
        await client.query("DELETE FROM platform_researchers WHERE account_id=$1", [proposalMember]);
      }, async () => {
        await client.query("INSERT INTO platform_researchers(account_id) VALUES($1) ON CONFLICT DO NOTHING",
          [proposalMember]);
      }, false, true);
      console.log("runtime_ai_global_profile_turn_revocation_ok");
      const rollbackReason = proposalReason("rollback");
      const rollbackActor = await (await userStore(app.archive.db)).get("owner");
      const rollbackFamily = await app.archive.read();
      assert.ok(rollbackActor);
      await assert.rejects(app.archive.db.transaction(async () => {
        await researchSuggestionStore(app!.archive.db).createFromTool(
          "propose_person_create", rollbackActor, rollbackFamily.family, rollbackFamily.revision,
          { person: { surname: "Проверка", name: "Rollback", sex: "m", birth: "1991" },
            reason: rollbackReason, evidence: ["Данные участника"] },
        );
        throw new Error("rollback proposal transaction");
      }), /rollback proposal transaction/);
      assert.equal((await client.query("SELECT count(*)::int AS n FROM research_suggestions WHERE reason=$1", [rollbackReason])).rows[0].n,
        0, "suggestion insert uses the archive transaction and rolls back with it");
      await runProposal(ownerHeaders, "owner", "allowed", async (release) => { release(); }, true);
      await runProposal(ownerHeaders, "owner", "downgraded", async (release) => {
        const downgrade = client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
        const completed = await Promise.race([downgrade.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000))]);
        release();
        await downgrade;
        assert.equal(completed, true, "waiting for the external model must not hold the tier lock");
      }, false);
      await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
      await runProposal(proposalHeaders, proposalMember, "role-revoked", async (release) => {
        await client.query("UPDATE archive_memberships SET role='reader' WHERE archive_id='runtime-test' AND user_id=$1",
          [proposalMember]);
        release();
      }, false);
      await client.query("UPDATE archive_memberships SET role='researcher' WHERE archive_id='runtime-test' AND user_id=$1",
        [proposalMember]);
      await runProposal(proposalHeaders, proposalMember, "membership-revoked", async (release) => {
        await client.query("UPDATE archive_memberships SET approved=false WHERE archive_id='runtime-test' AND user_id=$1",
          [proposalMember]);
        release();
      }, false);
    } finally {
      await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
      await client.query("DELETE FROM research_suggestions WHERE reason=$1", [proposalReason("allowed")]);
      await client.query("DELETE FROM archive_memberships WHERE archive_id='runtime-test' AND user_id=$1", [proposalMember]);
      await client.query("DELETE FROM platform_researchers WHERE account_id=$1", [proposalMember]);
      await client.query("DELETE FROM account_sessions WHERE user_id=$1", [proposalMember]);
      await client.query("DELETE FROM account_tiers WHERE account_id=$1", [proposalMember]);
      await client.query("DELETE FROM accounts WHERE id=$1", [proposalMember]);
    }
  } finally {
    releaseAiProvider?.();
    aiKeys.forEach((key, index) => {
      const value = previousAiEnvironment[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  }
  const pendingSnapshot = await app.archive.read();
  const pendingActor = await (await userStore(app.archive.db)).get("owner");
  assert.ok(pendingActor);
  const pendingSuggestion = await researchSuggestionStore(app.archive.db).createPersonUpdate(
    pendingActor, pendingSnapshot.family, pendingSnapshot.revision,
    { personId: "person-a", changes: { biography: "Tier race must roll back" },
      reason: "tier-race-accept-test" },
  );
  const originalSuggestionRead = app.archive.read;
  let downgradedBeforeSuggestionWrite = false;
  app.archive.read = async () => {
    const snapshot = await originalSuggestionRead();
    await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
    downgradedBeforeSuggestionWrite = true;
    return snapshot;
  };
  try {
    const accepted = await fetch(
      securedBase + `/api/research/suggestions/${pendingSuggestion.id}/accept`,
      { method: "POST", headers: ownerHeaders },
    );
    assert.equal(downgradedBeforeSuggestionWrite, true);
    assert.equal(accepted.status, 403, await accepted.clone().text());
    const after = await originalSuggestionRead();
    assert.equal(after.revision, pendingSnapshot.revision,
      "a downgrade before the write transaction must roll back the suggestion");
    assert.equal(after.family.people.find((person) => person.id === "person-a")?.biography,
      pendingSnapshot.family.people.find((person) => person.id === "person-a")?.biography);
    assert.equal((await researchSuggestionStore(app.archive.db).get(pendingActor, pendingSuggestion.id))?.status,
      "pending", "a failed accept leaves the suggestion available after access is restored");
  } finally {
    app.archive.read = originalSuggestionRead;
    await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
    await client.query("DELETE FROM research_suggestions WHERE id=$1", [pendingSuggestion.id]);
  }
  await verifyAtomicSuggestionAcceptance(app.archive, client, securedBase, ownerHeaders);
  assert.equal(await accountAiAccess(app.archive.db, "vk:42"), true);
  const aiAccessDb = app.archive.db;
  await assert.rejects(accountAiAccess(aiAccessDb, "vk:42", false, true),
    /транзакции/, "a tier lock must not silently run outside the saving transaction");
  let lockReady!: () => void;
  let releaseTierLock!: () => void;
  const lockAcquired = new Promise<void>((resolve) => { lockReady = resolve; });
  const tierRelease = new Promise<void>((resolve) => { releaseTierLock = resolve; });
  const guardedSave = aiAccessDb.transaction(async () => {
    assert.equal(await accountAiAccess(aiAccessDb, "vk:42", false, true), true);
    lockReady();
    await tierRelease;
  });
  await lockAcquired;
  const downgradeWhileSaving = client.query(
    "UPDATE account_tiers SET full_access=false WHERE account_id='vk:42'",
  );
  try {
    assert.equal(await Promise.race([
      downgradeWhileSaving.then(() => "changed"),
      new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 100)),
    ]), "waiting", "downgrading waits for an already authorized save to commit");
  } finally {
    releaseTierLock();
    await guardedSave;
  }
  await downgradeWhileSaving;
  assert.equal(await accountAiAccess(app.archive.db, "vk:42"), false);
  await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='vk:42'");
  assert.equal(
    (await fetch(securedBase + "/api/faces/status", { headers: ownerHeaders })
      .then((r) => r.json())).enabled,
    true,
  );
  await verifyFamilyWriteAccess(app.archive, client);
  await app.archive.db
    .prepare("", "UPDATE account_tiers SET full_access=false WHERE account_id=?")
    .run("owner");
  assert.equal(
    (await fetch(securedBase + "/api/faces/status", { headers: ownerHeaders })
      .then((r) => r.json())).enabled,
    false,
  );
  assert.equal(
    (await fetch(securedBase + "/api/faces/match", {
      method: "POST",
      headers: ownerHeaders,
      body: "{}",
    })).status,
    403,
  );
  const cleanupListResponse = await fetch(securedBase + "/api/ai/chats", {
    headers: ownerHeaders,
  });
  assert.equal(cleanupListResponse.status, 200);
  const cleanupList = await cleanupListResponse.json() as {
    chats: Array<{ id: string; title: string; unavailable?: boolean }>;
  };
  assert.deepEqual(
    cleanupList.chats.find((chat) => chat.id === chatToDeleteAfterDowngrade.id),
    {
      id: chatToDeleteAfterDowngrade.id,
      updatedAt: chatToDeleteAfterDowngrade.updatedAt,
      title: "Диалог с прежними правами доступа",
      unavailable: true,
    },
    "a downgraded account can locate its own history without seeing old chat text",
  );
  const cleanupPath = `/api/ai/chats/${chatToDeleteAfterDowngrade.id}`;
  assert.equal((await fetch(securedBase + cleanupPath, {
    headers: ownerHeaders,
  })).status, 403, "listing history does not restore access to messages");
  assert.equal((await fetch(securedBase + `${cleanupPath}/stop`, {
    method: "POST", headers: ownerHeaders,
  })).status, 200, "a downgraded account can stop its existing work");
  assert.equal((await fetch(securedBase + cleanupPath, {
    method: "DELETE", headers: { ...ownerHeaders, Origin: "https://evil.example" },
  })).status, 403, "history deletion still requires same-origin protection");
  assert.equal((await fetch(securedBase + cleanupPath, {
    method: "DELETE", headers: ownerHeaders,
  })).status, 200, "a downgraded account can delete its own stored AI history");
  assert.equal(await aiChatStore(app.archive.db).read(chatToDeleteAfterDowngrade.id, "owner"), null);
  assert.equal(
    (await fetch(securedBase + "/api/admin/ai", { headers: ownerHeaders }))
      .status,
    200,
    "platform settings remain manageable when the archive AI feature tier is basic",
  );
  assert.equal(
    (await fetch(securedBase + "/api/mcp/tokens", { headers: ownerHeaders }))
      .status,
    404,
  );
  assert.equal(
    (await fetch(securedBase + "/api/research/suggestions", {
      headers: ownerHeaders,
    })).status,
    403,
  );
  await app.archive.db
    .prepare("", "UPDATE account_tiers SET full_access=true WHERE account_id=?")
    .run("owner");
  const originalArchiveRead = app.archive.read;
  let downgradeDuringExport = true;
  app.archive.read = async () => {
    const snapshot = await originalArchiveRead();
    if (downgradeDuringExport) {
      downgradeDuringExport = false;
      await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
    }
    return snapshot;
  };
  try {
    assert.equal((await fetch(securedBase + "/api/ai/export/gedcom?format=gedcom7", {
      headers: ownerHeaders,
    })).status, 403, "a downgrade during export must stop delivery of the prepared file");
  } finally {
    app.archive.read = originalArchiveRead;
    await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
  }
  assert.equal(
    (await fetch(securedBase + "/api/admin/ai", { headers })).status,
    403,
  );
  assert.equal(
    (
      await fetch(securedBase + "/api/family", {
        method: "PUT",
        headers,
        body: JSON.stringify(family),
      })
    ).status,
    403,
  );
  const archiveAdminToken = newSessionToken();
  await app.archive.db
    .prepare(
      "",
      "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES(?,'vk:42',?)",
    )
    .run(sessionTokenHash(archiveAdminToken), Date.now() + 10 * 60_000);
  await app.archive.db
    .prepare("", "UPDATE archive_memberships SET role='admin' WHERE user_id='vk:42'")
    .run();
  const archiveAdminHeaders = {
    ...headers,
    Cookie: `drevo_session=${archiveAdminToken}`,
  };
  const archiveAdminSession = await fetch(securedBase + "/api/session", {
    headers: archiveAdminHeaders,
  }).then((response) => response.json());
  assert.equal(archiveAdminSession.user.role, "relative",
    "legacy per-tree admin input normalizes to a local grant, not global admin");
  assert.equal(archiveAdminSession.user.archiveOwner, false);
  assert.equal(archiveAdminSession.user.platformAdmin, false);
  for (const path of ["/api/settings/storage", "/api/admin/auth/vk",
    "/api/admin/research-resources"])
    assert.equal((await fetch(securedBase + path, {
      headers: archiveAdminHeaders,
    })).status, 403, `${path} is platform-only even for a tree administrator`);
  const ownerTierBeforeAdminView = (await client.query<{ full_access: boolean }>(
    "SELECT full_access FROM account_tiers WHERE account_id='owner'",
  )).rows[0].full_access;
  const viewerTierBeforeAdminView = (await client.query<{ full_access: boolean }>(
    "SELECT full_access FROM account_tiers WHERE account_id='vk:42'",
  )).rows[0].full_access;
  try {
    await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='vk:42'");
    await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
    for (const [path, method, body] of [
      ["/api/admin/ai", "GET", undefined],
      ["/api/admin/ai", "PUT", "{}"],
      ["/api/admin/ai/models", "POST", "{}"],
      ["/api/admin/ai/test?role=unknown", "POST", undefined],
    ] as const) {
      assert.equal((await fetch(securedBase + path, {
        method, headers: archiveAdminHeaders, body,
      })).status, 403,
      `${method} ${path} requires a platform grant even when both accounts have full AI tiers`);
    }
    await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
    const overview = await fetch(securedBase + "/api/family?projection=overview", {
      headers: archiveAdminHeaders,
    }).then((response) => response.json());
    assert.equal(overview.user.fullAccess, true);
    assert.equal(overview.user.aiAvailable, false,
      "a full-tier invited admin cannot use AI in a basic-tier owner's tree");
    assert.equal((await fetch(securedBase + "/api/family", {
      headers: archiveAdminHeaders,
    }).then((response) => response.json())).user.aiAvailable, false,
    "full snapshots retain the same effective capability after a page retry");
    assert.equal((await fetch(securedBase + "/api/admin/ai", {
      headers: archiveAdminHeaders,
    })).status, 403);
    const settingsBeforeDeniedWrite = await aiSettingsStore(app.archive.db).then((store) => store.read());
    for (const [path, method, body] of [
      ["/api/admin/ai", "PUT", JSON.stringify(settingsBeforeDeniedWrite)],
      ["/api/admin/ai/models", "POST", JSON.stringify({ folderId: "folder-1", apiKey: "test-key" })],
      ["/api/admin/ai/test", "POST", undefined],
    ] as const) {
      assert.equal((await fetch(securedBase + path, {
        method,
        headers: archiveAdminHeaders,
        body,
      })).status, 403, `${method} ${path} requires the platform grant even for a full-tier tree admin`);
    }
    assert.deepEqual(await aiSettingsStore(app.archive.db).then((store) => store.read()),
      settingsBeforeDeniedWrite, "denied archive administrators cannot change provider settings");
    assert.equal((await fetch(securedBase + "/api/mcp/tokens", {
      headers: archiveAdminHeaders,
    })).status, 404);
  } finally {
    await client.query("UPDATE account_tiers SET full_access=$1 WHERE account_id='owner'", [ownerTierBeforeAdminView]);
    await client.query("UPDATE account_tiers SET full_access=$1 WHERE account_id='vk:42'", [viewerTierBeforeAdminView]);
  }
  const shareBeforeRevocation = await app.archive.read();
  const shareCountBefore = Number((await app.archive.db.prepare("", `SELECT count(*)::int AS count
    FROM share_links`).get())?.count);
  const shareAuditBefore = Number((await app.archive.db.prepare("", `SELECT count(*)::int AS count
    FROM archive_audit_entries WHERE entity='share'`).get())?.count);
  const originalShareArchiveRead = app.archive.read;
  let downgradeBeforeShareInsert = true;
  app.archive.read = async () => {
    const snapshot = await originalShareArchiveRead();
    if (downgradeBeforeShareInsert) {
      downgradeBeforeShareInsert = false;
      await client.query(`UPDATE archive_memberships SET role='reader'
        WHERE archive_id='runtime-test' AND user_id='vk:42'`);
    }
    return snapshot;
  };
  try {
    const staleAdminShare = await fetch(securedBase + "/api/shares", {
      method: "POST",
      headers: { ...archiveAdminHeaders, "If-Match": String(shareBeforeRevocation.revision) },
      body: JSON.stringify({ title: "Revoked administrator share", anchorId: "person-a",
        personIds: ["person-a"], durationHours: 1 }),
    });
    assert.equal(staleAdminShare.status, 403,
      "a role downgrade after the HTTP recheck cannot issue a bearer share");
    assert.equal((await staleAdminShare.json()).path, undefined,
      "a denied share response cannot expose a token");
    assert.equal(Number((await app.archive.db.prepare("", `SELECT count(*)::int AS count
      FROM share_links`).get())?.count), shareCountBefore);
    assert.equal(Number((await app.archive.db.prepare("", `SELECT count(*)::int AS count
      FROM archive_audit_entries WHERE entity='share'`).get())?.count), shareAuditBefore,
    "the failed share transaction does not write an audit event");
  } finally {
    app.archive.read = originalShareArchiveRead;
    await client.query(`UPDATE archive_memberships SET role='admin'
      WHERE archive_id='runtime-test' AND user_id='vk:42'`);
  }
  const exportAuth = await createAuth(await userStore(app.archive.db), app.archive.db,
    process.env.PUBLIC_ORIGIN);
  for (const [path, options, revoke] of [
    ["/api/gedcom/export?format=gedcom7", { headers: ownerHeaders },
      "UPDATE archive_owners SET user_id='vk:42' WHERE archive_id='runtime-test'"],
    ["/api/gedcom/export-visible?format=gedcom551", {
      method: "POST",
      headers: { ...ownerHeaders, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ids: JSON.stringify(["person-a"]) }),
    }, "UPDATE archive_memberships SET approved=false WHERE archive_id='runtime-test' AND user_id='owner'"],
  ] as const) {
    let reachedRead!: () => void;
    let resumeRead!: () => void;
    const readReached = new Promise<void>((resolve) => { reachedRead = resolve; });
    const readGate = new Promise<void>((resolve) => { resumeRead = resolve; });
    const delayedArchive = {
      ...app.archive,
      read: async () => {
        const snapshot = await app!.archive.read();
        reachedRead();
        await readGate;
        return snapshot;
      },
    };
    const delayedExport = gedcomHttp(delayedArchive, exportAuth, source, process.env.PUBLIC_ORIGIN);
    const exportServer = createServer((req, res) => {
      void delayedExport.handle(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => exportServer.listen(0, "127.0.0.1", resolve));
    try {
      const port = (exportServer.address() as { port: number }).port;
      const pending = fetch(`http://127.0.0.1:${port}${path}`, options);
      let timer!: ReturnType<typeof setTimeout>;
      const progress = await Promise.race([
        readReached.then(() => "read"),
        pending.then(() => "responded"),
        new Promise<string>((resolve) => { timer = setTimeout(() => resolve("timed out"), 10_000); }),
      ]);
      clearTimeout(timer);
      assert.equal(progress, "read", "the export must reach the gated archive snapshot");
      await client.query(revoke);
      resumeRead();
      const response = await pending;
      assert.equal(response.status, 403,
        "a former owner or unapproved member cannot receive a prepared plain GEDCOM export");
      assert.doesNotMatch(await response.text(), /0 HEAD|1 NAME/);
    } finally {
      resumeRead();
      await client.query("UPDATE archive_owners SET user_id='owner' WHERE archive_id='runtime-test'");
      await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='runtime-test' AND user_id='owner'");
      await delayedExport.close();
      await new Promise<void>((resolve) => exportServer.close(() => resolve()));
    }
  }
  await client.query("UPDATE archive_memberships SET approved=false WHERE archive_id='runtime-test' AND user_id='vk:42'");
  try {
    for (const format of ["gedcom7", "gedzip7"])
      assert.equal((await fetch(securedBase + `/api/gedcom/export?format=${format}`, {
        headers: archiveAdminHeaders,
      })).status, 403, "an unapproved archive admin cannot start a GEDCOM export");
  } finally {
    await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='runtime-test' AND user_id='vk:42'");
  }
  const commentAuthorLink = await app.archive.db.prepare("", "SELECT person_id FROM archive_memberships WHERE user_id='owner'").get();
  await app.archive.db.prepare("", "UPDATE archive_memberships SET person_id='person-a' WHERE user_id='owner'").run();
  try {
    await verifyPostgresCommentEdits(securedBase, ownerHeaders, archiveAdminHeaders, app.archive.db);
  } finally {
    await app.archive.db.prepare("", "UPDATE archive_memberships SET person_id=? WHERE user_id='owner'").run(commentAuthorLink?.person_id == null ? null : String(commentAuthorLink.person_id));
  }
  assert.equal(
    (await fetch(securedBase + "/api/family?projection=overview", {
      headers: archiveAdminHeaders,
    }).then((response) => response.json())).user.platformAdmin,
    false,
  );
  for (const path of ["/api/backups", "/api/backup", "/api/backup/full",
    "/api/backups/settings"]) {
    assert.equal(
      (await fetch(securedBase + path, { headers: archiveAdminHeaders })).status,
      403,
    );
  }
  for (const [path, method, body] of [
    ["/api/backups/settings", "PUT", "{}"],
    ["/api/backups/create", "POST", "{}"],
    ["/api/backups/check", "POST", "{}"],
    ["/api/restore/preview", "POST", "invalid backup"],
    ["/api/restore/apply", "POST", JSON.stringify({ token: "invalid", confirm: true })],
  ] as const)
    assert.equal((await fetch(securedBase + path, {
      method,
      headers: { ...archiveAdminHeaders, "x-drevo-restore": "1", "x-drevo-backup": "1" },
      body,
    })).status, 403, `a tree admin cannot operate the system endpoint ${path}`);
  await app.archive.db.prepare("", "UPDATE account_sessions SET expires_at=? WHERE token_hash=?")
    .run(Date.now() + 5 * 60_000, sessionTokenHash(aiOwnerToken));
  let reachedSend!: () => void;
  let resumeSend!: () => void;
  const sendReady = new Promise<void>((resolve) => { reachedSend = resolve; });
  const sendGate = new Promise<void>((resolve) => { resumeSend = resolve; });
  const backupAuth = await createAuth(await userStore(app.archive.db), app.archive.db,
    process.env.PUBLIC_ORIGIN);
  const backupEndpoint = databaseBackupHttp({
    archive: app.archive,
    auth: backupAuth,
    beforeSend: async () => { reachedSend(); await sendGate; },
  });
  const backupServer = createServer((req, res) => {
    void backupEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => backupServer.listen(0, "127.0.0.1", resolve));
  try {
    const backupPort = (backupServer.address() as { port: number }).port;
    const download = fetch(`http://127.0.0.1:${backupPort}/api/backup/full`, {
      headers: ownerHeaders,
    });
    await Promise.race([
      sendReady,
      download.then(() => { throw new Error("Backup sent before the access recheck"); }),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error("Backup preparation did not reach the send barrier")), 30_000);
        timer.unref();
      }),
    ]);
    await client.query("DELETE FROM platform_admins WHERE account_id='owner'");
    resumeSend();
    const revoked = await download;
    assert.equal(revoked.status, 403, "revocation after assembly stops full backup delivery");
    assert.match(revoked.headers.get("content-type") || "", /application\/json/);
    assert.match(await revoked.text(), /отозван/);
  } finally {
    resumeSend();
    await client.query("INSERT INTO platform_admins(account_id) VALUES('owner') ON CONFLICT DO NOTHING");
    await new Promise<void>((resolve) => backupServer.close(() => resolve()));
  }
  for (const scenario of [
    { path: "/api/backup", revoke: "session", status: 401 },
    { path: "/api/backup", revoke: "owner", status: 403 },
    { path: "/api/backup", revoke: "platform-grant", status: 403 },
    { path: "/api/backup", revoke: "membership", status: 403 },
    { path: "/api/backup/full", revoke: "session", status: 401 },
    { path: "/api/backup/full", revoke: "owner", status: 403 },
    { path: "/api/backup/full", revoke: "membership", status: 403 },
  ] as const) {
    let reached!: () => void;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { reached = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const handler = databaseBackupHttp({ archive: app.archive, auth: backupAuth,
      beforeSend: async () => { reached(); await gate; } });
    const server = createServer((req, res) => {
      void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => res.destroy(error));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const pending = fetch(base + scenario.path, { headers: ownerHeaders });
      await Promise.race([ready, pending.then((response) => {
        throw new Error(`Raw backup sent before final guard: ${response.status}`);
      })]);
      if (scenario.revoke === "session")
        await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [sessionTokenHash(aiOwnerToken)]);
      else if (scenario.revoke === "owner")
        await client.query("UPDATE archive_owners SET user_id='vk:42' WHERE archive_id='runtime-test'");
      else if (scenario.revoke === "platform-grant")
        await client.query("DELETE FROM platform_admins WHERE account_id='owner'");
      else
        await client.query("UPDATE archive_memberships SET approved=false WHERE archive_id='runtime-test' AND user_id='owner'");
      release();
      const response = await pending;
      assert.equal(response.status, scenario.status, "completed revoke before first byte denies raw backup");
      assert.match(response.headers.get("content-type") || "", /application\/json/);
      const denial = await response.text();
      assert.ok(denial.length > 0 && !denial.startsWith("SQLite format 3"),
        "denied backup has no prepared database/TAR bytes");
    } finally {
      release();
      if (scenario.revoke === "session")
        await client.query("INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'owner',$2) ON CONFLICT(token_hash) DO UPDATE SET expires_at=excluded.expires_at",
          [sessionTokenHash(aiOwnerToken), Date.now() + 5 * 60_000]);
      else if (scenario.revoke === "owner")
        await client.query("UPDATE archive_owners SET user_id='owner' WHERE archive_id='runtime-test'");
      else if (scenario.revoke === "platform-grant")
        await client.query("INSERT INTO platform_admins(account_id) VALUES('owner') ON CONFLICT DO NOTHING");
      else
        await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='runtime-test' AND user_id='owner'");
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  for (const path of ["/api/backup", "/api/backup/full"] as const) {
    const handler = databaseBackupHttp({ archive: app.archive, auth: backupAuth });
    const server = createServer((req, res) => {
      void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => res.destroy(error));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    let response: IncomingMessage | undefined;
    let firstReceived!: () => void;
    const firstByte = new Promise<void>((resolve) => { firstReceived = resolve; });
    const chunks: Buffer[] = [];
    try {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const delivered = new Promise<Buffer>((resolve, reject) => {
        const request = httpGet(base + path, { headers: ownerHeaders }, (incoming) => {
          response = incoming;
          assert.equal(incoming.statusCode, 200);
          incoming.once("data", () => { incoming.pause(); firstReceived(); });
          incoming.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
          incoming.once("end", () => resolve(Buffer.concat(chunks)));
          incoming.once("error", reject);
        });
        request.once("error", reject);
      });
      await Promise.race([firstByte, new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error(`${path} did not deliver its first byte`)), 30_000);
        timer.unref();
      })]);
      await client.query("DELETE FROM platform_admins WHERE account_id='owner'");
      response?.resume();
      const bytes = await delivered;
      assert.ok(bytes.length > 0, "an already authorized backup remains a complete snapshot");
      assert.equal(bytes.length, Number(response?.headers["content-length"]));
      if (path === "/api/backup") assert.equal(bytes.subarray(0, 16).toString(), "SQLite format 3\0");
      else assert.deepEqual([...bytes.subarray(0, 2)], [31, 139]);
      assert.equal((await fetch(base + path, { headers: ownerHeaders })).status, 403,
        "a later request cannot use the completed first-byte authorization");
    } finally {
      response?.resume();
      await client.query("INSERT INTO platform_admins(account_id) VALUES('owner') ON CONFLICT DO NOTHING");
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  console.log("runtime_raw_backup_final_owner_session_ok");
  await verifyRestorePreviewDelivery(app.archive, source, restoreBytes,
    aiOwnerToken, process.env.PUBLIC_ORIGIN!, client);
  await app.archive.db
    .prepare("", "UPDATE archive_memberships SET role='reader' WHERE user_id='vk:42'")
    .run();
  const manager = await backupCoordinator(app.archive.db, source, {
    schedule: false,
  });
  try {
    const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
    const preparing = manager.download(owner, new AbortController().signal, async () => {
      started.resolve();
      await finish.promise;
    });
    try {
      await Promise.race([started.promise, preparing.then(() => {
        throw new Error("Download preparation ended before acquiring its lease");
      })]);
      const raw = await fetch(securedBase + "/api/backup", { headers: ownerHeaders });
      assert.equal(raw.status, 409, "raw download honors another coordinator's PostgreSQL lease");
      await raw.arrayBuffer();
      const managed = await fetch(securedBase + "/api/backups/create", {
        method: "POST", headers: { ...ownerHeaders, "x-drevo-backup": "1" }, body: "{}",
      });
      assert.equal(managed.status, 409, "managed creation shares the raw preparation lease");
      await managed.arrayBuffer();
    } finally { finish.resolve(); await preparing; }
    await manager.startCreate(owner);
    await manager.idle();
    const status = await manager.status(owner.id);
    assert.equal(status.job?.state, "succeeded", JSON.stringify(status.job));
    assert.ok(status.records[0]?.id, "managed backup is available for delivery");
    await verifyManagedBackupDelivery(app.archive, manager, source, status.records[0].id, client);
    await verifyManagedBackupStatusDelivery(app.archive, manager, source, status.records[0].id, client);
    await verifyManagedBackupSettingsRevocation(app.archive, manager, source, client);
  } finally {
    await manager.close();
  }
  await verifyManagedBackupCheckRevocation(app.archive, source, client);
  await verifyManagedBackupPreviewRevocation(app.archive, source, client);
  await client.query(
    "UPDATE account_tiers SET full_access=false WHERE account_id='owner'",
  );
  const quotaDb = app.archive.db;
  await quotaDb.transaction(async () => {
    await quotaDb
      .prepare(
        "",
        "INSERT INTO media_originals(url,size_bytes) VALUES('/media/quota.png',?)",
      )
      .run(BASIC_MEDIA_BYTES - 1);
    await quotaDb
      .prepare(
        "",
        "INSERT INTO media_upload_grants(url,user_id,expires_ms) VALUES('/media/quota.png','owner',?)",
      )
      .run(Date.now() + 60_000);
    await enforcePostgresMediaQuota(quotaDb);
  });
  const ownerToken = newSessionToken();
  await quotaDb
    .prepare(
      "",
      "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES(?,'owner',?)",
    )
    .run(sessionTokenHash(ownerToken), Date.now() + 60_000);
  const peopleBeforeQuota = await app.archive.read();
  assert.ok(peopleBeforeQuota.family.people.length < 149);
  const quotaFamily = (count: number): Family => ({
    ...peopleBeforeQuota.family,
    people: [
      ...peopleBeforeQuota.family.people,
      ...Array.from({ length: count - peopleBeforeQuota.family.people.length }, (_, index) => ({
        ...family.people[0],
        id: `basic-quota-${index}`,
        name: `Quota ${index}`,
        column: index + 10,
      })),
    ],
  });
  const saveQuotaFamily = (value: Family, revision: number) =>
    fetch(securedBase + "/api/family", {
      method: "PUT",
      headers: {
        Cookie: `drevo_session=${ownerToken}`,
        Origin: process.env.PUBLIC_ORIGIN!,
        "Content-Type": "application/json",
        "If-Match": String(revision),
      },
      body: JSON.stringify(value),
    });
  // An expired upload grant must not make a local original free when its only
  // live reference is an inline source citation (also used by Drevo imports).
  await quotaDb.prepare("", "INSERT INTO media_originals(url,size_bytes) VALUES('/media/cited-record.jpg',2)").run();
  const citedFamily = structuredClone(peopleBeforeQuota.family);
  citedFamily.people[0].sources.push({
    title: "Cited record", type: "archive", reference: "leaf 1",
    url: "/media/cited-record.jpg#page=1",
  });
  const citedResponse = await saveQuotaFamily(citedFamily, peopleBeforeQuota.revision);
  assert.equal(citedResponse.status, 507,
    `a source-only original must count toward the basic 500 MB quota: ${await citedResponse.text()}`);
  assert.equal((await app.archive.read()).revision, peopleBeforeQuota.revision);
  const citedDelta = await fetch(securedBase + "/api/family/changes", {
    method: "POST",
    headers: { Cookie: `drevo_session=${ownerToken}`, Origin: process.env.PUBLIC_ORIGIN!,
      "Content-Type": "application/json", "If-Match": String(peopleBeforeQuota.revision) },
    body: JSON.stringify({ changes: archiveChanges(peopleBeforeQuota.family, citedFamily) }),
  });
  assert.equal(citedDelta.status, 507, await citedDelta.text());
  assert.equal((await app.archive.read()).revision, peopleBeforeQuota.revision);
  const portraitFamily = structuredClone(peopleBeforeQuota.family);
  portraitFamily.people[0].photo = "/media/cited-record.jpg";
  const portraitDelta = await fetch(securedBase + "/api/family/changes", {
    method: "POST",
    headers: { Cookie: `drevo_session=${ownerToken}`, Origin: process.env.PUBLIC_ORIGIN!,
      "Content-Type": "application/json", "If-Match": String(peopleBeforeQuota.revision) },
    body: JSON.stringify({ changes: archiveChanges(peopleBeforeQuota.family, portraitFamily) }),
  });
  assert.equal(portraitDelta.status, 507,
    `a portrait field patch must count an existing original beyond 500 MB: ${await portraitDelta.text()}`);
  assert.equal((await app.archive.read()).revision, peopleBeforeQuota.revision);
  await assert.rejects(quotaDb.transaction(async () => {
    await quotaDb.prepare("", "UPDATE people SET data=jsonb_set(data,'{sources}',?::jsonb) WHERE id='person-a'")
      .run(JSON.stringify([...citedFamily.people[0].sources,
        { title: "Second citation", type: "archive", reference: "leaf 2",
          url: "/media/cited-record.jpg?page=2" }]));
    assert.equal((await accountCapacity(quotaDb, "owner")).mediaBytes, BASIC_MEDIA_BYTES + 1,
      "two citations to one physical original must count it once");
    await quotaDb.prepare("", "UPDATE people SET data=jsonb_set(data,'{sources}',?::jsonb) WHERE id='person-a'")
      .run(JSON.stringify(peopleBeforeQuota.family.people[0].sources));
    assert.equal((await accountCapacity(quotaDb, "owner")).mediaBytes, BASIC_MEDIA_BYTES - 1,
      "deleting the last citation frees only that original's bytes");
    throw new Error("rollback citation quota fixture");
  }), /rollback citation quota fixture/);
  await quotaDb.prepare("", "DELETE FROM media_originals WHERE url='/media/cited-record.jpg'").run();
  const rejectedPeople = await saveQuotaFamily(quotaFamily(151), peopleBeforeQuota.revision);
  assert.equal(rejectedPeople.status, 403, await rejectedPeople.text());
  await assert.rejects(
    app.archive.write(quotaFamily(151), peopleBeforeQuota.revision),
    /150/,
    "background imports through archive.write must obey the owner's tier",
  );
  assert.equal((await app.archive.read()).revision, peopleBeforeQuota.revision);
  assert.equal(
    (await quotaDb.prepare("", "SELECT count(*) AS count FROM people").get())?.count,
    peopleBeforeQuota.family.people.length,
  );
  const nearLimit = await saveQuotaFamily(quotaFamily(149), peopleBeforeQuota.revision);
  assert.equal(nearLimit.status, 200, await nearLimit.text());
  const nearLimitRevision = (await app.archive.read()).revision;
  const competingSaves = await Promise.all([
    saveQuotaFamily(quotaFamily(150), nearLimitRevision),
    saveQuotaFamily(quotaFamily(150), nearLimitRevision),
  ]);
  assert.deepEqual(competingSaves.map((response) => response.status).sort(), [200, 409]);
  const afterCompetingSaves = await app.archive.read();
  assert.equal(afterCompetingSaves.family.people.length, 150);
  await app.archive.write(peopleBeforeQuota.family, afterCompetingSaves.revision);
  assert.equal((await app.archive.read()).family.people.length,
    peopleBeforeQuota.family.people.length,
    "shrinking an archive remains possible for a basic owner");
  const beforePortraitFixture = await app.archive.read();
  await app.archive.write(quotaFamily(2), beforePortraitFixture.revision, owner);
  for (const suffix of ["a", "b"])
    await quotaDb.prepare("", "INSERT INTO media_originals(url,size_bytes) VALUES(?,1)")
      .run(`/media/portrait-quota-${suffix}.jpg`);
  const beforeCompetingPortraits = await app.archive.read();
  const patchPortrait = (index: number, suffix: string) => {
    const changed = structuredClone(beforeCompetingPortraits.family);
    changed.people[index].photo = `/media/portrait-quota-${suffix}.jpg`;
    return fetch(securedBase + "/api/family/changes", {
      method: "POST",
      headers: { Cookie: `drevo_session=${ownerToken}`, Origin: process.env.PUBLIC_ORIGIN!,
        "Content-Type": "application/json", "If-Match": String(beforeCompetingPortraits.revision) },
      body: JSON.stringify({ changes: archiveChanges(beforeCompetingPortraits.family, changed) }),
    });
  };
  const competingPortraits = await Promise.all([
    patchPortrait(0, "a"), patchPortrait(1, "b"),
  ]);
  assert.deepEqual(competingPortraits.map((response) => response.status).sort(), [200, 507],
    "concurrent portrait patches must share the owner's final byte of quota");
  assert.equal((await accountCapacity(quotaDb, "owner")).mediaBytes, BASIC_MEDIA_BYTES);
  const afterCompetingPortraits = await app.archive.read();
  await app.archive.write(peopleBeforeQuota.family, afterCompetingPortraits.revision, owner);
  for (const suffix of ["a", "b"])
    await quotaDb.prepare("", "DELETE FROM media_originals WHERE url=?")
      .run(`/media/portrait-quota-${suffix}.jpg`);
  assert.equal(
    (await fetch(securedBase + "/api/backups", {
      headers: { Cookie: `drevo_session=${ownerToken}` },
    })).status,
    200,
  );
  assert.equal(
    (await fetch(securedBase + "/api/family?projection=overview", {
      headers: { Cookie: `drevo_session=${ownerToken}` },
    }).then((response) => response.json())).user.platformAdmin,
    true,
  );
  const rejectedPdf = await fetch(securedBase + "/api/documents", {
    method: "POST",
    headers: {
      Cookie: `drevo_session=${ownerToken}`,
      Origin: process.env.PUBLIC_ORIGIN,
      "Content-Type": "application/pdf",
      "X-Document-Metadata": encodeURIComponent(
        JSON.stringify({ title: "Сверх лимита", personIds: ["person-a"] }),
      ),
    },
    body: new Uint8Array(pdfBytes),
  });
  assert.equal(rejectedPdf.status, 507, await rejectedPdf.text());
  assert.equal(
    (await quotaDb.prepare("", "SELECT count(*) AS n FROM documents").get())?.n,
    0,
  );
  const attempts = await Promise.allSettled(
    ["quota-one", "quota-two"].map((id) =>
      quotaDb.transaction(async () => {
        await quotaDb
          .prepare(
            "",
            "INSERT INTO documents(id,title,title_search,file_name,file_size,uploaded_by,created_at) VALUES(?,?,?,?,1,'owner',?)",
          )
          .run(id, id, id, `${id}.pdf`, new Date().toISOString());
        await enforcePostgresMediaQuota(quotaDb);
      }),
    ),
  );
  assert.equal(
    attempts.filter((attempt) => attempt.status === "fulfilled").length,
    1,
  );
  assert.equal(
    attempts.filter((attempt) => attempt.status === "rejected").length,
    1,
  );
  assert.ok(
    attempts.some(
      (attempt) =>
        attempt.status === "rejected" &&
        attempt.reason instanceof UploadQuotaError,
    ),
  );
  assert.equal(
    (await quotaDb.prepare("", "SELECT count(*) AS n FROM documents").get())?.n,
    1,
  );
  await quotaDb.transaction(async () => {
    await quotaDb
      .prepare("", "UPDATE account_tiers SET full_access=true WHERE account_id='owner'")
      .run();
    await quotaDb
      .prepare(
        "",
        "INSERT INTO documents(id,title,title_search,file_name,file_size,uploaded_by,created_at) VALUES('quota-over','Over limit','over limit','quota-over.pdf',1,'owner',?)",
      )
      .run(new Date().toISOString());
    await quotaDb
      .prepare("", "UPDATE account_tiers SET full_access=false WHERE account_id='owner'")
      .run();
    await enforcePostgresMediaQuota(quotaDb, BASIC_MEDIA_BYTES + 1);
  });
  assert.equal(
    (await quotaDb.prepare("", "SELECT count(*) AS n FROM documents").get())?.n,
    2,
  );
  await assert.rejects(
    quotaDb.transaction(async () => {
      await quotaDb
        .prepare(
          "",
          "INSERT INTO documents(id,title,title_search,file_name,file_size,uploaded_by,created_at) VALUES('quota-growth','Growth','growth','quota-growth.pdf',1,'owner',?)",
        )
        .run(new Date().toISOString());
      await enforcePostgresMediaQuota(quotaDb, BASIC_MEDIA_BYTES + 1);
    }),
    (error) => error instanceof UploadQuotaError,
  );
  await quotaDb.transaction(async () => {
    await quotaDb
      .prepare("", "INSERT INTO photos(id,data) VALUES('quota-photo',?::jsonb)")
      .run(JSON.stringify({ url: "/media/quota.png", title: "", tags: [] }));
    await releaseAttachedMediaGrants(quotaDb);
    assert.equal(
      (
        await quotaDb
          .prepare("", "SELECT count(*) AS n FROM media_upload_grants")
          .get()
      )?.n,
      0,
    );
    await quotaDb.exec("", "DELETE FROM photos WHERE id='quota-photo'");
    await enforcePostgresMediaQuota(quotaDb);
  });
  await quotaDb.transaction(async () => {
    await quotaDb.exec("", "DELETE FROM documents WHERE id LIKE 'quota-%'");
    await quotaDb.exec(
      "",
      "DELETE FROM media_originals WHERE url='/media/quota.png'",
    );
  });
  await assert.rejects(
    quotaDb.transaction(async () => {
      await quotaDb
        .prepare(
          "",
          "INSERT INTO photos(id,data) VALUES('foreign-photo',?::jsonb)",
        )
        .run(
          JSON.stringify({ url: "/media/foreign.png", title: "", tags: [] }),
        );
      await enforcePostgresMediaQuota(quotaDb);
    }),
    (error) => error instanceof UploadQuotaError,
  );
  assert.equal(
    (
      await quotaDb
        .prepare(
          "",
          "SELECT count(*) AS n FROM photos WHERE id='foreign-photo'",
        )
        .get()
    )?.n,
    0,
  );
  await client.query(
    "UPDATE account_tiers SET full_access=true WHERE account_id='owner'",
  );
  await registerMediaUpload(quotaDb, "/media/pre-downgrade.jpg", "owner",
    BASIC_MEDIA_BYTES + 1);
  await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='owner'");
  const beforeDowngradedAttach = await app.archive.read();
  const attachedAfterDowngrade = await app.archive.appendPhoto({
    id: "pre-downgrade-photo", url: "/media/pre-downgrade.jpg", title: "", tags: [],
  }, beforeDowngradedAttach.revision, owner);
  assert.equal(attachedAfterDowngrade.family.photos?.some((photo) =>
    photo.id === "pre-downgrade-photo"), true,
  "an already-counted original can be attached despite an exceeded downgraded quota");
  await assert.rejects(registerMediaUpload(quotaDb, "/media/new-after-downgrade.jpg",
    "owner", 1), UploadQuotaError, "new media still cannot grow an exceeded archive");
  await app.archive.write({ ...attachedAfterDowngrade.family,
    photos: attachedAfterDowngrade.family.photos?.filter((photo) =>
      photo.id !== "pre-downgrade-photo") }, attachedAfterDowngrade.revision, owner);
  await quotaDb.prepare("", "DELETE FROM media_originals WHERE url='/media/pre-downgrade.jpg'").run();
  await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='owner'");
  // The same media URL must resolve inside the selected archive's storage root.
  await client.query(
    "SELECT set_config('drevo.archive_id','other-archive',false)",
  );
  await client.query(
    "INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access) VALUES('other-archive','owner','admin',true,'all')",
  );
  await client.query(
    "SELECT set_config('drevo.archive_id','runtime-test',false)",
  );
  otherApp = await startServer(0, source, true, undefined, undefined, "other-archive");
  const otherBase = `http://127.0.0.1:${(otherApp.server.address() as { port: number }).port}`;
  assert.equal(otherApp.archive.db.archiveId, "other-archive");
  await verifyPersonSourceFastguard(app.archive, otherApp.archive, securedBase,
    process.env.PUBLIC_ORIGIN!);
  await verifySharedPlatformConfiguration({ rootDb: app.archive.db,
    otherDb: otherApp.archive.db, rootBase: securedBase, otherBase,
    headers: ownerHeaders, client });
  await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
  await client.query(`INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access)
    VALUES('other-archive','vk:42','admin',true,'all')`);
  const priorSelectedOwner = (await client.query(
    "SELECT user_id FROM archive_owners WHERE archive_id='other-archive'",
  )).rows[0]?.user_id as string | undefined;
  await client.query(`INSERT INTO archive_owners(archive_id,user_id)
    VALUES('other-archive','vk:42') ON CONFLICT (archive_id) DO UPDATE SET user_id='vk:42'`);
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  const priorGlobalLimits = await readStorageLimits(otherApp.archive.db);
  await otherApp.archive.db.prepare("", "UPDATE platform_upload_limits SET data=? WHERE id=1")
    .run(JSON.stringify({ ...priorGlobalLimits, relative: 0 }));
  try {
    await assert.rejects(enforceUserStorageLimit(otherApp.archive.db, "vk:42", 1),
      UploadQuotaError,
      "a basic tree owner without global staff cannot inherit the admin upload cap");
  } finally {
    await otherApp.archive.db.prepare("", "UPDATE platform_upload_limits SET data=? WHERE id=1")
      .run(JSON.stringify(priorGlobalLimits));
  }
  try {
    const selectedAdmin = await fetch(securedBase + "/a/other-archive/api/session", {
      headers: archiveAdminHeaders,
    }).then((response) => response.json());
    assert.equal(selectedAdmin.user.id, "vk:42");
    assert.equal(selectedAdmin.user.role, "relative");
    assert.equal(selectedAdmin.user.archiveOwner, true);
    assert.equal(selectedAdmin.user.approved, true);
    assert.equal(selectedAdmin.user.platformAdmin, false);
    const crossArchiveAdmin = selectedAdmin.user;
    await client.query(`UPDATE archive_memberships SET role='reader'
      WHERE archive_id='runtime-test' AND user_id='vk:42'`);
    try {
      await app.archive.db.transaction(async () => {
        const scope = await app!.archive.db.prepare("", `SELECT
          current_setting('drevo.archive_id',true) AS archive_id`).get();
        assert.equal(scope?.archive_id, "runtime-test",
          "the actor from other-archive is checked in runtime-test's own connection");
        await app!.archive.db.prepare("", `SELECT set_config('drevo.account_id',?,true)`)
          .get("vk:42");
        const memberships = await app!.archive.db.prepare("", `SELECT archive_id,role
          FROM archive_memberships WHERE user_id=? ORDER BY archive_id`).all("vk:42");
        assert.deepEqual(memberships.map((row) => [row.archive_id,row.role]),
          [["other-archive","relative"],["runtime-test","reader"]],
          "account-level RLS can expose both memberships in the same transaction");
        await assert.rejects(assertCurrentArchiveActor(app!.archive.db, crossArchiveAdmin),
          ForbiddenError, "another archive's admin row cannot authorize this archive");
      });
    } finally {
      await client.query(`UPDATE archive_memberships SET role='admin'
        WHERE archive_id='runtime-test' AND user_id='vk:42'`);
    }
    for (const path of ["/api/backups", "/api/backup", "/api/backup/full",
      "/api/backups/settings"])
      assert.equal((await fetch(securedBase + "/a/other-archive" + path, {
        headers: archiveAdminHeaders,
      })).status, 403, `tree admin must not download ${path} from a second archive`);
    for (const [path, method, body] of [
      ["/api/backups/settings", "PUT", "{}"],
      ["/api/backups/create", "POST", "{}"],
      ["/api/backups/check", "POST", "{}"],
      ["/api/restore/preview", "POST", "invalid backup"],
      ["/api/restore/apply", "POST", JSON.stringify({ token: "invalid", confirm: true })],
    ] as const)
      assert.equal((await fetch(securedBase + "/a/other-archive" + path, {
        method,
        headers: { ...archiveAdminHeaders, "x-drevo-restore": "1", "x-drevo-backup": "1" },
        body,
      })).status, 403, `tree admin must not mutate ${path} in a second archive`);
  } finally {
    await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
    if (priorSelectedOwner)
      await client.query("UPDATE archive_owners SET user_id=$1 WHERE archive_id='other-archive'", [priorSelectedOwner]);
    else await client.query("DELETE FROM archive_owners WHERE archive_id='other-archive'");
    await client.query("DELETE FROM archive_memberships WHERE archive_id='other-archive' AND user_id='vk:42'");
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  }
  for (const path of ["/api/backup", "/api/backup/full", "/api/backups"])
    assert.equal((await fetch(securedBase + "/a/other-archive" + path,
      { headers: ownerHeaders })).status, 403,
      `global platform admin without selected-archive ownership cannot download ${path}`);
  // A single account may own only one tree: move the fixture's ownership
  // while exercising positive selected-archive system operations.
  await client.query("UPDATE archive_owners SET user_id='vk:42' WHERE archive_id='runtime-test'");
  await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
  await client.query("INSERT INTO archive_owners(archive_id,user_id) VALUES('other-archive','owner')");
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  const selectedBackup = await fetch(securedBase + "/a/other-archive/api/backup", {
    headers: ownerHeaders,
  });
  assert.equal(selectedBackup.status, 200);
  const selectedBackupFile = join(directory, "selected-archive-backup.sqlite");
  writeFileSync(selectedBackupFile, Buffer.from(await selectedBackup.arrayBuffer()));
  const selectedBackupDb = new DatabaseSync(selectedBackupFile, { readOnly: true });
  try {
    const selectedPerson = selectedBackupDb.prepare("SELECT data FROM people WHERE id='person-a'").get();
    assert.equal(JSON.parse(String(selectedPerson?.data)).name,
      (await otherApp.archive.read()).family.people.find((person) => person.id === "person-a")?.name,
      "platform admin backup contains only the selected archive's people");
    assert.notEqual(JSON.parse(String(selectedPerson?.data)).name,
      (await app.archive.read()).family.people.find((person) => person.id === "person-a")?.name);
  } finally {
    selectedBackupDb.close();
    rmSync(selectedBackupFile, { force: true });
  }
  const selectedFullBackup = await fetch(securedBase + "/a/other-archive/api/backup/full", {
    headers: ownerHeaders,
  });
  assert.equal(selectedFullBackup.status, 200);
  assert.match(selectedFullBackup.headers.get("content-type") || "", /application\/gzip/);
  await selectedFullBackup.arrayBuffer();
  assert.equal(process.env.ARCHIVE_ID, "runtime-test",
    "the worker inherits a different root archive context");
  const selectedRetention = await fetch(securedBase + "/a/other-archive/api/backups/settings", {
    method: "PUT", headers: { ...ownerHeaders, "Content-Type": "application/json", "x-drevo-backup": "1" },
    body: JSON.stringify({ keepCount: 2 }),
  });
  assert.equal(selectedRetention.status, 403);
  assert.equal((await fetch(securedBase + "/a/other-archive/api/backups", {
    headers: ownerHeaders,
  }).then(response => response.json())).settings.keepCount, 5);
  const managedSelected = await fetch(securedBase + "/a/other-archive/api/backups/create", {
    method: "POST",
    headers: { ...ownerHeaders, "x-drevo-backup": "1" },
  });
  assert.equal(managedSelected.status, 202);
  let managedStatus: { job?: { state: string; error?: string }; records?: Array<{ id: string; name: string }> } = {};
  for (let attempt = 0; attempt < 300; attempt++) {
    managedStatus = await fetch(securedBase + "/a/other-archive/api/backups", {
      headers: ownerHeaders,
    }).then((response) => response.json());
    if (managedStatus.job?.state !== "running") break;
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(managedStatus.job?.state, "succeeded", managedStatus.job?.error ?? "Backup did not complete");
  const managedName = managedStatus.records?.[0]?.name;
  assert.ok(managedName, "selected archive has a managed backup record");
  const managedFile = join(directory, "archives", "other-archive", "tree-backups", managedName);
  const managedSqlite = join(directory, "selected-managed-backup.sqlite");
  writeFileSync(managedSqlite, execFileSync("tar", ["-xOf", managedFile, "drevo.sqlite"], {
    maxBuffer: 64 * 1024 * 1024,
  }));
  const managedDb = new DatabaseSync(managedSqlite, { readOnly: true });
  try {
    const selectedPerson = managedDb.prepare("SELECT data FROM people WHERE id='person-a'").get();
    assert.equal(JSON.parse(String(selectedPerson?.data)).name,
      (await otherApp.archive.read()).family.people.find((person) => person.id === "person-a")?.name,
      "managed backup worker uses the selected archive's PostgreSQL RLS context");
    assert.notEqual(JSON.parse(String(selectedPerson?.data)).name,
      (await app.archive.read()).family.people.find((person) => person.id === "person-a")?.name,
      "managed backup of another archive cannot contain the root archive's person");
  } finally {
    managedDb.close();
    rmSync(managedSqlite, { force: true });
  }
  const managedId = managedStatus.records![0].id;
  assert.equal((await fetch(securedBase + `/a/other-archive/api/backups/${managedId}`, {
    method: "DELETE", headers: { ...ownerHeaders, "x-drevo-backup": "1" },
  })).status, 202);
  for (let attempt = 0; attempt < 300; attempt++) {
    managedStatus = await fetch(securedBase + "/a/other-archive/api/backups", {
      headers: ownerHeaders,
    }).then(response => response.json());
    if (managedStatus.job?.state !== "running") break;
    await new Promise<void>(resolve => setTimeout(resolve, 100));
  }
  assert.equal(managedStatus.job?.state, "succeeded", managedStatus.job?.error ?? "Deletion did not complete");
  assert.equal(managedStatus.records?.some(record => record.id === managedId), false);
  assert.equal(existsSync(managedFile), false, "deletion removes the selected archive's backup bytes");
  assert.equal(
    (await fetch(securedBase + "/a/other-archive/api/session", { headers })).status,
    404,
  );
  assert.equal(
    (await fetch(securedBase + "/a/other-archive/api/session", { headers: ownerHeaders })
      .then((r) => r.json())).user.id,
    "owner",
  );
  const selectedFamily = await fetch(securedBase + "/a/other-archive/api/family", {
    headers: ownerHeaders,
  });
  assert.equal(selectedFamily.status, 200);
  const selectedSnapshot = await selectedFamily.json();
  assert.equal(selectedSnapshot.family.people[0].name, "Исправленный сосед");
  assert.equal(
    (await fetch(securedBase + "/a/other-archive/api/health", { headers })).status,
    404,
    "warming an archive must not expose even public routes to other members",
  );
  const selectedShareResponse = await fetch(securedBase + "/a/other-archive/api/shares", {
    method: "POST",
    headers: { ...ownerHeaders, "If-Match": String(selectedSnapshot.revision) },
    body: JSON.stringify({
      title: "Selected archive share",
      anchorId: "person-a",
      personIds: ["person-a"],
      durationHours: 1,
    }),
  });
  const selectedShare = await selectedShareResponse.json();
  assert.equal(selectedShareResponse.status, 201, JSON.stringify(selectedShare));
  assert.match(selectedShare.path, /^\/a\/other-archive\/s\/[A-Za-z0-9_-]{43}$/);
  const selectedShareToken = selectedShare.path.split("/").at(-1);
  const publicSelectedShare = await fetch(
    securedBase + `/a/other-archive/api/shared/${selectedShareToken}`,
  );
  const publicSelectedFamily = await publicSelectedShare.json();
  assert.equal(publicSelectedShare.status, 200, JSON.stringify(publicSelectedFamily));
  assert.equal(publicSelectedFamily.family.people[0].name, "Исправленный сосед");
  assert.equal(
    (await fetch(securedBase + `/a/runtime-test/api/shared/${selectedShareToken}`)).status,
    410,
    "a bearer token cannot open a different archive",
  );
  assert.equal(
    (await fetch(securedBase + `/api/shared/${selectedShareToken}`)).status,
    410,
    "a selected archive token cannot open the original archive",
  );
  assert.equal(
    (await fetch(securedBase + `/a/other-archive/api/shared/${selectedShareToken}`, {
      method: "POST",
    })).status,
    405,
  );
  let releaseShareDelivery!: () => void;
  let shareDeliveryLocked!: () => void;
  let releaseAbortedDelivery!: () => void;
  let abortedDeliveryLocked!: () => void;
  const shareDeliveryGate = new Promise<void>((resolve) => { releaseShareDelivery = resolve; });
  const shareDeliveryEntered = new Promise<void>((resolve) => { shareDeliveryLocked = resolve; });
  const abortedDeliveryGate = new Promise<void>((resolve) => { releaseAbortedDelivery = resolve; });
  const abortedDeliveryEntered = new Promise<void>((resolve) => { abortedDeliveryLocked = resolve; });
  let deliveryAttempts = 0;
  const lockedShareHandler = publicSharingHttp({
    archive: otherApp.archive,
    media: mediaStore(join(directory, "archives", "other-archive", "uploads")),
    previewImage: imagePreviews(join(directory, "archives", "other-archive", "previews")),
    shares: sharesStore(otherApp.archive.db),
    beforeDelivery: async () => {
      if (++deliveryAttempts === 1) {
        abortedDeliveryLocked();
        await abortedDeliveryGate;
        return;
      }
      shareDeliveryLocked();
      await shareDeliveryGate;
    },
  });
  const lockedShareServer = createServer((req, res) => {
    void lockedShareHandler(req, res, new URL(req.url || "/", "http://127.0.0.1"))
      .catch((error) => {
        if (!res.headersSent) res.writeHead(500).end(String(error));
        else res.destroy();
      });
  });
  await new Promise<void>((resolve) => lockedShareServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = (lockedShareServer.address() as { port: number }).port;
    const abortedController = new AbortController();
    const aborted = fetch(`http://127.0.0.1:${port}/api/shared/${selectedShareToken}`,
      { signal: abortedController.signal });
    await abortedDeliveryEntered;
    abortedController.abort();
    await assert.rejects(aborted);
    releaseAbortedDelivery();
    // The abandoned response must release the share lock and its connection.
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL lock_timeout='1s'");
      await client.query("UPDATE share_links SET title=title WHERE archive_id='other-archive' AND id=$1",
        [selectedShare.share.id]);
    } finally {
      await client.query("ROLLBACK");
    }
    const inFlight = fetch(`http://127.0.0.1:${port}/api/shared/${selectedShareToken}`);
    await shareDeliveryEntered;
    const revocation = fetch(
      securedBase + `/a/other-archive/api/shares/${selectedShare.share.id}`,
      { method: "DELETE", headers: ownerHeaders },
    );
    const revokedBeforeDelivery = await Promise.race([
      revocation.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 150)),
    ]);
    assert.equal(revokedBeforeDelivery, false,
      "share revocation waits for a locked HTTP family delivery");
    releaseShareDelivery();
    const delivered = await inFlight;
    assert.equal(delivered.status, 200);
    assert.equal((await delivered.json()).family.people[0].name, "Исправленный сосед");
    assert.equal((await revocation).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/shared/${selectedShareToken}`)).status,
      410, "a completed revoke cannot deliver the family again");
  } finally {
    releaseAbortedDelivery();
    releaseShareDelivery();
    await new Promise<void>((resolve) => lockedShareServer.close(() => resolve()));
  }
  assert.equal(
    (await fetch(securedBase + `/a/other-archive/api/shared/${selectedShareToken}`)).status,
    410,
  );
  const invitationResponse = await fetch(securedBase + "/a/other-archive/api/invitations", {
    method: "POST",
    headers: ownerHeaders,
    body: JSON.stringify({ role: "reader", durationHours: 24 }),
  });
  const invitation = await invitationResponse.json();
  assert.equal(invitationResponse.status, 201, JSON.stringify(invitation));
  assert.match(invitation.path, /^\/join\/[A-Za-z0-9_-]{43}$/);
  const inviteBody = JSON.stringify({
    token: invitation.path.split("/").at(-1),
  });
  const invitationHeaders = {
    Origin: process.env.PUBLIC_ORIGIN!,
    "Content-Type": "application/json",
  };
  const previewInvitation = await fetch(securedBase + "/api/account/invitations/preview", {
    method: "POST",
    headers: invitationHeaders,
    body: inviteBody,
  });
  assert.equal(previewInvitation.status, 200);
  assert.equal((await previewInvitation.json()).role, "reader");
  assert.equal((await fetch(securedBase + "/api/account/invitations/accept", {
    method: "POST", headers: invitationHeaders, body: inviteBody,
  })).status, 401);
  await client.query(
    "INSERT INTO accounts(id,name,created_at) VALUES('invitee','Invitee',$1)",
    [new Date().toISOString()],
  );
  const inviteeToken = newSessionToken();
  await client.query(
    "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'invitee',$2)",
    [sessionTokenHash(inviteeToken), Date.now() + 60_000],
  );
  const inviteeHeaders = {
    ...invitationHeaders,
    Cookie: `drevo_session=${inviteeToken}`,
  };
  const acceptedInvitation = await fetch(securedBase + "/api/account/invitations/accept", {
    method: "POST", headers: inviteeHeaders, body: inviteBody,
  });
  assert.equal(acceptedInvitation.status, 200, await acceptedInvitation.text());
  assert.equal(
    (await fetch(securedBase + "/a/other-archive/api/session", { headers: inviteeHeaders })
      .then((response) => response.json())).user.role,
    "reader",
  );
  assert.equal((await fetch(securedBase + "/api/account/invitations/accept", {
    method: "POST", headers: inviteeHeaders, body: inviteBody,
  })).status, 200, "the same account can retry a completed acceptance");
  assert.equal((await fetch(securedBase + "/api/account/invitations/accept", {
    method: "POST", headers: ownerHeaders, body: inviteBody,
  })).status, 410, "a one-use invitation cannot grant a second account");
  assert.equal((await fetch(securedBase + "/api/account/invitations/preview", {
    method: "POST",
    headers: invitationHeaders,
    body: JSON.stringify({ archiveId: "runtime-test", token: invitation.path.split("/").at(-1) }),
  })).status, 410, "the bearer cannot name a different archive");
  const revokedInviteResponse = await fetch(securedBase + "/a/other-archive/api/invitations", {
    method: "POST", headers: ownerHeaders,
    body: JSON.stringify({ role: "relative", durationHours: 24 }),
  });
  assert.equal(revokedInviteResponse.status, 201);
  const revokedInvite = await revokedInviteResponse.json();
  assert.equal((await fetch(securedBase + `/a/other-archive/api/invitations/${revokedInvite.id}`, {
    method: "DELETE", headers: ownerHeaders,
  })).status, 200);
  assert.equal((await fetch(securedBase + "/api/account/invitations/preview", {
    method: "POST", headers: invitationHeaders,
    body: JSON.stringify({ archiveId: "other-archive", token: revokedInvite.path.split("/").at(-1) }),
  })).status, 410);
  assert.equal(
    (await fetch(securedBase + "/a/other-archive/api/session", { headers })).status,
    404,
    "a nonmember cannot enter a selected archive after its runtime is warm",
  );
  assert.equal(
    (await fetch(securedBase + "/a/missing-archive/api/session", { headers: ownerHeaders })).status,
    404,
  );
  const ownerArchives = await fetch(securedBase + "/api/account/archives", {
    headers: ownerHeaders,
  }).then((r) => r.json());
  assert.equal(await accountArchiveDirectory(app.archive.db).contains("owner", "other-archive"), true);
  assert.equal(await accountArchiveDirectory(app.archive.db).contains("reader", "other-archive"), false);
  assert.deepEqual(
    new Set(ownerArchives.archives.map((archive: { id: string }) => archive.id)),
    new Set(["runtime-test", "other-archive"]),
  );
  assert.equal(
    ownerArchives.archives.find((archive: { id: string }) => archive.id === "runtime-test").current,
    true,
  );
  assert.equal(
    ownerArchives.archives.find((archive: { id: string }) => archive.id === "runtime-test").owned,
    false,
  );
  const readerArchives = await fetch(securedBase + "/api/account/archives", {
    headers,
  }).then((r) => r.json());
  assert.deepEqual(readerArchives.archives.map((archive: { id: string }) => archive.id), ["runtime-test"]);
  assert.equal(readerArchives.archives[0].owned, false);
  assert.equal((await fetch(securedBase + "/api/account/archives")).status, 401);
  await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
  await client.query("DELETE FROM archive_owners WHERE archive_id='other-archive' AND user_id='owner'");
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  await client.query("UPDATE archive_owners SET user_id='owner' WHERE archive_id='runtime-test'");
  // The account download includes only the caller's current comments in trees
  // they can still read. A restricted reader must not recover a hidden branch.
  const hiddenForExport = {
    ...family.people[0], id: "account-export-hidden", name: "Скрытый",
    parents: [], spouses: [],
  };
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  await client.query(
    `INSERT INTO people(id,ordinal,data)
     VALUES('account-export-hidden',(SELECT max(ordinal)+1 FROM people),$1)`,
    [JSON.stringify(hiddenForExport)],
  );
  await client.query(
    `INSERT INTO person_comments(person_id,author_id,author_name,created_ms,text)
     VALUES('person-a','owner','Owner',$1,'account-export-probe:root-owner'),
           ('person-a','reader','Reader',$1,'account-export-probe:visible'),
           ('account-export-hidden','reader','Reader',$1,'account-export-probe:hidden')`,
    [Date.now()],
  );
  await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
  await client.query(
    `INSERT INTO person_comments(person_id,author_id,author_name,created_ms,text)
     VALUES('person-a','owner','Owner',$1,'account-export-probe:other-owner')`,
    [Date.now()],
  );
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  await client.query(
    "UPDATE archive_memberships SET tree_access='common_ancestors',person_id='person-a' WHERE user_id='reader'",
  );
  // A parent edge exposes the reader's old comment through common ancestors.
  // Removing that edge while export.read() is preparing the response must
  // invalidate the snapshot even though the membership itself has not changed.
  await client.query(
    `INSERT INTO relations(id,ordinal,source,target,type)
     VALUES('account-export-parent',(SELECT COALESCE(max(ordinal),0)+1 FROM relations),
       'account-export-hidden','person-a','parent')`,
  );
  await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");
  const graphSnapshot = await accountDataExport(app.archive.db).read("reader");
  assert.ok(graphSnapshot);
  assert.ok(graphSnapshot.download.archives[0].ownComments?.some(
    (comment) => comment.text === "account-export-probe:hidden",
  ), "a recorded parent relation exposes the comment before the graph change");
  const graphAuth = await createAuth(await userStore(app.archive.db), app.archive.db,
    process.env.PUBLIC_ORIGIN);
  let graphChanged = false;
  const graphExportEndpoint = accountDataExportHttp(app.archive.db, graphAuth, async () => {
    await client.query("DELETE FROM relations WHERE id='account-export-parent'");
    await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");
    graphChanged = true;
  });
  const graphExportServer = createServer((req, res) => {
    void graphExportEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => graphExportServer.listen(0, "127.0.0.1", resolve));
  try {
    const graphPort = (graphExportServer.address() as { port: number }).port;
    const changedGraphResponse = await fetch(
      `http://127.0.0.1:${graphPort}/api/account/export`, { headers },
    );
    assert.equal(graphChanged, true);
    assert.equal(changedGraphResponse.status, 409,
      "a graph edit after the snapshot blocks delivery of formerly visible comments");
    assert.doesNotMatch(await changedGraphResponse.text(), /account-export-probe:hidden/);
  } finally {
    await new Promise<void>((resolve) => graphExportServer.close(() => resolve()));
  }
  const scopedExport = await fetch(accountExportUrl, { headers }).then((response) => response.json());
  assert.deepEqual(scopedExport.archives.map((item: { id: string }) => item.id), ["runtime-test"]);
  assert.deepEqual(scopedExport.archives[0].ownComments
    .filter((item: { text: string }) => item.text.startsWith("account-export-probe:"))
    .map((item: { text: string }) => item.text), ["account-export-probe:visible"],
  "a scoped member cannot export their old comment in a now-hidden branch");
  await client.query(
    "UPDATE archive_memberships SET branch_root_ids=$1 WHERE archive_id='runtime-test' AND user_id='reader'",
    [JSON.stringify(["account-export-hidden"])],
  );
  const branchExport = accountDataExport(app.archive.db);
  const branchSnapshot = await branchExport.read("reader");
  assert.ok(branchSnapshot?.download.archives[0].ownComments?.some(
    (comment) => comment.text === "account-export-probe:hidden",
  ), "an explicit branch grant makes its comments available in account export");
  await client.query(
    "UPDATE archive_memberships SET branch_root_ids='[]' WHERE archive_id='runtime-test' AND user_id='reader'",
  );
  assert.ok(branchSnapshot);
  assert.equal(await branchExport.canDeliver("reader", branchSnapshot.accessScopes), false);
  assert.equal(await branchExport.deliverWithCurrentSession(
    "reader", sessionTokenHash(token), branchSnapshot.accessScopes,
    async () => assert.fail("the removed branch must not be handed off"),
  ), "access-changed");
  const currentReader = await (await userStore(app.archive.db)).get("reader");
  assert.ok(currentReader);
  await client.query("UPDATE ai_chats SET access_scope=$1 WHERE id=$2", [
    aiChatAccessScope(currentReader, (await app.archive.read()).family), readerExportChatId,
  ]);
  const scopedAiScope = aiChatAccessScope(currentReader, (await app.archive.read()).family);
  const readerTierBeforeBoundedJson = (await client.query<{ full_access: boolean }>(
    "SELECT full_access FROM account_tiers WHERE account_id='reader'",
  )).rows[0].full_access;
  const escapedChatId = randomUUID();
  await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='reader'");
  await client.query(
    "INSERT INTO ai_chats(archive_id,id,user_id,access_scope) VALUES('runtime-test',$1,'reader',$2)",
    [escapedChatId, scopedAiScope],
  );
  await client.query(
    `INSERT INTO ai_chat_messages(archive_id,chat_id,role,content)
     VALUES('runtime-test',$1,'assistant',repeat(chr(1),5*1024*1024))`, [escapedChatId],
  );
  const escapedJsonExport = await fetch(accountExportUrl, { headers });
  assert.equal(escapedJsonExport.status, 413,
    "JSON escaping must not turn a permitted raw AI size into an unbounded account response");
  assert.doesNotMatch(await escapedJsonExport.text(), /former-scope-secret|hidden-internal-prompt/);
  await client.query("DELETE FROM ai_chats WHERE id=$1", [escapedChatId]);
  await client.query("UPDATE account_tiers SET full_access=$1 WHERE account_id='reader'",
    [readerTierBeforeBoundedJson]);
  await client.query(
    `INSERT INTO account_identities(provider,subject,account_id)
     SELECT 'export-provider-'||n,'export-subject-'||n,'reader'
       FROM generate_series(1,65) AS n`,
  );
  assert.equal((await fetch(accountExportUrl, { headers })).status, 413,
    "identity metadata also has a preflight limit before JSON materialization");
  await client.query("DELETE FROM account_identities WHERE account_id='reader' AND provider LIKE 'export-provider-%'");

  // A scoped account must reject an oversized tree before readArchive loads
  // the full people/media graph merely to decide which comments are visible.
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  await client.query(`INSERT INTO people(id,ordinal,data)
    SELECT 'export-graph-cap',(SELECT max(ordinal)+1 FROM people),
      jsonb_set(data,'{biography}',to_jsonb(repeat('x',17*1024*1024)))
    FROM people WHERE id='person-a'`);
  await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");
  const graphGuardDb = new Proxy(app.archive.db, {
    get(target, property) {
      if (property !== "prepare") return Reflect.get(target, property);
      return (sqlite: string, postgres?: string) => {
        const statement = target.prepare(sqlite, postgres);
        if (!postgres?.includes("SELECT data FROM people ORDER BY ordinal")) return statement;
        return { ...statement, all: async () => {
          throw new Error("oversized scoped graph was materialized before preflight");
        } };
      };
    },
  });
  const graphGuardEndpoint = accountDataExportHttp(graphGuardDb, graphAuth, async () => {
    await client.query("UPDATE archive_memberships SET approved=false WHERE user_id='reader'");
  });
  const graphGuardServer = createServer((req, res) => {
    void graphGuardEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => graphGuardServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = (graphGuardServer.address() as { port: number }).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/account/export`, { headers });
    assert.equal(response.status, 409,
      "completed scope revoke hides even the oversized-graph refusal");
  } finally {
    await new Promise<void>((resolve) => graphGuardServer.close(() => resolve()));
    await client.query("UPDATE archive_memberships SET approved=true WHERE user_id='reader'");
  }
  await assert.rejects(accountDataExport(graphGuardDb).read("reader"), AccountJsonTooLarge,
    "the large common-ancestors graph is refused before full materialization");
  await client.query("DELETE FROM people WHERE id='export-graph-cap'");
  await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");

  // Two individually acceptable scopes can still exceed the export's total
  // graph budget before their visibility sets are materialized.
  await client.query(`INSERT INTO people(id,ordinal,data)
    SELECT 'export-graph-total',(SELECT max(ordinal)+1 FROM people),
      jsonb_set(data,'{biography}',to_jsonb(repeat('y',9*1024*1024)))
    FROM people WHERE id='person-a'`);
  await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");
  await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
  await client.query(`INSERT INTO people(id,ordinal,data)
    SELECT 'export-graph-total',(SELECT max(ordinal)+1 FROM people),
      jsonb_set(data,'{biography}',to_jsonb(repeat('z',9*1024*1024)))
    FROM people WHERE id='person-a'`);
  await client.query(`INSERT INTO archive_memberships
    (archive_id,user_id,role,approved,tree_access,person_id)
    VALUES('other-archive','reader','reader',true,'common_ancestors','person-a')`);
  await client.query("UPDATE archives SET revision=revision+1 WHERE id='other-archive'");
  await assert.rejects(accountDataExport(app.archive.db).read("reader"), AccountJsonTooLarge,
    "the sum of two scoped graph reads is bounded");
  await client.query("DELETE FROM archive_memberships WHERE archive_id='other-archive' AND user_id='reader'");
  await client.query("DELETE FROM people WHERE id='export-graph-total'");
  await client.query("UPDATE archives SET revision=revision+1 WHERE id='other-archive'");
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  await client.query("DELETE FROM people WHERE id='export-graph-total'");
  await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");

  // The membership ceiling must be enforced before collecting an unbounded
  // array of archive rows and final-delivery access scopes.
  const scopeFixtureAdmin = new pg.Client({
    user: process.env.PGADMINUSER, password: process.env.PGADMINPASSWORD,
  });
  await scopeFixtureAdmin.connect();
  await scopeFixtureAdmin.query(`INSERT INTO archives(id,title,description,demo,revision,sqlite_schema_version)
    SELECT 'export-cap-'||n,'Extra tree '||n,'',false,0,1
      FROM generate_series(1,1001) AS n`);
  await scopeFixtureAdmin.query(`INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access)
    SELECT 'export-cap-'||n,'reader','reader',false,'all'
      FROM generate_series(1,1001) AS n`);
  const membershipGuardDb = new Proxy(app.archive.db, {
    get(target, property) {
      if (property !== "prepare") return Reflect.get(target, property);
      return (sqlite: string, postgres?: string) => {
        const statement = target.prepare(sqlite, postgres);
        if (!postgres?.includes("SELECT m.archive_id,a.title,m.role,m.approved")) return statement;
        return { ...statement, all: async () => {
          throw new Error("oversized membership list was materialized after preflight");
        } };
      };
    },
  });
  const membershipGuard = accountDataExportHttp(membershipGuardDb, graphAuth);
  const membershipServer = createServer((req, res) => {
    void membershipGuard(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => membershipServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = (membershipServer.address() as { port: number }).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/account/export`, { headers });
    assert.equal(response.status, 413);
    assert.doesNotMatch(await response.text(), /Extra tree/);
  } finally {
    await new Promise<void>((resolve) => membershipServer.close(() => resolve()));
  }
  const attachmentMembershipGuard = accountAttachmentExportHttp(
    membershipGuardDb, graphAuth, () => uploads,
  );
  const attachmentMembershipServer = createServer((req, res) => {
    void attachmentMembershipGuard(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => attachmentMembershipServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = (attachmentMembershipServer.address() as { port: number }).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/account/export/attachments`, { headers });
    assert.equal(response.status, 413,
      "attachment inventory must also refuse an unbounded membership list");
    assert.doesNotMatch(await response.text(), /Extra tree/);
  } finally {
    await new Promise<void>((resolve) => attachmentMembershipServer.close(() => resolve()));
  }
  const membershipRevoke = accountDataExportHttp(membershipGuardDb, graphAuth, async () => {
    await scopeFixtureAdmin.query("DELETE FROM archives WHERE id LIKE 'export-cap-%'");
  });
  const membershipRevokeServer = createServer((req, res) => {
    void membershipRevoke(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => membershipRevokeServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = (membershipRevokeServer.address() as { port: number }).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/account/export`, { headers });
    assert.equal(response.status, 409,
      "the obsolete over-limit refusal is not delivered after completed membership removal");
  } finally {
    await new Promise<void>((resolve) => membershipRevokeServer.close(() => resolve()));
    await scopeFixtureAdmin.query("DELETE FROM archives WHERE id LIKE 'export-cap-%'");
  }
  assert.equal((await fetch(accountExportUrl, { headers })).status, 200,
    "normal scoped export works after the oversized memberships are removed");
  await scopeFixtureAdmin.query(`INSERT INTO archives(id,title,description,demo,revision,sqlite_schema_version)
    SELECT 'export-byte-cap-'||n,repeat('T',2400)||n,'',false,0,1
      FROM generate_series(1,750) AS n`);
  await scopeFixtureAdmin.query(`INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access)
    SELECT 'export-byte-cap-'||n,'reader','reader',false,'all'
      FROM generate_series(1,750) AS n`);
  const membershipByteServer = createServer((req, res) => {
    void membershipGuard(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => membershipByteServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = (membershipByteServer.address() as { port: number }).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/account/export`, { headers });
    assert.equal(response.status, 413,
      "large membership titles must be refused before loading rows even below the count cap");
    assert.doesNotMatch(await response.text(), /TTTT/);
  } finally {
    await new Promise<void>((resolve) => membershipByteServer.close(() => resolve()));
    await scopeFixtureAdmin.query("DELETE FROM archives WHERE id LIKE 'export-byte-cap-%'");
    await scopeFixtureAdmin.end();
  }

  await client.query(
    `INSERT INTO person_comments(person_id,author_id,author_name,created_ms,text)
     SELECT 'account-export-hidden','reader','Reader',$1,'bounded-hidden:'||n
       FROM generate_series(1,10001) AS n`, [Date.now()],
  );
  const hiddenBulkExport = await fetch(accountExportUrl, { headers });
  assert.equal(hiddenBulkExport.status, 200,
    "comments outside the current person scope cannot consume the visible export limit");
  assert.doesNotMatch(await hiddenBulkExport.text(), /bounded-hidden:/);
  await client.query(
    `INSERT INTO person_comments(person_id,author_id,author_name,created_ms,text)
     SELECT 'person-a','reader','Reader',$1,'bounded-visible:'||n
       FROM generate_series(1,10001) AS n`, [Date.now()],
  );
  const manyCommentsExport = await fetch(accountExportUrl, { headers });
  assert.equal(manyCommentsExport.status, 413,
    "visible own comments must be bounded before materializing all rows");
  assert.doesNotMatch(await manyCommentsExport.text(), /bounded-visible:|bounded-hidden:/);
  await client.query("DELETE FROM person_comments WHERE text LIKE 'bounded-visible:%'");
  await client.query(
    `INSERT INTO person_comments(person_id,author_id,author_name,created_ms,text)
     SELECT 'person-a','reader','Reader',$1,'bounded-bytes:'||repeat('x',1986)
       FROM generate_series(1,3800)`, [Date.now()],
  );
  const rawBytesExport = await fetch(accountExportUrl, { headers });
  assert.equal(rawBytesExport.status, 413,
    "visible comment bytes are bounded even below the comment-count ceiling");
  assert.doesNotMatch(await rawBytesExport.text(), /bounded-bytes:/);
  const boundedJsonAuth = await createAuth(await userStore(app.archive.db), app.archive.db,
    process.env.PUBLIC_ORIGIN);
  const revokedBoundedJson = accountDataExportHttp(app.archive.db, boundedJsonAuth, async () => {
    await client.query("UPDATE archive_memberships SET approved=false WHERE user_id='reader'");
  });
  const revokedBoundedJsonServer = createServer((req, res) => {
    void revokedBoundedJson(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => revokedBoundedJsonServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = (revokedBoundedJsonServer.address() as { port: number }).port;
    const revoked = await fetch(`http://127.0.0.1:${port}/api/account/export`, { headers });
    assert.equal(revoked.status, 409,
      "a completed membership revoke hides even the fact that the prior export was oversized");
    assert.doesNotMatch(await revoked.text(), /bounded-visible:|bounded-hidden:/);
  } finally {
    await new Promise<void>((resolve) => revokedBoundedJsonServer.close(() => resolve()));
    await client.query("UPDATE archive_memberships SET approved=true WHERE user_id='reader'");
  }
  await client.query("DELETE FROM person_comments WHERE text LIKE 'bounded-hidden:%' OR text LIKE 'bounded-bytes:%'");
  assert.equal((await fetch(accountExportUrl, { headers })).status, 200,
    "a normal account export works after the oversized rows are removed");
  const attachmentExportStore = discussionAttachmentStore(join(dirname(source), "uploads"));
  const visibleAttachmentBytes = Buffer.from("reader-owned-visible-attachment");
  const hiddenAttachmentBytes = Buffer.from("reader-owned-hidden-attachment");
  const foreignAttachmentBytes = Buffer.from("owner-owned-visible-attachment");
  const [visibleAttachment] = await attachmentExportStore.save([
    await prepareCommentFile("visible.txt", visibleAttachmentBytes),
  ]);
  const [hiddenAttachment] = await attachmentExportStore.save([
    await prepareCommentFile("hidden.txt", hiddenAttachmentBytes),
  ]);
  const [foreignAttachment] = await attachmentExportStore.save([
    await prepareCommentFile("foreign.txt", foreignAttachmentBytes),
  ]);
  const exportAttachmentRows = await client.query(
    `INSERT INTO person_comments(person_id,author_id,author_name,created_ms,text,attachments)
     VALUES('person-a','reader','Reader',$1,'account-export-attachment:visible',$2::jsonb),
           ('account-export-hidden','reader','Reader',$1,'account-export-attachment:hidden',$3::jsonb),
           ('person-a','owner','Owner',$1,'account-export-attachment:foreign',$4::jsonb)
     RETURNING id`,
    [Date.now(), JSON.stringify([visibleAttachment]), JSON.stringify([hiddenAttachment]),
      JSON.stringify([foreignAttachment])],
  );
  const readerTierBeforeAttachmentExport = (await client.query<{ full_access: boolean }>(
    "SELECT full_access FROM account_tiers WHERE account_id='reader'",
  )).rows[0].full_access;
  assert.equal(existsSync(join(dirname(source), "uploads", "ai-chat-files", readerExportChatId,
    readerAiAttachment.url.split("/").at(-1)!)), true,
  "the fixture's AI original remains in the active archive uploads before export");
  await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='reader'");
  const attachmentExportUrl = securedBase + "/api/account/export/attachments";
  const accountAttachments = await fetch(attachmentExportUrl, { headers });
  assert.equal(accountAttachments.status, 200,
    `an invited member can back up their own visible originals: ${await accountAttachments.clone().text()}`);
  const accountAttachmentZip = join(directory, "reader-account-attachments.zip");
  writeFileSync(accountAttachmentZip, Buffer.from(await accountAttachments.arrayBuffer()));
  const attachmentZip = await openPromise(accountAttachmentZip);
  const attachmentEntries = new Map<string, Buffer>();
  for await (const entry of attachmentZip.eachEntry()) {
    const chunks: Buffer[] = [];
    for await (const chunk of await attachmentZip.openReadStreamPromise(entry))
      chunks.push(Buffer.from(chunk));
    attachmentEntries.set(entry.fileName, Buffer.concat(chunks));
  }
  const attachmentManifest = JSON.parse(attachmentEntries.get("manifest.json")!.toString()) as {
    format: string; version: number;
    attachments: Array<{ archiveId: string; commentId?: string; chatId?: string;
      messageId?: string; path: string; id: string; name: string; sha256: string }>;
  };
  assert.equal(attachmentManifest.format, "drevo-account-attachments");
  assert.equal(attachmentManifest.version, 2);
  assert.equal(attachmentManifest.attachments.length, 2,
    "the bundle includes the reader's AI original but excludes hidden branches and other authors");
  assert.equal(attachmentManifest.attachments[0].archiveId, "runtime-test");
  assert.equal(attachmentManifest.attachments[0].commentId, String(exportAttachmentRows.rows[0].id));
  assert.equal(attachmentManifest.attachments[0].id, visibleAttachment.id);
  assert.equal(attachmentManifest.attachments[0].name, "visible.txt");
  assert.deepEqual(attachmentEntries.get(attachmentManifest.attachments[0].path), visibleAttachmentBytes);
  assert.equal(attachmentManifest.attachments[0].sha256,
    createHash("sha256").update(visibleAttachmentBytes).digest("hex"));
  const ownAiEntry = attachmentManifest.attachments.find((item: { chatId?: string }) =>
    item.chatId === readerExportChatId)!;
  assert.equal(ownAiEntry.messageId,
    String((await client.query("SELECT id FROM ai_chat_messages WHERE chat_id=$1 AND content='reader-export-chat-text'",
      [readerExportChatId])).rows[0].id));
  assert.equal(ownAiEntry.name, readerAiAttachment.name);
  assert.deepEqual(attachmentEntries.get(ownAiEntry.path), readerAiAttachmentBytes);
  assert.equal(ownAiEntry.sha256,
    createHash("sha256").update(readerAiAttachmentBytes).digest("hex"));
  assert.doesNotMatch(JSON.stringify(attachmentManifest),
    /hidden\.txt|stale\.txt|owner\.txt|hidden-internal-prompt|former-scope-secret/);
  assert.equal(attachmentEntries.size, 3);
  await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='reader'");
  try {
    const basicBundle = await fetch(attachmentExportUrl, { headers });
    assert.equal(basicBundle.status, 200,
      "a basic member can still export their discussion original");
    const basicPath = join(directory, "reader-basic-attachments.zip");
    writeFileSync(basicPath, Buffer.from(await basicBundle.arrayBuffer()));
    const basicZip = await openPromise(basicPath);
    for await (const entry of basicZip.eachEntry()) {
      if (entry.fileName !== "manifest.json") continue;
      const chunks: Buffer[] = [];
      for await (const chunk of await basicZip.openReadStreamPromise(entry))
        chunks.push(Buffer.from(chunk));
      const basicManifest = JSON.parse(Buffer.concat(chunks).toString()) as
        { attachments: Array<{ kind: string }> };
      assert.deepEqual(basicManifest.attachments.map((item) => item.kind), ["discussion"],
        "AI originals are excluded after a tier downgrade");
    }
  } finally {
    await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='reader'");
  }
  await client.query("UPDATE archive_memberships SET approved=false WHERE user_id='reader'");
  const revokedAttachmentExport = await fetch(attachmentExportUrl, { headers });
  assert.notEqual(revokedAttachmentExport.status, 200,
    "an unapproved member cannot download their former discussion originals");
  assert.doesNotMatch(await revokedAttachmentExport.text(), /reader-owned-visible-attachment/);
  await client.query("UPDATE archive_memberships SET approved=true WHERE user_id='reader'");
  const attachmentExportAuth = await createAuth(await userStore(app.archive.db), app.archive.db,
    process.env.PUBLIC_ORIGIN);
  const raceAttachmentExport = accountAttachmentExportHttp(
    app.archive.db, attachmentExportAuth,
    () => join(dirname(source), "uploads"),
    async () => {
      await client.query("UPDATE archive_memberships SET approved=false WHERE user_id='reader'");
    },
  );
  const raceAttachmentServer = createServer((req, res) => {
    void raceAttachmentExport(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => raceAttachmentServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = (raceAttachmentServer.address() as { port: number }).port;
    const changedAttachmentExport = await fetch(
      `http://127.0.0.1:${port}/api/account/export/attachments`, { headers });
    assert.equal(changedAttachmentExport.status, 409,
      "revocation after original preflight must block the ZIP before its first byte");
    assert.equal(changedAttachmentExport.headers.get("content-type"), "application/json; charset=utf-8");
    assert.doesNotMatch(await changedAttachmentExport.text(), /reader-owned-visible-attachment/);
  } finally {
    await new Promise<void>((resolve) => raceAttachmentServer.close(() => resolve()));
    await client.query("UPDATE archive_memberships SET approved=true WHERE user_id='reader'");
  }
  const tierAttachmentExport = accountAttachmentExportHttp(
    app.archive.db, attachmentExportAuth,
    () => join(dirname(source), "uploads"),
    async () => {
      await client.query("UPDATE account_tiers SET full_access=false WHERE account_id='reader'");
    },
  );
  const tierAttachmentServer = createServer((req, res) => {
    void tierAttachmentExport(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => tierAttachmentServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = (tierAttachmentServer.address() as { port: number }).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/account/export/attachments`,
      { headers });
    assert.equal(response.status, 409,
      "a completed AI-tier downgrade before delivery blocks the prepared mixed ZIP");
    assert.doesNotMatch(await response.text(), /reader-owned-ai-attachment/);
  } finally {
    await new Promise<void>((resolve) => tierAttachmentServer.close(() => resolve()));
    await client.query("UPDATE account_tiers SET full_access=true WHERE account_id='reader'");
  }
  const detachAttachmentExport = accountAttachmentExportHttp(
    app.archive.db, attachmentExportAuth,
    () => join(dirname(source), "uploads"),
    async () => {
      await client.query("UPDATE person_comments SET attachments='[]'::jsonb WHERE id=$1",
        [exportAttachmentRows.rows[0].id]);
    },
  );
  const detachAttachmentServer = createServer((req, res) => {
    void detachAttachmentExport(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => detachAttachmentServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = (detachAttachmentServer.address() as { port: number }).port;
    const detached = await fetch(`http://127.0.0.1:${port}/api/account/export/attachments`, { headers });
    assert.equal(detached.status, 409,
      "detaching a file after ZIP preflight must block delivery of stale bytes");
    assert.equal(detached.headers.get("content-type"), "application/json; charset=utf-8");
    await detached.text();
  } finally {
    await new Promise<void>((resolve) => detachAttachmentServer.close(() => resolve()));
    await client.query("UPDATE person_comments SET attachments=$1::jsonb WHERE id=$2",
      [JSON.stringify([visibleAttachment]), exportAttachmentRows.rows[0].id]);
  }
  const detachAiExport = accountAttachmentExportHttp(
    app.archive.db, attachmentExportAuth,
    () => join(dirname(source), "uploads"),
    async () => {
      await client.query("UPDATE ai_chat_messages SET data='{}'::jsonb WHERE chat_id=$1 AND content='reader-export-chat-text'",
        [readerExportChatId]);
    },
  );
  const detachAiServer = createServer((req, res) => {
    void detachAiExport(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => detachAiServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = (detachAiServer.address() as { port: number }).port;
    const detached = await fetch(`http://127.0.0.1:${port}/api/account/export/attachments`,
      { headers });
    assert.equal(detached.status, 409,
      "detaching an AI original after ZIP preflight must block delivery");
    assert.equal(detached.headers.get("content-type"), "application/json; charset=utf-8");
    await detached.text();
  } finally {
    await new Promise<void>((resolve) => detachAiServer.close(() => resolve()));
    await client.query("UPDATE ai_chat_messages SET data=$1::jsonb WHERE chat_id=$2 AND content='reader-export-chat-text'",
      [JSON.stringify({ attachments: [readerAiAttachment] }), readerExportChatId]);
  }
  const slowAttachmentBytes = Buffer.alloc(9 * 1024 * 1024, 0x41);
  const [slowAttachment] = await attachmentExportStore.save([
    await prepareCommentFile("large.txt", slowAttachmentBytes),
  ]);
  await client.query(
    `INSERT INTO person_comments(person_id,author_id,author_name,created_ms,text,attachments)
     VALUES('person-a','reader','Reader',$1,'account-export-attachment:slow',$2::jsonb)`,
    [Date.now(), JSON.stringify([slowAttachment])],
  );
  const timedAttachmentExport = accountAttachmentExportHttp(
    app.archive.db, attachmentExportAuth,
    () => join(dirname(source), "uploads"), undefined, 750,
  );
  const timedAttachmentServer = createServer((req, res) => {
    // Deterministic slow-client backpressure: send the first ZIP chunk, then
    // stop draining writes until the server-side deadline aborts the stream.
    const originalWrite = res.write.bind(res);
    let writes = 0;
    res.write = ((...args: Parameters<typeof res.write>) => {
      if (writes++ > 0) return false;
      return originalWrite(...args);
    }) as typeof res.write;
    void timedAttachmentExport(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => timedAttachmentServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = (timedAttachmentServer.address() as { port: number }).port;
    await new Promise<void>((resolve, reject) => {
      let abortStalled = () => {};
      const timer = setTimeout(() => {
        abortStalled();
        reject(new Error("stalled account ZIP did not abort"));
      }, 5_000);
      const request = httpGet(`http://127.0.0.1:${port}/api/account/export/attachments`,
        { headers }, (response) => {
          try { assert.equal(response.statusCode, 200); }
          catch (error) { clearTimeout(timer); reject(error); response.destroy(); return; }
          response.pause();
          response.once("close", () => { clearTimeout(timer); resolve(); });
        });
      abortStalled = () => request.destroy();
      request.on("error", (error) => { clearTimeout(timer); reject(error); });
    });
    let released = false;
    for (let attempt = 0; attempt < 20 && !released; attempt++) {
      try {
        await client.query("SELECT id FROM archives WHERE id='runtime-test' FOR UPDATE NOWAIT");
        released = true;
      } catch (error) {
        if ((error as { code?: string }).code !== "55P03") throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    assert.equal(released, true,
      "a timed-out slow ZIP client must release its archive lock and PostgreSQL transaction");
  } finally {
    await new Promise<void>((resolve) => timedAttachmentServer.close(() => resolve()));
  }
  const preHeaderTimeout = accountAttachmentExportHttp(
    app.archive.db, attachmentExportAuth,
    () => join(dirname(source), "uploads"),
    async () => { await new Promise((resolve) => setTimeout(resolve, 150)); }, 50,
  );
  const preHeaderServer = createServer((req, res) => {
    void preHeaderTimeout(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => preHeaderServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = (preHeaderServer.address() as { port: number }).port;
    const timedOut = await fetch(`http://127.0.0.1:${port}/api/account/export/attachments`,
      { headers });
    assert.equal(timedOut.status, 503, "an expired export must fail before ZIP headers");
    assert.equal(timedOut.headers.get("retry-after"), "30");
    await timedOut.text();
  } finally {
    await new Promise<void>((resolve) => preHeaderServer.close(() => resolve()));
  }
  await attachmentExportStore.remove([visibleAttachment]);
  const missingAttachmentExport = await fetch(attachmentExportUrl, { headers });
  assert.equal(missingAttachmentExport.status, 409,
    "a missing original must fail explicitly before starting the ZIP");
  assert.equal(missingAttachmentExport.headers.get("content-type"), "application/json; charset=utf-8");
  await client.query("DELETE FROM person_comments WHERE text LIKE 'account-export-attachment:%'");
  await attachmentExportStore.remove([visibleAttachment, hiddenAttachment, foreignAttachment, slowAttachment]);
  await client.query("UPDATE account_tiers SET full_access=$1 WHERE account_id='reader'",
    [readerTierBeforeAttachmentExport]);
  const ownerCommentExport = await fetch(accountExportUrl, { headers: ownerHeaders })
    .then((response) => response.json());
  assert.deepEqual(new Set(ownerCommentExport.archives.map((item: { id: string }) => item.id)),
    new Set(["runtime-test", "other-archive"]));
  assert.deepEqual(new Set(ownerCommentExport.archives.flatMap((archive: { ownComments: Array<{ text: string }> }) =>
    archive.ownComments.map((item) => item.text).filter((value) => value.startsWith("account-export-probe:")))),
  new Set(["account-export-probe:other-owner", "account-export-probe:root-owner"]),
  "the owner receives only their own comments across their current memberships");
  const scopedDocumentId = randomUUID();
  const scopedDocumentFile = `${randomUUID()}.pdf`;
  const scopedUploads = join(dirname(source), "uploads");
  const scopedDocumentBytes = Buffer.concat([
    Buffer.from("%PDF-1.4\nscoped-document-secret\n"), Buffer.alloc(128 * 1024, 0x58),
  ]);
  writeFileSync(join(scopedUploads, scopedDocumentFile), scopedDocumentBytes);
  await client.query(
    `INSERT INTO relations(id,ordinal,source,target,type)
     VALUES('document-access-parent',(SELECT COALESCE(max(ordinal),0)+1 FROM relations),
       'account-export-hidden','person-a','parent')`,
  );
  await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");
  await client.query(
    `INSERT INTO documents(id,ordinal,title,title_search,file_name,file_size,uploaded_by,created_at)
     VALUES($1,(SELECT COALESCE(max(ordinal),0)+1 FROM documents),
       'Scoped document','scoped document',$2,$3,'owner',$4)`,
    [scopedDocumentId, scopedDocumentFile, scopedDocumentBytes.length, new Date().toISOString()],
  );
  await client.query(
    "INSERT INTO document_people(document_id,person_id) VALUES($1,'account-export-hidden')",
    [scopedDocumentId],
  );
  const scopedDocumentPath = `/api/documents/${scopedDocumentId}/file`;
  const firstDocumentDownload = await fetch(securedBase + scopedDocumentPath, { headers });
  assert.equal(firstDocumentDownload.status, 200,
    "the scoped reader initially sees a document linked to an ancestor");
  assert.match(await firstDocumentDownload.text(), /scoped-document-secret/);
  const documentMetadataAuth = await createAuth(await userStore(app.archive.db),
    app.archive.db, process.env.PUBLIC_ORIGIN);
  for (const path of [`/api/documents/${scopedDocumentId}`,
    "/api/documents?personId=account-export-hidden"]) {
    let releaseMetadata!: () => void;
    let metadataReady!: () => void;
    const metadataGate = new Promise<void>((resolve) => { releaseMetadata = resolve; });
    const metadataReached = new Promise<void>((resolve) => { metadataReady = resolve; });
    const handler = documentsHttp({
      archive: app.archive, auth: documentMetadataAuth, media: mediaStore(scopedUploads),
      uploadsDirectory: scopedUploads,
      beforeMetadataDelivery: async () => { metadataReady(); await metadataGate; },
    });
    const server = createServer((req, res) => {
      void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const localBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const pending = fetch(localBase + path, { headers });
      await Promise.race([metadataReached,
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Document metadata barrier missed")), 10_000))]);
      const revoked = await fetch(securedBase + "/api/users/reader", {
        method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
      });
      assert.equal(revoked.status, 200);
      releaseMetadata();
      const delivered = await pending;
      const body = await delivered.text();
      assert.ok(delivered.status === 403 || delivered.status === 404,
        `revoked metadata ${path} returned ${delivered.status}`);
      assert.doesNotMatch(body, /Scoped document/);
    } finally {
      releaseMetadata();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='runtime-test' AND user_id='reader'");
    }
  }
  const parallelMetadata = await Promise.race([
    Promise.all(Array.from({ length: 12 }, async () => {
      const response = await fetch(securedBase + `/api/documents/${scopedDocumentId}`, { headers });
      return { status: response.status, title: (await response.json()).title };
    })),
    new Promise<never>((_, reject) => setTimeout(() =>
      reject(new Error("Parallel metadata reads exhausted the PostgreSQL pool")), 10_000)),
  ]);
  assert.ok(parallelMetadata.every((item) =>
    item.status === 200 && item.title === "Scoped document"));
  const metadataSessionToken = newSessionToken();
  await client.query("INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'reader',$2)",
    [sessionTokenHash(metadataSessionToken), Date.now() + 60_000]);
  const metadataSessionHeaders = { ...headers, Cookie: `drevo_session=${metadataSessionToken}` };
  let releaseSessionMetadata!: () => void;
  let sessionMetadataReady!: () => void;
  const sessionMetadataGate = new Promise<void>((resolve) => { releaseSessionMetadata = resolve; });
  const sessionMetadataReached = new Promise<void>((resolve) => { sessionMetadataReady = resolve; });
  const sessionMetadataHandler = documentsHttp({
    archive: app.archive, auth: documentMetadataAuth, media: mediaStore(scopedUploads),
    uploadsDirectory: scopedUploads,
    beforeMetadataDelivery: async () => { sessionMetadataReady(); await sessionMetadataGate; },
  });
  const sessionMetadataServer = createServer((req, res) => {
    void sessionMetadataHandler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => sessionMetadataServer.listen(0, "127.0.0.1", resolve));
  try {
    const localBase = `http://127.0.0.1:${(sessionMetadataServer.address() as { port: number }).port}`;
    const pending = fetch(localBase + `/api/documents/${scopedDocumentId}`,
      { headers: metadataSessionHeaders });
    await Promise.race([sessionMetadataReached,
      new Promise<never>((_, reject) => setTimeout(() =>
        reject(new Error("Metadata session barrier missed")), 10_000))]);
    assert.equal((await fetch(securedBase + "/auth/logout", {
      method: "POST", headers: metadataSessionHeaders,
    })).status, 200);
    releaseSessionMetadata();
    const delivered = await pending;
    assert.equal(delivered.status, 404);
    assert.doesNotMatch(await delivered.text(), /Scoped document/);
  } finally {
    releaseSessionMetadata();
    sessionMetadataServer.closeAllConnections();
    await new Promise<void>((resolve) => sessionMetadataServer.close(() => resolve()));
    await client.query("DELETE FROM account_sessions WHERE token_hash=$1",
      [sessionTokenHash(metadataSessionToken)]);
  }
  let releaseLockedMetadata!: () => void;
  let lockedMetadataReady!: () => void;
  const lockedMetadataGate = new Promise<void>((resolve) => { releaseLockedMetadata = resolve; });
  const lockedMetadataReached = new Promise<void>((resolve) => { lockedMetadataReady = resolve; });
  const lockedMetadataHandler = documentsHttp({
    archive: app.archive, auth: documentMetadataAuth, media: mediaStore(scopedUploads),
    uploadsDirectory: scopedUploads,
    beforeLockedMetadataDelivery: async () => {
      lockedMetadataReady(); await lockedMetadataGate;
    },
  });
  const lockedMetadataServer = createServer((req, res) => {
    void lockedMetadataHandler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => lockedMetadataServer.listen(0, "127.0.0.1", resolve));
  let pendingMetadataRevoke: Promise<Response> | undefined;
  try {
    const localBase = `http://127.0.0.1:${(lockedMetadataServer.address() as { port: number }).port}`;
    const pending = fetch(localBase + `/api/documents/${scopedDocumentId}`, { headers });
    await Promise.race([lockedMetadataReached,
      new Promise<never>((_, reject) => setTimeout(() =>
        reject(new Error("Locked metadata barrier missed")), 10_000))]);
    pendingMetadataRevoke = fetch(securedBase + "/api/users/reader", {
      method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
    });
    assert.equal(await Promise.race([pendingMetadataRevoke.then(() => "completed"),
      new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 250))]),
    "waiting", "membership revoke must wait for the JSON handoff");
    releaseLockedMetadata();
    const delivered = await pending;
    assert.equal(delivered.status, 200);
    assert.equal((await delivered.json()).title, "Scoped document");
    assert.equal((await pendingMetadataRevoke).status, 200);
    assert.equal((await fetch(localBase + `/api/documents/${scopedDocumentId}`,
      { headers })).status, 401);
  } finally {
    releaseLockedMetadata();
    lockedMetadataServer.closeAllConnections();
    await pendingMetadataRevoke?.catch(() => {});
    await new Promise<void>((resolve) => lockedMetadataServer.close(() => resolve()));
    await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='runtime-test' AND user_id='reader'");
  }
  let releaseUnlinkedMetadata!: () => void;
  let unlinkedMetadataReady!: () => void;
  const unlinkedMetadataGate = new Promise<void>((resolve) => { releaseUnlinkedMetadata = resolve; });
  const unlinkedMetadataReached = new Promise<void>((resolve) => { unlinkedMetadataReady = resolve; });
  const unlinkedMetadataHandler = documentsHttp({
    archive: app.archive, auth: documentMetadataAuth, media: mediaStore(scopedUploads),
    uploadsDirectory: scopedUploads,
    beforeMetadataDelivery: async () => { unlinkedMetadataReady(); await unlinkedMetadataGate; },
  });
  const unlinkedMetadataServer = createServer((req, res) => {
    void unlinkedMetadataHandler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => unlinkedMetadataServer.listen(0, "127.0.0.1", resolve));
  try {
    const localBase = `http://127.0.0.1:${(unlinkedMetadataServer.address() as { port: number }).port}`;
    const pending = fetch(localBase + `/api/documents/${scopedDocumentId}`, { headers });
    await Promise.race([unlinkedMetadataReached,
      new Promise<never>((_, reject) => setTimeout(() =>
        reject(new Error("Unlinked metadata barrier missed")), 10_000))]);
    await client.query("DELETE FROM document_people WHERE document_id=$1", [scopedDocumentId]);
    releaseUnlinkedMetadata();
    const delivered = await pending;
    assert.equal(delivered.status, 404,
      "removing the scoped person's document association must hide metadata");
    assert.doesNotMatch(await delivered.text(), /Scoped document/);
  } finally {
    releaseUnlinkedMetadata();
    unlinkedMetadataServer.closeAllConnections();
    await new Promise<void>((resolve) => unlinkedMetadataServer.close(() => resolve()));
    await client.query("INSERT INTO document_people(document_id,person_id) VALUES($1,'account-export-hidden') ON CONFLICT DO NOTHING",
      [scopedDocumentId]);
  }
  const offPageDocumentId = randomUUID();
  await client.query(
    `INSERT INTO documents(id,ordinal,title,title_search,file_name,file_size,uploaded_by,created_at)
     VALUES($1,(SELECT COALESCE(max(ordinal),0)+1 FROM documents),
       'Off-page scoped document','off-page scoped document',$2,1,'owner','2000-01-01T00:00:00.000Z')`,
    [offPageDocumentId, `${randomUUID()}.pdf`],
  );
  await client.query(
    "INSERT INTO document_people(document_id,person_id) VALUES($1,'account-export-hidden')",
    [offPageDocumentId],
  );
  let releaseCountMetadata!: () => void;
  let countMetadataReady!: () => void;
  const countMetadataGate = new Promise<void>((resolve) => { releaseCountMetadata = resolve; });
  const countMetadataReached = new Promise<void>((resolve) => { countMetadataReady = resolve; });
  const countMetadataHandler = documentsHttp({
    archive: app.archive, auth: documentMetadataAuth, media: mediaStore(scopedUploads),
    uploadsDirectory: scopedUploads,
    beforeMetadataDelivery: async () => { countMetadataReady(); await countMetadataGate; },
  });
  const countMetadataServer = createServer((req, res) => {
    void countMetadataHandler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => countMetadataServer.listen(0, "127.0.0.1", resolve));
  try {
    const localBase = `http://127.0.0.1:${(countMetadataServer.address() as { port: number }).port}`;
    const pending = fetch(localBase +
      "/api/documents?personId=account-export-hidden&limit=1", { headers });
    await Promise.race([countMetadataReached,
      new Promise<never>((_, reject) => setTimeout(() =>
        reject(new Error("Off-page metadata count barrier missed")), 10_000))]);
    await client.query("DELETE FROM document_people WHERE document_id=$1", [offPageDocumentId]);
    releaseCountMetadata();
    const delivered = await pending;
    assert.equal(delivered.status, 403,
      "removing an off-page scoped association must not deliver its stale total");
    assert.doesNotMatch(await delivered.text(), /Off-page scoped document/);
  } finally {
    releaseCountMetadata();
    countMetadataServer.closeAllConnections();
    await new Promise<void>((resolve) => countMetadataServer.close(() => resolve()));
    await client.query("DELETE FROM documents WHERE id=$1", [offPageDocumentId]);
  }
  let releaseBusyMetadata!: () => void;
  let busyMetadataReady!: () => void;
  const busyMetadataGate = new Promise<void>((resolve) => { releaseBusyMetadata = resolve; });
  const busyMetadataReached = new Promise<void>((resolve) => { busyMetadataReady = resolve; });
  const busyMetadataHandler = documentsHttp({
    archive: app.archive, auth: documentMetadataAuth, media: mediaStore(scopedUploads),
    uploadsDirectory: scopedUploads,
    beforeMetadataDelivery: async () => { busyMetadataReady(); await busyMetadataGate; },
  });
  const busyMetadataServer = createServer((req, res) => {
    void busyMetadataHandler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => busyMetadataServer.listen(0, "127.0.0.1", resolve));
  try {
    const localBase = `http://127.0.0.1:${(busyMetadataServer.address() as { port: number }).port}`;
    const pending = fetch(localBase + `/api/documents/${scopedDocumentId}`, { headers });
    await Promise.race([busyMetadataReached,
      new Promise<never>((_, reject) => setTimeout(() =>
        reject(new Error("Busy metadata barrier missed")), 10_000))]);
    await client.query("BEGIN");
    try {
      await client.query("UPDATE archives SET revision=revision WHERE id='runtime-test'");
      releaseBusyMetadata();
      const delivered = await pending;
      assert.equal(delivered.status, 409);
      assert.doesNotMatch(await delivered.text(), /Scoped document/);
    } finally {
      await client.query("ROLLBACK");
    }
  } finally {
    releaseBusyMetadata();
    busyMetadataServer.closeAllConnections();
    await new Promise<void>((resolve) => busyMetadataServer.close(() => resolve()));
  }
  let releaseUnscopedMetadata!: () => void;
  let unscopedMetadataReady!: () => void;
  const unscopedMetadataGate = new Promise<void>((resolve) => { releaseUnscopedMetadata = resolve; });
  const unscopedMetadataReached = new Promise<void>((resolve) => { unscopedMetadataReady = resolve; });
  const unscopedMetadataHandler = documentsHttp({
    archive: app.archive, auth: documentMetadataAuth, media: mediaStore(scopedUploads),
    uploadsDirectory: scopedUploads,
    beforeMetadataDelivery: async () => { unscopedMetadataReady(); await unscopedMetadataGate; },
  });
  const unscopedMetadataServer = createServer((req, res) => {
    void unscopedMetadataHandler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => unscopedMetadataServer.listen(0, "127.0.0.1", resolve));
  try {
    const localBase = `http://127.0.0.1:${(unscopedMetadataServer.address() as { port: number }).port}`;
    const pending = fetch(localBase + "/api/documents?limit=20", { headers: ownerHeaders });
    await Promise.race([unscopedMetadataReached,
      new Promise<never>((_, reject) => setTimeout(() =>
        reject(new Error("Unscoped metadata barrier missed")), 10_000))]);
    await client.query("BEGIN");
    try {
      await client.query("UPDATE archives SET revision=revision WHERE id='runtime-test'");
      releaseUnscopedMetadata();
      const delivered = await Promise.race([pending,
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Unscoped metadata waited for unrelated archive write")), 10_000))]);
      assert.equal(delivered.status, 200,
        "an all-access metadata read must not contend with unrelated graph writes");
      assert.ok((await delivered.json()).items.some((item: { id: string }) =>
        item.id === scopedDocumentId));
    } finally {
      await client.query("ROLLBACK");
    }
  } finally {
    releaseUnscopedMetadata();
    unscopedMetadataServer.closeAllConnections();
    await new Promise<void>((resolve) => unscopedMetadataServer.close(() => resolve()));
  }
  let releaseEditedMetadata!: () => void;
  let editedMetadataReady!: () => void;
  const editedMetadataGate = new Promise<void>((resolve) => { releaseEditedMetadata = resolve; });
  const editedMetadataReached = new Promise<void>((resolve) => { editedMetadataReady = resolve; });
  const editedMetadataHandler = documentsHttp({
    archive: app.archive, auth: documentMetadataAuth, media: mediaStore(scopedUploads),
    uploadsDirectory: scopedUploads,
    beforeMetadataDelivery: async () => { editedMetadataReady(); await editedMetadataGate; },
  });
  const editedMetadataServer = createServer((req, res) => {
    void editedMetadataHandler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => editedMetadataServer.listen(0, "127.0.0.1", resolve));
  try {
    const localBase = `http://127.0.0.1:${(editedMetadataServer.address() as { port: number }).port}`;
    const pending = fetch(localBase + `/api/documents/${scopedDocumentId}`,
      { headers: ownerHeaders });
    await Promise.race([editedMetadataReached,
      new Promise<never>((_, reject) => setTimeout(() =>
        reject(new Error("Edited metadata barrier missed")), 10_000))]);
    await client.query("UPDATE documents SET description='updated' WHERE id=$1",
      [scopedDocumentId]);
    releaseEditedMetadata();
    const delivered = await pending;
    assert.equal(delivered.status, 404,
      "a completed edit must not deliver the stale document metadata snapshot");
    assert.doesNotMatch(await delivered.text(), /Scoped document/);
  } finally {
    releaseEditedMetadata();
    editedMetadataServer.closeAllConnections();
    await new Promise<void>((resolve) => editedMetadataServer.close(() => resolve()));
    await client.query("UPDATE documents SET description='' WHERE id=$1", [scopedDocumentId]);
  }
  const unreadMetadata = await fetch(securedBase + `/api/documents/${scopedDocumentId}`,
    { headers });
  assert.equal(unreadMetadata.status, 200);
  const revokeAfterMetadataHandoff = await fetch(securedBase + "/api/users/reader", {
    method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
  });
  assert.equal(revokeAfterMetadataHandoff.status, 200,
    "a client delaying body consumption must not retain the archive lock");
  assert.equal((await unreadMetadata.json()).title, "Scoped document");
  await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='runtime-test' AND user_id='reader'");
  console.log("runtime_document_metadata_delivery_revocation_ok");
  const parallelDocuments = await Promise.race([
    Promise.all(Array.from({ length: 12 }, async () => {
      const response = await fetch(securedBase + scopedDocumentPath, { headers });
      return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
    })),
    new Promise<never>((_, reject) => setTimeout(() =>
      reject(new Error("Parallel PDF downloads exhausted the PostgreSQL pool")), 10_000)),
  ]);
  assert.equal(parallelDocuments.length, 12);
  assert.ok(parallelDocuments.every((download) =>
    download.status === 200 && download.bytes === scopedDocumentBytes.length));
  const documentAuth = await createAuth(await userStore(app.archive.db), app.archive.db,
    process.env.PUBLIC_ORIGIN);
  let releaseDocumentFile!: () => void;
  let documentFileReady!: () => void;
  const documentFileGate = new Promise<void>((resolve) => { releaseDocumentFile = resolve; });
  const documentFileReached = new Promise<void>((resolve) => { documentFileReady = resolve; });
  const documentDelivery = documentsHttp({
    archive: app.archive, auth: documentAuth, media: mediaStore(scopedUploads),
    uploadsDirectory: scopedUploads,
    beforeFileDelivery: async () => { documentFileReady(); await documentFileGate; },
  });
  const documentDeliveryServer = createServer((req, res) => {
    void documentDelivery(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => documentDeliveryServer.listen(0, "127.0.0.1", resolve));
  try {
    const localBase = `http://127.0.0.1:${(documentDeliveryServer.address() as { port: number }).port}`;
    const pendingDocument = fetch(localBase + scopedDocumentPath, { headers });
    await Promise.race([documentFileReached,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("PDF delivery barrier missed")), 10_000))]);
    const revokedDocumentReader = await fetch(securedBase + "/api/users/reader", {
      method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
    });
    assert.equal(revokedDocumentReader.status, 200);
    releaseDocumentFile();
    const deliveredDocument = await pendingDocument;
    assert.equal(deliveredDocument.status, 404,
      "a completed membership revocation must prevent PDF delivery");
    assert.doesNotMatch(await deliveredDocument.text(), /scoped-document-secret/);
    assert.equal((await fetch(localBase + scopedDocumentPath, { headers })).status, 401);
  } finally {
    releaseDocumentFile();
    documentDeliveryServer.closeAllConnections();
    await new Promise<void>((resolve) => documentDeliveryServer.close(() => resolve()));
    await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='runtime-test' AND user_id='reader'");
  }
  let releaseLockedDocument!: () => void;
  let lockedDocumentReady!: () => void;
  const lockedDocumentGate = new Promise<void>((resolve) => { releaseLockedDocument = resolve; });
  const lockedDocumentReached = new Promise<void>((resolve) => { lockedDocumentReady = resolve; });
  const lockedDocumentDelivery = documentsHttp({
    archive: app.archive, auth: documentAuth, media: mediaStore(scopedUploads),
    uploadsDirectory: scopedUploads,
    beforeLockedFileDelivery: async () => {
      lockedDocumentReady();
      await lockedDocumentGate;
    },
  });
  const lockedDocumentServer = createServer((req, res) => {
    void lockedDocumentDelivery(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => lockedDocumentServer.listen(0, "127.0.0.1", resolve));
  let pendingDocumentRevoke: Promise<Response> | undefined;
  try {
    const localBase = `http://127.0.0.1:${(lockedDocumentServer.address() as { port: number }).port}`;
    const pendingDocument = fetch(localBase + scopedDocumentPath, { headers });
    await Promise.race([lockedDocumentReached,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Locked PDF barrier missed")), 10_000))]);
    pendingDocumentRevoke = fetch(securedBase + "/api/users/reader", {
      method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
    });
    assert.equal(await Promise.race([pendingDocumentRevoke.then(() => "completed"),
      new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 250))]), "waiting",
    "membership revocation must wait until the first PDF bytes are handed off");
    releaseLockedDocument();
    const deliveredDocument = await pendingDocument;
    assert.equal(deliveredDocument.status, 200);
    assert.match(await deliveredDocument.text(), /scoped-document-secret/);
    assert.equal((await pendingDocumentRevoke).status, 200);
    assert.equal((await fetch(localBase + scopedDocumentPath, { headers })).status, 401);
  } finally {
    releaseLockedDocument();
    lockedDocumentServer.closeAllConnections();
    await pendingDocumentRevoke?.catch(() => {});
    await new Promise<void>((resolve) => lockedDocumentServer.close(() => resolve()));
    await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='runtime-test' AND user_id='reader'");
  }
  const documentSessionToken = newSessionToken();
  await client.query("INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'reader',$2)",
    [sessionTokenHash(documentSessionToken), Date.now() + 60_000]);
  const documentSessionHeaders = { ...headers, Cookie: `drevo_session=${documentSessionToken}` };
  let releaseSessionDocument!: () => void;
  let sessionDocumentReady!: () => void;
  const sessionDocumentGate = new Promise<void>((resolve) => { releaseSessionDocument = resolve; });
  const sessionDocumentReached = new Promise<void>((resolve) => { sessionDocumentReady = resolve; });
  const sessionDocumentDelivery = documentsHttp({
    archive: app.archive, auth: documentAuth, media: mediaStore(scopedUploads),
    uploadsDirectory: scopedUploads,
    beforeFileDelivery: async () => { sessionDocumentReady(); await sessionDocumentGate; },
  });
  const sessionDocumentServer = createServer((req, res) => {
    void sessionDocumentDelivery(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => sessionDocumentServer.listen(0, "127.0.0.1", resolve));
  try {
    const localBase = `http://127.0.0.1:${(sessionDocumentServer.address() as { port: number }).port}`;
    const pendingDocument = fetch(localBase + scopedDocumentPath, { headers: documentSessionHeaders });
    await Promise.race([sessionDocumentReached,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Session PDF barrier missed")), 10_000))]);
    assert.equal((await fetch(securedBase + "/auth/logout", {
      method: "POST", headers: documentSessionHeaders,
    })).status, 200);
    releaseSessionDocument();
    const deliveredDocument = await pendingDocument;
    assert.equal(deliveredDocument.status, 404,
      "a completed session revocation must prevent PDF delivery");
    assert.doesNotMatch(await deliveredDocument.text(), /scoped-document-secret/);
    assert.equal((await fetch(localBase + scopedDocumentPath,
      { headers: documentSessionHeaders })).status, 401);
  } finally {
    releaseSessionDocument();
    sessionDocumentServer.closeAllConnections();
    await new Promise<void>((resolve) => sessionDocumentServer.close(() => resolve()));
    await client.query("DELETE FROM account_sessions WHERE token_hash=$1",
      [sessionTokenHash(documentSessionToken)]);
  }
  let releaseDocumentRemainder!: () => void;
  let documentRemainderReady!: () => void;
  const documentRemainderGate = new Promise<void>((resolve) => { releaseDocumentRemainder = resolve; });
  const documentRemainderReached = new Promise<void>((resolve) => { documentRemainderReady = resolve; });
  const stalledDocumentDelivery = documentsHttp({
    archive: app.archive, auth: documentAuth, media: mediaStore(scopedUploads),
    uploadsDirectory: scopedUploads,
    beforeStreamRemainder: async () => { documentRemainderReady(); await documentRemainderGate; },
  });
  const stalledDocumentServer = createServer((req, res) => {
    void stalledDocumentDelivery(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => stalledDocumentServer.listen(0, "127.0.0.1", resolve));
  try {
    const localBase = `http://127.0.0.1:${(stalledDocumentServer.address() as { port: number }).port}`;
    const stalled = fetch(localBase + scopedDocumentPath, { headers })
      .then((response) => response.arrayBuffer());
    await Promise.race([documentRemainderReached,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("PDF remainder barrier missed")), 10_000))]);
    const afterStartRevoke = await fetch(securedBase + "/api/users/reader", {
      method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
    });
    assert.equal(afterStartRevoke.status, 200,
      "a slow PDF remainder must not retain the archive lock or PG connection");
    assert.equal((await fetch(securedBase + scopedDocumentPath, { headers })).status, 401);
    releaseDocumentRemainder();
    assert.equal((await stalled).byteLength, scopedDocumentBytes.length,
      "a download that began before revocation may finish its remaining bytes");
  } finally {
    releaseDocumentRemainder();
    stalledDocumentServer.closeAllConnections();
    await new Promise<void>((resolve) => stalledDocumentServer.close(() => resolve()));
    await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='runtime-test' AND user_id='reader'");
  }
  let releaseAbortedDocument!: () => void;
  let abortedDocumentReady!: () => void;
  const abortedDocumentGate = new Promise<void>((resolve) => { releaseAbortedDocument = resolve; });
  const abortedDocumentReached = new Promise<void>((resolve) => { abortedDocumentReady = resolve; });
  const abortedDocumentDelivery = documentsHttp({
    archive: app.archive, auth: documentAuth, media: mediaStore(scopedUploads),
    uploadsDirectory: scopedUploads,
    beforeStreamRemainder: async () => { abortedDocumentReady(); await abortedDocumentGate; },
  });
  const abortedDocumentServer = createServer((req, res) => {
    void abortedDocumentDelivery(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => abortedDocumentServer.listen(0, "127.0.0.1", resolve));
  const documentAbortController = new AbortController();
  try {
    const localBase = `http://127.0.0.1:${(abortedDocumentServer.address() as { port: number }).port}`;
    const aborted = fetch(localBase + scopedDocumentPath,
      { headers, signal: documentAbortController.signal }).then((response) => response.arrayBuffer());
    await Promise.race([abortedDocumentReached,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("PDF abort barrier missed")), 10_000))]);
    documentAbortController.abort();
    releaseAbortedDocument();
    await assert.rejects(aborted, "a disconnected PDF reader must stop receiving bytes");
    assert.equal((await fetch(securedBase + scopedDocumentPath, { headers })).status, 200);
  } finally {
    documentAbortController.abort();
    releaseAbortedDocument();
    abortedDocumentServer.closeAllConnections();
    await new Promise<void>((resolve) => abortedDocumentServer.close(() => resolve()));
  }
  console.log("runtime_document_file_delivery_revocation_ok");
  const raceDocumentDownload = async (
    change: () => Promise<void>,
    path = scopedDocumentPath,
  ) => {
    let reachedRead!: () => void;
    let resumeRead!: () => void;
    const readReady = new Promise<void>((resolve) => { reachedRead = resolve; });
    const readGate = new Promise<void>((resolve) => { resumeRead = resolve; });
    let reads = 0;
    const delayedArchive = {
      ...app!.archive,
      read: async () => {
        throw new Error("Document file authorization must not read the full archive");
      },
      visibleIds: Object.assign(async (user: ArchiveUser) => {
        const ids = await app!.archive.visibleIds(user);
        if (reads++ === 0) {
          // File authorization reads revision and visibility in one read-only
          // snapshot. Commit the revoke after that snapshot has allowed access,
          // before its IDs can reach the final delivery checks.
          assert.equal(app!.archive.db.inTransaction(), true);
          assert.ok(ids.has("account-export-hidden"), "the prepared snapshot must initially allow the document");
          reachedRead();
          await readGate;
        }
        return ids;
      }, { close: app!.archive.visibleIds.close }),
    };
    const download = documentsHttp({
      archive: delayedArchive,
      auth: documentAuth,
      media: mediaStore(scopedUploads),
      uploadsDirectory: scopedUploads,
    });
    const downloadServer = createServer((req, res) => {
      void download(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => downloadServer.listen(0, "127.0.0.1", resolve));
    try {
      const port = (downloadServer.address() as { port: number }).port;
      const pending = fetch(`http://127.0.0.1:${port}${path}`, { headers });
      await Promise.race([
        readReady,
        pending.then(() => { throw new Error("Document sent before snapshot barrier"); }),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(new Error("Document read did not reach barrier")), 10_000);
          timer.unref();
        }),
      ]);
      await change();
      resumeRead();
      const response = await pending;
      assert.equal(response.status, 404,
        "a document hidden while preparing its download must not be delivered");
      assert.doesNotMatch(await response.text(), /scoped-document-secret/);
    } finally {
      resumeRead();
      await new Promise<void>((resolve) => downloadServer.close(() => resolve()));
      await download.close();
    }
  };
  await raceDocumentDownload(async () => {
    await client.query("DELETE FROM relations WHERE id='document-access-parent'");
    await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");
  });
  await client.query(
    `INSERT INTO relations(id,ordinal,source,target,type)
     VALUES('document-access-parent',(SELECT COALESCE(max(ordinal),0)+1 FROM relations),
       'account-export-hidden','person-a','parent')`,
  );
  await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");
  const relinkedDocumentDownload = await fetch(securedBase + scopedDocumentPath, { headers });
  assert.equal(relinkedDocumentDownload.status, 200);
  assert.match(await relinkedDocumentDownload.text(), /scoped-document-secret/);
  await raceDocumentDownload(async () => {
    await client.query("DELETE FROM document_people WHERE document_id=$1", [scopedDocumentId]);
  });
  await client.query("DELETE FROM documents WHERE id=$1", [scopedDocumentId]);
  rmSync(join(scopedUploads, scopedDocumentFile));
  const scopedTiffId = randomUUID();
  const scopedTiffFile = `${randomUUID()}.tif`;
  const scopedTiff = await sampleTiff();
  writeFileSync(join(scopedUploads, scopedTiffFile), scopedTiff);
  await client.query(
    `INSERT INTO documents(id,ordinal,title,title_search,file_name,file_size,uploaded_by,created_at)
     VALUES($1,(SELECT COALESCE(max(ordinal),0)+1 FROM documents),
       'Scoped TIFF','scoped tiff',$2,$3,'owner',$4)`,
    [scopedTiffId, scopedTiffFile, scopedTiff.length, new Date().toISOString()],
  );
  await client.query(
    "INSERT INTO document_people(document_id,person_id) VALUES($1,'account-export-hidden')",
    [scopedTiffId],
  );
  const scopedTiffPages = `/api/documents/${scopedTiffId}/file?reader=pages`;
  const visibleTiffPages = await fetch(securedBase + scopedTiffPages, { headers });
  assert.equal(visibleTiffPages.status, 200);
  assert.equal((await visibleTiffPages.json()).pages.length, 3);
  const raceTiffFinalDelivery = async (path: string) => {
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const ready = new Promise<void>((resolve) => { reached = resolve; });
    const handler = documentsHttp({
      archive: app!.archive, auth: documentAuth, media: mediaStore(scopedUploads),
      uploadsDirectory: scopedUploads,
      beforeFileDelivery: async () => { reached(); await gate; },
    });
    const server = createServer((req, res) => {
      void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const localBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const pending = fetch(localBase + path, { headers });
      await Promise.race([ready,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("TIFF delivery barrier missed")), 10_000))]);
      assert.equal((await fetch(securedBase + "/api/users/reader", {
        method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
      })).status, 200);
      release();
      const response = await pending;
      assert.equal(response.status, 404,
        "a completed membership revocation must prevent TIFF reader delivery");
      assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
      await response.text();
    } finally {
      release();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='runtime-test' AND user_id='reader'");
    }
  };
  await raceTiffFinalDelivery(scopedTiffPages);
  await raceTiffFinalDelivery(`/api/documents/${scopedTiffId}/file?reader=page&page=1`);
  console.log("runtime_document_reader_delivery_revocation_ok");
  await raceDocumentDownload(async () => {
    await client.query("DELETE FROM document_people WHERE document_id=$1", [scopedTiffId]);
  }, scopedTiffPages);
  await client.query("DELETE FROM documents WHERE id=$1", [scopedTiffId]);
  await client.query("DELETE FROM relations WHERE id='document-access-parent'");
  rmSync(join(scopedUploads, scopedTiffFile));
  const attachmentBytes = await sharp({
    create: { width: 3, height: 3, channels: 3, background: "blue" },
  }).png().toBuffer();
  const attachmentStore = discussionAttachmentStore(scopedUploads);
  const [attachment] = await attachmentStore.save([
    await prepareCommentFile("scoped-attachment.png", attachmentBytes),
  ]);
  const attachmentComment = await client.query(
    `INSERT INTO person_comments(person_id,author_id,author_name,created_ms,text,attachments)
     VALUES('account-export-hidden','owner','Owner',$1,'Scoped attachment',$2::jsonb)
     RETURNING id`,
    [Date.now(), JSON.stringify([attachment])],
  );
  const attachmentId = Number(attachmentComment.rows[0].id);
  const attachmentPath = `/api/people/account-export-hidden/discussion/${attachmentId}/attachments/${attachment.id}`;
  await client.query(
    `INSERT INTO relations(id,ordinal,source,target,type)
     VALUES('attachment-access-parent',(SELECT COALESCE(max(ordinal),0)+1 FROM relations),
       'account-export-hidden','person-a','parent')`,
  );
  await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");
  const initialAttachment = await fetch(securedBase + attachmentPath, { headers });
  assert.equal(initialAttachment.status, 200);
  assert.deepEqual(Buffer.from(await initialAttachment.arrayBuffer()), attachmentBytes);
  const attachmentAuth = await createAuth(await userStore(app.archive.db), app.archive.db,
    process.env.PUBLIC_ORIGIN);
  const raceAttachmentDownload = async (path: string, change: () => Promise<void>) => {
    let reachedRead!: () => void;
    let resumeRead!: () => void;
    const readReady = new Promise<void>((resolve) => { reachedRead = resolve; });
    const readGate = new Promise<void>((resolve) => { resumeRead = resolve; });
    let reads = 0;
    const delayedArchive = {
      ...app!.archive,
      visibleIds: Object.assign(async (user: ArchiveUser) => {
        const ids = await app!.archive.visibleIds(user);
        if (reads++ === 0) {
          reachedRead();
          await readGate;
        }
        return ids;
      }, { close: app!.archive.visibleIds.close }),
    };
    const handler = personDiscussionHttp({
      archive: delayedArchive,
      auth: attachmentAuth,
      uploadsDirectory: scopedUploads,
      media: mediaStore(scopedUploads),
      publicOrigin: process.env.PUBLIC_ORIGIN,
    });
    const downloadServer = createServer((req, res) => {
      void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .then((handled) => { if (!handled) res.writeHead(404).end(); })
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => downloadServer.listen(0, "127.0.0.1", resolve));
    try {
      const port = (downloadServer.address() as { port: number }).port;
      const pending = fetch(`http://127.0.0.1:${port}${path}`, { headers });
      await Promise.race([
        readReady,
        pending.then(() => { throw new Error("Attachment sent before snapshot barrier"); }),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(new Error("Attachment read did not reach barrier")), 10_000);
          timer.unref();
        }),
      ]);
      await change();
      resumeRead();
      const response = await pending;
      assert.equal(response.status, 404,
        "an attachment hidden during preparation must not be delivered");
      assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
      assert.doesNotMatch(await response.text(), /scoped-attachment/);
    } finally {
      resumeRead();
      await new Promise<void>((resolve) => downloadServer.close(() => resolve()));
    }
  };
  await raceAttachmentDownload(attachmentPath, async () => {
    await client.query("DELETE FROM relations WHERE id='attachment-access-parent'");
    await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");
  });
  await client.query(
    `INSERT INTO relations(id,ordinal,source,target,type)
     VALUES('attachment-access-parent',(SELECT COALESCE(max(ordinal),0)+1 FROM relations),
       'account-export-hidden','person-a','parent')`,
  );
  await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");
  const initialPreview = await fetch(securedBase + attachmentPath + "/preview", { headers });
  assert.equal(initialPreview.status, 200);
  assert.equal(initialPreview.headers.get("content-type"), "image/webp");
  await initialPreview.arrayBuffer();
  await raceAttachmentDownload(attachmentPath + "/preview", async () => {
    await client.query("UPDATE archive_memberships SET approved=false WHERE user_id='reader'");
  });
  await client.query("UPDATE archive_memberships SET approved=true WHERE user_id='reader'");
  await client.query("DELETE FROM person_comments WHERE id=$1", [attachmentId]);
  await client.query("DELETE FROM relations WHERE id='attachment-access-parent'");
  await attachmentStore.remove([attachment]);
  const preparedCommentExport = await accountDataExport(app.archive.db).read("reader");
  assert.ok(preparedCommentExport);
  await client.query("UPDATE archive_memberships SET approved=false WHERE user_id='reader'");
  assert.equal(await accountDataExport(app.archive.db).canDeliver(
    "reader", preparedCommentExport.accessScopes), false,
  "a membership revoked during snapshot preparation cannot receive its old comments");
  const revokedCommentExport = await fetch(accountExportUrl, { headers })
    .then((response) => response.json());
  assert.equal(revokedCommentExport.archives[0].ownComments, null,
    "a revoked archive remains in the account directory without exposing its comments");
  await client.query(
    "UPDATE archive_memberships SET approved=true,tree_access='all',person_id=NULL WHERE user_id='reader'",
  );
  await client.query("DELETE FROM person_comments WHERE text LIKE 'account-export-probe:%'");
  await client.query("DELETE FROM people WHERE id='account-export-hidden'");
  await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
  await client.query("DELETE FROM person_comments WHERE text='account-export-probe:other-owner'");
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  assert.equal(
    (await fetch(otherBase + "/api/account/archives", { headers: ownerHeaders })
      .then((r) => r.json())).archives.find((archive: { id: string }) => archive.id === "other-archive").current,
    true,
  );
  await client.query("UPDATE archive_owners SET user_id='vk:42' WHERE archive_id='runtime-test'");
  await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
  await client.query("INSERT INTO archive_owners(archive_id,user_id) VALUES('other-archive','owner')");
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  await client.query(
    "INSERT INTO accounts(id,name,created_at) VALUES('other-only','Other only',$1)",
    [new Date().toISOString()],
  );
  await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
  await client.query(
    "INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access) VALUES('other-archive','other-only','reader',true,'all')",
  );
  const otherOnlyToken = newSessionToken();
  await client.query(
    "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'other-only',$2)",
    [sessionTokenHash(otherOnlyToken), Date.now() + 60_000],
  );
  const otherOnlyHeaders = { Cookie: `drevo_session=${otherOnlyToken}` };
  const privateOtherPersonId = (await otherApp.archive.read()).family.people[0]?.id;
  assert.ok(privateOtherPersonId, "the selected archive has a private card fixture");
  const baselineOtherFamily = await fetch(securedBase + "/a/other-archive/api/family",
    { headers: otherOnlyHeaders });
  assert.equal(baselineOtherFamily.status, 200);
  assert.ok((await baselineOtherFamily.json()).family.people.some(
    (person: { id: string }) => person.id === privateOtherPersonId));
  const familyBarrierTimeout = (message: string) => new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), 30_000);
    timer.unref();
  });
  for (const projection of ["full", "overview", "page", "session"] as const) {
    const overviewForPage = projection === "page"
      ? await fetch(securedBase + "/a/other-archive/api/family?projection=overview",
        { headers: otherOnlyHeaders }).then((response) => response.json())
      : null;
    const familyPath = projection === "full" || projection === "session" ? "/api/family"
      : projection === "overview" ? "/api/family?projection=overview"
      : `/api/family?projection=page&collection=people&offset=0&token=${
        encodeURIComponent(overviewForPage.pageToken)}`;
  let familyReached!: () => void, releaseFamily!: () => void;
  const familyReady = new Promise<void>((resolve) => { familyReached = resolve; });
  const familyGate = new Promise<void>((resolve) => { releaseFamily = resolve; });
  const familyAuth = await createAuth(await userStore(otherApp.archive.db),
    otherApp.archive.db, process.env.PUBLIC_ORIGIN);
  const familyEndpoint = archiveQueryHttp({ archive: otherApp.archive, auth: familyAuth,
    visibility: await settingsStore(otherApp.archive.db),
    treePreferences: treePreferencesStore(otherApp.archive.db),
    researchCatalog: researchCatalogStore(otherApp.archive.db),
    beforeDelivery: async () => { familyReached(); await familyGate; },
  });
  const familyServer = createServer((req, res) => {
    void familyEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => familyServer.listen(0, "127.0.0.1", resolve));
  const familyPort = (familyServer.address() as { port: number }).port;
  const heldFamily = fetch(`http://127.0.0.1:${familyPort}${familyPath}`,
    { headers: otherOnlyHeaders });
  try {
    await Promise.race([familyReady,
      heldFamily.then(() => { throw new Error("Family response sent before delivery barrier"); }),
      familyBarrierTimeout("Family response did not reach delivery barrier"),
    ]);
    const revokedFamilyMember = projection === "session"
      ? await fetch(securedBase + "/auth/logout",
        { method: "POST", headers: otherOnlyHeaders })
      : await fetch(securedBase + "/a/other-archive/api/users/other-only",
        { method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }) });
    assert.equal(revokedFamilyMember.status, 200, await revokedFamilyMember.text());
    releaseFamily();
    const familyAfterRevoke = await heldFamily;
    const familyAfterRevokeBody = await familyAfterRevoke.json();
    assert.equal(familyAfterRevoke.status, 409,
      `a revoked member cannot receive a prepared ${projection} family snapshot`);
    assert.equal("family" in familyAfterRevokeBody, false);
    assert.equal("items" in familyAfterRevokeBody, false);
    assert.equal((await fetch(securedBase + "/a/other-archive/api/family",
      { headers: otherOnlyHeaders })).status, 404,
    "a new selected-archive request is denied after the approval change");
    assert.equal((await fetch(securedBase + "/api/family",
      { headers: ownerHeaders })).status, 200,
    "revoking one archive member does not close another archive");
  } finally {
    releaseFamily();
    await heldFamily.catch(() => {});
    await new Promise<void>((resolve) => familyServer.close(() => resolve()));
    await client.query(`UPDATE archive_memberships SET approved=true
      WHERE archive_id='other-archive' AND user_id='other-only'`);
    if (projection === "session")
      await client.query(`INSERT INTO account_sessions(token_hash,user_id,expires_at)
        VALUES($1,'other-only',$2)`, [sessionTokenHash(otherOnlyToken), Date.now() + 60_000]);
  }
  }
  let lockedFamilyReached!: () => void, releaseLockedFamily!: () => void;
  const lockedFamilyReady = new Promise<void>((resolve) => { lockedFamilyReached = resolve; });
  const lockedFamilyGate = new Promise<void>((resolve) => { releaseLockedFamily = resolve; });
  const lockedFamilyEndpoint = archiveQueryHttp({ archive: otherApp.archive,
    auth: await createAuth(await userStore(otherApp.archive.db), otherApp.archive.db,
      process.env.PUBLIC_ORIGIN),
    visibility: await settingsStore(otherApp.archive.db),
    treePreferences: treePreferencesStore(otherApp.archive.db),
    researchCatalog: researchCatalogStore(otherApp.archive.db),
    beforeLockedDelivery: async () => { lockedFamilyReached(); await lockedFamilyGate; },
  });
  const lockedFamilyServer = createServer((req, res) => {
    void lockedFamilyEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => lockedFamilyServer.listen(0, "127.0.0.1", resolve));
  const lockedFamilyPort = (lockedFamilyServer.address() as { port: number }).port;
  const heldLockedFamily = fetch(`http://127.0.0.1:${lockedFamilyPort}/api/family`,
    { headers: otherOnlyHeaders });
  let pendingRevoke: Promise<Response> | undefined;
  try {
    await Promise.race([lockedFamilyReady,
      heldLockedFamily.then(() => { throw new Error("Family sent before locked delivery barrier"); }),
      familyBarrierTimeout("Family did not reach locked delivery barrier"),
    ]);
    pendingRevoke = fetch(securedBase + "/a/other-archive/api/users/other-only", {
      method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
    });
    assert.equal(await Promise.race([
      pendingRevoke.then(() => "completed"),
      new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 250)),
    ]), "waiting", "the revoke must wait until the locked family response finishes");
    releaseLockedFamily();
    const deliveredBeforeRevoke = await heldLockedFamily;
    assert.equal(deliveredBeforeRevoke.status, 200);
    assert.ok((await deliveredBeforeRevoke.json()).family.people.some(
      (person: { id: string }) => person.id === privateOtherPersonId));
    const completedRevoke = await pendingRevoke;
    assert.equal(completedRevoke.status, 200, await completedRevoke.text());
    assert.equal((await fetch(securedBase + "/a/other-archive/api/family",
      { headers: otherOnlyHeaders })).status, 404);
  } finally {
    releaseLockedFamily();
    await heldLockedFamily.catch(() => {});
    await pendingRevoke?.catch(() => {});
    await new Promise<void>((resolve) => lockedFamilyServer.close(() => resolve()));
    await client.query(`UPDATE archive_memberships SET approved=true
      WHERE archive_id='other-archive' AND user_id='other-only'`);
  }
  let abortFamilyReached!: () => void, releaseAbortedFamily!: () => void;
  const abortFamilyReady = new Promise<void>((resolve) => { abortFamilyReached = resolve; });
  const abortFamilyGate = new Promise<void>((resolve) => { releaseAbortedFamily = resolve; });
  const abortFamilyEndpoint = archiveQueryHttp({ archive: otherApp.archive,
    auth: await createAuth(await userStore(otherApp.archive.db), otherApp.archive.db,
      process.env.PUBLIC_ORIGIN),
    visibility: await settingsStore(otherApp.archive.db),
    treePreferences: treePreferencesStore(otherApp.archive.db),
    researchCatalog: researchCatalogStore(otherApp.archive.db),
    beforeLockedDelivery: async () => { abortFamilyReached(); await abortFamilyGate; },
  });
  const abortFamilyServer = createServer((req, res) => {
    void abortFamilyEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => abortFamilyServer.listen(0, "127.0.0.1", resolve));
  const abortFamilyPort = (abortFamilyServer.address() as { port: number }).port;
  const familyAbort = new AbortController();
  const abandonedFamily = fetch(`http://127.0.0.1:${abortFamilyPort}/api/family`,
    { headers: otherOnlyHeaders, signal: familyAbort.signal });
  const abandonedFamilyOutcome = abandonedFamily.then(() => "sent", () => "aborted");
  try {
    await Promise.race([abortFamilyReady,
      abandonedFamily.then(() => { throw new Error("Family sent before abort barrier"); }),
      familyBarrierTimeout("Family did not reach abort barrier"),
    ]);
    familyAbort.abort();
    releaseAbortedFamily();
    assert.equal(await abandonedFamilyOutcome, "aborted");
    const revokeAfterAbort = await Promise.race([
      fetch(securedBase + "/a/other-archive/api/users/other-only", { method: "PATCH",
        headers: ownerHeaders, body: JSON.stringify({ approved: false }) }),
      new Promise<never>((_, reject) => setTimeout(() =>
        reject(new Error("Family disconnect did not release archive locks")), 3_000)),
    ]);
    assert.equal(revokeAfterAbort.status, 200, await revokeAfterAbort.text());
  } finally {
    familyAbort.abort();
    releaseAbortedFamily();
    await abandonedFamilyOutcome;
    await new Promise<void>((resolve) => abortFamilyServer.close(() => resolve()));
    await client.query(`UPDATE archive_memberships SET approved=true
      WHERE archive_id='other-archive' AND user_id='other-only'`);
  }
  const visibilityUrl = securedBase + "/a/other-archive/api/settings";
  const writeVisibility = async (publicTree: boolean) => fetch(visibilityUrl, {
    method: "PUT", headers: { ...ownerHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ publicTree, publicAlbums: false, reverseTimeline: false }),
  });

  assert.equal((await writeVisibility(true)).status, 400);
  assert.equal((await writeVisibility(false)).status, 200);
  assert.equal((await fetch(securedBase+'/a/other-archive/api/family')).status,404);
  console.log("runtime_archive_query_family_delivery_revocation_ok");
  const privateSearchPerson = (await otherApp.archive.read()).family.people[0];
  assert.ok(privateSearchPerson);
  const privateSearchTerm = privateSearchPerson.name.length >= 2
    ? privateSearchPerson.name : privateSearchPerson.surname;
  assert.ok(privateSearchTerm.length >= 2);
  const privateSearchPath = `/api/people/search?q=${encodeURIComponent(privateSearchTerm)}`;
  const initialPrivateSearch = await fetch(securedBase + "/a/other-archive" + privateSearchPath,
    { headers: otherOnlyHeaders });
  assert.equal(initialPrivateSearch.status, 200);
  assert.ok((await initialPrivateSearch.json()).people.some(
    (person: { id: string }) => person.id === privateSearchPerson.id));
  const raceArchiveQuery = async (path: string, headers: Record<string, string> | undefined,
    revoke: () => Promise<void>, contains: (body: Record<string, unknown>) => boolean) => {
    let reached!: () => void, release!: () => void;
    const ready = new Promise<void>((resolve) => { reached = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const endpoint = archiveQueryHttp({ archive: otherApp!.archive,
      auth: await createAuth(await userStore(otherApp!.archive.db), otherApp!.archive.db,
        process.env.PUBLIC_ORIGIN),
      visibility: await settingsStore(otherApp!.archive.db),
      treePreferences: treePreferencesStore(otherApp!.archive.db),
      researchCatalog: researchCatalogStore(otherApp!.archive.db),
      beforeDelivery: async () => { reached(); await gate; },
    });
    const server = createServer((req, res) => {
      void endpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const pending = fetch(`http://127.0.0.1:${port}${path}`, headers ? { headers } : {});
    try {
      await Promise.race([ready,
        pending.then(() => { throw new Error("Archive query sent before access barrier"); }),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(new Error("Archive query missed access barrier")), 30_000);
          timer.unref();
        }),
      ]);
      await revoke();
      release();
      const response = await pending;
      const body = await response.json();
      return { status: response.status, present: contains(body),
        hasPrivatePayload: "people" in body || "categories" in body,
        disposition: response.headers.get("content-disposition") };
    } finally {
      release();
      await pending.catch(() => {});
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
  const staleSearch = await raceArchiveQuery(privateSearchPath, otherOnlyHeaders,
    async () => {
      const revoke = await fetch(securedBase + "/a/other-archive/api/users/other-only", {
        method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
      });
      assert.equal(revoke.status, 200);
    }, (body) => Array.isArray(body.people) && body.people.some(
      (person: { id: string }) => person.id === privateSearchPerson.id));
  assert.equal((await fetch(securedBase + "/a/other-archive" + privateSearchPath,
    { headers: otherOnlyHeaders })).status, 404);
  await client.query(`UPDATE archive_memberships SET approved=true
    WHERE archive_id='other-archive' AND user_id='other-only'`);
  assert.deepEqual([staleSearch.status, staleSearch.present, staleSearch.hasPrivatePayload],
    [409, false, false]);
  // The resource catalog is platform-shared since 091; its independent
  // authorization and cross-archive projection are tested separately.
  console.log("runtime_archive_query_search_revocation_ok");
  const initialArchiveExport = await fetch(securedBase + "/a/other-archive/api/export",
    { headers: otherOnlyHeaders });
  assert.equal(initialArchiveExport.status, 200);
  assert.match(initialArchiveExport.headers.get("content-disposition") || "", /drevo-archive\.json/);
  assert.ok((await initialArchiveExport.json()).people.some(
    (person: { id: string }) => person.id === privateSearchPerson.id));
  const staleArchiveExport = await raceArchiveQuery("/api/export", otherOnlyHeaders,
    async () => {
      const revoke = await fetch(securedBase + "/a/other-archive/api/users/other-only", {
        method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
      });
      assert.equal(revoke.status, 200);
    }, (body) => Array.isArray(body.people) && body.people.some(
      (person: { id: string }) => person.id === privateSearchPerson.id));
  assert.equal((await fetch(securedBase + "/a/other-archive/api/export",
    { headers: otherOnlyHeaders })).status, 404);
  await client.query(`UPDATE archive_memberships SET approved=true
    WHERE archive_id='other-archive' AND user_id='other-only'`);
  assert.equal((await fetch(otherBase+"/api/export.json?download=1")).status,401);
  const initialAnalysisExport = await fetch(otherBase + "/api/export.json?download=1", { headers: otherOnlyHeaders });
  assert.equal(initialAnalysisExport.status, 200);
  assert.match(initialAnalysisExport.headers.get("content-disposition") || "", /drevo-family\.json/);
  assert.ok((await initialAnalysisExport.json()).people.some(
    (person: { id: string }) => person.id === privateSearchPerson.id));
  const staleAnalysisExport = await raceArchiveQuery("/api/export.json?download=1", otherOnlyHeaders,
    async () => { await client.query("UPDATE archive_memberships SET approved=false WHERE archive_id='other-archive' AND user_id='other-only'"); },
    (body) => Array.isArray(body.people) && body.people.some(
      (person: { id: string }) => person.id === privateSearchPerson.id));
  assert.equal((await fetch(otherBase + "/api/export.json?download=1")).status, 401);
  assert.deepEqual([staleArchiveExport.status, staleArchiveExport.present,
    staleArchiveExport.hasPrivatePayload, staleArchiveExport.disposition,
    staleAnalysisExport.status, staleAnalysisExport.present,
    staleAnalysisExport.hasPrivatePayload, staleAnalysisExport.disposition],
  [409, false, false, null, 409, false, false, null]);
  await client.query("UPDATE archive_memberships SET approved=true WHERE archive_id='other-archive' AND user_id='other-only'");
  console.log("runtime_archive_query_export_revocation_ok");
  const exportSnapshot = await otherApp.archive.read();
  const largeExportArchive = { ...otherApp.archive,
    read: async () => ({ ...exportSnapshot, family: { ...exportSnapshot.family,
      people: exportSnapshot.family.people.map((person, index) => index === 0
        ? { ...person, biography: "x".repeat(8 * 1024 * 1024) } : person) } }),
  };
  let slowExportLocked!: () => void, releaseSlowExport!: () => void;
  const slowExportReady = new Promise<void>((resolve) => { slowExportLocked = resolve; });
  const slowExportGate = new Promise<void>((resolve) => { releaseSlowExport = resolve; });
  const slowExportEndpoint = archiveQueryHttp({ archive: largeExportArchive,
    auth: await createAuth(await userStore(otherApp.archive.db), otherApp.archive.db,
      process.env.PUBLIC_ORIGIN),
    visibility: await settingsStore(otherApp.archive.db),
    treePreferences: treePreferencesStore(otherApp.archive.db),
    researchCatalog: researchCatalogStore(otherApp.archive.db),
    beforeLockedDelivery: async () => { slowExportLocked(); await slowExportGate; },
  });
  const slowExportServer = createServer((req, res) => {
    // Delay completion after a small first chunk to emulate a stalled send
    // without depending on the operating system's socket buffer size.
    const end = res.end.bind(res);
    res.end = ((body: string) => {
      res.write(body.slice(0, 1024));
      const timer = setTimeout(() => end(body.slice(1024)), 20_000);
      timer.unref();
      res.once("close", () => clearTimeout(timer));
      return res;
    }) as typeof res.end;
    void slowExportEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
      .catch((error) => { res.destroy(error); });
  });
  await new Promise<void>((resolve) => slowExportServer.listen(0, "127.0.0.1", resolve));
  const slowExportPort = (slowExportServer.address() as { port: number }).port;
  let firstExportChunkReached!: () => void;
  const firstExportChunk = new Promise<void>((resolve) => { firstExportChunkReached = resolve; });
  const pendingSlowExport = fetch(`http://127.0.0.1:${slowExportPort}/api/export`,
    { headers: otherOnlyHeaders }).then(async (response) => {
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-disposition") || "", /drevo-archive\.json/);
      assert.ok(response.body);
      const reader = response.body.getReader();
      const first = await reader.read();
      assert.equal(first.done, false);
      assert.ok(first.value?.byteLength);
      firstExportChunkReached();
      for (;;) {
        const next = await reader.read();
        if (next.done) return "complete";
      }
    });
  let slowExportRevoke: Promise<Response> | undefined;
  try {
    await Promise.race([slowExportReady,
      pendingSlowExport.then(() => { throw new Error("Large export completed before locked barrier"); }),
      familyBarrierTimeout("Large export missed locked barrier"),
    ]);
    slowExportRevoke = fetch(securedBase + "/a/other-archive/api/users/other-only", {
      method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
    });
    assert.equal(await Promise.race([slowExportRevoke.then(() => "completed"),
      new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 250))]),
    "waiting", "slow export must hold revocation until delivery closes");
    releaseSlowExport();
    await Promise.race([firstExportChunk,
      pendingSlowExport.then(() => { throw new Error("Large export finished before first chunk check"); }),
      familyBarrierTimeout("Large export did not send its first chunk"),
    ]);
    assert.equal(await Promise.race([
      pendingSlowExport.then(() => "completed", () => "closed"),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() =>
          reject(new Error("Slow export did not close after delivery timeout")), 10_000);
        timer.unref();
      }),
    ]), "closed", "timeout must close without sending a second response");
    const revokedAfterSlowExport = await slowExportRevoke;
    if (revokedAfterSlowExport.status === 400) {
      const busy = await revokedAfterSlowExport.json();
      assert.match(String(busy.error), /lock timeout/i,
        "a writer may time out while the export holds the archive row");
      const retry = await fetch(securedBase + "/a/other-archive/api/users/other-only", {
        method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ approved: false }),
      });
      assert.equal(retry.status, 200);
    } else assert.equal(revokedAfterSlowExport.status, 200);
    assert.equal((await fetch(securedBase + "/a/other-archive/api/export",
      { headers: otherOnlyHeaders })).status, 404);
  } finally {
    releaseSlowExport();
    slowExportServer.closeAllConnections();
    await pendingSlowExport.catch(() => {});
    await slowExportRevoke?.catch(() => {});
    await new Promise<void>((resolve) => slowExportServer.close(() => resolve()));
    await client.query(`UPDATE archive_memberships SET approved=true
      WHERE archive_id='other-archive' AND user_id='other-only'`);
  }
  console.log("runtime_archive_query_export_slow_delivery_ok");
  assert.equal(
    (await fetch(securedBase + "/a/other-archive/api/health", { headers: otherOnlyHeaders })).status,
    200,
  );
  const selectedUsers = await userStore(otherApp.archive.db);
  await selectedUsers.setApproved((await selectedUsers.get("owner"))!, "other-only", false);
  assert.equal(
    (await fetch(securedBase + "/a/other-archive/api/health", { headers: otherOnlyHeaders })).status,
    404,
    "unapproving a member must close an already warm selected archive",
  );
  assert.equal(
    (await fetch(securedBase + "/api/account/sessions", { headers: otherOnlyHeaders })).status,
    200,
    "archive approval must not revoke the global account session",
  );
  await selectedUsers.setApproved((await selectedUsers.get("owner"))!, "other-only", true);
  assert.equal(
    (await fetch(securedBase + "/a/other-archive/api/health", { headers: otherOnlyHeaders })).status,
    200,
  );
  const otherOnlySession = await fetch(securedBase + "/api/session", {
    headers: otherOnlyHeaders,
  }).then((r) => r.json());
  assert.equal(otherOnlySession.user, null);
  assert.equal(otherOnlySession.account.id, "other-only");
  assert.equal(
    (await fetch(securedBase + "/api/account/sessions", { headers: otherOnlyHeaders })).status,
    200,
  );
  assert.deepEqual(
    (await fetch(securedBase + "/api/account/archives", { headers: otherOnlyHeaders })
      .then((r) => r.json())).archives.map((archive: { id: string }) => archive.id),
    ["other-archive"],
  );
  await client.query(
    "DELETE FROM archive_memberships WHERE archive_id='other-archive' AND user_id='other-only'",
  );
  await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  assert.equal(
    (await fetch(securedBase + "/a/other-archive/api/health", { headers: otherOnlyHeaders })).status,
    404,
    "a warmed runtime must stop serving a member immediately after removal",
  );
  assert.deepEqual(
    (await fetch(securedBase + "/api/account/archives", { headers: otherOnlyHeaders })
      .then((r) => r.json())).archives,
    [],
    "removing one membership must preserve the global account session",
  );
  assert.equal(
    (await fetch(securedBase + "/api/session", { headers: otherOnlyHeaders })
      .then((r) => r.json())).account.id,
    "other-only",
  );
  await verifyDiscoveryPublication(app, otherApp);

  async function verifyDiscoveryPublication(
    app: Awaited<ReturnType<typeof startServer>>,
    otherApp: Awaited<ReturnType<typeof startServer>>,
  ) {
    await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
    await client.query("DELETE FROM archive_owners WHERE archive_id='other-archive' AND user_id='owner'");
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    await client.query("UPDATE archive_owners SET user_id='owner' WHERE archive_id='runtime-test'");
    const primaryDb = app.archive.db;
    assert.equal(
      (await primaryDb.prepare("", "SELECT count(*) AS n FROM archives").get())?.n,
      1,
      "account context must not leak outside the listing transaction",
    );
    assert.deepEqual(
      (await accountArchiveDirectory(primaryDb).list("reader"))?.map((archive) => archive.id),
      ["runtime-test"],
    );
    await primaryDb.transaction(async () => {
      await primaryDb.prepare("", "SELECT set_config('drevo.account_id',?,true)").get("owner");
      assert.equal(
        (await primaryDb.prepare("", "UPDATE archive_memberships SET role='reader' WHERE archive_id='other-archive' AND user_id='owner'").run()).changes,
        0,
        "the extra read policy must not permit cross-archive writes",
      );
    });
    assert.equal(
      (await fetch(otherBase + "/api/session", { headers: ownerHeaders }).then((r) => r.json())).user.id,
      "owner",
    );
    assert.equal(
      (await fetch(otherBase + "/api/session", { headers }).then((r) => r.json())).user,
      null,
      "a session alone does not grant membership in another archive",
    );
    const samePhoto = JSON.stringify({
      id: "same-photo",
      title: "Same path",
      url: "/media/same.png",
      tags: [],
    });
    for (const runtime of [app, otherApp])
      await runtime.archive.db
        .prepare("", "INSERT INTO photos(id,data) VALUES('same-photo',?::jsonb)")
        .run(samePhoto);
    writeFileSync(join(directory, "uploads", "same.png"), "primary");
    writeFileSync(
      join(directory, "archives", "other-archive", "uploads", "same.png"),
      "secondary",
    );
    assert.equal(
      await fetch(securedBase + "/media/same.png", { headers: ownerHeaders }).then((r) => r.text()),
      "primary",
    );
    assert.equal(
      await fetch(otherBase + "/media/same.png", { headers: ownerHeaders }).then((r) => r.text()),
      "secondary",
    );
    assert.equal(
      await fetch(securedBase + "/a/other-archive/media/same.png", { headers: ownerHeaders }).then((r) => r.text()),
      "secondary",
    );
    assert.equal(
      (await fetch(securedBase + "/a/other-archive/media/same.png", { headers: otherOnlyHeaders })).status,
      404,
      "a revoked member cannot read media through a warmed selected archive",
    );
    assert.equal((await fetch(otherBase + "/media/same.png", { headers })).status, 401);
    // Discovery reads a global projection, never another archive's private graph.
    assert.equal(
      (await fetch(securedBase + "/api/discovery/people?q=Исправленный", { headers })).status,
      503,
    );
    await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
    await client.query(`INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access)
      VALUES('other-archive','vk:42','admin',true,'all') ON CONFLICT (archive_id,user_id)
      DO UPDATE SET role='admin',approved=true,tree_access='all'`);
    await client.query(`INSERT INTO archive_owners(archive_id,user_id)
      VALUES('other-archive','vk:42') ON CONFLICT (archive_id) DO UPDATE SET user_id='vk:42'`);
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    const otherPublication = publishedPeopleStore(otherApp.archive.db);
    const livingDiscovery = await otherApp.archive.read();
    assert.notEqual(livingDiscovery.family.people[0].deceased, true);
    assert.equal(Boolean(livingDiscovery.family.people[0].death), false);
    await otherPublication.publish("person-a", "owner");
    assert.equal(
      (await fetch(otherBase + "/api/admin/published-people/person-a", { headers: archiveAdminHeaders })
        .then((response) => response.json())).archiveId,
      "other-archive",
    );
    assert.equal(
      (await app.archive.db.prepare("", "SELECT count(*)::int AS count FROM discovery_people WHERE archive_id='other-archive' AND person_id='person-a'").get())?.count,
      0,
      "a living person cannot enter discovery even if a stale publication row exists",
    );
    await otherApp.archive.db.prepare("", `DELETE FROM discovery_publication_reconciled_archives
      WHERE archive_id='other-archive'`).run();
    await initializePostgresRuntimeSchema(otherApp.archive.db);
    assert.equal(await otherPublication.getFields("person-a"), null,
      "an archive opened after the global trigger migration reconciles its own legacy opt-ins");
    assert.equal((await otherApp.archive.db.prepare("", `SELECT count(*)::int AS count
      FROM discovery_publication_reconciled_archives WHERE archive_id='other-archive'`).get())?.count,
      1);
    await otherPublication.unpublish("person-a");
    const beforeDiscovery = await otherApp.archive.read();
    const deceasedFamily = structuredClone(beforeDiscovery.family);
    deceasedFamily.people[0].deceased = true;
    deceasedFamily.people[0].maidenName = "ПоискРождения";
    await otherApp.archive.write(deceasedFamily, beforeDiscovery.revision);
    const selectedDiscoveryFields = {
      birthSurname: true, birthYear: false, deathYear: false,
      birthPlace: false, deathPlace: false,
    };
    assert.equal((await fetch(otherBase + "/api/admin/published-people/batch/preview", {
      method: "POST", headers: inviteeHeaders,
      body: JSON.stringify({ action: "publish", personIds: ["person-a"], fields: selectedDiscoveryFields }),
    })).status, 403, "a reader cannot preview a private publication batch");
    assert.equal((await fetch(otherBase + "/api/admin/published-people/batch/preview", {
      method: "POST", headers,
      body: JSON.stringify({ action: "publish", personIds: ["person-a"], fields: selectedDiscoveryFields }),
    })).status, 401, "a member of a different archive cannot preview this publication batch");
    const batchPreviewUrl = otherBase + "/api/admin/published-people/batch/preview";
    const oldBatchPreview = await fetch(batchPreviewUrl, {
      method: "POST", headers: archiveAdminHeaders,
      body: JSON.stringify({ action: "publish", personIds: ["person-a"], fields: selectedDiscoveryFields }),
    });
    assert.equal(oldBatchPreview.status, 200);
    const oldReview = await oldBatchPreview.json();
    const beforeBatchRevision = await otherApp.archive.read();
    await otherApp.archive.write(beforeBatchRevision.family, beforeBatchRevision.revision);
    assert.equal((await fetch(otherBase + "/api/admin/published-people/batch", {
      method: "POST", headers: archiveAdminHeaders,
      body: JSON.stringify({ personIds: ["person-a"], fields: selectedDiscoveryFields,
        revision: oldReview.revision, reviewToken: oldReview.reviewToken }),
    })).status, 409, "a PostgreSQL revision change invalidates an old publication review");
    const batchReview = await fetch(batchPreviewUrl, {
      method: "POST", headers: archiveAdminHeaders,
      body: JSON.stringify({ action: "publish", personIds: ["person-a"], fields: selectedDiscoveryFields }),
    });
    assert.equal(batchReview.status, 200);
    const reviewedPublication = await batchReview.json();
    assert.equal(reviewedPublication.people[0].person.birthSurname, "ПоискРождения");
    assert.equal((await fetch(otherBase + "/api/admin/published-people/batch", {
      method: "POST", headers: archiveAdminHeaders,
      body: JSON.stringify({ personIds: ["person-a"], fields: selectedDiscoveryFields,
        revision: reviewedPublication.revision, reviewToken: reviewedPublication.reviewToken }),
    })).status, 200);
    await app!.archive.db.transaction(async () => {
      await app!.archive.db.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("runtime-test");
      assert.equal((await app!.archive.db.prepare("", `SELECT count(*)::int AS count FROM published_people
        WHERE archive_id='other-archive' AND person_id='person-a'`).get())?.count, 0,
      "RLS hides the other archive's publication row from this archive");
    }, true);
    assert.deepEqual((await (await fetch(otherBase + "/api/admin/published-people/batch?id=person-a", {
      headers: archiveAdminHeaders,
    })).json()).fields["person-a"], selectedDiscoveryFields);
    await app.archive.db.prepare("", "UPDATE discovery_index_state SET ready=true WHERE singleton=true").run();
    const found = await fetch(securedBase + "/api/discovery/people?q=Исправленный", { headers });
    assert.equal(found.status, 200);
    assert.deepEqual(
      (await found.json()).results.map((person: { archiveId: string; id: string }) => [person.archiveId,person.id]),
      [["other-archive","person-a"]],
      "a root-archive reader can find only the explicitly published projection from another archive",
    );
    const chosenProjection = await fetch(securedBase + "/api/discovery/people/other-archive/person-a", { headers });
    assert.deepEqual(Object.keys((await chosenProjection.json()).person).sort(),
      ["archiveId", "archiveRouteId", "birthSurname", "id", "name", "publicationVersion"].sort());
    const canonicalProjection = await fetch(securedBase + `/api/discovery/people/${discoveryArchiveId("other-archive")}/person-a`, { headers });
    assert.equal(canonicalProjection.status, 200);
    const canonicalPerson = (await canonicalProjection.json()).person;
    assert.equal(canonicalPerson.archiveId, "other-archive");
    assert.equal(canonicalPerson.archiveRouteId, discoveryArchiveId("other-archive"));
    assert.equal((await (await fetch(securedBase + "/api/discovery/people?q=ПоискРождения", { headers })).json()).results.length, 1);
    assert.equal(
      (await fetch(securedBase + "/api/discovery/people/other-archive/person-a", { headers })).status,
      200,
    );
    const publicationWithdrawalWaiting = async () => {
      for (let attempt = 0; attempt < 60; attempt++) {
        const waiting = await client.query(`SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND pid<>pg_backend_pid()
            AND wait_event_type='Lock'
            AND (query ILIKE '%published_people%' OR query ILIKE '%archives%FOR UPDATE%')`);
        if (waiting.rowCount) return true;
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      return false;
    };
    let legacyReached!: () => void, releaseLegacy!: () => void;
    const legacyReady = new Promise<void>((resolve) => { legacyReached = resolve; });
    const legacyGate = new Promise<void>((resolve) => { releaseLegacy = resolve; });
    const legacyAuth = await createAuth(await userStore(app.archive.db), app.archive.db,
      process.env.PUBLIC_ORIGIN);
    const legacyEndpoint = publishedPeopleHttp({ archive: otherApp.archive, auth: legacyAuth,
      store: otherPublication, publicOrigin: process.env.PUBLIC_ORIGIN,
      beforePublicDelivery: async () => { legacyReached(); await legacyGate; },
    });
    const legacyServer = createServer((req, res) => {
      void legacyEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => legacyServer.listen(0, "127.0.0.1", resolve));
    const legacyPort = (legacyServer.address() as { port: number }).port;
    const legacyPath = "/api/published-people/person-a";
    const pausedLegacy = fetch(`http://127.0.0.1:${legacyPort}${legacyPath}`,
      { headers: { ...headers, "X-Real-IP": "203.0.113.40" } });
    let withdrawLegacy: Promise<Response> | undefined;
    let legacyEarly = "";
    let legacyDelivered!: Response;
    try {
      await Promise.race([legacyReady,
        pausedLegacy.then((response) => { throw new Error(`Legacy card sent before delivery barrier: ${response.status}`); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Legacy card did not reach delivery barrier")), 30_000)),
      ]);
      withdrawLegacy = fetch(otherBase + "/api/admin/published-people/person-a", {
        method: "DELETE", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.41" },
      });
      assert.equal(await publicationWithdrawalWaiting(), true,
        "legacy detail delivery holds the publication row");
      legacyEarly = await Promise.race([
        withdrawLegacy.then((response) => `completed ${response.status}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]);
      releaseLegacy();
      legacyDelivered = await pausedLegacy;
      assert.equal((await withdrawLegacy).status, 200);
    } finally {
      releaseLegacy();
      await pausedLegacy.catch(() => {});
      await withdrawLegacy?.catch(() => {});
      await new Promise<void>((resolve) => legacyServer.close(() => resolve()));
    }
    assert.equal(legacyDelivered.status, 200);
    assert.ok((await legacyDelivered.json()).person.name);
    assert.equal((await fetch(otherBase + legacyPath, { headers: archiveAdminHeaders })).status, 404);
    assert.equal((await fetch(otherBase + "/api/admin/published-people/person-a", {
      method: "PUT", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.42" },
      body: JSON.stringify({ fields: selectedDiscoveryFields }),
    })).status, 200);
    assert.equal(legacyEarly, "pending", "legacy detail delivery must serialize with withdrawal");
    console.log("runtime_legacy_public_detail_delivery_revocation_ok");
    let legacySearchReached!: () => void, releaseLegacySearch!: () => void;
    const legacySearchReady = new Promise<void>((resolve) => { legacySearchReached = resolve; });
    const legacySearchGate = new Promise<void>((resolve) => { releaseLegacySearch = resolve; });
    const legacySearchEndpoint = publishedPeopleHttp({ archive: otherApp.archive, auth: legacyAuth,
      store: otherPublication, publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeSearchDelivery: async () => { legacySearchReached(); await legacySearchGate; },
    });
    const legacySearchServer = createServer((req, res) => {
      void legacySearchEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => legacySearchServer.listen(0, "127.0.0.1", resolve));
    const legacySearchPort = (legacySearchServer.address() as { port: number }).port;
    const legacySearchPath = "/api/published-people/search?q=Исправленный";
    const pausedLegacySearch = fetch(`http://127.0.0.1:${legacySearchPort}${legacySearchPath}`,
      { headers: { ...headers, "X-Real-IP": "203.0.113.50" } });
    let withdrawLegacySearch: Promise<Response> | undefined;
    let legacySearchEarly = "";
    let legacySearchDelivered!: Response;
    try {
      await Promise.race([legacySearchReady,
        pausedLegacySearch.then((response) => { throw new Error(`Legacy search sent before delivery barrier: ${response.status}`); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Legacy search did not reach delivery barrier")), 30_000)),
      ]);
      withdrawLegacySearch = fetch(otherBase + "/api/admin/published-people/person-a", {
        method: "DELETE", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.51" },
      });
      assert.equal(await publicationWithdrawalWaiting(), true,
        "legacy search delivery holds the publication row");
      legacySearchEarly = await Promise.race([
        withdrawLegacySearch.then((response) => `completed ${response.status}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]);
      releaseLegacySearch();
      legacySearchDelivered = await pausedLegacySearch;
      assert.equal((await withdrawLegacySearch).status, 200);
    } finally {
      releaseLegacySearch();
      await pausedLegacySearch.catch(() => {});
      await withdrawLegacySearch?.catch(() => {});
      await new Promise<void>((resolve) => legacySearchServer.close(() => resolve()));
    }
    assert.equal(legacySearchDelivered.status, 200);
    assert.ok((await legacySearchDelivered.json()).results.some(
      (person: { id: string }) => person.id === "person-a"));
    assert.deepEqual((await fetch(otherBase + legacySearchPath, {
      headers: archiveAdminHeaders,
    }).then((response) => response.json())).results, []);
    assert.equal((await fetch(otherBase + "/api/admin/published-people/person-a", {
      method: "PUT", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.52" },
      body: JSON.stringify({ fields: selectedDiscoveryFields }),
    })).status, 200);
    assert.equal(legacySearchEarly, "pending", "legacy search delivery must serialize with withdrawal");
    console.log("runtime_legacy_public_search_delivery_revocation_ok");
    let detailReached!: () => void, releaseDetail!: () => void;
    const detailReady = new Promise<void>((resolve) => { detailReached = resolve; });
    const detailGate = new Promise<void>((resolve) => { releaseDetail = resolve; });
    const detailAuth = await createAuth(await userStore(app.archive.db), app.archive.db,
      process.env.PUBLIC_ORIGIN);
    const detailEndpoint = discoveryPeopleHttp(app.archive.db, detailAuth, undefined, undefined,
      async () => { detailReached(); await detailGate; });
    const detailServer = createServer((req, res) => {
      void detailEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => detailServer.listen(0, "127.0.0.1", resolve));
    const detailPort = (detailServer.address() as { port: number }).port;
    const detailPath = "/api/discovery/people/other-archive/person-a";
    const pausedDetail = fetch(`http://127.0.0.1:${detailPort}${detailPath}`,
      { headers: { ...headers, "X-Real-IP": "203.0.113.11" } });
    let withdrawDetail: Promise<Response> | undefined;
    try {
      await Promise.race([detailReady,
        pausedDetail.then(() => { throw new Error("Discovery detail sent before delivery barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Discovery detail did not reach delivery barrier")), 30_000)),
      ]);
      withdrawDetail = fetch(otherBase + "/api/admin/published-people/person-a", {
        method: "DELETE", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.12" },
      });
      assert.equal(await publicationWithdrawalWaiting(), true,
        "detail delivery holds the published row against withdrawal");
      const earlyWithdrawal = await Promise.race([
        withdrawDetail.then((response) => `completed ${response.status}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]);
      assert.equal(earlyWithdrawal, "pending",
        "unpublishing a card waits until its discovery detail finishes delivery");
      releaseDetail();
      assert.equal((await pausedDetail).status, 200);
      assert.equal((await withdrawDetail).status, 200);
    } finally {
      releaseDetail();
      await pausedDetail.catch(() => {});
      await withdrawDetail?.catch(() => {});
      await new Promise<void>((resolve) => detailServer.close(() => resolve()));
    }
    assert.equal((await fetch(securedBase + detailPath, { headers })).status, 404);
    assert.equal((await fetch(otherBase + "/api/admin/published-people/person-a", {
      method: "PUT", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.13" },
      body: JSON.stringify({ fields: selectedDiscoveryFields }),
    })).status, 200);
    console.log("runtime_discovery_detail_delivery_revocation_ok");
    const candidateRootBefore = await app.archive.read();
    const candidateOtherBefore = await otherApp.archive.read();
    const candidateRoot = structuredClone(candidateRootBefore.family);
    const candidateOther = structuredClone(candidateOtherBefore.family);
    const candidateSourceId = "revoke-candidate-root";
    const candidateTargetId = "revoke-candidate-other";
    for (const [family,id] of [[candidateRoot,candidateSourceId],
      [candidateOther,candidateTargetId]] as const) {
      family.people.push({ ...structuredClone(family.people[0]), id,
        surname: "Stone", name: "Anna", patronymic: "", maidenName: undefined,
        birth: "1900", death: "1970", deceased: true,
        parents: [], spouses: [], sources: [], generation: 1 });
    }
    await app.archive.write(candidateRoot, candidateRootBefore.revision);
    await otherApp.archive.write(candidateOther, candidateOtherBefore.revision);
    await publishedPeopleStore(app.archive.db).publish(candidateSourceId, "owner");
    await publishedPeopleStore(otherApp.archive.db).publish(candidateTargetId, "owner");
    await verifyPortablePublicationBackup(app.archive.db, directory, candidateSourceId, candidateTargetId);
    console.log("runtime_portable_publication_boolean_backup_ok");
    const revokeCandidatePath = `/api/discovery/matches/candidates?sourcePersonId=${candidateSourceId}`;
    const candidateBeforeRevoke = await fetch(securedBase + revokeCandidatePath,
      { headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.16" } });
    assert.equal(candidateBeforeRevoke.status, 200);
    assert.ok((await candidateBeforeRevoke.json()).candidates.some(
      (item: { id: string }) => item.id === candidateTargetId),
    "the synthetic published candidate must be present before revocation");
    const beforeSwappedNames = await otherApp.archive.read();
    const withSwappedNames = structuredClone(beforeSwappedNames.family);
    const swappedIds = Array.from({ length: 24 }, (_, index) =>
      `swapped-candidate-${String(index).padStart(2, "0")}`);
    withSwappedNames.people.push(...swappedIds.map((id, index) => ({
      ...structuredClone(withSwappedNames.people.find((person) => person.id === candidateTargetId)!),
      id, surname: index < 12 ? "Anna" : "Other",
      name: index < 12 ? "Stone" : "Anna Stone",
    })));
    const swappedWrite = await otherApp.archive.write(withSwappedNames, beforeSwappedNames.revision);
    for (const id of swappedIds) await publishedPeopleStore(otherApp.archive.db).publish(id, "owner");
    const swappedResponse = await fetch(securedBase + revokeCandidatePath,
      { headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.61" } });
    assert.equal(swappedResponse.status, 200);
    const swappedPage = await swappedResponse.json();
    assert.ok(swappedPage.candidates.some((item: { id: string }) => item.id === candidateTargetId),
      "name-role false positives must not hide a genuine candidate behind an empty first page");
    assert.ok(swappedPage.candidates.every((item: { id: string }) => !swappedIds.includes(item.id)),
      "name tokens in the wrong published roles are not candidate evidence");
    await otherApp.archive.write(beforeSwappedNames.family, swappedWrite.revision);
    console.log("runtime_discovery_candidate_name_roles_ok");
    const beforePlacePageRoot = await app.archive.read();
    const beforePlacePageOther = await otherApp.archive.read();
    const placePageRoot = structuredClone(beforePlacePageRoot.family);
    const placePageOther = structuredClone(beforePlacePageOther.family);
    placePageRoot.people.find((person) => person.id === candidateSourceId)!.birthPlace = "Amberton";
    const wrongPlaceIds = Array.from({ length: 24 }, (_, index) =>
      `wrong-place-${String(index).padStart(2, "0")}`);
    const placeOnlyId = "place-role-valid";
    placePageOther.people.push(...wrongPlaceIds.map((id) => ({
      ...structuredClone(placePageOther.people.find((person) => person.id === candidateTargetId)!),
      id, surname: "Aaa", birthPlace: "Otherburg", deathPlace: "Amberton",
    })));
    placePageOther.people.push({
      ...structuredClone(placePageOther.people.find((person) => person.id === candidateTargetId)!),
      id: placeOnlyId, surname: "Zed", birthPlace: "Amberton", deathPlace: "Otherburg",
    });
    const placeRootWrite = await app.archive.write(placePageRoot, beforePlacePageRoot.revision);
    const placeOtherWrite = await otherApp.archive.write(placePageOther, beforePlacePageOther.revision);
    for (const id of wrongPlaceIds) await publishedPeopleStore(otherApp.archive.db).publish(id, "owner");
    await publishedPeopleStore(otherApp.archive.db).publish(placeOnlyId, "owner");
    const placePageResponse = await fetch(securedBase + revokeCandidatePath,
      { headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.62" } });
    assert.equal(placePageResponse.status, 200);
    const placePage = await placePageResponse.json();
    assert.ok(placePage.candidates.some((item: { id: string }) => item.id === candidateTargetId),
      "cross-field place matches must not hide an existing candidate past an empty first page");
    assert.ok(placePage.candidates.some((item: { id: string; reasons: string[] }) =>
      item.id === placeOnlyId && item.reasons.includes("Место рождения совпадает")),
    "the same published birth settlement still finds a changed surname");
    assert.ok(placePage.candidates.every((item: { id: string }) => !wrongPlaceIds.includes(item.id)),
      "a published death settlement alone does not prove the same birth settlement");
    await otherApp.archive.write(beforePlacePageOther.family, placeOtherWrite.revision);
    console.log("runtime_discovery_candidate_place_roles_ok");
    const beforeLocalityPage = await otherApp.archive.read();
    const localityPageFamily = structuredClone(beforeLocalityPage.family);
    const wrongLocalityIds = Array.from({ length: 24 }, (_, index) =>
      `wrong-locality-${String(index).padStart(2, "0")}`);
    localityPageFamily.people.push(...wrongLocalityIds.map((id) => ({
      ...structuredClone(localityPageFamily.people.find((person) => person.id === candidateTargetId)!),
      id, surname: "Aab", birthPlace: "Amberton, Otherburg",
    })));
    const localityWrite = await otherApp.archive.write(localityPageFamily, beforeLocalityPage.revision);
    for (const id of wrongLocalityIds)
      await publishedPeopleStore(otherApp.archive.db).publish(id, "owner");
    const localityPageResponse = await fetch(securedBase + revokeCandidatePath,
      { headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.63" } });
    assert.equal(localityPageResponse.status, 200);
    const localityPage = await localityPageResponse.json();
    assert.ok(localityPage.candidates.some((item: { id: string }) => item.id === candidateTargetId),
      "a place token outside the selected settlement must not hide a valid candidate page");
    const cappedFamily = structuredClone(localityPageFamily);
    // The exact tier no longer consumes the true candidate from the fuzzy
    // 96-row budget, so retain a 97th false positive to exercise its cursor.
    const additionalLocalityIds = Array.from({ length: 73 }, (_, index) =>
      `wrong-locality-${String(index + 24).padStart(2, "0")}`);
    cappedFamily.people.push(...additionalLocalityIds.map((id) => ({
      ...structuredClone(cappedFamily.people.find((person) => person.id === wrongLocalityIds[0])!), id,
    })));
    const cappedWrite = await otherApp.archive.write(cappedFamily, localityWrite.revision);
    for (const id of additionalLocalityIds)
      await publishedPeopleStore(otherApp.archive.db).publish(id, "owner");
    const cappedResponse = await fetch(securedBase + revokeCandidatePath,
      { headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.64" } });
    assert.equal(cappedResponse.status, 200);
    const cappedPage = await cappedResponse.json();
    assert.deepEqual(cappedPage.candidates.map((item: { id: string }) => item.id),
      [candidateTargetId],
    "an exact-name candidate is retrieved before 96 unrelated approximate rows");
    assert.equal(cappedPage.approximate, true);
    assert.equal(cappedPage.partial, true,
      "the approximate tail still reports its bounded raw scan");
    assert.equal(typeof cappedPage.nextCursor, "string");
    const afterCapResponse = await fetch(securedBase + revokeCandidatePath +
      `&cursor=${encodeURIComponent(cappedPage.nextCursor)}`,
    { headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.65" } });
    assert.equal(afterCapResponse.status, 200);
    assert.equal((await afterCapResponse.json()).candidates.some(
      (item: { id: string }) => item.id === candidateTargetId), false,
    "the approximate cursor cannot repeat a candidate already returned by an exact tier");
    await otherApp.archive.write(beforeLocalityPage.family, cappedWrite.revision);
    console.log("runtime_discovery_candidate_locality_pagination_ok");
    const candidatePriorOwner = (await client.query(`SELECT user_id FROM archive_owners
      WHERE archive_id='runtime-test'`)).rows[0].user_id as string;
    const candidatePriorRole = (await client.query(`SELECT role FROM archive_memberships
      WHERE archive_id='runtime-test' AND user_id=$1`, [candidatePriorOwner])).rows[0].role as string;
    await client.query(`INSERT INTO accounts(id,name,created_at)
      VALUES('candidate-owner-successor','Candidate successor',$1)`, [new Date().toISOString()]);
    await client.query(`INSERT INTO account_tiers(account_id,full_access)
      VALUES('candidate-owner-successor',true)`);
    await client.query(`INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access)
      VALUES('runtime-test','candidate-owner-successor','admin',true,'all')`);
    const candidateSuccessorToken = newSessionToken();
    await client.query(`INSERT INTO account_sessions(token_hash,user_id,expires_at)
      VALUES($1,'candidate-owner-successor',$2)`, [
      sessionTokenHash(candidateSuccessorToken), Date.now() + 600_000,
    ]);
    const ownerCandidateBarrier = async (beforeResponse: boolean, ip: string) => {
      let reached!: () => void, release!: () => void;
      const ready = new Promise<void>((resolve) => { reached = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const pause = async () => { reached(); await gate; };
      const endpoint = discoveryMatchesHttp({ archive: app!.archive, auth: detailAuth,
        publicOrigin: process.env.PUBLIC_ORIGIN,
        beforeCandidateDelivery: beforeResponse ? undefined : pause,
        beforeCandidateResponse: beforeResponse ? pause : undefined,
      });
      const server = createServer((req, res) => {
        void endpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
          .catch((error) => { res.destroy(error); });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = (server.address() as { port: number }).port;
      const response = fetch(`http://127.0.0.1:${port}${revokeCandidatePath}`,
        { headers: { ...ownerHeaders, "X-Real-IP": ip } });
      const close = async () => {
        release();
        await response.catch(() => {});
        await new Promise<void>((resolve) => server.close(() => resolve()));
      };
      return { ready, release, response, close };
    };
    try {
      await client.query("BEGIN");
      try {
        await client.query(`UPDATE archive_owners SET user_id='candidate-owner-successor'
          WHERE archive_id='runtime-test'`);
        const busy = await fetch(securedBase + revokeCandidatePath, {
          headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.69" },
          signal: AbortSignal.timeout(2_000),
        });
        assert.equal(busy.status, 409,
          "a busy ownership row rejects a candidate response without waiting for transfer");
      } finally { await client.query("ROLLBACK"); }
      const proposedTransfer = await fetch(securedBase + "/api/account/owner-transfer", {
        method: "POST",
        headers: { ...ownerHeaders, "X-Drevo-Owner-Transfer": "1" },
        body: JSON.stringify({ targetId: "candidate-owner-successor" }),
      });
      assert.equal(proposedTransfer.status, 200, await proposedTransfer.text());
      assert.equal((await client.query(`SELECT 1 FROM published_people
        WHERE archive_id='runtime-test' AND person_id='person-a'`)).rowCount, 0,
      "the admin preview race must use an unpublished card");
      const beforeBatchFields = await fetch(securedBase +
        `/api/admin/published-people/batch?id=${candidateSourceId}`, { headers: ownerHeaders });
      assert.equal(beforeBatchFields.status, 200);
      assert.ok((await beforeBatchFields.json()).fields[candidateSourceId],
        "the owner can inspect their selected publication fields");
      const beforeBatchPreview = await fetch(securedBase +
        "/api/admin/published-people/batch/preview", { method: "POST", headers: ownerHeaders,
        body: JSON.stringify({ action: "unpublish", personIds: ["person-a"] }) });
      assert.equal(beforeBatchPreview.status, 200);
      assert.equal((await beforeBatchPreview.json()).people[0].person.id, "person-a",
        "the owner can preview an unpublished living card");
      const publicationBatchBarrier = async (kind: "fields" | "preview") => {
        let reached!: () => void, release!: () => void;
        const ready = new Promise<void>((resolve) => { reached = resolve; });
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const pause = async () => { reached(); await gate; };
        const endpoint = publishedPeopleHttp({ archive: app!.archive, auth: detailAuth,
          store: publishedPeopleStore(app!.archive.db), publicOrigin: process.env.PUBLIC_ORIGIN,
          beforeAdminBatchFinalLock: pause });
        const server = createServer((req, res) => {
          void endpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
            .catch((error) => { res.destroy(error); });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const port = (server.address() as { port: number }).port;
        const url = kind === "fields"
          ? `/api/admin/published-people/batch?id=${candidateSourceId}`
          : "/api/admin/published-people/batch/preview";
        const response = fetch(`http://127.0.0.1:${port}${url}`, { headers: ownerHeaders,
          ...(kind === "preview" ? { method: "POST",
            body: JSON.stringify({ action: "unpublish", personIds: ["person-a"] }) } : {}),
        });
        const close = async () => {
          release();
          await response.catch(() => {});
          await new Promise<void>((resolve) => server.close(() => resolve()));
        };
        return { ready, release, response, close };
      };
      const pausedBatchFields = await publicationBatchBarrier("fields");
      const pausedBatchPreview = await publicationBatchBarrier("preview");
      let scalarReached!: () => void, releaseScalar!: () => void;
      const scalarReady = new Promise<void>((resolve) => { scalarReached = resolve; });
      const scalarGate = new Promise<void>((resolve) => { releaseScalar = resolve; });
      const scalarEndpoint = publishedPeopleHttp({ archive: app!.archive, auth: detailAuth,
        store: publishedPeopleStore(app!.archive.db), publicOrigin: process.env.PUBLIC_ORIGIN,
        beforeAdminMutationFinalLock: async () => { scalarReached(); await scalarGate; } });
      const scalarServer = createServer((req, res) => {
        void scalarEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
          .catch((error) => { res.destroy(error); });
      });
      await new Promise<void>((resolve) => scalarServer.listen(0, "127.0.0.1", resolve));
      const scalarPort = (scalarServer.address() as { port: number }).port;
      const pausedScalar = fetch(`http://127.0.0.1:${scalarPort}` +
        "/api/admin/published-people/person-a", { method: "DELETE", headers: ownerHeaders });
      let adminReached!: () => void, releaseAdmin!: () => void;
      const adminReady = new Promise<void>((resolve) => { adminReached = resolve; });
      const adminGate = new Promise<void>((resolve) => { releaseAdmin = resolve; });
      const adminEndpoint = publishedPeopleHttp({
        archive: app!.archive,
        auth: detailAuth, store: publishedPeopleStore(app!.archive.db),
        publicOrigin: process.env.PUBLIC_ORIGIN,
        beforeAdminFinalLock: async () => { adminReached(); await adminGate; },
      });
      const adminServer = createServer((req, res) => {
        void adminEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
          .catch((error) => { res.destroy(error); });
      });
      await new Promise<void>((resolve) => adminServer.listen(0, "127.0.0.1", resolve));
      const adminPort = (adminServer.address() as { port: number }).port;
      const pausedAdmin = fetch(`http://127.0.0.1:${adminPort}/api/admin/published-people/person-a`,
        { headers: ownerHeaders });
      const beforeLock = await ownerCandidateBarrier(false, "203.0.113.66");
      try {
        await Promise.race([beforeLock.ready,
          beforeLock.response.then(() => { throw new Error("Candidate page sent before owner barrier"); }),
          new Promise<never>((_, reject) => setTimeout(() =>
            reject(new Error("Candidate page did not reach owner barrier")), 30_000)),
        ]);
        await Promise.race([adminReady,
          pausedAdmin.then(() => { throw new Error("Admin preview sent before final lock barrier"); }),
          new Promise<never>((_, reject) => setTimeout(() =>
            reject(new Error("Admin preview did not reach final lock barrier")), 30_000)),
        ]);
        await Promise.race([Promise.all([pausedBatchFields.ready,pausedBatchPreview.ready]),
          pausedBatchFields.response.then(() => { throw new Error("Batch fields sent before barrier"); }),
          pausedBatchPreview.response.then(() => { throw new Error("Batch preview sent before barrier"); }),
          new Promise<never>((_, reject) => setTimeout(() =>
            reject(new Error("Publication batch did not reach both barriers")), 30_000)),
        ]);
        await Promise.race([scalarReady,
          pausedScalar.then(() => { throw new Error("Scalar publication mutation sent before barrier"); }),
          new Promise<never>((_, reject) => setTimeout(() =>
            reject(new Error("Scalar publication mutation did not reach post-commit barrier")), 30_000)),
        ]);
        const acceptedTransfer = await fetch(securedBase + "/api/account/owner-transfer/accept", {
          method: "POST",
          headers: { ...ownerHeaders, Cookie: `drevo_session=${candidateSuccessorToken}`,
            "X-Drevo-Owner-Transfer": "1" },
        });
        assert.equal(acceptedTransfer.status, 200, await acceptedTransfer.text());
        beforeLock.release();
        releaseAdmin();
        pausedBatchFields.release();
        pausedBatchPreview.release();
        releaseScalar();
        assert.equal((await beforeLock.response).status, 403,
          "a former owner cannot receive a candidate page after HTTP ownership transfer");
        const revokedAdmin = await pausedAdmin;
        assert.equal(revokedAdmin.status, 403,
          "a former owner cannot receive an unpublished card after HTTP ownership transfer");
        assert.equal("person" in await revokedAdmin.json(), false);
        const revokedBatchFields = await pausedBatchFields.response;
        const revokedBatchPreview = await pausedBatchPreview.response;
        const fieldsBody = await revokedBatchFields.json();
        const previewBody = await revokedBatchPreview.json();
        assert.deepEqual([revokedBatchFields.status,revokedBatchPreview.status], [403,403],
          "a former owner cannot receive batch fields or a living-card preview");
        assert.equal("fields" in fieldsBody || "people" in previewBody, false);
        const revokedScalar = await pausedScalar;
        const scalarBody = await revokedScalar.json();
        assert.equal(revokedScalar.status, 200,
          "a committed publication mutation remains acknowledged after ownership transfer");
        assert.equal(scalarBody.saved, true);
        assert.equal(scalarBody.refreshRequired, true);
        assert.equal("person" in scalarBody, false);
        assert.equal((await fetch(securedBase + "/api/admin/published-people/person-a",
          { headers: ownerHeaders })).status, 403,
        "the former owner cannot read the card again after transfer");
      } finally {
        releaseAdmin();
        releaseScalar();
        await pausedBatchFields.close();
        await pausedBatchPreview.close();
        await pausedScalar.catch(() => {});
        await new Promise<void>((resolve) => scalarServer.close(() => resolve()));
        await pausedAdmin.catch(() => {});
        await new Promise<void>((resolve) => adminServer.close(() => resolve()));
        await beforeLock.close();
      }
      console.log("runtime_admin_published_owner_transfer_revocation_ok");
      console.log("runtime_admin_published_batch_owner_transfer_revocation_ok");
      console.log("runtime_admin_published_mutation_transfer_ack_ok");
      console.log("runtime_discovery_candidate_owner_http_transfer_ok");
      await client.query(`UPDATE archive_owners SET user_id=$1
        WHERE archive_id='runtime-test'`, [candidatePriorOwner]);
      await client.query(`UPDATE archive_memberships SET role=$2
        WHERE archive_id='runtime-test' AND user_id=$1`, [candidatePriorOwner, candidatePriorRole]);
      const adminSessionToken = newSessionToken();
      const adminSessionHash = sessionTokenHash(adminSessionToken);
      await client.query(`INSERT INTO account_sessions(token_hash,user_id,expires_at)
        VALUES($1,$2,$3)`, [adminSessionHash,candidatePriorOwner,Date.now() + 600_000]);
      let finalAdminReached!: () => void, releaseFinalAdmin!: () => void;
      const finalAdminReady = new Promise<void>((resolve) => { finalAdminReached = resolve; });
      const finalAdminGate = new Promise<void>((resolve) => { releaseFinalAdmin = resolve; });
      const adminStore = publishedPeopleStore(app!.archive.db);
      const finalAdminEndpoint = publishedPeopleHttp({ archive: app!.archive, auth: detailAuth,
        store: { ...adminStore, getFields: async (personId: string) => {
          const fields = await adminStore.getFields(personId);
          finalAdminReached();
          await finalAdminGate;
          return fields;
        } }, publicOrigin: process.env.PUBLIC_ORIGIN,
      });
      const finalAdminServer = createServer((req, res) => {
        void finalAdminEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
          .catch((error) => { res.destroy(error); });
      });
      await new Promise<void>((resolve) => finalAdminServer.listen(0, "127.0.0.1", resolve));
      const finalAdminPort = (finalAdminServer.address() as { port: number }).port;
      const adminSessionHeaders = { ...ownerHeaders, Cookie: `drevo_session=${adminSessionToken}` };
      const heldAdmin = fetch(`http://127.0.0.1:${finalAdminPort}/api/admin/published-people/person-a`,
        { headers: adminSessionHeaders });
      let revokeAdminSession: Promise<unknown> | undefined;
      try {
        await Promise.race([finalAdminReady,
          heldAdmin.then(() => { throw new Error("Admin preview sent before final barrier"); }),
          new Promise<never>((_, reject) => setTimeout(() =>
            reject(new Error("Admin preview did not reach final barrier")), 30_000)),
        ]);
        revokeAdminSession = client.query(`DELETE FROM account_sessions WHERE token_hash=$1`,
          [adminSessionHash]);
        assert.equal(await Promise.race([revokeAdminSession.then(() => "completed"),
          new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300))]), "pending",
        "session revocation waits until the admin preview finishes delivery");
        releaseFinalAdmin();
        const deliveredAdmin = await heldAdmin;
        assert.equal(deliveredAdmin.status, 200);
        assert.equal((await deliveredAdmin.json()).published, false);
        await revokeAdminSession;
        assert.equal((await fetch(securedBase + "/api/admin/published-people/person-a",
          { headers: adminSessionHeaders })).status, 401,
        "the revoked session cannot request another admin preview");
      } finally {
        releaseFinalAdmin();
        await heldAdmin.catch(() => {});
        await new Promise<void>((resolve) => finalAdminServer.close(() => resolve()));
        await revokeAdminSession?.catch(() => {});
        await client.query(`DELETE FROM account_sessions WHERE token_hash=$1`, [adminSessionHash]);
      }
      console.log("runtime_admin_published_session_delivery_revocation_ok");
      const batchSessionToken = newSessionToken();
      const batchSessionHash = sessionTokenHash(batchSessionToken);
      await client.query(`INSERT INTO account_sessions(token_hash,user_id,expires_at)
        VALUES($1,$2,$3)`, [batchSessionHash,candidatePriorOwner,Date.now() + 600_000]);
      let batchReached!: () => void, releaseBatch!: () => void;
      const batchReady = new Promise<void>((resolve) => { batchReached = resolve; });
      const batchGate = new Promise<void>((resolve) => { releaseBatch = resolve; });
      const batchArchive = { ...app!.archive, read: async () => {
        const value = await app!.archive.read();
        batchReached();
        await batchGate;
        return value;
      } };
      const finalBatchEndpoint = publishedPeopleHttp({ archive: batchArchive, auth: detailAuth,
        store: publishedPeopleStore(app!.archive.db), publicOrigin: process.env.PUBLIC_ORIGIN });
      const finalBatchServer = createServer((req, res) => {
        void finalBatchEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
          .catch((error) => { res.destroy(error); });
      });
      await new Promise<void>((resolve) => finalBatchServer.listen(0, "127.0.0.1", resolve));
      const finalBatchPort = (finalBatchServer.address() as { port: number }).port;
      const batchSessionHeaders = { ...ownerHeaders, Cookie: `drevo_session=${batchSessionToken}` };
      const heldBatch = fetch(`http://127.0.0.1:${finalBatchPort}` +
        "/api/admin/published-people/batch/preview", { method: "POST", headers: batchSessionHeaders,
        body: JSON.stringify({ action: "unpublish", personIds: ["person-a"] }) });
      let revokeBatchSession: Promise<unknown> | undefined;
      try {
        await Promise.race([batchReady,
          heldBatch.then(() => { throw new Error("Batch preview sent before final barrier"); }),
          new Promise<never>((_, reject) => setTimeout(() =>
            reject(new Error("Batch preview did not reach final barrier")), 30_000)),
        ]);
        revokeBatchSession = client.query(`DELETE FROM account_sessions WHERE token_hash=$1`,
          [batchSessionHash]);
        assert.equal(await Promise.race([revokeBatchSession.then(() => "completed"),
          new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300))]), "pending",
        "session revocation waits until the batch preview finishes delivery");
        releaseBatch();
        const deliveredBatch = await heldBatch;
        assert.equal(deliveredBatch.status, 200);
        assert.equal((await deliveredBatch.json()).people[0].person.id, "person-a");
        await revokeBatchSession;
        const afterBatchRevoke = await fetch(securedBase +
          "/api/admin/published-people/batch/preview", { method: "POST", headers: batchSessionHeaders,
          body: JSON.stringify({ action: "unpublish", personIds: ["person-a"] }) });
        assert.equal(afterBatchRevoke.status, 401,
          "the revoked session cannot request another batch preview");
        assert.equal("people" in await afterBatchRevoke.json(), false);
      } finally {
        releaseBatch();
        await heldBatch.catch(() => {});
        await new Promise<void>((resolve) => finalBatchServer.close(() => resolve()));
        await revokeBatchSession?.catch(() => {});
        await client.query(`DELETE FROM account_sessions WHERE token_hash=$1`, [batchSessionHash]);
      }
      console.log("runtime_admin_published_batch_session_delivery_revocation_ok");
      const scalarSessionToken = newSessionToken();
      const scalarSessionHash = sessionTokenHash(scalarSessionToken);
      await client.query(`INSERT INTO account_sessions(token_hash,user_id,expires_at)
        VALUES($1,$2,$3)`, [scalarSessionHash,candidatePriorOwner,Date.now() + 600_000]);
      let committedScalarReached!: () => void, releaseCommittedScalar!: () => void;
      const committedScalarReady = new Promise<void>((resolve) => { committedScalarReached = resolve; });
      const committedScalarGate = new Promise<void>((resolve) => { releaseCommittedScalar = resolve; });
      const committedScalarEndpoint = publishedPeopleHttp({ archive: app!.archive, auth: detailAuth,
        store: publishedPeopleStore(app!.archive.db), publicOrigin: process.env.PUBLIC_ORIGIN,
        beforeAdminMutationFinalLock: async () => {
          committedScalarReached();
          await committedScalarGate;
        },
      });
      const committedScalarServer = createServer((req, res) => {
        void committedScalarEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
          .catch((error) => { res.destroy(error); });
      });
      await new Promise<void>((resolve) => committedScalarServer.listen(0, "127.0.0.1", resolve));
      const committedScalarPort = (committedScalarServer.address() as { port: number }).port;
      const scalarSessionHeaders = { ...ownerHeaders, Cookie: `drevo_session=${scalarSessionToken}` };
      const publishedFields = await publishedPeopleStore(app!.archive.db).getFields(candidateSourceId);
      assert.ok(publishedFields);
      const heldScalar = fetch(`http://127.0.0.1:${committedScalarPort}` +
        `/api/admin/published-people/${candidateSourceId}`, { method: "PUT",
        headers: scalarSessionHeaders, body: JSON.stringify({ fields: publishedFields }) });
      try {
        await Promise.race([committedScalarReady,
          heldScalar.then(() => { throw new Error("Scalar publication update sent before final barrier"); }),
          new Promise<never>((_, reject) => setTimeout(() =>
            reject(new Error("Scalar publication update did not reach post-commit barrier")), 30_000)),
        ]);
        await client.query(`DELETE FROM account_sessions WHERE token_hash=$1`, [scalarSessionHash]);
        releaseCommittedScalar();
        const revokedScalarSession = await heldScalar;
        assert.equal(revokedScalarSession.status, 200,
          "a committed publication update remains acknowledged after session revocation");
        const revokedScalarBody = await revokedScalarSession.json();
        assert.equal(revokedScalarBody.saved, true);
        assert.equal(revokedScalarBody.refreshRequired, true);
        assert.equal("person" in revokedScalarBody, false);
        assert.equal((await fetch(securedBase +
          `/api/admin/published-people/${candidateSourceId}`,
        { headers: scalarSessionHeaders })).status, 401,
        "a revoked session cannot read the updated publication again");
      } finally {
        releaseCommittedScalar();
        await heldScalar.catch(() => {});
        await new Promise<void>((resolve) => committedScalarServer.close(() => resolve()));
        await client.query(`DELETE FROM account_sessions WHERE token_hash=$1`, [scalarSessionHash]);
      }
      console.log("runtime_admin_published_mutation_session_ack_ok");
      const duringLock = await ownerCandidateBarrier(true, "203.0.113.67");
      let transfer: Promise<unknown> | undefined;
      try {
        await Promise.race([duringLock.ready,
          duringLock.response.then(() => { throw new Error("Candidate page sent before owner lock barrier"); }),
          new Promise<never>((_, reject) => setTimeout(() =>
            reject(new Error("Candidate page did not reach owner lock barrier")), 30_000)),
        ]);
        transfer = client.query(`UPDATE archive_owners SET user_id='candidate-owner-successor'
          WHERE archive_id='runtime-test'`);
        assert.equal(await Promise.race([transfer.then(() => "completed"),
          new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300))]), "pending",
        "ownership transfer waits until the candidate response completes");
        duringLock.release();
        const delivered = await duringLock.response;
        assert.equal(delivered.status, 200);
        assert.ok((await delivered.json()).candidates.some(
          (item: { id: string }) => item.id === candidateTargetId));
        await transfer;
        assert.equal((await fetch(securedBase + revokeCandidatePath,
          { headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.68" } })).status, 403,
        "a later candidate request fails after ownership transfer");
      } finally {
        await duringLock.close();
        await transfer?.catch(() => {});
      }
    } finally {
      await client.query(`UPDATE archive_owners SET user_id=$1
        WHERE archive_id='runtime-test'`, [candidatePriorOwner]);
      await client.query(`UPDATE archive_memberships SET role=$2
        WHERE archive_id='runtime-test' AND user_id=$1`, [candidatePriorOwner, candidatePriorRole]);
      await client.query(`DELETE FROM account_sessions
        WHERE token_hash=$1`, [sessionTokenHash(candidateSuccessorToken)]);
      await client.query(`DELETE FROM archive_memberships
        WHERE archive_id='runtime-test' AND user_id='candidate-owner-successor'`);
      await client.query(`DELETE FROM account_tiers
        WHERE account_id='candidate-owner-successor'`);
      await client.query(`DELETE FROM archive_audit_entries
        WHERE archive_id='runtime-test' AND entity='user'
          AND entity_id='candidate-owner-successor'
          AND action IN ('Предложена передача владения древом','Передано владение древом')`);
      await client.query(`DELETE FROM accounts WHERE id='candidate-owner-successor'`);
    }
    console.log("runtime_discovery_candidate_owner_revocation_ok");
    let candidateReached!: () => void, releaseCandidate!: () => void;
    const candidateReady = new Promise<void>((resolve) => { candidateReached = resolve; });
    const candidateGate = new Promise<void>((resolve) => { releaseCandidate = resolve; });
    const candidateEndpoint = discoveryMatchesHttp({ archive: app.archive, auth: detailAuth,
      publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeCandidateResponse: async () => { candidateReached(); await candidateGate; },
    });
    const candidateServer = createServer((req, res) => {
      void candidateEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => candidateServer.listen(0, "127.0.0.1", resolve));
    const candidatePort = (candidateServer.address() as { port: number }).port;
    const pausedCandidates = fetch(`http://127.0.0.1:${candidatePort}${revokeCandidatePath}`,
      { headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.17" } });
    let withdrawCandidate: Promise<Response> | undefined;
    try {
      await Promise.race([candidateReady,
        pausedCandidates.then(() => { throw new Error("Candidate page sent before delivery barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Candidate page did not reach delivery barrier")), 30_000)),
      ]);
      withdrawCandidate = fetch(otherBase + `/api/admin/published-people/${candidateTargetId}`, {
        method: "DELETE", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.18" },
      });
      assert.equal(await publicationWithdrawalWaiting(), true,
        "candidate delivery holds the selected published row");
      const earlyCandidateWithdrawal = await Promise.race([
        withdrawCandidate.then((response) => `completed ${response.status}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]);
      assert.equal(earlyCandidateWithdrawal, "pending",
        "withdrawal waits while the candidate page carries its published card");
      releaseCandidate();
      const deliveredCandidates = await pausedCandidates;
      assert.equal(deliveredCandidates.status, 200);
      assert.ok((await deliveredCandidates.json()).candidates.some(
        (item: { id: string }) => item.id === candidateTargetId));
      assert.equal((await withdrawCandidate).status, 200);
    } finally {
      releaseCandidate();
      await pausedCandidates.catch(() => {});
      await withdrawCandidate?.catch(() => {});
      await new Promise<void>((resolve) => candidateServer.close(() => resolve()));
    }
    const afterCandidateRevocation = await fetch(securedBase + revokeCandidatePath,
      { headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.19" } });
    assert.equal(afterCandidateRevocation.status, 200);
    assert.ok(!(await afterCandidateRevocation.json()).candidates.some(
      (item: { id: string }) => item.id === candidateTargetId));
    await app.archive.write(beforePlacePageRoot.family, placeRootWrite.revision);
    await publishedPeopleStore(otherApp.archive.db).publish(candidateTargetId, "owner");
    let postReached!: () => void, releasePost!: () => void;
    const postReady = new Promise<void>((resolve) => { postReached = resolve; });
    const postGate = new Promise<void>((resolve) => { releasePost = resolve; });
    const postEndpoint = discoveryMatchesHttp({ archive: app.archive, auth: detailAuth,
      publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeMutationDelivery: async () => { postReached(); await postGate; },
    });
    const postServer = createServer((req, res) => {
      void postEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => postServer.listen(0, "127.0.0.1", resolve));
    const postPort = (postServer.address() as { port: number }).port;
    const pausedPost = fetch(`http://127.0.0.1:${postPort}/api/discovery/matches`, {
      method: "POST", headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.43" },
      body: JSON.stringify({ sourcePersonId: candidateSourceId,
        targetArchiveId: "other-archive", targetPersonId: candidateTargetId }),
    });
    let withdrawPost: Promise<Response> | undefined;
    let postEarly = "";
    let postDelivered!: Response;
    try {
      await Promise.race([postReady,
        pausedPost.then((response) => { throw new Error(`POST sent before delivery barrier: ${response.status}`); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("POST did not reach delivery barrier")), 30_000)),
      ]);
      withdrawPost = fetch(otherBase + `/api/admin/published-people/${candidateTargetId}`, {
        method: "DELETE", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.44" },
      });
      assert.equal(await publicationWithdrawalWaiting(), true,
        "POST delivery holds the target publication row");
      postEarly = await Promise.race([
        withdrawPost.then((response) => `completed ${response.status}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]);
      releasePost();
      postDelivered = await pausedPost;
      assert.equal((await withdrawPost).status, 200);
    } finally {
      releasePost();
      await pausedPost.catch(() => {});
      await withdrawPost?.catch(() => {});
      await new Promise<void>((resolve) => postServer.close(() => resolve()));
    }
    assert.equal(postDelivered.status, 200);
    const postedMatch = (await postDelivered.json()).match;
    assert.ok([postedMatch.left,postedMatch.right].some(
      (side: { archiveId: string; name?: string }) =>
        side.archiveId === "other-archive" && side.name));
    assert.equal((await fetch(securedBase + "/api/discovery/matches", {
      headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.45" },
    }).then((response) => response.json())).matches.find(
      (item: { id: string }) => item.id === postedMatch.id).status, "revoked");
    assert.equal((await fetch(securedBase + "/api/discovery/matches", {
      method: "POST", headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.53" },
      body: JSON.stringify({ sourcePersonId: candidateSourceId,
        targetArchiveId: "other-archive", targetPersonId: candidateTargetId }),
    })).status, 409, "a new match request cannot reuse a withdrawn publication");
    await app.archive.db.prepare("", "DELETE FROM discovery_match_requests WHERE id=?")
      .run(postedMatch.id);
    await publishedPeopleStore(otherApp.archive.db).publish(candidateTargetId, "owner");
    assert.equal(postEarly, "pending", "POST match response must serialize with withdrawal");
    console.log("runtime_discovery_match_post_delivery_revocation_ok");
    const candidateMatchRequest = await fetch(securedBase + "/api/discovery/matches", {
      method: "POST", headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.20" },
      body: JSON.stringify({ sourcePersonId: candidateSourceId,
        targetArchiveId: "other-archive", targetPersonId: candidateTargetId }),
    });
    assert.equal(candidateMatchRequest.status, 200);
    const candidateMatchId = (await candidateMatchRequest.json()).match.id as string;
    const candidateReview = (await fetch(otherBase + "/api/discovery/matches", {
      headers: archiveAdminHeaders,
    }).then((response) => response.json())).matches.find(
      (item: { id: string }) => item.id === candidateMatchId);
    assert.ok(candidateReview?.reviewToken);
    assert.equal((await fetch(otherBase + `/api/discovery/matches/${candidateMatchId}`, {
      method: "PATCH", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.21" },
      body: JSON.stringify({ decision: "accept", reviewToken: candidateReview.reviewToken }),
    })).status, 200);
    let matchListReached!: () => void, releaseMatchList!: () => void;
    const matchListReady = new Promise<void>((resolve) => { matchListReached = resolve; });
    const matchListGate = new Promise<void>((resolve) => { releaseMatchList = resolve; });
    const matchListEndpoint = discoveryMatchesHttp({ archive: app.archive, auth: detailAuth,
      publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeMatchListDelivery: async () => { matchListReached(); await matchListGate; },
    });
    const matchListServer = createServer((req, res) => {
      void matchListEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => matchListServer.listen(0, "127.0.0.1", resolve));
    const matchListPort = (matchListServer.address() as { port: number }).port;
    const pausedMatchList = fetch(`http://127.0.0.1:${matchListPort}/api/discovery/matches`,
      { headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.22" } });
    let withdrawMatchCard: Promise<Response> | undefined;
    try {
      await Promise.race([matchListReady,
        pausedMatchList.then(() => { throw new Error("Match list sent before delivery barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Match list did not reach delivery barrier")), 30_000)),
      ]);
      withdrawMatchCard = fetch(otherBase + `/api/admin/published-people/${candidateTargetId}`, {
        method: "DELETE", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.23" },
      });
      assert.equal(await publicationWithdrawalWaiting(), true,
        "match-list delivery holds the selected published row");
      const earlyMatchWithdrawal = await Promise.race([
        withdrawMatchCard.then((response) => `completed ${response.status}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]);
      assert.equal(earlyMatchWithdrawal, "pending",
        "withdrawal waits while the match list carries the published card");
      releaseMatchList();
      const deliveredMatches = await pausedMatchList;
      assert.equal(deliveredMatches.status, 200);
      assert.ok((await deliveredMatches.json()).matches.some(
        (item: { id: string; status: string }) =>
          item.id === candidateMatchId && item.status === "linked"));
      assert.equal((await withdrawMatchCard).status, 200);
    } finally {
      releaseMatchList();
      await pausedMatchList.catch(() => {});
      await withdrawMatchCard?.catch(() => {});
      await new Promise<void>((resolve) => matchListServer.close(() => resolve()));
    }
    const afterMatchWithdrawal = (await fetch(securedBase + "/api/discovery/matches", {
      headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.24" },
    }).then((response) => response.json())).matches.find(
      (item: { id: string }) => item.id === candidateMatchId);
    assert.equal(afterMatchWithdrawal.status, "revoked");
    assert.equal((afterMatchWithdrawal.left.archiveId === "other-archive"
      ? afterMatchWithdrawal.left : afterMatchWithdrawal.right).name, undefined);
    assert.equal(afterMatchWithdrawal.confirmation, undefined,
      "a completed publication withdrawal hides the accepted historical facts over HTTP");
    assert.equal((await app.archive.db.prepare("", `SELECT count(*)::int AS n
      FROM discovery_match_confirmation_fields WHERE match_id=?`).get(candidateMatchId))?.n, 0,
    "RLS also hides the accepted historical facts after withdrawal");
    console.log("runtime_discovery_match_list_delivery_revocation_ok");
    await app.archive.db.prepare("", "DELETE FROM discovery_match_requests WHERE id=?")
      .run(candidateMatchId);
    const legacySourceArchive = app.archive, legacyOtherArchive = otherApp.archive;
    async function verifyLegacyConfirmationHistory() {
    // Existing linked rows predate migration 086. Their historical facts cannot
    // be reconstructed from the current publication.
    await publishedPeopleStore(legacyOtherArchive.db).publish(candidateTargetId,"owner");
    const legacyConfirmationId = randomUUID();
    try {
      await legacySourceArchive.db.prepare("", `INSERT INTO discovery_match_requests(
        id,left_archive_id,left_person_id,right_archive_id,right_person_id,
        initiated_by_archive_id,requested_by,status,responded_by,responded_at)
        VALUES(?,'other-archive',?,'runtime-test',?,'runtime-test','owner','linked','vk:42',now())`)
        .run(legacyConfirmationId,candidateTargetId,candidateSourceId);
      const legacyHistory = (await fetch(securedBase + "/api/discovery/matches", {
        headers: ownerHeaders,
      }).then((response) => response.json())).matches.find((item: { id: string }) =>
        item.id === legacyConfirmationId);
      assert.equal(legacyHistory.status, "linked");
      assert.equal(legacyHistory.confirmationHistoryAvailable, false);
      assert.equal(legacyHistory.confirmation, undefined,
        "a legacy link never receives a fabricated historical snapshot");
    } finally {
      await legacySourceArchive.db.prepare("", "DELETE FROM discovery_match_requests WHERE id=?")
        .run(legacyConfirmationId);
      await publishedPeopleStore(legacyOtherArchive.db).unpublish(candidateTargetId);
    }
    console.log("runtime_discovery_confirmation_legacy_unavailable_ok");
    }
    await verifyLegacyConfirmationHistory();
    const patchSource = await fetch(securedBase + "/api/discovery/matches", {
      method: "POST", headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.46" },
      body: JSON.stringify({ sourcePersonId: candidateSourceId,
        targetArchiveId: "other-archive", targetPersonId: "person-a" }),
    });
    assert.equal(patchSource.status, 200);
    const patchMatchId = (await patchSource.json()).match.id as string;
    let patchReached!: () => void, releasePatch!: () => void;
    const patchReady = new Promise<void>((resolve) => { patchReached = resolve; });
    const patchGate = new Promise<void>((resolve) => { releasePatch = resolve; });
    const patchEndpoint = discoveryMatchesHttp({ archive: app.archive, auth: detailAuth,
      publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeMutationDelivery: async () => { patchReached(); await patchGate; },
    });
    const patchServer = createServer((req, res) => {
      void patchEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => patchServer.listen(0, "127.0.0.1", resolve));
    const patchPort = (patchServer.address() as { port: number }).port;
    const pausedPatch = fetch(`http://127.0.0.1:${patchPort}/api/discovery/matches/${patchMatchId}`, {
      method: "PATCH", headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.47" },
      body: JSON.stringify({ decision: "revoke" }),
    });
    let withdrawPatch: Promise<Response> | undefined;
    let patchEarly = "";
    let patchDelivered!: Response;
    try {
      await Promise.race([patchReady,
        pausedPatch.then((response) => { throw new Error(`PATCH sent before delivery barrier: ${response.status}`); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("PATCH did not reach delivery barrier")), 30_000)),
      ]);
      withdrawPatch = fetch(otherBase + "/api/admin/published-people/person-a", {
        method: "DELETE", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.48" },
      });
      assert.equal(await publicationWithdrawalWaiting(), true,
        "PATCH delivery holds the target publication row");
      patchEarly = await Promise.race([
        withdrawPatch.then((response) => `completed ${response.status}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]);
      releasePatch();
      patchDelivered = await pausedPatch;
      assert.equal((await withdrawPatch).status, 200);
    } finally {
      releasePatch();
      await pausedPatch.catch(() => {});
      await withdrawPatch?.catch(() => {});
      await new Promise<void>((resolve) => patchServer.close(() => resolve()));
    }
    assert.equal(patchDelivered.status, 200);
    const patchedMatch = (await patchDelivered.json()).match;
    assert.equal(patchedMatch.status, "revoked");
    assert.ok([patchedMatch.left,patchedMatch.right].some(
      (side: { archiveId: string; name?: string }) =>
        side.archiveId === "other-archive" && side.name));
    const afterPatchWithdrawal = await fetch(securedBase + `/api/discovery/matches/${patchMatchId}`, {
      method: "PATCH", headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.54" },
      body: JSON.stringify({ decision: "revoke" }),
    });
    assert.equal(afterPatchWithdrawal.status, 200);
    const afterPatchMatch = (await afterPatchWithdrawal.json()).match;
    assert.equal((afterPatchMatch.left.archiveId === "other-archive"
      ? afterPatchMatch.left : afterPatchMatch.right).name, undefined,
    "a repeated PATCH after withdrawal cannot return the unpublished name");
    await app.archive.db.prepare("", "DELETE FROM discovery_match_requests WHERE id=?")
      .run(patchMatchId);
    assert.equal((await fetch(otherBase + "/api/admin/published-people/person-a", {
      method: "PUT", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.49" },
      body: JSON.stringify({ fields: selectedDiscoveryFields }),
    })).status, 200);
    assert.equal(patchEarly, "pending", "PATCH match response must serialize with withdrawal");
    console.log("runtime_discovery_match_patch_delivery_revocation_ok");
    const revokeIgnoredArchivePath = "/api/discovery/matches/ignored-archives";
    assert.equal((await fetch(securedBase + revokeIgnoredArchivePath, { method: "POST",
      headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.25" },
      body: JSON.stringify({ targetArchiveId: "other-archive", ignored: true }),
    })).status, 200);
    const ignoredBeforeRevoke = (await fetch(securedBase + revokeIgnoredArchivePath, {
      headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.26" },
    }).then((response) => response.json())).archives.find(
      (item: { archiveId: string }) => item.archiveId === "other-archive");
    assert.ok(ignoredBeforeRevoke?.exampleName);
    let ignoredReached!: () => void, releaseIgnored!: () => void;
    const ignoredReady = new Promise<void>((resolve) => { ignoredReached = resolve; });
    const ignoredGate = new Promise<void>((resolve) => { releaseIgnored = resolve; });
    const ignoredEndpoint = discoveryMatchesHttp({ archive: app.archive, auth: detailAuth,
      publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeIgnoredArchivesDelivery: async () => { ignoredReached(); await ignoredGate; },
    });
    const ignoredServer = createServer((req, res) => {
      void ignoredEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => ignoredServer.listen(0, "127.0.0.1", resolve));
    const ignoredPort = (ignoredServer.address() as { port: number }).port;
    const pausedIgnored = fetch(`http://127.0.0.1:${ignoredPort}${revokeIgnoredArchivePath}`,
      { headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.27" } });
    let withdrawExample: Promise<Response> | undefined;
    try {
      await Promise.race([ignoredReady,
        pausedIgnored.then(() => { throw new Error("Ignored archive list sent before delivery barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Ignored archive list did not reach delivery barrier")), 30_000)),
      ]);
      withdrawExample = fetch(otherBase + "/api/admin/published-people/person-a", {
        method: "DELETE", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.28" },
      });
      assert.equal(await publicationWithdrawalWaiting(), true,
        "ignored-archive delivery holds its published example row");
      const earlyExampleWithdrawal = await Promise.race([
        withdrawExample.then((response) => `completed ${response.status}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]);
      assert.equal(earlyExampleWithdrawal, "pending",
        "withdrawal waits while an ignored archive list carries its example name");
      releaseIgnored();
      const deliveredIgnored = await pausedIgnored;
      assert.equal(deliveredIgnored.status, 200);
      assert.ok((await deliveredIgnored.json()).archives.some(
        (item: { exampleName?: string }) => item.exampleName === ignoredBeforeRevoke.exampleName));
      assert.equal((await withdrawExample).status, 200);
    } finally {
      releaseIgnored();
      await pausedIgnored.catch(() => {});
      await withdrawExample?.catch(() => {});
      await new Promise<void>((resolve) => ignoredServer.close(() => resolve()));
    }
    const ignoredAfterRevoke = (await fetch(securedBase + revokeIgnoredArchivePath, {
      headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.29" },
    }).then((response) => response.json())).archives.find(
      (item: { archiveId: string }) => item.archiveId === "other-archive");
    assert.equal(ignoredAfterRevoke.exampleName, undefined);
    assert.equal((await fetch(otherBase + "/api/admin/published-people/person-a", {
      method: "PUT", headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.30" },
      body: JSON.stringify({ fields: selectedDiscoveryFields }),
    })).status, 200);
    assert.equal((await fetch(securedBase + revokeIgnoredArchivePath, { method: "POST",
      headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.31" },
      body: JSON.stringify({ targetArchiveId: "other-archive", ignored: false }),
    })).status, 200);
    console.log("runtime_discovery_ignored_example_delivery_revocation_ok");
    await app.archive.write(candidateRootBefore.family, (await app.archive.read()).revision);
    await otherApp.archive.write(candidateOtherBefore.family, (await otherApp.archive.read()).revision);
    console.log("runtime_discovery_candidate_delivery_revocation_ok");
    const beforeLivingEdit = await otherApp.archive.read();
    const livingEdit = structuredClone(beforeLivingEdit.family);
    livingEdit.people[0].deceased = false;
    livingEdit.people[0].death = undefined;
    await otherApp.archive.write(livingEdit, beforeLivingEdit.revision);
    assert.equal((await otherPublication.getFields("person-a")), null,
      "a living edit must revoke the publication consent, not just hide the projection");
    assert.equal((await fetch(otherBase + "/api/admin/published-people/person-a", {
      headers: archiveAdminHeaders,
    }).then((response) => response.json())).published, false);
    assert.equal((await fetch(securedBase + "/api/discovery/people/other-archive/person-a", { headers })).status,
      404, "the living edit closes the cross-archive card in the same transaction");
    const beforeDeceasedRestore = await otherApp.archive.read();
    const deceasedRestore = structuredClone(beforeDeceasedRestore.family);
    deceasedRestore.people[0].deceased = true;
    await otherApp.archive.write(deceasedRestore, beforeDeceasedRestore.revision);
    assert.equal((await fetch(securedBase + "/api/discovery/people/other-archive/person-a", { headers })).status,
      404, "a later deceased edit must not silently restore a revoked publication");
    await otherPublication.publish("person-a", "owner", selectedDiscoveryFields);
    const specialId = "family:человек.1";
    const specialSegment = encodeURIComponent(specialId);
    const specialBefore = await otherApp.archive.read();
    const specialFamily = structuredClone(specialBefore.family);
    specialFamily.people.push({ ...specialFamily.people[0], id: specialId,
      name: "Особый", surname: "Тестовый", patronymic: "", deceased: true,
      parents: [], spouses: [] });
    await otherApp.archive.write(specialFamily, specialBefore.revision);
    const specialDiscoveryUrl = securedBase + `/api/discovery/people/other-archive/${specialSegment}`;
    const specialAdminUrl = otherBase + `/api/admin/published-people/${specialSegment}`;
    assert.equal((await fetch(specialDiscoveryUrl, { headers })).status, 404,
      "a private card with punctuation and Unicode in its ID is absent from discovery");
    assert.equal((await fetch(specialAdminUrl, { method: "PUT", headers: inviteeHeaders })).status, 403,
      "a reader cannot publish a card through an encoded ID");
    assert.equal((await fetch(specialAdminUrl, { method: "PUT", headers })).status, 401,
      "another archive cannot publish the encoded ID");
    assert.equal((await fetch(specialAdminUrl, { method: "PUT", headers: archiveAdminHeaders })).status, 200);
    const specialSearch = await fetch(securedBase + "/api/discovery/people?q=Особый", { headers });
    assert.equal(specialSearch.status, 200);
    assert.deepEqual((await specialSearch.json()).results.map((person: { id: string }) => person.id), [specialId]);
    const specialDetail = await fetch(specialDiscoveryUrl, { headers });
    assert.equal(specialDetail.status, 200);
    assert.equal((await specialDetail.json()).person.id, specialId);
    const discoveryAuth = await createAuth(await userStore(app.archive.db), app.archive.db,
      process.env.PUBLIC_ORIGIN);
    let searchReached!: () => void, resumeSearch!: () => void;
    const searchReady = new Promise<void>((resolve) => { searchReached = resolve; });
    const searchGate = new Promise<void>((resolve) => { resumeSearch = resolve; });
    const searchEndpoint = discoveryPeopleHttp(app.archive.db, discoveryAuth, undefined,
      async () => { searchReached(); await searchGate; });
    const searchServer = createServer((req, res) => {
      void searchEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => searchServer.listen(0, "127.0.0.1", resolve));
    const searchPort = (searchServer.address() as { port: number }).port;
    const pausedSearch = fetch(`http://127.0.0.1:${searchPort}/api/discovery/people?q=Особый`,
      { headers: { ...headers, "X-Real-IP": "198.51.100.227" } });
    let withdrawal: Promise<Response> | undefined;
    try {
      await Promise.race([
        searchReady,
        pausedSearch.then(() => { throw new Error("Discovery search sent before the delivery barrier"); }),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(new Error("Discovery search did not reach the delivery barrier")), 30_000);
          timer.unref();
        }),
      ]);
      let withdrawalFinished = false;
      withdrawal = fetch(specialAdminUrl, { method: "DELETE", headers: archiveAdminHeaders })
        .then((response) => { withdrawalFinished = true; return response; });
      let withdrawalWaiting = false;
      for (let attempt = 0; attempt < 40; attempt++) {
        const waiting = await client.query(`SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND pid<>pg_backend_pid()
            AND wait_event_type='Lock' AND query LIKE 'DELETE FROM published_people%'`);
        if (waiting.rowCount) { withdrawalWaiting = true; break; }
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(withdrawalWaiting, true,
        "publication withdrawal must wait on the search response's row lock");
      assert.equal(withdrawalFinished, false,
        "withdrawal waits while the selected search row is held for delivery");
      resumeSearch();
      const searched = await pausedSearch;
      assert.equal(searched.status, 200);
      assert.deepEqual((await searched.json()).results.map((person: { id: string }) => person.id),
        [specialId], "the earlier search finishes before publication withdrawal");
      assert.equal((await withdrawal).status, 200);
      assert.deepEqual((await (await fetch(securedBase + "/api/discovery/people?q=Особый", {
        headers,
      })).json()).results, [], "a later search cannot deliver the withdrawn card");
    } finally {
      resumeSearch();
      await pausedSearch.catch(() => {});
      await withdrawal?.catch(() => {});
      await new Promise<void>((resolve) => searchServer.close(() => resolve()));
    }
    assert.equal((await fetch(specialAdminUrl, { method: "PUT", headers: archiveAdminHeaders })).status, 200);
    const pausedDiscoveryDetail = async (change: () => Promise<void>) => {
      let reached!: () => void, resume!: () => void;
      const ready = new Promise<void>((resolve) => { reached = resolve; });
      const gate = new Promise<void>((resolve) => { resume = resolve; });
      const endpoint = discoveryPeopleHttp(app!.archive.db, discoveryAuth,
        async () => { reached(); await gate; });
      const server = createServer((req, res) => {
        void endpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
          .catch((error) => { res.destroy(error); });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = (server.address() as { port: number }).port;
      const request = fetch(`http://127.0.0.1:${port}/api/discovery/people/other-archive/${specialSegment}`,
        { headers: { ...headers, "X-Real-IP": "198.51.100.226" } });
      try {
        await Promise.race([
          ready,
          request.then(() => { throw new Error("Discovery detail sent before the lookup barrier"); }),
          new Promise<never>((_, reject) => {
            const timer = setTimeout(() => reject(new Error("Discovery detail did not reach the lookup barrier")), 30_000);
            timer.unref();
          }),
        ]);
        await change();
        resume();
        return await request;
      } finally {
        resume();
        await request.catch(() => {});
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    };
    const unchangedDetail = await pausedDiscoveryDetail(async () => {});
    assert.equal(unchangedDetail.status, 200,
      "an unchanged published card is still delivered after the lookup barrier");
    assert.deepEqual((await unchangedDetail.json()).linkedCards, []);
    assert.equal((await pausedDiscoveryDetail(async () => {
      assert.equal((await fetch(specialAdminUrl, { method: "DELETE", headers: archiveAdminHeaders })).status, 200);
    })).status, 404, "revocation between projection reads cannot deliver the old card");
    assert.equal((await fetch(specialAdminUrl, { method: "PUT", headers: archiveAdminHeaders,
      body: JSON.stringify({ fields: selectedDiscoveryFields }) })).status, 200);
    assert.equal((await fetch(specialDiscoveryUrl, { headers }).then((response) => response.json()))
      .person.birthSurname, "ПоискРождения");
    assert.equal((await pausedDiscoveryDetail(async () => {
      assert.equal((await fetch(specialAdminUrl, { method: "DELETE", headers: archiveAdminHeaders })).status, 200);
      assert.equal((await fetch(specialAdminUrl, { method: "PUT", headers: archiveAdminHeaders })).status, 200);
    })).status, 404,
    "republication with narrower fields cannot deliver a card from the previous publication");
    const narrowedDetail = await fetch(specialDiscoveryUrl, { headers });
    assert.equal(narrowedDetail.status, 200);
    assert.equal((await narrowedDetail.json()).person.birthSurname, undefined);
    assert.equal((await fetch(otherBase + `/api/published-people/${specialSegment}`, {
      headers: ownerHeaders,
    })).status, 200, "the archive-local published card decodes the same ID");
    assert.equal((await fetch(otherBase + `/api/admin/published-people/batch?id=${specialSegment}`, {
      headers: archiveAdminHeaders,
    })).status, 200, "batch status accepts a URL-encoded published ID");
    assert.equal((await fetch(otherBase + "/api/admin/published-people/batch/preview", {
      method: "POST", headers: archiveAdminHeaders,
      body: JSON.stringify({ action: "unpublish", personIds: [specialId] }),
    })).status, 200, "batch preview accepts the same ID without changing publication");
    for (const invalid of ["family%2Fperson.1", "family%5Cperson.1", "family%252Fperson.1", "family%00person.1", "bad%"])
      assert.equal((await fetch(securedBase + `/api/discovery/people/other-archive/${invalid}`, {
        headers,
      })).status, 404, "unsafe encoded segments cannot reach another card");
    assert.equal((await fetch(specialAdminUrl, { method: "DELETE", headers: archiveAdminHeaders })).status, 200);
    assert.equal((await fetch(specialDiscoveryUrl, { headers })).status, 404,
      "revoking publication immediately closes the formerly addressable card");
    assert.deepEqual((await (await fetch(securedBase + "/api/discovery/people?q=Особый", {
      headers,
    })).json()).results, []);
    const specialAfter = await otherApp.archive.read();
    const withoutSpecial = structuredClone(specialAfter.family);
    withoutSpecial.people = withoutSpecial.people.filter((person) => person.id !== specialId);
    await otherApp.archive.write(withoutSpecial, specialAfter.revision);
    await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
    await client.query(`INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access)
      VALUES('other-archive','vk:42','admin',true,'all') ON CONFLICT (archive_id,user_id)
      DO UPDATE SET role='admin',approved=true,tree_access='all'`);
    await client.query(`INSERT INTO archive_owners(archive_id,user_id)
      VALUES('other-archive','vk:42') ON CONFLICT (archive_id) DO UPDATE SET user_id='vk:42'`);
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    const rootBeforeMatch = await app.archive.read();
    const rootWithPublishedPerson = structuredClone(rootBeforeMatch.family);
    rootWithPublishedPerson.people[0].deceased = true;
    await app.archive.write(rootWithPublishedPerson, rootBeforeMatch.revision);
    const proposedPair = JSON.stringify({ sourcePersonId: "person-a", targetArchiveId: "other-archive",
      targetPersonId: "person-a", reason: "Совпадают семейные записи" });
    assert.equal((await fetch(securedBase + "/api/discovery/matches", {
      method: "POST", headers: ownerHeaders, body: proposedPair,
    })).status, 409, "a private card cannot be used in a cross-archive match");
    const exactOwnPath = "/api/discovery/matches/own-people?personId=person-a";
    assert.equal((await fetch(securedBase + exactOwnPath, { headers: ownerHeaders })).status, 404,
      "the source handoff cannot select an unpublished card");
    await publishedPeopleStore(app.archive.db).publish("person-a", "owner");
    const exactOwn = await fetch(securedBase + exactOwnPath, { headers: ownerHeaders });
    assert.equal(exactOwn.status, 200);
    assert.equal((await fetch(securedBase + exactOwnPath, { headers })).status, 403,
      "a researcher cannot select a match source for the owner");
    const exactOwnBody = await exactOwn.json();
    assert.deepEqual(exactOwnBody.people.map((person: { archiveId: string; id: string }) =>
      [person.archiveId,person.id]), [["runtime-test","person-a"]]);
    assert.doesNotMatch(JSON.stringify(exactOwnBody), /biography|sources|parents/,
      "source handoff returns only consented publication fields");
    const exactSession = newSessionToken();
    await client.query(`INSERT INTO account_sessions(token_hash,user_id,expires_at)
      VALUES($1,'owner',$2)`, [sessionTokenHash(exactSession), Date.now() + 600_000]);
    let exactReached!: () => void, releaseExact!: () => void;
    const exactReady = new Promise<void>((resolve) => { exactReached = resolve; });
    const exactGate = new Promise<void>((resolve) => { releaseExact = resolve; });
    const exactEndpoint = discoveryMatchesHttp({ archive: app.archive, auth: detailAuth,
      publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeOwnPersonAccessLock: async () => { exactReached(); await exactGate; },
    });
    const exactServer = createServer((req, res) => {
      void exactEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => exactServer.listen(0, "127.0.0.1", resolve));
    const exactPort = (exactServer.address() as { port: number }).port;
    try {
      const pendingExact = fetch(`http://127.0.0.1:${exactPort}${exactOwnPath}`, {
        headers: { ...ownerHeaders, Cookie: `drevo_session=${exactSession}` },
      });
      await Promise.race([exactReady, pendingExact.then(() => { throw new Error("Source sent before barrier"); })]);
      await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [sessionTokenHash(exactSession)]);
      releaseExact();
      const denied = await pendingExact;
      assert.equal(denied.status, 403, "completed logout before final source read denies the card");
      assert.doesNotMatch(await denied.text(), /Иван|Тестов|birthYear/);
    } finally {
      releaseExact();
      await new Promise<void>((resolve) => exactServer.close(() => resolve()));
      await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [sessionTokenHash(exactSession)]);
    }
    const lockedSourceSession = newSessionToken();
    await client.query(`INSERT INTO account_sessions(token_hash,user_id,expires_at)
      VALUES($1,'owner',$2)`, [sessionTokenHash(lockedSourceSession), Date.now() + 600_000]);
    let sourceLocked!: () => void, releaseSource!: () => void;
    const sourceReady = new Promise<void>((resolve) => { sourceLocked = resolve; });
    const sourceGate = new Promise<void>((resolve) => { releaseSource = resolve; });
    const lockedSourceEndpoint = discoveryMatchesHttp({ archive: app.archive, auth: detailAuth,
      publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeOwnPersonResponse: async () => { sourceLocked(); await sourceGate; },
    });
    const lockedSourceServer = createServer((req, res) => {
      void lockedSourceEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => lockedSourceServer.listen(0, "127.0.0.1", resolve));
    const lockedSourcePort = (lockedSourceServer.address() as { port: number }).port;
    let sessionWithdrawal: Promise<unknown> | undefined;
    try {
      const lockedSourceHeaders = { ...ownerHeaders, Cookie: `drevo_session=${lockedSourceSession}` };
      const pendingSource = fetch(`http://127.0.0.1:${lockedSourcePort}${exactOwnPath}`,
        { headers: lockedSourceHeaders });
      await Promise.race([sourceReady, pendingSource.then(() => { throw new Error("Source sent before lock"); })]);
      sessionWithdrawal = client.query("DELETE FROM account_sessions WHERE token_hash=$1",
        [sessionTokenHash(lockedSourceSession)]);
      assert.equal(await Promise.race([sessionWithdrawal.then(() => "revoked"),
        new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 100))]), "waiting",
      "logout waits while the exact source response holds the session");
      releaseSource();
      assert.equal((await pendingSource).status, 200);
      await sessionWithdrawal;
      assert.equal((await fetch(`http://127.0.0.1:${lockedSourcePort}${exactOwnPath}`,
        { headers: lockedSourceHeaders })).status, 401);
    } finally {
      releaseSource();
      await sessionWithdrawal?.catch(() => {});
      await new Promise<void>((resolve) => lockedSourceServer.close(() => resolve()));
      await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [sessionTokenHash(lockedSourceSession)]);
    }
    assert.equal((await fetch(securedBase +
      "/api/discovery/matches/own-people?personId=other-person", { headers: ownerHeaders })).status, 404,
    "an exact lookup never crosses into another archive");
    await publishedPeopleStore(app.archive.db).unpublish("person-a");
    assert.equal((await fetch(securedBase + exactOwnPath, { headers: ownerHeaders })).status, 404);
    assert.equal((await fetch(securedBase + "/api/discovery/matches", {
      method: "POST", headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.248" }, body: proposedPair,
    })).status, 409, "withdrawing the selected source before submission denies the request");
    await publishedPeopleStore(app.archive.db).publish("person-a", "owner");
    console.log("runtime_discovery_source_handoff_ok");
    assert.equal((await fetch(securedBase + "/api/discovery/matches", {
      method: "POST", headers: ownerHeaders,
      body: JSON.stringify({ sourcePersonId: "person-a", targetArchiveId: "other-archive",
        targetPersonId: "person-a", reason: "x".repeat(501) }),
    })).status, 400);
    const otherArchivesOnly = await fetch(securedBase +
      "/api/discovery/people?q=Тестов&excludeArchiveId=runtime-test", { headers });
    assert.deepEqual((await otherArchivesOnly.json()).results.map((person: { archiveId: string }) =>
      person.archiveId), ["other-archive"],
    "candidate search must exclude this archive before paginating, not after the client receives a page");
    const exactLinkedTarget = await fetch(securedBase +
      "/api/discovery/people/other-archive/person-a", { headers });
    assert.equal(exactLinkedTarget.status, 200);
    const handedOffPerson = (await exactLinkedTarget.json()).person as { archiveId: string; id: string };
    assert.deepEqual([handedOffPerson.archiveId,handedOffPerson.id], ["other-archive", "person-a"],
    "the handoff resolves the exact published card rather than a namesake search result");
    await otherPublication.unpublish("person-a");
    assert.equal((await fetch(securedBase + "/api/discovery/matches", {
      method: "POST", headers: ownerHeaders, body: proposedPair,
    })).status, 409, "withdrawing the linked target before submission denies the request");
    assert.equal((await app.archive.db.prepare("", `SELECT count(*)::int AS count
      FROM discovery_match_requests WHERE left_archive_id='other-archive' AND left_person_id='person-a'
        AND right_archive_id='runtime-test' AND right_person_id='person-a'`).get())?.count, 0,
    "the stale handoff creates no match request");
    await otherPublication.publish("person-a", "owner");
    console.log("runtime_discovery_handoff_revocation_ok");
    const requestedMatch = await fetch(securedBase + "/api/discovery/matches", {
      method: "POST", headers: ownerHeaders,
      body: proposedPair,
    });
    assert.equal(requestedMatch.status, 200);
    const matchBody = await requestedMatch.json();
    assert.equal(matchBody.match.status, "pending");
    assert.equal(matchBody.match.reason, "Совпадают семейные записи");
    const matchDb = app.archive.db;
    const requestedAudit = await matchDb.prepare("", `SELECT requested_by,request_review_token,
      decision_review_token,responded_by FROM discovery_match_requests WHERE id=?`)
      .get(matchBody.match.id);
    assert.equal(requestedAudit?.requested_by, "owner");
    assert.equal(requestedAudit?.request_review_token, matchBody.match.reviewToken);
    assert.equal(requestedAudit?.decision_review_token, null);
    assert.equal(requestedAudit?.responded_by, null);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)")
        .get("unrelated-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_match_requests WHERE id=?`).get(matchBody.match.id))?.count, 0,
      "pending requests stay hidden outside the participating archives");
    }, true);
    assert.deepEqual((await (await fetch(securedBase + "/api/discovery/people/other-archive/person-a", {
      headers,
    })).json()).linkedCards, [], "a pending request must not appear on a published card");
    assert.equal([matchBody.match.left, matchBody.match.right]
      .find((person: { archiveId: string }) => person.archiveId === "other-archive")?.name,
      "Тестов Исправленный сосед");
    assert.doesNotMatch(JSON.stringify(matchBody), /biography|sources|parents/);
    const recipientReview = await fetch(otherBase + "/api/discovery/matches", {
      headers: archiveAdminHeaders,
    });
    assert.equal(recipientReview.status, 200);
    const reviewedPair = (await recipientReview.json()).matches.find((item: { id: string }) =>
      item.id === matchBody.match.id);
    assert.ok(reviewedPair?.reviewToken, "the recipient can review the current published pair");
    for (const card of [reviewedPair.left, reviewedPair.right]) {
      const current = await fetch(securedBase + `/api/discovery/people/${card.archiveId}/${card.id}`,
        { headers: { ...headers, "X-Real-IP": "203.0.113.249" } });
      assert.equal(current.status, 200);
      const publishedCard = (await current.json()).person;
      delete publishedCard.publicationVersion;
      assert.deepEqual(card, publishedCard,
        "pair review includes exactly the fields currently consented to on each public card");
    }
    assert.doesNotMatch(JSON.stringify(reviewedPair), /biography|sources|parents|media/,
      "the recipient's comparison cannot include graph or document fields");
    console.log("runtime_discovery_pair_review_projection_ok");
    assert.deepEqual((await (await fetch(otherBase + "/api/discovery/matches/own-people?q=Исправленный", {
      headers: archiveAdminHeaders,
    })).json()).people.map((person: { id: string }) => person.id), ["person-a"]);
    const duplicateFromOtherSide = await fetch(otherBase + "/api/discovery/matches", {
      method: "POST", headers: archiveAdminHeaders,
      body: JSON.stringify({ sourcePersonId: "person-a", targetArchiveId: "runtime-test", targetPersonId: "person-a" }),
    });
    assert.equal(duplicateFromOtherSide.status, 200);
    assert.equal((await duplicateFromOtherSide.json()).match.id, matchBody.match.id,
      "reversing the proposal must not create a second match");
    assert.equal((await matchDb.prepare("", `SELECT request_review_token FROM discovery_match_requests
      WHERE id=?`).get(matchBody.match.id))?.request_review_token, matchBody.match.reviewToken,
    "an idempotent reverse proposal preserves the original reviewed revision");
    const matchPath = `/api/discovery/matches/${matchBody.match.id}`;
    assert.equal((await fetch(securedBase + matchPath + "/card-share", {
      headers: ownerHeaders,
    })).status, 404, "a pending proposal never grants additional card access");
    const beforeReviewChange = await otherApp.archive.read();
    const changedBeforeReview = structuredClone(beforeReviewChange.family);
    changedBeforeReview.people[0].name = "Исправленный кандидат";
    await otherApp.archive.write(changedBeforeReview, beforeReviewChange.revision);
    assert.equal((await fetch(otherBase + matchPath, {
      method: "PATCH", headers: archiveAdminHeaders,
      body: JSON.stringify({ decision: "accept", reviewToken: matchBody.match.reviewToken,
        note: "Устаревшее пояснение" }),
    })).status, 409, "a changed published identity cannot be accepted using a stale review token");
    const freshReview = (await (await fetch(otherBase + "/api/discovery/matches", {
      headers: archiveAdminHeaders,
    })).json()).matches[0];
    assert.notEqual(freshReview.reviewToken, matchBody.match.reviewToken);
    assert.equal(freshReview.changedSinceRequest, true,
      "the responding owner sees that the published cards changed after proposal");
    assert.equal((await fetch(securedBase + matchPath, {
      method: "PATCH", headers: ownerHeaders,
      body: JSON.stringify({ decision: "accept", note: "Пояснение отправителя" }),
    })).status, 403, "an initiating archive cannot confirm its own request");
    const acceptedAudit = await acceptWithDecisionNote({ db: matchDb,
      matchId: matchBody.match.id, matchPath, reviewToken: freshReview.reviewToken,
      requestReviewToken: matchBody.match.reviewToken, otherBase, securedBase,
      recipientHeaders: archiveAdminHeaders, senderHeaders: ownerHeaders, publicHeaders: headers });
    const confirmationAcceptedAudit = acceptedAudit;
    const confirmationSourceArchive = app.archive;
    const confirmationOtherArchive = otherApp.archive;
    async function verifyConfirmationHistory() {
    const confirmationRow = await matchDb.prepare("", `SELECT review_token,
      left_publication_version,right_publication_version FROM discovery_match_confirmations
      WHERE match_id=?`).get(matchBody.match.id);
    assert.equal(confirmationRow?.review_token, freshReview.reviewToken);
    assert.ok(confirmationRow?.left_publication_version && confirmationRow?.right_publication_version);
    const confirmedFields = await matchDb.prepare("", `SELECT side,field_name,field_value
      FROM discovery_match_confirmation_fields WHERE match_id=? ORDER BY side,field_name`)
      .all(matchBody.match.id);
    const expectedConfirmedFields = (["left","right"] as const).flatMap((side) =>
      Object.keys(freshReview[side]).filter((field) => !["archiveId", "archiveRouteId", "id"].includes(field))
        .sort().map((field) => [side,field]));
    assert.deepEqual(confirmedFields.map((field) => [field.side,field.field_name]),
      expectedConfirmedFields,
      "confirmation stores only the fields explicitly published at acceptance");
    assert.equal((await matchDb.prepare("", `UPDATE discovery_match_confirmation_fields
      SET field_value='overwritten' WHERE match_id=?`).run(matchBody.match.id)).changes, 0,
    "a participant cannot overwrite the accepted facts through SQL");
    assert.equal((await matchDb.prepare("", `DELETE FROM discovery_match_confirmation_fields
      WHERE match_id=?`).run(matchBody.match.id)).changes, 0,
    "a participant cannot erase the accepted facts through SQL");
    await assert.rejects(matchDb.prepare("", `INSERT INTO discovery_match_confirmation_fields(
      match_id,side,field_name,field_value) VALUES(?,'left','deathPlace','late addition')`)
      .run(matchBody.match.id), (error: unknown) => (error as { code?: string }).code === "42501",
    "a later transaction cannot append facts to an accepted snapshot");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("unrelated-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS n
        FROM discovery_match_confirmations WHERE match_id=?`).get(matchBody.match.id))?.n, 0);
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS n
        FROM discovery_match_confirmation_fields WHERE match_id=?`).get(matchBody.match.id))?.n, 0);
    }, true);
    const confirmedList = await fetch(otherBase + "/api/discovery/matches", { headers: archiveAdminHeaders });
    assert.equal(confirmedList.status, 200);
    const confirmedMatch = (await confirmedList.json()).matches.find((item: { id: string }) =>
      item.id === matchBody.match.id);
    assert.equal(confirmedMatch.confirmationHistoryAvailable, true);
    assert.equal(confirmedMatch.changedSinceConfirmation, false);
    assert.equal(confirmedMatch.confirmation.requestedBy, "owner");
    assert.equal(confirmedMatch.confirmation.confirmedBy, "vk:42");
    assert.equal(confirmedMatch.confirmation.reviewToken, undefined,
      "a historical token that includes withdrawn fields is never delivered over HTTP");
    assert.equal(Date.parse(confirmedMatch.confirmation.confirmedAt),
      confirmationAcceptedAudit.responded_at instanceof Date ? confirmationAcceptedAudit.responded_at.getTime()
        : Date.parse(String(confirmationAcceptedAudit.responded_at)),
    "confirmation metadata identifies the actual accepted decision");
    assert.deepEqual(Object.keys(confirmedMatch.confirmation.left).sort(),
      Object.keys(freshReview.left).filter((field) => !["archiveId", "archiveRouteId", "id"].includes(field)).sort());
    assert.deepEqual(Object.keys(confirmedMatch.confirmation.right).sort(),
      Object.keys(freshReview.right).filter((field) => !["archiveId", "archiveRouteId", "id"].includes(field)).sort());
    const beforeConfirmedEdit = await confirmationOtherArchive.read();
    const editedConfirmedFamily = structuredClone(beforeConfirmedEdit.family);
    editedConfirmedFamily.people[0].name = "Исправление после подтверждения";
    const confirmedEdit = await confirmationOtherArchive.write(editedConfirmedFamily, beforeConfirmedEdit.revision);
    const afterConfirmedEdit = (await fetch(otherBase + "/api/discovery/matches", {
      headers: archiveAdminHeaders,
    }).then((response) => response.json())).matches.find((item: { id: string }) =>
      item.id === matchBody.match.id);
    assert.equal(afterConfirmedEdit.status, "linked", "an ordinary correction keeps the identity link");
    assert.equal(afterConfirmedEdit.changedSinceConfirmation, true);
    assert.deepEqual(afterConfirmedEdit.changedFieldsSinceConfirmation, [{ side: "left", field: "name" }]);
    assert.equal(afterConfirmedEdit.confirmation.left.name, confirmedMatch.confirmation.left.name,
      "the accepted fact remains immutable after a published correction");
    assert.equal(JSON.stringify(afterConfirmedEdit.changedFieldsSinceConfirmation).includes(
      String(confirmedMatch.confirmation.left.name)), false,
    "the diff contains field names, never historical values");
    assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS n FROM discovery_linked_pairs
      WHERE left_archive_id='other-archive' AND left_person_id='person-a'
        AND right_archive_id='runtime-test' AND right_person_id='person-a'`).get())?.n, 1);
    await confirmationOtherArchive.write(beforeConfirmedEdit.family, confirmedEdit.revision);
    let historyReached!: () => void, releaseHistory!: () => void;
    const historyReady = new Promise<void>((resolve) => { historyReached = resolve; });
    const historyGate = new Promise<void>((resolve) => { releaseHistory = resolve; });
    const historyEndpoint = discoveryMatchesHttp({ archive: confirmationSourceArchive, auth: detailAuth,
      publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeMatchListDelivery: async () => { historyReached(); await historyGate; },
    });
    const historyServer = createServer((req,res) => {
      void historyEndpoint(req,res,new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => res.destroy(error));
    });
    await new Promise<void>((resolve) => historyServer.listen(0,"127.0.0.1",resolve));
    const historyPort = (historyServer.address() as { port: number }).port;
    const pausedHistory = fetch(`http://127.0.0.1:${historyPort}/api/discovery/matches`, {
      headers: ownerHeaders,
    });
    let concurrentEdit: Promise<{ revision: number }> | undefined;
    try {
      await Promise.race([historyReady,
        pausedHistory.then(() => { throw new Error("history sent before the final delivery barrier"); }),
        new Promise<never>((_,reject) => setTimeout(() => reject(new Error("history barrier timed out")),30_000))]);
      const beforeConcurrentEdit = await confirmationOtherArchive.read();
      const concurrentFamily = structuredClone(beforeConcurrentEdit.family);
      concurrentFamily.people[0].name = "Правка во время выдачи истории";
      concurrentEdit = confirmationOtherArchive.write(concurrentFamily,beforeConcurrentEdit.revision);
      assert.equal(await Promise.race([concurrentEdit.then(() => "completed"),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"),300))]), "pending",
      "the edit waits while the confirmed facts and live projection are delivered");
      releaseHistory();
      const delivered = await pausedHistory;
      assert.equal(delivered.status, 200);
      const inFlight = (await delivered.json()).matches.find((item: { id: string }) =>
        item.id === matchBody.match.id);
      assert.equal(inFlight.changedSinceConfirmation, false);
      const edited = await concurrentEdit;
      const afterDelivery = (await fetch(otherBase + "/api/discovery/matches", {
        headers: archiveAdminHeaders,
      }).then((response) => response.json())).matches.find((item: { id: string }) =>
        item.id === matchBody.match.id);
      assert.deepEqual(afterDelivery.changedFieldsSinceConfirmation, [{ side: "left", field: "name" }]);
      await confirmationOtherArchive.write(beforeConcurrentEdit.family,edited.revision);
    } finally {
      releaseHistory();
      await pausedHistory.catch(() => {});
      await concurrentEdit?.catch(() => {});
      await new Promise<void>((resolve) => historyServer.close(() => resolve()));
    }
    const confirmationOriginalFields = await otherPublication.getFields("person-a");
    assert.ok(confirmationOriginalFields?.birthYear,
      "the selected target year can be withdrawn independently for the privacy regression");
    assert.equal((await fetch(otherBase + "/api/admin/published-people/person-a", {
      method: "PUT", headers: archiveAdminHeaders,
      body: JSON.stringify({ fields: { ...confirmationOriginalFields, birthYear: false } }),
    })).status, 200);
    const hiddenFieldList = await fetch(otherBase + "/api/discovery/matches", {
      headers: archiveAdminHeaders,
    });
    assert.equal(hiddenFieldList.status, 200);
    const hiddenFieldMatch = (await hiddenFieldList.json()).matches.find((item: { id: string }) =>
      item.id === matchBody.match.id);
    assert.equal(hiddenFieldMatch.status, "linked");
    assert.equal(hiddenFieldMatch.confirmation.left.birthYear, undefined,
      "HTTP history hides a formerly selected field after permission is withdrawn");
    assert.equal(Object.hasOwn(hiddenFieldMatch.confirmation.left, "birthYear"), false,
      "the hidden field is absent rather than replaced with a cached value");
    assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS n
      FROM discovery_match_confirmation_fields WHERE match_id=? AND side='left'
        AND field_name='birthYear'`).get(matchBody.match.id))?.n, 0,
    "field-level RLS also hides the withdrawn historical value from participant SQL");
    await verifyNoteHiddenAfterPublicationChange(matchDb,matchBody.match.id,
      otherBase,archiveAdminHeaders);
    assert.equal((await fetch(otherBase + "/api/admin/published-people/person-a", {
      method: "PUT", headers: archiveAdminHeaders,
      body: JSON.stringify({ fields: confirmationOriginalFields }),
    })).status, 200);
    await verifyNoteHiddenAfterPublicationChange(matchDb,matchBody.match.id,
      otherBase,archiveAdminHeaders);
    const assertHistoryAccessRevokedBeforeFinalLock = async (withdraw: (token: string) => Promise<void>) => {
      const token = newSessionToken();
      await matchDb.prepare("", `INSERT INTO account_sessions(token_hash,user_id,expires_at)
        VALUES(?,'owner',?)`).run(sessionTokenHash(token),Date.now() + 60_000);
      let reached!: () => void, release!: () => void;
      const ready = new Promise<void>((resolve) => { reached = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const endpoint = discoveryMatchesHttp({ archive: confirmationSourceArchive, auth: detailAuth,
        publicOrigin: process.env.PUBLIC_ORIGIN,
        beforeMatchListAccessLock: async () => { reached(); await gate; },
      });
      const server = createServer((req,res) => {
        void endpoint(req,res,new URL(req.url || "/",`http://${req.headers.host}`))
          .catch((error) => res.destroy(error));
      });
      await new Promise<void>((resolve) => server.listen(0,"127.0.0.1",resolve));
      const port = (server.address() as { port: number }).port;
      const request = fetch(`http://127.0.0.1:${port}/api/discovery/matches`, {
        headers: { ...ownerHeaders, Cookie: `drevo_session=${token}` },
      });
      try {
        await Promise.race([ready,
          request.then(() => { throw new Error("history sent before access barrier"); }),
          new Promise<never>((_,reject) => setTimeout(() => reject(new Error("history access barrier timed out")),30_000))]);
        await withdraw(token);
        release();
        const response = await request;
        assert.equal(response.status, 403);
        assert.equal((await response.text()).includes(String(confirmedMatch.confirmation.left.name)), false);
      } finally {
        release();
        await request.catch(() => {});
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await matchDb.prepare("", "DELETE FROM account_sessions WHERE token_hash=?")
          .run(sessionTokenHash(token));
      }
    };
    await assertHistoryAccessRevokedBeforeFinalLock(async (token) => {
      await matchDb.prepare("", "DELETE FROM account_sessions WHERE token_hash=?")
        .run(sessionTokenHash(token));
    });
    try {
      await assertHistoryAccessRevokedBeforeFinalLock(async () => {
        await matchDb.prepare("", `UPDATE archive_memberships SET approved=false
          WHERE archive_id='runtime-test' AND user_id='owner'`).run();
      });
    } finally {
      await matchDb.prepare("", `UPDATE archive_memberships SET approved=true
        WHERE archive_id='runtime-test' AND user_id='owner'`).run();
    }
    console.log("runtime_discovery_confirmation_snapshot_change_ok");
    }
    await verifyConfirmationHistory();
    const branchPath = matchPath + "/branch-share";
    const branchPersonPath = branchPath + "/people/branch-parent-b";
    const navigationHeaders = { ...ownerHeaders, "X-Real-IP": "198.51.100.214" };
    await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
    await client.query(`INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access)
      VALUES('other-archive','vk:42','admin',true,'all') ON CONFLICT (archive_id,user_id)
      DO UPDATE SET role='admin',approved=true,tree_access='all'`);
    await client.query(`INSERT INTO archive_owners(archive_id,user_id)
      VALUES('other-archive','vk:42') ON CONFLICT (archive_id) DO UPDATE SET user_id='vk:42'`);
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    await app.archive.db.prepare("", `UPDATE archive_memberships SET role='admin'
      WHERE archive_id='runtime-test' AND user_id='vk:42'`).run();
    const ownerPublication = publishedPeopleStore(app.archive.db);
    const publicationBeforeAdmin = await ownerPublication.getFields("person-a");
    assert.ok(publicationBeforeAdmin, "the owner has published the card before an invited admin tries to revoke it");
    const publicationPath = "/api/admin/published-people/person-a";
    assert.equal((await fetch(securedBase + publicationPath, {
      method: "DELETE", headers: archiveAdminHeaders,
    })).status, 403, "an invited admin cannot revoke the owner's selective publication");
    assert.equal((await fetch(securedBase + publicationPath, {
      method: "PUT", headers: archiveAdminHeaders,
      body: JSON.stringify({ fields: selectedDiscoveryFields }),
    })).status, 403, "an invited admin cannot change the owner's published fields");
    assert.equal((await fetch(securedBase + publicationPath, { headers: archiveAdminHeaders })).status,
      403, "an invited admin cannot inspect unpublished field choices");
    const publicationBatchPath = "/api/admin/published-people/batch";
    assert.equal((await fetch(securedBase + publicationBatchPath + "?id=person-a", {
      headers: archiveAdminHeaders,
    })).status, 403, "an invited admin cannot inspect the owner's publication batch");
    for (const action of ["publish", "unpublish"] as const) {
      assert.equal((await fetch(securedBase + publicationBatchPath + "/preview", {
        method: "POST", headers: archiveAdminHeaders,
        body: JSON.stringify({ action, personIds: ["person-a"], fields: selectedDiscoveryFields }),
      })).status, 403, "an invited admin cannot prepare a publication change");
      assert.equal((await fetch(securedBase + publicationBatchPath, {
        method: action === "publish" ? "POST" : "DELETE", headers: archiveAdminHeaders,
        body: JSON.stringify({ personIds: ["person-a"], fields: selectedDiscoveryFields,
          revision: (await app.archive.read()).revision, reviewToken: "0".repeat(64) }),
      })).status, 403, "an invited admin cannot apply a publication change");
    }
    assert.deepEqual(await ownerPublication.getFields("person-a"), publicationBeforeAdmin,
      "the owner's selective publication survives unauthorized admin requests");
    assert.equal((await fetch(securedBase + publicationPath, { headers: ownerHeaders })).status, 200,
      "the actual owner can still review the published card");
    assert.equal((await fetch(securedBase + "/api/discovery/matches", {
      headers: archiveAdminHeaders,
    })).status, 403, "an invited archive admin cannot read owners' match reasons");
    assert.equal((await fetch(securedBase + "/api/discovery/matches", {
      method: "POST", headers: archiveAdminHeaders, body: proposedPair,
    })).status, 403, "an invited archive admin cannot propose a link for the owner");
    assert.equal((await fetch(securedBase + matchPath, {
      method: "PATCH", headers: archiveAdminHeaders,
      body: JSON.stringify({ decision: "revoke" }),
    })).status, 403, "an invited archive admin cannot revoke the owner's link");
    for (const ignored of [true, false]) {
      assert.equal((await fetch(securedBase + "/api/discovery/matches/ignored", {
        method: "POST", headers: archiveAdminHeaders,
        body: JSON.stringify({ sourcePersonId: "person-a", targetArchiveId: "other-archive",
          targetPersonId: "person-a", ignored }),
      })).status, 403, "an invited archive admin cannot alter the owner's candidate filters");
      assert.equal((await fetch(securedBase + "/api/discovery/matches/ignored-archives", {
        method: "POST", headers: archiveAdminHeaders,
        body: JSON.stringify({ targetArchiveId: "other-archive", ignored }),
      })).status, 403, "an invited archive admin cannot alter the owner's archive filters");
    }
    assert.equal((await fetch(securedBase + branchPath, { headers: archiveAdminHeaders })).status,
      403, "an invited admin cannot grant or inspect the owner's branch");
    assert.equal((await fetch(securedBase + branchPath, {
      method: "PUT", headers: archiveAdminHeaders,
      body: JSON.stringify({ personIds: [], previewToken: "0".repeat(64) }),
    })).status, 403, "an invited admin cannot consent on the owner's behalf");
    await app.archive.db.prepare("", `UPDATE archive_memberships SET role='reader'
      WHERE archive_id='runtime-test' AND user_id='vk:42'`).run();
    assert.equal((await fetch(securedBase + branchPath, { headers: ownerHeaders })).status, 200);
    assert.equal((await fetch(otherBase + branchPath, { headers: ownerHeaders })).status, 403,
      "an invited admin of B cannot inspect its owner's branch");
    assert.equal((await fetch(securedBase + branchPath, { headers })).status, 403,
      "a reader cannot inspect branch grants even for a published linked card");
    assert.equal((await fetch(securedBase + branchPersonPath, { headers })).status, 403,
      "a reader cannot open a linked branch member by guessing the URL");
    assert.equal((await fetch(otherBase + branchPath, { headers })).status, 401,
      "a nonmember cannot inspect another archive's branch grant");
    for (const [runtime, visibleId, hiddenId, label] of [
      [app, "branch-parent-a", "branch-hidden-a", "Первый"],
      [otherApp, "branch-parent-b", "branch-hidden-b", "Второй"],
    ] as const) {
      const beforeBranch = await runtime.archive.read();
      const branchFamily = structuredClone(beforeBranch.family);
      if (runtime === otherApp) {
        branchFamily.people[0].occupation = "Местный исследователь";
        branchFamily.people[0].birthPlace = "Местный город";
      }
      branchFamily.people[0].parents = [visibleId, hiddenId];
      for (const [id, name] of [[visibleId, `${label} родитель`],
        [hiddenId, `${label} закрытый`]]) {
        branchFamily.people.push({ ...structuredClone(branchFamily.people[0]),
          id, name, birth: "1950", deceased: true, parents: [], spouses: [],
          biography: "Закрытая биография ветки", generation: 2 });
      }
      const grandparentId = `branch-grandparent-${runtime === app ? "a" : "b"}`;
      const hiddenGrandparentId = `branch-hidden-grandparent-${runtime === app ? "a" : "b"}`;
      branchFamily.people.find((person) => person.id === visibleId)!.parents = [grandparentId];
      branchFamily.people.find((person) => person.id === hiddenId)!.parents = [hiddenGrandparentId];
      for (const [id, name] of [[grandparentId, `${label} дедушка`],
        [hiddenGrandparentId, `${label} закрытый дедушка`]]) {
        branchFamily.people.push({ ...structuredClone(branchFamily.people[0]),
          id, name, birth: "1920", deceased: true, parents: [], spouses: [],
          biography: "Закрытая биография ветки", generation: 3 });
      }
      await runtime.archive.write(branchFamily, beforeBranch.revision);
      await publishedPeopleStore(runtime.archive.db).publish(visibleId, "owner");
      await publishedPeopleStore(runtime.archive.db).publish(grandparentId, "owner");
      await publishedPeopleStore(runtime.archive.db).publish(hiddenGrandparentId, "owner");
    }
    const beforeFullPreview = await app.archive.read();
    const fullPreviewFamily = structuredClone(beforeFullPreview.family);
    for (let index = 0; index < 49; index++) {
      const id = `branch-extra-child-${index}`;
      fullPreviewFamily.people.push({ ...structuredClone(fullPreviewFamily.people[0]), id,
        name: `Дополнительный ребёнок ${index}`, birth: "2010", deceased: true,
        parents: ["person-a"], spouses: [], generation: 2 });
    }
    await app.archive.write(fullPreviewFamily, beforeFullPreview.revision);
    for (let index = 0; index < 49; index++)
      await publishedPeopleStore(app.archive.db).publish(`branch-extra-child-${index}`, "owner");
    const fullPreview = await fetch(securedBase + branchPath, {
      headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.230" },
    }).then((response) => response.json());
    assert.equal(fullPreview.available.length, 50);
    assert.equal(fullPreview.truncated, true,
      "a published ancestor beyond fifty direct members is reported as truncated");
    await app.archive.write(beforeFullPreview.family, (await app.archive.read()).revision);
    const firstBranch = await fetch(securedBase + branchPath, { headers: ownerHeaders })
      .then((response) => response.json());
    const secondBranch = await fetch(otherBase + branchPath, { headers: archiveAdminHeaders })
      .then((response) => response.json());
    assert.deepEqual(firstBranch.available.map((person: { id: string }) => person.id),
      ["branch-grandparent-a", "branch-parent-a"]);
    assert.deepEqual(secondBranch.available.map((person: { id: string }) => person.id),
      ["branch-grandparent-b", "branch-parent-b"]);
    assert.deepEqual(firstBranch.available[0].viaIds, ["branch-parent-a"]);
    assert.equal(firstBranch.recipientArchiveId, "other-archive");
    assert.equal(secondBranch.recipientArchiveId, "runtime-test");
    assert.equal(firstBranch.ownExpiresAt, null);
    assert.doesNotMatch(JSON.stringify(firstBranch), /branch-hidden-a|branch-hidden-grandparent-a|Закрытая биография ветки/);
    assert.equal((await fetch(securedBase + branchPath, {
      method: "PUT", headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.231" },
      body: JSON.stringify({ personIds: ["branch-grandparent-a"], previewToken: firstBranch.previewToken,
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 409, "a second-generation person requires the explicitly selected published intermediary");
    assert.equal((await fetch(securedBase + branchPersonPath, { headers: navigationHeaders })).status,
      404, "a confirmed match without mutual branch grants cannot open a member URL");
    assert.equal((await fetch(securedBase + branchPath, {
      method: "PUT", headers: ownerHeaders,
      body: JSON.stringify({ personIds: ["branch-hidden-a"], previewToken: firstBranch.previewToken,
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 409, "an unpublished relative cannot be selected by guessing an ID");
    assert.equal((await fetch(securedBase + branchPath, {
      method: "PUT", headers: ownerHeaders,
      body: JSON.stringify({ personIds: ["branch-parent-a"], previewToken: "0".repeat(64),
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 409, "a stale preview cannot authorize a branch");
    assert.equal((await fetch(securedBase + branchPath, {
      method: "PUT", headers: ownerHeaders,
      body: JSON.stringify({ personIds: ["branch-parent-a"], previewToken: firstBranch.previewToken,
        recipientArchiveId: "third-archive", durationDays: 7 }),
    })).status, 409, "the grant cannot address an archive outside the confirmed pair");
    assert.equal((await fetch(securedBase + branchPath, {
      method: "PUT", headers: ownerHeaders,
      body: JSON.stringify({ personIds: ["branch-parent-a"], previewToken: firstBranch.previewToken,
        recipientArchiveId: "other-archive", durationDays: 365 }),
    })).status, 400, "a new grant must have one of the bounded durations");
    assert.equal((await fetch(securedBase + branchPath, {
      method: "PUT", headers: ownerHeaders,
      body: JSON.stringify({ personIds: ["branch-parent-a", "branch-grandparent-a"], previewToken: firstBranch.previewToken,
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 200);
    assert.deepEqual((await fetch(otherBase + branchPath, { headers: archiveAdminHeaders })
      .then((response) => response.json())).incoming, [],
    "one archive's grant alone does not expose its branch");
    assert.equal((await fetch(securedBase + branchPersonPath, { headers: navigationHeaders })).status,
      404, "one unilateral grant cannot open the other archive's member card");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("runtime-test");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_branch_members WHERE grantor_archive_id='other-archive'`).get())?.count,
        0, "A's own consent cannot read B's branch before B also consents");
    }, true);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_branch_members WHERE grantor_archive_id='runtime-test'`).get())?.count,
        0, "RLS hides the other side's selected relatives until B also consents");
    }, true);
    assert.equal((await fetch(otherBase + branchPath, {
      method: "PUT", headers: archiveAdminHeaders,
      body: JSON.stringify({ personIds: ["branch-parent-b"], previewToken: secondBranch.previewToken,
        recipientArchiveId: "runtime-test", durationDays: 1 }),
    })).status, 200);
    const bilateralBranch = await fetch(securedBase + branchPath, { headers: ownerHeaders })
      .then((response) => response.json());
    assert.deepEqual(bilateralBranch.incoming.map((person: { id: string }) => person.id), ["branch-parent-b"]);
    const secondGeneration = await fetch(otherBase + branchPath, {
      headers: { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.232" },
    })
      .then((response) => response.json());
    assert.deepEqual(secondGeneration.incoming.map((person: { id: string }) => person.id),
      ["branch-grandparent-a", "branch-parent-a"]);
    assert.equal(secondGeneration.incoming[0].relation, "grandparent");
    assert.equal(secondGeneration.incoming[0].viaId, "branch-parent-a");
    await verifyDiscoveryBranchDepth({ archive: app.archive, auth: discoveryAuth,
      sourceBase: securedBase, recipientBase: otherBase, ownerHeaders,
      recipientHeaders: archiveAdminHeaders, branchPath,
      publicOrigin: process.env.PUBLIC_ORIGIN });
    const branchLogoutToken = newSessionToken();
    const branchLogoutHash = sessionTokenHash(branchLogoutToken);
    await client.query("INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'owner',$2)",
      [branchLogoutHash, Date.now() + 60_000]);
    let branchLogoutReached!: () => void, releaseBranchLogout!: () => void;
    const branchLogoutReady = new Promise<void>((resolve) => { branchLogoutReached = resolve; });
    const branchLogoutGate = new Promise<void>((resolve) => { releaseBranchLogout = resolve; });
    const branchLogoutEndpoint = discoveryBranchShareHttp({ archive: app.archive,
      auth: discoveryAuth, publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeReadAccessLock: async () => { branchLogoutReached(); await branchLogoutGate; },
    });
    const branchLogoutServer = createServer((req, res) => {
      void branchLogoutEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => branchLogoutServer.listen(0, "127.0.0.1", resolve));
    const branchLogoutPort = (branchLogoutServer.address() as { port: number }).port;
    const branchAfterLogout = fetch(`http://127.0.0.1:${branchLogoutPort}${branchPath}`,
      { headers: { ...ownerHeaders, Cookie: `drevo_session=${branchLogoutToken}`,
        "X-Real-IP": "198.51.100.163" } });
    try {
      await Promise.race([branchLogoutReady,
        branchAfterLogout.then(() => { throw new Error("Branch list sent before logout barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Branch list did not reach logout barrier")), 30_000)),
      ]);
      await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [branchLogoutHash]);
      releaseBranchLogout();
      const response = await branchAfterLogout;
      const body = await response.text();
      assert.equal(response.status, 404, "completed logout closes the linked branch list");
      assert.equal(/branch-parent-b|branch-grandparent-a/.test(body), false);
    } finally {
      releaseBranchLogout();
      await branchAfterLogout.catch(() => {});
      await new Promise<void>((resolve) => branchLogoutServer.close(() => resolve()));
    }
    let branchApprovalReached!: () => void, releaseBranchApproval!: () => void;
    const branchApprovalReady = new Promise<void>((resolve) => { branchApprovalReached = resolve; });
    const branchApprovalGate = new Promise<void>((resolve) => { releaseBranchApproval = resolve; });
    const branchApprovalEndpoint = discoveryBranchShareHttp({ archive: app.archive,
      auth: discoveryAuth, publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeReadAccessLock: async () => { branchApprovalReached(); await branchApprovalGate; },
    });
    const branchApprovalServer = createServer((req, res) => {
      void branchApprovalEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => branchApprovalServer.listen(0, "127.0.0.1", resolve));
    const branchApprovalPort = (branchApprovalServer.address() as { port: number }).port;
    const branchAfterDowngrade = fetch(`http://127.0.0.1:${branchApprovalPort}${branchPath}`,
      { headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.165" } });
    try {
      await Promise.race([branchApprovalReady,
        branchAfterDowngrade.then(() => { throw new Error("Branch list sent before approval barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Branch list did not reach approval barrier")), 30_000)),
      ]);
      await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
      assert.equal((await client.query(`UPDATE archive_memberships SET approved=false
        WHERE archive_id='runtime-test' AND user_id='owner'`)).rowCount, 1);
      releaseBranchApproval();
      const response = await branchAfterDowngrade;
      const body = await response.text();
      assert.equal(response.status, 404, "completed approval revoke closes the linked branch list");
      assert.equal(/branch-parent-b|branch-grandparent-a/.test(body), false);
    } finally {
      releaseBranchApproval();
      await branchAfterDowngrade.catch(() => {});
      await client.query(`UPDATE archive_memberships SET approved=true
        WHERE archive_id='runtime-test' AND user_id='owner'`);
      await new Promise<void>((resolve) => branchApprovalServer.close(() => resolve()));
    }
    let branchDeliveryReached!: () => void, releaseBranchDelivery!: () => void;
    const branchDeliveryReady = new Promise<void>((resolve) => { branchDeliveryReached = resolve; });
    const branchDeliveryGate = new Promise<void>((resolve) => { releaseBranchDelivery = resolve; });
    const branchDeliveryEndpoint = discoveryBranchShareHttp({ archive: app.archive,
      auth: discoveryAuth, publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeListDelivery: async () => { branchDeliveryReached(); await branchDeliveryGate; },
    });
    const branchDeliveryServer = createServer((req, res) => {
      void branchDeliveryEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => branchDeliveryServer.listen(0, "127.0.0.1", resolve));
    const branchDeliveryPort = (branchDeliveryServer.address() as { port: number }).port;
    const branchBeforeDowngrade = fetch(`http://127.0.0.1:${branchDeliveryPort}${branchPath}`,
      { headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.166" } });
    let revokeBranchApproval: Promise<pg.QueryResult> | undefined;
    try {
      await Promise.race([branchDeliveryReady,
        branchBeforeDowngrade.then(() => { throw new Error("Branch list sent before delivery barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Branch list did not reach delivery barrier")), 30_000)),
      ]);
      revokeBranchApproval = client.query(`UPDATE archive_memberships SET approved=false
        WHERE archive_id='runtime-test' AND user_id='owner'`);
      assert.equal(await Promise.race([
        revokeBranchApproval.then(() => "completed"),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]), "pending", "approval revocation waits for linked fields to finish delivery");
      releaseBranchDelivery();
      const response = await branchBeforeDowngrade;
      assert.equal(response.status, 200);
      assert.ok((await response.json()).incoming.length > 0);
      assert.equal((await revokeBranchApproval).rowCount, 1);
      const denied = await fetch(securedBase + branchPath,
        { headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.167" } });
      assert.equal(denied.status, 403, "the next GET sees completed approval revocation");
    } finally {
      releaseBranchDelivery();
      await branchBeforeDowngrade.catch(() => {});
      await revokeBranchApproval?.catch(() => {});
      await client.query(`UPDATE archive_memberships SET approved=true
        WHERE archive_id='runtime-test' AND user_id='owner'`);
      await new Promise<void>((resolve) => branchDeliveryServer.close(() => resolve()));
    }
    console.log("runtime_discovery_branch_owner_read_revocation_ok");
    const ancestorCard = await fetch(otherBase + branchPath + "/people/branch-grandparent-a", {
      headers: { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.233" },
    });
    assert.equal(ancestorCard.status, 200, "the explicitly selected ancestor can open through its scoped URL");
    assert.deepEqual((await ancestorCard.json()).person.viaId, "branch-parent-a");
    assert.ok(bilateralBranch.ownExpiresAt,
      "new branch consent has a finite owner-visible expiry");
    const branchLifetimes = await matchDb.prepare("", `SELECT grantor_archive_id,
      extract(epoch FROM expires_at-now())/86400 AS days_left
      FROM discovery_branch_grants WHERE left_person_id='person-a'
        AND right_person_id='person-a'`).all();
    assert.ok(branchLifetimes.some((row) => row.grantor_archive_id === "runtime-test" &&
      Number(row.days_left) > 6.99 && Number(row.days_left) <= 7));
    assert.ok(branchLifetimes.some((row) => row.grantor_archive_id === "other-archive" &&
      Number(row.days_left) > 0.99 && Number(row.days_left) <= 1));
    assert.doesNotMatch(JSON.stringify(bilateralBranch), /branch-hidden-b|Закрытая биография ветки|sources|photo/);
    const selectedBranchResponse = await fetch(securedBase + branchPersonPath, { headers: navigationHeaders });
    assert.equal(selectedBranchResponse.status, 200);
    assert.match(selectedBranchResponse.headers.get("cache-control") || "", /no-store/);
    const selectedBranchPerson = (await selectedBranchResponse.json()).person;
    assert.deepEqual({ archiveId: selectedBranchPerson.archiveId, id: selectedBranchPerson.id,
      relation: selectedBranchPerson.relation },
    { archiveId: "other-archive", id: "branch-parent-b", relation: "parent" });
    assert.ok(Object.keys(selectedBranchPerson).every((key) =>
      ["archiveId", "id", "relation", "name", "birthYear", "deathYear", "birthPlace", "deathPlace"]
        .includes(key)), "member navigation exposes only the selected scalar projection");
    assert.doesNotMatch(JSON.stringify(selectedBranchPerson), /branch-hidden-b|Закрытая биография ветки|sources|photo/);
    const branchRevokeWaiting = async () => {
      for (let attempt = 0; attempt < 60; attempt++) {
        const waiting = await client.query(`SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND pid<>pg_backend_pid()
            AND wait_event_type='Lock' AND query LIKE '%discovery_match_requests m%'
            AND query LIKE '%FOR UPDATE OF m%'`);
        if (waiting.rowCount) return true;
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      return false;
    };
    let memberReached!: () => void, releaseMember!: () => void;
    const memberReady = new Promise<void>((resolve) => { memberReached = resolve; });
    const memberGate = new Promise<void>((resolve) => { releaseMember = resolve; });
    const memberEndpoint = discoveryBranchShareHttp({ archive: app.archive,
      auth: discoveryAuth, publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeMemberDelivery: async () => { memberReached(); await memberGate; },
    });
    const memberServer = createServer((req, res) => {
      void memberEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => memberServer.listen(0, "127.0.0.1", resolve));
    const memberPort = (memberServer.address() as { port: number }).port;
    const pausedMember = fetch(`http://127.0.0.1:${memberPort}${branchPersonPath}`,
      { headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.248" } });
    let revokeSourceBranch: Promise<Response> | undefined;
    try {
      await Promise.race([memberReady,
        pausedMember.then(() => { throw new Error("Branch member sent before delivery barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Branch member did not reach delivery barrier")), 30_000)),
      ]);
      revokeSourceBranch = fetch(otherBase + branchPath, { method: "DELETE",
        headers: { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.249" } });
      assert.equal(await branchRevokeWaiting(), true,
        "source branch revocation reaches the pair lock before member delivery");
      const earlyRevoke = await Promise.race([
        revokeSourceBranch.then((response) => `completed ${response.status}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]);
      assert.equal(earlyRevoke, "pending",
        "revoking source branch consent waits until the selected member finishes delivery");
      releaseMember();
      const deliveredMember = await pausedMember;
      assert.equal(deliveredMember.status, 200);
      assert.equal((await deliveredMember.json()).person.id, "branch-parent-b");
      assert.equal((await revokeSourceBranch).status, 200);
    } finally {
      releaseMember();
      await pausedMember.catch(() => {});
      await revokeSourceBranch?.catch(() => {});
      await new Promise<void>((resolve) => memberServer.close(() => resolve()));
    }
    assert.equal((await fetch(securedBase + branchPersonPath, {
      headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.250" },
    })).status, 404, "the direct member URL closes after source consent is revoked");
    assert.equal((await fetch(otherBase + branchPath, { method: "PUT",
      headers: { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.251" },
      body: JSON.stringify({ personIds: ["branch-parent-b"],
        previewToken: secondBranch.previewToken,
        recipientArchiveId: "runtime-test", durationDays: 1 }),
    })).status, 200);
    console.log("runtime_discovery_branch_member_revocation_ok");
    let listReached!: () => void, releaseList!: () => void;
    const listReady = new Promise<void>((resolve) => { listReached = resolve; });
    const listGate = new Promise<void>((resolve) => { releaseList = resolve; });
    const listEndpoint = discoveryBranchShareHttp({ archive: app.archive,
      auth: discoveryAuth, publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeListDelivery: async () => { listReached(); await listGate; },
    });
    const listServer = createServer((req, res) => {
      void listEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => listServer.listen(0, "127.0.0.1", resolve));
    const listPort = (listServer.address() as { port: number }).port;
    const pausedList = fetch(`http://127.0.0.1:${listPort}${branchPath}`,
      { headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.252" } });
    let revokeListedBranch: Promise<Response> | undefined;
    try {
      await Promise.race([listReady,
        pausedList.then(() => { throw new Error("Branch list sent before delivery barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Branch list did not reach delivery barrier")), 30_000)),
      ]);
      revokeListedBranch = fetch(otherBase + branchPath, { method: "DELETE",
        headers: { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.253" } });
      assert.equal(await branchRevokeWaiting(), true,
        "source branch revocation reaches the pair lock before list delivery");
      const earlyRevoke = await Promise.race([
        revokeListedBranch.then((response) => `completed ${response.status}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]);
      assert.equal(earlyRevoke, "pending",
        "revoking source branch consent waits for a list containing its members");
      releaseList();
      const deliveredList = await pausedList;
      assert.equal(deliveredList.status, 200);
      assert.deepEqual((await deliveredList.json()).incoming.map((item: { id: string }) => item.id),
        ["branch-parent-b"]);
      assert.equal((await revokeListedBranch).status, 200);
    } finally {
      releaseList();
      await pausedList.catch(() => {});
      await revokeListedBranch?.catch(() => {});
      await new Promise<void>((resolve) => listServer.close(() => resolve()));
    }
    assert.deepEqual((await fetch(securedBase + branchPath, {
      headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.254" },
    }).then((response) => response.json())).incoming, [],
    "a fresh branch list excludes members after source revocation");
    assert.equal((await fetch(otherBase + branchPath, { method: "PUT",
      headers: { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.255" },
      body: JSON.stringify({ personIds: ["branch-parent-b"],
        previewToken: secondBranch.previewToken,
        recipientArchiveId: "runtime-test", durationDays: 1 }),
    })).status, 200);
    console.log("runtime_discovery_branch_list_revocation_ok");
    let abortMemberReached!: () => void, releaseAbortedMember!: () => void;
    const abortMemberReady = new Promise<void>((resolve) => { abortMemberReached = resolve; });
    const abortMemberGate = new Promise<void>((resolve) => { releaseAbortedMember = resolve; });
    const abortMemberEndpoint = discoveryBranchShareHttp({ archive: app.archive,
      auth: discoveryAuth, publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeMemberDelivery: async () => { abortMemberReached(); await abortMemberGate; },
    });
    const abortMemberServer = createServer((req, res) => {
      void abortMemberEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => abortMemberServer.listen(0, "127.0.0.1", resolve));
    const abortMemberPort = (abortMemberServer.address() as { port: number }).port;
    const branchAbortController = new AbortController();
    const abandonedMember = fetch(`http://127.0.0.1:${abortMemberPort}${branchPersonPath}`,
      { headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.1" },
        signal: branchAbortController.signal });
    const branchAbandonedOutcome = abandonedMember.then(() => "sent", () => "aborted");
    let revokeAfterAbort: Promise<Response> | undefined;
    try {
      await Promise.race([abortMemberReady,
        abandonedMember.then(() => { throw new Error("Branch member sent before abort barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Branch member did not reach abort barrier")), 30_000)),
      ]);
      revokeAfterAbort = fetch(otherBase + branchPath, { method: "DELETE",
        headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.2" } });
      assert.equal(await branchRevokeWaiting(), true,
        "source revocation reaches the pair lock while the member client is connected");
      branchAbortController.abort();
      releaseAbortedMember();
      assert.equal(await branchAbandonedOutcome, "aborted");
      assert.equal((await Promise.race([revokeAfterAbort,
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Disconnect did not release branch locks")), 3_000)),
      ])).status, 200);
    } finally {
      branchAbortController.abort();
      releaseAbortedMember();
      await branchAbandonedOutcome;
      await revokeAfterAbort?.catch(() => {});
      await new Promise<void>((resolve) => abortMemberServer.close(() => resolve()));
    }
    assert.equal((await fetch(securedBase + branchPersonPath, {
      headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.3" },
    })).status, 404);
    assert.equal((await fetch(otherBase + branchPath, { method: "PUT",
      headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.4" },
      body: JSON.stringify({ personIds: ["branch-parent-b"],
        previewToken: secondBranch.previewToken,
        recipientArchiveId: "runtime-test", durationDays: 1 }),
    })).status, 200);
    console.log("runtime_discovery_branch_abort_ok");
    const beforeStaleListExpansion = await fetch(otherBase + branchPath, {
      headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.5" },
    });
    assert.equal(beforeStaleListExpansion.status, 200);
    const parentOnlyPreview = await beforeStaleListExpansion.json();
    assert.deepEqual(parentOnlyPreview.outgoingIds, ["branch-parent-b"]);
    let staleListReached!: () => void, releaseStaleList!: () => void;
    const staleListReady = new Promise<void>((resolve) => { staleListReached = resolve; });
    const staleListGate = new Promise<void>((resolve) => { releaseStaleList = resolve; });
    const staleListEndpoint = discoveryBranchShareHttp({ archive: app.archive,
      auth: discoveryAuth, publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeListPublicationLock: async () => { staleListReached(); await staleListGate; },
    });
    const staleListServer = createServer((req, res) => {
      void staleListEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => staleListServer.listen(0, "127.0.0.1", resolve));
    const staleListPort = (staleListServer.address() as { port: number }).port;
    const staleList = fetch(`http://127.0.0.1:${staleListPort}${branchPath}`,
      { headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.5" } });
    try {
      await Promise.race([staleListReady,
        staleList.then(() => { throw new Error("Branch list sent before publication barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Branch list did not reach publication barrier")), 30_000)),
      ]);
      assert.equal((await fetch(otherBase + branchPath, { method: "PUT",
        headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.6" },
        body: JSON.stringify({ personIds: ["branch-parent-b", "branch-grandparent-b"],
          previewToken: parentOnlyPreview.previewToken,
          recipientArchiveId: "runtime-test", durationDays: 1 }),
      })).status, 200);
      releaseStaleList();
      const staleResponse = await staleList;
      assert.equal(staleResponse.status, 409);
      assert.deepEqual(await staleResponse.json(), { error: "Ветка изменилась. Повторите запрос" },
        "a newly selected source member cannot appear without a held publication lock");
    } finally {
      releaseStaleList();
      await staleList.catch(() => {});
      await new Promise<void>((resolve) => staleListServer.close(() => resolve()));
    }
    // The staged selection is part of the v2 preview fingerprint. Reverting
    // from two selected people requires a new preview of that committed state.
    const afterStaleListSelection = await fetch(otherBase + branchPath, {
      headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.7" },
    });
    assert.equal(afterStaleListSelection.status, 200);
    const currentBranchPreview = await afterStaleListSelection.json();
    assert.deepEqual(currentBranchPreview.outgoingIds,
      ["branch-grandparent-b", "branch-parent-b"]);
    assert.equal((await fetch(otherBase + branchPath, { method: "PUT",
      headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.7" },
      body: JSON.stringify({ personIds: ["branch-parent-b"],
        previewToken: currentBranchPreview.previewToken,
        recipientArchiveId: "runtime-test", durationDays: 1 }),
    })).status, 200);
    console.log("runtime_discovery_branch_list_stale_ok");
    assert.equal((await fetch(securedBase + branchPath + "/people/branch-hidden-b", {
      headers: navigationHeaders,
    })).status, 404, "a private adjacent person is indistinguishable from an unavailable member");
    assert.equal((await fetch(securedBase + branchPath + "/people/%ZZ", {
      headers: navigationHeaders,
    })).status, 404, "a malformed encoded ID exposes no branch detail");
    assert.equal((await fetch(securedBase + branchPath + "/people/branch-parent-a", {
      headers: navigationHeaders,
    })).status, 404, "the route cannot open the requester's own member as a foreign card");
    assert.equal((await fetch(securedBase + branchPersonPath, {
      method: "POST", headers: navigationHeaders,
    })).status, 405, "the linked member route is read-only");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("runtime-test");
      assert.equal((await matchDb.prepare("", `SELECT granted_by FROM discovery_branch_grants
        WHERE grantor_archive_id='other-archive' AND left_person_id='person-a'
          AND right_person_id='person-a'`).get())?.granted_by, "vk:42",
      "the recipient may inspect a still-active addressed branch grant");
    }, true);
    const expiryAHeaders = { ...ownerHeaders, "X-Real-IP": "198.51.100.216" };
    const expiryBHeaders = { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.217" };
    assert.equal((await otherApp.archive.db.prepare("", `UPDATE discovery_branch_grants
      SET expires_at=now()-interval '1 second' WHERE grantor_archive_id='other-archive'
        AND left_person_id='person-a' AND right_person_id='person-a'`).run()).changes, 1);
    const expiredB = await fetch(securedBase + branchPath, { headers: expiryAHeaders })
      .then((response) => response.json());
    assert.equal(expiredB.ownReady, true);
    assert.equal(expiredB.otherReady, false);
    assert.deepEqual(expiredB.incoming, [], "B's expired consent closes A's branch view");
    assert.equal((await fetch(securedBase + branchPersonPath, { headers: expiryAHeaders })).status,
      404, "an expired source grant closes the direct member URL");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("runtime-test");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_branch_grants WHERE grantor_archive_id='other-archive'
          AND left_person_id='person-a' AND right_person_id='person-a'`).get())?.count,
        0, "RLS hides the expired grant's author and timestamps from its recipient");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_branch_members WHERE grantor_archive_id='other-archive'`).get())?.count,
        0, "RLS closes source members when their grant expires");
    }, true);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_branch_grants WHERE grantor_archive_id='other-archive'
          AND left_person_id='person-a' AND right_person_id='person-a'`).get())?.count,
        1, "the grantor keeps its expired row to manage or renew consent");
    }, true);
    const expiredBPreview = await fetch(otherBase + branchPath, { headers: expiryBHeaders })
      .then((response) => response.json());
    assert.equal(expiredBPreview.ownReady, false);
    assert.equal((await fetch(otherBase + branchPath, {
      method: "PUT", headers: expiryBHeaders,
      body: JSON.stringify({ personIds: ["branch-parent-b"],
        previewToken: expiredBPreview.previewToken,
        recipientArchiveId: "runtime-test", durationDays: 30 }),
    })).status, 200, "B can renew only through a fresh explicit PUT");
    assert.deepEqual((await fetch(securedBase + branchPath, { headers: expiryAHeaders })
      .then((response) => response.json())).incoming.map((person: { id: string }) => person.id),
      ["branch-parent-b"]);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("runtime-test");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_branch_grants WHERE grantor_archive_id='other-archive'
          AND left_person_id='person-a' AND right_person_id='person-a'`).get())?.count,
        1, "explicit renewal makes only the current grant visible again");
    }, true);
    assert.equal((await app.archive.db.prepare("", `UPDATE discovery_branch_grants
      SET expires_at=now()-interval '1 second' WHERE grantor_archive_id='runtime-test'
        AND left_person_id='person-a' AND right_person_id='person-a'`).run()).changes, 1);
    const expiredA = await fetch(otherBase + branchPath, { headers: expiryBHeaders })
      .then((response) => response.json());
    assert.equal(expiredA.otherReady, false);
    assert.deepEqual(expiredA.incoming, [], "A's expired consent also closes B's branch view");
    assert.equal((await fetch(otherBase + branchPath + "/people/branch-parent-a", {
      headers: expiryBHeaders,
    })).status, 404);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_branch_grants WHERE grantor_archive_id='runtime-test'
          AND left_person_id='person-a' AND right_person_id='person-a'`).get())?.count,
        0, "the reverse recipient cannot inspect an expired source grant");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_branch_members WHERE grantor_archive_id='runtime-test'`).get())?.count,
        0, "RLS closes recipient members when its own grant expires");
    }, true);
    const expiredAPreview = await fetch(securedBase + branchPath, { headers: expiryAHeaders })
      .then((response) => response.json());
    assert.equal((await fetch(securedBase + branchPath, {
      method: "PUT", headers: expiryAHeaders,
      body: JSON.stringify({ personIds: ["branch-parent-a"],
        previewToken: expiredAPreview.previewToken,
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 200);
    assert.deepEqual((await fetch(otherBase + branchPath, { headers: expiryBHeaders })
      .then((response) => response.json())).incoming.map((person: { id: string }) => person.id),
      ["branch-parent-a"], "renewing both consents reopens only the selected member");
    await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
    await client.query(`INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access)
      VALUES('other-archive','other-only','admin',true,'all')`);
    const transferCardPath = matchPath + "/card-share";
    const grantBirth = async (base: string, grantHeaders: Record<string,string>) => {
      const previewResponse = await fetch(base + transferCardPath, { headers: grantHeaders });
      assert.equal(previewResponse.status, 200, "the current owner can preview a scalar grant");
      const preview = await previewResponse.json();
      assert.equal((await fetch(base + transferCardPath, {
        method: "PUT", headers: { ...grantHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ fields: ["birth"], previewToken: preview.previewToken,
          recipientArchiveId: preview.recipientArchiveId, durationDays: 7 }),
      })).status, 200);
    };
    await grantBirth(securedBase, ownerHeaders);
    await grantBirth(otherBase, archiveAdminHeaders);
    assert.equal((await otherApp.archive.db.prepare("", `UPDATE discovery_linked_card_grants
      SET expires_at=now()-interval '1 second' WHERE grantor_archive_id='other-archive'
        AND left_person_id='person-a' AND right_person_id='person-a'`).run()).changes, 1);
    const recipientAfterReverseExpiry = await fetch(securedBase + transferCardPath, {
      headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.221" },
    }).then((response) => response.json());
    assert.equal(recipientAfterReverseExpiry.incoming, null,
      "expiry also closes a B-to-A scalar snapshot");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("runtime-test");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_linked_card_grants WHERE grantor_archive_id='other-archive'
          AND left_person_id='person-a'`).get())?.count, 0,
      "RLS denies reverse-direction expired snapshots");
    }, true);
    await grantBirth(otherBase, { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.222" });
    assert.equal((await client.query(`SELECT count(*)::int AS count
      FROM discovery_linked_card_grants WHERE left_person_id='person-a'`)).rows[0].count,
    2, "both owners can grant a private scalar snapshot for the confirmed pair");
    await client.query(`DROP TRIGGER revoke_discovery_card_grants_after_owner_transfer
      ON archive_owners`);
    await client.query(readFileSync(new URL("../../ops/postgres/061_discovery_copied_fields.sql", import.meta.url), "utf8"));
    assert.equal((await client.query(`SELECT count(*)::int AS count
      FROM discovery_linked_card_grants WHERE left_person_id='person-a'`)).rows[0].count,
    0, "installing 061 clears old scalar grants whose two-owner consent cannot be proven");
    await grantBirth(securedBase, ownerHeaders);
    await grantBirth(otherBase, archiveAdminHeaders);
    await client.query(readFileSync(new URL("../../ops/postgres/061_discovery_copied_fields.sql", import.meta.url), "utf8"));
    assert.equal((await client.query(`SELECT count(*)::int AS count
      FROM discovery_linked_card_grants WHERE left_person_id='person-a'`)).rows[0].count,
    2, "reapplying 061 cannot clear fresh grants after its transfer trigger exists");
    assert.equal((await fetch(otherBase + transferCardPath, {
      headers: otherOnlyHeaders,
    })).status, 403, "an invited admin cannot inspect the owner's scalar grants");
    assert.equal((await fetch(otherBase + transferCardPath, {
      method: "PUT", headers: { ...otherOnlyHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: ["birth"], previewToken: "0".repeat(64),
        recipientArchiveId: "runtime-test", durationDays: 7 }),
    })).status, 403, "an invited admin cannot issue a scalar grant");
    assert.equal((await fetch(otherBase + transferCardPath, {
      method: "DELETE", headers: otherOnlyHeaders,
    })).status, 403, "an invited admin cannot revoke the owner's scalar grant");
    assert.equal((await client.query(`UPDATE archive_owners SET user_id='other-only'
      WHERE archive_id='other-archive'`)).rowCount, 1);
    assert.equal((await client.query(`SELECT count(*)::int AS count
      FROM discovery_linked_card_grants WHERE left_person_id='person-a'`)).rows[0].count,
    0, "recipient ownership transfer revokes both its and the source's scalar grants atomically");
    assert.equal((await client.query("SELECT current_setting('drevo.archive_id') AS id")).rows[0].id,
      "other-archive", "recipient transfer restores its RLS context after deleting both grants");
    assert.equal((await fetch(otherBase + transferCardPath, {
      headers: archiveAdminHeaders,
    })).status, 403, "the former owner cannot inspect scalar grants after transfer");
    assert.equal((await fetch(otherBase + `${branchPath}/options/branch-parent-b`, {
      headers: { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.181" },
    })).status, 403, "the former owner cannot expand the linked branch after transfer");
    assert.equal((await client.query(`SELECT count(*)::int AS count
      FROM discovery_linked_pairs WHERE left_person_id='person-a'`)).rows[0].count, 1,
    "ownership transfer preserves the confirmed public link");
    await grantBirth(otherBase, otherOnlyHeaders);
    assert.deepEqual((await fetch(securedBase + transferCardPath, {
      headers: ownerHeaders,
    }).then((response) => response.json())).incoming.fields, { birth: "1990" },
    "the new owner can explicitly issue a fresh scalar grant");
    assert.equal((await client.query(`SELECT count(*)::int AS count FROM discovery_branch_grants
      WHERE grantor_archive_id='other-archive' AND left_person_id='person-a'`)).rows[0].count,
      0, "ownership transfer revokes the previous owner's branch grant in the same transaction");
    assert.equal((await client.query(`SELECT count(*)::int AS count FROM discovery_branch_members
      WHERE grantor_archive_id='runtime-test' AND left_person_id='person-a'`)).rows[0].count,
      0, "RLS closes A's branch members to B's successor before a new bilateral opt-in");
    assert.deepEqual((await fetch(securedBase + branchPath, { headers: {
      ...ownerHeaders, "X-Real-IP": "198.51.100.211",
    } }).then((response) => response.json())).incoming, [],
    "A cannot keep reading B's branch after B changes owner");
    assert.equal((await fetch(securedBase + branchPersonPath, { headers: {
      ...ownerHeaders, "X-Real-IP": "198.51.100.211",
    } })).status, 404, "ownership transfer closes direct member navigation");
    assert.equal((await fetch(otherBase + branchPath, { headers: {
      ...archiveAdminHeaders, "X-Real-IP": "198.51.100.212",
    } })).status, 403, "the former owner cannot reauthorize B's branch");
    assert.equal((await client.query(`UPDATE archive_owners SET user_id='vk:42'
      WHERE archive_id='other-archive'`)).rowCount, 1);
    assert.equal((await client.query(`SELECT count(*)::int AS count
      FROM discovery_linked_card_grants WHERE left_person_id='person-a'`)).rows[0].count,
    0, "transferring ownership back revokes the successor's grant too");
    await client.query(`DELETE FROM archive_memberships WHERE archive_id='other-archive'
      AND user_id='other-only'`);
    const afterTransfer = await fetch(otherBase + branchPath, { headers: {
      ...archiveAdminHeaders, "X-Real-IP": "198.51.100.212",
    } }).then((response) => response.json());
    assert.equal((await fetch(otherBase + branchPath, {
      method: "PUT", headers: { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.212" },
      body: JSON.stringify({ personIds: ["branch-parent-b"], previewToken: afterTransfer.previewToken,
        recipientArchiveId: "runtime-test", durationDays: 7 }),
    })).status, 200, "the owner must issue a fresh grant after ownership changes back");
    assert.deepEqual((await fetch(securedBase + branchPath, { headers: {
      ...ownerHeaders, "X-Real-IP": "198.51.100.213",
    } }).then((response) => response.json())).incoming.map((person: { id: string }) => person.id),
    ["branch-parent-b"], "a fresh owner grant reopens only the selected branch member");
    assert.equal((await fetch(securedBase + branchPersonPath, { headers: {
      ...ownerHeaders, "X-Real-IP": "198.51.100.213",
    } })).status, 200, "a fresh mutual grant reopens the direct member URL");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_branch_members WHERE grantor_archive_id='runtime-test'`).get())?.count,
        1, "RLS opens exactly the other side's selected member after mutual consent");
    }, true);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("unrelated-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count FROM discovery_branch_grants`).get())?.count,
        0, "RLS hides branch consent from a third archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count FROM discovery_branch_members`).get())?.count,
        0, "RLS hides branch members from a third archive");
    }, true);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      assert.equal((await matchDb.prepare("", `DELETE FROM discovery_branch_grants
        WHERE grantor_archive_id='runtime-test'`).run()).changes, 0,
      "the recipient cannot revoke the other archive's grant through SQL");
    });
    assert.equal((await fetch(otherBase + matchPath, {
      method: "PATCH", headers: archiveAdminHeaders,
      body: JSON.stringify({ decision: "accept", reviewToken: freshReview.reviewToken }),
    })).status, 200, "repeating the accepted decision is idempotent");
    assert.equal((await matchDb.prepare("", `SELECT decision_review_token FROM discovery_match_requests
      WHERE id=?`).get(matchBody.match.id))?.decision_review_token, freshReview.reviewToken);
    await client.query(readFileSync(new URL("../../ops/postgres/050_discovery_match_audit.sql", import.meta.url), "utf8"));
    assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count FROM discovery_linked_pairs
      WHERE left_archive_id='other-archive' AND right_archive_id='runtime-test'`).get())?.count, 1,
    "reapplying the additive projection migration keeps one linked pair");
    const runDiscoveryBackfill = async () => {
      const admin = process.env.PGADMINUSER
        ? new pg.Client({ user: process.env.PGADMINUSER, password: process.env.PGADMINPASSWORD })
        : client;
      if (admin !== client) await admin.connect();
      try {
        await admin.query(readFileSync(
          new URL("../../ops/postgres/backfill-discovery.sql", import.meta.url), "utf8"));
      } finally {
        if (admin !== client) await admin.end();
      }
    };
    await runDiscoveryBackfill();
    assert.deepEqual((await fetch(securedBase + branchPath, { headers: ownerHeaders })
      .then((response) => response.json())).incoming.map((person: { id: string }) => person.id),
      ["branch-parent-b"], "a backfill preserves current bilateral grants");
    assert.equal((await fetch(otherBase + branchPath, {
      method: "DELETE", headers: archiveAdminHeaders,
    })).status, 200);
    assert.deepEqual((await fetch(securedBase + branchPath, { headers: ownerHeaders })
      .then((response) => response.json())).incoming, [],
      "revoking either side closes the branch immediately");
    assert.equal((await fetch(securedBase + branchPersonPath, { headers: navigationHeaders })).status,
      404, "grant revocation closes an already issued member URL");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_branch_members WHERE grantor_archive_id='runtime-test'`).get())?.count,
        0, "RLS closes the other side's members in the same revocation transaction");
    }, true);
    const refreshedSecondBranch = await fetch(otherBase + branchPath, { headers: archiveAdminHeaders })
      .then((response) => response.json());
    assert.equal((await fetch(otherBase + branchPath, {
      method: "PUT", headers: archiveAdminHeaders,
      body: JSON.stringify({ personIds: ["branch-parent-b"],
        previewToken: refreshedSecondBranch.previewToken,
        recipientArchiveId: "runtime-test", durationDays: 7 }),
    })).status, 200);
    // B-C is separately linked and mutually granted. It must never extend A-B.
    await client.query("SELECT set_config('drevo.archive_id','third-archive',false)");
    await client.query(`INSERT INTO archives(id,title,description,demo,revision,sqlite_schema_version)
      VALUES('third-archive','Third','',false,0,18)`);
    await client.query("INSERT INTO people(id,data) VALUES('person-c',$1)", [JSON.stringify({
      ...family.people[0], id: "person-c", name: "Третий", deceased: true,
    })]);
    await client.query("INSERT INTO people(id,data) VALUES('family:person.1',$1)", [JSON.stringify({
      ...family.people[0], id: "family:person.1", name: "Третий родитель", deceased: true,
    })]);
    const thirdDb = await openPostgresDatabase("third-archive", source);
    try {
      await publishedPeopleStore(thirdDb).publish("person-c", "owner");
      await publishedPeopleStore(thirdDb).publish("family:person.1", "owner");
    } finally { await thirdDb.close(); }
    await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
    const secondPairId = "11111111-2222-4333-8444-555555555555";
    await client.query(`INSERT INTO discovery_match_requests(id,left_archive_id,left_person_id,
      right_archive_id,right_person_id,initiated_by_archive_id,requested_by,status)
      VALUES($1,'other-archive','person-a','third-archive','person-c',
        'other-archive','owner','linked')`, [secondPairId]);
    await verifyLegacyDecisionCannotReopen(client,secondPairId);
    await client.query(`INSERT INTO discovery_branch_grants(left_archive_id,left_person_id,
      right_archive_id,right_person_id,grantor_archive_id,granted_by)
      VALUES('other-archive','person-a','third-archive','person-c','other-archive','owner')`);
    await client.query(`INSERT INTO discovery_branch_members(left_archive_id,left_person_id,
      right_archive_id,right_person_id,grantor_archive_id,person_id,relation)
      VALUES('other-archive','person-a','third-archive','person-c',
        'other-archive','branch-parent-b','parent')`);
    await client.query("SELECT set_config('drevo.archive_id','third-archive',false)");
    await client.query(`INSERT INTO discovery_branch_grants(left_archive_id,left_person_id,
      right_archive_id,right_person_id,grantor_archive_id,granted_by)
      VALUES('other-archive','person-a','third-archive','person-c','third-archive','owner')`);
    await client.query(`INSERT INTO discovery_branch_members(left_archive_id,left_person_id,
      right_archive_id,right_person_id,grantor_archive_id,person_id,relation)
      VALUES('other-archive','person-a','third-archive','person-c',
        'third-archive','family:person.1','parent')`);
    assert.equal((await client.query(`SELECT count(*)::int AS count FROM discovery_branch_grants
      WHERE left_archive_id='other-archive' AND right_archive_id='third-archive'
        AND expires_at IS NULL`)).rows[0].count, 2,
      "legacy grants without an expiry remain valid until revoked");
    await client.query(readFileSync(new URL("../../ops/postgres/062_discovery_branch_expiry.sql", import.meta.url), "utf8"));
    await client.query(readFileSync(new URL("../../ops/postgres/064_discovery_branch_grant_read_expiry.sql", import.meta.url), "utf8"));
    assert.equal((await client.query(`SELECT count(*)::int AS count FROM discovery_branch_grants
      WHERE left_archive_id='other-archive' AND right_archive_id='third-archive'
        AND expires_at IS NULL`)).rows[0].count, 2,
      "reapplying 062/064 does not silently shorten existing branch consents");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("third-archive");
      assert.equal((await matchDb.prepare("", `SELECT granted_by FROM discovery_branch_grants
        WHERE left_archive_id='other-archive' AND right_archive_id='third-archive'
          AND grantor_archive_id='other-archive'`).get())?.granted_by, "owner",
        "recipient C can still read a legacy NULL grant under RLS after reapplying 064");
    }, true);
    const encodedMemberPath = `/api/discovery/matches/${secondPairId}/branch-share/people/family%3Aperson.1`;
    const encodedMember = await fetch(otherBase + encodedMemberPath, { headers: {
      ...archiveAdminHeaders, "X-Real-IP": "198.51.100.215",
    } });
    assert.equal(encodedMember.status, 200, "a selected member with punctuation has a usable direct URL");
    assert.deepEqual((await encodedMember.json()).person.id, "family:person.1");
    assert.equal((await fetch(securedBase + branchPath + "/people/family%3Aperson.1", {
      headers: navigationHeaders,
    })).status, 404, "A-B member navigation cannot traverse B-C's separately granted branch");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("runtime-test");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_branch_members WHERE person_id='family:person.1'`).get())?.count,
        0, "RLS cannot expose C's selected member through A's unrelated confirmed pair");
    }, true);
    assert.equal((await client.query(`SELECT count(*)::int AS count FROM discovery_branch_grants
      WHERE left_archive_id='other-archive' AND right_archive_id='runtime-test'`)).rows[0].count,
      0, "C cannot read grants belonging only to A-B even when it shares B-C");
    assert.equal((await client.query(`SELECT count(*)::int AS count FROM discovery_branch_members
      WHERE left_archive_id='other-archive' AND right_archive_id='runtime-test'`)).rows[0].count,
      0, "C cannot inspect A-B members through its own link to B");
    const oneHopResponse = await fetch(securedBase + branchPath, { headers: {
      ...ownerHeaders, "X-Real-IP": "198.51.100.236",
    } });
    assert.equal(oneHopResponse.status, 200);
    const oneHopOnly = await oneHopResponse.json();
    assert.deepEqual(oneHopOnly.incoming.map((person: { id: string }) => person.id),
      ["branch-parent-b"], "A-B cannot traverse B-C or reveal C's branch");
    assert.doesNotMatch(JSON.stringify(oneHopOnly), /third-archive|family:person.1|Третий родитель/);
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count FROM discovery_linked_pairs
      WHERE left_archive_id='other-archive' AND right_archive_id='runtime-test'`).get())?.count, 1,
    "administrator backfill rebuilds the confirmed public transition after truncation");
    await client.query(readFileSync(new URL("../../ops/postgres/051_discovery_linked_request_rls.sql", import.meta.url), "utf8"));
    await initializePostgresRuntimeSchema(matchDb);
    assert.equal((await client.query(`SELECT count(*)::int AS count FROM pg_policies
      WHERE schemaname=current_schema() AND tablename='discovery_match_requests'
        AND policyname='linked_discovery_read'`)).rows[0].count, 0,
    "a runtime schema check must not recreate the removed global read policy");
    assert.deepEqual((await client.query(`SELECT column_name FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='discovery_linked_pairs'
      ORDER BY ordinal_position`)).rows.map((row) => row.column_name),
    ["left_archive_id","left_person_id","right_archive_id","right_person_id"],
    "the public projection contains no reason, actor or review digest");
    const linkedPublicCard = await fetch(securedBase + "/api/discovery/people/other-archive/person-a", {
      headers,
    });
    const linkedPublicBody = await linkedPublicCard.json();
    assert.equal(linkedPublicCard.status, 200);
    assert.equal(linkedPublicBody.linkedCards.length, 2,
      "unchanged confirmed links survive the final discovery snapshot");
    assert.doesNotMatch(JSON.stringify(linkedPublicBody), /Совпадают семейные записи/,
      "the proposal note is visible to participant admins, not global discovery readers");
    assert.deepEqual(linkedPublicBody.linkedCards.map((person: { archiveId: string; id: string }) =>
      [person.archiveId,person.id]), [["runtime-test","person-a"],["third-archive","person-c"]],
    "a signed-in reader sees only B's two directly confirmed published transitions");
    const firstPublicCard = await fetch(securedBase + "/api/discovery/people/runtime-test/person-a", {
      headers,
    }).then((response) => response.json());
    assert.deepEqual(firstPublicCard.linkedCards.map((person: { archiveId: string; id: string }) =>
      [person.archiveId,person.id]), [["other-archive","person-a"]],
    "A's public card cannot traverse B-C to C");
    const cardSharePath = `/api/discovery/matches/${matchBody.match.id}/card-share`;
    assert.equal((await fetch(securedBase + cardSharePath, { headers })).status, 403,
      "a reader of the published card cannot inspect private share grants");
    const shareBeforeEdit = await app.archive.read();
    const shareFamily = structuredClone(shareBeforeEdit.family);
    shareFamily.people[0].occupation = "Архивный исследователь";
    shareFamily.people[0].birthPlace = "Архивный город";
    shareFamily.people[0].biography = "Закрытая биография и источники";
    await app.archive.write(shareFamily,shareBeforeEdit.revision);
    const editedBranch = await fetch(otherBase + branchPath, { headers: {
      ...archiveAdminHeaders, "X-Real-IP": "198.51.100.237",
    } });
    assert.equal(editedBranch.status, 200);
    assert.deepEqual((await editedBranch.json()).incoming, [],
      "a family edit revokes the source archive's branch consent before another read");
    const renewedBranchResponse = await fetch(securedBase + branchPath, { headers: {
      ...ownerHeaders, "X-Real-IP": "198.51.100.238",
    } });
    assert.equal(renewedBranchResponse.status, 200);
    const renewedBranch = await renewedBranchResponse.json();
    assert.equal((await fetch(securedBase + branchPath, {
      method: "PUT", headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.238" },
      body: JSON.stringify({ personIds: ["branch-parent-a", "branch-grandparent-a"],
        previewToken: renewedBranch.previewToken,
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 200);
    const postEditBranchHeaders = { ...ownerHeaders, "X-Real-IP": "198.51.100.218" };
    assert.deepEqual((await fetch(securedBase + branchPath, { headers: postEditBranchHeaders })
      .then((response) => response.json())).incoming.map((person: { id: string }) => person.id),
      ["branch-parent-b"]);
    await publishedPeopleStore(otherApp.archive.db).unpublish("branch-parent-b");
    const branchAfterUnpublish = await fetch(securedBase + branchPath,
      { headers: postEditBranchHeaders });
    assert.equal(branchAfterUnpublish.headers.get("cache-control"), "private, no-store",
      "a reopened branch panel must revalidate against an uncached projection");
    assert.deepEqual((await branchAfterUnpublish.json()).incoming, [],
      "unpublishing a selected relative immediately removes it from the branch");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("runtime-test");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_branch_members WHERE grantor_archive_id='other-archive'
          AND person_id='branch-parent-b'`).get())?.count, 0,
      "RLS cannot read the formerly shared member after publication is revoked");
    }, true);
    assert.equal((await fetch(securedBase + branchPersonPath, { headers: navigationHeaders })).status,
      404, "unpublishing immediately closes its direct linked member URL");
    await publishedPeopleStore(app.archive.db).unpublish("branch-parent-a");
    const dependentBranch = await fetch(otherBase + branchPath, {
      headers: { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.234" },
    })
      .then((response) => response.json());
    assert.deepEqual(dependentBranch.incoming, [],
      "unpublishing the intermediary also removes the selected grandparent");
    assert.equal((await fetch(otherBase + branchPath + "/people/branch-grandparent-a", {
      headers: { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.235" },
    })).status, 404, "the dependent direct URL closes when its intermediary is unpublished");
    assert.equal((await app.archive.db.prepare("", `SELECT count(*)::int AS count
      FROM discovery_branch_members WHERE grantor_archive_id='runtime-test'
        AND person_id='branch-grandparent-a'`).get())?.count, 0,
    "the database cascades the selected grandparent when its intermediary disappears");
    const sharePreview = await fetch(securedBase + cardSharePath, { headers: ownerHeaders })
      .then((response) => response.json());
    const copyPreviewPath = cardSharePath + "/copy-preview";
    assert.equal((await fetch(securedBase + copyPreviewPath, { headers: ownerHeaders })).status,
      404, "the first side cannot preview a copy without the other's scalar grant");
    assert.equal((await fetch(otherBase + copyPreviewPath, { headers: ownerHeaders })).status,
      403, "an invited admin cannot inspect the owner's copy preview");
    assert.equal((await fetch(otherBase + copyPreviewPath, { headers: archiveAdminHeaders })).status,
      404, "the owner cannot preview a copy before the source grants fields");
    assert.equal(sharePreview.available.occupation, "Архивный исследователь");
    assert.equal(sharePreview.recipientArchiveId, "other-archive");
    assert.equal(sharePreview.recipientPersonName, "Тестов Исправленный кандидат",
      "the addressee is the currently published linked card, not a private archive label");
    assert.equal(sharePreview.available.biography, undefined);
    assert.equal(sharePreview.incoming, null);
    assert.equal(sharePreview.outgoing, null);
    assert.equal((await fetch(securedBase + cardSharePath, {
      method: "PUT", headers: { ...ownerHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: ["occupation"], previewToken: sharePreview.previewToken,
        recipientArchiveId: "third-archive", durationDays: 7 }),
    })).status, 409, "a scalar grant cannot address a third archive");
    assert.equal((await fetch(securedBase + cardSharePath, {
      method: "PUT", headers: { ...ownerHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: ["occupation"], previewToken: sharePreview.previewToken,
        recipientArchiveId: "other-archive", durationDays: 365 }),
    })).status, 400, "new scalar grants require a bounded term");
    assert.equal((await fetch(securedBase + cardSharePath, {
      method: "PUT", headers: { ...ownerHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: ["biography"], previewToken: sharePreview.previewToken,
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 400, "free-form biography cannot enter a scalar card grant");
    assert.equal((await fetch(securedBase + cardSharePath, {
      method: "PUT", headers: { ...ownerHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: ["occupation"], previewToken: "0".repeat(64),
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 409, "a stale card preview cannot authorize a new snapshot");
    assert.equal((await fetch(securedBase + cardSharePath, {
      method: "PUT", headers: { ...ownerHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: ["occupation", "birthPlace"],
        previewToken: sharePreview.previewToken,
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 200);
    const incomingShare = await fetch(otherBase + cardSharePath, { headers: archiveAdminHeaders })
      .then((response) => response.json());
    assert.deepEqual(incomingShare.incoming.fields, {
      occupation: "Архивный исследователь", birthPlace: "Архивный город",
    });
    assert.equal(incomingShare.recipientArchiveId, "runtime-test");
    assert.ok(incomingShare.incoming.expiresAt);
    const parallelCardReads = await Promise.all(Array.from({ length: 12 }, (_, index) =>
      fetch(otherBase + cardSharePath, { headers: { ...archiveAdminHeaders,
        "X-Real-IP": `198.51.100.${170 + index}` } })));
    assert.ok(parallelCardReads.every((response) => response.status === 200),
      "parallel linked-card reads do not exhaust the PostgreSQL pool");
    await Promise.all(parallelCardReads.map((response) => response.arrayBuffer()));
    const cardLogoutToken = newSessionToken();
    const cardLogoutHash = sessionTokenHash(cardLogoutToken);
    await client.query("INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'vk:42',$2)",
      [cardLogoutHash, Date.now() + 60_000]);
    let cardLogoutReached!: () => void, releaseCardLogout!: () => void;
    const cardLogoutReady = new Promise<void>((resolve) => { cardLogoutReached = resolve; });
    const cardLogoutGate = new Promise<void>((resolve) => { releaseCardLogout = resolve; });
    const cardLogoutAuth = await createAuth(await userStore(otherApp.archive.db),
      otherApp.archive.db, process.env.PUBLIC_ORIGIN);
    const cardLogoutEndpoint = discoveryCardShareHttp({ archive: otherApp.archive,
      auth: cardLogoutAuth, publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeReadAccessLock: async () => { cardLogoutReached(); await cardLogoutGate; },
    });
    const cardLogoutServer = createServer((req, res) => {
      void cardLogoutEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => cardLogoutServer.listen(0, "127.0.0.1", resolve));
    const cardLogoutPort = (cardLogoutServer.address() as { port: number }).port;
    const cardAfterLogout = fetch(`http://127.0.0.1:${cardLogoutPort}${cardSharePath}`,
      { headers: { ...archiveAdminHeaders, Cookie: `drevo_session=${cardLogoutToken}`,
        "X-Real-IP": "198.51.100.164" } });
    try {
      await Promise.race([cardLogoutReady,
        cardAfterLogout.then(() => { throw new Error("Linked-card share sent before logout barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Linked-card share did not reach logout barrier")), 30_000)),
      ]);
      await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [cardLogoutHash]);
      releaseCardLogout();
      const response = await cardAfterLogout;
      const body = await response.text();
      assert.equal(response.status, 403, "completed logout closes the linked-card share");
      assert.equal(/Архивный исследователь|Архивный город/.test(body), false);
    } finally {
      releaseCardLogout();
      await cardAfterLogout.catch(() => {});
      await new Promise<void>((resolve) => cardLogoutServer.close(() => resolve()));
    }
    console.log("runtime_discovery_card_owner_read_revocation_ok");
    let shareReached!: () => void, releaseShare!: () => void;
    const shareReady = new Promise<void>((resolve) => { shareReached = resolve; });
    const shareGate = new Promise<void>((resolve) => { releaseShare = resolve; });
    const shareAuth = await createAuth(await userStore(otherApp.archive.db),
      otherApp.archive.db, process.env.PUBLIC_ORIGIN);
    const shareEndpoint = discoveryCardShareHttp({ archive: otherApp.archive,
      auth: shareAuth, publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeCardShareDelivery: async () => { shareReached(); await shareGate; },
    });
    const shareServer = createServer((req, res) => {
      void shareEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => shareServer.listen(0, "127.0.0.1", resolve));
    const sharePort = (shareServer.address() as { port: number }).port;
    const pausedShare = fetch(`http://127.0.0.1:${sharePort}${cardSharePath}`,
      { headers: { ...archiveAdminHeaders, "X-Real-IP": "203.0.113.8" } });
    let revokeSharedCard: Promise<Response> | undefined;
    try {
      await Promise.race([shareReady,
        pausedShare.then(() => { throw new Error("Scalar card share sent before delivery barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Scalar card share did not reach delivery barrier")), 30_000)),
      ]);
      revokeSharedCard = fetch(securedBase + cardSharePath, { method: "DELETE",
        headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.9" },
      });
      let revokeWaiting = false;
      for (let attempt = 0; attempt < 60; attempt++) {
        const waiting = await client.query(`SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND pid<>pg_backend_pid()
            AND wait_event_type='Lock' AND query LIKE '%discovery_match_requests m%'
            AND query LIKE '%FOR UPDATE OF m%'`);
        if (waiting.rowCount) { revokeWaiting = true; break; }
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(revokeWaiting, true,
        "scalar revocation reaches the pair lock while recipient fields are held for delivery");
      const earlyRevoke = await Promise.race([
        revokeSharedCard.then((response) => `completed ${response.status}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]);
      assert.equal(earlyRevoke, "pending",
        "revoking scalar consent waits until the incoming fields finish delivery");
      releaseShare();
      const delivered = await pausedShare;
      assert.equal(delivered.status, 200);
      assert.deepEqual((await delivered.json()).incoming.fields,
        { occupation: "Архивный исследователь", birthPlace: "Архивный город" });
      assert.equal((await revokeSharedCard).status, 200);
    } finally {
      releaseShare();
      await pausedShare.catch(() => {});
      await revokeSharedCard?.catch(() => {});
      await new Promise<void>((resolve) => shareServer.close(() => resolve()));
    }
    assert.equal((await fetch(otherBase + cardSharePath, { headers: archiveAdminHeaders })
      .then((response) => response.json())).incoming, null);
    assert.equal((await fetch(securedBase + cardSharePath, { method: "PUT",
      headers: { ...ownerHeaders, "X-Real-IP": "203.0.113.10" },
      body: JSON.stringify({ fields: ["occupation", "birthPlace"],
        previewToken: sharePreview.previewToken,
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 200);
    console.log("runtime_discovery_scalar_card_revocation_ok");
    const initialScalarLife = await matchDb.prepare("", `SELECT
      extract(epoch FROM expires_at-now())/86400 AS days_left
      FROM discovery_linked_card_grants WHERE grantor_archive_id='runtime-test'
        AND left_person_id='person-a' AND right_person_id='person-a'`).get();
    assert.ok(Number(initialScalarLife?.days_left) > 6.99 && Number(initialScalarLife?.days_left) <= 7);
    let copyPreviewReached!: () => void, releaseCopyPreview!: () => void;
    const copyPreviewReady = new Promise<void>((resolve) => { copyPreviewReached = resolve; });
    const copyPreviewGate = new Promise<void>((resolve) => { releaseCopyPreview = resolve; });
    const copyPreviewAuth = await createAuth(await userStore(otherApp.archive.db),
      otherApp.archive.db, process.env.PUBLIC_ORIGIN);
    const copyPreviewEndpoint = discoveryCardShareHttp({ archive: otherApp.archive,
      auth: copyPreviewAuth, publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeCopyPreviewDelivery: async () => { copyPreviewReached(); await copyPreviewGate; },
    });
    const copyPreviewServer = createServer((req, res) => {
      void copyPreviewEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => copyPreviewServer.listen(0, "127.0.0.1", resolve));
    const copyPreviewPort = (copyPreviewServer.address() as { port: number }).port;
    const pausedCopyPreview = fetch(`http://127.0.0.1:${copyPreviewPort}${copyPreviewPath}`,
      { headers: archiveAdminHeaders });
    let revokeScalarGrant: Promise<Response> | undefined;
    try {
      await Promise.race([copyPreviewReady,
        pausedCopyPreview.then(() => { throw new Error("Copy preview sent before delivery barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Copy preview did not reach delivery barrier")), 30_000)),
      ]);
      revokeScalarGrant = fetch(securedBase + cardSharePath, {
        method: "DELETE", headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.244" },
      });
      let revokeWaiting = false;
      for (let attempt = 0; attempt < 60; attempt++) {
        const waiting = await client.query(`SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND pid<>pg_backend_pid()
            AND wait_event_type='Lock' AND query LIKE '%discovery_match_requests m%'
            AND query LIKE '%FOR UPDATE OF m%'`);
        if (waiting.rowCount) { revokeWaiting = true; break; }
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(revokeWaiting, true,
        "scalar grant revocation reaches the pair lock before delivery completes");
      const earlyRevoke = await Promise.race([
        revokeScalarGrant.then((response) => `completed ${response.status}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]);
      assert.equal(earlyRevoke, "pending",
        "scalar grant revocation must wait for an in-flight copy preview to finish delivery");
      releaseCopyPreview();
      const delivered = await pausedCopyPreview;
      assert.equal(delivered.status, 200);
      assert.ok((await delivered.json()).fields.length > 0);
      assert.equal((await revokeScalarGrant).status, 200);
    } finally {
      releaseCopyPreview();
      await pausedCopyPreview.catch(() => {});
      await revokeScalarGrant?.catch(() => {});
      await new Promise<void>((resolve) => copyPreviewServer.close(() => resolve()));
    }
    assert.equal((await fetch(otherBase + copyPreviewPath, {
      headers: archiveAdminHeaders,
    })).status, 404, "a fresh copy preview closes after scalar grant revocation");
    assert.equal((await fetch(securedBase + cardSharePath, {
      method: "PUT", headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.245",
        "Content-Type": "application/json" },
      body: JSON.stringify({ fields: ["occupation", "birthPlace"],
        previewToken: sharePreview.previewToken,
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 200);
    let abortPreviewReached!: () => void, releaseAbortedPreview!: () => void;
    const abortPreviewReady = new Promise<void>((resolve) => { abortPreviewReached = resolve; });
    const abortPreviewGate = new Promise<void>((resolve) => { releaseAbortedPreview = resolve; });
    const abortPreviewEndpoint = discoveryCardShareHttp({ archive: otherApp.archive,
      auth: copyPreviewAuth, publicOrigin: process.env.PUBLIC_ORIGIN,
      beforeCopyPreviewDelivery: async () => { abortPreviewReached(); await abortPreviewGate; },
    });
    const abortPreviewServer = createServer((req, res) => {
      void abortPreviewEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => abortPreviewServer.listen(0, "127.0.0.1", resolve));
    const abortController = new AbortController();
    const abortPreviewPort = (abortPreviewServer.address() as { port: number }).port;
    const abandonedPreview = fetch(`http://127.0.0.1:${abortPreviewPort}${copyPreviewPath}`,
      { headers: archiveAdminHeaders, signal: abortController.signal });
    const abandonedOutcome = abandonedPreview.then(() => "sent", () => "aborted");
    try {
      await Promise.race([abortPreviewReady,
        abandonedPreview.then(() => { throw new Error("Copy preview sent before abort barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Copy preview did not reach abort barrier")), 30_000)),
      ]);
      abortController.abort();
      releaseAbortedPreview();
      assert.equal(await abandonedOutcome, "aborted",
        "disconnect before delivery cannot receive the scalar snapshot");
      const revokedAfterAbort = await Promise.race([
        fetch(securedBase + cardSharePath, { method: "DELETE",
          headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.246" } }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Disconnect did not release the grant row lock")), 3_000)),
      ]);
      assert.equal(revokedAfterAbort.status, 200);
    } finally {
      abortController.abort();
      releaseAbortedPreview();
      await abandonedOutcome;
      await new Promise<void>((resolve) => abortPreviewServer.close(() => resolve()));
    }
    assert.equal((await fetch(otherBase + copyPreviewPath, {
      headers: archiveAdminHeaders,
    })).status, 404, "revocation committed after disconnect closes the next preview");
    assert.equal((await fetch(securedBase + cardSharePath, {
      method: "PUT", headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.247",
        "Content-Type": "application/json" },
      body: JSON.stringify({ fields: ["occupation", "birthPlace"],
        previewToken: sharePreview.previewToken,
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 200);
    console.log("runtime_discovery_copy_preview_revocation_ok");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("unrelated-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_linked_card_grants WHERE left_person_id='person-a'
          AND right_person_id='person-a'`).get())?.count, 0,
      "a third archive cannot read an addressed scalar grant through SQL");
    }, true);
    const beforeScalarExpiry = await fetch(otherBase + copyPreviewPath, {
      headers: archiveAdminHeaders,
    }).then((response) => response.json());
    assert.equal((await app.archive.db.prepare("", `UPDATE discovery_linked_card_grants
      SET expires_at=now()-interval '1 second' WHERE grantor_archive_id='runtime-test'
        AND left_person_id='person-a' AND right_person_id='person-a'`).run()).changes, 1);
    const expiredCardHeaders = { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.219" };
    const expiredCard = await fetch(otherBase + cardSharePath, { headers: expiredCardHeaders });
    assert.equal(expiredCard.status, 200);
    assert.equal(expiredCard.headers.get("cache-control"), "private, no-store");
    assert.equal((await expiredCard.json()).incoming, null,
      "an expired scalar grant closes the direct linked-card snapshot");
    assert.equal((await fetch(otherBase + copyPreviewPath, { headers: expiredCardHeaders })).status,
      404, "an expired scalar grant closes the copy-preview URL");
    assert.equal((await fetch(otherBase + copyPreviewPath, {
      method: "POST", headers: { ...expiredCardHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: ["birthPlace"], confirmConflicts: ["birthPlace"],
        revision: beforeScalarExpiry.revision, reviewToken: beforeScalarExpiry.reviewToken }),
    })).status, 404, "an expired grant cannot apply an earlier copy review");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_linked_card_grants WHERE grantor_archive_id='runtime-test'
          AND left_person_id='person-a'`).get())?.count, 0,
      "RLS hides an expired scalar snapshot from its recipient");
    }, true);
    const renewalHeaders = { ...ownerHeaders, "X-Real-IP": "198.51.100.220" };
    const renewalPreview = await fetch(securedBase + cardSharePath, { headers: renewalHeaders })
      .then((response) => response.json());
    assert.equal(renewalPreview.outgoing, null,
      "an expired owner grant is shown as inactive, not as an active snapshot");
    assert.equal((await fetch(securedBase + cardSharePath, {
      method: "PUT", headers: { ...renewalHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: ["occupation", "birthPlace"],
        previewToken: renewalPreview.previewToken,
        recipientArchiveId: "other-archive", durationDays: 30 }),
    })).status, 200, "the owner can renew the same fields with a new explicit term");
    assert.deepEqual((await fetch(otherBase + cardSharePath, { headers: expiredCardHeaders })
      .then((response) => response.json())).incoming.fields,
      { occupation: "Архивный исследователь", birthPlace: "Архивный город" });
    const renewedScalarLife = await matchDb.prepare("", `SELECT
      extract(epoch FROM expires_at-now())/86400 AS days_left
      FROM discovery_linked_card_grants WHERE grantor_archive_id='runtime-test'
        AND left_person_id='person-a' AND right_person_id='person-a'`).get();
    assert.ok(Number(renewedScalarLife?.days_left) > 29.99 && Number(renewedScalarLife?.days_left) <= 30);
    assert.doesNotMatch(JSON.stringify(incomingShare), /Закрытая биография|sources|parents/,
      "the grant response contains only the chosen scalar snapshot");
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('drevo.archive_id','runtime-test',true)");
      await client.query(`INSERT INTO accounts(id,name,created_at)
        VALUES('card-transfer-successor','Card successor',now())`);
      await client.query(`INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access)
        VALUES('runtime-test','card-transfer-successor','admin',true,'all')`);
      await client.query("SAVEPOINT card_transfer_failure");
      await client.query(`CREATE FUNCTION public.reject_card_grant_revoke()
        RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          RAISE EXCEPTION 'card grant revoke blocked';
        END $$`);
      await client.query(`CREATE TRIGGER reject_card_grant_revoke
        BEFORE DELETE ON discovery_linked_card_grants FOR EACH ROW
        EXECUTE FUNCTION public.reject_card_grant_revoke()`);
      await assert.rejects(client.query(`UPDATE archive_owners
        SET user_id='card-transfer-successor' WHERE archive_id='runtime-test'`),
      /card grant revoke blocked/, "a failed grant revoke rolls back ownership transfer");
      await client.query("ROLLBACK TO SAVEPOINT card_transfer_failure");
      assert.equal((await client.query(`SELECT user_id FROM archive_owners
        WHERE archive_id='runtime-test'`)).rows[0].user_id, "owner");
      assert.equal((await client.query(`SELECT count(*)::int AS count
        FROM discovery_linked_card_grants WHERE grantor_archive_id='runtime-test'`)).rows[0].count,
      1, "failed transfer keeps the live source grant");
      assert.equal((await client.query("SELECT current_setting('drevo.archive_id') AS id")).rows[0].id,
        "runtime-test", "failed transfer restores the source RLS context");
      await client.query(`UPDATE archive_owners SET user_id='card-transfer-successor'
        WHERE archive_id='runtime-test'`);
      assert.equal((await client.query(`SELECT count(*)::int AS count
        FROM discovery_linked_card_grants WHERE grantor_archive_id='runtime-test'`)).rows[0].count,
      0, "source ownership transfer revokes its scalar grant atomically");
      assert.equal((await client.query("SELECT current_setting('drevo.archive_id') AS id")).rows[0].id,
        "runtime-test", "successful transfer restores the source RLS context");
      assert.equal((await client.query(`SELECT count(*)::int AS count
        FROM discovery_linked_pairs WHERE left_archive_id='other-archive'
          AND left_person_id='person-a' AND right_archive_id='runtime-test'
          AND right_person_id='person-a'`)).rows[0].count,
      1, "transfer does not revoke a previously confirmed public link");
    } finally {
      await client.query("ROLLBACK");
    }
    const copyPreviewResponse = await fetch(otherBase + copyPreviewPath, {
      headers: archiveAdminHeaders,
    });
    assert.equal(copyPreviewResponse.status, 200);
    assert.equal(copyPreviewResponse.headers.get("cache-control"), "private, no-store");
    const copyPreview = await copyPreviewResponse.json();
    assert.deepEqual({ source: copyPreview.source, target: copyPreview.target,
      fields: copyPreview.fields, quotaImpact: copyPreview.quotaImpact }, {
      source: { archiveId: "runtime-test", personId: "person-a" },
      target: { archiveId: "other-archive", personId: "person-a" },
      fields: [{ field: "birthPlace", sourceValue: "Архивный город",
        targetValue: "Местный город", status: "conflict", copyable: true },
      { field: "occupation", sourceValue: "Архивный исследователь",
        targetValue: "Местный исследователь", status: "conflict", copyable: false }],
      quotaImpact: { additionalPeople: 0, additionalMediaBytes: 0 },
    }, "the preview compares only permitted scalar values with the local linked card");
    assert.doesNotMatch(JSON.stringify(copyPreview), /Закрытая биография|sources|parents|photo/);
    assert.equal((await fetch(otherBase + copyPreviewPath, {
      method: "POST", headers: archiveAdminHeaders,
    })).status, 400, "applying a copy requires explicit selected fields and a fresh review");
    await assert.rejects(matchDb.prepare("", `UPDATE discovery_linked_card_grants
      SET fields=?::jsonb WHERE grantor_archive_id='runtime-test'`).run(
      JSON.stringify({ biography: "Закрытая биография" })),
    (error: unknown) => (error as { code?: string }).code === "23514",
    "the database rejects unapproved private fields even outside HTTP");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)")
        .get("unrelated-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_linked_card_grants WHERE left_person_id='person-a'`).get())?.count, 0,
      "RLS hides even the presence of a card grant from an unrelated archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM people WHERE archive_id='runtime-test' AND id='person-a'`).get())?.count, 0,
      "the grant never opens the source people row across archives");
    }, true);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)")
        .get("other-archive");
      assert.equal((await matchDb.prepare("", `SELECT fields->>'occupation' AS occupation
        FROM discovery_linked_card_grants WHERE grantor_archive_id='runtime-test'`).get())?.occupation,
      "Архивный исследователь");
      assert.equal(await matchDb.prepare("", `SELECT grantor_archive_id
        FROM discovery_linked_card_grants WHERE grantor_archive_id='runtime-test'
        FOR SHARE`).get(), undefined,
      "the recipient can read but cannot directly lock the grantor's row through UPDATE RLS");
      assert.equal((await matchDb.prepare("", `DELETE FROM discovery_linked_card_grants
        WHERE grantor_archive_id='runtime-test'`).run()).changes, 0,
      "the receiving archive cannot revoke the owner's grant through SQL");
    });
    await runDiscoveryBackfill();
    assert.equal((await matchDb.prepare("", `SELECT fields->>'occupation' AS occupation
      FROM discovery_linked_card_grants WHERE grantor_archive_id='runtime-test'`).get())?.occupation,
    "Архивный исследователь", "administrator backfill preserves a still-confirmed grant");
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('drevo.archive_id','runtime-test',true)");
      await client.query("INSERT INTO accounts(id,name,created_at) VALUES('share-grant-deleting','Share grant author',$1)",
        [new Date().toISOString()]);
      assert.equal((await client.query(`UPDATE discovery_linked_card_grants
        SET granted_by='share-grant-deleting' WHERE grantor_archive_id='runtime-test'
          AND left_person_id='person-a' RETURNING granted_by`)).rows[0]?.granted_by,
      "share-grant-deleting");
      await client.query("SELECT set_config('drevo.archive_id','other-archive',true)");
      assert.equal((await client.query(`UPDATE discovery_branch_grants
        SET granted_by='share-grant-deleting' WHERE grantor_archive_id='other-archive'
          AND left_person_id='person-a' AND right_person_id='person-a'
        RETURNING granted_by`)).rows[0]?.granted_by, "share-grant-deleting");
      await client.query("SELECT set_config('drevo.archive_id','unrelated-archive',true)");
      await client.query("SELECT set_config('drevo.account_id','share-grant-deleting',true)");
      await client.query("INSERT INTO deleted_account_tombstones(id) VALUES('share-grant-deleting')");
      await client.query("SELECT public.runtime_anonymize_deleted_account_history('share-grant-deleting')");
      await client.query("SELECT set_config('drevo.archive_id','runtime-test',true)");
      assert.equal((await client.query(`SELECT granted_by FROM discovery_linked_card_grants
        WHERE grantor_archive_id='runtime-test' AND left_person_id='person-a'`)).rows[0]?.granted_by,
      "deleted-account", "account deletion anonymizes a grant even when the request archive differs");
      await client.query("SELECT set_config('drevo.archive_id','other-archive',true)");
      assert.equal((await client.query(`SELECT granted_by FROM discovery_branch_grants
        WHERE grantor_archive_id='other-archive' AND left_person_id='person-a'
          AND right_person_id='person-a'`)).rows[0]?.granted_by,
      "deleted-account", "account deletion also anonymizes bilateral branch grants");
    } finally {
      await client.query("ROLLBACK");
    }
    assert.equal((await matchDb.prepare("", `SELECT granted_by FROM discovery_linked_card_grants
      WHERE grantor_archive_id='runtime-test' AND left_person_id='person-a'`).get())?.granted_by,
    "owner", "the deletion probe leaves the live grant intact");
    const copyHeaders = { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.216",
      "Content-Type": "application/json" };
    const targetBeforeRevision = await otherApp.archive.read();
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)")
        .get("other-archive");
      await matchDb.prepare("", `UPDATE archives SET revision=revision+1
        WHERE id='other-archive'`).run();
    });
    const staleCopyResponse = await fetch(otherBase + copyPreviewPath, {
      method: "POST", headers: copyHeaders,
      body: JSON.stringify({ fields: ["birthPlace"], confirmConflicts: ["birthPlace"],
        revision: copyPreview.revision, reviewToken: copyPreview.reviewToken }),
    });
    assert.equal(staleCopyResponse.status, 409,
      `a target revision change invalidates an otherwise identical comparison: ${await staleCopyResponse.text()}`);
    const freshCopyPreviewResponse = await fetch(otherBase + copyPreviewPath, {
      headers: archiveAdminHeaders,
    });
    assert.equal(freshCopyPreviewResponse.status, 200);
    let freshCopyPreview = await freshCopyPreviewResponse.json();
    let copyBody = { fields: ["birthPlace"], confirmConflicts: ["birthPlace"],
      revision: freshCopyPreview.revision, reviewToken: freshCopyPreview.reviewToken };
    assert.equal((await fetch(otherBase + copyPreviewPath, {
      method: "POST", headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.217" },
      body: JSON.stringify(copyBody),
    })).status, 403, "an invited admin cannot copy into the owner's linked card");
    assert.equal((await fetch(otherBase + copyPreviewPath, {
      method: "POST", headers: copyHeaders,
      body: JSON.stringify({ ...copyBody, fields: ["occupation"] }),
    })).status, 400, "occupation is visible for comparison but cannot be copied without provenance support");
    assert.equal((await fetch(otherBase + copyPreviewPath, {
      method: "POST", headers: copyHeaders,
      body: JSON.stringify({ ...copyBody, confirmConflicts: [] }),
    })).status, 409, "a conflicting local value requires separate explicit confirmation");
    assert.equal((await fetch(otherBase + copyPreviewPath, {
      method: "POST", headers: copyHeaders,
      body: JSON.stringify({ ...copyBody, reviewToken: "0".repeat(64) }),
    })).status, 409, "a stale review cannot replace a local value");
    let blockedCopy: Promise<Response> | undefined;
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)")
        .get("runtime-test");
      await matchDb.prepare("", `SELECT fields FROM discovery_linked_card_grants
        WHERE grantor_archive_id='runtime-test' AND left_person_id='person-a'
        FOR UPDATE`).get();
      blockedCopy = fetch(otherBase + copyPreviewPath, { method: "POST",
        headers: { ...copyHeaders, "X-Real-IP": "198.51.100.219" },
        body: JSON.stringify(copyBody) });
      let waiting = false;
      for (let attempt = 0; attempt < 60; attempt++) {
        const result = await client.query(`SELECT 1 FROM pg_stat_activity
          WHERE pid<>pg_backend_pid() AND wait_event_type='Lock'
            AND query LIKE '%discovery_linked_card_grants%'
            AND query LIKE '%FOR SHARE%'`);
        if (result.rowCount) { waiting = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(waiting, true, "the copy holds its own archive lock while waiting for the live source grant");
      assert.equal((await matchDb.prepare("", `DELETE FROM discovery_linked_card_grants
        WHERE grantor_archive_id='runtime-test' AND left_person_id='person-a'`).run()).changes,
      1, "the grantor can revoke a grant during an in-flight copy");
    });
    assert.equal((await blockedCopy!).status, 404,
      "a concurrent grant revoke wins before the blocked copy can read source fields");
    assert.equal((await otherApp.archive.read()).family.people[0].birthPlace, "Местный город",
      "a copy blocked by revocation cannot change the receiving card");
    assert.equal((await fetch(securedBase + cardSharePath, {
      method: "PUT", headers: { ...ownerHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: ["occupation", "birthPlace"],
        previewToken: sharePreview.previewToken,
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 200, "the source may grant the same scalar snapshot again");
    freshCopyPreview = await fetch(otherBase + copyPreviewPath, {
      headers: archiveAdminHeaders,
    }).then((response) => response.json());
    copyBody = { fields: ["birthPlace"], confirmConflicts: ["birthPlace"],
      revision: freshCopyPreview.revision, reviewToken: freshCopyPreview.reviewToken };
    const copyAttempts = await Promise.all([
      fetch(otherBase + copyPreviewPath, { method: "POST", headers: copyHeaders,
        body: JSON.stringify(copyBody) }),
      fetch(otherBase + copyPreviewPath, { method: "POST", headers: {
        ...copyHeaders, "X-Real-IP": "198.51.100.218",
      }, body: JSON.stringify(copyBody) }),
    ]);
    assert.deepEqual(copyAttempts.map((response) => response.status).sort(), [200, 409],
      "concurrent copies of one review commit once after the archive revision lock");
    const savedCopy = await copyAttempts.find((response) => response.status === 200)!.json();
    assert.deepEqual(savedCopy.copied, ["birthPlace"]);
    assert.equal(savedCopy.revision, freshCopyPreview.revision + 1);
    const copiedFamily = await otherApp.archive.read();
    assert.equal(copiedFamily.family.people[0].birthPlace, "Архивный город");
    assert.deepEqual(copiedFamily.family.people[0].sources,
      targetBeforeRevision.family.people[0].sources,
    "transfer provenance does not create or change genealogical citations");
    assert.equal(copiedFamily.family.people[0].occupation, "Местный исследователь",
      "copying a selected place cannot overwrite an unselected field");
    assert.equal((await app.archive.read()).family.people[0].birthPlace, "Архивный город",
      "the source card is never edited by the copy");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      const provenance = await matchDb.prepare("", `SELECT field,value,source_archive_id,
        source_person_id,copied_revision FROM discovery_copied_fields
        WHERE archive_id='other-archive' AND person_id='person-a'`).get();
      assert.deepEqual(provenance, { field: "birthPlace", value: "Архивный город",
        source_archive_id: "runtime-test", source_person_id: "person-a",
        copied_revision: savedCopy.revision },
      "the receiving archive retains transfer provenance separate from documentary citations");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count FROM history
        WHERE archive_id='other-archive' AND revision=?`).get(freshCopyPreview.revision))?.count,
      1, "the ordinary person patch path records undo history");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count FROM archive_audit_entries
        WHERE archive_id='other-archive' AND revision=? AND entity_id='person-a'`)
        .get(savedCopy.revision))?.count, 1, "the copy produces a normal person audit entry");
    }, true);
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('drevo.archive_id','other-archive',true)");
      await client.query("SET LOCAL search_path=pg_catalog");
      await client.query(`UPDATE public.people SET data=data
        WHERE archive_id='other-archive' AND id='person-a'`);
      assert.equal((await client.query(`SELECT value FROM public.discovery_copied_fields
        WHERE archive_id='other-archive' AND person_id='person-a'
          AND field='birthPlace'`)).rows[0]?.value, "Архивный город",
      "a person edit retains copy provenance even when maintenance changes search_path");
    } finally {
      await client.query("ROLLBACK");
    }
    for (const hiddenArchive of ["runtime-test", "unrelated-archive"])
      await matchDb.transaction(async () => {
        await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)")
          .get(hiddenArchive);
        assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
          FROM discovery_copied_fields WHERE archive_id='other-archive'`).get())?.count,
        0, "copy provenance is visible only to the receiving archive");
      }, true);
    await assert.rejects(matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)")
        .get("runtime-test");
      await matchDb.prepare("", `INSERT INTO discovery_copied_fields(archive_id,person_id,
        field,value,source_archive_id,source_person_id,copied_revision)
        VALUES('other-archive','person-a','birthPlace','Подмена','runtime-test','person-a',1)`)
        .run();
    }), (error: unknown) => (error as { code?: string }).code === "42501",
    "the source archive cannot forge provenance in the recipient's tree");
    assert.equal((await fetch(securedBase + cardSharePath, {
      method: "DELETE", headers: ownerHeaders,
    })).status, 200);
    assert.equal((await fetch(securedBase + cardSharePath, {
      method: "DELETE", headers: ownerHeaders,
    })).status, 200, "repeated grant revocation is idempotent");
    const freshAfterGrantRevoke = await fetch(otherBase + cardSharePath, {
      headers: archiveAdminHeaders,
    });
    assert.equal(freshAfterGrantRevoke.status, 200);
    assert.equal(freshAfterGrantRevoke.headers.get("cache-control"), "private, no-store",
      "a re-opened panel must revalidate against an uncached grant response");
    assert.equal((await freshAfterGrantRevoke.json()).incoming, null,
      "revocation hides the snapshot from the other side immediately");
    assert.equal((await fetch(otherBase + copyPreviewPath, {
      headers: archiveAdminHeaders,
    })).status, 404, "a fresh copy preview closes immediately after grant revocation");
    assert.equal((await fetch(otherBase + copyPreviewPath, {
      method: "POST", headers: copyHeaders, body: JSON.stringify(copyBody),
    })).status, 404, "a revoked source grant cannot apply an older preview");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      assert.equal((await matchDb.prepare("", `SELECT value FROM discovery_copied_fields
        WHERE archive_id='other-archive' AND person_id='person-a' AND field='birthPlace'`)
        .get())?.value, "Архивный город",
      "revoking access does not erase an explicitly saved local copy");
    }, true);
    const beforeUnrelatedEdit = await otherApp.archive.read();
    const unrelatedEdit = structuredClone(beforeUnrelatedEdit.family);
    unrelatedEdit.people[0].occupation = "Другое занятие";
    await otherApp.archive.write(unrelatedEdit, beforeUnrelatedEdit.revision);
    const copiedValue = () => matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      return await matchDb.prepare("", `SELECT value FROM discovery_copied_fields
        WHERE archive_id='other-archive' AND person_id='person-a' AND field='birthPlace'`).get();
    }, true);
    assert.equal((await copiedValue())?.value, "Архивный город",
      "editing another field keeps copy provenance");
    const beforeCopiedValueEdit = await otherApp.archive.read();
    const copiedValueEdit = structuredClone(beforeCopiedValueEdit.family);
    copiedValueEdit.people[0].birthPlace = "Новое местное значение";
    await otherApp.archive.write(copiedValueEdit, beforeCopiedValueEdit.revision);
    assert.equal(await copiedValue(), undefined,
    "editing the copied value removes stale provenance without changing other facts");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)")
        .get("other-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_linked_card_grants WHERE grantor_archive_id='runtime-test'
          AND left_person_id='person-a'`).get())?.count, 0,
      "the recipient cannot read a formerly granted snapshot after revocation");
    }, true);
    assert.equal((await fetch(securedBase + cardSharePath, {
      method: "PUT", headers: { ...ownerHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: ["occupation"], previewToken: sharePreview.previewToken,
        recipientArchiveId: "other-archive", durationDays: 7 }),
    })).status, 200);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)")
        .get("unrelated-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_match_requests WHERE id=?`).get(matchBody.match.id))?.count, 0,
      "a linked request still hides its reason and actors from unrelated archives");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_linked_pairs WHERE left_archive_id='other-archive'
          AND right_archive_id='runtime-test'`).get())?.count, 1,
      "an unrelated archive sees only the published transition keys");
    }, true);
    for (const participantArchive of ["runtime-test", "other-archive"]) {
      await matchDb.transaction(async () => {
        await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)")
          .get(participantArchive);
        const participantView = await matchDb.prepare("", `SELECT reason,requested_by,responded_by
          FROM discovery_match_requests WHERE id=?`).get(matchBody.match.id);
        assert.deepEqual(participantView, {
          reason: "Совпадают семейные записи", requested_by: "owner", responded_by: "vk:42",
        }, "both participating archives retain their private review details");
      }, true);
    }
    assert.equal((await fetch(securedBase + "/api/discovery/matches", { headers: ownerHeaders })
      .then((response) => response.json())).matches[0].status, "linked");
    // Keep later migration smoke checks on the original two-archive fixture.
    for (const runtime of [app, otherApp]) {
      const current = await runtime.archive.read();
      const restored = structuredClone(current.family);
      restored.people = restored.people.filter((person) => !person.id.startsWith("branch-"));
      restored.people[0].parents = restored.people[0].parents.filter((id) => !id.startsWith("branch-"));
      await runtime.archive.write(restored, current.revision);
    }
    await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
    assert.equal((await client.query("DELETE FROM discovery_match_requests WHERE id=$1", [secondPairId])).rowCount,
      1, "B removes its direct B-C test request before deleting C");
    await client.query("SELECT set_config('drevo.archive_id','third-archive',false)");
    assert.equal((await client.query("DELETE FROM archives WHERE id='third-archive'")).rowCount,
      1, "C's FORCE RLS requires selecting C before fixture deletion");
    assert.equal((await client.query(`SELECT count(*)::int AS count FROM discovery_people
      WHERE archive_id='third-archive'`)).rows[0].count, 0,
      "deleting the test archive also clears its public discovery projection");
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    assert.equal((await fetch(securedBase + "/api/discovery/matches", { headers })).status, 403);
    const beforeCandidates = await otherApp.archive.read();
    const similarCandidate = structuredClone(beforeCandidates.family);
    similarCandidate.people[0].name = "Иван";
    similarCandidate.people.push({ ...structuredClone(similarCandidate.people[0]),
      id: "person-b", name: "Иван", column: 1 });
    await otherApp.archive.write(similarCandidate, beforeCandidates.revision);
    await otherPublication.publish("person-b", "owner", selectedDiscoveryFields);
    const suggested = await fetch(securedBase + "/api/discovery/matches/candidates?sourcePersonId=person-a", {
      headers: ownerHeaders,
    });
    assert.equal(suggested.status, 200);
    const suggestedBody = await suggested.json();
    assert.deepEqual(suggestedBody.candidates.map((person: { archiveId: string; id: string }) =>
      [person.archiveId,person.id]), [["other-archive","person-b"]],
    "a confirmed link must not be suggested again");
    assert.equal(suggestedBody.candidates[0].birthYear, undefined,
      "candidate evidence must not disclose a birth year hidden by publication consent");
    const manualHeaders = { ...ownerHeaders, "X-Real-IP": "198.51.100.101" };
    const recipientHeaders = { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.102" };
    const recipientCandidates = "/api/discovery/matches/candidates?sourcePersonId=person-b";
    assert.ok((await fetch(otherBase + recipientCandidates, { headers: recipientHeaders })
      .then((response) => response.json())).candidates.some((person: { id: string }) => person.id === "person-a"),
    "the receiving archive sees the suggested pair before rejecting a manual request");
    const rejectedRequest = await fetch(securedBase + "/api/discovery/matches", {
      method: "POST", headers: manualHeaders,
      body: JSON.stringify({ sourcePersonId: "person-a", targetArchiveId: "other-archive",
        targetPersonId: "person-b", reason: "Проверить запись" }),
    });
    assert.equal(rejectedRequest.status, 200);
    const rejectedId = (await rejectedRequest.json()).match.id as string;
    const rejectedPath = `/api/discovery/matches/${rejectedId}`;
    assert.ok(!(await fetch(securedBase +
      "/api/discovery/matches/candidates?sourcePersonId=person-a", { headers: manualHeaders })
      .then((response) => response.json())).candidates.some((person: { id: string }) => person.id === "person-b"),
    "the initiator must not see an already pending request as a new suggestion");
    assert.ok(!(await fetch(otherBase + recipientCandidates, { headers: recipientHeaders })
      .then((response) => response.json())).candidates.some((person: { id: string }) => person.id === "person-a"),
    "the recipient must not see an already pending request as a new suggestion");
    await rejectWithStableDecisionNote({ archive: otherApp.archive, client,
      matchId: rejectedId, recipientHeaders });
    await verifyRejectedDecisionNote(matchDb,rejectedId,otherBase,recipientHeaders);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      const ignored = await matchDb.prepare("", `SELECT source_person_id,target_archive_id,
        target_person_id,ignored_by FROM discovery_ignored_candidates
        WHERE archive_id='other-archive' AND source_person_id='person-b'`).get();
      assert.deepEqual(ignored, { source_person_id: "person-b", target_archive_id: "runtime-test",
        target_person_id: "person-a", ignored_by: "vk:42" },
      "rejection stores the pair in the recipient's direction only");
    }, true);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("runtime-test");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_ignored_candidates WHERE archive_id='other-archive'`).get())?.count,
        0, "RLS hides the recipient's dismissal from the proposing archive");
    }, true);
    assert.ok(!(await fetch(otherBase + recipientCandidates, { headers: recipientHeaders })
      .then((response) => response.json())).candidates.some((person: { id: string }) => person.id === "person-a"),
    "rejection removes this pair from future automatic suggestions to the recipient");
    assert.ok((await fetch(otherBase + recipientCandidates + "&ignored=1", {
      headers: recipientHeaders,
    }).then((response) => response.json())).candidates.some((person: { id: string }) => person.id === "person-a"),
    "the dismissed pair remains recoverable in the recipient's hidden list");
    const rejectedAudit = await matchDb.prepare("", `SELECT status,requested_by,responded_by,
      request_review_token,decision_review_token FROM discovery_match_requests WHERE id=?`)
      .get(rejectedId);
    assert.equal(rejectedAudit?.status, "rejected");
    assert.equal(rejectedAudit?.requested_by, "owner");
    assert.equal(rejectedAudit?.responded_by, "vk:42");
    assert.match(String(rejectedAudit?.request_review_token), /^[0-9a-f]{64}$/);
    assert.match(String(rejectedAudit?.decision_review_token), /^[0-9a-f]{64}$/);
    assert.equal((await fetch(otherBase + rejectedPath, {
      method: "PATCH", headers: recipientHeaders,
      body: JSON.stringify({ decision: "reject", note: "Попытка заменить основание" }),
    })).status, 200, "repeating a rejection is idempotent");
    await verifyRejectedNoteUnchanged(matchDb,rejectedId);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_ignored_candidates WHERE archive_id='other-archive'
          AND source_person_id='person-b' AND target_archive_id='runtime-test'
          AND target_person_id='person-a'`).get())?.count,
        1, "repeating a rejection keeps exactly one recipient-owned dismissal");
    }, true);
    assert.equal((await matchDb.prepare("", `SELECT decision_review_token FROM discovery_match_requests
      WHERE id=?`).get(rejectedId))?.decision_review_token, rejectedAudit?.decision_review_token);
    assert.equal((await fetch(securedBase + "/api/discovery/matches/ignored", {
      method: "POST", headers: manualHeaders,
      body: JSON.stringify({ sourcePersonId: "person-a", targetArchiveId: "other-archive",
        targetPersonId: "person-b", ignored: false }),
    })).status, 200, "the proposer may clear only its own directed ignore, not the recipient's");
    assert.ok(!(await fetch(otherBase + recipientCandidates, { headers: recipientHeaders })
      .then((response) => response.json())).candidates.some((person: { id: string }) => person.id === "person-a"));
    assert.equal((await fetch(otherBase + "/api/discovery/matches/ignored", {
      method: "POST", headers: recipientHeaders,
      body: JSON.stringify({ sourcePersonId: "person-b", targetArchiveId: "runtime-test",
        targetPersonId: "person-a", ignored: false }),
    })).status, 200);
    assert.ok((await fetch(otherBase + recipientCandidates, { headers: recipientHeaders })
      .then((response) => response.json())).candidates.some((person: { id: string }) => person.id === "person-a"),
    "restoring the hint resumes suggestions without changing the match decision");
    assert.equal((await fetch(otherBase + rejectedPath, {
      method: "PATCH", headers: recipientHeaders, body: JSON.stringify({ decision: "reject" }),
    })).status, 200);
    assert.ok((await fetch(otherBase + recipientCandidates, { headers: recipientHeaders })
      .then((response) => response.json())).candidates.some((person: { id: string }) => person.id === "person-a"),
    "an idempotent retry cannot undo an explicit later restoration");
    const repeatedRequest = await fetch(otherBase + "/api/discovery/matches", {
      method: "POST", headers: recipientHeaders,
      body: JSON.stringify({ sourcePersonId: "person-b", targetArchiveId: "runtime-test",
        targetPersonId: "person-a" }),
    });
    assert.equal(repeatedRequest.status, 200);
    assert.deepEqual({ id: (await repeatedRequest.json()).match.id,
      status: (await matchDb.prepare("", "SELECT status FROM discovery_match_requests WHERE id=?")
        .get(rejectedId))?.status }, { id: rejectedId, status: "rejected" },
    "restoring a hint does not reopen the rejected manual request");
    const beforeReverseRejection = await app.archive.read();
    const reverseFamily = structuredClone(beforeReverseRejection.family);
    reverseFamily.people.push({ ...structuredClone(reverseFamily.people[0]),
      id: "reverse-rejected-a", name: "Другой Иван", column: 75 });
    const reverseWrite = await app.archive.write(reverseFamily, beforeReverseRejection.revision);
    await publishedPeopleStore(app.archive.db).publish("reverse-rejected-a", "owner");
    const reverseRequest = await fetch(otherBase + "/api/discovery/matches", {
      method: "POST", headers: recipientHeaders,
      body: JSON.stringify({ sourcePersonId: "person-b", targetArchiveId: "runtime-test",
        targetPersonId: "reverse-rejected-a" }),
    });
    assert.equal(reverseRequest.status, 200);
    const reverseId = (await reverseRequest.json()).match.id as string;
    assert.equal((await fetch(securedBase + `/api/discovery/matches/${reverseId}`, {
      method: "PATCH", headers: manualHeaders, body: JSON.stringify({ decision: "reject" }),
    })).status, 200);
    await verifyLateNoteDenied(client,reverseId);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("runtime-test");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_ignored_candidates WHERE archive_id='runtime-test'
          AND source_person_id='reverse-rejected-a' AND target_archive_id='other-archive'
          AND target_person_id='person-b'`).get())?.count, 1,
      "when the recipient is the right pair side, the ignore still points from its own person");
    }, true);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_ignored_candidates WHERE archive_id='runtime-test'
          AND source_person_id='reverse-rejected-a'`).get())?.count, 0,
      "the initiator cannot read the reverse-direction dismissal");
    }, true);
    assert.equal((await fetch(securedBase + "/api/discovery/matches/ignored", {
      method: "POST", headers: manualHeaders,
      body: JSON.stringify({ sourcePersonId: "reverse-rejected-a",
        targetArchiveId: "other-archive", targetPersonId: "person-b", ignored: false }),
    })).status, 200);
    assert.equal((await matchDb.prepare("", "SELECT status FROM discovery_match_requests WHERE id=?")
      .get(reverseId))?.status, "rejected", "restoration does not reopen the reverse manual request");
    await app.archive.write(beforeReverseRejection.family, reverseWrite.revision);
    assert.equal((await fetch(securedBase + "/api/discovery/matches/candidates?sourcePersonId=person-a", {
      headers,
    })).status, 403);
    const ignoredBody = JSON.stringify({ sourcePersonId: "person-a", targetArchiveId: "other-archive",
      targetPersonId: "person-b", ignored: true });
    assert.equal((await fetch(securedBase + "/api/discovery/matches/ignored", {
      method: "POST", headers, body: ignoredBody,
    })).status, 403);
    assert.equal((await fetch(securedBase + "/api/discovery/matches/ignored", {
      method: "POST", headers: ownerHeaders, body: ignoredBody,
    })).status, 200);
    assert.deepEqual((await (await fetch(securedBase +
      "/api/discovery/matches/candidates?sourcePersonId=person-a", { headers: ownerHeaders }))
      .json()).candidates, []);
    assert.deepEqual((await (await fetch(securedBase +
      "/api/discovery/matches/candidates?sourcePersonId=person-a&ignored=1", { headers: ownerHeaders }))
      .json()).candidates.map((person: { id: string }) => person.id), ["person-b"]);
    assert.equal((await fetch(securedBase + "/api/discovery/matches/ignored", {
      method: "POST", headers: ownerHeaders,
      body: JSON.stringify({ sourcePersonId: "person-a", targetArchiveId: "other-archive",
        targetPersonId: "person-b", ignored: false }),
    })).status, 200);
    assert.deepEqual((await (await fetch(securedBase +
      "/api/discovery/matches/candidates?sourcePersonId=person-a", { headers: ownerHeaders }))
      .json()).candidates.map((person: { id: string }) => person.id), ["person-b"]);
    const ignoredArchivePath = "/api/discovery/matches/ignored-archives";
    const archiveIgnoreBody = JSON.stringify({ targetArchiveId: "other-archive", ignored: true });
    assert.equal((await fetch(securedBase + ignoredArchivePath, {
      method: "POST", headers, body: archiveIgnoreBody,
    })).status, 403, "a reader cannot hide another archive");
    assert.equal((await fetch(securedBase + ignoredArchivePath, {
      method: "POST", headers: ownerHeaders,
      body: JSON.stringify({ targetArchiveId: "unrelated-archive", ignored: true }),
    })).status, 409, "a tree without published cards cannot be probed by hiding it");
    assert.equal((await fetch(securedBase + ignoredArchivePath, {
      method: "POST", headers: ownerHeaders, body: archiveIgnoreBody,
    })).status, 200);
    assert.deepEqual((await (await fetch(securedBase +
      "/api/discovery/matches/candidates?sourcePersonId=person-a", { headers: ownerHeaders }))
      .json()).candidates, [], "hiding an archive removes all its automatic suggestions");
    assert.equal((await (await fetch(securedBase +
      "/api/discovery/people?q=Иван", { headers: ownerHeaders }))
      .json()).results.some((person: { archiveId: string }) =>
      person.archiveId === "other-archive"), true,
    "manual discovery remains available after hiding automatic suggestions");
    assert.deepEqual((await (await fetch(securedBase + ignoredArchivePath, {
      headers: ownerHeaders,
    })).json()).archives.map((item: { archiveId: string }) => item.archiveId),
    ["other-archive"]);
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)")
        .get("unrelated-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
        FROM discovery_ignored_archives WHERE archive_id='runtime-test'`).get())?.count, 0,
      "another archive cannot inspect the private dismissal list");
    }, true);
    assert.equal((await fetch(securedBase + ignoredArchivePath, {
      method: "POST", headers: ownerHeaders,
      body: JSON.stringify({ targetArchiveId: "other-archive", ignored: false }),
    })).status, 200);
    assert.deepEqual((await (await fetch(securedBase +
      "/api/discovery/matches/candidates?sourcePersonId=person-a", { headers: ownerHeaders }))
      .json()).candidates.map((person: { id: string }) => person.id), ["person-b"],
    "restoring the archive returns its published candidates");
    const beforeCandidatePages = await otherApp.archive.read();
    const pagedFamily = structuredClone(beforeCandidatePages.family);
    const template = pagedFamily.people.find((person) => person.id === "person-b")!;
    const pageIds = Array.from({ length: 25 }, (_, index) => `similar-${String(index).padStart(2, "0")}`);
    pagedFamily.people.push(...pageIds.map((id, index) => ({
      ...structuredClone(template), id, birth: index === 24 ? "1990" : "1980",
      column: index + 2,
    })));
    const paged = await otherApp.archive.write(pagedFamily, beforeCandidatePages.revision);
    for (const id of pageIds)
      await otherPublication.publish(id, "owner", selectedDiscoveryFields);
    const candidatePath = "/api/discovery/matches/candidates?sourcePersonId=person-a";
    const firstCandidatePage = await fetch(securedBase + candidatePath, { headers: ownerHeaders }).then((response) => response.json());
    assert.equal(firstCandidatePage.candidates.length, 24);
    assert.equal(typeof firstCandidatePage.nextCursor, "string");
    const secondCandidatePage = await fetch(securedBase + candidatePath +
      `&cursor=${encodeURIComponent(firstCandidatePage.nextCursor)}`, { headers: ownerHeaders }).then((response) => response.json());
    assert.equal(secondCandidatePage.nextCursor, null);
    assert.equal(new Set([...firstCandidatePage.candidates, ...secondCandidatePage.candidates]
      .map((person: { id: string }) => person.id)).size, 26,
    "all published names remain reachable beyond the first indexed page");
    assert.equal((await fetch(securedBase + candidatePath + "&cursor=invalid", {
      headers: ownerHeaders,
    })).status, 400);
    const beforeTierFields = await ownerPublication.getFields("person-a");
    assert.ok(beforeTierFields);
    const datedFields = { ...selectedDiscoveryFields, birthYear: true };
    await ownerPublication.publish("person-a", "owner", datedFields);
    for (const id of pageIds) await otherPublication.publish(id, "owner", datedFields);
    // Candidate lookup has an intentional per-client rate limit. Keep this new
    // regression independent of earlier pagination requests in the same suite.
    const tierHeaders = { ...ownerHeaders, "X-Real-IP": "198.51.100.126" };
    const strongResponse = await fetch(securedBase + candidatePath,
      { headers: tierHeaders });
    assert.equal(strongResponse.status, 200);
    const strongPage = await strongResponse.json();
    assert.ok(strongPage.candidates.some((candidate: { id: string }) => candidate.id === "similar-24"),
      "a strong candidate beyond the raw first page reaches the first ranked page");
    assert.ok(strongPage.candidates.findIndex((candidate: { id: string }) => candidate.id === "similar-24") <
      strongPage.candidates.findIndex((candidate: { id: string }) => candidate.id === "similar-00"),
    "published exact name and birth year outrank weak names");
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL enable_seqscan=off");
      const tierPlan = await client.query(`EXPLAIN (FORMAT JSON)
        SELECT person_id FROM discovery_people d
        WHERE replace(lower(coalesce(nullif(d.given_part,''),split_part(d.name,' ',2))),
          'ё','е')='иван'
          AND replace(lower(coalesce(nullif(d.surname_part,''),split_part(d.name,' ',1))),
            'ё','е')='тестов'
          AND coalesce(d.birth_year,'9999')='1990'
        ORDER BY coalesce(d.birth_year,'9999'),d.name COLLATE "C",
          d.archive_id COLLATE "C",d.person_id COLLATE "C" LIMIT 24`);
      assert.match(JSON.stringify(tierPlan.rows), /discovery_people_tier_current/,
        "the exact-name and published-year stream uses its actual B-tree index");
    } finally { await client.query("ROLLBACK"); }
    await ownerPublication.publish("person-a", "owner", beforeTierFields);
    assert.equal((await fetch(securedBase + candidatePath +
      `&cursor=${encodeURIComponent(strongPage.nextCursor)}`, { headers: tierHeaders })).status,
    409, "changing the source publication invalidates its tiered cursor");
    console.log("runtime_discovery_candidate_tiers_ok");
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('drevo.archive_id','other-archive',true)");
      await client.query(`INSERT INTO people(archive_id,id,ordinal,data)
        SELECT 'other-archive','load-'||g,
          (SELECT max(ordinal) FROM people WHERE archive_id='other-archive')+g,
          jsonb_build_object('id','load-'||g,'surname','Нагрузов','name','Даниил',
            'deceased',true,'birth','1900')
        FROM generate_series(1,600) AS g`);
      await client.query(`INSERT INTO published_people(archive_id,person_id,published_at,published_by)
        SELECT 'other-archive','load-'||g,'2026-01-01','owner'
        FROM generate_series(1,600) AS g`);
      assert.equal((await client.query(`SELECT count(*)::int AS count FROM discovery_people
        WHERE person_id LIKE 'load-%'`)).rows[0].count, 600);
      await client.query("SET LOCAL enable_seqscan=off");
      const fuzzyPlan = await client.query(`EXPLAIN (FORMAT JSON)
        SELECT person_id FROM discovery_people
        WHERE given_normalized % 'даниил' AND surname_normalized % 'нагрузов'`);
      assert.match(JSON.stringify(fuzzyPlan.rows), /discovery_people_(given|surname)_trgm/,
        "the typo branch has an executable trigram index plan with 600 published rows");
      const exactPlan = await client.query(`EXPLAIN (FORMAT JSON)
        SELECT person_id FROM discovery_people
        WHERE name_vector @@ to_tsquery('simple','нагрузов & даниил')`);
      assert.match(JSON.stringify(exactPlan.rows), /discovery_people_names/,
        "exact candidate names keep their GIN index path");
      await client.query(`UPDATE discovery_people SET surname_part=NULL,given_part=NULL
        WHERE archive_id='other-archive' AND person_id LIKE 'load-%'`);
      const backfillPlan = await client.query(`EXPLAIN (FORMAT JSON) ${discoveryNamePartsBatch}`,
        ["other-archive","load-200"]);
      assert.match(JSON.stringify(backfillPlan.rows), /discovery_people_pkey/,
        "keyset backfill uses the projection primary key after its cursor");
    } finally {
      await client.query("ROLLBACK");
    }
    await otherApp.archive.write(beforeCandidatePages.family, paged.revision);
    const beforeCrossSource = await app.archive.read();
    const beforeCrossOther = await otherApp.archive.read();
    const beforeCrossFields = await ownerPublication.getFields("person-a");
    assert.ok(beforeCrossFields);
    const crossSource = structuredClone(beforeCrossSource.family);
    crossSource.people.find((person) => person.id === "person-a")!.maidenName = "Старов";
    const crossSourceWrite = await app.archive.write(crossSource, beforeCrossSource.revision);
    const crossOther = structuredClone(beforeCrossOther.family);
    const crossTemplate = crossOther.people.find((person) => person.id === "person-b")!;
    crossOther.people.push({ ...structuredClone(crossTemplate), id: "birth-to-current",
      surname: "Старов", maidenName: "", name: "Иван", birth: "1990", column: 72 });
    crossOther.people.push({ ...structuredClone(crossTemplate), id: "current-to-birth",
      surname: "Другов", maidenName: "Тестов", name: "Иван", birth: "1990", column: 73 });
    const crossOtherWrite = await otherApp.archive.write(crossOther, beforeCrossOther.revision);
    await ownerPublication.publish("person-a", "owner", datedFields);
    for (const id of ["birth-to-current","current-to-birth"])
      await otherPublication.publish(id, "owner", datedFields);
    const crossResponse = await fetch(securedBase + candidatePath,
      { headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.127" } });
    assert.equal(crossResponse.status, 200);
    const crossIds = (await crossResponse.json()).candidates.map((item: { id: string }) => item.id);
    assert.ok(crossIds.includes("birth-to-current") && crossIds.includes("current-to-birth"),
      "both published current/birth surname crossings enter exact-name tiers");
    assert.equal(new Set(crossIds).size, crossIds.length,
      "overlapping published surname roles do not duplicate a first-page candidate");
    await app.archive.write(beforeCrossSource.family, crossSourceWrite.revision);
    await otherApp.archive.write(beforeCrossOther.family, crossOtherWrite.revision);
    await ownerPublication.publish("person-a", "owner", beforeCrossFields);
    console.log("runtime_discovery_candidate_surname_crossing_ok");
    const ownBeforeSignals = await app.archive.read();
    const otherBeforeSignals = await otherApp.archive.read();
    const ownWithRelative = structuredClone(ownBeforeSignals.family);
    const otherWithRelative = structuredClone(otherBeforeSignals.family);
    const ownPerson = ownWithRelative.people.find((person) => person.id === "person-a")!;
    const otherPerson = otherWithRelative.people.find((person) => person.id === "person-a")!;
    ownPerson.birthPlace = "Россия, Свердловская область, Нижний Тагил";
    ownPerson.deathPlace = "Казань";
    const parent = { ...structuredClone(ownPerson), id: "published-parent",
      surname: "Орлов", name: "Пётр", birth: "1960", deceased: true,
      parents: [], column: 50 };
    ownWithRelative.people.push(structuredClone(parent));
    otherWithRelative.people.push(structuredClone(parent));
    ownPerson.parents = [parent.id];
    otherWithRelative.people.push({ ...structuredClone(otherPerson),
      id: "relative-only", surname: "Сидоров", name: "Иван", birth: "1991",
      deceased: true, parents: [parent.id], spouses: ["closed-relative"], column: 51 });
    otherWithRelative.people.push({ ...structuredClone(otherPerson),
      id: "name-typo", surname: "Тестав", name: "Иван", deceased: true,
      parents: [parent.id], column: 52 });
    otherWithRelative.people.push({ ...structuredClone(otherPerson),
      id: "relative-undated-exact", surname: "Тестов", name: "Иван", birth: "",
      deceased: true, parents: [parent.id], column: 57 });
    otherWithRelative.people.push({ ...structuredClone(otherPerson),
      id: "place-match", surname: "Петров", name: "Иван", birth: "1991",
      birthPlace: "Россия, Свердловская область, Нижний Тагил", deceased: true,
      parents: [], column: 54 });
    otherWithRelative.people.push({ ...structuredClone(otherPerson),
      id: "region-only", surname: "Романов", name: "Иван", birth: "1991",
      birthPlace: "Россия, Свердловская область, Екатеринбург", deceased: true,
      parents: [], column: 55 });
    otherWithRelative.people.push({ ...structuredClone(otherPerson),
      id: "death-place-match", surname: "Кузнецов", name: "Иван", birth: "1991",
      deathPlace: "Казань", birthPlace: "", deceased: true,
      parents: [], column: 56 });
    otherWithRelative.people.push({ ...structuredClone(otherPerson),
      id: "closed-relative", surname: "Орлов", name: "Пётр", sex: "f", deceased: true,
      parents: [], spouses: ["relative-only"], column: 53 });
    const ownSignalWrite = await app.archive.write(ownWithRelative, ownBeforeSignals.revision);
    await otherApp.archive.write(otherWithRelative, otherBeforeSignals.revision);
    const relativePath = "/api/discovery/matches/relative-consents";
    const unpublishedRelative = await fetch(securedBase + relativePath + "?personId=person-a",
      { headers: ownerHeaders });
    assert.equal(unpublishedRelative.status, 200);
    assert.deepEqual((await unpublishedRelative.json()).relatives, [],
      "the opt-in control does not reveal an unpublished relative's name");
    await otherPublication.publish("relative-only", "owner");
    await otherPublication.publish("name-typo", "owner");
    await otherPublication.publish("relative-undated-exact", "owner");
    await otherPublication.publish("place-match", "owner");
    await otherPublication.publish("region-only", "owner");
    let sourceRevisionAfterGrandparentFixture = ownSignalWrite.revision;
    await (async () => {
      const beforeGrandSource = await app.archive.read();
      const beforeGrandTarget = await otherApp.archive.read();
      const grandSourceFamily = structuredClone(beforeGrandSource.family);
      const grandTargetFamily = structuredClone(beforeGrandTarget.family);
      const grandSource = grandSourceFamily.people.find((person) => person.id === "person-a")!;
      const grandTemplate = structuredClone(grandSource);
      const grandName = { surname: "Родников", name: "Пётр", birth: "1930",
        deceased: true, parents: [], spouses: [], birthPlace: "", deathPlace: "" };
      grandSource.parents = [...(grandSource.parents || []), "grand-own-parent-a", "grand-own-parent-b"];
      grandSourceFamily.people.push({ ...structuredClone(grandTemplate), ...grandName,
        id: "grand-own-person", column: 300 });
      grandSourceFamily.people.push({ ...structuredClone(grandTemplate),
        id: "grand-own-living", surname: "Скрытый", name: "Предок", deceased: false,
        birth: "1930", death: undefined, parents: [], spouses: [], column: 304 });
      for (const [index,id] of ["grand-own-parent-a","grand-own-parent-b"].entries())
        grandSourceFamily.people.push({ ...structuredClone(grandTemplate),
          id, surname: "Родников", name: `Родитель ${index + 1}`, birth: "1960",
          deceased: true, parents: index === 0 ? ["grand-own-person","grand-own-living"]
            : ["grand-own-person"], spouses: [], column: 301 + index });
      grandTargetFamily.people.push({ ...structuredClone(otherPerson), id: "grand-target",
        surname: "Петров", name: "Иван", birth: "1991", deceased: true,
        birthPlace: "", deathPlace: "", parents: ["grand-other-parent-a","grand-other-parent-b"],
        spouses: [], column: 300 });
      grandTargetFamily.people.push({ ...structuredClone(otherPerson), ...grandName,
        id: "grand-other-person", column: 301 });
      for (const [index,id] of ["grand-other-unique-a","grand-other-unique-b"].entries())
        grandTargetFamily.people.push({ ...structuredClone(otherPerson),
          id, surname: "Другой", name: `Предок ${index + 1}`, birth: "1930",
          deceased: true, parents: [], spouses: [], column: 306 + index });
      for (const [index,id] of ["grand-other-parent-a","grand-other-parent-b"].entries())
        grandTargetFamily.people.push({ ...structuredClone(otherPerson),
          id, surname: "Родников", name: `Родитель ${index + 1}`, birth: "1960",
          deceased: true, parents: ["grand-other-person",`grand-other-unique-${index === 0 ? "a" : "b"}`],
          spouses: [], column: 302 + index });
      await app.archive.write(grandSourceFamily,beforeGrandSource.revision);
      await otherApp.archive.write(grandTargetFamily,beforeGrandTarget.revision);
      const grandOwnPublication = publishedPeopleStore(app.archive.db);
      for (const id of ["grand-own-person","grand-own-parent-a"])
        await grandOwnPublication.publish(id,"owner");
      const hiddenPathPreview = await fetch(securedBase + relativePath + "?personId=person-a",
        { headers: ownerHeaders }).then((response) => response.json());
      assert.equal(hiddenPathPreview.relatives.filter((item: { kind: string }) =>
        item.kind === "grandparent").length,1,
      "an unpublished intermediary and a living ancestor are absent from the preview");
      assert.doesNotMatch(JSON.stringify(hiddenPathPreview),/grand-own-living|Скрытый Предок/);
      await grandOwnPublication.publish("grand-own-parent-b","owner");
      for (const id of ["grand-target","grand-other-person","grand-other-unique-a",
        "grand-other-unique-b","grand-other-parent-a","grand-other-parent-b"])
        await otherPublication.publish(id,"owner");
      const grandSourcePreview = await fetch(securedBase + relativePath + "?personId=person-a",
        { headers: ownerHeaders }).then((response) => response.json());
      const grandTargetPreview = await fetch(otherBase + relativePath + "?personId=grand-target",
        { headers: recipientHeaders }).then((response) => response.json());
      const grandPaths = (preview: { relatives: { kind: string; personId: string;
        relationPath?: [string,string]; enabled: boolean }[] }, relativeId: string) =>
        preview.relatives.filter((item) => item.kind === "grandparent" &&
          item.personId === relativeId);
      const ownGrandPaths = grandPaths(grandSourcePreview,"grand-own-person");
      const otherGrandPaths = grandPaths(grandTargetPreview,"grand-other-person");
      assert.equal(ownGrandPaths.length,2);
      assert.equal(otherGrandPaths.length,2);
      assert.equal(grandTargetPreview.relatives.filter((item: { kind: string }) =>
        item.kind === "grandparent").length,4,
      "two published parents expose all four separately selectable grandparent slots");
      assert.ok([...ownGrandPaths,...otherGrandPaths].every((path) => path.enabled === false),
        "each published two-edge path starts without consent");
      const setGrandConsent = (base: string, requestHeaders: Record<string,string>,
        personId: string, relationPath: [string,string], enabled: boolean) => fetch(base + relativePath, {
          method: "POST", headers: { ...requestHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ personId,relationPath,enabled }),
        });
      const ownGrandPath = ownGrandPaths.map((path) => path.relationPath!);
      const otherGrandPath = otherGrandPaths.map((path) => path.relationPath!);
      assert.equal((await fetch(securedBase + relativePath + "?personId=person-a",
        { headers })).status,403,"a non-owner cannot inspect an unpublished relation path");
      assert.equal((await fetch(securedBase + relativePath, {
        method: "POST", headers: { ...ownerHeaders,"Content-Type": "application/json" },
        body: JSON.stringify({ personId: "person-a", relationId: ownGrandPath[0][0],
          relationPath: ownGrandPath[0], enabled: true }),
      })).status,400,"direct and two-edge consent identities cannot be mixed");
      let grandCall = 0;
      const grandHeaders = () => ({ ...ownerHeaders,
        "X-Real-IP": `198.51.100.${130 + Math.floor(grandCall++ / 10)}` });
      const grandSuggestion = async () => {
        const response = await fetch(securedBase + candidatePath,{ headers: grandHeaders() });
        assert.equal(response.status,200);
        return (await response.json()).candidates.find((item: { id: string }) =>
          item.id === "grand-target") as { reasons: string[] } | undefined;
      };
      assert.equal(await grandSuggestion(),undefined,
        "three public cards on either side do not imply relationship consent");
      assert.equal((await setGrandConsent(securedBase,ownerHeaders,"person-a",ownGrandPath[0],true)).status,200);
      assert.equal(await grandSuggestion(),undefined,"one-sided grandparent consent is not evidence");
      assert.equal((await setGrandConsent(otherBase,recipientHeaders,"grand-target",otherGrandPath[0],true)).status,200);
      assert.ok((await grandSuggestion())?.reasons.some((reason) => reason.includes("деда или бабушки")),
        "bilateral published grandparent and close birth years find a changed surname");
      assert.equal((await setGrandConsent(securedBase,ownerHeaders,"person-a",ownGrandPath[1],true)).status,200);
      assert.equal((await setGrandConsent(otherBase,recipientHeaders,"grand-target",otherGrandPath[1],true)).status,200);
      assert.equal((await setGrandConsent(securedBase,ownerHeaders,"person-a",ownGrandPath[0],false)).status,200);
      assert.ok(await grandSuggestion(),"revoking one of two consented paths preserves the other");
      assert.equal((await setGrandConsent(otherBase,recipientHeaders,"grand-target",otherGrandPath[0],false)).status,200);
      assert.ok(await grandSuggestion(),"two paths to the same ancestor deduplicate without losing evidence");
      assert.equal((await setGrandConsent(otherBase,recipientHeaders,"grand-target",otherGrandPath[1],false)).status,200);
      assert.equal(await grandSuggestion(),undefined,"removing the last bilateral path removes evidence");
      const enableLastPath = async () => {
        assert.equal((await setGrandConsent(securedBase,ownerHeaders,
          "person-a",ownGrandPath[1],true)).status,200);
        assert.equal((await setGrandConsent(otherBase,recipientHeaders,
          "grand-target",otherGrandPath[1],true)).status,200);
      };
      await enableLastPath();
      const grandNameKey = String((await matchDb.prepare("", `SELECT relative_name_key
        FROM discovery_grandparent_consents WHERE archive_id=? AND person_id=?
          AND first_relation_id=? AND second_relation_id=?`)
        .get("runtime-test","person-a",...ownGrandPath[1]))?.relative_name_key);
      await client.query("BEGIN");
      try {
        await client.query("SET LOCAL enable_seqscan=off");
        const plan = await client.query(`EXPLAIN (FORMAT JSON)
          SELECT c.archive_id,c.person_id FROM discovery_candidate_relative_consents c
          JOIN discovery_people d ON d.archive_id=c.archive_id AND d.person_id=c.person_id
          WHERE c.kind='grandparent' AND c.relative_name_key=$1
            AND d.given_part IS NOT NULL LIMIT 24`,[grandNameKey]);
        assert.match(JSON.stringify(plan.rows),/discovery_grandparent_consents_lookup/,
          "the consented two-edge clue uses its indexed name lookup");
      } finally { await client.query("ROLLBACK"); }
      await runDiscoveryBackfill();
      assert.ok(await grandSuggestion(),
        "an administrative rebuild preserves only the already explicit two-edge consent");
      await client.query("BEGIN");
      try {
        await client.query("SELECT set_config('drevo.archive_id','other-archive',true)");
        assert.equal((await client.query(`SELECT 1 FROM relations
          WHERE archive_id='other-archive' AND id=$1 FOR UPDATE`,
        [otherGrandPath[1][0]])).rowCount,1);
        const busyPath = await fetch(securedBase + candidatePath,{ headers: grandHeaders() });
        assert.equal(busyPath.status,409,"contended cross-archive path fails closed before delivery");
        assert.equal(JSON.stringify(await busyPath.json()).includes("grand-target"),false);
      } finally { await client.query("ROLLBACK"); }
      await matchDb.transaction(async () => {
        await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("runtime-test");
        assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count FROM relations
          WHERE archive_id='other-archive'`).get())?.count,0,
        "a failed target-path lock never leaves another archive visible to the source tenant");
      },true);
      assert.equal((await setGrandConsent(securedBase,ownerHeaders,"person-a",
        otherGrandPath[1],true)).status,404,
      "the source owner cannot opt into a relation ID from the target archive");
      assert.ok(await grandSuggestion(),"a new request after NOWAIT rollback uses source scope");
      const sourceFields = await grandOwnPublication.getFields("person-a");
      assert.ok(sourceFields);
      for (const { store,id } of [
        { store: grandOwnPublication,id: "person-a" },
        { store: grandOwnPublication,id: "grand-own-parent-b" },
        { store: grandOwnPublication,id: "grand-own-person" },
        { store: otherPublication,id: "grand-target" },
        { store: otherPublication,id: "grand-other-parent-b" },
        { store: otherPublication,id: "grand-other-person" },
      ]) {
        await store.unpublish(id);
        if (id === "person-a")
          assert.equal((await fetch(securedBase + candidatePath,
            { headers: grandHeaders() })).status,404);
        else assert.equal(await grandSuggestion(),undefined);
        await store.publish(id,"owner",id === "person-a" ? sourceFields : undefined);
        assert.equal(await grandSuggestion(),undefined,
          "republishing any one of the three cards on either side does not restore consent");
        await enableLastPath();
        assert.ok(await grandSuggestion(),"fresh bilateral consent restores only the selected clue");
      }
      const sourceEdgeBefore = await app.archive.read();
      const sourceWithoutSecondEdge = structuredClone(sourceEdgeBefore.family);
      sourceWithoutSecondEdge.people.find((person) => person.id === "grand-own-parent-b")!
        .parents = [];
      const sourceEdgeWrite = await app.archive.write(sourceWithoutSecondEdge,
        sourceEdgeBefore.revision);
      assert.equal(await grandSuggestion(),undefined,
        "removing the parent-to-grandparent edge revokes that exact path");
      const sourceEdgeRestored = await app.archive.write(sourceEdgeBefore.family,
        sourceEdgeWrite.revision);
      assert.equal(await grandSuggestion(),undefined,"restoring an edge does not restore consent");
      await enableLastPath();
      const targetEdgeBefore = await otherApp.archive.read();
      const targetWithoutFirstEdge = structuredClone(targetEdgeBefore.family);
      targetWithoutFirstEdge.people.find((person) => person.id === "grand-target")!
        .parents = ["grand-other-parent-a"];
      const targetEdgeWrite = await otherApp.archive.write(targetWithoutFirstEdge,
        targetEdgeBefore.revision);
      assert.equal(await grandSuggestion(),undefined,
        "removing the focal-to-parent edge revokes that exact path");
      const targetEdgeRestored = await otherApp.archive.write(targetEdgeBefore.family,
        targetEdgeWrite.revision);
      assert.equal(await grandSuggestion(),undefined,"restoring a second edge does not restore consent");
      await enableLastPath();
      let latestSourceRevision = sourceEdgeRestored.revision;
      let latestTargetRevision = targetEdgeRestored.revision;
      for (const { archive,id } of [
        { archive: app.archive,id: "person-a" },
        { archive: app.archive,id: "grand-own-parent-b" },
        { archive: otherApp.archive,id: "grand-other-person" },
      ]) {
        const beforeRename = await archive.read();
        const renamed = structuredClone(beforeRename.family);
        renamed.people.find((person) => person.id === id)!.name = "Новое имя";
        const renameWrite = await archive.write(renamed,beforeRename.revision);
        assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
          FROM discovery_grandparent_consents WHERE archive_id=? AND person_id=?`)
          .get(id === "grand-other-person" ? "other-archive" : "runtime-test",
            id === "grand-other-person" ? "grand-target" : "person-a"))?.count,0,
        "editing any published name in the selected path deletes its old opt-in");
        const restored = await archive.write(beforeRename.family,renameWrite.revision);
        if (archive === app.archive) latestSourceRevision = restored.revision;
        else latestTargetRevision = restored.revision;
        assert.equal(await grandSuggestion(),undefined,
          "returning to the old spelling still requires explicit consent");
        await enableLastPath();
      }
      assert.ok(await grandSuggestion());
      sourceRevisionAfterGrandparentFixture =
        (await app.archive.write(beforeGrandSource.family,latestSourceRevision)).revision;
      await otherApp.archive.write(beforeGrandTarget.family,latestTargetRevision);
      console.log("runtime_discovery_grandparent_consent_paths_ok");
    })();
    // Earlier scenarios deliberately spend the normal per-client search budget.
    const signalHeaders = { ...ownerHeaders, "X-Real-IP": "198.51.100.88" };
    const signalIds = async () => {
      const response = await fetch(securedBase + candidatePath, { headers: signalHeaders });
      assert.equal(response.status, 200, "the candidate page must be available to the owner");
      return (await response.json()).candidates as {
        id: string; reasons: string[]; conflicts: string[];
      }[];
    };
    assert.equal((await signalIds()).some((item) => item.id === "relative-only"), false,
      "a private relative cannot create a cross-archive hint");
    assert.ok((await signalIds()).some((item) => item.id === "name-typo" &&
      item.reasons.some((reason) => reason.includes("опечатка"))),
    "a typo in a published surname is found through the trigram index");
    assert.ok((await signalIds()).some((item) => item.id === "place-match" &&
      item.reasons.some((reason) => reason.includes("Место рождения"))),
    "the indexed place and year branch can suggest a changed surname");
    assert.equal((await signalIds()).some((item) => item.id === "region-only"), false,
      "a shared region without a shared settlement is not a candidate clue");
    const deathHeaders = { ...ownerHeaders, "X-Real-IP": "198.51.100.89" };
    const deathCandidates = async () => {
      const response = await fetch(securedBase + candidatePath, { headers: deathHeaders });
      assert.equal(response.status, 200);
      return (await response.json()).candidates as { id: string; reasons: string[] }[];
    };
    assert.equal((await deathCandidates()).some((item) => item.id === "death-place-match"), false,
      "an unpublished death settlement is not searchable");
    await otherPublication.publish("death-place-match", "owner", {
      birthSurname: false, birthYear: true, deathYear: true,
      birthPlace: true, deathPlace: false,
    });
    assert.equal((await deathCandidates()).some((item) => item.id === "death-place-match"), false,
      "a death settlement withheld from publication cannot create a suggestion");
    await otherPublication.publish("death-place-match", "owner");
    assert.ok((await deathCandidates()).some((item) => item.id === "death-place-match" &&
      item.reasons.includes("Место смерти совпадает")),
    "the second indexed place branch finds a changed surname by opt-in death settlement and birth year");
    await otherPublication.unpublish("death-place-match");
    assert.equal((await deathCandidates()).some((item) => item.id === "death-place-match"), false,
      "unpublishing removes the death-settlement suggestion immediately");
    const beforeBothPlaces = await otherApp.archive.read();
    const bothPlaces = structuredClone(beforeBothPlaces.family);
    const bothPlaceIds = Array.from({ length: 25 }, (_, index) =>
      `both-places-${String(index).padStart(2, "0")}`);
    bothPlaces.people.push(...bothPlaceIds.map((id, index) => ({
      ...structuredClone(otherPerson), id, surname: "Кузнецов", name: "Иван",
      birth: "1991", birthPlace: "Нижний Тагил", deathPlace: "Казань",
      deceased: true, parents: [], column: 60 + index,
    })));
    const bothPlaceWrite = await otherApp.archive.write(bothPlaces, beforeBothPlaces.revision);
    for (const id of bothPlaceIds) await otherPublication.publish(id, "owner");
    const pages: { id: string }[] = [];
    let placeCursor: string | null = null;
    for (let pageNumber = 0; pageNumber < 4; pageNumber++) {
      const pageUrl: string = securedBase + candidatePath + (placeCursor
        ? `&cursor=${encodeURIComponent(placeCursor)}` : "");
      const response: Response = await fetch(pageUrl, { headers: deathHeaders });
      assert.equal(response.status, 200);
      const body = await response.json() as { candidates: { id: string }[]; nextCursor: string | null };
      pages.push(...body.candidates);
      if (pageNumber === 0) {
        assert.equal(body.candidates.length, 24);
        assert.equal(typeof body.nextCursor, "string");
      }
      placeCursor = body.nextCursor;
      if (!placeCursor) break;
    }
    assert.equal(placeCursor, null, "two indexed place branches finish within bounded pages");
    assert.equal(new Set(pages.map((person) => person.id)).size, pages.length,
      "UNION deduplicates cards matching both birth and death places before pagination");
    assert.equal(pages.filter((person) => bothPlaceIds.includes(person.id)).length, 25,
      "a double-matched card beyond the first page remains reachable exactly once");
    await otherApp.archive.write(beforeBothPlaces.family,
      bothPlaceWrite.revision);
    await publishedPeopleStore(app.archive.db).publish(parent.id, "owner");
    await otherPublication.publish(parent.id, "owner");
    const ownRelative = await fetch(securedBase + relativePath + "?personId=person-a",
      { headers: ownerHeaders }).then((response) => response.json());
    const otherRelative = await fetch(otherBase + relativePath + "?personId=name-typo",
      { headers: recipientHeaders }).then((response) => response.json());
    const ownRelationId = ownRelative.relatives.find((item: { personId: string }) =>
      item.personId === parent.id)?.relationId;
    const otherRelationId = otherRelative.relatives.find((item: { personId: string }) =>
      item.personId === parent.id)?.relationId;
    assert.ok(ownRelationId && otherRelationId, "only already published relatives are selectable");
    const setRelativeConsent = async (base: string, headers: Record<string,string>,
      personId: string, relationId: string, enabled: boolean) => fetch(base + relativePath, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ personId, relationId, enabled }),
      });
    assert.equal((await setRelativeConsent(securedBase,ownerHeaders,
      "person-a",ownRelationId,true)).status, 200);
    assert.equal((await app.archive.db.prepare("", `SELECT birth_year FROM discovery_people
      WHERE archive_id=? AND person_id=?`).get("runtime-test","person-a"))?.birth_year,
    "1990", "the source has a published year for the relative exclusion boundary");
    const undatedRelative = await fetch(otherBase + relativePath +
      "?personId=relative-undated-exact", { headers: recipientHeaders })
      .then((response) => response.json());
    const undatedRelationId = undatedRelative.relatives.find((item: { personId: string }) =>
      item.personId === parent.id)?.relationId;
    assert.ok(undatedRelationId);
    assert.equal((await setRelativeConsent(otherBase,recipientHeaders,
      "relative-undated-exact",undatedRelationId,true)).status, 200);
    assert.equal((await otherApp.archive.db.prepare("", `SELECT birth_year FROM discovery_people
      WHERE archive_id=? AND person_id=?`).get("other-archive","relative-undated-exact"))?.birth_year,
    null, "the target has no published birth year");
    const undatedResponse = await fetch(securedBase + candidatePath,
      { headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.128" } });
    assert.equal(undatedResponse.status, 200);
    assert.ok((await undatedResponse.json()).candidates.some(
      (item: { id: string }) => item.id === "relative-undated-exact"),
    "a matched relative clue cannot hide an exact-role candidate with unknown birth year");
    console.log("runtime_discovery_candidate_unknown_year_ok");
    assert.equal((await signalIds()).find((item) => item.id === "name-typo")?.reasons
      .some((reason) => reason.includes("родителя")), false,
    "one-sided relation consent does not reveal a shared relative");
    assert.equal((await setRelativeConsent(otherBase,recipientHeaders,
      "name-typo",otherRelationId,true)).status, 200);
    assert.equal((await signalIds()).find((item) => item.id === "name-typo")?.reasons
      .some((reason) => reason.includes("родителя")), true,
    "bilateral explicit relation consent adds explainable evidence");
    const changedSurnameRelation = await fetch(otherBase + relativePath +
      "?personId=relative-only", { headers: recipientHeaders }).then((response) => response.json());
    const changedSurnameRelationId = changedSurnameRelation.relatives.find(
      (item: { personId: string }) => item.personId === parent.id)?.relationId;
    assert.ok(changedSurnameRelationId);
    assert.equal((await signalIds()).some((item) => item.id === "relative-only"), false,
      "one-sided consent cannot retrieve a changed-surname candidate");
    assert.equal((await setRelativeConsent(otherBase,recipientHeaders,
      "relative-only",changedSurnameRelationId,true)).status, 200);
    const changedSurnameHint = (await signalIds()).find((item) => item.id === "relative-only");
    assert.ok(changedSurnameHint?.reasons.some((reason) => reason.includes("родителя")),
      "an indexed bilateral relative plus published given name and close year finds a changed surname");
    assert.ok(changedSurnameHint?.conflicts.includes("Указанные фамилии различаются"));
    const rankedSignalIds = (await signalIds()).map((item) => item.id);
    assert.ok(rankedSignalIds.indexOf("relative-only") >= 0 &&
      rankedSignalIds.indexOf("relative-only") < rankedSignalIds.indexOf("person-b"),
    "bilateral close-relative evidence precedes exact-name evidence in the tier contract");
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL enable_seqscan=off");
      const relativePlan = await client.query(`EXPLAIN (FORMAT JSON)
        SELECT target.person_id FROM discovery_relative_consents own
        JOIN discovery_relative_consents target ON target.kind=own.kind
          AND target.relative_name_key=own.relative_name_key
        WHERE own.archive_id='runtime-test' AND own.person_id='person-a'
          AND target.archive_id='other-archive'`);
      assert.match(JSON.stringify(relativePlan.rows), /discovery_relative_consents_lookup/,
        "the consented-relative shortlist has an executable B-tree lookup");
    } finally { await client.query("ROLLBACK"); }
    const beforeRelativePages = await otherApp.archive.read();
    const relativePageFamily = structuredClone(beforeRelativePages.family);
    const relativePageIds = Array.from({ length: 26 }, (_, index) =>
      `relative-sort-${String(index).padStart(2,"0")}`);
    relativePageIds.splice(0,4,"relative-sort-A","relative-sort-a",
      "relative-sort-Ё","relative-sort-я");
    relativePageFamily.people.push(...relativePageIds.map((id, index) => ({
      ...structuredClone(otherPerson), id, surname: "Сидоров", name: "Иван",
      birth: "1991", deceased: true, parents: [parent.id], column: 100 + index,
    })));
    const relativePageWrite = await otherApp.archive.write(relativePageFamily,
      beforeRelativePages.revision);
    for (const id of relativePageIds) {
      await otherPublication.publish(id,"owner");
      const selectable = await fetch(otherBase + relativePath +
        `?personId=${encodeURIComponent(id)}`, { headers: recipientHeaders })
        .then((response) => response.json());
      const relationId = selectable.relatives.find((item: { personId: string }) =>
        item.personId === parent.id)?.relationId;
      assert.ok(relationId);
      assert.equal((await setRelativeConsent(otherBase,recipientHeaders,
        id,relationId,true)).status,200);
    }
    const relativePageHeaders = { ...ownerHeaders, "X-Real-IP": "198.51.100.129" };
    const allRelativePageIds: string[] = [];
    let relativePageCursor: string | null = null;
    for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
      const response: Response = await fetch(securedBase + candidatePath +
        (relativePageCursor ? `&cursor=${encodeURIComponent(relativePageCursor)}` : ""),
      { headers: relativePageHeaders });
      assert.equal(response.status,200);
      const body = await response.json() as { candidates: { id: string }[];
        nextCursor: string | null };
      allRelativePageIds.push(...body.candidates.map((item) => item.id));
      if (pageNumber === 0) assert.equal(body.candidates.length,24);
      relativePageCursor = body.nextCursor;
      if (!relativePageCursor || relativePageIds.every((id) =>
        allRelativePageIds.includes(id))) break;
    }
    const foundRelativePageIds = allRelativePageIds.filter((id) =>
      relativePageIds.includes(id));
    assert.equal(new Set(foundRelativePageIds).size,relativePageIds.length,
      "relative keyset reaches each consented Unicode and mixed-case ID once");
    assert.deepEqual(foundRelativePageIds,
      [...relativePageIds].sort((left,right) =>
        Buffer.compare(Buffer.from(left,"utf8"),Buffer.from(right,"utf8"))),
    "the relative cursor uses the same C byte order as its SQL ORDER BY");
    const afterRelativePages = await otherApp.archive.write(beforeRelativePages.family,
      relativePageWrite.revision);
    console.log("runtime_discovery_candidate_relative_keyset_ok");

    assert.equal((await setRelativeConsent(otherBase,recipientHeaders,
      "relative-only",changedSurnameRelationId,false)).status, 200);
    assert.equal((await signalIds()).some((item) => item.id === "relative-only"), false,
      "revoking that relation removes its sole shortlist path");
    const originalRelativeName = String((await otherApp.archive.db.prepare("",
      `SELECT name FROM discovery_people WHERE archive_id=? AND person_id=?`)
      .get("other-archive",parent.id))?.name);
    await otherApp.archive.db.prepare("", `UPDATE discovery_people SET name=?
      WHERE archive_id=? AND person_id=?`).run("Иное имя", "other-archive", parent.id);
    assert.equal((await signalIds()).find((item) => item.id === "name-typo")?.reasons
      .some((reason) => reason.includes("родителя")), false,
    "a published relative's name change incrementally refreshes only its consented clue");
    await otherApp.archive.db.prepare("", `UPDATE discovery_people SET name=?
      WHERE archive_id=? AND person_id=?`).run(originalRelativeName, "other-archive", parent.id);
    assert.equal((await signalIds()).find((item) => item.id === "name-typo")?.reasons
      .some((reason) => reason.includes("родителя")), true);
    await runDiscoveryBackfill();
    assert.equal((await signalIds()).find((item) => item.id === "name-typo")?.reasons
      .some((reason) => reason.includes("родителя")), true,
    "the administrative index rebuild preserves only pre-existing relation consent");
    assert.equal((await setRelativeConsent(otherBase,recipientHeaders,
      "name-typo",otherRelationId,false)).status, 200);
    assert.equal((await signalIds()).find((item) => item.id === "name-typo")?.reasons
      .some((reason) => reason.includes("родителя")), false,
    "completed relation revocation removes the evidence immediately");
    console.log("runtime_discovery_relative_consent_ok");
    const revocableRequest = await fetch(securedBase + "/api/discovery/matches", {
      method: "POST", headers: manualHeaders,
      body: JSON.stringify({ sourcePersonId: parent.id, targetArchiveId: "other-archive",
        targetPersonId: parent.id }),
    });
    assert.equal(revocableRequest.status, 200);
    const revocableId = (await revocableRequest.json()).match.id as string;
    const revocablePath = `/api/discovery/matches/${revocableId}`;
    const revocableReview = (await (await fetch(otherBase + "/api/discovery/matches", {
      headers: recipientHeaders,
    })).json()).matches.find((item: { id: string }) => item.id === revocableId);
    assert.ok(revocableReview?.reviewToken);
    assert.equal((await fetch(otherBase + revocablePath, {
      method: "PATCH", headers: recipientHeaders,
      body: JSON.stringify({ decision: "accept", reviewToken: revocableReview.reviewToken,
        note: "Сравнены открытые карточки" }),
    })).status, 200);
    await verifyRevocableDecisionNote(matchDb,revocableId,securedBase,revocablePath,manualHeaders);
    const revocableSharePath = revocablePath + "/card-share";
    const revocablePreview = await fetch(securedBase + revocableSharePath, { headers: manualHeaders })
      .then((response) => response.json());
    assert.equal(revocablePreview.available.birth, "1960");
    assert.equal((await fetch(securedBase + revocableSharePath, {
      method: "PUT", headers: { ...manualHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: ["birth"], previewToken: revocablePreview.previewToken,
        recipientArchiveId: revocablePreview.recipientArchiveId, durationDays: 7 }),
    })).status, 200);
    assert.equal((await app.archive.db.prepare("", `UPDATE discovery_linked_card_grants
      SET expires_at=NULL WHERE grantor_archive_id='runtime-test'
        AND left_person_id=? AND right_person_id=?`).run(parent.id,parent.id)).changes, 1);
    await client.query(readFileSync(new URL("../../ops/postgres/063_discovery_card_expiry.sql", import.meta.url), "utf8"));
    assert.equal((await client.query(`SELECT count(*)::int AS count
      FROM discovery_linked_card_grants WHERE left_person_id=$1 AND right_person_id=$2
        AND expires_at IS NULL`, [parent.id,parent.id])).rows[0].count, 1,
    "reapplying 063 never shortens a legacy until-revoked scalar consent");
    const legacyCardResponse = await fetch(securedBase + revocableSharePath, {
      headers: manualHeaders,
    });
    assert.equal(legacyCardResponse.status, 200,
      "the grantor can still manage a legacy scalar consent");
    assert.equal((await legacyCardResponse.json()).outgoing.expiresAt, null,
      "the API labels a legacy scalar grant as valid until revoked");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("other-archive");
      assert.equal((await matchDb.prepare("", `SELECT fields->>'birth' AS birth
        FROM discovery_linked_card_grants WHERE grantor_archive_id='runtime-test'
          AND left_person_id=? AND right_person_id=?`).get(parent.id,parent.id))?.birth,
        "1960", "the recipient's SQL RLS keeps a legacy NULL grant readable until revoke");
    }, true);
    assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
      FROM discovery_linked_card_grants WHERE left_person_id=? AND right_person_id=?`)
      .get(parent.id,parent.id))?.count, 1);
    const publicParentPath = `/api/discovery/people/runtime-test/${parent.id}`;
    const linkedPublicParent = await fetch(securedBase + publicParentPath, { headers });
    assert.equal(linkedPublicParent.status, 200);
    assert.equal(linkedPublicParent.headers.get("cache-control"), "private, no-store");
    assert.equal((await linkedPublicParent.json()).linkedCards.length, 1);
    let linkedReached!: () => void, releaseLinked!: () => void;
    const linkedReady = new Promise<void>((resolve) => { linkedReached = resolve; });
    const linkedGate = new Promise<void>((resolve) => { releaseLinked = resolve; });
    const linkedEndpoint = discoveryPeopleHttp(app.archive.db, discoveryAuth, undefined, undefined,
      async () => { linkedReached(); await linkedGate; });
    const linkedServer = createServer((req, res) => {
      void linkedEndpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => linkedServer.listen(0, "127.0.0.1", resolve));
    const linkedPort = (linkedServer.address() as { port: number }).port;
    const pausedLinked = fetch(`http://127.0.0.1:${linkedPort}${publicParentPath}`,
      { headers: { ...headers, "X-Real-IP": "203.0.113.14" } });
    let revokeLinked: Promise<Response> | undefined;
    try {
      await Promise.race([linkedReady,
        pausedLinked.then(() => { throw new Error("Linked discovery detail sent before delivery barrier"); }),
        new Promise<never>((_, reject) => setTimeout(() =>
          reject(new Error("Linked discovery detail did not reach delivery barrier")), 30_000)),
      ]);
      revokeLinked = fetch(securedBase + revocablePath, {
        method: "PATCH", headers: { ...manualHeaders, "X-Real-IP": "203.0.113.15" },
        body: JSON.stringify({ decision: "revoke" }),
      });
      const earlyRevoke = await Promise.race([
        revokeLinked.then((response) => `completed ${response.status}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 300)),
      ]);
      assert.equal(earlyRevoke, "pending",
        "unlinking waits until a linked public card finishes delivery");
      releaseLinked();
      const deliveredLinked = await pausedLinked;
      assert.equal(deliveredLinked.status, 200);
      assert.equal((await deliveredLinked.json()).linkedCards.length, 1);
      assert.equal((await revokeLinked).status, 200);
    } finally {
      releaseLinked();
      await pausedLinked.catch(() => {});
      await revokeLinked?.catch(() => {});
      await new Promise<void>((resolve) => linkedServer.close(() => resolve()));
    }
    assert.deepEqual((await fetch(securedBase + publicParentPath, { headers })
      .then((response) => response.json())).linkedCards, []);
    console.log("runtime_discovery_linked_detail_revocation_ok");
    assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
      FROM discovery_linked_card_grants WHERE left_person_id=? AND right_person_id=?`)
      .get(parent.id,parent.id))?.count, 0,
    "manually revoking the match removes its extra-field grant atomically");
    assert.equal((await fetch(securedBase + revocableSharePath, {
      headers: manualHeaders,
    })).status, 404, "the former grantor cannot reopen a revoked linked card");
    assert.equal((await fetch(securedBase + revocablePath, {
      method: "PATCH", headers: manualHeaders, body: JSON.stringify({ decision: "revoke" }),
    })).status, 200, "repeating a revocation is idempotent");
    const revokedAudit = await matchDb.prepare("", `SELECT status,revoked_by,decision_review_token
      FROM discovery_match_requests WHERE id=?`).get(revocableId);
    assert.equal(revokedAudit?.status, "revoked");
    assert.equal(revokedAudit?.revoked_by, "owner");
    assert.equal(revokedAudit?.decision_review_token, revocableReview.reviewToken);
    await verifyRevokedDecisionNote(matchDb,revocableId,securedBase,manualHeaders);
    assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count FROM discovery_linked_pairs
      WHERE left_person_id=? AND right_person_id=?`).get(parent.id,parent.id))?.count, 0,
    "manual revocation removes the public transition immediately");
    const revokedPublicParent = await fetch(securedBase + publicParentPath, { headers });
    assert.equal(revokedPublicParent.status, 200, "the still-published card remains public");
    assert.equal(revokedPublicParent.headers.get("cache-control"), "private, no-store");
    assert.deepEqual((await revokedPublicParent.json()).linkedCards, [],
      "a fresh public GET cannot return a revoked linked-card transition");
    const relativeHint = (await signalIds()).find((item) => item.id === "relative-only");
    assert.equal(relativeHint, undefined,
      "publishing both people does not opt their relationship into candidate hints");
    const candidateDelivery = async (change: () => Promise<void>) => {
      let reached!: () => void, resume!: () => void;
      const ready = new Promise<void>((resolve) => { reached = resolve; });
      const gate = new Promise<void>((resolve) => { resume = resolve; });
      const pause = async () => { reached(); await gate; };
      const endpoint = discoveryMatchesHttp({ archive: app!.archive, auth: discoveryAuth,
        publicOrigin: process.env.PUBLIC_ORIGIN,
        beforeCandidateDelivery: pause });
      const server = createServer((req, res) => {
        void endpoint(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
          .catch((error) => { res.destroy(error); });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = (server.address() as { port: number }).port;
      const request = fetch(`http://127.0.0.1:${port}${candidatePath}`, {
        headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.227" },
      });
      try {
        await Promise.race([
          ready,
          request.then(() => { throw new Error("Candidates sent before the delivery barrier"); }),
          new Promise<never>((_, reject) => {
            const timer = setTimeout(() => reject(new Error("Candidates did not reach delivery barrier")), 30_000);
            timer.unref();
          }),
        ]);
        await change();
        resume();
        return await request;
      } finally {
        resume();
        await request.catch(() => {});
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    };
    const unchangedCandidates = await candidateDelivery(async () => {});
    assert.equal(unchangedCandidates.status, 200);
    const unchangedPage = await unchangedCandidates.json();
    assert.equal(unchangedPage.truncated, false);
    assert.equal(unchangedPage.nextCursor, null);
    assert.ok(unchangedPage.candidates.some((item: { id: string }) =>
      item.id === "name-typo"), "unchanged published candidates remain available");
    assert.equal((await setRelativeConsent(otherBase,recipientHeaders,
      "name-typo",otherRelationId,true)).status, 200);
    const revokedRelativeDelivery = await candidateDelivery(async () => {
      assert.equal((await setRelativeConsent(otherBase,recipientHeaders,
        "name-typo",otherRelationId,false)).status, 200);
    });
    assert.equal(revokedRelativeDelivery.status, 409,
      "a completed relation-consent withdrawal before delivery cannot leak its evidence");
    assert.equal((await revokedRelativeDelivery.json()).candidates, undefined);
    const revokedCandidateDelivery = await candidateDelivery(async () => {
      await otherPublication.unpublish("name-typo");
    });
    assert.equal(revokedCandidateDelivery.status, 409,
      "withdrawing a candidate after ranking prevents delivery of its old card");
    assert.equal((await revokedCandidateDelivery.json()).candidates, undefined);
    await otherPublication.publish("name-typo", "owner");
    const publicSearchHeaders = { ...headers, "X-Real-IP": "198.51.100.211" };
    const publicParentResults = async () => {
      const response = await fetch(securedBase +
        `/api/discovery/people?q=${encodeURIComponent("Орлов")}`, { headers: publicSearchHeaders });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      return (await response.json()).results as { archiveId: string; id: string }[];
    };
    assert.equal((await publicParentResults()).some((item) =>
      item.archiveId === "other-archive" && item.id === parent.id), true);
    assert.equal((await setRelativeConsent(otherBase,recipientHeaders,
      "name-typo",otherRelationId,true)).status, 200);
    await otherPublication.unpublish(parent.id);
    assert.equal((await otherApp.archive.db.prepare("", `SELECT count(*)::int AS count
      FROM discovery_relative_consents WHERE archive_id=? AND person_id=?`)
      .get("other-archive","name-typo"))?.count, 0,
    "unpublishing the named relative cascades its separately consented clue");
    assert.equal((await publicParentResults()).some((item) =>
      item.archiveId === "other-archive" && item.id === parent.id), false,
    "a fresh indexed search cannot return a withdrawn publication");
    assert.equal((await signalIds()).some((item) => item.id === "relative-only"), false,
      "withdrawing a published parent never reveals a relationship hint");
    await app.archive.write(ownBeforeSignals.family, sourceRevisionAfterGrandparentFixture);
    await otherApp.archive.write(otherBeforeSignals.family, afterRelativePages.revision);
    await otherPublication.unpublish("person-a");
    await otherPublication.unpublish("person-b");
    await verifyWithdrawnDecisionNotes(matchDb,matchBody.match.id,rejectedId,
      otherBase,archiveAdminHeaders);
    assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
      FROM discovery_branch_grants WHERE left_person_id='person-a'
        AND right_person_id='person-a'`).get())?.count, 0,
      "unpublishing a linked root atomically removes both branch grants");
    assert.equal((await fetch(securedBase + branchPath, { headers: {
      ...ownerHeaders, "X-Real-IP": "198.51.100.210",
    } })).status, 404,
      "a revoked link cannot reopen the previously granted branch");
    assert.equal((await fetch(securedBase + `${branchPath}/options/branch-parent-a`, {
      headers: { ...ownerHeaders, "X-Real-IP": "198.51.100.183" },
    })).status, 404,
    "a revoked link cannot resume a previously chosen branch path");
    assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
      FROM discovery_linked_card_grants WHERE grantor_archive_id='runtime-test'`).get())?.count, 0,
    "removing either publication revokes the extra-field grant in the same transaction");
    assert.equal((await fetch(securedBase + cardSharePath, { headers: ownerHeaders })).status, 404,
      "a revoked match cannot be used to read the old card snapshot");
    await runDiscoveryBackfill();
    assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count
      FROM discovery_linked_card_grants WHERE grantor_archive_id='runtime-test'`).get())?.count, 0,
    "backfill does not resurrect grants after publication revocation");
    assert.deepEqual((await (await fetch(securedBase + "/api/discovery/people/runtime-test/person-a", {
      headers,
    })).json()).linkedCards, [], "revoking either publication removes the transition");
    assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count FROM discovery_linked_pairs
      WHERE left_archive_id='other-archive' AND right_archive_id='runtime-test'`).get())?.count, 0,
    "revocation removes the minimal public transition in the same transaction");
    assert.equal((await fetch(securedBase + "/api/discovery/matches", { headers: ownerHeaders })
      .then((response) => response.json())).matches[0].status, "revoked",
      "revoking either publication closes a confirmed cross-archive match");
    assert.equal(
      (await fetch(securedBase + "/api/discovery/people/other-archive/person-a", { headers })).status,
      404,
      "revocation removes the global detail in the same transaction",
    );
    assert.deepEqual((await (await fetch(securedBase +
      "/api/discovery/matches/candidates?sourcePersonId=person-a", { headers: ownerHeaders }))
      .json()).candidates, [], "revocation must remove the candidate immediately");
    await publishedPeopleStore(app.archive.db).unpublish("person-a");
    const rootAfterMatch = await app.archive.read();
    const restoredRoot = structuredClone(rootAfterMatch.family);
    restoredRoot.people[0].deceased = false;
    await app.archive.write(restoredRoot, rootAfterMatch.revision);
    const afterDiscovery = await otherApp.archive.read();
    const restoredFamily = structuredClone(afterDiscovery.family);
    restoredFamily.people[0].deceased = false;
    await otherApp.archive.write(restoredFamily, afterDiscovery.revision);
    const specialSourceId = "family:человек.1";
    const specialTargetId = "ветка:person.2";
    const ownSpecialBefore = await app.archive.read();
    const ownSpecialFamily = structuredClone(ownSpecialBefore.family);
    ownSpecialFamily.people.push({ ...structuredClone(ownSpecialFamily.people[0]),
      id: specialSourceId, name: "Софья", surname: "Редкая", patronymic: "",
      birth: "1900", death: "1980", deceased: true, parents: [], spouses: [], column: 54 });
    await app.archive.write(ownSpecialFamily, ownSpecialBefore.revision);
    const otherSpecialBefore = await otherApp.archive.read();
    const otherSpecialFamily = structuredClone(otherSpecialBefore.family);
    otherSpecialFamily.people.push({ ...structuredClone(otherSpecialFamily.people[0]),
      id: specialTargetId, name: "Софья", surname: "Редкая", patronymic: "",
      birth: "1900", death: "1980", deceased: true, parents: [], spouses: [], column: 54 });
    await otherApp.archive.write(otherSpecialFamily, otherSpecialBefore.revision);
    await publishedPeopleStore(app.archive.db).publish(specialSourceId, "owner");
    await otherPublication.publish(specialTargetId, "owner");
    const compoundSourceId = "compound-source";
    const spacedSourceId = "spaced-source";
    const compoundTargetId = "compound-target";
    const spacedTargetId = "spaced-target";
    const closedTargetId = "closed-compound-target";
    const compoundSourceBefore = await app.archive.read();
    const compoundSourceFamily = structuredClone(compoundSourceBefore.family);
    for (const [id, surname, name] of [
      [compoundSourceId, "Иванова-Петрова", "Анна"],
      [spacedSourceId, "Де ла Крус", "Мария"],
    ]) compoundSourceFamily.people.push({ ...structuredClone(compoundSourceFamily.people[0]),
      id, surname, name, patronymic: "", birth: "1900", death: "1980",
      deceased: true, parents: [], spouses: [], column: 55 });
    await app.archive.write(compoundSourceFamily, compoundSourceBefore.revision);
    const compoundTargetBefore = await otherApp.archive.read();
    const compoundTargetFamily = structuredClone(compoundTargetBefore.family);
    for (const [id, surname, name] of [
      [compoundTargetId, "Петрова", "Анна"],
      [spacedTargetId, "Крус", "Мария"],
      [closedTargetId, "Петрова", "Анна"],
    ]) compoundTargetFamily.people.push({ ...structuredClone(compoundTargetFamily.people[0]),
      id, surname, name, patronymic: "", birth: "1900", death: "1980",
      deceased: true, parents: [], spouses: [], column: 55 });
    await otherApp.archive.write(compoundTargetFamily, compoundTargetBefore.revision);
    for (const id of [compoundSourceId,spacedSourceId])
      await publishedPeopleStore(app.archive.db).publish(id, "owner");
    for (const id of [compoundTargetId,spacedTargetId]) await otherPublication.publish(id, "owner");
    assert.equal((await client.query(`SELECT count(*)::int AS count FROM discovery_people
      WHERE archive_id='other-archive' AND person_id=$1`, [closedTargetId])).rows[0].count, 0,
    "the unpublished lookalike never enters the searchable projection");
    await client.query(`UPDATE discovery_people SET surname_part=NULL,given_part=NULL
      WHERE archive_id='runtime-test' AND person_id=$1`, [spacedSourceId]);
    await client.query(`UPDATE discovery_people SET name='Старая видимая запись'
      WHERE archive_id='runtime-test' AND person_id=$1`, [spacedSourceId]);
    assert.equal((await client.query(discoveryNamePartsBatch, ["",""])).rows[0].changed, 0,
      "backfill never exposes components from a card whose projection is stale");
    await client.query(`UPDATE discovery_people SET name='Де ла Крус Мария'
      WHERE archive_id='runtime-test' AND person_id=$1`, [spacedSourceId]);
    assert.ok((await client.query(discoveryNamePartsBatch, ["",""])).rows[0].changed,
      "a short backfill batch updates an existing consented projection");
    assert.deepEqual((await client.query(`SELECT surname_part,given_part FROM discovery_people
      WHERE archive_id='runtime-test' AND person_id=$1`, [spacedSourceId])).rows[0],
      { surname_part: "Де ла Крус", given_part: "Мария" });
    const compoundHeaders = { ...ownerHeaders, "X-Real-IP": "198.51.100.243" };
    const compoundCandidates = async (sourceId: string) => {
      const response = await fetch(securedBase + "/api/discovery/matches/candidates?sourcePersonId=" +
        sourceId, { headers: compoundHeaders });
      assert.equal(response.status, 200);
      return (await response.json()).candidates as { id: string; reasons: string[] }[];
    };
    assert.ok((await compoundCandidates(compoundSourceId)).some((person) =>
      person.id === compoundTargetId && person.reasons.includes("Совпадает имя и часть составной фамилии")),
    "a hyphenated surname finds its published second component");
    assert.ok((await compoundCandidates(spacedSourceId)).some((person) =>
      person.id === spacedTargetId && person.reasons.includes("Совпадает имя и часть составной фамилии")),
    "the backfilled boundary finds a published multiword surname");
    assert.ok(!(await compoundCandidates(compoundSourceId)).some((person) =>
      person.id === closedTargetId), "a private lookalike is never suggested");
    await matchDb.transaction(async () => {
      await matchDb.prepare("", "SELECT set_config('drevo.archive_id',?,true)").get("unrelated-archive");
      assert.equal((await matchDb.prepare("", `SELECT count(*)::int AS count FROM people
        WHERE id IN (?,?)`).get(compoundSourceId,closedTargetId))?.count, 0,
      "the added projection fields do not bypass archive RLS on original cards");
    }, true);
    await otherPublication.unpublish(compoundTargetId);
    assert.ok(!(await compoundCandidates(compoundSourceId)).some((person) =>
      person.id === compoundTargetId), "revocation removes the compound-name suggestion");
    assert.equal((await client.query(`SELECT count(*)::int AS count FROM discovery_people
      WHERE archive_id='other-archive' AND person_id=$1`, [compoundTargetId])).rows[0].count, 0);
    for (const id of [compoundSourceId,spacedSourceId])
      await publishedPeopleStore(app.archive.db).unpublish(id);
    await otherPublication.unpublish(spacedTargetId);
    await app.archive.write(compoundSourceBefore.family, (await app.archive.read()).revision);
    await otherApp.archive.write(compoundTargetBefore.family, (await otherApp.archive.read()).revision);
    console.log("runtime_discovery_candidate_name_parts_ok");
    const specialMatchHeaders = { ...ownerHeaders, "X-Real-IP": "198.51.100.241" };
    const specialRecipientHeaders = { ...archiveAdminHeaders, "X-Real-IP": "198.51.100.242" };
    const specialCandidateUrl = securedBase + "/api/discovery/matches/candidates?sourcePersonId=" +
      encodeURIComponent(specialSourceId);
    assert.equal((await fetch(specialCandidateUrl, { headers })).status, 403,
      "a reader cannot inspect candidates for a Unicode source ID");
    assert.equal((await fetch(otherBase + "/api/discovery/matches/candidates?sourcePersonId=" +
      encodeURIComponent(specialSourceId), { headers: specialRecipientHeaders })).status, 404,
    "another archive cannot use a published source ID as its own");
    const specialCandidates = await fetch(specialCandidateUrl, { headers: specialMatchHeaders });
    assert.equal(specialCandidates.status, 200);
    assert.ok((await specialCandidates.json()).candidates.some((candidate: { id: string }) =>
      candidate.id === specialTargetId), "indexed candidates include an explicitly published Unicode target ID");
    const specialIgnoreBody = (ignored: boolean) => JSON.stringify({
      sourcePersonId: specialSourceId, targetArchiveId: "other-archive",
      targetPersonId: specialTargetId, ignored,
    });
    assert.equal((await fetch(securedBase + "/api/discovery/matches/ignored", {
      method: "POST", headers, body: specialIgnoreBody(true),
    })).status, 403, "a reader cannot ignore a candidate through a Unicode ID");
    assert.equal((await fetch(securedBase + "/api/discovery/matches/ignored", {
      method: "POST", headers: specialMatchHeaders, body: specialIgnoreBody(true),
    })).status, 200);
    assert.equal((await fetch(specialCandidateUrl, { headers: specialMatchHeaders })
      .then((response) => response.json())).candidates.some((candidate: { id: string }) =>
      candidate.id === specialTargetId), false, "ignoring hides only this suggested pair");
    assert.equal((await fetch(securedBase + "/api/discovery/matches/ignored", {
      method: "POST", headers: specialMatchHeaders, body: specialIgnoreBody(false),
    })).status, 200);
    assert.ok((await fetch(specialCandidateUrl, { headers: specialMatchHeaders })
      .then((response) => response.json())).candidates.some((candidate: { id: string }) =>
      candidate.id === specialTargetId), "restoring shows the same suggested pair");
    const specialRequestBody = JSON.stringify({ sourcePersonId: specialSourceId,
      targetArchiveId: "other-archive", targetPersonId: specialTargetId });
    assert.equal((await fetch(securedBase + "/api/discovery/matches", {
      method: "POST", headers, body: specialRequestBody,
    })).status, 403, "a reader cannot submit a Unicode-ID match request");
    const specialRequest = await fetch(securedBase + "/api/discovery/matches", {
      method: "POST", headers: specialMatchHeaders, body: specialRequestBody,
    });
    assert.equal(specialRequest.status, 200);
    const specialMatchId = (await specialRequest.json()).match.id as string;
    const specialReverseRequest = await fetch(otherBase + "/api/discovery/matches", {
      method: "POST", headers: specialRecipientHeaders,
      body: JSON.stringify({ sourcePersonId: specialTargetId,
        targetArchiveId: "runtime-test", targetPersonId: specialSourceId }),
    });
    assert.equal(specialReverseRequest.status, 200);
    assert.equal((await specialReverseRequest.json()).match.id, specialMatchId,
      "a reverse request with both Unicode IDs reuses the same pair");
    assert.equal((await fetch(securedBase + `/api/discovery/matches/${specialMatchId}`, {
      method: "PATCH", headers: specialMatchHeaders, body: JSON.stringify({ decision: "revoke" }),
    })).status, 200);
    await otherPublication.unpublish(specialTargetId);
    assert.equal((await fetch(specialCandidateUrl, { headers: specialMatchHeaders })
      .then((response) => response.json())).candidates.some((candidate: { id: string }) =>
      candidate.id === specialTargetId), false,
    "revoking the target publication removes its suggestion immediately");
    await publishedPeopleStore(app.archive.db).unpublish(specialSourceId);
    assert.equal((await fetch(specialCandidateUrl, { headers: specialMatchHeaders })).status, 404,
      "revoking the source publication closes its candidate endpoint");
    const ownSpecialAfter = await app.archive.read();
    const ownWithoutSpecial = structuredClone(ownSpecialAfter.family);
    ownWithoutSpecial.people = ownWithoutSpecial.people.filter((person) => person.id !== specialSourceId);
    await app.archive.write(ownWithoutSpecial, ownSpecialAfter.revision);
    const otherSpecialAfter = await otherApp.archive.read();
    const otherWithoutSpecial = structuredClone(otherSpecialAfter.family);
    otherWithoutSpecial.people = otherWithoutSpecial.people.filter((person) => person.id !== specialTargetId);
    await otherApp.archive.write(otherWithoutSpecial, otherSpecialAfter.revision);
    await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
    await client.query("DELETE FROM archive_owners WHERE archive_id='other-archive' AND user_id='vk:42'");
    await client.query("DELETE FROM archive_memberships WHERE archive_id='other-archive' AND user_id='vk:42'");
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
  }

  const originalClientId = process.env.YANDEX_CLIENT_ID;
  const originalClientSecret = process.env.YANDEX_CLIENT_SECRET;
  process.env.YANDEX_CLIENT_ID = "runtime-test-client";
  process.env.YANDEX_CLIENT_SECRET = "runtime-test-secret";
  const oauthFetch: typeof fetch = async (input, init) =>
    String(input).includes("/token")
      ? Response.json({ access_token: (init?.body as URLSearchParams).get("code") })
      : Response.json({
          id: (init?.headers as { Authorization?: string })?.Authorization ===
            "OAuth portable-target" ? "portable-target-probe" : "new-account-probe",
          display_name: "New account",
        });
  const oauthApp = await startServer(0, source, true, oauthFetch);
  try {
    const oauthBase = `http://127.0.0.1:${(oauthApp.server.address() as { port: number }).port}`;
    const start = await fetch(oauthBase + "/auth/yandex", { redirect: "manual" });
    assert.equal(start.status, 302);
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    const callback = await fetch(
      oauthBase + `/auth/yandex/callback?state=${state}&code=probe`,
      {
        headers: { Cookie: start.headers.getSetCookie()[0].split(";")[0] },
        redirect: "manual",
      },
    );
    assert.equal(callback.status, 303);
    const location = callback.headers.get("location")!;
    assert.match(location, /^\/a\/[a-f0-9-]{36}\/tree$/);
    const sessionCookie = callback.headers
      .getSetCookie()
      .find((value) => value.startsWith("drevo_session="))!
      .split(";")[0];
    assert.equal((await client.query("SELECT provider FROM account_oauth_session_proofs WHERE token_hash=$1", [sessionTokenHash(sessionCookie.slice("drevo_session=".length))])).rows[0]?.provider, "yandex");
    const newAccountSession = await fetch(
      oauthBase + location.replace(/\/tree$/, "/api/session"),
      { headers: { Cookie: sessionCookie } },
    ).then((response) => response.json());
    assert.equal(newAccountSession.user.role, "relative");
    assert.equal(newAccountSession.user.treeRole, "relative");
    assert.equal(newAccountSession.user.archiveOwner, true);
    assert.equal(newAccountSession.user.globalRole, null,
      "creating a personal archive does not grant platform staff authority");
    assert.equal(newAccountSession.user.approved, true);
    assert.equal(newAccountSession.user.fullAccess, false);
    assert.deepEqual(
      (await fetch(oauthBase + "/api/account/archives", {
        headers: { Cookie: sessionCookie },
      }).then((response) => response.json())).archives.map((row: { id: string }) => row.id),
      [location.split("/")[2]],
    );
    const personalArchiveId = location.split("/")[2];
    const selectedDbPath = join(directory, "archives", personalArchiveId, "source.sqlite");
    const setOwnerApproved = async (approved: boolean) => {
      await client.query("SELECT set_config('drevo.archive_id',$1,false)", [personalArchiveId]);
      const changed = await client.query(
        "UPDATE archive_memberships SET approved=$1 WHERE archive_id=$2 AND user_id=$3",
        [approved, personalArchiveId, newAccountSession.user.id],
      );
      assert.equal(changed.rowCount, 1);
    };
    const portablePath = location.replace(/\/tree$/, "/api/drevo/export");
    const assertPortableTaskBlocked = async (
      taskName: string,
      request: () => Promise<Response>,
      expectedStatus: number,
    ) => {
      const secondProcess = await openPostgresDatabase(
        location.split("/")[2], source,
      );
      let entered!: () => void;
      let release!: () => void;
      const active = new Promise<void>((resolve) => { entered = resolve; });
      const held = new Promise<void>((resolve) => { release = resolve; });
      const operation = secondProcess.withExclusiveArchiveTask!(
        taskName, async () => {
          entered();
          await held;
        },
      );
      void operation.then(entered, entered);
      try {
        await active;
        const response = await request();
        assert.equal(response.status, expectedStatus,
          `${taskName} must reject a concurrent request from another backend`);
        await response.body?.cancel();
      } finally {
        release();
        try {
          await operation;
        } finally {
          await secondProcess.close();
        }
      }
    };
    await assertPortableTaskBlocked(
      "portable-export",
      () => fetch(oauthBase + portablePath, {
        headers: { Cookie: sessionCookie },
      }),
      429,
    );
    const exportArchive = await openArchive(selectedDbPath, family, personalArchiveId);
    assert.equal((await accountCapacity(exportArchive.db, newAccountSession.user.id)).emptyArchive,
      true, "the new owner's archive is empty before a portable import");
    await exportArchive.db.prepare("", "INSERT INTO source_catalog(archive_id,id,data,version) VALUES(current_setting('drevo.archive_id', true),?,?::jsonb,1)")
      .run("portable-empty-probe", "{}");
    try {
      const catalogOnly = await accountCapacity(exportArchive.db, newAccountSession.user.id);
      assert.equal(catalogOnly.people, 0);
      assert.equal(catalogOnly.emptyArchive, false,
        "catalog-only content must hide the owner import affordance");
    } finally {
      await exportArchive.db.prepare("", "DELETE FROM source_catalog WHERE id=?")
        .run("portable-empty-probe");
    }
    const portableAuth = await createAuth(await userStore(exportArchive.db), exportArchive.db,
      process.env.PUBLIC_ORIGIN);
    let exportReady!: () => void;
    let releaseExport!: () => void;
    const exportReached = new Promise<void>((resolve) => { exportReady = resolve; });
    const exportGate = new Promise<void>((resolve) => { releaseExport = resolve; });
    const delayedPortableExport = portableExportHttp(
      exportArchive, portableAuth, join(dirname(selectedDbPath), "uploads"),
      async () => { exportReady(); await exportGate; },
    );
    const portableExportServer = createServer((req, res) => {
      void delayedPortableExport(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => portableExportServer.listen(0, "127.0.0.1", resolve));
    const portableExportBase = `http://127.0.0.1:${(portableExportServer.address() as { port: number }).port}`;
    try {
      await setOwnerApproved(false);
      assert.equal((await fetch(portableExportBase + "/api/drevo/export", {
        headers: { Cookie: sessionCookie },
      })).status, 403, "an unapproved owner cannot start a portable export");
      await setOwnerApproved(true);
      const pending = fetch(portableExportBase + "/api/drevo/export", {
        headers: { Cookie: sessionCookie },
      });
      let timer!: ReturnType<typeof setTimeout>;
      const progress = await Promise.race([
        exportReached.then(() => "ready"),
        pending.then(() => "responded"),
        new Promise<string>((resolve) => { timer = setTimeout(() => resolve("timed out"), 10_000); }),
      ]);
      clearTimeout(timer);
      assert.equal(progress, "ready", "portable export must reach the pre-send barrier");
      await setOwnerApproved(false);
      releaseExport();
      const denied = await pending;
      assert.equal(denied.status, 403, "revoking approval before the first byte blocks export");
      assert.notEqual((await denied.text()).slice(0, 2), "PK");
    } finally {
      releaseExport();
      await setOwnerApproved(true);
      portableExportServer.closeAllConnections();
      await new Promise<void>((resolve) => portableExportServer.close(() => resolve()));
      await exportArchive.close();
    }
    const portable = await fetch(oauthBase + portablePath, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(portable.status, 200);
    assert.equal(Buffer.from(await portable.arrayBuffer()).subarray(0, 2).toString(), "PK");
    assert.notEqual(
      (await fetch(oauthBase + portablePath, { headers: ownerHeaders })).status,
      200,
      "another archive owner must not download this tree",
    );
    const importFile = join(directory, "portable-runtime.drevo");
    const portableDocumentId = "ae972b95-dd27-4a03-beb4-5239df77f48a";
    const portableAnnotationId = "9818d273-466c-4732-a5f4-c79e358cf70d";
    writeFileSync(join(directory, "portable-record.pdf"), "%PDF-1.4\nportable document");
    const citationPdf = Buffer.from("%PDF-1.4\nportable citation only");
    const citationTiff = await sampleTiff();
    const portablePortrait = await sharp({ create: {
      width: 4, height: 4, channels: 3, background: "#976b52",
    } }).png().toBuffer();
    writeFileSync(join(directory, "portable-citation.pdf"), citationPdf);
    writeFileSync(join(directory, "portable-citation.tif"), citationTiff);
    writeFileSync(join(directory, "portable-portrait.png"), portablePortrait);
    const portableAttachmentBytes = Buffer.from("portable discussion original", "utf8");
    const [portableAttachment] = await discussionAttachmentStore(directory).save([
      await prepareCommentFile("research-note.txt", portableAttachmentBytes),
    ]);
    const portableFixture = portableDomainFixture(
      portableDocumentId, portableAnnotationId, portableAttachment);
    await writePortablePackage(createWriteStream(importFile), directory, portableFixture,
      async () => {});
    const transferHeaders = {
      Cookie: sessionCookie,
      Origin: process.env.PUBLIC_ORIGIN!,
      "X-Drevo-Import": "1",
    };
    const unsupportedFile = join(directory, "portable-unsupported.drevo");
    await writePortablePackage(createWriteStream(unsupportedFile), directory, {
      family: { title: "Future archive", description: "", demo: false, people: [] },
      documents: [], comments: [], sources: [],
      futureEvidence: [{ title: "Must not disappear" }],
    } as Parameters<typeof writePortablePackage>[2], async () => {});
    const unsupportedPreview = await fetch(oauthBase + location.replace(/\/tree$/, "/api/drevo/preview"), {
      method: "POST", headers: transferHeaders, body: readFileSync(unsupportedFile),
    });
    assert.equal(unsupportedPreview.status, 400,
      "the preview must reject unknown archival data instead of approving a lossy import");
    assert.match(await unsupportedPreview.text(), /неподдерживаемые поля/);
    await assertPortableTaskBlocked(
      "portable-import",
      () => fetch(
        oauthBase + location.replace(/\/tree$/, "/api/drevo/preview"),
        { method: "POST", headers: transferHeaders, body: readFileSync(importFile) },
      ),
      409,
    );
    const overLimitFile = join(directory, "portable-over-limit.drevo");
    await writePortablePackage(createWriteStream(overLimitFile), directory, {
      family: {
        title: "Too many people", description: "", demo: false,
        people: Array.from({ length: 151 }, (_, index) => ({
          id: `pg-over-limit-${index}`, name: "Portable", surname: `Person ${index}`,
          patronymic: "", sex: "u" as const, birth: "1900", birthPlace: "",
          parents: [], spouses: [], generation: 1, column: index, sources: [],
        })),
        photos: [],
      },
      documents: [], comments: [],
    }, async () => {});
    const overLimitPreview = await fetch(oauthBase + location.replace(/\/tree$/, "/api/drevo/preview"), {
      method: "POST", headers: transferHeaders, body: readFileSync(overLimitFile),
    });
    assert.equal(overLimitPreview.status, 200,
      overLimitPreview.status === 200 ? "" : await overLimitPreview.text());
    const overLimitSummary = await overLimitPreview.json();
    assert.equal(overLimitSummary.canImport, false);
    assert.match(overLimitSummary.warning, /150/);
    const previewArchive = await openArchive(selectedDbPath, family, personalArchiveId);
    // A preview is advice, not the write boundary: posting its token directly
    // must still enforce the basic owner's quota and leave the stage retryable.
    const beforeOverLimitApply = await previewArchive.read();
    const capacityBeforeOverLimitApply = await accountCapacity(previewArchive.db, newAccountSession.user.id);
    const deniedOverLimitApply = await fetch(oauthBase + location.replace(/\/tree$/, "/api/drevo/import"), {
      method: "POST", headers: { ...transferHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ token: overLimitSummary.token, confirm: true }),
    });
    assert.equal(deniedOverLimitApply.status, 403, await deniedOverLimitApply.text());
    assert.deepEqual(await previewArchive.read(), beforeOverLimitApply,
      "an over-quota apply cannot insert a partial family or advance its revision");
    assert.deepEqual(await accountCapacity(previewArchive.db, newAccountSession.user.id),
      capacityBeforeOverLimitApply, "a denied apply cannot charge the owner's quota");
    assert.equal((await previewArchive.db.prepare("", "SELECT data->>'status' AS status FROM workflow_stages WHERE kind='drevo' AND token=?")
      .get(overLimitSummary.token))?.status, "ready", "quota denial must preserve the checked stage for an authorized retry");
    const previewAuth = await createAuth(await userStore(previewArchive.db), previewArchive.db,
      process.env.PUBLIC_ORIGIN);
    let previewReadReady!: () => void;
    let releasePreviewRead!: () => void;
    const previewReadReached = new Promise<void>((resolve) => { previewReadReady = resolve; });
    const previewReadGate = new Promise<void>((resolve) => { releasePreviewRead = resolve; });
    const delayedPreview = portableImportHttp({
      ...previewArchive,
      read: async () => {
        const snapshot = await previewArchive.read();
        previewReadReady();
        await previewReadGate;
        return snapshot;
      },
    }, previewAuth, selectedDbPath, process.env.PUBLIC_ORIGIN);
    const previewServer = createServer((req, res) => {
      void delayedPreview.handle(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => previewServer.listen(0, "127.0.0.1", resolve));
    try {
      const previewBase = `http://127.0.0.1:${(previewServer.address() as { port: number }).port}`;
      const pending = fetch(previewBase + "/api/drevo/preview", {
        method: "POST", headers: transferHeaders, body: readFileSync(importFile),
      });
      let timer!: ReturnType<typeof setTimeout>;
      const progress = await Promise.race([
        previewReadReached.then(() => "read"),
        pending.then(() => "responded"),
        new Promise<string>((resolve) => { timer = setTimeout(() => resolve("timed out"), 10_000); }),
      ]);
      clearTimeout(timer);
      assert.equal(progress, "read", "portable preview must reach the gated archive read");
      await setOwnerApproved(false);
      releasePreviewRead();
      assert.equal((await pending).status, 403,
        "a revoked owner cannot receive a completed preview");
      assert.equal((await previewArchive.db.prepare("", "SELECT count(*)::int AS n FROM workflow_stages WHERE kind='drevo'")
        .get())?.n, 0, "a revoked preview removes its stage");
      assert.deepEqual(readdirSync(join(dirname(selectedDbPath), "staging", "portable"))
        .filter((name) => /^[a-f0-9-]{36}$/.test(name)), [],
      "a revoked preview removes staged files");
    } finally {
      releasePreviewRead();
      await setOwnerApproved(true);
      previewServer.closeAllConnections();
      await new Promise<void>((resolve) => previewServer.close(() => resolve()));
      await delayedPreview.close();
      await previewArchive.close();
    }
    const previewTransfer = await fetch(oauthBase + location.replace(/\/tree$/, "/api/drevo/preview"), {
      method: "POST", headers: transferHeaders, body: readFileSync(importFile),
    });
    assert.equal(previewTransfer.status, 200,
      previewTransfer.status === 200 ? "" : await previewTransfer.text());
    const transferSummary = await previewTransfer.json();
    assert.equal(transferSummary.canImport, true);
    const transferToken = transferSummary.token;
    const importArchive = await openArchive(selectedDbPath, family, personalArchiveId);
    // Capacity can be consumed after an otherwise valid preview. The import
    // must recheck the owner at apply time and release all temporary resources.
    const portableQuotaCapacity = await accountCapacity(importArchive.db, newAccountSession.user.id);
    assert.ok(portableQuotaCapacity.available && portableQuotaCapacity.owned);
    assert.equal(portableQuotaCapacity.fullAccess, false);
    assert.notEqual(portableQuotaCapacity.mediaBytes, null);
    assert.ok(transferSummary.bytes > 0, "this package contains original media");
    const portableQuotaUrl = "/media/portable-quota-after-preview.png";
    await importArchive.db.transaction(async () => {
      await importArchive.db.prepare("", "INSERT INTO media_originals(url,size_bytes) VALUES(?,?)")
        .run(portableQuotaUrl, BASIC_MEDIA_BYTES - portableQuotaCapacity.mediaBytes!);
      await importArchive.db.prepare("", "INSERT INTO media_upload_grants(url,user_id,expires_ms) VALUES(?,?,?)")
        .run(portableQuotaUrl, newAccountSession.user.id, Date.now() + 600_000);
    });
    try {
      const before = await importArchive.read();
      const capacity = await accountCapacity(importArchive.db, newAccountSession.user.id);
      assert.ok(capacity.available && capacity.owned);
      assert.equal(capacity.mediaBytes, BASIC_MEDIA_BYTES);
      const originals = await importArchive.db.prepare("", "SELECT count(*)::int AS n FROM media_originals").get();
      const reservations = await importArchive.db.prepare("", "SELECT coalesce(sum(reserved_bytes),0) AS bytes FROM document_upload_requests WHERE reserved_bytes>0").get();
      const platformReservations = await client.query("SELECT coalesce(sum(reserved_bytes),0)::bigint AS bytes FROM platform_upload_reservations");
      const uploads = join(dirname(selectedDbPath), "uploads");
      // Empty support directories may remain after rollback; original bytes,
      // symlinks and temporary files must not. Keep each entry's full path.
      const files = () => existsSync(uploads) ? readdirSync(uploads, { recursive: true, withFileTypes: true })
        .filter((entry) => !entry.isDirectory()).map((entry) => join(entry.parentPath, entry.name)).sort() : [];
      const beforeFiles = files();
      const denied = await fetch(oauthBase + location.replace(/\/tree$/, "/api/drevo/import"), {
        method: "POST", headers: { ...transferHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ token: transferToken, confirm: true }),
      });
      assert.equal(denied.status, 507, await denied.text());
      assert.deepEqual(await importArchive.read(), before, "over-quota import cannot partially write a family");
      assert.deepEqual(await accountCapacity(importArchive.db, newAccountSession.user.id), capacity);
      assert.equal((await importArchive.db.prepare("", "SELECT data->>'status' AS status FROM workflow_stages WHERE kind='drevo' AND token=?")
        .get(transferToken))?.status, "ready", "quota denial leaves the checked package retryable");
      assert.deepEqual(await importArchive.db.prepare("", "SELECT count(*)::int AS n FROM media_originals").get(), originals);
      assert.deepEqual(await importArchive.db.prepare("", "SELECT coalesce(sum(reserved_bytes),0) AS bytes FROM document_upload_requests WHERE reserved_bytes>0").get(), reservations);
      assert.deepEqual((await client.query("SELECT coalesce(sum(reserved_bytes),0)::bigint AS bytes FROM platform_upload_reservations")).rows,
        platformReservations.rows, "quota denial releases its platform reservation");
      assert.deepEqual(files(), beforeFiles, "quota denial removes copied originals");
    } finally {
      await importArchive.db.transaction(async () => {
        await importArchive.db.prepare("", "DELETE FROM media_upload_grants WHERE url=?").run(portableQuotaUrl);
        await importArchive.db.prepare("", "DELETE FROM media_originals WHERE url=?").run(portableQuotaUrl);
      });
    }
    assert.deepEqual(await accountCapacity(importArchive.db, newAccountSession.user.id), portableQuotaCapacity);
    console.log("runtime_portable_import_quota_apply_ok");
    const importAuth = await createAuth(await userStore(importArchive.db), importArchive.db,
      process.env.PUBLIC_ORIGIN);
    let importReadBarrier: { remaining: number; reached: () => void; gate: Promise<void> } | null = null;
    let releaseHeldImportRead = () => {};
    const holdImportRead = (readNumber = 1) => {
      let reached!: () => void;
      let releaseGate!: () => void;
      const ready = new Promise<void>((resolve) => { reached = resolve; });
      const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
      const release = () => {
        releaseGate();
        if (releaseHeldImportRead === release) releaseHeldImportRead = () => {};
      };
      releaseHeldImportRead = release;
      importReadBarrier = { remaining: readNumber, reached, gate };
      return { ready, release };
    };
    const delayedImport = portableImportHttp({
      ...importArchive,
      read: async () => {
        const snapshot = await importArchive.read();
        const barrier = importReadBarrier;
        if (barrier && --barrier.remaining === 0) {
          importReadBarrier = null;
          barrier.reached();
          await barrier.gate;
        }
        return snapshot;
      },
    }, importAuth, selectedDbPath, process.env.PUBLIC_ORIGIN);
    const portableImportServer = createServer((req, res) => {
      void delayedImport.handle(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => portableImportServer.listen(0, "127.0.0.1", resolve));
    const portableImportBase = `http://127.0.0.1:${(portableImportServer.address() as { port: number }).port}`;
    try {
      await setOwnerApproved(false);
      assert.equal((await fetch(portableImportBase + "/api/drevo/preview", {
        method: "POST", headers: transferHeaders, body: readFileSync(importFile),
      })).status, 403, "an unapproved owner cannot start a portable preview");
      await setOwnerApproved(true);
      const approvalBarrier = holdImportRead();
      const pending = fetch(portableImportBase + "/api/drevo/import", {
        method: "POST", headers: { ...transferHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ token: transferToken, confirm: true }),
      });
      let timer!: ReturnType<typeof setTimeout>;
      const progress = await Promise.race([
        approvalBarrier.ready.then(() => "read"),
        pending.then(() => "responded"),
        new Promise<string>((resolve) => { timer = setTimeout(() => resolve("timed out"), 10_000); }),
      ]);
      clearTimeout(timer);
      assert.equal(progress, "read", "portable apply must reach the gated archive read");
      await setOwnerApproved(false);
      approvalBarrier.release();
      assert.equal((await pending).status, 403,
        "revoking approval after apply starts must prevent the archive write");
      assert.equal((await importArchive.db.prepare("", "SELECT data->>'status' AS status FROM workflow_stages WHERE token=?")
        .get(transferToken))?.status, "ready", "failed apply returns its stage to ready");
      assert.equal((await importArchive.read()).family.people.length, 0,
        "revoked apply must not import a person");
      await setOwnerApproved(true);
      for (const kind of ["deleted", "expired"] as const) {
        const token = newSessionToken();
        const hash = sessionTokenHash(token);
        await client.query(
          "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)",
          [hash, newAccountSession.user.id, Date.now() + 600_000],
        );
        const before = await importArchive.read();
        const beforeCapacity = await accountCapacity(importArchive.db, newAccountSession.user.id);
        const beforeOriginals = await importArchive.db.prepare("", "SELECT count(*)::int AS n FROM media_originals").get();
        const beforeReservations = await importArchive.db.prepare("", "SELECT coalesce(sum(reserved_bytes),0) AS bytes FROM document_upload_requests WHERE reserved_bytes>0").get();
        const beforePlatformReservations = await client.query(
          "SELECT coalesce(sum(reserved_bytes),0)::bigint AS bytes FROM platform_upload_reservations",
        );
        const uploadDirectory = join(dirname(selectedDbPath), "uploads");
        const beforeFiles = readdirSync(uploadDirectory, { recursive: true }).sort();
        // empty() reads once before the final HTTP actor/session lookup;
        // applyPortablePackage() reads again after that lookup but before write.
        const barrier = holdImportRead(2);
        try {
          const request = fetch(portableImportBase + "/api/drevo/import", {
            method: "POST",
            headers: { ...transferHeaders, Cookie: `drevo_session=${token}`,
              "Content-Type": "application/json" },
            body: JSON.stringify({ token: transferToken, confirm: true }),
          });
          const reached = await Promise.race([
            barrier.ready.then(() => "read"),
            request.then(() => "responded"),
            new Promise<string>((resolve) => { timer = setTimeout(() => resolve("timed out"), 10_000); }),
          ]);
          clearTimeout(timer);
          assert.equal(reached, "read", `portable apply must reach the ${kind} session barrier`);
          const revoked = kind === "deleted"
            ? await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [hash])
            : await client.query("UPDATE account_sessions SET expires_at=$2 WHERE token_hash=$1",
                [hash, Date.now() - 1]);
          assert.equal(revoked.rowCount, 1, "only the issuing session is revoked");
          barrier.release();
          const denied = await request;
          assert.equal(denied.status, 401,
            `a ${kind} issuing session must not commit the portable import`);
          assert.equal((await importArchive.db.prepare("", "SELECT data->>'status' AS status FROM workflow_stages WHERE token=?")
            .get(transferToken))?.status, "ready", "denied apply returns its preview stage to ready");
          const after = await importArchive.read();
          assert.equal(after.revision, before.revision, "denied import does not advance the archive revision");
          assert.deepEqual(after.family, before.family, "denied import does not change the family");
          assert.deepEqual(await accountCapacity(importArchive.db, newAccountSession.user.id), beforeCapacity,
            "denied import does not consume the owner's quota");
          assert.equal((await importArchive.db.prepare("", "SELECT count(*)::int AS n FROM media_originals").get())?.n,
            beforeOriginals?.n, "denied import does not register originals");
          assert.equal((await importArchive.db.prepare("", "SELECT coalesce(sum(reserved_bytes),0) AS bytes FROM document_upload_requests WHERE reserved_bytes>0").get())?.bytes,
            beforeReservations?.bytes, "denied import releases its upload reservation");
          assert.equal((await client.query("SELECT coalesce(sum(reserved_bytes),0)::bigint AS bytes FROM platform_upload_reservations")).rows[0]?.bytes,
            beforePlatformReservations.rows[0]?.bytes, "denied import releases its platform reservation");
          assert.deepEqual(readdirSync(uploadDirectory, { recursive: true }).sort(), beforeFiles,
            "denied import removes copied originals");
        } finally {
          barrier.release();
          await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [hash]);
        }
      }
      console.log("runtime_portable_import_final_session_ok");
    } finally {
      releaseHeldImportRead();
      importReadBarrier = null;
      await setOwnerApproved(true);
      portableImportServer.closeAllConnections();
      await new Promise<void>((resolve) => portableImportServer.close(() => resolve()));
      await delayedImport.close();
      await importArchive.close();
    }
    const applyTransfer = () => fetch(oauthBase + location.replace(/\/tree$/, "/api/drevo/import"), {
      method: "POST", headers: { ...transferHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ token: transferToken, confirm: true }),
    });
    const imported = await applyTransfer();
    assert.equal(imported.status, 200,
      imported.status === 200 ? "" : await imported.text());
    assert.equal((await applyTransfer()).status, 409);
    const transferred = await fetch(oauthBase + location.replace(/\/tree$/, "/api/family"), {
      headers: { Cookie: sessionCookie },
    }).then((response) => response.json());
    assert.equal(transferred.family.people[0].id, "pg-portable-person");
    const expectedPortableFamily = structuredClone(portableFixture.family);
    delete expectedPortableFamily.people[0].createdBy;
    delete expectedPortableFamily.unions![0].createdBy;
    delete expectedPortableFamily.links![0].createdBy;
    delete expectedPortableFamily.photos![0].createdBy;
    expectedPortableFamily.people[0].sources[0].url = transferred.family.people[0].sources[0].url;
    expectedPortableFamily.people[0].sources[1].url = transferred.family.people[0].sources[1].url;
    expectedPortableFamily.people[0].photo = transferred.family.people[0].photo;
    expectedPortableFamily.photos![0].url = transferred.family.photos[0].url;
    assert.deepEqual(transferred.family, expectedPortableFamily,
      "PostgreSQL apply retains every supported graph, claim and photo field after URL/author remapping");
    const importedOriginals = transferred.family.people[0].sources.slice(0, 2).map(
      (citation: { url: string }) => citation.url.split(/[?#]/, 1)[0],
    );
    for (const [index, bytes, type] of [
      [0, citationPdf, "application/pdf"],
      [1, citationTiff, "image/tiff"],
    ] as const) {
      const citationUrl = transferred.family.people[0].sources[index].url;
      assert.match(citationUrl, /^\/media\/[a-f0-9-]+\.(?:pdf|tif)(?:[?#]page=2)$/);
      const filePath = citationUrl.split(/[?#]/, 1)[0];
      const response = await fetch(oauthBase + location.replace(/\/tree$/, citationUrl), {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(response.status, 200, `the imported citation original must be readable: ${filePath}`);
      assert.equal(response.headers.get("content-type"), type);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
      assert.notEqual((await fetch(oauthBase + location.replace(/\/tree$/, filePath), {
        headers: ownerHeaders,
      })).status, 200, "another archive owner cannot read a private citation original");
    }
    await client.query("SELECT set_config('drevo.archive_id',$1,false)", [personalArchiveId]);
    const originalRows = await client.query(
      "SELECT url,size_bytes,uploaded_by FROM media_originals WHERE url=ANY($1::text[]) ORDER BY url",
      [importedOriginals],
    );
    assert.equal(originalRows.rowCount, 2, "both citation-only originals must be indexed for quota and lifecycle");
    assert.equal(originalRows.rows.reduce((sum, row) => sum + Number(row.size_bytes), 0),
      citationPdf.length + citationTiff.length);
    assert.ok(originalRows.rows.every((row) => row.uploaded_by === newAccountSession.user.id));
    const quotaArchive = await openPostgresDatabase(personalArchiveId, source);
    try {
      assert.equal((await accountCapacity(quotaArchive, newAccountSession.user.id)).mediaBytes,
        citationPdf.length + citationTiff.length + portablePortrait.length +
          Buffer.byteLength("%PDF-1.4\nportable document") +
          portableAttachmentBytes.length,
        "basic-account quota includes citation-only originals once");
    } finally {
      await quotaArchive.close();
    }
    const roundtripResponse = await fetch(oauthBase + portablePath, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(roundtripResponse.status, 200);
    const roundtripPath = join(directory, "portable-citations-roundtrip.drevo");
    writeFileSync(roundtripPath, Buffer.from(await roundtripResponse.arrayBuffer()));
    const roundtripZip = await openPromise(roundtripPath);
    const roundtripEntries = new Map<string, Buffer>();
    for await (const entry of roundtripZip.eachEntry()) {
      const chunks: Buffer[] = [];
      for await (const chunk of await roundtripZip.openReadStreamPromise(entry))
        chunks.push(Buffer.from(chunk));
      roundtripEntries.set(entry.fileName, Buffer.concat(chunks));
    }
    assert.deepEqual(roundtripEntries.get(`media/${importedOriginals[0].slice(7)}`), citationPdf);
    assert.deepEqual(roundtripEntries.get(`media/${importedOriginals[1].slice(7)}`), citationTiff);
    assert.deepEqual(roundtripEntries.get(`media/${transferred.family.people[0].photo.slice(7)}`),
      portablePortrait);
    assert.deepEqual(JSON.parse(roundtripEntries.get("archive.json")!.toString()).family.people[0].sources,
      transferred.family.people[0].sources);
    const roundtripSnapshot = JSON.parse(roundtripEntries.get("archive.json")!.toString()) as PortableSnapshot;
    assert.deepEqual(roundtripSnapshot.family, transferred.family);
    assert.deepEqual(roundtripSnapshot.sources, portableFixture.sources);
    assert.deepEqual(roundtripSnapshot.documents[0].eventLinks,
      portableFixture.documents[0].eventLinks);
    assert.deepEqual(roundtripSnapshot.documents[0].pages,
      portableFixture.documents[0].pages);
    assert.equal(roundtripSnapshot.documents[0].provenance,
      portableFixture.documents[0].provenance);
    assert.equal(roundtripSnapshot.comments[0].authorId, "",
      "the source author cannot gain rights in the target account");
    assert.equal(roundtripSnapshot.comments[0].attachments?.[0]?.type,
      portableAttachment.type);
    const remappedAttachment = roundtripSnapshot.comments[0].attachments![0];
    assert.deepEqual(roundtripEntries.get(`media/discussion-files/${remappedAttachment.id}`),
      portableAttachmentBytes);
    await assertPortableSecondPgRoundtrip({
      oauthBase, directory, roundtripPath, roundtripSnapshot,
      firstFamily: transferred.family, fixture: portableFixture,
      fallbackFamily: family, citationPdf, citationTiff, portablePortrait, portableAttachmentBytes,
      portableDocumentId,
    });
    assert.equal(transferred.family.people[0].createdBy, undefined,
      "the source account ID must not become a live author in the target archive");
    await client.query("SELECT set_config('drevo.archive_id',$1,false)", [personalArchiveId]);
    await client.query(
      "INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access) VALUES($1,'owner','researcher',true,'all')",
      [personalArchiveId],
    );
    const collidingAuthorToken = newSessionToken();
    await client.query(
      "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'owner',$2)",
      [sessionTokenHash(collidingAuthorToken), Date.now() + 10 * 60_000],
    );
    const forgedFamily = structuredClone(transferred.family);
    forgedFamily.people[0].name = "Unauthorized edit";
    const authorEdit = await fetch(oauthBase + location.replace(/\/tree$/, "/api/family"), {
      method: "PUT",
      headers: { Cookie: `drevo_session=${collidingAuthorToken}`,
        Origin: process.env.PUBLIC_ORIGIN!, "Content-Type": "application/json",
        "If-Match": String(transferred.revision) },
      body: JSON.stringify(forgedFamily),
    });
    assert.equal(authorEdit.status, 403,
      "a researcher whose ID matched the source author cannot edit imported people");
    assert.equal((await fetch(oauthBase + location.replace(/\/tree$/, "/api/family"), {
      headers: { Cookie: sessionCookie },
    }).then((response) => response.json())).family.people[0].name, "Portable");
    const researcherHeaders = { Cookie: `drevo_session=${collidingAuthorToken}`,
      Origin: process.env.PUBLIC_ORIGIN!, "Content-Type": "application/json" };
    const discussionPath = location.replace(/\/tree$/,
      "/api/people/pg-portable-person/discussion");
    const importedDiscussion = await fetch(oauthBase + discussionPath,
      { headers: researcherHeaders }).then((response) => response.json());
    assert.equal(importedDiscussion.items[0].author, "Historian");
    assert.equal(importedDiscussion.items[0].canEdit, false);
    assert.equal((await fetch(oauthBase + `${discussionPath}/${importedDiscussion.items[0].id}`, {
      method: "PATCH", headers: researcherHeaders,
      body: JSON.stringify({ text: "Stolen comment", editedAt: null }),
    })).status, 403, "a matching source ID cannot edit imported comments");
    const documentPath = location.replace(/\/tree$/, `/api/documents/${portableDocumentId}`);
    const importedDocument = await fetch(oauthBase + `${documentPath}/annotations`,
      { headers: researcherHeaders }).then((response) => response.json());
    assert.equal(importedDocument.items[0].authorName, "Original researcher");
    assert.equal(importedDocument.items[0].canDelete, true,
      "global platform staff can moderate imported annotations regardless of original authorship");
    assert.equal(importedDocument.items[0].authorId, "",
      "the source author ID stays detached from local accounts");
    await client.query("UPDATE archive_memberships SET role='relative' WHERE archive_id=$1 AND user_id='owner'",
      [personalArchiveId]);
    await client.query("DELETE FROM platform_admins WHERE account_id='owner'");
    try {
      const relativeAnnotations = await fetch(oauthBase + `${documentPath}/annotations`,
        { headers: researcherHeaders }).then((response) => response.json());
      assert.equal(relativeAnnotations.items[0].canDelete, false);
      assert.equal((await fetch(oauthBase + `${documentPath}/annotations/${portableAnnotationId}`, {
        method: "DELETE", headers: researcherHeaders,
      })).status, 403, "a relative with a matching source ID cannot delete imported annotations");
      await client.query("INSERT INTO platform_researchers(account_id) VALUES('owner')");
      const staffAnnotations = await fetch(oauthBase + `${documentPath}/annotations`,
        { headers: researcherHeaders }).then((response) => response.json());
      assert.equal(staffAnnotations.items[0].canDelete, true);
      assert.equal((await fetch(oauthBase + `${documentPath}/annotations/${portableAnnotationId}`, {
        method: "DELETE", headers: researcherHeaders,
      })).status, 200, "an explicit global researcher can moderate accessible imported annotations");
    } finally {
      await client.query("DELETE FROM platform_researchers WHERE account_id='owner'");
      await client.query("INSERT INTO platform_admins(account_id) VALUES('owner') ON CONFLICT DO NOTHING");
    }
    await client.query("SELECT set_config('drevo.archive_id',$1,false)", [personalArchiveId]);
    assert.equal((await client.query("SELECT uploaded_by FROM documents WHERE id=$1",
      [portableDocumentId])).rows[0]?.uploaded_by, newAccountSession.user.id,
      "the importing owner is the document uploader");
    const vkRegistration = await oauthApp.archive.db.postgresTransaction!((pgClient) =>
      completePostgresOAuthLoginInTransaction(
        pgClient,
        "vk",
        { id: "vk:987654321", name: "New VK account" },
      ),
    );
    assert.equal(vkRegistration.accountCreated, true);
    assert.equal(vkRegistration.archiveCreated, true);
    assert.notEqual(vkRegistration.archiveId, location.split("/")[2]);
    await client.query("SELECT set_config('drevo.archive_id',$1,false)", [
      personalArchiveId,
    ]);
    await client.query(
      "INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access) VALUES($1,$2,'reader',true,'all')",
      [personalArchiveId, vkRegistration.accountId],
    );
    await client.query(
      "INSERT INTO accounts(id,name,created_at) VALUES('transfer-target','New owner',$1)",
      [new Date().toISOString()],
    );
    await client.query(
      "INSERT INTO account_tiers(account_id,full_access) VALUES('transfer-target',false)",
    );
    await client.query(
      "INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access) VALUES($1,'transfer-target','admin',true,'all')",
      [personalArchiveId],
    );
    const newOwnerToken = newSessionToken();
    await client.query(
      "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'transfer-target',$2)",
      [sessionTokenHash(newOwnerToken), Date.now() + 10 * 60_000],
    );
    const ownerTransferPath = location.replace(
      /\/tree$/,
      "/api/account/owner-transfer",
    );
    const transferOwnerHeaders = {
      Cookie: sessionCookie,
      Origin: process.env.PUBLIC_ORIGIN!,
      "Content-Type": "application/json",
      "X-Drevo-Owner-Transfer": "1",
    };
    const transferTargetHeaders = {
      ...transferOwnerHeaders,
      Cookie: `drevo_session=${newOwnerToken}`,
    };
    // Simulate a completed logout after both HTTP auth lookups but before the
    // archive mutation starts. The transaction must reject the stale snapshot.
    const requestAfterLifecycleLogout = async (
      kind: "transfer" | "archive",
      accountId: string,
      path: string,
      method: "POST" | "DELETE",
      body: string | undefined,
    ) => {
      const token = newSessionToken();
      const hash = sessionTokenHash(token);
      await client.query(
        "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)",
        [hash, accountId, Date.now() + 600_000],
      );
      const lifecycleDb = await openPostgresDatabase(personalArchiveId, source);
      const lifecycleAuth = await createAuth(
        await userStore(lifecycleDb), lifecycleDb, process.env.PUBLIC_ORIGIN,
      );
      let revoked = false;
      const authAfterLogout = {
        ...lifecycleAuth,
        accountSession: async (req: Parameters<typeof lifecycleAuth.accountSession>[0]) => {
          const session = await lifecycleAuth.accountSession(req);
          if (session?.tokenHash === hash) {
            await client.query("DELETE FROM account_sessions WHERE token_hash=$1", [hash]);
            revoked = true;
          }
          return session;
        },
      };
      const handler = kind === "transfer"
        ? archiveOwnerTransferHttp(lifecycleDb, authAfterLogout, process.env.PUBLIC_ORIGIN)
        : archiveDeletionHttp(lifecycleDb, authAfterLogout, selectedDbPath,
            personalArchiveId, process.env.PUBLIC_ORIGIN);
      const lifecycleServer = createServer((req, res) => {
        void handler(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
          .catch((error) => { res.destroy(error); });
      });
      await new Promise<void>((resolve) => lifecycleServer.listen(0, "127.0.0.1", resolve));
      try {
        const port = (lifecycleServer.address() as { port: number }).port;
        const response = await fetch(`http://127.0.0.1:${port}${path}`, {
          method,
          headers: {
            Cookie: `drevo_session=${token}`,
            Origin: process.env.PUBLIC_ORIGIN!,
            "Content-Type": "application/json",
            ...(kind === "transfer"
              ? { "X-Drevo-Owner-Transfer": "1" }
              : { "X-Drevo-Archive-Deletion": "1" }),
          },
          body,
        });
        assert.equal(revoked, true, "the session was revoked after HTTP auth");
        return response.status;
      } finally {
        lifecycleServer.closeAllConnections();
        await new Promise<void>((resolve) => lifecycleServer.close(() => resolve()));
        await lifecycleDb.close();
      }
    };
    const candidates = await fetch(
      oauthBase + ownerTransferPath + "/candidates",
      {
        headers: transferOwnerHeaders,
      },
    ).then((response) => response.json());
    assert.ok(
      candidates.some(
        (candidate: { id: string; eligible: boolean; reason?: string }) =>
          candidate.id === "transfer-target" && candidate.eligible &&
            !candidate.reason,
      ),
    );
    assert.ok(
      candidates.some(
        (candidate: { id: string; eligible: boolean; reason?: string }) =>
          candidate.id === vkRegistration.accountId && !candidate.eligible &&
            candidate.reason === "unavailable",
      ),
    );
    await client.query("DELETE FROM account_tiers WHERE account_id='transfer-target'");
    const missingTierCandidates = await fetch(
      oauthBase + ownerTransferPath + "/candidates",
      { headers: transferOwnerHeaders },
    ).then((response) => response.json());
    assert.ok(
      missingTierCandidates.some(
        (candidate: { id: string; eligible: boolean; reason?: string }) =>
          candidate.id === "transfer-target" && !candidate.eligible &&
            candidate.reason === "unavailable",
      ),
      "a legacy member without an account tier stays visible but cannot receive the tree",
    );
    assert.equal(
      (
        await fetch(oauthBase + ownerTransferPath, {
          method: "POST",
          headers: transferOwnerHeaders,
          body: JSON.stringify({ targetId: "transfer-target" }),
        })
      ).status,
      409,
      "a recipient without an account tier cannot receive a proposal",
    );
    await client.query(
      "INSERT INTO account_tiers(account_id,full_access) VALUES('transfer-target',false)",
    );
    assert.equal(
      (
        await fetch(oauthBase + ownerTransferPath, {
          method: "POST",
          headers: transferOwnerHeaders,
          body: JSON.stringify({ targetId: vkRegistration.accountId }),
        })
      ).status,
      409,
      "a current owner cannot own a second tree",
    );
    assert.equal(
      (
        await fetch(oauthBase + ownerTransferPath, {
          method: "POST",
          headers: transferTargetHeaders,
          body: JSON.stringify({ targetId: vkRegistration.accountId }),
        })
      ).status,
      403,
      "an archive admin who is not owner cannot initiate ownership transfer",
    );
    assert.equal(
      (
        await fetch(oauthBase + ownerTransferPath, {
          method: "POST",
          headers: { ...transferOwnerHeaders, Origin: "https://other.test" },
          body: JSON.stringify({ targetId: "transfer-target" }),
        })
      ).status,
      403,
      "cross-origin ownership proposals are rejected",
    );
    await client.query(
      `INSERT INTO documents(archive_id,id,ordinal,title,title_search,file_name,file_size,uploaded_by,created_at)
       VALUES($1,'transfer-quota-check',(SELECT COALESCE(max(ordinal),0)+1 FROM documents WHERE archive_id=$1),
         'Quota check','quota check','transfer-quota-check.pdf',500000001,$2,$3)`,
      [personalArchiveId, newAccountSession.user.id, new Date().toISOString()],
    );
    const quotaCandidates = await fetch(
      oauthBase + ownerTransferPath + "/candidates",
      { headers: transferOwnerHeaders },
    ).then((response) => response.json());
    assert.ok(
      quotaCandidates.some(
        (candidate: { id: string; eligible: boolean; reason?: string }) =>
          candidate.id === "transfer-target" && !candidate.eligible &&
            candidate.reason === "unavailable",
      ),
      "the basic recipient is visibly unavailable while the tree exceeds its quota",
    );
    await client.query(
      "UPDATE account_tiers SET full_access=true WHERE account_id='transfer-target'",
    );
    const fullCandidates = await fetch(
      oauthBase + ownerTransferPath + "/candidates",
      { headers: transferOwnerHeaders },
    ).then((response) => response.json());
    assert.ok(
      fullCandidates.some(
        (candidate: { id: string; eligible: boolean; reason?: string }) =>
          candidate.id === "transfer-target" && candidate.eligible &&
            !candidate.reason,
      ),
      "a full recipient remains available for the same oversized tree",
    );
    await client.query(
      "UPDATE account_tiers SET full_access=false WHERE account_id='transfer-target'",
    );
    assert.equal(
      (
        await fetch(oauthBase + ownerTransferPath, {
          method: "POST",
          headers: transferOwnerHeaders,
          body: JSON.stringify({ targetId: "transfer-target" }),
        })
      ).status,
      409,
      "a basic recipient cannot inherit an over-quota tree",
    );
    await client.query(
      "DELETE FROM documents WHERE archive_id=$1 AND id='transfer-quota-check'",
      [personalArchiveId],
    );
    assert.equal(await requestAfterLifecycleLogout(
      "transfer", newAccountSession.user.id, "/api/account/owner-transfer", "POST",
      JSON.stringify({ targetId: "transfer-target" }),
    ), 401, "a revoked owner cannot propose transfer");
    assert.equal((await client.query(
      "SELECT count(*)::int AS n FROM archive_owner_transfers WHERE archive_id=$1",
      [personalArchiveId],
    )).rows[0].n, 0);
    const proposedOwner = await fetch(oauthBase + ownerTransferPath, {
      method: "POST",
      headers: transferOwnerHeaders,
      body: JSON.stringify({ targetId: "transfer-target" }),
    });
    assert.equal(
      proposedOwner.status,
      200,
      proposedOwner.status === 200 ? "" : await proposedOwner.text(),
    );
    assert.equal(
      (
        await fetch(oauthBase + ownerTransferPath, {
          method: "DELETE",
          headers: transferTargetHeaders,
        })
      ).status,
      200,
      "the recipient can decline the offer",
    );
    assert.equal(
      (
        await fetch(oauthBase + ownerTransferPath + "/accept", {
          method: "POST",
          headers: transferTargetHeaders,
        })
      ).status,
      409,
      "a declined offer cannot be accepted",
    );
    assert.equal(
      (
        await fetch(oauthBase + ownerTransferPath, {
          method: "POST",
          headers: transferOwnerHeaders,
          body: JSON.stringify({ targetId: "transfer-target" }),
        })
      ).status,
      200,
    );
    // Keep the session outside the normal HTTP renewal window; the blocker
    // must be encountered by the archive mutation's lock-order guard.
    await client.query("UPDATE account_sessions SET expires_at=$2 WHERE token_hash=$1",
      [sessionTokenHash(newOwnerToken), Date.now() + SESSION_MAX_AGE * 1000]);
    const deletingRecipient = new pg.Client();
    await deletingRecipient.connect();
    try {
      await deletingRecipient.query("BEGIN");
      assert.equal((await deletingRecipient.query(
        "SELECT token_hash FROM account_sessions WHERE token_hash=$1 FOR UPDATE",
        [sessionTokenHash(newOwnerToken)],
      )).rowCount, 1);
      const busyAcceptance = await fetch(oauthBase + ownerTransferPath + "/accept", {
        method: "POST",
        headers: transferTargetHeaders,
      });
      assert.equal(busyAcceptance.status, 409,
        "a session held by account deletion must not deadlock with archive-locked acceptance");
      assert.match(await busyAcceptance.text(), /Сеанс занят/);
      await deletingRecipient.query("SELECT set_config('drevo.archive_id',$1,true)",
        [personalArchiveId]);
      assert.equal((await deletingRecipient.query(
        "SELECT id FROM archives WHERE id=$1 FOR UPDATE NOWAIT", [personalArchiveId],
      )).rowCount, 1, "the failed acceptance releases its archive lock");
    } finally {
      await deletingRecipient.query("ROLLBACK");
      await deletingRecipient.end();
    }
    const incomingTransfer = await fetch(oauthBase + ownerTransferPath, {
      headers: transferTargetHeaders,
    }).then((response) => response.json());
    assert.ok(incomingTransfer.incoming?.fromName);
    assert.equal(await requestAfterLifecycleLogout(
      "transfer", "transfer-target", "/api/account/owner-transfer/accept", "POST",
      undefined,
    ), 401, "a revoked recipient cannot accept transfer");
    assert.equal(await requestAfterLifecycleLogout(
      "transfer", newAccountSession.user.id, "/api/account/owner-transfer", "DELETE",
      undefined,
    ), 401, "a revoked owner cannot cancel transfer");
    assert.equal((await client.query(
      "SELECT user_id FROM archive_owners WHERE archive_id=$1", [personalArchiveId],
    )).rows[0]?.user_id, newAccountSession.user.id);
    assert.equal((await client.query(
      "SELECT count(*)::int AS n FROM archive_owner_transfers WHERE archive_id=$1",
      [personalArchiveId],
    )).rows[0].n, 1, "the pending consent survives both revoked requests");
    const transferExportDb = await openPostgresDatabase(personalArchiveId, source);
    const transferExportSnapshot = await accountDataExport(transferExportDb).read("transfer-target");
    assert.ok(transferExportSnapshot);
    assert.equal(transferExportSnapshot.download.archives.find((archive) => archive.id === personalArchiveId)?.owned,
      false, "the recipient's account export starts before accepting ownership");
    assert.equal(transferExportSnapshot.download.archives.find((archive) => archive.id === personalArchiveId)?.role,
      "relative", "acceptance preserves the recipient's local grant without minting staff authority");
    const transferExportAuth = await createAuth(await userStore(transferExportDb), transferExportDb,
      process.env.PUBLIC_ORIGIN);
    let acceptedOwner!: Response;
    const delayedTransferExport = accountDataExportHttp(transferExportDb, transferExportAuth, async () => {
      acceptedOwner = await fetch(oauthBase + ownerTransferPath + "/accept", {
        method: "POST", headers: transferTargetHeaders,
      });
    });
    const transferExportServer = createServer((req, res) => {
      void delayedTransferExport(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => transferExportServer.listen(0, "127.0.0.1", resolve));
    try {
      const exportPort = (transferExportServer.address() as { port: number }).port;
      const exportAfterTransfer = await fetch(`http://127.0.0.1:${exportPort}/api/account/export`, {
        headers: transferTargetHeaders,
      });
      assert.equal(exportAfterTransfer.status, 409,
        "a prepared account export must not report stale ownership after acceptance");
      assert.doesNotMatch(await exportAfterTransfer.text(), /"owned":false/);
    } finally {
      transferExportServer.closeAllConnections();
      await new Promise<void>((resolve) => transferExportServer.close(() => resolve()));
      await transferExportDb.close();
    }
    assert.equal(
      acceptedOwner.status,
      200,
      acceptedOwner.status === 200 ? "" : await acceptedOwner.text(),
    );
    assert.equal(
      (
        await fetch(oauthBase + ownerTransferPath + "/accept", {
          method: "POST",
          headers: transferTargetHeaders,
        })
      ).status,
      409,
      "acceptance is one-use",
    );
    assert.equal(
      (
        await client.query(
          "SELECT user_id FROM archive_owners WHERE archive_id=$1",
          [personalArchiveId],
        )
      ).rows[0]?.user_id,
      "transfer-target",
    );
    const transferRoles = (
      await client.query(
        "SELECT user_id,role FROM archive_memberships WHERE archive_id=$1 AND user_id IN ('transfer-target',$2)",
        [personalArchiveId, newAccountSession.user.id],
      )
    ).rows;
    assert.equal(
      transferRoles.find((row) => row.user_id === "transfer-target")?.role,
      "relative",
    );
    assert.equal(
      transferRoles.find((row) => row.user_id === newAccountSession.user.id)
        ?.role,
      "relative",
    );
    assert.equal((await client.query(`SELECT
      EXISTS(SELECT 1 FROM platform_admins WHERE account_id='transfer-target') OR
      EXISTS(SELECT 1 FROM platform_researchers WHERE account_id='transfer-target') AS staff`)
    ).rows[0].staff, false,
    "archive ownership transfer must not grant platform staff authority");
    const deletionPath = location.replace(/\/tree$/, "/api/account/archive-deletion");
    assert.equal((await fetch(oauthBase + deletionPath, {
      headers: transferOwnerHeaders,
    })).status, 403, "the previous owner cannot delete the archive");
    const deletionPlanResponse = await fetch(oauthBase + deletionPath, {
      headers: transferTargetHeaders,
    });
    assert.equal(deletionPlanResponse.status, 200);
    const deletionPlan = await deletionPlanResponse.json();
    assert.ok(deletionPlan.otherMembers >= 1);
    const deletionHeaders = {
      ...transferTargetHeaders,
      "X-Drevo-Archive-Deletion": "1",
    };
    assert.equal((await fetch(oauthBase + deletionPath, {
      method: "DELETE",
      headers: { ...deletionHeaders, Origin: "https://other.test" },
      body: JSON.stringify({ title: deletionPlan.title, removeCollaborators: true }),
    })).status, 403);
    assert.equal((await fetch(oauthBase + deletionPath, {
      method: "DELETE",
      headers: deletionHeaders,
      body: JSON.stringify({ title: "Wrong name", removeCollaborators: true }),
    })).status, 409);
    assert.equal((await fetch(oauthBase + deletionPath, {
      method: "DELETE",
      headers: deletionHeaders,
      body: JSON.stringify({ title: deletionPlan.title, removeCollaborators: false }),
    })).status, 409);
    assert.equal(await requestAfterLifecycleLogout(
      "archive", "transfer-target", "/api/account/archive-deletion", "DELETE",
      JSON.stringify({ title: deletionPlan.title, removeCollaborators: true }),
    ), 401, "a revoked owner cannot delete the archive");
    assert.equal((await client.query(
      "SELECT count(*)::int AS n FROM archives WHERE id=$1", [personalArchiveId],
    )).rows[0].n, 1);
    assert.equal(existsSync(join(dirname(source), "archives", personalArchiveId)), true);
    const deletedArchive = await fetch(oauthBase + deletionPath, {
      method: "DELETE",
      headers: deletionHeaders,
      body: JSON.stringify({ title: deletionPlan.title, removeCollaborators: true }),
    });
    assert.equal(deletedArchive.status, 200,
      deletedArchive.status === 200 ? "" : await deletedArchive.text());
    assert.equal((await deletedArchive.json()).filesRemoved, true);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM archives WHERE id=$1", [personalArchiveId])).rows[0].n, 0);
    assert.equal(existsSync(join(dirname(source), "archives", personalArchiveId)), false);
    assert.equal((await fetch(oauthBase + location.replace(/\/tree$/, "/api/session"), {
      headers: transferTargetHeaders,
    })).status, 404, "deleted archive cannot be reopened through a warm route");
    const sessionAfterArchiveDeletion = await fetch(oauthBase + "/api/session", {
      headers: transferTargetHeaders,
    }).then((response) => response.json());
    assert.equal(sessionAfterArchiveDeletion.account.id, "transfer-target",
      "deleting one archive must not delete the account or its session");
    const createArchiveHeaders = {
      ...transferTargetHeaders,
      "X-Drevo-New-Archive": "1",
    };
    assert.equal((await fetch(oauthBase + "/api/account/archives", {
      method: "POST",
      headers: { ...createArchiveHeaders, Origin: "https://other.test" },
    })).status, 403);
    const recreatedResponse = await fetch(oauthBase + "/api/account/archives", {
      method: "POST",
      headers: createArchiveHeaders,
    });
    assert.equal(recreatedResponse.status, 201,
      recreatedResponse.status === 201 ? "" : await recreatedResponse.text());
    const recreatedId = (await recreatedResponse.json()).archiveId;
    assert.notEqual(recreatedId, personalArchiveId);
    assert.equal((await fetch(oauthBase + "/api/account/archives", {
      method: "POST", headers: createArchiveHeaders,
    })).status, 409, "a repeated create request cannot make a second owned tree");
    assert.equal((await fetch(oauthBase + `/a/${recreatedId}/api/session`, {
      headers: transferTargetHeaders,
    })).status, 200);
    await client.query("SELECT set_config('drevo.archive_id',$1,false)", [recreatedId]);
    await client.query(
      "INSERT INTO accounts(id,name,created_at) VALUES('deleting-account','Delete me',$1)",
      [new Date().toISOString()],
    );
    await client.query(
      "INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access) VALUES($1,'deleting-account','reader',true,'all')",
      [recreatedId],
    );
    const deletingToken = newSessionToken();
    await client.query(
      "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'deleting-account',$2)",
      [sessionTokenHash(deletingToken), Date.now() + 600_000],
    );
    const deletedPlatformAudit = await client.query<{ id: string }>(`INSERT INTO platform_config_audit(actor_id,action,item_id) VALUES
      ('owner','account_tier_enable_full','deleting-account'),
      ('deleting-account','account_tier_disable_full','reader'),
      ('deleting-account','vk_update','vk-settings') RETURNING id`);
    const deletedChatId = randomUUID();
    const retainedChatId = randomUUID();
    await client.query(
      "INSERT INTO ai_chats(archive_id,id,user_id,access_scope) VALUES($1,$2,'deleting-account','all'),($1,$3,'transfer-target','all')",
      [recreatedId, deletedChatId, retainedChatId],
    );
    const recreatedFiles = join(dirname(oauthApp.archive.db.file), "archives", recreatedId);
    const accountChatFiles = [
      join(recreatedFiles, "uploads", "ai-chat-files", deletedChatId, randomUUID()),
      join(recreatedFiles, "ai-generated-files", deletedChatId, randomUUID()),
    ];
    const retainedChatFiles = [
      join(recreatedFiles, "uploads", "ai-chat-files", retainedChatId, randomUUID()),
      join(recreatedFiles, "ai-generated-files", retainedChatId, randomUUID()),
    ];
    for (const path of [...accountChatFiles, ...retainedChatFiles]) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, "private AI file bytes", { mode: 0o600 });
    }
    const formerChatId = randomUUID();
    const formerChatFiles = [
      join(dirname(source), "uploads", "ai-chat-files", formerChatId, randomUUID()),
      join(dirname(source), "ai-generated-files", formerChatId, randomUUID()),
    ];
    for (const path of formerChatFiles) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, "former archive orphan", { mode: 0o600 });
    }
    const formerExpired = new Date(Date.now() - 25 * 60 * 60_000);
    await utimes(dirname(formerChatFiles[0]), formerExpired, formerExpired);
    await client.query(
      "INSERT INTO archive_audit_entries(archive_id,id,at,actor_id,actor_name,action,entity,entity_id,label,details) VALUES($1,987654,$2,'deleting-account','Delete me','update','archive',$1,'Test','[]'::jsonb)",
      [recreatedId, new Date().toISOString()],
    );
    await client.query(
      "INSERT INTO archive_invitations(archive_id,id,token_hash,role,created_by,created_at,expires_at) VALUES($1,'10000000-0000-4000-8000-000000000001','account-delete-invite','reader','deleting-account',$2,$3)",
      [recreatedId, new Date().toISOString(), new Date(Date.now() + 600_000).toISOString()],
    );
    await client.query(
      "INSERT INTO archive_owner_transfers(archive_id,from_user_id,to_user_id,created_ms,expires_ms) VALUES($1,'transfer-target','deleting-account',$2,$3)",
      [recreatedId, Date.now(), Date.now() + 600_000],
    );
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    await client.query(
      "INSERT INTO person_comments(id,person_id,author_id,author_name,created_ms,text) VALUES(987659,'person-a','deleting-account','Delete me',$1,'Own comment in former tree'),(987660,'person-a','owner','Owner',$1,'Other author remains')",
      [Date.now()],
    );
    await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
    await client.query(
      "INSERT INTO person_comments(id,person_id,author_id,author_name,created_ms,text) VALUES(987661,'person-a','deleting-account','Delete me',$1,'Own comment in another former tree')",
      [Date.now()],
    );
    await client.query("SELECT set_config('drevo.archive_id',$1,false)", [recreatedId]);
    const accountDeletionPath = "/api/account/deletion";
    const deletingHeaders = {
      Cookie: `drevo_session=${deletingToken}`,
      "Content-Type": "application/json",
      "X-Drevo-Account-Deletion": "1",
    };
    const deletionDb = oauthApp.archive.db;
    const revokedDeletionToken = newSessionToken();
    const revokedDeletionHash = sessionTokenHash(revokedDeletionToken);
    await client.query(
      "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'deleting-account',$2)",
      [revokedDeletionHash, Date.now() + 600_000],
    );
    const deletionAuth = await createAuth(await userStore(deletionDb), deletionDb,
      process.env.PUBLIC_ORIGIN);
    let reachedDeletionAuth!: () => void;
    let resumeDeletionAuth!: () => void;
    const deletionAuthReached = new Promise<void>((resolve) => { reachedDeletionAuth = resolve; });
    const deletionAuthGate = new Promise<void>((resolve) => { resumeDeletionAuth = resolve; });
    const guardedDeletion = accountSelfDeletionHttp(deletionDb, {
      ...deletionAuth,
      accountSession: async (req) => {
        const session = await deletionAuth.accountSession(req);
        if (session?.tokenHash === revokedDeletionHash) {
          reachedDeletionAuth();
          await deletionAuthGate;
        }
        return session;
      },
    }, true, process.env.PUBLIC_ORIGIN);
    const deletionServer = createServer((req, res) => {
      void guardedDeletion(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => deletionServer.listen(0, "127.0.0.1", resolve));
    try {
      const port = (deletionServer.address() as { port: number }).port;
      const revokedDelete = fetch(`http://127.0.0.1:${port}${accountDeletionPath}`, {
        method: "DELETE",
        headers: { ...deletingHeaders, Cookie: `drevo_session=${revokedDeletionToken}`,
          Origin: process.env.PUBLIC_ORIGIN! },
        body: JSON.stringify({ name: "Delete me", leaveSharedArchives: true }),
      });
      await Promise.race([
        deletionAuthReached,
        revokedDelete.then(() => { throw new Error("Deletion completed before the session barrier"); }),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(new Error("Deletion did not validate its initial session")), 30_000);
          timer.unref();
        }),
      ]);
      assert.equal((await fetch(oauthBase + "/auth/logout", {
        method: "POST",
        headers: { Cookie: `drevo_session=${revokedDeletionToken}`,
          Origin: process.env.PUBLIC_ORIGIN! },
      })).status, 200, "logout commits the session revocation before deletion resumes");
      assert.equal((await client.query("SELECT 1 FROM account_sessions WHERE token_hash=$1",
        [revokedDeletionHash])).rowCount, 0);
      resumeDeletionAuth();
      const revokedResponse = await revokedDelete;
      assert.equal(revokedResponse.status, 401,
        "a session revoked after initial HTTP auth cannot delete its account");
      assert.equal((await client.query("SELECT count(*)::int AS n FROM accounts WHERE id='deleting-account'")).rows[0].n,
        1, "the revoked request leaves the account intact");
      assert.equal((await client.query("SELECT count(*)::int AS n FROM deleted_account_tombstones WHERE id='deleting-account'")).rows[0].n,
        0, "the revoked request writes no deletion tombstone");
    } finally {
      resumeDeletionAuth();
      deletionServer.closeAllConnections();
      await new Promise<void>((resolve) => deletionServer.close(() => resolve()));
    }
    const accountDeletionPlan = await fetch(oauthBase + accountDeletionPath, {
      headers: deletingHeaders,
    }).then((response) => response.json());
    assert.equal(accountDeletionPlan.name, "Delete me");
    assert.equal(accountDeletionPlan.ownedArchives, 0);
    assert.equal(accountDeletionPlan.sharedArchives, 1);
    assert.equal(accountDeletionPlan.canRedactComments, true);
    assert.equal((await fetch(oauthBase + accountDeletionPath, {
      method: "DELETE", headers: { ...deletingHeaders, Origin: "https://other.test" },
      body: JSON.stringify({ name: "Delete me", leaveSharedArchives: true }),
    })).status, 403);
    assert.equal((await fetch(oauthBase + accountDeletionPath, {
      method: "DELETE", headers: deletingHeaders,
      body: JSON.stringify({ name: "Wrong", leaveSharedArchives: true }),
    })).status, 409);
    assert.equal((await fetch(oauthBase + accountDeletionPath, {
      method: "DELETE", headers: deletingHeaders,
      body: JSON.stringify({ name: "Delete me", leaveSharedArchives: false }),
    })).status, 409);
    const ownerAccountPlan = await fetch(oauthBase + accountDeletionPath, {
      headers: transferTargetHeaders,
    }).then((response) => response.json());
    assert.equal(ownerAccountPlan.ownedArchives, 1);
    assert.equal((await fetch(oauthBase + accountDeletionPath, {
      method: "DELETE", headers: { ...transferTargetHeaders, "X-Drevo-Account-Deletion": "1" },
      body: JSON.stringify({ name: ownerAccountPlan.name, leaveSharedArchives: true }),
    })).status, 409, "an owner must transfer or remove their tree first");
    await client.query("BEGIN");
    await client.query("SELECT set_config('drevo.account_id','owner',true)");
    await client.query("INSERT INTO deleted_account_tombstones(id,redact_comments) VALUES('deleting-account',true)");
    await assert.rejects(
      client.query("SELECT public.runtime_redact_deleted_account_comments('deleting-account')"),
      /Account comment redaction context is missing/,
      "the privileged function rejects another account's transaction context",
    );
    await client.query("ROLLBACK");
    await client.query("BEGIN");
    await client.query("SELECT set_config('drevo.account_id','deleting-account',true)");
    await client.query("INSERT INTO deleted_account_tombstones(id,redact_comments) VALUES('deleting-account',true)");
    const firstRedaction = await client.query("SELECT public.runtime_redact_deleted_account_comments('deleting-account') AS count");
    assert.equal(Number(firstRedaction.rows[0].count), 2);
    const repeatedRedaction = await client.query("SELECT public.runtime_redact_deleted_account_comments('deleting-account') AS count");
    assert.equal(Number(repeatedRedaction.rows[0].count), 2, "repeating cleanup changes no text further");
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',true)");
    assert.equal((await client.query("SELECT text FROM person_comments WHERE id=987659")).rows[0].text,
      "Текст удалён по запросу автора");
    await client.query("SELECT set_config('drevo.archive_id','other-archive',true)");
    assert.equal((await client.query("SELECT text FROM person_comments WHERE id=987661")).rows[0].text,
      "Текст удалён по запросу автора", "privileged cleanup crosses archives without using the request archive");
    await client.query("ROLLBACK");
    const commentWriter = new pg.Client();
    await commentWriter.connect();
    const postCommitDeletion = accountSelfDeletionHttp(deletionDb, {
      ...deletionAuth,
      logout: async () => {
        throw new Error("post-commit session storage is unavailable");
      },
    }, true, process.env.PUBLIC_ORIGIN);
    const postCommitServer = createServer((req, res) => {
      void postCommitDeletion(req, res, new URL(req.url || "/", `http://${req.headers.host}`))
        .catch((error) => { res.destroy(error); });
    });
    await new Promise<void>((resolve) => postCommitServer.listen(0, "127.0.0.1", resolve));
    const postCommitBase = `http://127.0.0.1:${(postCommitServer.address() as { port: number }).port}`;
    let removedAccount: Response;
    try {
      await commentWriter.query("BEGIN");
      await commentWriter.query("SELECT set_config('drevo.archive_id','other-archive',true)");
      await commentWriter.query(
        "INSERT INTO person_comments(id,person_id,author_id,author_name,created_ms,text) VALUES(987662,'person-a','deleting-account','Delete me',$1,'In-flight own comment')",
        [Date.now()],
      );
      let deletionSettled = false;
      const deletionRequest = fetch(postCommitBase + accountDeletionPath, {
        method: "DELETE", headers: deletingHeaders,
        body: JSON.stringify({ accountId: "owner", name: "Delete me", leaveSharedArchives: true, redactComments: true }),
      }).then((response) => { deletionSettled = true; return response; });
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(deletionSettled, false, "deletion waits for an in-flight comment by the same account");
      await commentWriter.query("COMMIT");
      removedAccount = await deletionRequest;
    } finally {
      await commentWriter.query("ROLLBACK").catch(() => {});
      await commentWriter.end();
      postCommitServer.closeAllConnections();
      await new Promise<void>((resolve) => postCommitServer.close(() => resolve()));
    }
    assert.equal(removedAccount.status, 200,
      removedAccount.status === 200 ? "" : await removedAccount.text());
    assert.match(removedAccount.headers.get("set-cookie") || "", /drevo_session=;.*Max-Age=0/,
      "account deletion clears the browser cookie without another database write");
    assert.equal((await client.query(
      "SELECT count(*)::int AS n FROM account_sessions WHERE user_id='deleting-account'",
    )).rows[0].n, 0, "deleting the account revokes every session by cascade");
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    assert.deepEqual((await client.query("SELECT author_id,text FROM person_comments WHERE id=987659")).rows[0],
      { author_id: "deleted-account", text: "Текст удалён по запросу автора" });
    assert.equal((await client.query("SELECT text FROM person_comments WHERE id=987660")).rows[0].text,
      "Other author remains", "a spoofed accountId cannot redact another author's comment");
    await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
    assert.deepEqual((await client.query("SELECT author_id,text FROM person_comments WHERE id=987661")).rows[0],
      { author_id: "deleted-account", text: "Текст удалён по запросу автора" },
      "comments in another archive left before deletion are redacted");
    assert.equal((await client.query("SELECT text FROM person_comments WHERE id=987662")).rows[0].text,
      "Текст удалён по запросу автора", "in-flight comment is redacted before deletion commits");
    await client.query(
      "INSERT INTO person_comments(id,person_id,author_id,author_name,created_ms,text) VALUES(987663,'person-a','deleting-account','Delete me',$1,'Late own comment')",
      [Date.now()],
    );
    assert.deepEqual((await client.query("SELECT author_id,text FROM person_comments WHERE id=987663")).rows[0],
      { author_id: "deleted-account", text: "Текст удалён по запросу автора" },
      "a stale writer cannot add unredacted text after account deletion");
    await client.query("SELECT set_config('drevo.archive_id',$1,false)", [recreatedId]);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM accounts WHERE id='deleting-account'")).rows[0].n, 0);
    assert.deepEqual((await client.query(`SELECT actor_id,action,item_id
      FROM platform_config_audit WHERE id=ANY($1::bigint[])
      ORDER BY action`, [deletedPlatformAudit.rows.map((row) => row.id)])).rows,
      [{ actor_id: 'deleted-account', action: 'account_tier_disable_full', item_id: 'reader' },
        { actor_id: 'owner', action: 'account_tier_enable_full', item_id: 'deleted-account' },
        { actor_id: 'deleted-account', action: 'vk_update', item_id: 'vk-settings' }],
      "deletion anonymizes tier subjects and all platform audit actor attribution");
    assert.equal((await client.query("SELECT count(*)::int AS n FROM archive_memberships WHERE user_id='deleting-account'")).rows[0].n, 0);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM ai_chats WHERE user_id='deleting-account'")).rows[0].n, 0);
    for (let attempt = 0; attempt < 100 && accountChatFiles.some((path) => existsSync(path)); attempt++)
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(accountChatFiles.map((path) => existsSync(path)), [false, false],
      "post-commit cleanup removes both attachment and generated AI bytes");
    assert.deepEqual(retainedChatFiles.map((path) => existsSync(path)), [true, true],
      "deleting one account preserves another member's AI files");
    for (const path of accountChatFiles) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, "orphan after crash", { mode: 0o600 });
    }
    const expired = new Date(Date.now() - 25 * 60 * 60_000);
    await utimes(dirname(accountChatFiles[0]), expired, expired);
    const recreatedDb = await openPostgresDatabase(recreatedId, join(recreatedFiles, "source.sqlite"));
    try {
      const recreatedChats = aiChatStore(recreatedDb);
      await aiAttachmentStore(join(recreatedFiles, "uploads"), recreatedChats).prune();
      const generated = generatedResearchFileStore(recreatedDb,
        join(recreatedFiles, "uploads"), recreatedChats);
      await generated.prune();
      generated.close();
    } finally {
      await recreatedDb.close();
    }
    assert.deepEqual(accountChatFiles.map((path) => existsSync(path)), [false, false],
      "startup/periodic orphan pruning removes files after a missed post-commit cleanup");
    assert.deepEqual(retainedChatFiles.map((path) => existsSync(path)), [true, true],
      "orphan pruning preserves another member's live chat files");
    // The active former archive's minute timer may already have removed its
    // generated orphan. The contract is eventual cleanup and preservation of
    // live chats, not retention until this explicit pruning pass.
    const formerChats = aiChatStore(app.archive.db);
    await aiAttachmentStore(join(dirname(source), "uploads"), formerChats).prune();
    const formerGenerated = generatedResearchFileStore(app.archive.db,
      join(dirname(source), "uploads"), formerChats);
    await formerGenerated.prune();
    formerGenerated.close();
    assert.deepEqual(formerChatFiles.map((path) => existsSync(path)), [false, false],
      "an active former archive eventually removes orphan files without an account membership");
    assert.equal((await client.query("SELECT count(*)::int AS n FROM archive_invitations WHERE created_by='deleting-account'")).rows[0].n, 0);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM archive_owner_transfers WHERE to_user_id='deleting-account'")).rows[0].n, 0);
    assert.deepEqual((await client.query("SELECT actor_id,actor_name FROM archive_audit_entries WHERE archive_id=$1 AND id=987654", [recreatedId])).rows[0],
      { actor_id: "deleted-account", actor_name: "Удалённый участник" });
    assert.equal((await fetch(oauthBase + accountDeletionPath, { headers: deletingHeaders })).status, 401);
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    await client.query(
      "INSERT INTO accounts(id,name,created_at) VALUES('former-member','Former member',$1)",
      [new Date().toISOString()],
    );
    await client.query(
      "INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access) VALUES('runtime-test','former-member','reader',true,'all')",
    );
    await client.query(
      "INSERT INTO archive_audit_entries(archive_id,id,at,actor_id,actor_name,action,entity,entity_id,label,details) VALUES('runtime-test',987655,$1,'former-member','Former member','update','archive','runtime-test','History','[]'::jsonb)",
      [new Date().toISOString()],
    );
    await client.query(
      `INSERT INTO archive_audit_entries(archive_id,id,at,actor_id,actor_name,action,entity,entity_id,label,details)
       VALUES('runtime-test',987657,$1,'owner','Owner','Передано владение деревом','user','former-member','Former member',
         '[{"field":"Владелец","before":"former-member","after":"owner"}]'::jsonb)`,
      [new Date().toISOString()],
    );
    await client.query(
      "INSERT INTO person_comments(person_id,author_id,author_name,created_ms,text) VALUES('person-a','former-member','Former member',$1,'Historical comment')",
      [Date.now()],
    );
    const oldShareToken = "A".repeat(43);
    const oldMcpToken = `drevo_mcp_${"B".repeat(43)}`;
    const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
    await client.query(
      `INSERT INTO share_links(id,token_hash,title,anchor_id,person_ids,created_at,expires_at,created_by,created_name)
       VALUES('former-share',$1,'Former link','person-a','["person-a"]'::jsonb,$2,$3,'former-member','Former member')`,
      [tokenHash(oldShareToken), new Date().toISOString(), new Date(Date.now() + 600_000).toISOString()],
    );
    await client.query(
      `INSERT INTO mcp_tokens(id,token_hash,token_hint,name,scopes,created_at,created_by)
       VALUES('former-mcp',$1,'old','Former token','["tree:read"]'::jsonb,$2,'former-member')`,
      [tokenHash(oldMcpToken), new Date().toISOString()],
    );
    await client.query(
      `INSERT INTO research_suggestions(id,kind,status,person_id,payload,reason,evidence,base_revision,created_at,created_by)
       VALUES('former-suggestion','person_update','accepted','person-a','{}'::jsonb,'History','[]'::jsonb,0,$1,'former-member')`,
      [new Date().toISOString()],
    );
    await client.query("UPDATE people SET data=jsonb_set(data,'{createdBy}',to_jsonb('former-member'::text)) WHERE id='person-a'");
    await client.query(
      `INSERT INTO people(archive_id,id,ordinal,data)
       SELECT 'runtime-test','former-union-peer',
         (SELECT COALESCE(max(ordinal),0)+1 FROM people WHERE archive_id='runtime-test'),
         jsonb_set(jsonb_set(data,'{id}',to_jsonb('former-union-peer'::text)),
           '{createdBy}',to_jsonb('owner'::text))
       FROM people WHERE id='person-a'`,
    );
    const formerUnion = { id: "former-union", participants: ["person-a", "former-union-peer"],
      type: "partnership", createdBy: "former-member", note: "Keep this note" };
    const unrelatedUnion = { ...formerUnion, id: "unrelated-union", createdBy: "owner" };
    for (const union of [formerUnion, unrelatedUnion])
      await client.query(
        `INSERT INTO family_unions(archive_id,id,participant_a,participant_b,data)
         VALUES('runtime-test',$1,'person-a','former-union-peer',$2::jsonb)`,
        [union.id, JSON.stringify(union)],
      );
    const formerAnnotationDocumentId = "11111111-1111-4111-8111-111111111160";
    const otherArchiveAnnotationDocumentId = "11111111-1111-4111-8111-111111111161";
    const formerAnnotationId = "22222222-2222-4222-8222-222222222260";
    const formerAnnotation = { id: formerAnnotationId, page: 1, x: 0.1, y: 0.1,
      width: 0.2, height: 0.2, text: "Keep family note", authorId: "former-member",
      authorName: "Former member", createdAt: "2026-01-01T00:00:00.000Z" };
    const ownerAnnotation = { ...formerAnnotation, id: "22222222-2222-4222-8222-222222222261",
      authorId: "owner", authorName: "Owner" };
    for (const [archiveId, documentId, annotations] of [
      ["runtime-test", formerAnnotationDocumentId, [formerAnnotation, ownerAnnotation]],
      ["other-archive", otherArchiveAnnotationDocumentId, [formerAnnotation]],
    ] as const) {
      await client.query("SELECT set_config('drevo.archive_id',$1,false)", [archiveId]);
      await client.query(`INSERT INTO documents(archive_id,id,ordinal,title,title_search,file_name,file_size,uploaded_by,created_at,annotations)
        VALUES($1,$2,(SELECT COALESCE(max(ordinal),0)+1 FROM documents WHERE archive_id=$1),
          'Former annotations','former annotations',$3,1,'owner',now(),$4)`,
      [archiveId, documentId, `${documentId}.pdf`, JSON.stringify(annotations)]);
    }
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");
    await client.query(
      `INSERT INTO history(archive_id,revision,saved_at,data) VALUES
       ('runtime-test',987656,$1,'{"people":[{"id":"person-a","createdBy":"former-member","name":"Preserved"}],"photos":[],"links":[]}'::jsonb)`,
      [new Date().toISOString()],
    );
    await client.query("BEGIN");
    await client.query("SELECT set_config('drevo.account_id','former-member',true)");
    await client.query("INSERT INTO deleted_account_tombstones(id) VALUES('former-member')");
    await client.query("SELECT public.runtime_anonymize_deleted_account_history('former-member')");
    const once = (await client.query("SELECT data FROM history WHERE revision=987656")).rows[0].data;
    const unionOnce = (await client.query("SELECT data FROM family_unions WHERE id='former-union'")).rows[0].data;
    await client.query("SELECT public.runtime_anonymize_deleted_account_history('former-member')");
    assert.deepEqual((await client.query("SELECT data FROM history WHERE revision=987656")).rows[0].data, once,
      "a repeated cleanup does not change the historical snapshot again");
    assert.deepEqual((await client.query("SELECT data FROM family_unions WHERE id='former-union'")).rows[0].data,
      unionOnce, "a repeated cleanup does not change the union again");
    await client.query("ROLLBACK");
    await client.query(
      "DELETE FROM archive_memberships WHERE archive_id='runtime-test' AND user_id='former-member'",
    );
    const formerToken = newSessionToken();
    await client.query(
      "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'former-member',$2)",
      [sessionTokenHash(formerToken), Date.now() + 600_000],
    );
    const formerDeletion = await fetch(oauthBase + accountDeletionPath, {
      method: "DELETE",
      headers: { Cookie: `drevo_session=${formerToken}`, "Content-Type": "application/json", "X-Drevo-Account-Deletion": "1" },
      body: JSON.stringify({ name: "Former member", leaveSharedArchives: false }),
    });
    assert.equal(formerDeletion.status, 200,
      formerDeletion.status === 200 ? "" : await formerDeletion.text());
    assert.deepEqual((await client.query("SELECT actor_id,actor_name FROM archive_audit_entries WHERE id=987655")).rows[0],
      { actor_id: "deleted-account", actor_name: "Удалённый участник" },
      "a former member's historical attribution is physically anonymized");
    const userAudit = (await client.query("SELECT actor_id,entity_id,label,details FROM archive_audit_entries WHERE id=987657")).rows[0];
    assert.equal(userAudit.actor_id, "owner");
    assert.equal(userAudit.entity_id, "deleted-account");
    assert.equal(userAudit.label, "Удалённый участник");
    assert.deepEqual(userAudit.details, [{ field: "Владелец", before: "deleted-account", after: "owner" }]);
    assert.deepEqual((await client.query("SELECT author_id,author_name FROM person_comments WHERE text='Historical comment'")).rows[0],
      { author_id: "deleted-account", author_name: "Удалённый участник" });
    assert.equal((await client.query("SELECT created_by FROM research_suggestions WHERE id='former-suggestion'")).rows[0].created_by, "deleted-account");
    assert.equal((await client.query("SELECT data->>'createdBy' AS creator FROM people WHERE id='person-a'")).rows[0].creator, "deleted-account");
    assert.deepEqual((await client.query("SELECT data FROM family_unions WHERE id='former-union'")).rows[0].data,
      { ...formerUnion, createdBy: "deleted-account" },
      "former members lose live union authorship without changing union details");
    assert.deepEqual((await client.query("SELECT data FROM family_unions WHERE id='unrelated-union'")).rows[0].data,
      unrelatedUnion, "another author's union is unchanged");
    assert.deepEqual(JSON.parse((await client.query("SELECT annotations FROM documents WHERE id=$1", [formerAnnotationDocumentId])).rows[0].annotations),
      [{ ...formerAnnotation, authorId: "deleted-account", authorName: "Удалённый участник" }, ownerAnnotation],
    "account deletion anonymizes only the matching annotation without changing its text or another author");
    await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
    assert.equal((await client.query("SELECT count(*)::int AS n FROM family_unions WHERE id='former-union'")).rows[0].n,
      0, "the other archive cannot read the union through RLS");
    assert.deepEqual(JSON.parse((await client.query("SELECT annotations FROM documents WHERE id=$1", [otherArchiveAnnotationDocumentId])).rows[0].annotations),
      [{ ...formerAnnotation, authorId: "deleted-account", authorName: "Удалённый участник" }],
    "privileged cleanup also anonymizes annotations in archives the account left earlier");
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    await client.query("INSERT INTO accounts(id,name,created_at) VALUES('former-member','Returned member',$1)",
      [new Date().toISOString()]);
    await client.query("INSERT INTO account_tiers(account_id,full_access) VALUES('former-member',false)");
    await client.query(
      "INSERT INTO archive_memberships(archive_id,user_id,role,approved,tree_access) VALUES('runtime-test','former-member','researcher',true,'all')",
    );
    const returnedToken = newSessionToken();
    await client.query("INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES($1,'former-member',$2)",
      [sessionTokenHash(returnedToken), Date.now() + 600_000]);
    const returnedHeaders = { Cookie: `drevo_session=${returnedToken}` };
    const returnedSession = await fetch(securedBase + "/api/session", { headers: returnedHeaders })
      .then((response) => response.json());
    assert.equal(returnedSession.user.role, "relative");
    assert.equal(returnedSession.user.treeRole, "relative");
    assert.equal(returnedSession.user.globalRole, null,
      "re-registration must not recreate a global staff grant from an old local role");
    assert.equal(returnedSession.canEdit, true);
    const newComment = await fetch(securedBase + "/api/people/person-a/discussion", {
      method: "POST",
      headers: { ...returnedHeaders, Origin: process.env.PUBLIC_ORIGIN!, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Comment after re-registration" }),
    });
    assert.equal(newComment.status, 201, newComment.status === 201 ? "" : await newComment.text());
    const newCommentItem = (await newComment.json()).item as {
      id: number; author: string; canEdit: boolean;
    };
    assert.equal(newCommentItem.author, "Returned member",
      "a live re-registered account must retain attribution on new comments");
    assert.equal(newCommentItem.canEdit, true,
      "a live re-registered account can edit its new comments");
    assert.deepEqual((await client.query(
      "SELECT author_id,author_name FROM person_comments WHERE id=$1", [newCommentItem.id],
    )).rows[0], { author_id: "former-member", author_name: "Returned member" });
    const editedNewComment = await fetch(securedBase + `/api/people/person-a/discussion/${newCommentItem.id}`, {
      method: "PATCH",
      headers: { ...returnedHeaders, Origin: process.env.PUBLIC_ORIGIN!, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Edited after re-registration", editedAt: null }),
    });
    assert.equal(editedNewComment.status, 200,
      "the re-registered author can edit only its own newly written comment");
    assert.deepEqual((await client.query(
      "SELECT author_id,author_name FROM runtime_visible_person_comments WHERE text='Historical comment'",
    )).rows[0], { author_id: "deleted-account", author_name: "Удалённый участник" },
    "the predecessor's old comment remains anonymized during re-registration");
    await client.query("DELETE FROM person_comments WHERE id=$1", [newCommentItem.id]);
    await client.query("DELETE FROM archive_audit_entries WHERE entity='person_comment' AND entity_id=$1",
      [String(newCommentItem.id)]);
    const returnedFamily = await fetch(securedBase + "/api/family", { headers: returnedHeaders })
      .then((response) => response.json());
    assert.equal(returnedFamily.family.unions.find((union: { id: string }) =>
      union.id === "former-union")?.createdBy, "deleted-account");
    await client.query("INSERT INTO platform_researchers(account_id) VALUES('former-member')");
    const returnedStaffSession = await fetch(securedBase + "/api/session", { headers: returnedHeaders })
      .then((response) => response.json());
    assert.equal(returnedStaffSession.user.role, "relative");
    assert.equal(returnedStaffSession.user.globalRole, "researcher");
    const forgedUnion = structuredClone(returnedFamily.family);
    forgedUnion.unions.find((union: { id: string }) => union.id === "former-union").note = "Taken over";
    assert.equal((await fetch(securedBase + "/api/family", {
      method: "PUT",
      headers: { ...returnedHeaders, Origin: process.env.PUBLIC_ORIGIN!,
        "Content-Type": "application/json", "If-Match": String(returnedFamily.revision) },
      body: JSON.stringify(forgedUnion),
    })).status, 403, "re-registering the same ID does not restore union edit rights");
    const annotationPath = `/api/documents/${formerAnnotationDocumentId}/annotations`;
    const returnedAnnotations = await fetch(securedBase + annotationPath, { headers: returnedHeaders });
    assert.equal(returnedAnnotations.status, 200);
    const annotationItems = (await returnedAnnotations.json()).items as Array<{ id: string; authorId: string; authorName: string; canDelete: boolean }>;
    assert.deepEqual(annotationItems.find((item) => item.id === formerAnnotationId),
      { ...formerAnnotation, authorId: "deleted-account", authorName: "Удалённый участник", canDelete: true, canEdit: false },
    "researcher moderation leaves the predecessor's author identity anonymized");
    await client.query("DELETE FROM platform_researchers WHERE account_id='former-member'");
    const returnedRelativeAnnotations = await fetch(securedBase + annotationPath, { headers: returnedHeaders })
      .then(response => response.json());
    assert.equal(returnedRelativeAnnotations.items.find((item: { id: string }) => item.id === formerAnnotationId)?.canDelete, false,
      "re-registering the same ID as a relative does not regain annotation ownership");
    assert.equal((await fetch(securedBase + `${annotationPath}/${formerAnnotationId}`, {
      method: "DELETE",
      headers: { ...returnedHeaders, Origin: process.env.PUBLIC_ORIGIN! },
    })).status, 403, "a returned relative cannot delete its predecessor's shared annotation");
    await client.query("INSERT INTO platform_researchers(account_id) VALUES('former-member')");
    assert.equal((await fetch(securedBase + `${annotationPath}/${formerAnnotationId}`, {
      method: "DELETE", headers: { ...returnedHeaders, Origin: process.env.PUBLIC_ORIGIN! },
    })).status, 200, "a researcher can moderate an anonymized annotation in an accessible document");
    await client.query("DELETE FROM documents WHERE id=$1", [formerAnnotationDocumentId]);
    await client.query("SELECT set_config('drevo.archive_id','other-archive',false)");
    await client.query("DELETE FROM documents WHERE id=$1", [otherArchiveAnnotationDocumentId]);
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    await client.query("DELETE FROM platform_researchers WHERE account_id='former-member'");
    await client.query("DELETE FROM archive_memberships WHERE user_id='former-member'");
    await client.query("DELETE FROM accounts WHERE id='former-member'");
    await client.query("DELETE FROM family_unions WHERE id IN ('former-union','unrelated-union')");
    await client.query("DELETE FROM people WHERE id='former-union-peer'");
    await client.query("UPDATE archives SET revision=revision+1 WHERE id='runtime-test'");
    const historicalSnapshot = (await client.query("SELECT revision,data FROM history WHERE revision=987656")).rows[0];
    assert.equal(historicalSnapshot.revision, "987656");
    assert.deepEqual(historicalSnapshot.data, {
      people: [{ id: "person-a", createdBy: "deleted-account", name: "Preserved" }], photos: [], links: [],
    });
    const oldShare = (await client.query("SELECT created_by,created_name,revoked_at FROM share_links WHERE id='former-share'")).rows[0];
    assert.equal(oldShare.created_by, "deleted-account");
    assert.equal(oldShare.created_name, "Удалённый участник");
    assert.ok(oldShare.revoked_at);
    const oldMcp = (await client.query("SELECT created_by,revoked_at FROM mcp_tokens WHERE id='former-mcp'")).rows[0];
    assert.equal(oldMcp.created_by, "deleted-account");
    assert.ok(oldMcp.revoked_at);
    await client.query("SELECT set_config('drevo.archive_id',$1,false)", [recreatedId]);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM archive_audit_entries WHERE id=987655")).rows[0].n, 0,
      "RLS still hides another archive after account deletion");
    await client.query("SELECT set_config('drevo.archive_id','runtime-test',false)");
    assert.equal((await client.query("SELECT actor_name FROM runtime_visible_audit_entries WHERE id=987655")).rows[0].actor_name, "Удалённый участник");
    assert.equal((await client.query("SELECT author_name FROM runtime_visible_person_comments WHERE text='Historical comment'")).rows[0].author_name, "Удалённый участник");
    const visibleComments = await fetch(securedBase + "/api/people/person-a/discussion", {
      headers: ownerHeaders,
    }).then((response) => response.json());
    assert.equal(visibleComments.items.find((item: { text: string }) => item.text === "Historical comment")?.author, "Удалённый участник");
    assert.equal(visibleComments.items.find((item: { text: string }) => item.text === "Historical comment")?.authorPersonId, null);
    assert.equal((await client.query("SELECT created_by FROM runtime_visible_research_suggestions WHERE id='former-suggestion'")).rows[0].created_by, "deleted-account");
    assert.equal((await sharesStore(app.archive.db).get(oldShareToken)), null,
      "a share created by a former member stops working when their account is deleted");
    assert.equal(await publicShareAccess(app.archive.db)("runtime-test", oldShareToken), false,
      "a deleted creator cannot use a share to open the archive runtime");
    assert.equal((await fetch(securedBase + "/mcp", { method: "POST",
      headers: { ...ownerHeaders, Authorization: `Bearer ${oldMcpToken}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    })).status, 404, "legacy credentials cannot re-enable the removed transport");
    assert.equal((await auditStore(app.archive.db).list({ before: 987656 })).items.find((entry) => entry.id === 987655)?.actorName, "Удалённый участник");
    const portableAfterDeletion = await fetch(securedBase + "/api/drevo/export", { headers: ownerHeaders });
    assert.equal(portableAfterDeletion.status, 200);
    const portableAfterDeletionPath = join(directory, "after-account-deletion.drevo");
    writeFileSync(portableAfterDeletionPath, Buffer.from(await portableAfterDeletion.arrayBuffer()));
    const portableZip = await openPromise(portableAfterDeletionPath);
    let portableComments: Array<{ text: string; authorId: string; authorName: string }> = [];
    for await (const entry of portableZip.eachEntry()) {
      if (entry.fileName !== "archive.json") continue;
      const chunks: Buffer[] = [];
      for await (const chunk of await portableZip.openReadStreamPromise(entry)) chunks.push(Buffer.from(chunk));
      portableComments = JSON.parse(Buffer.concat(chunks).toString()).comments;
    }
    const historicalPortableComment = portableComments.find((comment) => comment.text === "Historical comment");
    assert.equal(historicalPortableComment?.authorId, "deleted-account");
    assert.equal(historicalPortableComment?.authorName, "Удалённый участник");
    await client.query(
      "SELECT set_config('drevo.archive_id','runtime-test',false)",
    );
  } finally {
    await oauthApp.close();
    if (originalClientId === undefined) delete process.env.YANDEX_CLIENT_ID;
    else process.env.YANDEX_CLIENT_ID = originalClientId;
    if (originalClientSecret === undefined) delete process.env.YANDEX_CLIENT_SECRET;
    else process.env.YANDEX_CLIENT_SECRET = originalClientSecret;
  }
  await verifyEmailAccounts(app.archive.db, client);
  // Audit provenance and undo stay inside the selected archive under non-superuser RLS.
  const beforeBatch = await app.archive.read();
  const batchPlan = planAdditions(beforeBatch.family, {
    format: "drevo.reviewed-add-only", version: 1,
    newPeople: [{ id: "pg-import-only", name: "Импорт", surname: "Проверка" }],
  }, "owner");
  const addedBatch = await app.archive.write(batchPlan.family, beforeBatch.revision, undefined, {
    operation: "import_additions",
  });
  assert.equal((await listAdditionBatches(app.archive.db))[0].count, 1);
  assert.equal((await listAdditionBatches(otherApp.archive.db)).length, 0);
  await assert.rejects(planUndoAdditions(otherApp.archive.db, (await otherApp.archive.read()).family, addedBatch.revision), /не найден/);
  const undoBatch = await planUndoAdditions(app.archive.db, addedBatch.family, addedBatch.revision);
  assert.equal(undoBatch.preview.errorCount, 0);
  assert.deepEqual(undoBatch.family, beforeBatch.family);
  await app.archive.write(undoBatch.family, addedBatch.revision, undefined, {
    knownPrevious: addedBatch.family,
    afterWrite: (db) =>
      auditStore(db).record(
        {
          action: "undo_import_additions",
          entity: "archive",
          entityId: `import:${addedBatch.revision}`,
          label: "Отмена импорта",
          personIds: [],
          details: [],
        },
        undefined,
        addedBatch.revision + 1,
      ),
  });
  assert.equal((await listAdditionBatches(app.archive.db))[0].undone, true);
  await assert.rejects(planUndoAdditions(app.archive.db, beforeBatch.family, addedBatch.revision), /уже отменён/);
  const beforeBackfill = await otherApp.archive.read();
  const backfillFamily = structuredClone(beforeBackfill.family);
  backfillFamily.people[0].deceased = true;
  await otherApp.archive.write(backfillFamily, beforeBackfill.revision);
  await publishedPeopleStore(otherApp.archive.db).publish("person-a", "owner");
  await app.archive.db.prepare("", "UPDATE discovery_index_state SET ready=false WHERE singleton=true").run();
  const placeSource = {
    id: "pg-place-claim", title: "Запись о месте", type: "архивная запись",
    author: "", institution: "", archive: "ГАСО", fond: "6", opis: "13",
    delo: "104", sheet: "7", reference: "л. 7", url: "", accessedAt: "",
    description: "", documentIds: [],
  };
  await sourceCatalogStore(app.archive.db).insert(placeSource);
  const placeBefore = await app.archive.read();
  const placeNext = structuredClone(placeBefore.family);
  const placePerson = placeNext.people[0];
  placePerson.birthPlace = "Тула";
  placePerson.deathPlace = "Казань";
  placePerson.occupation = "Столяр";
  placePerson.maidenName = "Иванова";
  placePerson.birthPlaceClaim = { value: "Тула", sources: [sourceCitation(placeSource)], confidence: "confirmed" };
  placePerson.deathPlaceClaim = { value: "Казань", sources: [sourceCitation(placeSource)], confidence: "conflicting" };
  placePerson.occupationClaim = { value: "Столяр", sources: [sourceCitation(placeSource)] };
  placePerson.maidenNameClaim = { value: "Иванова", sources: [sourceCitation(placeSource)] };
  placePerson.events = [...(placePerson.events || []), { id: "pg-event-place", type: "move",
    date: "1901", dateClaim: { value: "1901", sources: [sourceCitation(placeSource)] },
    place: "Москва", placeClaim: { value: "Москва", sources: [sourceCitation(placeSource)] } }];
  const placeToken = newSessionToken();
  await app.archive.db.prepare("", "INSERT INTO account_sessions(token_hash,user_id,expires_at) VALUES(?,'owner',?)")
    .run(sessionTokenHash(placeToken), Date.now() + 60_000);
  const placeHeaders = { ...ownerHeaders, Cookie: `drevo_session=${placeToken}` };
  const postPlaceChanges = (before: typeof placeBefore.family, next: typeof placeBefore.family,
    revision: number) => fetch(securedBase + "/api/family/changes", {
      method: "POST", headers: { ...placeHeaders, "If-Match": String(revision) },
      body: JSON.stringify({ changes: archiveChanges(before, next) }),
    });
  const placeSaved = await postPlaceChanges(placeBefore.family, placeNext, placeBefore.revision);
  assert.equal(placeSaved.status, 200, await placeSaved.text());
  const placeStored = await app.archive.read();
  assert.equal(placeStored.family.people[0].birthPlaceClaim?.sources[0].catalogId, placeSource.id);
  assert.equal(placeStored.family.people[0].deathPlaceClaim?.sources[0].catalogId, placeSource.id);
  assert.equal(placeStored.family.people[0].occupationClaim?.sources[0].catalogId, placeSource.id);
  assert.equal(placeStored.family.people[0].maidenNameClaim?.sources[0].catalogId, placeSource.id);
  assert.equal(placeStored.family.people[0].events?.find((event) => event.id === "pg-event-place")
    ?.placeClaim?.sources[0].catalogId, placeSource.id);
  assert.equal(placeStored.family.people[0].events?.find((event) => event.id === "pg-event-place")
    ?.dateClaim?.sources[0].catalogId, placeSource.id);
  assert.equal(placeStored.family.people[0].birthPlaceClaim?.confidence, "confirmed");
  assert.equal(placeStored.family.people[0].deathPlaceClaim?.confidence, "conflicting");
  assert.equal((await app.archive.db.prepare("", "SELECT data->'birthPlaceClaim'->>'value' AS place FROM people WHERE id=?")
    .get(placePerson.id))?.place, "Тула", "PostgreSQL stores the exact linked place value");
  assert.equal((await app.archive.db.prepare("", "SELECT data->'occupationClaim'->>'value' AS occupation FROM people WHERE id=?")
    .get(placePerson.id))?.occupation, "Столяр", "PostgreSQL stores the exact linked occupation value");
  assert.equal((await app.archive.db.prepare("", "SELECT data->'maidenNameClaim'->>'value' AS surname FROM people WHERE id=?")
    .get(placePerson.id))?.surname, "Иванова", "PostgreSQL stores the exact linked birth surname");
  assert.equal((await app.archive.db.prepare("", "SELECT event.value->'placeClaim'->>'value' AS place FROM people, jsonb_array_elements(data->'events') AS event(value) WHERE id=? AND event.value->>'id'='pg-event-place'")
    .get(placePerson.id))?.place, "Москва", "PostgreSQL stores the exact linked event place");
  assert.equal((await app.archive.db.prepare("", "SELECT event.value->'dateClaim'->>'value' AS date FROM people, jsonb_array_elements(data->'events') AS event(value) WHERE id=? AND event.value->>'id'='pg-event-place'")
    .get(placePerson.id))?.date, "1901", "PostgreSQL stores the exact linked event date");
  assert.equal(await sourceCatalogStore(otherApp.archive.db).get(placeSource.id), null,
    "another PostgreSQL archive cannot read the source");
  const foreignBefore = await otherApp.archive.read();
  const foreignNext = structuredClone(foreignBefore.family);
  foreignNext.people[0].birthPlace = "Тула";
  foreignNext.people[0].birthPlaceClaim = { value: "Тула", sources: [sourceCitation(placeSource)] };
  await assert.rejects(otherApp.archive.write(foreignNext, foreignBefore.revision), /Источник отсутствует/);
  const foreignOccupation = structuredClone(foreignBefore.family);
  foreignOccupation.people[0].occupation = "Столяр";
  foreignOccupation.people[0].occupationClaim = { value: "Столяр", sources: [sourceCitation(placeSource)] };
  await assert.rejects(otherApp.archive.write(foreignOccupation, foreignBefore.revision), /Источник отсутствует/);
  const foreignSurname = structuredClone(foreignBefore.family);
  foreignSurname.people[0].maidenName = "Иванова";
  foreignSurname.people[0].maidenNameClaim = { value: "Иванова", sources: [sourceCitation(placeSource)] };
  await assert.rejects(otherApp.archive.write(foreignSurname, foreignBefore.revision), /Источник отсутствует/);
  const foreignEvent = structuredClone(foreignBefore.family);
  foreignEvent.people[0].events = [{ id: "foreign-event", type: "move", place: "Москва",
    placeClaim: { value: "Москва", sources: [sourceCitation(placeSource)] } }];
  await assert.rejects(otherApp.archive.write(foreignEvent, foreignBefore.revision), /Источник отсутствует/);
  const foreignEventDate = structuredClone(foreignBefore.family);
  foreignEventDate.people[0].events = [{ id: "foreign-event-date", type: "move", date: "1901",
    dateClaim: { value: "1901", sources: [sourceCitation(placeSource)] } }];
  await assert.rejects(otherApp.archive.write(foreignEventDate, foreignBefore.revision), /Источник отсутствует/);
  const changedPlace = structuredClone(placeStored.family);
  changedPlace.people[0].birthPlace = "Другая Тула";
  assert.equal((await postPlaceChanges(placeStored.family, changedPlace, placeStored.revision)).status, 400);
  assert.equal((await app.archive.read()).family.people[0].birthPlace, "Тула");
  const changedEventPlace = structuredClone(placeStored.family);
  changedEventPlace.people[0].events!.find((event) => event.id === "pg-event-place")!.place = "Другая Москва";
  assert.equal((await postPlaceChanges(placeStored.family, changedEventPlace, placeStored.revision)).status, 400);
  assert.equal((await app.archive.read()).family.people[0].events?.find((event) => event.id === "pg-event-place")?.place, "Москва");
  const changedEventDate = structuredClone(placeStored.family);
  changedEventDate.people[0].events!.find((event) => event.id === "pg-event-place")!.date = "1902";
  assert.equal((await postPlaceChanges(placeStored.family, changedEventDate, placeStored.revision)).status, 400);
  assert.equal((await app.archive.read()).family.people[0].events?.find((event) => event.id === "pg-event-place")?.date, "1901");
  const changedOccupation = structuredClone(placeStored.family);
  changedOccupation.people[0].occupation = "Учитель";
  assert.equal((await postPlaceChanges(placeStored.family, changedOccupation, placeStored.revision)).status, 400);
  assert.equal((await app.archive.read()).family.people[0].occupation, "Столяр");
  const changedSurname = structuredClone(placeStored.family);
  changedSurname.people[0].maidenName = "Петрова";
  assert.equal((await postPlaceChanges(placeStored.family, changedSurname, placeStored.revision)).status, 400);
  assert.equal((await app.archive.read()).family.people[0].maidenName, "Иванова");
  const unionFixture = await app.archive.read();
  const unionWithPeer = structuredClone(unionFixture.family);
  const unionPeople = [unionFixture.family.people[0].id,
    "pg-union-identity-peer", "pg-union-identity-alternative"] as const;
  assert.equal(new Set(unionPeople).size, 3,
    "union identity revocation requires three distinct people");
  for (const id of unionPeople.slice(1))
    unionWithPeer.people.push({ id, createdBy: "owner",
      name: "Peer", surname: "Fixture", patronymic: "", sex: "u", birth: "",
      birthPlace: "", parents: [], spouses: [], generation: 1, column: 0, sources: [] });
  await app.archive.write(unionWithPeer, unionFixture.revision);
  const unionBefore = await app.archive.read();
  const unionWithEvidence = structuredClone(unionBefore.family);
  unionWithEvidence.unions = [...(unionWithEvidence.unions || []), {
    id: "pg-union-source-identity", participants: [unionPeople[0], unionPeople[1]],
    type: "marriage" as const, createdBy: "owner", note: "Keep this note",
    sources: [{ title: "Семейная запись", type: "архив", reference: "л. 2" }],
    formation: { date: "1900", sources: [sourceCitation(placeSource)] },
  }];
  const seededUnion = await postPlaceChanges(unionBefore.family, unionWithEvidence, unionBefore.revision);
  assert.equal(seededUnion.status, 200, await seededUnion.text());
  const unionSaved = await app.archive.read();
  const unionIndex = unionSaved.family.unions!.findIndex((union) => union.id === "pg-union-source-identity");
  assert.equal(unionSaved.family.unions![unionIndex].formation?.sources?.[0].catalogId, placeSource.id);
  const shiftedUnionType = structuredClone(unionSaved.family);
  shiftedUnionType.unions![unionIndex].type = "partnership";
  assert.equal((await postPlaceChanges(unionSaved.family, shiftedUnionType, unionSaved.revision)).status, 403);
  const shiftedParticipants = structuredClone(unionSaved.family);
  shiftedParticipants.unions![unionIndex].participants = [unionPeople[0], unionPeople[2]];
  assert.ok(archiveChanges(unionSaved.family, shiftedParticipants).some((change) =>
    change.collection === "unions" && change.id === "pg-union-source-identity" &&
    change.field === "participants"), "the participant identity fixture must actually change participants");
  assert.equal((await postPlaceChanges(unionSaved.family, shiftedParticipants, unionSaved.revision)).status, 403);
  assert.equal((await app.archive.read()).revision, unionSaved.revision);
  const unlinkedUnion = structuredClone(shiftedUnionType);
  unlinkedUnion.unions![unionIndex].sources = undefined;
  unlinkedUnion.unions![unionIndex].formation!.sources = undefined;
  const acceptedUnion = await postPlaceChanges(unionSaved.family, unlinkedUnion, unionSaved.revision);
  assert.equal(acceptedUnion.status, 200, await acceptedUnion.text());
  const unionUpdated = await app.archive.read();
  assert.equal(unionUpdated.family.unions![unionIndex].type, "partnership");
  assert.equal(unionUpdated.family.unions![unionIndex].note, "Keep this note");
  assert.equal(unionUpdated.family.unions![unionIndex].formation?.date, "1900");
  assert.equal((await app.archive.db.prepare("", "SELECT data->>'type' AS type, data->'formation'->'sources' AS sources FROM family_unions WHERE id=?")
    .get("pg-union-source-identity"))?.type, "partnership");
  const withoutTestUnion = structuredClone(unionUpdated.family);
  withoutTestUnion.unions = withoutTestUnion.unions!.filter((union) => union.id !== "pg-union-source-identity");
  assert.equal((await postPlaceChanges(unionUpdated.family, withoutTestUnion, unionUpdated.revision)).status, 200);
  const withoutPeer = await app.archive.read();
  const restoredPeople = structuredClone(withoutPeer.family);
  restoredPeople.people = restoredPeople.people.filter((person) =>
    !unionPeople.slice(1).includes(person.id));
  await app.archive.write(restoredPeople, withoutPeer.revision);
  await verifyRestoreGuard({ client, source, family, ownerHeaders, restoreBytes,
    selectedBase: securedBase, rootArchive: app.archive });
  await verifyImportRestoreQuota({ client, source });
  await verifyPlatformAiOrphanSweep(app!.archive.db, client, source);
  await verifyGlobalRoleFinalization();
  await verifyAwardCitationActivation(app.archive);
  console.log("runtime_award_citation_activation_ok");
  console.log("runtime_http_and_backup_ok");
} finally {
  await otherApp?.close();
  await app?.close();
  await live?.close();
  await client.end();
  rmSync(directory, { recursive: true, force: true });
}
