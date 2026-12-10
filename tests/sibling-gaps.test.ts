import test from "node:test";
import assert from "node:assert/strict";
import { closeSiblingGaps } from "../src/domain/sibling-gaps.ts";
import { completeRoutingQuality } from "../src/domain/routing-quality.ts";
import { createGeometryContactScorer } from "../src/domain/union-layout.ts";
import { treeNodeSize } from "../src/domain/tree-layout-constants.ts";
import type { TreeGeometry } from "../src/domain/tree-layout.ts";
import { person } from "./layout-fixtures.ts";

test("an isolated sibling and partner can cross an occupied slot together and keep the siblings in order", () => {
  const size = treeNodeSize(), siblings = ["outer", "middle", "inner"];
  const parents = ["parent", "other-parent"];
  const positions: TreeGeometry["positions"] = [
    ["parent", { x: 1800, y: 0 }], ["other-parent", { x: 2052, y: 0 }],
    ["outer", { x: 0, y: 500 }], ["partner", { x: 252, y: 500 }],
    ["neighbor", { x: 800, y: 500 }], ["middle", { x: 1800, y: 500 }], ["inner", { x: 2108, y: 500 }],
  ];
  const people = positions.map(([id]) => person(id, siblings.includes(id) ? parents : []));
  const geometry: TreeGeometry = {
    mode: "generations", reverse: false, start: 0, offset: 0, positions, nodeSize: size,
    occurrences: positions.map(([id]) => ({ id, personId: id,
      block: ["outer", "partner"].includes(id) ? "couple" : id })),
    generationBands: [0, 500].map((y, level) => ({ level, minY: y, maxY: y, targetY: y,
      members: positions.filter(([, p]) => p.y === y).map(([id]) => id) })),
    branches: positions.filter(([id]) => siblings.includes(id)).map(([target, p]) => ({
      id: `child:${target}`, source: "parent", target, union: "parents",
      relations: parents.map(from => ({ from, to: target, type: "parent" })),
      route: { sourceHandle: "bottom", targetHandle: "top", points: [
        { x: 1910, y: 264 }, { x: 1910, y: 350 }, { x: p.x + 110, y: 350 }, { x: p.x + 110, y: 500 },
      ] },
    })),
  };
  const scoring = createGeometryContactScorer(size.width, size.height);
  const score = (g: TreeGeometry) => ({ ...scoring.quality(g), cardHits: scoring.cardContacts(g), overlaps: scoring.cardOverlaps(g) });
  const saved = structuredClone(geometry);
  const after = closeSiblingGaps(geometry, people, [], size, score);
  const points = new Map(after.positions);
  assert.equal(points.get("outer")!.x, 1240);
  assert.equal(points.get("partner")!.x, 1492);
  for (const [id, point] of positions.filter(([id]) => !["outer", "partner"].includes(id))) assert.deepEqual(points.get(id), point);
  assert.equal(score(after).cardHits, 0);
  assert.equal(score(after).overlaps, 0);
  assert.ok(completeRoutingQuality(after).length < completeRoutingQuality(geometry).length);
  assert.deepEqual(geometry, saved);

  // A relationship attached to the partner's current card pins the whole household.
  assert.equal(closeSiblingGaps(geometry, people, [{ from: "partner", to: "inner" }], size, score), geometry);
  // The move would increase the partner's distance to a full sibling on the other side.
  const joined = people.map(p => ["partner", "neighbor"].includes(p.id) ? { ...p, parents: ["a", "b"] } : p);
  assert.equal(closeSiblingGaps(geometry, joined, [], size, score), geometry);
});
