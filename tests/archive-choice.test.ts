import test from "node:test";
import assert from "node:assert/strict";
import { archiveChoiceCookie, preferredArchive } from "../src/shared/archive-choice.ts";

test("archive selection is per account and requires current membership", async () => {
  const first = archiveChoiceCookie("yandex:one", "invited-tree", true);
  const second = archiveChoiceCookie("email:two", "second-tree", false);
  assert.match(first, /; Secure$/);
  assert.doesNotMatch(second, /Secure/);
  const cookies = [first, second].map(cookie => cookie.split(";")[0]).join("; ");
  const allows = async (account: string, archive: string) =>
    account === "yandex:one" && archive === "invited-tree";
  assert.equal(await preferredArchive(cookies, async () => "yandex:one", allows), "invited-tree");
  assert.equal(await preferredArchive(cookies, async () => "email:two", allows), undefined);
  assert.equal(await preferredArchive(cookies, async () => "third", assert.fail), undefined);
  assert.equal(await preferredArchive(cookies, async () => null, assert.fail), undefined);
  assert.equal(await preferredArchive("other=x", assert.fail, assert.fail), undefined);
  assert.equal(archiveChoiceCookie("one", "//elsewhere", true), "");
  assert.equal(await preferredArchive("drevo_last_archive_one=//elsewhere", async () => "one", assert.fail), undefined);
});
