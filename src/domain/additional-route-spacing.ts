import { bounds, ROUTE_CARD_PADDING, segmentHitsBox, Spatial, type Box, type EdgeRoute } from "./edge-routing.ts";
import type { Point } from "./layout-order.ts";
import { completeRoutingQuality } from "./routing-quality.ts";
import type { TreeGeometry } from "./tree-layout.ts";
import type { TreeNodeSize } from "./tree-layout-constants.ts";
import { ADDITIONAL_ROUTE_LIMITS } from "./additional-route-repair.ts";

type Line = Box & { a: Point; b: Point };
const clearance = ROUTE_CARD_PADDING;
const MAX_PROPOSALS = 48;

function lineIndex(routes: EdgeRoute[]) {
  const index = new Spatial<Line>();
  for (const { points } of routes) for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (a.x !== b.x || a.y !== b.y) index.add({ ...bounds(a, b), a, b });
  }
  return index;
}

// A bundled family may draw the same segment for several siblings. Count the
// shared pixels once, including overlaps with other additional ties.
function sharedLength(a: Point, b: Point, lines: Spatial<Line>) {
  const axis = a.x === b.x ? "y" : "x", fixed = axis === "y" ? "x" : "y";
  const ranges: [number, number][] = [];
  for (const line of lines.query(bounds(a, b))) {
    if (line.a[fixed] !== a[fixed] || line.b[fixed] !== a[fixed]) continue;
    const lo = Math.max(Math.min(a[axis], b[axis]), Math.min(line.a[axis], line.b[axis]));
    const hi = Math.min(Math.max(a[axis], b[axis]), Math.max(line.a[axis], line.b[axis]));
    if (hi > lo) ranges.push([lo, hi]);
  }
  let last = -Infinity, length = 0;
  for (const [lo, hi] of ranges.sort((a, b) => a[0] - b[0])) {
    length += Math.max(0, hi - Math.max(lo, last));
    last = Math.max(last, hi);
  }
  return length;
}

/** Separate unrelated ties from a long shared sibling line in the finished scene. */
export function spaceAdditionalRoutes(original: TreeGeometry, size: TreeNodeSize): TreeGeometry {
  if (original.mode !== "generations" || !original.routes?.length || !original.branches?.length ||
      original.positions.length > ADDITIONAL_ROUTE_LIMITS.people) return original;
  const familyRoutes = original.branches.map(b => b.route);
  const families = lineIndex(familyRoutes);
  let geometry = original, proposals = 0;
  let quality: ReturnType<typeof completeRoutingQuality> | undefined;
  let initial: typeof quality;
  let cards: Spatial<Box> | undefined;
  for (const [key, route] of original.routes) {
    // A fallback geometry may also keep primary edges in the route list.
    if (key.startsWith('["parent",') || key.startsWith('["spouse",')) continue;
    const points = route.points;
    for (let i = 1; i + 2 < points.length; i++) {
      const prev = points[i - 1], a = points[i], b = points[i + 1], next = points[i + 2];
      if (a.y !== b.y || prev.x !== a.x || next.x !== b.x ||
          sharedLength(a, b, families) < size.width) continue;
      const routes = geometry.routes!;
      const occupied = lineIndex([...familyRoutes,
        ...routes.filter(([id]) => id !== key).map(([, other]) => other)]);
      const overlap = (path: Point[]) => path.slice(1).reduce((sum, p, j) =>
        sum + sharedLength(path[j], p, occupied), 0);
      const routeLength = points.slice(1).reduce((sum, p, j) =>
        sum + Math.abs(p.x - points[j].x) + Math.abs(p.y - points[j].y), 0);
      const originalOverlap = overlap(points);
      quality ??= completeRoutingQuality(geometry);
      initial ??= quality;
      if (!cards) {
        cards = new Spatial<Box>();
        for (const [, p] of original.positions)
          cards.add({ left: p.x - clearance, top: p.y - clearance,
            right: p.x + size.width + clearance, bottom: p.y + size.height + clearance });
      }
      const direction = Math.sign(b.x - a.x);
      const junctions = new Set(families.query(bounds(a, b)).filter(line => line.a.x === line.b.x &&
        (line.a.y === a.y || line.b.y === a.y) &&
        direction * (line.a.x - a.x) > clearance && direction * (b.x - line.a.x) > clearance)
        .map(line => line.a.x));
      let bestQuality = quality, bestOverlap = originalOverlap, bestGeometry = geometry;
      const firstOffset = original.reverse ? clearance : -clearance;
      for (const offset of [firstOffset, -firstOffset]) {
        const y = a.y + offset;
        // Keep the vertical approach directions; the slide cannot extend the layout.
        if ((a.y - prev.y) * (y - prev.y) <= 0 || (b.y - next.y) * (y - next.y) <= 0) continue;
        for (const pivot of [undefined, ...junctions]) {
          if (++proposals > MAX_PROPOSALS) return bestGeometry;
          // At a T junction, leaving a short common stretch can avoid crossing its stem.
          const detour = pivot === undefined ? [] : [
            { x: pivot - direction * clearance, y }, { x: pivot - direction * clearance, y: a.y },
            { x: pivot + direction * clearance, y: a.y }, { x: pivot + direction * clearance, y },
          ];
          const moved = [{ x: a.x, y }, ...detour, { x: b.x, y }];
          if (moved.slice(1).some((p, j) => cards!.query(bounds(moved[j], p))
            .some(box => segmentHitsBox(moved[j], p, box)))) continue;
          // Extending an approach can enter a card beyond its former endpoint.
          if ([[a, moved[0]], [b, moved.at(-1)!]].some(([old, p]) =>
            cards!.query(bounds(old, p)).some(box => segmentHitsBox(old, p, box)))) continue;
          const path = [...points.slice(0, i), ...moved, ...points.slice(i + 2)];
          const shared = overlap(path);
          if (shared > bestOverlap || originalOverlap - shared < size.width / 2) continue;
          const candidate = { ...geometry, routes: routes.map(([id, r]): [string, EdgeRoute] =>
            [id, id === key ? { ...r, points: path } : r]) };
          const score = completeRoutingQuality(candidate);
          if (score.crossings > quality.crossings || score.contacts > quality.contacts ||
              score.length > quality.length + Math.min(size.width / 4, routeLength * 0.02) ||
              score.length > initial.length + size.width / 4 || score.bends > initial.bends + 4 ||
              (shared === bestOverlap && score.contacts >= bestQuality.contacts &&
                score.length >= bestQuality.length && score.bends >= bestQuality.bends)) continue;
          bestGeometry = candidate; bestOverlap = shared; bestQuality = score;
        }
      }
      geometry = bestGeometry; quality = bestQuality;
      // Only one final adjustment per additional tie.
      if (bestOverlap < originalOverlap) break;
    }
  }
  return geometry;
}
