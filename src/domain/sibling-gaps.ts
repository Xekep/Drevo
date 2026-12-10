import type { TreeGeometry, LayoutPerson } from "./tree-layout.ts";
import type { FamilyLink } from "./types.ts";
import { FAMILY_DISPLAY_GAP, type TreeNodeSize } from "./tree-layout-constants.ts";
import { placedFamilyRows } from "./local-family-order.ts";
import { routeFamilyMove, translateFamilyBlocks, type FamilyRowScore } from "./family-row-moves.ts";
import { bundleFamilyBranches } from "./family-branch-bundling.ts";
import { completeRoutingQuality } from "./routing-quality.ts";

/** Move an outer sibling's whole household into a free slot on its siblings'
 * side. All siblings retain their order. Occupied slots can be passed, but
 * every other household stays in place and the links to partners stay intact. */
export function closeSiblingGaps(
  original: TreeGeometry, people: LayoutPerson[],
  links: Pick<FamilyLink, "from" | "to">[], size: TreeNodeSize, score: FamilyRowScore,
): TreeGeometry {
  if (original.mode !== "generations" || people.length > 600 || !original.branches?.length) return original;
  const families = new Map<string, string[]>();
  const relatives = new Map<string, string[]>();
  for (const person of people) {
    if (person.parents.length !== 2 || person.parents[0] === person.parents[1]) continue;
    const key = JSON.stringify([...person.parents].sort());
    const siblings = families.get(key) || [];
    siblings.push(person.id);
    families.set(key, siblings);
    relatives.set(person.id, siblings);
  }
  const groups = [...families.values()].filter(group => group.length >= 3);
  if (!groups.length) return original;
  const pinned = new Set(links.flatMap(link => [link.from, link.to]));
  for (const occurrence of original.occurrences || []) {
    if (occurrence.id === occurrence.personId) continue;
    pinned.add(occurrence.id);
    pinned.add(occurrence.personId);
  }
  let best = original;
  for (let pass = 0; pass < 3; pass++) {
    const rows = placedFamilyRows(best, size);
    const households = new Map(rows.flatMap(row => row.flatMap(block =>
      block.members.map(id => [id, { block, row }] as const))));
    const positions = new Map(best.positions);
    const proposals = [];
    for (const group of groups) {
      const row = households.get(group[0])?.row;
      if (!row || group.some(id => households.get(id)?.row !== row)) continue;
      const siblings = [...group].sort((a, b) => positions.get(a)!.x - positions.get(b)!.x);
      for (const direction of [1, -1]) {
        const outer = direction > 0 ? siblings[0] : siblings.at(-1)!;
        const inner = direction > 0 ? siblings[1] : siblings.at(-2)!;
        const block = households.get(outer)!.block, neighbor = households.get(inner)!.block;
        if (block === neighbor || block.members.some(id => pinned.has(id))) continue;
        let left = direction > 0 ? neighbor.x - block.width - FAMILY_DISPLAY_GAP :
          neighbor.x + neighbor.width + FAMILY_DISPLAY_GAP;
        // Scan back from the target, finding the nearest gap wide enough
        // for both partners even when other households occupy the intervening row.
        for (const fixed of direction > 0 ? [...row].reverse() : row) {
          if (fixed === block || left >= fixed.x + fixed.width + FAMILY_DISPLAY_GAP ||
              left + block.width + FAMILY_DISPLAY_GAP <= fixed.x) continue;
          left = direction > 0 ? fixed.x - block.width - FAMILY_DISPLAY_GAP :
            fixed.x + fixed.width + FAMILY_DISPLAY_GAP;
        }
        const dx = left - block.x;
        if (direction * dx < size.width) continue;
        const moved = new Set(block.members);
        // A partner may have their own siblings in another family.
        if (block.members.some(id => (relatives.get(id) || []).some(peer => {
          if (moved.has(peer) || !positions.has(peer)) return false;
          const gap = positions.get(id)!.x - positions.get(peer)!.x;
          return gap * (gap + dx) < 0 || Math.abs(gap + dx) > Math.abs(gap);
        }))) continue;
        let saving = 0;
        for (const branch of best.branches || []) {
          const from = moved.has(branch.source), to = moved.has(branch.target);
          if (from === to) continue;
          const points = branch.route.points, gap = points.at(-1)!.x - points[0].x;
          saving += Math.abs(gap) - Math.abs(gap + (to ? dx : -dx));
        }
        if (saving > 0) proposals.push({ block, dx, saving });
      }
    }
    if (!proposals.length) break;
    const baseline = completeRoutingQuality(best), before = score(best);
    const last = best;
    for (const { block, dx } of proposals.sort((a, b) => b.saving - a.saving).slice(0, 4)) {
      const move = translateFamilyBlocks(best, new Map([[block.id, dx]]));
      const next = bundleFamilyBranches(routeFamilyMove(move, size));
      const q = completeRoutingQuality(next);
      if (q.length >= baseline.length || q.crossings > baseline.crossings ||
          q.contacts > baseline.contacts || q.bends > baseline.bends) continue;
      const primary = score(next);
      if (primary.crossings > before.crossings || primary.contacts > before.contacts ||
          primary.cardHits || primary.overlaps) continue;
      best = next;
      break;
    }
    if (best === last) break;
  }
  return best;
}
