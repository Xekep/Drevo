import { ROUTE_CARD_PADDING, type EdgeRoute } from "./edge-routing.ts";
import { FAMILY_DISPLAY_GAP, type TreeNodeSize } from "./tree-layout-constants.ts";
import type { TreeGeometry } from "./tree-layout.ts";

/** Remove excess space in vertical strips shared by every generation. Keep
 * cards rigid and preserve every distinct route coordinate in its original
 * order, so orthogonal lines keep their bends, crossings and clearances. */
export function compactEmptyColumns(geometry: TreeGeometry, size: TreeNodeSize): TreeGeometry {
  if (geometry.mode !== "generations" || !geometry.positions.length) return geometry;
  // The router reserves space on each side of a card. Keep the display gap
  // outside those obstacles, including for ties a user may add later.
  const intervals = geometry.positions.map(([, p]) => ({
    left: p.x - ROUTE_CARD_PADDING, right: p.x + size.width + ROUTE_CARD_PADDING,
  }));
  for (const block of geometry.blocks || [])
    intervals.push({ left: block.x, right: block.x + block.width });
  for (const block of geometry.siblingGroups || []) {
    intervals.push({ left: block.x, right: block.x },
      { left: block.x + block.width, right: block.x + block.width });
  }
  const routes = [...(geometry.branches || []).map(b => b.route), ...(geometry.routes || []).map(([, r]) => r)];
  const horizontal: { left: number; right: number }[] = [];
  for (const route of routes) {
    for (let i = 0; i < route.points.length; i++) {
      const p = route.points[i], prior = route.points[i - 1];
      if (prior && prior.x !== p.x && prior.y !== p.y) return geometry;
      if (prior && prior.x !== p.x)
        horizontal.push({ left: Math.min(prior.x, p.x), right: Math.max(prior.x, p.x) });
      intervals.push({ left: p.x, right: p.x });
    }
  }
  intervals.sort((a, b) => a.left - b.left);
  horizontal.sort((a, b) => a.left - b.left);
  let right = intervals[0].right, removed = 0, segment = 0, routedUntil = -Infinity;
  const cuts: { start: number; removed: number }[] = [];
  for (const interval of intervals) {
    const excess = interval.left - right - FAMILY_DISPLAY_GAP;
    while (segment < horizontal.length && horizontal[segment].left <= right)
      routedUntil = Math.max(routedUntil, horizontal[segment++].right);
    // Keep the solver's spacing between independent components. Compress a
    // gap only when this shortens an existing relationship across it.
    if (excess > 0 && routedUntil >= interval.left) {
      removed += excess;
      cuts.push({ start: interval.left, removed });
    }
    right = Math.max(right, interval.right);
  }
  if (!cuts.length) return geometry;
  // Only translate landmarks outside each cut. Nothing starts, stops or
  // turns inside it; a horizontal segment spanning it simply gets shorter.
  function compactX(x: number) {
    let low = 0, high = cuts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (cuts[middle].start <= x) low = middle + 1;
      else high = middle;
    }
    return low ? x - cuts[low - 1].removed : x;
  }
  const point = (p: { x: number; y: number }) => ({ ...p, x: compactX(p.x) });
  const route = (r: EdgeRoute) => ({ ...r, points: r.points.map(point) });
  return {
    ...geometry,
    positions: geometry.positions.map(([id, p]) => [id, point(p)]),
    blocks: geometry.blocks?.map(b => ({ ...b, x: compactX(b.x) })),
    siblingGroups: geometry.siblingGroups?.map(b => ({
      ...b, x: compactX(b.x), width: compactX(b.x + b.width) - compactX(b.x),
    })),
    branches: geometry.branches?.map(b => ({ ...b, route: route(b.route) })),
    routes: geometry.routes?.map(([id, r]) => [id, route(r)]),
  };
}
