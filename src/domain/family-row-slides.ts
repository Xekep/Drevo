import type { TreeGeometry } from "./tree-layout.ts";
import type { FamilyLink } from "./types.ts";
import { FAMILY_DISPLAY_GAP, type TreeNodeSize } from "./tree-layout-constants.ts";
import { placedFamilyRows } from "./local-family-order.ts";
import { translateFamilyBlocks, routeFamilyMove, type FamilyRowScore } from "./family-row-moves.ts";
import { preferFamilyLayout } from "./family-layout-candidates.ts";
import { completeRoutingQuality } from "./routing-quality.ts";
import { bundleFamilyBranches } from "./family-branch-bundling.ts";

/** Neighbours can share a gap that none of them can reach alone. Move a run
 * rigidly: its internal spacing, spouses and generation order stay intact. */
export function slideFamilyRows(
  original: TreeGeometry,
  links: Pick<FamilyLink, "type" | "from" | "to">[],
  size: TreeNodeSize,
  score: FamilyRowScore,
): TreeGeometry {
  if (original.mode !== "generations" || original.positions.length > 600) return original;
  const owners = new Map(original.occurrences?.map(o => [o.id, o.block]));
  // Preserve the endpoints of already routed additional ties.
  const pinned = new Set(links.flatMap(e => [owners.get(e.from), owners.get(e.to)]));
  let best = original;
  for (let pass = 0; pass < 2; pass++) {
    const before = best;
    const offsets = new Map<string, number[]>();
    for (const branch of before.branches || []) {
      if (!branch.id.startsWith("child:")) continue;
      const dx = branch.route.points.at(-1)!.x - branch.route.points[0].x;
      for (const [id, delta] of [[branch.source, dx], [branch.target, -dx]] as const) {
        const block = owners.get(id);
        if (!block) continue;
        const list = offsets.get(block) || [];
        list.push(delta);
        offsets.set(block, list);
      }
    }
    const proposals: { ids: string[]; dx: number; gain: number }[] = [];
    const minX = Math.min(...before.positions.map(([, p]) => p.x));
    const maxX = Math.max(...before.positions.map(([, p]) => p.x + size.width));
    for (const row of placedFamilyRows(before, size)) {
      for (let first = 0; first < row.length; first++) {
        const leftBound = first ? row[first - 1].x + row[first - 1].width + FAMILY_DISPLAY_GAP : minX;
        const left = Math.min(0, leftBound - row[first].x);
        const anchors: number[] = [];
        for (let last = first; last < Math.min(first + 8, row.length); last++) {
          const block = row[last];
          if (pinned.has(block.id)) break;
          anchors.push(...(offsets.get(block.id) || []));
          if (last === first || !anchors.length) continue;
          const rightBound = row[last + 1] ? row[last + 1].x - FAMILY_DISPLAY_GAP : maxX;
          const right = Math.max(0, rightBound - block.x - block.width);
          if (!left && !right) continue;
          // The median interval minimizes the sum of horizontal distances.
          anchors.sort((a, b) => a - b);
          const desired = Math.max(anchors[Math.floor((anchors.length - 1) / 2)],
            Math.min(0, anchors[Math.floor(anchors.length / 2)]));
          const dx = Math.max(left, Math.min(right, desired));
          const gain = anchors.reduce((sum, x) => sum + Math.abs(x) - Math.abs(x - dx), 0);
          if (gain <= size.width / 10) continue;
          proposals.push({ ids: row.slice(first, last + 1).map(b => b.id), dx, gain });
        }
      }
    }
    if (!proposals.length) break;
    const initial = completeRoutingQuality(before);
    for (const { ids, dx } of proposals.sort((a, b) => b.gain - a.gain).slice(0, 16)) {
      const move = translateFamilyBlocks(before, new Map(ids.map(id => [id, dx])));
      const candidate = bundleFamilyBranches(routeFamilyMove(move, size));
      if (score(candidate).length >= score(before).length || !preferFamilyLayout(candidate, before, size, score)) continue;
      const quality = completeRoutingQuality(candidate);
      if (quality.crossings <= initial.crossings && quality.contacts <= initial.contacts &&
          quality.bends <= initial.bends && quality.length < initial.length) {
        best = candidate;
        break;
      }
    }
    if (best === before) break;
  }
  return best;
}
