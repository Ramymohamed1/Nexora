import assert from "node:assert/strict";
import test from "node:test";
import { findCycle, layers, prerequisitesOf, type PrerequisiteEdge } from "../src/lib/prerequisiteGraph";

const edge = (skill_id: number, prerequisite_skill_id: number): PrerequisiteEdge => ({ skill_id, prerequisite_skill_id });

test("prerequisitesOf groups the edges by skill", () => {
  const map = prerequisitesOf([edge(2, 1), edge(3, 1), edge(3, 2)]);
  assert.deepEqual(map.get(3), [1, 2]);
  assert.deepEqual(map.get(1), undefined);
});

test("a graph without a loop reports none", () => {
  assert.equal(findCycle([]), null);
  assert.equal(findCycle([edge(2, 1), edge(3, 2)]), null);
});

test("a diamond is not a loop", () => {
  // 4 depends on 2 and 3, and both depend on 1.
  assert.equal(findCycle([edge(2, 1), edge(3, 1), edge(4, 2), edge(4, 3)]), null);
});

test("a self-loop is found", () => {
  const cycle = findCycle([edge(1, 1)]);
  assert.deepEqual(cycle, [1, 1]);
});

test("a two-skill loop is found and named", () => {
  const cycle = findCycle([edge(1, 2), edge(2, 1)]);
  assert.ok(cycle);
  assert.equal(cycle!.length, 3, "both skills and the return edge are named");
  assert.equal(cycle![0], cycle![cycle!.length - 1], "the loop starts and ends on the same skill");
});

test("a three-skill loop is found", () => {
  const cycle = findCycle([edge(1, 2), edge(2, 3), edge(3, 1)]);
  assert.ok(cycle);
  assert.equal(new Set(cycle).size, cycle!.length - 1, "no skill repeats inside the loop");
});

test("a loop is found even when most of the graph is acyclic", () => {
  const cycle = findCycle([edge(2, 1), edge(3, 2), edge(10, 11), edge(11, 12), edge(12, 10), edge(5, 3)]);
  assert.ok(cycle);
  assert.ok(cycle!.includes(10) && cycle!.includes(11) && cycle!.includes(12));
});

test("layers put prerequisites before the skills that need them", () => {
  assert.deepEqual(layers([edge(2, 1), edge(3, 2), edge(4, 2)], [1, 2, 3, 4]), [[1], [2], [3, 4]]);
});

test("layers keep independent skills in the first layer", () => {
  assert.deepEqual(layers([], [3, 1, 2]), [[1, 2, 3]]);
});

test("layers leave a loop out instead of looping forever", () => {
  assert.deepEqual(layers([edge(1, 2), edge(2, 1), edge(3, 1)], [1, 2, 3]), []);
});

test("layers handle a long chain", () => {
  const edges: PrerequisiteEdge[] = [];
  for (let skill = 2; skill <= 200; skill++) edges.push(edge(skill, skill - 1));
  const result = layers(edges, Array.from({ length: 200 }, (_, i) => i + 1));
  assert.equal(result.length, 200);
  assert.deepEqual(result[0], [1]);
  assert.deepEqual(result[199], [200]);
});
