/**
 * Canonical misconception trigger_ref format, as used by the seed data:
 * `option:<optionId>` for a wrong multiple-choice option and
 * `action:<actionId>` for a wrong simulation action. Bare ids are accepted
 * on input and normalised to the prefixed form.
 */
import {
  ANSWER_REFERENCE_KEYS,
  compactKey,
  embeddedAnswerId,
  isAnswerFlagName,
  isAnswerKeyName,
  isFaultReferenceName,
  isItemJudgement,
  isNegativeJudgement,
  isSafePayloadStructure,
  itemIds,
  namedItems,
} from "./activityPayload";

// These are semantic value sets, not a second answer-name matcher.
const REFERENCE_KEYS = new Set(ANSWER_REFERENCE_KEYS.map(compactKey));
const TRUE_VALUES = new Set(["true", "correct", "1", "yes", "on", "hidden", "y", "t"]);
// String values that switch a flag on or off; any other id-like string names an item.
const FLAG_WORDS = new Set(["true", "false", "yes", "no", "on", "off", "correct", "hidden", "wrong", "incorrect", "none", "null"]);
const MAX_PAYLOAD_DEPTH = 32;
const NO_IDS: ReadonlySet<string> = new Set();
// Explanatory prose mentions words like "a"; it names ids only when the whole value is an id list.
const PROSE_KEY = /rationale|explanation|feedback|^(?:briefs?|successcriteria)(?:en|ar)?$/;
const ID_LIST = /^\s*[\w-]+(?:\s*[,;|>]\s*[\w-]+)*\s*$/;
// "f1 f2" and "f1/f2" are orders too; prose ("SATA port") is not.
const ID_SEQUENCE = /^\s*(?:[A-Za-z]{0,3}\d\w*|[A-Za-z])(?:[\s/+&]+(?:[A-Za-z]{0,3}\d\w*|[A-Za-z]))*\s*$/;
// Members of these sections are questions, not answer choices.
const QUESTION_SECTIONS = new Set(["check_questions", "follow_up_questions"]);

/** String(value), or undefined when the value cannot be converted. */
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

function isTruthyAnswerFlag(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "number") return value === 1;
  return typeof value === "string" && TRUE_VALUES.has(value.trim().toLowerCase());
}

/** True when an item is marked right/hidden, however the flag is spelled. */
function isMarkedCorrect(item: object): boolean {
  return Object.entries(item).some(([key, value]) => {
    // incorrect:false / wrong:false mark the right item.
    if (value === false && /^(?:is)?(?:incorrect|wrong|notcorrect|notright)$/.test(compactKey(key))) return true;
    // A boolean verdict on the item ("safe_component": true, "wrong_part": false) marks it too.
    if (typeof value === "boolean" && isItemJudgement(key, value, item, NO_IDS) && value !== isNegativeJudgement(key)) return true;
    if (!isAnswerKeyName(key)) return false;
    // Boolean/numeric markers are unambiguous even inside an answer container;
    // truthy strings are accepted only for explicit flag names (e.g. hidden="yes").
    if (value === true || value === 1) return true;
    return isAnswerFlagName(key) && isTruthyAnswerFlag(value);
  });
}

/** Decode JSON-encoded fragments; normaliseTriggerRef first enforces the depth bound. */
function decodeJsonStrings(value: unknown, depth = 0): unknown {
  if (depth > MAX_PAYLOAD_DEPTH) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[") && !trimmed.startsWith('"')) return value;
    try {
      return decodeJsonStrings(JSON.parse(trimmed), depth + 1);
    } catch {
      return value;
    }
  }
  if (Array.isArray(value)) return value.map((item) => decodeJsonStrings(item, depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decodeJsonStrings(item, depth + 1)]));
  return value;
}

/** Iterative object walker. Returns false rather than walking past the payload limit. */
function walkObjects(value: unknown, visit: (item: Record<string, unknown>) => void): boolean {
  const stack: { value: unknown; depth: number; exit?: boolean }[] = [{ value, depth: 0 }];
  const active = new WeakSet<object>();
  while (stack.length) {
    const current = stack.pop()!;
    const item = current.value;
    if (current.exit) {
      active.delete(item as object);
      continue;
    }
    if (current.depth > MAX_PAYLOAD_DEPTH) return false;
    if (Array.isArray(item) || (item && typeof item === "object")) {
      if (active.has(item as object)) return false;
      active.add(item as object);
      stack.push({ value: item, depth: current.depth, exit: true });
      const children = Array.isArray(item) ? item : Object.values(item as Record<string, unknown>);
      if (!Array.isArray(item)) visit(item as Record<string, unknown>);
      for (const child of children) stack.push({ value: child, depth: current.depth + 1 });
    }
  }
  return true;
}

/** Ids of every item, at any depth, that is marked correct or hidden. */
function markedIds(payload: unknown): Set<string> {
  const ids = new Set<string>();
  if (!walkObjects(payload, (item) => {
    if ("id" in item && isMarkedCorrect(item)) addId(ids, item.id);
  })) ids.clear();
  return ids;
}

