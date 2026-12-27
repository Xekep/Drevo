import test from "node:test";
import assert from "node:assert/strict";
import { completeMarriageEndings, marriageDeathEnding, validateUnions } from "../src/domain/family-unions.ts";
import { archiveChanges, applyArchiveChanges } from "../src/domain/changes.ts";
import { applyPersonDraft } from "../src/domain/person-draft.ts";
import { applyPersonUnionDrafts } from "../src/domain/person-union-draft.ts";
import { openArchive } from "../src/server/database.ts";
import { kinshipPerson } from "./fixtures/kinship-graphs.ts";
import type { Family, FamilyUnion } from "../src/domain/types.ts";

const fixture = (): Family => ({ title: "Test", description: "", demo: false,
  people: [kinshipPerson("a"), kinshipPerson("b"), kinshipPerson("c")],
  unions: [{ id: "marriage", participants: ["a", "b"], type: "marriage", formation: { date: "1980" } }],
});

test("recording a spouse's death and ending the marriage is one reversible change", () => {
  const before = fixture();
  const edited = applyPersonDraft(before, { ...before.people[0], death: "2005-06-07" }, []);
  const after = completeMarriageEndings(edited);
  assert.equal(after.unions![0].ending?.date, "2005-06-07");
  assert.equal(before.unions![0].ending, undefined);
  validateUnions(after.unions, new Set(after.people.map(person => person.id)));
  assert.deepEqual(applyArchiveChanges(before, archiveChanges(before, after)).family, after);
  assert.deepEqual(applyArchiveChanges(after, archiveChanges(after, before)).family, before);
  assert.equal(completeMarriageEndings(after), after);
});

test("the earlier spouse death keeps its year/month precision and is visible from either profile", () => {
  const family = fixture();
  family.people[0].death = "2001-03";
  family.people[1].death = "2004-01-02";
  const people = new Map(family.people.map(person => [person.id, person]));
  assert.deepEqual(marriageDeathEnding(family.unions![0], people), { date: "2001-03" });
  family.people[1].death = "1999";
  assert.deepEqual(marriageDeathEnding(family.unions![0], people), { date: "1999" });
});

test("unknown deaths, non-marriages, prior marriages and conflicting ongoing evidence do not invent dates", () => {
  const family = fixture();
  family.people[0].deceased = true;
  assert.equal(completeMarriageEndings(family), family);
  family.people[0].death = "1979";
  assert.equal(completeMarriageEndings(family), family);
  family.people[0].death = "2000";
  for (const extra of [{ type: "partnership" as const }, { ongoing: { date: "2001" } }]) {
    const record = { ...family, unions: [{ ...family.unions![0], ...extra }] };
    assert.equal(completeMarriageEndings(record), record);
  }
});

test("a divorce, an undated ending and their sources are preserved", () => {
  for (const key of ["divorce", "ending"] as const) {
    const family = fixture();
    family.people[0].death = "2000";
    family.unions![0][key] = { sources: [{ title: "Акт", type: "", reference: "1" }] };
    assert.equal(completeMarriageEndings(family), family);
  }
});

test("automatic completion respects union permissions and affects only the edited person's marriages", () => {
  const family = fixture();
  family.people[0].death = "2000";
  family.people[2].death = "1990";
  family.unions!.push({ id: "other", participants: ["b", "c"], type: "marriage" });
  assert.equal(completeMarriageEndings(family, () => false), family);
  const after = completeMarriageEndings(family, () => true, "a");
  assert.equal(after.unions![0].ending?.date, "2000");
  assert.equal(after.unions![1].ending, undefined);
});

test("a divorce edited together with the death takes precedence over automatic completion", () => {
  const family = fixture();
  const edited = applyPersonDraft(family, { ...family.people[0], death: "2000" }, []);
  const draft: FamilyUnion = { ...family.unions![0], divorce: { date: "1995" } };
  const after = completeMarriageEndings(applyPersonUnionDrafts(edited, "a", family.unions!, [draft]));
  assert.equal(after.unions![0].divorce?.date, "1995");
  assert.equal(after.unions![0].ending, undefined);
});

test("the card compares divorce and ending with the final death dates of both partners", () => {
  const before = fixture();
  const base = before.unions![0];
  before.people[0].death = "2000";
  before.people[1].death = "2014";
  for (const key of ["divorce", "ending"] as const) {
    const submit = (death: string, date: string) => applyPersonUnionDrafts(before,
      { person: { ...before.people[0], death }, removed: [] }, [base],
      [{ ...base, [key]: { date } }]);
    assert.throws(() => submit("2010", "2015"), /позже смерти/);
    assert.throws(() => submit("2016", "2015"), /позже смерти/);
    assert.throws(() => submit("2010-05-01", "02.05.2010"), /позже смерти/);
    const saved = submit("2010-05", "02.05.2010");
    assert.equal(saved.unions![0][key]?.date, "2010-05-02");
    assert.equal(saved.people[0].death, "2010-05");
  }
});

test("legacy contradictions allow unrelated edits and corrections", () => {
  const before = fixture();
  before.people[0].death = "2010";
  before.unions![0].divorce = { date: "2015" };
  const submit = (death: string) => applyPersonUnionDrafts(before, {
    person: { ...before.people[0], name: "Иван", death }, removed: [],
  }, before.unions!, []);
  assert.equal(submit("2010").people[0].name, "Иван");
  assert.throws(() => submit("2009"), /позже смерти/);
  assert.equal(submit("2016").people[0].death, "2016");
});

