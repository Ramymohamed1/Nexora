/**
 * payload_json without the answer key (StudentActivity: "The answer key is NEVER included").
 * Grading happens on the server, so the app gets only what it needs to show the question
 * or run the activity.
 */
import { createHash } from "node:crypto";

// Removed from the top level of the payload.
const TOP_LEVEL_HIDDEN = new Set([
  "explanation_ar", "explanation_en",           // shown only after the answer is graded
  "targets_misconception",
  "success_criteria", "success_criteria_ar", "success_criteria_en",
  "wrong_actions", "misconception_actions",
  "scoring", "feedback", "evidence",
  "answer_images",
  "source", "references", "status",             // internal: sources and review status
]);

// Removed at any depth (options, simulation config, ...).
/**
 * Keys that mark an item as the right one. Shared with the misconception trigger validator
 * (triggerRef.ts), so what is hidden from students is also refused as a trigger.
 */
export const ANSWER_FLAG_KEYS = [
  "correct", "is_correct", "safe", "is_safe", "is_true", "is_valid", "correctness",
  "right", "is_right", "valid", "pass", "passing", "is_pass", "is_passing",
  "is_answer", "true_answer", "hidden", "is_hidden", "hidden_flag", "is_hidden_flag",
  "answer_flag", "is_answer_flag", "correct_flag", "is_correct_flag",
  "points_to_fault", "hidden_fault", "planted_problems",
] as const;
/** Keys whose value names the right item(s) by id. */
export const ANSWER_REFERENCE_KEYS = ["hidden_fault", "planted_problems"] as const;

// Negative answer markers are hidden from students but do not mark an item as correct.
const WRONG_FLAG_KEYS = ["wrong", "is_wrong"] as const;

const HIDDEN_ANYWHERE = new Set([
  ...ANSWER_FLAG_KEYS, ...WRONG_FLAG_KEYS, "misconception",
  "answer", "also_accept", "answer_total_egp",
  "correct_answer", "correct_option_id", "correctOptionId", "answerKey",
  "solution", "expected_answer", "grading", "correct_order", "scoring", "rubric", "rubrics",
  "required_order", "flexible_pairs", "goal_checks",
  "required_links", "forbidden_links", "interchangeable_links",
  "excluded", "check", "boot_order_first",
]);

const ANSWER_CONTAINER_KEYS = [
  "answer", "answers", "answerkey", "answerkeys", "answerid", "answerids",
  "modelanswer", "modelanswers", "correctanswer", "correctanswers",
  "correctoption", "correctoptions", "correctoptionid", "correctoptionids",
  "correctchoice", "correctchoices", "correctfix", "correctfixes",
  "correctid", "correctids", "correctname", "correctnames",
  "rightanswer", "rightanswers", "rightoption", "rightoptions",
  "rightchoice", "rightchoices", "rightfix", "rightfixes", "rightid", "rightids",
  "rightname", "rightnames", "solution", "solutions", "expected", "expectedanswer",
  "expectedanswers", "expectedorder", "expectedoption", "expectedoptions",
  "expectedfix", "expectedfixes", "grading", "gradingrubric", "rubric", "rubrics",
  "rubriccriteria", "brief", "briefs", "correctorder", "requiredorder", "alsoaccept",
  "goalchecks", "flexiblepairs", "requiredlinks", "bootorderfirst", "scoring",
  "successcriteria", "rationale", "key",
] as const;

/**
 * Canonical corpus for answer-bearing names. Both student serialization and trigger
 * validation call isAnswerKeyName(); do not add a second answer-name matcher elsewhere.
 * Illustration briefs are intentionally included: the seeded drag-and-label briefs
 * enumerate targets in answer order (see the existing illustration-brief regression test).
 */
