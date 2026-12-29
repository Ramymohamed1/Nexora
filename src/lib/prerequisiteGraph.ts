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
    const stack: { node: number; index: number }[] = [{ node: start, index: 0 }]; const path = [start];
    state.set(start, "visiting");
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const dependencies = next.get(frame.node) ?? [];
      if (frame.index >= dependencies.length) {
        state.set(frame.node, "done");
        stack.pop(); path.pop();
        continue;
      }
      const dependency = dependencies[frame.index++];
      const seen = state.get(dependency);
      if (seen === "visiting") {
        const from = path.indexOf(dependency);
        // A node is "visiting" only while it is on the stack, so this is never -1; guarded anyway so a
        // future change cannot turn slice(-1) into a one-element "cycle".
        if (from < 0) continue;
        return [...path.slice(from), dependency];
      }
      if (seen === "done") continue;
      state.set(dependency, "visiting");
      path.push(dependency); stack.push({ node: dependency, index: 0 });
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

/**
 * The first cycle that runs through `skillId`, as [skillId, ...between, skillId], or null when no
 * prerequisite chain from `skillId` leads back to it. A cycle stored elsewhere in the graph - even
 * one reachable from `skillId` - is not returned: editing one skill must not be refused for a loop
 * it does not take part in, so the write path checks only the skill being edited.
 */
export function findCycleThrough(edges: PrerequisiteEdge[], skillId: number): number[] | null {
  const next = prerequisitesOf(edges);
  // Breadth-first from skillId's prerequisites, looking for a chain back to skillId. `parent`
  // doubles as the visited set, so a stored cycle that does not pass through skillId is walked
  // once and then left alone instead of looping forever or being reported as this skill's cycle.
  const parent = new Map<number, number>();
  const queue: number[] = [];
  for (const dependency of next.get(skillId) ?? []) {
    if (dependency === skillId) return [skillId, skillId];
    if (!parent.has(dependency)) {
      parent.set(dependency, skillId);
      queue.push(dependency);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const node = queue[head];
    for (const dependency of next.get(node) ?? []) {
      if (dependency === skillId) {
        const path = [node];
        while (path[0] !== skillId) path.unshift(parent.get(path[0])!);
        return [...path, skillId];
      }
      if (!parent.has(dependency)) {
        parent.set(dependency, node);
        queue.push(dependency);
      }
    }
  }
  return null;
}
