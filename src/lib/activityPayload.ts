/**
 * payload_json without the answer key (StudentActivity: "The answer key is NEVER included").
 * Grading happens on the server, so the app gets only what it needs to show the question
 * or run the activity.
 */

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
const HIDDEN_ANYWHERE = new Set([
  "correct", "is_correct", "safe", "misconception",
  "answer", "also_accept", "answer_total_egp",
  // Answer keys under non-standard names, incl. config.answer / config.scoring.
  "correct_answer", "correct_option_id", "correctOptionId", "answerKey",
  "solution", "expected_answer", "grading", "correct_order", "scoring",
  "required_order", "flexible_pairs", "goal_checks",
  "required_links", "forbidden_links", "interchangeable_links",
  "hidden_fault", "planted_problems", "excluded", "check", "points_to_fault", "boot_order_first",
]);

function strip(value: unknown, parentKey = ""): unknown {
  if (Array.isArray(value)) return value.map((v) => strip(v, parentKey));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (HIDDEN_ANYWHERE.has(k)) continue;
      // tradeoff statements: "kind" (advantage / disadvantage) is the answer
      if (k === "kind" && parentKey === "statements") continue;
      if (k === "ok" && parentKey === "readings") continue;
      out[k] = strip(v, k);
    }
    return out;
  }
  return value;
}

export function publicPayload(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const top: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!TOP_LEVEL_HIDDEN.has(k)) top[k] = v;
  }
  return strip(top) as Record<string, unknown>;
}

/** Keys that must never reach the app. */
export const ANSWER_KEYS = [...HIDDEN_ANYWHERE, "explanation_ar", "explanation_en", "success_criteria", "scoring"];