export function payloadTriggerIds(payload: unknown): { wrongOptions: Set<string>; correctOptions: Set<string>; wrongActions: Set<string> } {
  const p = (payload ?? {}) as Record<string, unknown>;
  const wrongOptions = new Set<string>();
  const correctOptions = new Set<string>();
  const wrongActions = new Set<string>();
  const options = Array.isArray(p.options) ? p.options : [];
  for (const option of options) {
    if (option && typeof option === "object" && "id" in option) {
      addId(isMarkedCorrect(option) ? correctOptions : wrongOptions, (option as { id: unknown }).id);
    }
  }
  if (!walkObjects(p, (item) => {
    for (const key of ["wrong_actions", "misconception_actions"]) {
      const list = item[key];
      if (Array.isArray(list)) {
        for (const action of list) {
          const id = action && typeof action === "object" ? (action as { id?: unknown }).id ?? action : action;
          addId(wrongActions, id);
        }
      }
    }
  })) {
    wrongOptions.clear();
    correctOptions.clear();
    wrongActions.clear();
  }
  return { wrongOptions, correctOptions, wrongActions };
}

/**
 * A string answer can be one id or a comma/space-separated order. Keep the whole
 * value and its simple id tokens so e.g. expected_order="b,a,c" blocks each id.
 */
function collectAnswerIds(value: unknown, ids: Set<string>): void {
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  while (stack.length) {
    const current = stack.pop()!;
    if (current.depth > MAX_PAYLOAD_DEPTH) return;
    const item = current.value;
    if (typeof item === "string") {
      addId(ids, item);
      for (const token of item.match(/[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*/g) ?? []) addId(ids, token);
    } else if (typeof item === "number") {
      addId(ids, item);
    } else if (Array.isArray(item)) {
      for (const child of item) stack.push({ value: child, depth: current.depth + 1 });
    } else if (item && typeof item === "object") {
      for (const [key, child] of Object.entries(item as Record<string, unknown>)) {
        ids.add(key);
        stack.push({ value: child, depth: current.depth + 1 });
      }
    }
  }
}

function collectAnswerReferences(value: unknown, ids: Set<string>): void {
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  while (stack.length) {
    const current = stack.pop()!;
    if (current.depth > MAX_PAYLOAD_DEPTH) return;
    const item = current.value;
    if (typeof item === "string" || typeof item === "number") {
      addId(ids, item);
    } else if (Array.isArray(item)) {
      for (const child of item) stack.push({ value: child, depth: current.depth + 1 });
    } else if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      if ("id" in record) addId(ids, record.id);
      else for (const child of Object.values(record)) stack.push({ value: child, depth: current.depth + 1 });
    }
  }
}

/** correct:"b", hidden:["f1"] or safe:{f1:true} name items instead of flagging their holder. */
function collectFlagIds(value: unknown, onItem: boolean, ids: Set<string>): void {
  const isSwitch = (v: unknown) => onItem && (v === 0 || v === 1 || v === "0" || v === "1");
  if (isSwitch(value)) return;
  if (typeof value === "string") {
    if (!FLAG_WORDS.has(value.trim().toLowerCase()) && (ID_LIST.test(value) || ID_SEQUENCE.test(value))) collectAnswerIds(value, ids);
  } else if (typeof value === "number") {
    addId(ids, value);
  } else if (Array.isArray(value)) {
    collectAnswerReferences(value, ids);
  } else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if ("id" in record) addId(ids, record.id);
    else for (const [key, on] of Object.entries(record)) {
      if (on === false || on === 0 || on === null) continue;
      ids.add(key);
      if (typeof on === "object" || (typeof on === "string" && !FLAG_WORDS.has(on.trim().toLowerCase()) && ID_LIST.test(on)))
        collectAnswerReferences(on, ids);
    }
  }
}

function collectRequiredLinks(value: unknown, ids: Set<string>): void {
  for (const link of Array.isArray(value) ? value : []) {
    const id = (link as { id?: unknown } | null)?.id;
    if (id !== undefined) addId(ids, id);
  }
}

/**
 * Answer IDs are discovered with the same isAnswerKeyName() rule used by student
 * hiding. Flag values and required-link endpoints retain their specialised semantics.
 */
