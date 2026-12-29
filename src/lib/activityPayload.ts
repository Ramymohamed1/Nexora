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
const HIDDEN_ANYWHERE = new Set([
  "correct", "is_correct", "is_true", "is_valid", "correctness", "safe", "misconception",
  "answer", "also_accept", "answer_total_egp",
  // Answer keys under non-standard names, incl. config.answer / config.scoring.
  "correct_answer", "correct_option_id", "correctOptionId", "answerKey",
  "solution", "expected_answer", "grading", "correct_order", "scoring", "rubric", "rubrics",
  "required_order", "flexible_pairs", "goal_checks",
  "required_links", "forbidden_links", "interchangeable_links",
  "hidden_fault", "planted_problems", "excluded", "check", "points_to_fault", "boot_order_first",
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
  "wrong_actions", "is_safe",
].map(compactKey));
const TOP_LEVEL_COMPACT = new Set([...TOP_LEVEL_HIDDEN].map(compactKey));

function isHiddenKey(k: string): boolean {
  if (HIDDEN_COMPACT.has(compactKey(k))) return true;
  const tokens = k
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  if (tokens.some((t) => HIDDEN_TOKENS.has(t))) return true;
  return tokens[0] === "right" && (tokens[1] === "option" || tokens[1] === "choice");