export const ANSWER_NAME_CORPUS = [...ANSWER_FLAG_KEYS, ...ANSWER_CONTAINER_KEYS] as const;
const ANSWER_NAME_COMPACT = new Set<string>(ANSWER_NAME_CORPUS.map((name) => name.replace(/[^a-z0-9]/g, "")));
const ANSWER_FLAG_COMPACT = new Set<string>(ANSWER_FLAG_KEYS.map((name) => name.replace(/[^a-z0-9]/g, "")));
const flagNameAliases = (names: Iterable<string>): string[] => [...names].flatMap((name) => [
  `is${name}`, `flag${name}`, `isflag${name}`, `${name}flag`, `is${name}flag`, `flag${name}flag`, `isflag${name}flag`,
]);
const ANSWER_NAME_ALIASES = new Set(flagNameAliases(ANSWER_NAME_COMPACT));
const ANSWER_MARKERS = [...new Set([...ANSWER_NAME_COMPACT, ...ANSWER_NAME_ALIASES])].sort((a, b) => b.length - a.length);
const ANSWER_FLAG_MARKERS = [...new Set([...ANSWER_FLAG_COMPACT, ...flagNameAliases(ANSWER_FLAG_COMPACT)])].sort((a, b) => b.length - a.length);
const NEGATIVE_ANSWER_PREFIXES = ["notcorrect", "isnotcorrect", "notright", "isnotright", "nothidden", "isnothidden"];
const NON_REFERENCE_ANSWER_NAMES = new Set(["answerimage", "answerimages", "answertotalegp"]);

// Inverse markers give the answer away by elimination: hidden from students, never "correct".
const NOUN = "(?:opt|option|choice|fix|item|answer|id|action|step|hypothesis|hypothese|statement|label|check|justification)";
const NEGATIVE_MARKER = new RegExp(
  `^(?:(?:is|flag|isflag)?(?:incorrect|wrong|notcorrect|isnotcorrect|notright|isnotright)s?(?:${NOUN}(?:e?s)?)?(?:ids?)?(?:flag)?\\d*`
  + `|${NOUN}(?:e?s)?(?:is)?(?:incorrect|wrong)|isfalse|false(?!label)${NOUN}(?:e?s)?(?:ids?)?|(?:is)?distractors?(?:${NOUN}(?:e?s)?)?(?:ids?)?)$`);
// Separator-less compounds ("correctindex", "hardwaresolution") carry the stems the token rule
// matches. Only whole ordinary words are exempt, never part of a longer word.
const ANSWER_STEM = /correct|answer|solution|expected|rubric|grading/;
const ORDINARY_WORD = /^(?:(?:screen|display|image|video|dns|name|native)?resolutions?|(?:auto|error|spell)correct(?:ions?)?|correct(?:ions?|iveactions?|ive|ing)|incorrect|unexpected|upgrading|downgrading|degrading)$/;
// The flag words joined to the thing they pick ("safe_actions", "trueOptions", "rightstep").
const ANSWER_COMPOUND = /^(?:is)?(?:(?:right|accepted|best)(?:order|option|choice|fix|action|step|item|statement|id|index|value|sequence|pair|match|matche|response)|(?:safe|true|valid|passing)(?:order|option|choice|fix|action|step|item|statement))(?:s|es)?(?:ids?)?$/;
const ALIAS_FLAGS = new Set(["accepted", "acceptedids", "isaccepted", "isbest", "isoptimal", "isplanted", "isfaulty"]);

/** Spelling-insensitive key; Unicode format/separator characters are removed as well. */
export const compactKey = (k: string): string => k.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g, "");

// A key that judges ("safe_components", "wrong_causes") and names this activity's own items is an
// answer key whatever noun it uses. "safe_mode": true and message text are not.
const JUDGEMENT = /correct|answer|solution|expected|rubric|grading|right|safe|true|false|valid|best|accepted|optimal|winn|hidden|planted|(?<!de)fault|culprit|rootcause|wrong|distract|rationale|justif/;
const GRADE_KEY = /^(?:max)?(?:scores?|points?|pts|marks?|grades?|weights?|weighting|credit|fraction|penalty|penalties)(?:value|awarded|delta|if[a-z]*)?$/;

