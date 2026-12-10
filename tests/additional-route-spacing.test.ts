import assert from "node:assert/strict";
import test from "node:test";
import { spaceAdditionalRoutes } from "../src/domain/additional-route-spacing.ts";
import { completeRoutingQuality } from "../src/domain/routing-quality.ts";
import type { TreeGeometry } from "../src/domain/tree-layout.ts";
import type { EdgeRoute } from "../src/domain/edge-routing.ts";

const size = { width: 100, height: 50 };
function sharedCorridor(): TreeGeometry {
  const parent = "parent", source = "guardian", target = "third";
  const children = [["first", 250], ["second", 700], [target, 950]] as const;
  return {
    mode: "generations", reverse: false, start: 0, offset: 0, nodeSize: size,
    positions: [[source, { x: 0, y: 0 }], [parent, { x: 500, y: 0 }],
      ...children.map(([id, x]): TreeGeometry["positions"][number] => [id, { x: x - 50, y: 180 }])],
    branches: children.map(([id, x]) => ({
      id: "child:" + id, union: parent, source: parent, target: id,
      relations: [{ type: "parent", from: parent, to: id }],
      route: { sourceHandle: "bottom", targetHandle: "top", points: [
        { x: 550, y: 50 }, { x: 550, y: 100 }, { x, y: 100 }, { x, y: 180 },
      ] },
    })),
    routes: [[JSON.stringify(["guardian", source, target]), { sourceHandle: "bottom", targetHandle: "top",
      points: [{ x: 50, y: 50 }, { x: 50, y: 100 }, { x: 950, y: 100 }, { x: 950, y: 180 }] }]],
  };
}

test("an unrelated tie separates from a sibling bus without crossing its junction", () => {
  const original = sharedCorridor(), repaired = spaceAdditionalRoutes(original, size);
  const before = completeRoutingQuality(original), after = completeRoutingQuality(repaired);
  const points = repaired.routes![0][1].points;
  const shared = points.slice(1).reduce((sum, p, i) => p.y === 100 && points[i].y === 100
    ? sum + Math.max(0, Math.min(950, Math.max(p.x, points[i].x)) - Math.max(250, Math.min(p.x, points[i].x))) : sum, 0);
  assert.ok(shared <= 20, "the guardian previously followed the family's horizontal line for 700 px");
  assert.equal(after.crossings, 0);
  assert.ok(after.contacts <= before.contacts && after.bends <= before.bends + 4 && after.length <= before.length + 25);
  assert.strictEqual(repaired.positions, original.positions);
  assert.strictEqual(repaired.branches, original.branches);
  assert.deepEqual([points[0], points.at(-1)], [original.routes![0][1].points[0], original.routes![0][1].points.at(-1)]);
  assert.strictEqual(spaceAdditionalRoutes(repaired, size), repaired);
});

test("an occupied corridor keeps the original route and clearance from the cards", () => {
  const original = sharedCorridor();
  original.positions.push(["above", { x: 325, y: 40 }], ["below", { x: 325, y: 110 }]);
  assert.strictEqual(spaceAdditionalRoutes(original, size), original);
});

test("reversing generations mirrors the separated additional route", () => {
  const mirror = (route: EdgeRoute): EdgeRoute => ({ ...route, sourceHandle: "top", targetHandle: "bottom",
    points: route.points.map(p => ({ x: p.x, y: -p.y })) });
  const original = sharedCorridor();
  const reversed: TreeGeometry = { ...original, reverse: true,
    positions: original.positions.map(([id, p]) => [id, { x: p.x, y: -p.y - size.height }]),
    branches: original.branches!.map(branch => ({ ...branch, route: mirror(branch.route) })),
    routes: original.routes!.map(([id, route]) => [id, mirror(route)]),
  };
  const expected = mirror(spaceAdditionalRoutes(original, size).routes![0][1]);
  assert.deepEqual(spaceAdditionalRoutes(reversed, size).routes![0][1], expected);
});
