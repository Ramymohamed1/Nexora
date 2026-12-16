import assert from "node:assert/strict";
import test from "node:test";
import { cycleFromChange, findCycle, layers, pathTo, prerequisitesOf, type PrerequisiteEdge } from "../src/lib/prerequisiteGraph";

const edge = (skill_id: number, prerequisite_skill_id: number): PrerequisiteEdge => ({ skill_id, prerequisite_skill_id });

test("prerequisitesOf groups the edges by skill", () => {
  const map = prerequisitesOf([edge(2, 1), edge(3, 1), edge(3, 2)]);
  assert.deepEqual(map.get(3), [1, 2]);
  assert.deepEqual(map.get(1), undefined);
});

test("a skill with no prerequisites is never a cycle", () => {
  assert.equal(cycleFromChange([edge(2, 1)], 3, []), null);
});

test("a skill cannot be its own prerequisite", () => {
  assert.deepEqual(cycleFromChange([], 1, [1]), [1, 1]);
});

test("a two-skill loop is caught", () => {
  // 2 already depends on 1, so making 1 depend on 2 closes the loop.
  assert.deepEqual(cycleFromChange([edge(2, 1)], 1, [2]), [1, 2, 1]);
});

test("a three-skill loop is caught, with the path in the message", () => {
  // 3 -> 2 -> 1 exists; adding 1 -> 3 would close it.
  const edges = [edge(2, 1), edge(3, 2)];
  assert.deepEqual(cycleFromChange(edges, 1, [3]), [1, 3, 2, 1]);
});

test("a loop through a skill that is not a direct prerequisite is caught", () => {
  // 5 -> 4 -> 3 -> 2 -> 1, and 1 gets 5 as a prerequisite.
  const edges = [edge(2, 1), edge(3, 2), edge(4, 3), edge(5, 4)];
  assert.deepEqual(cycleFromChange(edges, 1, [5]), [1, 5, 4, 3, 2, 1]);
});

test("a diamond is not a cycle", () => {
  // 4 depends on 2 and 3, and both depend on 1.
  const edges = [edge(2, 1), edge(3, 1), edge(4, 2), edge(4, 3)];
  assert.equal(cycleFromChange(edges, 5, [2, 3]), null);
  assert.equal(findCycle(edges), null);
});

test("replacing a skill's own prerequisites does not count its old edges", () => {
  // 1 currently depends on 2. Setting it to [2, 3] keeps the same edge and adds one: still safe.
  const edges = [edge(1, 2)];
  assert.equal(cycleFromChange(edges, 1, [2, 3]), null);
});

test("two new prerequisites are checked together, not one at a time", () => {
  // 4 -> 3 exists. Giving 1 the prerequisites [3, 4] is safe; giving 1 the prerequisite 4 after 4 -> 1
  // exists is not, and the check must see both edges it is about to create at once.
  assert.equal(cycleFromChange([edge(4, 3)], 1, [3, 4]), null);
  assert.deepEqual(cycleFromChange([edge(4, 1)], 1, [3, 4]), [1, 4, 1]);
});

test("findCycle reports a cycle that is already stored", () => {
  const cycle = findCycle([edge(1, 2), edge(2, 3), edge(3, 1)]);
  assert.ok(cycle, "the stored graph has a cycle and it must be reported");
  assert.equal(cycle![0], cycle![cycle!.length - 1], "a cycle starts and ends on the same skill");
  assert.equal(new Set(cycle).size, cycle!.length - 1, "no skill repeats inside the cycle");
  assert.equal(cycle!.length, 4, "all three skills of the loop are named");
});

test("pathTo returns null when the target is unreachable", () => {
  assert.equal(pathTo([edge(2, 1)], [3], 1), null);
});

test("a long chain is checked without recursion limits", () => {
  const edges: PrerequisiteEdge[] = [];
  for (let skill = 2; skill <= 500; skill++) edges.push(edge(skill, skill - 1));
  assert.deepEqual(cycleFromChange(edges, 1, [500]), [1, ...Array.from({ length: 500 }, (_, i) => 500 - i)]);
  assert.equal(cycleFromChange(edges, 501, [500]), null);
});

test("layers put prerequisites before the skills that need them", () => {
  const edges = [edge(2, 1), edge(3, 2), edge(4, 2)];
  assert.deepEqual(layers(edges, [1, 2, 3, 4]), [[1], [2], [3, 4]]);
});

test("layers leave a cycle out instead of looping forever", () => {
  assert.deepEqual(layers([edge(1, 2), edge(2, 1), edge(3, 1)], [1, 2, 3]), []);
});