function correctAnswerIds(payload: unknown): Set<string> {
  const ids = new Set<string>();
  const known = itemIds(payload);
  const safe = walkObjects(payload, (item) => {
    for (const [key, value] of Object.entries(item)) {
      const compact = compactKey(key);
      const embeddedId = embeddedAnswerId(key);
      if (embeddedId !== undefined) ids.add(embeddedId);
      const prose = PROSE_KEY.test(compact) && typeof value === "string" && !ID_LIST.test(value);
      // A number on "safe" or "pass" is a switch or a threshold, not an item id.
      const threshold = /^(?:is|flag|isflag)?(?:safe|valid|pass|passing|true)(?:flag)?$/.test(compact)
        && (typeof value === "number" || typeof value === "string") && /^\d+(\.\d+)?$/.test(String(value));
      if (isAnswerKeyName(key) && !isAnswerFlagName(key) && compact !== "requiredlinks" && !prose && !threshold) collectAnswerIds(value, ids);
      if (REFERENCE_KEYS.has(compact) || isFaultReferenceName(key)) collectAnswerReferences(value, ids);
      if (isAnswerKeyName(key) && isAnswerFlagName(key) && !threshold) collectFlagIds(value, "id" in item, ids);
      // Explicit rationale id lists name the right justification.
      const isId = (v: unknown) => typeof v === "string" && ID_LIST.test(v);
      const idList = isId(value) || (Array.isArray(value) && value.every(isId));
      if (/^rationales?(?:option|choice)?ids?$/.test(compact) || (compact === "rationales" && idList)) collectAnswerIds(value, ids);
      if (compact === "requiredlinks") collectRequiredLinks(value, ids);
      // Whatever the noun, a judging key that names items ("safe_components") names the right ones.
      if (!isNegativeJudgement(key) && isItemJudgement(key, value, item, known))
        for (const id of namedItems(value, known)) ids.add(id);
    }
  });
  if (!safe) ids.clear();
  return ids;
}

function collectSectionIds(value: unknown, wantedId: string, ids: Set<string>): boolean {
  let correct = false;
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  while (stack.length) {
    const current = stack.pop()!;
    if (current.depth > MAX_PAYLOAD_DEPTH) return false;
    const item = current.value;
    if (Array.isArray(item)) {
      for (const child of item) stack.push({ value: child, depth: current.depth + 1 });
    } else if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      if ("id" in record) {
        addId(ids, record.id);
        if (asText(record.id) === wantedId && isMarkedCorrect(record)) correct = true;
      }
      // forbidden_links entries are {a, b} pairs referenced as "a-b".
      if ("a" in record && "b" in record) {
        const a = asText(record.a);
        const b = asText(record.b);
        if (a !== undefined && b !== undefined) ids.add(`${a}-${b}`);
      }
      for (const child of Object.values(record)) stack.push({ value: child, depth: current.depth + 1 });
    }
  }
  return correct;
}

/** True when the section lists a question (it has its own options) under this id. */
function hasSubQuestion(section: unknown, id: string): boolean {
  return Array.isArray(section) && section.some((entry) => {
    const question = entry as { id?: unknown; options?: unknown } | null;
    return question !== null && typeof question === "object" && "id" in question
      && Array.isArray(question.options) && asText(question.id) === id;
  });
}

/** Returns the canonical prefixed ref, or a problem message. */
export function normaliseTriggerRef(ref: string, payload: unknown): { ref?: string; problem?: string } {
  if (!isSafePayloadStructure(payload)) {
    return { problem: `trigger_ref ${ref} cannot be verified: payload is malformed or nested too deeply` };
  }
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
    if (correctOptions.has(id) || correctIds.has(id) || markedIds(decodedPayload).has(id))
      return { problem: `trigger_ref ${ref} is the correct answer` };
    if (wrongActions.has(id)) return { ref: `action:${id}` };
    return { problem: `trigger_ref ${ref} is not a wrong action of this activity` };
  }
  // Seed data also references known payload sections. Only these section names are accepted.
  const KNOWN_SECTIONS = new Set([
    "hypotheses", "verify", "check_questions", "fixes", "palette",
    "forbidden_links", "actions", "statements", "follow_up_questions",
  ]);
  if (kind && KNOWN_SECTIONS.has(kind)) {
    const sectionIds = new Set<string>();
    let sectionSeen = false;
    let correctInSection = false;
    let subQuestion = false;
    const safe = walkObjects(decodedPayload, (item) => {
      if (!Object.prototype.hasOwnProperty.call(item, kind)) return;
      sectionSeen = true;
      const foundCorrect = collectSectionIds(item[kind], id, sectionIds);
      if (foundCorrect) correctInSection = true;
      if (QUESTION_SECTIONS.has(kind) && hasSubQuestion(item[kind], id)) subQuestion = true;
    });
    if (!safe) return { problem: `trigger_ref ${ref} cannot be verified: payload is nested too deeply` };
    // The sub-question's own answer, or a scoring weight keyed by its id, does not make it an answer.
    if (subQuestion) return { ref };
    if (correctInSection || correctIds.has(id) || correctOptions.has(id))
      return { problem: `trigger_ref ${ref} is the correct answer` };
    if (sectionSeen && sectionIds.has(id)) return { ref };
    return { problem: `trigger_ref ${ref} is not listed in this activity's ${kind} section` };
  }
  if (!wrongOptions.size && !wrongActions.size)
    return { problem: `trigger_ref ${ref} cannot be verified: activity has no wrong options or actions` };
  return { problem: `trigger_ref ${ref} is not a wrong option or action of this activity` };
}
