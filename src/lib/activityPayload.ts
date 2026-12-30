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
  "is_answer", "true_answer",
  "points_to_fault", "hidden_fault", "planted_problems",
];
/** Keys whose value names the right item(s) by id. */
export const ANSWER_REFERENCE_KEYS = ["hidden_fault", "planted_problems"];

// Negative answer markers are hidden from students but do not mark an item as correct.
const WRONG_FLAG_KEYS = ["wrong", "is_wrong"];

const HIDDEN_ANYWHERE = new Set([
  ...ANSWER_FLAG_KEYS, ...WRONG_FLAG_KEYS, "misconception",
  "answer", "also_accept", "answer_total_egp",
  // Answer keys under non-standard names, incl. config.answer / config.scoring.
  "correct_answer", "correct_option_id", "correctOptionId", "answerKey",
  "solution", "expected_answer", "grading", "correct_order", "scoring", "rubric", "rubrics",
  "required_order", "flexible_pairs", "goal_checks",
  "required_links", "forbidden_links", "interchangeable_links",
  "excluded", "check", "boot_order_first",
]);

// Answer keys under names nobody listed yet (answers, correctAnswer, a future
// rubric/grading_rubric/rubricCriteria, 
// answer_key, right_option, config.isCorrect, assets[].brief_en, ...).
// Token-based, so a legitimate key like "resolution" (contains "solution"
// as letters) is not stripped. Illustration briefs are internal authoring
// notes: the seeded drag-and-label briefs enumerate the targets in answer
// order, so a brief is the answer key in prose.
const HIDDEN_TOKENS = new Set([
  "answer", "answers", "correct", "solution", "solutions", "brief", "briefs",
  "explanation", "explanations", "feedback", "misconception", "misconceptions",
  "scoring", "grading", "expected", "rationale", "correctness", "rubric", "rubrics",
]);

/** Spelling-insensitive key: requiredOrder, Required_Order and required-order are one name. */
export const compactKey = (k: string): string => k.toLowerCase().replace(/[^a-z0-9]/g, "");

// The payload is free-form, so a name hidden at one depth or in one spelling is hidden in all.
const HIDDEN_COMPACT = new Set([
  ...HIDDEN_ANYWHERE,
  "success_criteria", "success_criteria_ar", "success_criteria_en",
  "wrong_actions", "is_safe", "key", "gradingrubric", "rubriccriteria",
].map(compactKey));
const TOP_LEVEL_COMPACT = new Set([...TOP_LEVEL_HIDDEN].map(compactKey));
// Match compact and tokenized answer names across student serialization and trigger validation.
// Keep image/amount metadata out of trigger-id collection; those fields are hidden separately.
const ANSWER_NAME = /answers?$|^solutions?$|^(correct|right)(option|choice|answer|fix|id|name)|^answerids?$/;
const NON_REFERENCE_ANSWER_NAMES = new Set(["answerimage", "answerimages", "answertotalegp", "correctness"]);

export function isAnswerKeyName(k: string): boolean {
  const compact = compactKey(k);
  if (NON_REFERENCE_ANSWER_NAMES.has(compact)) return false;
  if (ANSWER_NAME.test(compact)) return true;
  const tokens = k
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  return tokens.some((t) => ["answer", "answers", "correct", "right", "solution", "solutions"].includes(t));
}

function isHiddenKey(k: string): boolean {
  const compact = compactKey(k);
  if (HIDDEN_COMPACT.has(compact) || isAnswerKeyName(k)) return true;
  const tokens = k
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  if (tokens.some((t) => HIDDEN_TOKENS.has(t))) return true;
  return tokens[0] === "right" && (tokens[1] === "option" || tokens[1] === "choice");

}

function strip(value: unknown, parentKey = "", seed = "", depth = 0): unknown {
  if (depth > 32) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object") {
          const cleaned = strip(parsed, parentKey, seed, depth + 1);
          return JSON.stringify(reorder(cleaned, seed, parentKey));
        }
        // Decode JSON strings recursively too, so double-encoded JSON cannot
        // hide an answer-bearing object behind an extra quoting layer.
        if (typeof parsed === "string" && parsed !== value) {
          return JSON.stringify(strip(parsed, parentKey, seed, depth + 1));
        }
      } catch {
        // Ordinary text that merely starts with a brace/bracket/quote is not structured JSON.
      }
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => strip(v, parentKey, seed, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      // Stringified JSON bypasses payloadProblem's object-key ASCII check;
      // reject those keys here as well as answer-bearing names.
      if (/[^\x00-\x7F]/.test(k) || isHiddenKey(k)) continue;
      // tradeoff statements: "kind" (advantage / disadvantage) is the answer
      if (compactKey(k) === "kind" && compactKey(parentKey) === "statements") continue;
      if (compactKey(k) === "ok" && compactKey(parentKey) === "readings") continue;
      out[k] = strip(v, k, seed, depth + 1);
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
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const top: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!TOP_LEVEL_COMPACT.has(compactKey(k))) top[k] = v;
  }
  const seed = JSON.stringify(top.id ?? top.stem_en ?? top.instructions_en ?? top.task_en ?? "");
  const out = strip(top, "", seed) as Record<string, unknown>;
  for (const configKey of Object.keys(out).filter((k) => compactKey(k) === "config")) {
    out[configKey] = reorder(out[configKey], seed);
  }
  return out;
}

/** Keys that must never reach the app (plus any answer/correct/solution/brief token key). */
export const ANSWER_KEYS = [...HIDDEN_ANYWHERE, "explanation_ar", "explanation_en", "success_criteria", "scoring", "brief", "brief_ar", "brief_en"];
