/**
 * Canonical misconception trigger_ref format, as used by the seed data:
 * `option:<optionId>` for a wrong multiple-choice option and
 * `action:<actionId>` for a wrong simulation action. Bare ids are accepted
 * on input and normalised to the prefixed form.
 */
import { compactKey } from "./activityPayload";

const FLAG_KEYS = new Set(["correct", "iscorrect", "safe", "issafe"]);

/** True when an item is marked as the right one, however the flag is spelled. */
function isMarkedCorrect(item: object): boolean {
  return Object.entries(item).some(
    ([k, v]) => FLAG_KEYS.has(compactKey(k)) && (v === true || v === 1 || String(v).toLowerCase() === "true"),
  );
}

/** Ids of every item, at any depth, that is marked correct or safe. */
function markedIds(payload: unknown): Set<string> {
  const ids = new Set<string>();
  const scan = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(scan);
    if (v && typeof v === "object") {
      if ("id" in v && isMarkedCorrect(v)) ids.add(String((v as { id: unknown }).id));
      Object.values(v).forEach(scan);
    }
  };
  scan(payload);
  return ids;
}

export function payloadTriggerIds(payload: unknown): { wrongOptions: Set<string>; correctOptions: Set<string>; wrongActions: Set<string> } {
  const p = (payload ?? {}) as Record<string, unknown>;
  const wrongOptions = new Set<string>();
  const correctOptions = new Set<string>();
  const wrongActions = new Set<string>();
  const options = Array.isArray(p.options) ? p.options : [];
  for (const o of options) {
    if (o && typeof o === "object" && "id" in o) {
      (isMarkedCorrect(o) ? correctOptions : wrongOptions).add(String((o as any).id));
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

/**
 * Ids that are part of the correct answer wherever the payload keeps it:
 * config.required_order / correct_order (ordering simulations keep the
 * answer there, not as correct:true on the palette items), answer /
 * correct_answer / correct_option_id (id, list, or {label: target} map),
 * goal_checks and the ids of required_links.
 * A misconception trigger must never point at one of these.
 */
const ANSWER_SECTIONS = new Set([
  "requiredorder", "correctorder", "answer", "answers", "correctanswer", "correctanswers",
  "correctoption", "correctoptions", "correctoptionid", "correctoptionids",
  "answerkey", "solution", "solutions", "expectedanswer", "alsoaccept", "goalchecks",
]);

// model_answers, right_option, correct_choice, ... (not "resolution" or "answer_images").
const ANSWER_NAME = /answers?$|^solutions?$|^(correct|right)(option|choice|answer)/;

function correctAnswerIds(payload: unknown): Set<string> {
  const ids = new Set<string>();
  const collect = (v: unknown) => {
    if (typeof v === "string" || typeof v === "number") return void ids.add(String(v));
    if (Array.isArray(v)) return v.forEach(collect);
    if (v && typeof v === "object")
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        ids.add(k);
        collect(val);
      }
  };
  // Only a required link's id names it. Its ends do not: the same two parts can be
  // a required link and also a forbidden one (another amount or slot).
  const collectLinks = (v: unknown) => {
    for (const link of Array.isArray(v) ? v : []) {
      const id = (link as { id?: unknown } | null)?.id;
      if (id !== undefined) ids.add(String(id));
    }
  };
  const scan = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(scan);
    if (v && typeof v === "object")
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (ANSWER_SECTIONS.has(compactKey(k)) || ANSWER_NAME.test(compactKey(k))) collect(val);
        if (compactKey(k) === "requiredlinks") collectLinks(val);
        scan(val);
      }
  };
  scan(payload);
  return ids;
}

/** Returns the canonical prefixed ref, or a problem message. */
export function normaliseTriggerRef(ref: string, payload: unknown): { ref?: string; problem?: string } {
  const { wrongOptions, correctOptions, wrongActions } = payloadTriggerIds(payload);
  const correctIds = correctAnswerIds(payload);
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
    if (correctOptions.has(id) || correctIds.has(id)) return { problem: `trigger_ref ${ref} is the correct answer` };
    if (wrongOptions.has(id)) return { ref: `option:${id}` };
    return { problem: `trigger_ref ${ref} is not a wrong option of this activity` };
  }
  if (kind === "action" || (!kind && wrongActions.has(id))) {
    // A correct option/step listed as a wrong action is still the answer.
    if (correctOptions.has(id) || correctIds.has(id) || markedIds(payload).has(id)) return { problem: `trigger_ref ${ref} is the correct answer` };
    if (wrongActions.has(id)) return { ref: `action:${id}` };
    return { problem: `trigger_ref ${ref} is not a wrong action of this activity` };
  }
  // Seed data also references known payload sections, e.g. verify:v_skip,
  // hypotheses:h_restart. Only these section names are accepted, the section
  // must exist, and the referenced id must be listed in it. Any other key
  // (options, stem_en, correct, ...) is not a trigger, so the correct answer
  // cannot be smuggled in under a different prefix.
  const KNOWN_SECTIONS = new Set([
    "hypotheses", "verify", "check_questions", "fixes", "palette",
    "forbidden_links", "actions", "statements", "follow_up_questions",
  ]);
  if (kind && KNOWN_SECTIONS.has(kind)) {
    const sectionIds = new Set<string>();
    let sectionSeen = false;
    let correctInSection = false;
    const scan = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(scan);
      if (v && typeof v === "object") {
        for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
          if (k === kind) {
            sectionSeen = true;
            const collectIds = (x: unknown) => {
              if (Array.isArray(x)) return x.forEach(collectIds);
              if (x && typeof x === "object" && "id" in x) {
                sectionIds.add(String((x as any).id));
                if (String((x as any).id) === id && isMarkedCorrect(x)) correctInSection = true;
              }
              // forbidden_links entries are {a, b} pairs referenced as "a-b".
              if (x && typeof x === "object" && "a" in x && "b" in x)
                sectionIds.add(`${(x as any).a}-${(x as any).b}`);
            };
            collectIds(val);
          }
          scan(val);
        }
      }
    };
    scan(payload);
    // e.g. palette:s_save where s_save is a required step in
    // config.required_order: the item carries no correct:true flag.
    if (correctInSection || correctIds.has(id) || correctOptions.has(id))
      return { problem: `trigger_ref ${ref} is the correct answer` };
    if (sectionSeen && sectionIds.has(id)) return { ref };
    return { problem: `trigger_ref ${ref} is not listed in this activity's ${kind} section` };
  }
  if (!wrongOptions.size && !wrongActions.size)
    return { problem: `trigger_ref ${ref} cannot be verified: activity has no wrong options or actions` };
  return { problem: `trigger_ref ${ref} is not a wrong option or action of this activity` };
}
