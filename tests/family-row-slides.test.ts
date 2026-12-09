import assert from "node:assert/strict";
import test from "node:test";
import { slideFamilyRows } from "../src/domain/family-row-slides.ts";
import { completeRoutingQuality } from "../src/domain/routing-quality.ts";
import { createGeometryContactScorer } from "../src/domain/union-layout.ts";
import type { TreeGeometry } from "../src/domain/tree-layout.ts";

test("two offset generations can align as a run, respecting extra ties and the original scene", () => {
  const size = { width: 220, height: 264 };
  const positions: TreeGeometry["positions"] = [
    ["a", { x: 0, y: 0 }], ["b", { x: 308, y: 0 }],
    ["c", { x: 640, y: 500 }], ["d", { x: 948, y: 500 }],
  ];
  const g: TreeGeometry = {
    mode: "generations", reverse: false, start: 0, offset: 0, nodeSize: size, positions,
    occurrences: positions.map(([id]) => ({ id, personId: id, block: id })),
    generationBands: [0, 500].map((y, level) => ({ level, targetY: y, minY: y, maxY: y,
      members: positions.filter(([, p]) => p.y === y).map(([id]) => id) })),
    branches: positions.slice(0, 2).map(([source, p], i) => {
      const [target, child] = positions[i + 2];
      const x = p.x + size.width / 2, end = child.x + size.width / 2, lane = 330 + 50 * i;
      return { id: `child:${target}`, source, target, union: source,
        relations: [{ type: "parent", from: source, to: target }], route: {
          sourceHandle: "bottom", targetHandle: "top",
          points: [{ x, y: size.height }, { x, y: lane }, { x: end, y: lane }, { x: end, y: child.y }],
        } };
    }),
  };
  const saved = structuredClone(g);
  const scorer = createGeometryContactScorer(size.width, size.height);
  const score = (scene: TreeGeometry) => ({ ...scorer.quality(scene),
    cardHits: scorer.cardContacts(scene), overlaps: scorer.cardOverlaps(scene) });
  const aligned = slideFamilyRows(g, [], size, score);
  const points = new Map(aligned.positions);
  assert.equal(points.get("a")!.x, points.get("c")!.x);
  assert.equal(points.get("b")!.x, points.get("d")!.x);
  assert.equal(points.get("b")!.x - points.get("a")!.x, 308);
  assert.ok(completeRoutingQuality(aligned).length < completeRoutingQuality(g).length);
  assert.equal(score(aligned).overlaps + score(aligned).cardHits + score(aligned).crossings, 0);
  assert.equal(slideFamilyRows(g, [{ type: "guardian", from: "a", to: "d" }], size, score), g);
  assert.deepEqual(g, saved);
});