test("the server rejects impossible union changes and death-only patches atomically", async (t) => {
  const family = fixture();
  for (const person of family.people) person.generation = 1;
  const archive = await openArchive(":memory:", family);
  t.after(() => archive.close());
  const actor = { id: "owner", role: "admin" as const, name: "Владелец", approved: true, createdAt: "" };
  const initial = await archive.read();
  const invalid = structuredClone(initial.family);
  invalid.unions![0].divorce = { date: "2015" };
  invalid.people[0].death = "2010";
  await assert.rejects(archive.patchChanges(archiveChanges(initial.family, invalid),
    initial.revision, actor), /развода не может быть позже смерти/);
  assert.deepEqual(await archive.read(), initial);

  delete invalid.people[0].death;
  await archive.patchChanges(archiveChanges(initial.family, invalid), initial.revision, actor);
  const divorced = await archive.read();
  const death = [{ collection: "people" as const, id: "b", field: "death", before: undefined, after: "2010" }];
  await assert.rejects(archive.patchPeople(death, divorced.revision, actor), /позже смерти/);
  assert.deepEqual(await archive.read(), divorced);
  await archive.patchPeople([{ ...death[0], after: "2016" }], divorced.revision, actor);
  assert.equal((await archive.read()).family.people[1].death, "2016");
});

test("a later edit from either spouse replaces the saved death ending and undo restores it", () => {
  const family = fixture();
  family.people[0].death = "2000-03";
  family.unions![0].note = "Семейная запись";
  const saved = completeMarriageEndings(family);
  const base = saved.unions![0];
  for (const id of base.participants) {
    const draft = { ...base, divorce: { date: "2.3.2000" } };
    const after = completeMarriageEndings(applyPersonUnionDrafts(saved, id, [base], [draft]));
    const union = after.unions![0];
    assert.equal(union.divorce?.date, "2000-03-02");
    assert.equal(union.ending, undefined);
    assert.equal(union.note, base.note);
    assert.equal(after.people[0].death, "2000-03");
    assert.deepEqual(applyArchiveChanges(after, archiveChanges(after, saved)).family, saved);
    const cleared = { ...union, divorce: undefined };
    const restored = completeMarriageEndings(applyPersonUnionDrafts(after, id, [union], [cleared]));
    assert.deepEqual(restored.unions, saved.unions);
  }
});

test("an earlier divorce can replace the year or month recorded before a death date was refined", () => {
  for (const [ending, death] of [["2011", "2011-05-10"], ["2011-05", "2011-05-10"], ["2011-05-10", "2011"]]) {
    const family = fixture();
    family.people[1].death = ending;
    const saved = completeMarriageEndings(family);
    saved.people[1].death = death;
    const base = saved.unions![0];
    for (const id of base.participants) {
      const draft = { ...base, divorce: { date: "2001" } };
      const after = completeMarriageEndings(applyPersonUnionDrafts(saved, id, [base], [draft]));
      assert.equal(after.unions![0].divorce?.date, "2001");
      assert.equal(after.unions![0].ending, undefined);
      assert.equal(after.people[1].death, death);
    }
  }
});

test("editing the end date keeps both spouses and the union evidence intact", () => {
  const family = fixture();
  family.people[1].death = "2011-05-10";
  const saved = completeMarriageEndings(family);
  const base = saved.unions![0];
  const draft = { ...base, ending: { date: "03.2003" } };
  const edited = completeMarriageEndings(applyPersonUnionDrafts(saved, "b", [base], [draft]));
  const union = edited.unions![0];
  assert.equal(union.ending?.date, "2003-03");
  assert.equal(union.divorce, undefined);
  assert.equal(edited.people[1].death, "2011-05-10");
  assert.throws(() => applyPersonUnionDrafts(edited, "a", [base],
    [{ ...base, ending: { date: "2005" } }]), /другим участником/);
  assert.throws(() => applyPersonUnionDrafts(edited, "a", [union],
    [{ ...union, ending: { date: "2012" } }]), /позже смерти/);
  const cleared = completeMarriageEndings(applyPersonUnionDrafts(edited, "a", [union],
    [{ ...union, ending: { date: undefined } }]));
  assert.deepEqual(cleared.unions, saved.unions);
  union.ending!.place = "Москва";
  union.ending!.sources = [{ title: "Запись", type: "", reference: "1" }];
  const refined = applyPersonUnionDrafts(edited, "a", [union], [{ ...union, ending: { date: "2003-03-02" } }]);
  assert.deepEqual(refined.unions![0].ending?.sources, union.ending!.sources);
  assert.equal(refined.unions![0].ending?.place, "Москва");
});

test("a divorce cannot discard a manual ending, concurrent evidence or a different date", () => {
  const family = fixture();
  family.people[0].death = "2000";
  const saved = completeMarriageEndings(family);
  const base = saved.unions![0];
  const draft = { ...base, divorce: { date: "1995" } };
  for (const extra of [
    { date: "1998" }, { place: "Москва" }, { dateText: "около 2000" },
    { dateJulian: "1999-12-19" }, { confidence: "confirmed" as const },
    { sources: [{ title: "Запись", type: "", reference: "1" }] },
  ]) {
    const updated = { ...base, ending: { ...base.ending, ...extra } };
    const fresh = { ...saved, unions: [updated] };
    assert.throws(() => applyPersonUnionDrafts(fresh, "a", [base], [draft]), /окончание|Окончание/);
    assert.throws(() => applyPersonUnionDrafts(fresh, "b", [updated], [draft]), /другое окончание/);
  }
  assert.throws(() => applyPersonUnionDrafts(saved, "b", [base],
    [{ ...base, divorce: { date: "2001" } }]), /позже смерти/);
  assert.throws(() => applyPersonUnionDrafts(saved, "a", [base],
    [{ ...base, divorce: { date: "1979" } }]), /раньше заключения/);
});
