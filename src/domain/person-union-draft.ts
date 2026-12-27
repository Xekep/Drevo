import { normalizeCalendarDate } from "./calendar-dates.ts";
import { canReplaceDeathEnding, validateChangedUnionEndings, validateUnions } from "./family-unions.ts";
import type { Connection } from "./mutations.ts";
import { applyPersonDraft } from "./person-draft.ts";
import type { Family, FamilyUnion, Person } from "./types.ts";
const sameDate = (a?: { date?: string; dateJulian?: string }, b?: { date?: string; dateJulian?: string }) =>
  a?.date === b?.date && a?.dateJulian === b?.dateJulian;

/** Union records must be removed before their protected spouse connections.
 * Validate chronology only after merging the whole card, including its death date. */
export function applyPersonUnionDrafts(
  family: Family,
  target: string | { person: Person; removed: Connection[] },
  baseline: FamilyUnion[],
  drafts: FamilyUnion[],
  removedIds: string[] = [],
): Family {
  const id = typeof target === "string" ? target : target.person.id;
  const merged = mergeUnionDrafts(family, id, baseline, drafts, removedIds);
  const next = typeof target === "string" ? merged : applyPersonDraft(merged, target.person, target.removed);
  validateChangedUnionEndings(family, next);
  return next;
}

/** Preserve concurrent evidence or reject its deletion. */
function mergeUnionDrafts(
  family: Family,
  personId: string,
  baseline: FamilyUnion[],
  drafts: FamilyUnion[],
  removedIds: string[],
): Family {
  if (!drafts.length && !removedIds.length) return family;
  const unions = [...(family.unions || [])];
  let changed = false;
  const removed = new Set(removedIds);
  for (const id of removed) {
    const base = baseline.find(item => item.id === id);
    if (!base || base.type !== "marriage" || !base.participants.includes(personId))
      throw new Error("Укажите существующий брак этого человека.");
    const index = unions.findIndex(item => item.id === id);
    if (index < 0) continue;
    if (JSON.stringify(unions[index]) !== JSON.stringify(base))
      throw new Error("Брак изменён другим участником. Обновите карточку перед удалением.");
    unions.splice(index, 1);
    changed = true;
  }
  for (const draft of drafts) {
    if (removed.has(draft.id)) continue;
    const base = baseline.find((item) => item.id === draft.id);
    const dates = {
      formation: normalizeCalendarDate(draft.formation?.date, draft.formation?.dateJulian),
      divorce: normalizeCalendarDate(draft.divorce?.date, draft.divorce?.dateJulian),
      ending: normalizeCalendarDate(draft.ending?.date, draft.ending?.dateJulian),
    };
    const keys = (["formation", "divorce", "ending"] as const).filter(
      (key) => !sameDate(dates[key], base?.[key]),
    );
    if (!keys.length) continue;
    const index = unions.findIndex((item) => item.id === draft.id);
    const fresh = unions[index];
    if (
      base &&
      (!fresh ||
        fresh.type !== base.type ||
        !base.participants.every((id) => fresh.participants.includes(id)))
    )
      throw new Error(
        "Союз изменился в архиве. Обновите карточку и повторите правку.",
      );
    if (!draft.participants.includes(personId) || draft.type !== "marriage")
      throw new Error("Укажите существующий брак этого человека.");
    if (!base) {
      const partnerId = draft.participants.find((id) => id !== personId)!;
      const person = family.people.find((item) => item.id === personId);
      const partner = family.people.find((item) => item.id === partnerId);
      const linkedUnion = unions.some(
        (union) =>
          union.participants.includes(personId) &&
          union.participants.includes(partnerId),
      );
      if (
        !person ||
        !partner ||
        (!person.spouses.includes(partnerId) &&
          !partner.spouses.includes(personId) &&
          !linkedUnion)
      )
        throw new Error("Сначала добавьте супруга в семейные связи.");
      if (fresh) throw new Error("Этот союз уже создан. Обновите карточку.");
      if (
        unions.some(
          (union) =>
            union.type === "marriage" &&
            union.participants.includes(personId) &&
            union.participants.includes(partnerId) &&
            !baseline.some((old) => old.id === union.id),
        )
      )
        throw new Error(
          "Брак с этим человеком уже добавлен другим участником. Обновите карточку.",
        );
    }
    const next: FamilyUnion = structuredClone(fresh || draft);
    for (const key of keys) {
      if (
        base &&
        !sameDate(fresh?.[key], base[key]) &&
        !sameDate(fresh?.[key], dates[key])
      )
        throw new Error(
          "Дата брака или развода изменена другим участником. Обновите карточку.",
        );
      if (key === "divorce" && dates.divorce.date && next.ending) {
        if (!base?.ending || !sameDate(base.ending, next.ending))
          throw new Error("Окончание брака изменено другим участником. Обновите карточку.");
        if (!canReplaceDeathEnding(next, family.people))
          throw new Error(
            "У союза уже указано другое окончание. Измените его в семейных союзах.",
          );
        delete next.ending;
      }
      next[key] = { ...next[key], ...dates[key], confidence: undefined };
      if (next[key]!.dateJulian === undefined) delete next[key]!.dateJulian;
      // Clearing a date must not erase an undated milestone or its evidence.
      if (Object.values(next[key]!).every((value) => value === undefined))
        delete next[key];
    }
    if (index < 0) unions.push(next);
    else unions[index] = next;
    changed = true;
  }
  if (!changed) return family;
  validateUnions(unions, new Set(family.people.map((person) => person.id)));
  return { ...family, unions };
}
