import type { FamilyLink } from "./types.ts";
import type { TreeGeometry } from "./tree-layout.ts";
import { FAMILY_ROW_GAP, type TreeNodeSize } from "./tree-layout-constants.ts";
import { familyBlockConflicts, placedFamilyRows } from "./local-family-order.ts";
import { translateFamilyBlocks, type FamilyRowBlock, type FamilyRowScore } from "./family-row-moves.ts";
import { bundleFamilyBranches } from "./family-branch-bundling.ts";
import { preferFamilyLayout } from "./family-layout-candidates.ts";
import { completeRoutingQuality } from "./routing-quality.ts";

/** Nearby insertion slots for a contiguous run of households. Move its
 * neighbours only until the next free gap absorbs the displacement. */
function insertionSlots(row: FamilyRowBlock[], members: Set<string>) {
  const first = row.findIndex(b => members.has(b.id));
  const run = row.slice(first, first + members.size);
  if (!run.length || run.some(b => !members.has(b.id))) return [];
  const width = run.at(-1)!.x + run.at(-1)!.width - run[0].x;
  const fixed = row.filter(b => !members.has(b.id));
  const slots: { deltas: Map<string, number>; center: number; side: number }[] = [];
  for (let i = Math.max(1, first - 6); i <= Math.min(fixed.length - 1, first + 6); i++) {
    if (i === first) continue;
    const left = fixed[i - 1].x + fixed[i - 1].width + FAMILY_ROW_GAP;
    const right = fixed[i].x - width - FAMILY_ROW_GAP;
    for (const side of [0, 0.5, 1]) {
      const x = left + (right - left) * side;
      const deltas = new Map(run.map(b => [b.id, x - run[0].x]));
      let cursor = x;
      for (let j = i - 1; j >= 0 && deltas.size <= 16; j--) {
        const b = fixed[j], next = cursor - FAMILY_ROW_GAP - b.width;
        if (next >= b.x) break;
        deltas.set(b.id, next - b.x);
        cursor = next;
      }
      cursor = x + width;
      for (let j = i; j < fixed.length && deltas.size <= 16; j++) {
        const b = fixed[j], next = cursor + FAMILY_ROW_GAP;
        if (next <= b.x) break;
        deltas.set(b.id, next - b.x);
        cursor = next + b.width;
      }
      if (deltas.size <= 16) slots.push({ deltas, center: x + width / 2, side });
    }
  }
  return slots;
}

/** Rotate a leaf past one intervening group of siblings. Their descendants
 * inherit the same shift, keeping internal routes and straight columns intact. */
function* siblingRotations(rows: FamilyRowBlock[][], children: Map<string, Set<string>>,
  level: Map<string, number>, crossed: Set<string>, pinned: Set<string>) {
  const families = [...children.values()];
  for (const [parent, kids] of children) {
    if (!crossed.has(parent)) continue;
    for (const leaf of kids) {
      if (children.has(leaf) || pinned.has(leaf)) continue;
      const row = rows[level.get(leaf)!];
      if (!row) continue;
      const first = row.findIndex(b => b.id === leaf);
      if (first < 0) continue;
      for (const direction of [-1, 1]) {
        const between: FamilyRowBlock[] = [];
        let i = first + direction;
        while (row[i] && !kids.has(row[i].id) && between.length < 8) {
          between.push(row[i]);
          i += direction;
        }
        if (!between.length || !row[i] || !kids.has(row[i].id) ||
          !families.some(group => between.every(b => group.has(b.id)))) continue;
        const shifted = new Set(between.map(b => b.id));
        for (const id of shifted) {
          if (shifted.size > 32) break;
          for (const child of children.get(id) || []) shifted.add(child);
        }
        if (shifted.size > 32 || [...shifted].some(id => pinned.has(id) || kids.has(id) || id === parent)) continue;
        const end = between.at(-1)!, block = row[first];
        const dx = -direction * (block.width + FAMILY_ROW_GAP);
        const deltas = new Map([...shifted].map(id => [id, dx]));
        deltas.set(leaf, (direction > 0 ? end.x + end.width - block.width : end.x) - block.x);
        yield deltas;
      }
    }
  }
}

