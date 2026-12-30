/**
 * Canonical misconception trigger_ref format, as used by the seed data:
 * `option:<optionId>` for a wrong multiple-choice option and
 * `action:<actionId>` for a wrong simulation action. Bare ids are accepted
 * on input and normalised to the prefixed form.
 */
import { ANSWER_FLAG_KEYS, ANSWER_REFERENCE_KEYS, compactKey, isAnswerKeyName } from "./activityPayload";

// Positive correctness markers only. Negative `wrong` markers are hidden from
// students, but must never be interpreted as marking an item as correct.
const CORRECT_FLAG_KEYS = new Set(ANSWER_FLAG_KEYS.map(compactKey));
const REFERENCE_KEYS = new Set(ANSWER_REFERENCE_KEYS.map(compactKey));
const TRUE_VALUES = new Set(["true", "correct", "1"]);

/**
 * String(value), or undefined when the value cannot be converted. payload_json is free-form, and
 * JSON such as {"toString": 1} makes String() throw a TypeError, which surfaced as a 500.
 */
function asText(value: unknown): string | undefined {
  try {
    return String(value);
  } catch {
    return undefined;
  }
}

function addId(ids: Set<string>, value: unknown): void {
  const id = asText(value);
  if (id !== undefined) ids.add(id);
}

/** True when an item is marked as the right one, however the flag is spelled. */
function isMarkedCorrect(item: object): boolean {
  return Object.entries(item).some(
    ([k, v]) => (CORRECT_FLAG_KEYS.has(compactKey(k)) || isAnswerKeyName(k)) && (v === true || v === 1 || TRUE_VALUES.has(asText(v)?.toLowerCase() ?? "")),
  );
}

/** Decode JSON-encoded payload fragments before searching for answer references and flags. */
function decodeJsonStrings(value: unknown, depth = 0): unknown {
  if (depth > 32) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[") && !trimmed.startsWith('"')) return value;
    try {
      return decodeJsonStrings(JSON.parse(trimmed), depth + 1);
    } catch {
      return value;
    }
  }
  if (Array.isArray(value)) return value.map((v) => decodeJsonStrings(v, depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decodeJsonStrings(v, depth + 1)]));
  return value;
}

/** Ids of every item, at any depth, that is marked correct or safe. */
function markedIds(payload: unknown): Set<string> {
  const ids = new Set<string>();
  const scan = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(scan);
    if (v && typeof v === "object") {
      if ("id" in v && isMarkedCorrect(v)) addId(ids, (v as { id: unknown }).id);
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
      addId(isMarkedCorrect(o) ? correctOptions : wrongOptions, (o as any).id);
    }
  }
  const collect = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(collect);
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      for (const k of ["wrong_actions", "misconception_actions"]) {
        const list = o[k];
        if (Array.isArray(list))
          for (const a of list) addId(wrongActions, typeof a === "object" && a ? (a as any).id ?? a : a);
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
      if (id !== undefined) addId(ids, id);
    }
  };
  // hidden_fault / planted_problems name the right items: take strings and ids only, so
  // descriptive fields beside an id are not mistaken for answers.
  const collectRefs = (v: unknown) => {
    if (typeof v === "string" || typeof v === "number") return void ids.add(String(v));
    if (Array.isArray(v)) return v.forEach(collectRefs);
    if (v && typeof v === "object") {
      if ("id" in v) return addId(ids, (v as { id: unknown }).id);
      Object.values(v).forEach(collectRefs);
    }
  };
  const scan = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(scan);
    if (v && typeof v === "object")
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        const compact = compactKey(k);
        if (ANSWER_SECTIONS.has(compact) || (isAnswerKeyName(k) && !CORRECT_FLAG_KEYS.has(compact))) collect(val);
        if (REFERENCE_KEYS.has(compactKey(k))) collectRefs(val);
        if (compactKey(k) === "requiredlinks") collectLinks(val);
        scan(val);
      }
  };
  scan(payload);
  return ids;
}

/** Returns the canonical prefixed ref, or a problem message. */
export function normaliseTriggerRef(ref: string, payload: unknown): { ref?: string; problem?: string } {
  const decodedPayload = decodeJsonStrings(payload);
  const { wrongOptions, correctOptions, wrongActions } = payloadTriggerIds(decodedPayload);
  const correctIds = correctAnswerIds(decodedPayload);
  const m = /^([a-z_]+):(.+)$/.exec(ref);
  const kind = m?.[1];
  const id = m ? m[2] : ref;
  // Seed remediation activities carry a bare `targets` ref: the payload's
  // targets_misconception names the misconception the whole activity targets.
  const targetsCode = (decodedPayload as any)?.targets_misconception;
  if (ref === "targets" || kind === "targets") {
    if (typeof targetsCode === "string" && targetsCode && (ref === "targets" || id === targetsCode))
      return { ref: "targets" };
    if (ref === "targets" && Array.isArray((decodedPayload as any)?.targets)) return { ref: "targets" };
    return { problem: `trigger_ref ${ref} does not match this activity's targets_misconception` };
  }
  if (kind === "option" || (!kind && (wrongOptions.has(id) || correctOptions.has(id)))) {
    if (correctOptions.has(id) || correctIds.has(id)) return { problem: `trigger_ref ${ref} is the correct answer` };
    if (wrongOptions.has(id)) return { ref: `option:${id}` };
    return { problem: `trigger_ref ${ref} is not a wrong option of this activity` };
  }
  if (kind === "action" || (!kind && wrongActions.has(id))) {
    // A correct option/step listed as a wrong action is still the answer.
    if (correctOptions.has(id) || correctIds.has(id) || markedIds(decodedPayload).has(id)) return { problem: `trigger_ref ${ref} is the correct answer` };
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
                addId(sectionIds, (x as any).id);
                if (asText((x as any).id) === id && isMarkedCorrect(x)) correctInSection = true;
              }
              // forbidden_links entries are {a, b} pairs referenced as "a-b".
              if (x && typeof x === "object" && "a" in x && "b" in x) {
                const a = asText((x as any).a);
                const b = asText((x as any).b);
                if (a !== undefined && b !== undefined) sectionIds.add(`${a}-${b}`);
              }
            };
            collectIds(val);
          }
          scan(val);
        }
      }
    };
    scan(decodedPayload);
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
