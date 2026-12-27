import { dateBound, validDate } from "./dates.ts";
import type { Family, FamilyUnion, Person, Source, UnionMilestone } from "./types.ts";
import { validCalendarPair } from "./calendar-dates.ts";
import { validSourceRepository } from "./source-repository.ts";
import { isClaimConfidence } from "./claim-confidence.ts";

export type UnionStatus = "current" | "former" | "unknown";

/** A death ends a marriage, while a recorded divorce/ending keeps its evidence. */
export function marriageDeathEnding(
  union: FamilyUnion,
  people: ReadonlyMap<string, Person>,
): UnionMilestone | undefined {
  if (union.type !== "marriage" || union.divorce || union.ending) return undefined;
  const dates = union.participants
    .map((id) => people.get(id)?.death)
    .filter((date): date is string => !!date && validDate(date))
    .sort((a, b) => dateBound(a, false).localeCompare(dateBound(b, false)));
  const date = dates[0];
  if (!date ||
    (union.formation?.date && dateBound(union.formation.date, false) > dateBound(date, true)) ||
    (union.ongoing?.date && dateBound(union.ongoing.date, false) > dateBound(date, true)))
    return undefined;
  return { date };
}

/** A saved year or month can outlive a later refinement of the death date. */
export function canReplaceDeathEnding(union: FamilyUnion, people: readonly Person[]) {
  const end = union.ending;
  if (union.type !== "marriage" || !end?.date || end.dateJulian || end.dateText ||
      end.place || end.confidence || end.sources?.length) return false;
  const date = end.date;
  return people.some(person =>
    union.participants.includes(person.id) && person.death &&
    dateBound(date, false) <= dateBound(person.death, true) &&
    dateBound(person.death, false) <= dateBound(date, true));
}

export function completeMarriageEndings(
  family: Family,
  mayEdit: (union: FamilyUnion) => boolean = () => true,
  personId?: string,
): Family {
  const people = new Map(family.people.map((person) => [person.id, person]));
  let changed = false;
  const unions = family.unions?.map((union) => {
    if ((personId && !union.participants.includes(personId)) || !mayEdit(union)) return union;
    const ending = marriageDeathEnding(union, people);
    if (!ending) return union;
    changed = true;
    return { ...union, ending };
  });
  return changed ? { ...family, unions } : family;
}

/** Compare the resulting dates, not an intermediate step in a multi-field edit.
 * An unrelated edit must not invalidate older imported evidence. */
export function validateChangedUnionEndings(before: Family, after: Family) {
  if (!after.unions?.length) return;
  const previous = new Map(before.unions?.map((union) => [union.id, union]));
  const oldDeaths = new Map(before.people.map((person) => [person.id, person.death]));
  const deaths = new Map(after.people.map((person) => [person.id, person.death]));
  for (const union of after.unions) {
    const key = union.divorce ? "divorce" : "ending";
    const end = union[key]?.date;
    if (!end) continue;
    const old = previous.get(union.id);
    const unchanged = old?.[key]?.date === end && old.type === union.type &&
      old.participants.every(id => union.participants.includes(id));
    for (const id of union.participants) {
      const death = deaths.get(id);
      if (!death || (unchanged && oldDeaths.get(id) === death)) continue;
      if (dateBound(end, false) > dateBound(death, true))
        throw new Error(key === "divorce"
          ? "Дата развода не может быть позже смерти супруга. Проверьте даты смерти и развода."
          : "Окончание союза не может быть позже смерти супруга. Проверьте обе даты.");
    }
  }
}

/** An undated or person-only event cannot identify a particular union's status. */
export function unionStatus(
  union: FamilyUnion,
  asOf = new Date().toISOString().slice(0, 10),
): UnionStatus {
  if (
    union.formation?.date &&
    dateBound(asOf, true) < dateBound(union.formation.date, false)
  )
    return "unknown";
  const ended = union.divorce || union.ending;
  if (
    ended &&
    (!ended.date || dateBound(ended.date, true) < dateBound(asOf, false))
  )
    return "former";
  // A confirmation from an earlier day proves that day's state, not today's.
  if (
    union.ongoing?.date === asOf &&
    /^\d{4}-\d{2}-\d{2}$/.test(asOf) &&
    (!ended ||
      (ended.date && dateBound(asOf, true) < dateBound(ended.date, false)))
  )
    return "current";
  return "unknown";
}

const validSources = (sources: Source[] | undefined) =>
  sources === undefined ||
  (Array.isArray(sources) &&
    sources.every(
      (s) =>
        s &&
        (s.catalogId === undefined ||
          (typeof s.catalogId === "string" &&
            /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(s.catalogId))) &&
        typeof s.title === "string" &&
        typeof s.type === "string" &&
        typeof s.reference === "string" &&
        (s.url === undefined || typeof s.url === "string") &&
        (s.note === undefined || typeof s.note === "string") &&
        validSourceRepository(s) &&
        (s.documentId === undefined ||
          (typeof s.documentId === "string" &&
            /^[a-f0-9-]{36}$/i.test(s.documentId))) &&
        (s.documentPage === undefined ||
          (s.documentId &&
            Number.isInteger(s.documentPage) &&
            s.documentPage >= 1 &&
            s.documentPage <= 2000)),
    ));

function validMilestone(value: UnionMilestone | undefined) {
  return (
    value === undefined ||
    (value &&
      typeof value === "object" &&
      validCalendarPair(value.date, value.dateJulian) &&
      (value.date === undefined ||
        (typeof value.date === "string" && validDate(value.date))) &&
      (value.dateText === undefined ||
        (typeof value.dateText === "string" && value.dateText.length <= 500)) &&
      (value.place === undefined ||
        (typeof value.place === "string" && value.place.length <= 1000)) &&
      (value.confidence === undefined || isClaimConfidence(value.confidence)) &&
      validSources(value.sources))
  );
}

export function validateUnions(
  unions: FamilyUnion[] | undefined,
  people: Set<string>,
) {
  if (unions === undefined) return;
  if (!Array.isArray(unions) || unions.length > 10000)
    throw new Error("Некорректный список семейных союзов");
  const ids = new Set<string>();
  for (const union of unions) {
    if (
      !union ||
      typeof union.id !== "string" ||
      !union.id ||
      ids.has(union.id) ||
      !Array.isArray(union.participants) ||
      union.participants.length !== 2 ||
      !union.participants.every(
        (id) => typeof id === "string" && people.has(id),
      ) ||
      union.participants[0] === union.participants[1] ||
      !["marriage", "civil_union", "partnership"].includes(union.type) ||
      (union.confidence !== undefined && !isClaimConfidence(union.confidence)) ||
      (union.createdBy !== undefined && typeof union.createdBy !== "string") ||
      (union.note !== undefined &&
        (typeof union.note !== "string" || union.note.length > 10000)) ||
      !validSources(union.sources) ||
      !validMilestone(union.formation) ||
      !validMilestone(union.ending) ||
      !validMilestone(union.divorce) ||
      !validMilestone(union.ongoing) ||
      (union.divorce !== undefined && union.ending !== undefined) ||
      (union.divorce !== undefined && union.type !== "marriage")
    )
      throw new Error("Некорректный семейный союз");
    const first = union.formation?.date;
    const last = (union.divorce || union.ending)?.date;
    if (first && last && dateBound(first, false) > dateBound(last, true))
      throw new Error("Окончание союза не может быть раньше заключения");
    if (
      union.ongoing?.date &&
      last &&
      dateBound(union.ongoing.date, false) > dateBound(last, true)
    )
      throw new Error("Подтверждение действующего союза позже его окончания");
    ids.add(union.id);
  }
}