/** Place parents together with their leaf children. A rigid translation can
 * miss a suitable slot because two adjacent generations have different gaps. */
export function relocateTerminalFamilies(original: TreeGeometry,
  links: Pick<FamilyLink, "type" | "from" | "to">[], size: TreeNodeSize, score: FamilyRowScore): TreeGeometry {
  const branches = original.branches;
  if (!branches?.length || original.mode !== "generations" || original.positions.length > 600 ||
    !score(original).crossings) return original;
  const rows = placedFamilyRows(original, size);
  const owner = new Map(original.occurrences?.map(o => [o.id, o.block]));
  const level = new Map(rows.flatMap((row, i) => row.map(b => [b.id, i] as const)));
  const pinnedPeople = new Set(links.flatMap(e => [e.from, e.to]));
  const pinned = new Set(original.occurrences?.filter(o => pinnedPeople.has(o.personId)).map(o => o.block));
  const children = new Map<string, Set<string>>();
  const edges = branches.filter(b => b.id.startsWith("child:")).map(b => {
    const from = owner.get(b.source)!, to = owner.get(b.target)!;
    const group = children.get(from) || new Set<string>();
    group.add(to);
    children.set(from, group);
    return { from, to, dx: b.route.points.at(-1)!.x - b.route.points[0].x };
  });
  const conflicts = familyBlockConflicts(original);
  const families = [...children].filter(([parent, kids]) => conflicts.crossed.has(parent) &&
    kids.size >= 2 && kids.size <= 4 && [...kids].every(k => !children.has(k) && level.get(k) === level.get(parent)! + 1))
    .sort(([a], [b]) => (conflicts.contacts.get(b) || 0) - (conflicts.contacts.get(a) || 0)).slice(0, 4);
  const proposals: { deltas: Map<string, number>; gain: number }[] = [];
  for (const [parent, kids] of families) {
    const row = level.get(parent)!;
    const upper = insertionSlots(rows[row], new Set([parent])), lower = insertionSlots(rows[row + 1], kids);
    for (const a of upper) for (const b of lower) {
      if (a.side !== b.side || Math.abs(a.center - b.center) > size.width * 3) continue;
      const deltas = new Map([...a.deltas, ...b.deltas]);
      if (deltas.size > 16 || [...pinned].some(id => deltas.has(id))) continue;
      const gain = edges.reduce((sum, e) => sum + Math.abs(e.dx) -
        Math.abs(e.dx + (deltas.get(e.to) || 0) - (deltas.get(e.from) || 0)), 0);
      if (gain > 0) proposals.push({ deltas, gain });
    }
  }
  if (!proposals.length) return original;
  let best = original, bestQuality = completeRoutingQuality(original);
  function consider(scene: TreeGeometry, deltas: Map<string, number>) {
    const moved = translateFamilyBlocks(scene, deltas).geometry;
    if (score(moved).crossings >= score(scene).crossings || score(moved).overlaps > score(scene).overlaps) return;
    const bundled = bundleFamilyBranches(moved);
    // A different channel for an unmoved sibling can transfer the crossing
    // to the preceding generation. Its original ports and route still fit.
    const candidate = { ...bundled, branches: bundled.branches!.map((b, i) =>
      scene.branches![i] === moved.branches![i] ? scene.branches![i] : b) };
    if (!preferFamilyLayout(candidate, original, size, score)) return;
    const q = completeRoutingQuality(candidate);
    if (q.crossings < bestQuality.crossings && q.contacts < bestQuality.contacts && q.length < bestQuality.length) {
      best = candidate;
      bestQuality = q;
    }
  }
  for (const { deltas } of proposals.sort((a, b) => b.gain - a.gain).slice(0, 12))
    consider(original, deltas);
  if (best !== original) {
    const relocated = best;
    let remaining = 8;
    for (const deltas of siblingRotations(placedFamilyRows(relocated, size), children,
      level, familyBlockConflicts(relocated).crossed, pinned)) {
      if (remaining-- <= 0) break;
      consider(relocated, deltas);
    }
  }
  return best;
}
