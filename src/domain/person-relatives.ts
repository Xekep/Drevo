import { createKinshipAnalyzer } from "./kinship-analysis.ts";
import { edgeLabel } from "./kinship.ts";
import type { FamilyLink, FamilyUnion, Person } from "./types.ts";

/** Preserve archive order and both directions of extra links in a person's card. */
export function personRelatives(
  person: Person,
  people: Person[],
  links: FamilyLink[] = [],
  unions: FamilyUnion[] = [],
  asOf?: string,
) {
  const byRelative = new Map<string, FamilyLink[]>();
  for (const link of links) {
    if (link.from !== person.id && link.to !== person.id) continue;
    const id = link.from === person.id ? link.to : link.from;
    const pair = byRelative.get(id);
    if (pair) pair.push(link);
    else byRelative.set(id, [link]);
  }
  const relatives = people.filter((other) =>
    byRelative.has(other.id) ||
    person.parents.includes(other.id) ||
    person.spouses.includes(other.id) ||
    other.spouses.includes(person.id) ||
    other.parents.includes(person.id) ||
    (other.id !== person.id && other.parents.some(id => person.parents.includes(id))),
  );
  if (!relatives.length) return [];

  const analyze = createKinshipAnalyzer(people, links, unions, asOf);
  return relatives.map((other) => {
    const pair = byRelative.get(other.id) || [];
    return {
      person: other,
      label: analyze(person, other).roles?.[1].term || edgeLabel(person, other, pair),
      links: pair,
    };
  });
}
