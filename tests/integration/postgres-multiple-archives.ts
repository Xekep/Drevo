import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type pg from "pg";
import { fixture } from "./postgres-fixture.ts";
import { provisionPrivateArchiveInTransaction } from "../../src/server/postgres-private-archive.ts";
import { postgresAccessReader } from "../../src/server/postgres-access-read.ts";

test("explicit roots stay within the membership and deleting a root revokes it before ID reuse", async t => {
  const { first } = await fixture(t);
  for (const archiveId of ["tree-a", "tree-b"]) {
    await first.query("SELECT set_config('drevo.archive_id',$1,false)", [archiveId]);
    await first.query(`UPDATE archive_memberships SET tree_access='common_ancestors',person_id='child',
      branch_root_ids='["own"]' WHERE archive_id=$1 AND user_id='reader'`, [archiveId]);
  }
  await first.query("SELECT set_config('drevo.archive_id','tree-a',false)");
  const reader = postgresAccessReader(first, "tree-a");
  assert.deepEqual((await reader.getUser("reader"))?.branchRootIds, ["own"]);
  const deleted = await first.query("DELETE FROM people WHERE archive_id='tree-a' AND id='own' RETURNING ordinal,data");
  await first.query("INSERT INTO people(archive_id,id,ordinal,data) VALUES('tree-a','own',$1,$2)", [
    deleted.rows[0].ordinal, deleted.rows[0].data,
  ]);
  assert.deepEqual((await reader.getUser("reader"))?.branchRootIds ?? [], []);
  await first.query("SELECT set_config('drevo.archive_id','tree-b',false)");
  assert.deepEqual((await postgresAccessReader(first, "tree-b").getUser("reader"))?.branchRootIds, ["own"]);
});

test("ownership migration permits explicit staff trees, keeps registration idempotent and serializes transfers", async t => {
  const { first, second } = await fixture(t);
  await first.query(readFileSync(new URL("../../ops/postgres/111_multiple_owned_archives.sql", import.meta.url), "utf8"));
  const provision = async (client: pg.Client, owner: string, id: string, additional: boolean) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('drevo.account_id',$1,true),set_config('drevo.archive_id',$2,true)", [owner, id]);
      const result = await provisionPrivateArchiveInTransaction(client, owner, id, "Новое древо", 18, { additional });
      await client.query("COMMIT");
      return result;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  };
  assert.deepEqual(await provision(first, "relative", "tree-extra", false), { archiveId: "tree-b", created: false });
  await assert.rejects(provision(first, "relative", "tree-extra", true), { code: "23505" });
  assert.equal((await first.query("SELECT 1 FROM archives WHERE id='tree-extra'")).rowCount, 0,
    "a rejected creation must roll back the archive and memberships");
  await first.query("INSERT INTO platform_researchers(account_id) VALUES('relative')");
  for (const id of ["tree-extra", "tree-extra-two"])
    assert.deepEqual(await provision(first, "relative", id, true), { archiveId: id, created: true });
  assert.equal((await first.query("SELECT archive_id FROM archive_owners WHERE user_id='relative'")).rowCount, 3);
  assert.equal((await provision(first, "relative", "tree-registration", false)).created, false);
  await first.query("BEGIN");
  await first.query("SELECT id FROM accounts WHERE id='relative' FOR UPDATE");
  await second.query("BEGIN");
  try {
    await assert.rejects(second.query("UPDATE archive_owners SET user_id='relative' WHERE archive_id='tree-a'"), { code: "55P03" });
  } finally { await second.query("ROLLBACK"); await first.query("ROLLBACK"); }
  await first.query("DELETE FROM platform_researchers WHERE account_id='relative'");
  await assert.rejects(provision(first, "relative", "tree-after-revoke", true), { code: "23505" });
  assert.equal((await first.query("SELECT archive_id FROM archive_owners WHERE user_id='relative'")).rowCount, 3);
  assert.equal((await provision(first, "admin", "tree-admin-extra", true)).created, true);
});

test("внешний поиск мест отключается отдельно для каждого архива", async t => {
  const { first } = await fixture(t);
  await first.query("INSERT INTO archive_tree_settings(archive_id,reverse_timeline) VALUES('tree-a',false),('tree-b',false) ON CONFLICT DO NOTHING");
  await first.query("UPDATE archive_tree_settings SET external_geocoding=false WHERE archive_id='tree-a'");
  await first.query(readFileSync(new URL("../../ops/postgres/116_archive_geocoding.sql", import.meta.url), "utf8"));
  const { rows } = await first.query("SELECT external_geocoding FROM archive_tree_settings WHERE archive_id IN ('tree-a','tree-b') ORDER BY archive_id");
  assert.deepEqual(rows, [{ external_geocoding: false }, { external_geocoding: true }]);
});
