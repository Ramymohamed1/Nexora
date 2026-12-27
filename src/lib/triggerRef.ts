/**
 * Canonical misconception trigger_ref format, as used by the seed data:
 * `option:<optionId>` for a wrong multiple-choice option and
 * `action:<actionId>` for a wrong simulation action. Bare ids are accepted
 * on input and normalised to the prefixed form.
 */
export function payloadTriggerIds(payload: unknown): { wrongOptions: Set<string>; correctOptions: Set<string>; wrongActions: Set<string> } {
  const p = (payload ?? {}) as Record<string, unknown>;
  const wrongOptions = new Set<string>();
  const correctOptions = new Set<string>();
  const wrongActions = new Set<string>();
  const options = Array.isArray(p.options) ? p.options : [];
  for (const o of options) {
    if (o && typeof o === "object" && "id" in o) {
      ((o as any).correct === true ? correctOptions : wrongOptions).add(String((o as any).id));
    }
  }
  const collect = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(collect);
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      for (const k of ["wrong_actions", "misconception_actions"]) {
        const list = o[k];
        if (Array.isArray(list))
          for (const a of list) wrongActions.add(String(typeof a === "object" && a ? (a as any).id ?? a : a));
      }
      Object.values(o).forEach(collect);
    }
  };
  collect(p);
  return { wrongOptions, correctOptions, wrongActions };
}

/** Returns the canonical prefixed ref, or a problem message. */
export function normaliseTriggerRef(ref: string, payload: unknown): { ref?: string; problem?: string } {
  const { wrongOptions, correctOptions, wrongActions } = payloadTriggerIds(payload);
  const m = /^([a-z_]+):(.+)$/.exec(ref);
  const kind = m?.[1];
  const id = m ? m[2] : ref;
  // Seed remediation activities carry a bare `targets` ref: the payload's
  // targets_misconception names the misconception the whole activity targets.
  const targetsCode = (payload as any)?.targets_misconception;
  if (ref === "targets" || kind === "targets") {
    if (typeof targetsCode === "string" && targetsCode && (ref === "targets" || id === targetsCode))
      return { ref: "targets" };
    if (ref === "targets" && Array.isArray((payload as any)?.targets)) return { ref: "targets" };
    return { problem: `trigger_ref ${ref} does not match this activity's targets_misconception` };
  }
  if (kind === "option" || (!kind && (wrongOptions.has(id) || correctOptions.has(id)))) {
    if (correctOptions.has(id)) return { problem: `trigger_ref ${ref} is the correct answer` };
    if (wrongOptions.has(id)) return { ref: `option:${id}` };
    return { problem: `trigger_ref ${ref} is not a wrong option of this activity` };
  }
  if (kind === "action" || (!kind && wrongActions.has(id))) {
    if (wrongActions.has(id)) return { ref: `action:${id}` };
    return { problem: `trigger_ref ${ref} is not a wrong action of this activity` };
  }
  // Seed data also references payload sections, e.g. targets, verify:v_skip,
  // hypotheses:h_restart: valid when that section exists in the payload and,
  // where the section lists ids, the referenced id is one of them.
  const sectionIds = new Set<string>();
  let sectionSeen = false;
  const scan = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(scan);
    if (v && typeof v === "object") {
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (kind ? k === kind : k === id) {
          sectionSeen = true;
          const collectIds = (x: unknown) => {
            if (Array.isArray(x)) return x.forEach(collectIds);
            if (x && typeof x === "object" && "id" in x) sectionIds.add(String((x as any).id));
          };
          collectIds(val);
        }
        scan(val);
      }
    }
  };
  scan(payload);
  if (sectionSeen && (!kind || !sectionIds.size || sectionIds.has(id))) return { ref };
  if (!wrongOptions.size && !wrongActions.size)
    return { problem: `trigger_ref ${ref} cannot be verified: activity has no wrong options or actions` };
  return { problem: `trigger_ref ${ref} is not a wrong option or action of this activity` };
}
