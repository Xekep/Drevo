import type { ArchiveUser } from "./access.ts";
import { isArchiveOwner } from "./access.ts";
import type { Family } from "./types.ts";
import {
  bloodRelativesWithPartners,
  commonAncestorNetwork,
  familyNeighbors,
} from "./family-neighborhood.ts";

export function isScopedUser(user: ArchiveUser | null): user is ArchiveUser {
  return (
    !!user && !isArchiveOwner(user) && user.treeAccess === "common_ancestors"
  );
}

/** Новые отдельные ветви автора остаются ему доступны после сохранения. */
export function visiblePersonIds(family: Family, user: ArchiveUser) {
  if (!isScopedUser(user))
    return new Set(family.people.map((person) => person.id));
  const index = familyNeighbors(family);
  const roots = user.branchRootIds || [];
  const ids = bloodRelativesWithPartners(index,
    user.personId ? [user.personId, ...roots] : roots, family.unions);
  const self = user.personId && index.people.get(user.personId);
  if (self) {
    const partners = new Set(self.spouses);
    for (const person of family.people)
      if (person.spouses.includes(self.id)) partners.add(person.id);
    for (const { participants: [a, b] } of family.unions || []) {
      if (a === self.id) partners.add(b);
      if (b === self.id) partners.add(a);
    }
    // Direct partners, including former ones, open their blood family only.
    for (const id of commonAncestorNetwork(index, [...partners])) ids.add(id);
  }
  for (const person of family.people)
    if (person.createdBy === user.id) ids.add(person.id);
  return ids;
}

export function projectFamilyForUser(family: Family, user: ArchiveUser | null) {
  if (!isScopedUser(user)) return family;
  const visible = visiblePersonIds(family, user);
  return projectFamilyToVisibleIds(family, visible, user.id);
}

/** Projection only: callers must supply a server-authorized set from the same revision. */
export function projectFamilyToVisibleIds(family: Family, visible: ReadonlySet<string>, userId: string) {
  return {
    ...family,
    people: family.people
      .filter((person) => visible.has(person.id))
      .map((person) => ({
        ...person,
        parents: person.parents.filter((id) => visible.has(id)),
        parentClaims: person.parentClaims?.filter((claim) => visible.has(claim.parentId)),
        spouses: person.spouses.filter((id) => visible.has(id)),
      })),
    links: family.links?.filter(
      (link) => visible.has(link.from) && visible.has(link.to),
    ),
    unions: family.unions?.filter((union) => union.participants.every((id) => visible.has(id))),
    photos: family.photos
      ?.filter(
        (photo) =>
          photo.createdBy === userId ||
          photo.tags.some((tag) => visible.has(tag.personId)),
      )
      .map((photo) => ({
        ...photo,
        tags: photo.tags.filter((tag) => visible.has(tag.personId)),
      })),
  } satisfies Family;
}
