/**
 * The skill prerequisite graph, as pure functions.
 *
 * An edge means: `skill_id` cannot be started before `prerequisite_skill_id` is done, so the edges point
 * from a skill to the skills it depends on. The write path (PUT /admin/skills/:skillId/prerequisites)
 * refuses to create a loop; these functions are what an admin screen needs to read the graph it produced:
 * the layers a student can work through, and any loop that is already stored.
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
 * The first cycle in the stored graph, as [skill, ...between, skill], or null when the graph is clean.
 * The API refuses to create one, so anything this returns came from seed data or a manual edit.
 */
export function findCycle(edges: PrerequisiteEdge[]): number[] | null {
  const next = prerequisitesOf(edges);
  const state = new Map<number, "visiting" | "done">();

  for (const start of next.keys()) {
    if (state.has(start)) continue;
    // Iterative depth-first search: an edge back to a node still on the stack is a cycle.
    const stack: { node: number; index: number; path: number[] }[] = [{ node: start, index: 0, path: [start] }];
    state.set(start, "visiting");
    while (stack.length > 0) {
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
        // A node is "visiting" only while it is on the stack, so this is never -1; guarded anyway so a
        // future change cannot turn slice(-1) into a one-element "cycle".
        if (from < 0) continue;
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
 * earlier layers. A skill that cannot be placed because of a cycle is left out, and findCycle reports it.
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
