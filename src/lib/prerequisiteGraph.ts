/**
 * The skill prerequisite graph, as pure functions.
 *
 * An edge means: `skill_id` cannot be started before `prerequisite_skill_id` is done, so the edges point
 * from a skill to the skills it depends on. Everything here works on a plain edge list, so the cycle check
 * can be tested without a database.
 */

export interface PrerequisiteEdge {
  skill_id: number;
  prerequisite_skill_id: number;
}

/** skill id -> the skill ids it depends on. */
export function prerequisitesOf(edges: PrerequisiteEdge[]): Map<number, number[]> {
  const map = new Map<number, number[]>();
  for (const edge of edges) {
    const list = map.get(edge.skill_id);
    if (list) list.push(edge.prerequisite_skill_id);
    else map.set(edge.skill_id, [edge.prerequisite_skill_id]);
  }
  return map;
}

/**
 * The shortest path from one of `starts` to `target`, following prerequisites, or null when `target`
 * cannot be reached. The path is what makes the error message useful: "HW-03 -> HW-07 -> HW-03" tells the
 * admin which link to remove, "cycle" does not.
 */
export function pathTo(edges: PrerequisiteEdge[], starts: number[], target: number): number[] | null {
  const next = prerequisitesOf(edges);
  const cameFrom = new Map<number, number | null>();
  const queue: number[] = [];

  for (const start of starts) {
    if (!cameFrom.has(start)) {
      cameFrom.set(start, null);
      queue.push(start);
    }
  }

  for (let head = 0; head < queue.length; head++) {
    const node = queue[head];
    if (node === target) {
      const path: number[] = [];
      for (let at: number | null = node; at !== null; at = cameFrom.get(at) ?? null) path.push(at);
      return path.reverse();
    }
    for (const dependency of next.get(node) ?? []) {
      if (!cameFrom.has(dependency)) {
        cameFrom.set(dependency, node);
        queue.push(dependency);
      }
    }
  }
  return null;
}

/**
 * The cycle that setting `skillId`'s prerequisites to `newPrerequisiteIds` would create, written as
 * [skillId, ...the skills in between, skillId], or null when the change is safe.
 *
 * The check is transitive: it looks for a path from any new prerequisite back to `skillId` in the graph
 * that would exist after the change, so A -> B -> C -> A is caught as well as A -> A.
 */
export function cycleFromChange(
  edges: PrerequisiteEdge[],
  skillId: number,
  newPrerequisiteIds: number[],
): number[] | null {
  // The change replaces this skill's own prerequisites, so its old edges are not part of the new graph.
  const kept = edges.filter((edge) => edge.skill_id !== skillId);
  const proposed = newPrerequisiteIds.map((id) => ({ skill_id: skillId, prerequisite_skill_id: id }));
  const path = pathTo([...kept, ...proposed], newPrerequisiteIds, skillId);
  return path ? [skillId, ...path] : null;
}

/** The first cycle in the stored graph, as [skill, ...between, skill], or null when the graph is clean. */
export function findCycle(edges: PrerequisiteEdge[]): number[] | null {
  const next = prerequisitesOf(edges);
  const state = new Map<number, "visiting" | "done">();

  for (const start of next.keys()) {
    if (state.has(start)) continue;
    // Iterative depth-first search: an edge back to a node still on the stack is a cycle.
    const stack: { node: number; index: number; path: number[] }[] = [{ node: start, index: 0, path: [start] }];
    state.set(start, "visiting");
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const dependencies = next.get(frame.node) ?? [];
      if (frame.index >= dependencies.length) {
        state.set(frame.node, "done");
        stack.pop();
        continue;
      }
      const dependency = dependencies[frame.index++];
      const seen = state.get(dependency);
      if (seen === "visiting") {
        const from = frame.path.indexOf(dependency);
        return [...frame.path.slice(from), dependency];
      }
      if (seen === "done") continue;
      state.set(dependency, "visiting");
      stack.push({ node: dependency, index: 0, path: [...frame.path, dependency] });
    }
  }
  return null;
}

/**
 * The graph in reading order: skills with no prerequisites first, then the skills that only depend on
 * earlier layers. A skill that cannot be placed because of a cycle is left out, and reported separately.
 */
export function layers(edges: PrerequisiteEdge[], skillIds: number[]): number[][] {
  const remaining = new Set(skillIds);
  const done = new Set<number>();
  const out: number[][] = [];
  const prerequisites = prerequisitesOf(edges);

  while (remaining.size > 0) {
    const layer = [...remaining].filter((id) => (prerequisites.get(id) ?? []).every((dep) => done.has(dep) || !remaining.has(dep)));
    if (layer.length === 0) break; // the rest sits in a cycle
    layer.sort((a, b) => a - b);
    out.push(layer);
    for (const id of layer) {
      remaining.delete(id);
      done.add(id);
    }
  }
  return out;
}