export const isNegativeJudgement = (name: string): boolean =>
  /wrong|incorrect|distract|false|unsafe|invalid|^(?:is|has)?(?:not|non|no)(?:correct|right|safe|true|valid|best|accepted|optimal|winn|hidden|planted|fault)/.test(compactKey(name));

/** Every item id in a depth-checked payload, JSON-encoded parts included. */
export function itemIds(payload: unknown): Set<string> {
  const ids = new Set<string>();
  const stack: unknown[] = [payload];
  while (stack.length) {
    const item = stack.pop();
    if (typeof item === "string") {
      if (!/^\s*[[{"]/.test(item)) continue;
      try {
        stack.push(JSON.parse(item.trim()));
      } catch {
        // not JSON: there are no ids to read
      }
    } else if (item && typeof item === "object") {
      for (const [key, child] of Object.entries(item)) {
        if (key === "id" && (typeof child === "string" || typeof child === "number")) ids.add(String(child));
        stack.push(child);
      }
    }
  }
  return ids;
}

/**
 * The item ids a value consists of, however wrapped ("a b", ["a"], [{id: "a"}], {ids: ["a"]},
 * {a: 1}, JSON text); empty when anything else is in it.
 */
export function namedItems(value: unknown, ids: ReadonlySet<string>, depth = 0): string[] {
  if (depth > MAX_PAYLOAD_DEPTH) return [];
  // A bare number is a setting; inside a list or an id reference it can name an item.
  const inner = (v: unknown): string[] =>
    typeof v === "number" ? (ids.has(String(v)) ? [String(v)] : []) : namedItems(v, ids, depth + 1);
  const all = (lists: string[][]): string[] => (lists.every((list) => list.length > 0) ? lists.flat() : []);
  if (typeof value === "string") {
    if (/^\s*[[{"]/.test(value)) {
      try {
        return namedItems(JSON.parse(value.trim()), ids, depth + 1);
      } catch {
        // not JSON: read it as words
      }
    }
    const words = value.split(/[\s,;|>\/+&()\[\].]+/).filter((word) => word && word !== "and" && word !== "or");
    return words.every((word) => ids.has(word)) ? words : [];
  }
  if (Array.isArray(value)) return all(value.map(inner));
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    const isSwitch = (on: unknown) => typeof on !== "object" && /^(?:true|false|yes|no|0|1)$/i.test(String(on));
    if (entries.every(([key, on]) => ids.has(key) && isSwitch(on)))
      return entries.filter(([, on]) => /^(?:true|yes|1)$/i.test(String(on))).map(([key]) => key);
    const found = all(entries.map(([key, v]) => (key !== "id" && typeof v === "number" ? [] : inner(v))));
    // In {id: "a", note: "b"} the id is the reference; the other fields only describe it.
    return found.length && "id" in value ? inner((value as { id: unknown }).id) : found;
  }
  return [];
}

// Booleans whose names only look like verdicts ("justify", "validation_required", "safety_critical").
const NOT_A_VERDICT = /justify|justified|validat|safety|copyright|bright|upright/;

/** A boolean verdict on an item, or a judging key whose value names items. */
export function isItemJudgement(key: string, value: unknown, holder: object, ids: ReadonlySet<string>): boolean {
  if (!JUDGEMENT.test(compactKey(key))) return false;
  if (typeof value === "boolean") return "id" in holder && !NOT_A_VERDICT.test(compactKey(key));
  return namedItems(value, ids).length > 0;
}

const HIDDEN_TOKENS = new Set([
  "explanation", "explanations", "feedback", "misconception", "misconceptions",
  "rationale", "rationales",
]);
const HIDDEN_COMPACT = new Set([
  ...HIDDEN_ANYWHERE,
  "success_criteria", "success_criteria_ar", "success_criteria_en",
  "wrong_actions", "is_safe", "key", "gradingrubric", "rubriccriteria",
].map(compactKey));
const TOP_LEVEL_COMPACT = new Set([...TOP_LEVEL_HIDDEN].map(compactKey));

const normalizedName = (name: string): string => name.normalize("NFKC").replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "");

/** Every spelling built on a planted or hidden fault ("hidden_fault_component", "planted_error"). */
export const isFaultReferenceName = (name: string): boolean =>
  /^(?:is)?(?:hidden|planted)(?:(?:fault|problem|error|issue|defect)|(?:component|part)s?(?:ids?)?$)/.test(compactKey(name));

/** Return a digit-bearing adjacent identifier encoded next to a known answer marker. */
function embeddedIdForMarkers(name: string, markers: readonly string[]): string | undefined {
  const normalized = normalizedName(name);
  const compact = compactKey(normalized);
  const positions: number[] = [];
  for (let index = 0; index < normalized.length; index++) {
    if (/[a-z0-9]/i.test(normalized[index])) positions.push(index);
  }
  const hasBoundaryBefore = (offset: number): boolean => {
    if (offset === 0) return true;
    const previousPosition = positions[offset - 1];
    const currentPosition = positions[offset];
    const previous = normalized[previousPosition];
    const current = normalized[currentPosition];
    return currentPosition > previousPosition + 1 || (/[a-z]/.test(previous) && /[A-Z]/.test(current)) || /\d/.test(previous);
  };
  const hasBoundaryAfter = (offset: number): boolean => {
    if (offset >= positions.length) return true;
    const previousPosition = positions[offset - 1];
    const currentPosition = positions[offset];
    const previous = normalized[previousPosition];
    const current = normalized[currentPosition];
    return currentPosition > previousPosition + 1 || (/[a-z]/.test(previous) && /[A-Z]/.test(current)) || /\d/.test(current);
  };
  const adjacentToken = (start: number, direction: -1 | 1): string => {
    let cursor = start;
    while (cursor >= 0 && cursor < normalized.length && !/[a-z0-9]/i.test(normalized[cursor])) cursor += direction;
    const end = cursor;
    while (cursor >= 0 && cursor < normalized.length && /[a-z0-9]/i.test(normalized[cursor])) cursor += direction;
    const token = direction === 1 ? normalized.slice(end, cursor) : normalized.slice(cursor + 1, end + 1);
    return token.replace(/[^a-z0-9]/gi, "");
  };

  for (const marker of markers) {
    let offset = compact.indexOf(marker);
    while (offset !== -1) {
      if (hasBoundaryBefore(offset)) {
        const markerEnd = positions[offset + marker.length - 1] + 1;
        const after = offset + marker.length;
        const suffix = compact.slice(after);
        if (suffix && hasBoundaryAfter(after) ) {
          const id = adjacentToken(markerEnd, 1);
          if (id && /\d/.test(id)) return id;
        }
        // Also recognise compact marker+identifier spellings such as answerkeysopt1.
        if (suffix && /\d/.test(suffix)) return suffix;
        if (offset > 0) {
          const id = adjacentToken(positions[offset] - 1, -1);
          if (id && /\d/.test(id)) return id;
        }
      }
      offset = compact.indexOf(marker, offset + 1);
    }
  }
  return undefined;
}

/** Whether this name is one of the correctness/hidden flag forms (optionally carrying an id). */
export function isAnswerFlagName(name: string): boolean {
  const compact = compactKey(name);
  if (NEGATIVE_ANSWER_PREFIXES.some((prefix) => compact === prefix || compact.startsWith(`${prefix}opt`) || compact.startsWith(`${prefix}item`))) return false;
  if (ALIAS_FLAGS.has(compact) || isFaultReferenceName(name)) return true;
  return ANSWER_FLAG_COMPACT.has(compact) || embeddedIdForMarkers(name, ANSWER_FLAG_MARKERS) !== undefined;
}

/** Extract an embedded item id from an answer/hidden flag name, in either order. */
export function embeddedAnswerId(name: string): string | undefined {
  if (isNonReferenceAnswerName(compactKey(name))) return undefined;
  return embeddedIdForMarkers(name, ANSWER_MARKERS);
}

function isNonReferenceAnswerName(compact: string): boolean {
  for (const name of NON_REFERENCE_ANSWER_NAMES) {
    if (compact === name || (compact.startsWith(name) && /\d/.test(compact.slice(name.length)))) return true;
  }
  return false;
}

/** Shared answer-name predicate used by both publicPayload() and triggerRef.ts. */
export function isAnswerKeyName(name: string): boolean {
  const compact = compactKey(name);
  if (NEGATIVE_ANSWER_PREFIXES.some((prefix) => compact === prefix || compact.startsWith(`${prefix}opt`) || compact.startsWith(`${prefix}item`))) return false;
  if (isNonReferenceAnswerName(compact)) return false;
  if (ALIAS_FLAGS.has(compact) || isFaultReferenceName(name) || ANSWER_COMPOUND.test(compact)) return true;
  const tokens = normalizedName(name)
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (!NEGATIVE_MARKER.test(compact) && ANSWER_STEM.test(tokens.filter((token) => !ORDINARY_WORD.test(token)).join(""))) return true;
  if (ANSWER_NAME_COMPACT.has(compact) || ANSWER_NAME_ALIASES.has(compact) || embeddedAnswerId(name) !== undefined) return true;
  return tokens.some((token) => ["answer", "answers", "correct", "right", "solution", "solutions", "expected", "grading", "rubric", "rubrics", "brief", "briefs"].includes(token));
}

// Separator-less spellings (rationaleids, correctfeedback) have no token boundary.
const EXPLAINER_STEM = /rationale|explanation|feedback|misconception/;

function isHiddenKey(k: string): boolean {
  const compact = compactKey(k);
  if (isAnswerKeyName(k) || HIDDEN_COMPACT.has(compact) || EXPLAINER_STEM.test(compact)) return true;
  if (NEGATIVE_MARKER.test(compact) || /^answerimages?\d*$/.test(compact)) return true;
  const tokens = normalizedName(k)
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  return tokens.some((token) => HIDDEN_TOKENS.has(token));
}

const MAX_PAYLOAD_DEPTH = 32;
// Key matching is super-linear in the key length; no real key comes near this.
const MAX_KEY_LENGTH = 128;

/**
 * An unparseable string is broken JSON (fail closed) only when it has JSON structure.
 * Prose that merely opens with a bracket ("[F2] opens Setup") is ordinary text.
 */
function looksLikeBrokenJson(trimmed: string): boolean {
  const body = trimmed.replace(/^(?:"\s*)+/, "");
  if (!body.startsWith("{") && !body.startsWith("[")) return false;
  if (/^(?:\{\s*["'\\]|\[\s*(?:["'{\\]|\[\s*["'{\[\]\d]))/.test(body)) return true;
  // A fragment that names a hidden key still fails closed, e.g. {answer: 'b'}.
  const keys = body.startsWith("{")
    ? /(?<![\w-])([\w-]+)\\*["']?\s*[:=]/g
    : /["']([A-Za-z_][\w-]*)\\*["']\s*:/g;
  return [...body.matchAll(keys)].some((match) => match[1].length > MAX_KEY_LENGTH || isHiddenKey(match[1]));
}

/** Inspect object/array values and JSON-encoded fragments without recursion. */
export function isSafePayloadStructure(value: unknown): boolean {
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
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith('"')) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          if (looksLikeBrokenJson(trimmed)) return false;
          continue;
        }
        stack.push({ value: parsed, depth: current.depth + 1 });
      }
      continue;
    }
    if (Array.isArray(item) || (item && typeof item === "object")) {
      if (active.has(item as object)) return false;
      if (!Array.isArray(item) && Object.keys(item as object).some((key) => key.length > MAX_KEY_LENGTH)) return false;
      active.add(item as object);
      stack.push({ value: item, depth: current.depth, exit: true });
      const children = Array.isArray(item) ? item : Object.values(item as Record<string, unknown>);
      for (const child of children) stack.push({ value: child, depth: current.depth + 1 });
    }
  }
  return true;
}

function strip(value: unknown, parentKey = "", seed = "", depth = 0, ids: ReadonlySet<string> = new Set()): unknown {
  if (depth > MAX_PAYLOAD_DEPTH) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object") {
          const cleaned = strip(parsed, parentKey, seed, depth + 1, ids);
          return JSON.stringify(reorder(cleaned, seed, parentKey));
        }
        // Decode JSON strings recursively too, so double-encoded JSON cannot
        // hide an answer-bearing object behind an extra quoting layer.
        if (typeof parsed === "string" && parsed !== value) {
          return JSON.stringify(strip(parsed, parentKey, seed, depth + 1, ids));
        }
      } catch {
        if (looksLikeBrokenJson(trimmed)) return null;
      }
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => strip(v, parentKey, seed, depth + 1, ids));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      // Stringified JSON bypasses payloadProblem's object-key ASCII check;
      // reject those keys here as well as answer-bearing names.
      if (/[^\x00-\x7F]/.test(k) || isHiddenKey(k) || isItemJudgement(k, v, value, ids)) continue;
      // tradeoff statements: "kind" (advantage / disadvantage) is the answer
      if (compactKey(k) === "kind" && compactKey(parentKey) === "statements") continue;
      if (compactKey(k) === "ok" && compactKey(parentKey) === "readings") continue;
      // Per-choice marks say which choice is right. Non-numeric "points" (shapes) stay.
      if (GRADE_KEY.test(compactKey(k)) && ("id" in value || REORDERED_LISTS.has(compactKey(parentKey)) || ["actions", "steps"].includes(compactKey(parentKey)))
        && (typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())))) continue;
      out[k] = strip(v, k, seed, depth + 1, ids);
    }
    return out;
  }
  return value;
}

// Authors write these lists in answer order (required steps in sequence, the right
// fix/reason first, draggable items in target order), so the order alone is an
// answer key. They are reordered by a hash of each element: independent of the
// authored order, and stable between requests. Grading uses ids, not positions.
// payload.options (plain choice questions) is left to shuffle_options.
const REORDERED_LISTS = new Set([
  "palette", "items", "options", "hypotheses", "fixes", "verify", "checks", "choices",
  "symptom_options", "justifications", "statements", "labels",
].map(compactKey));

function reorder(value: unknown, seed: string, listName = ""): unknown {
  if (Array.isArray(value)) {
    const items = value.map((v) => reorder(v, seed));
    const canonicalListName = compactKey(listName);
    if (!REORDERED_LISTS.has(canonicalListName)) return items;
    const rank = (v: unknown) => {
      const id = (v as { id?: unknown } | null)?.id;
      return createHash("sha256").update(`${seed}\n${canonicalListName}\n${JSON.stringify(id ?? v)}`).digest("hex");
    };
    return items
      .map((v) => ({ v, key: rank(v) }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map((x) => x.v);
  }
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, reorder(v, seed, k)]));
  return value;
}

export function publicPayload(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !isSafePayloadStructure(payload)) return null;
  const top: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!TOP_LEVEL_COMPACT.has(compactKey(k))) top[k] = v;
  }
  const seed = JSON.stringify(top.id ?? top.stem_en ?? top.instructions_en ?? top.task_en ?? "");
  const out = strip(top, "", seed, 0, itemIds(payload)) as Record<string, unknown>;
  // Lists are answer-ordered wherever they sit; only top-level options keep the authored order.
  for (const key of Object.keys(out)) {
    if (compactKey(key) !== "options") out[key] = reorder(out[key], seed, key);
  }
  return out;
}

/** Keys that must never reach the app (plus any answer/correct/solution/brief token key). */
export const ANSWER_KEYS = [...HIDDEN_ANYWHERE, "explanation_ar", "explanation_en", "success_criteria", "scoring", "brief", "brief_ar", "brief_en"];
