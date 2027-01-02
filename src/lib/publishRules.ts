/**
 * Publish rules for curriculum content, as pure functions.
 *
 * The rule these encode: publishing is a promise that a student can start the thing and finish it, so
 * anything that would go live broken is refused here, before it reaches a student. Each function returns
 * the problems it found, in the same { field, message } shape the API already returns for validation
 * errors, so the admin sees which field to fix.
 */
import { isSafePayloadStructure, publicPayload } from "./activityPayload";

export interface Problem {
  field: string;
  message: string;
}

const filled = (value: unknown): boolean => typeof value === "string" && value.trim().length > 0;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The question prompt, under whichever name this activity type uses. */
const PROMPT_KEYS = ["stem_en", "stem_ar", "instructions_en", "instructions_ar", "task_en", "task_ar"];
/** Types that are graded from a simulation config rather than from options. */
const SIMULATION_TYPES = new Set(["simulation", "troubleshooting", "mission_step"]);
/** Types a student answers by picking an option; a config cannot stand in for the options. */
const CHOICE_TYPES = new Set(["single_choice", "multiple_select", "true_false"]);
/**
 * What is wrong with one activity's payload, judged by its type. Empty when a student could answer it
 * and the server could grade the answer.
 */
export function activityPayloadProblems(type: string, payload: unknown): Problem[] {
  const problems: Problem[] = [];
  if (!isObject(payload)) {
    return [{ field: "payload_json", message: "the activity has no content: payload_json is missing or not an object" }];
  }
  if (!isSafePayloadStructure(payload)) {
    return [{ field: "payload_json", message: "the activity payload is malformed or nested too deeply (max 32 levels)" }];
  }
  if (!PROMPT_KEYS.some((key) => filled(payload[key]))) {
    problems.push({ field: "payload_json", message: "the activity has no question or instruction text" });
  }

  const rawOptions = asList(payload.options); if (rawOptions.length > 50) problems.push({ field: "payload_json.options", message: "an activity may have at most 50 options" });
  const options = rawOptions.filter(isObject);
  if (rawOptions.length > 0 && options.length !== rawOptions.length) {
    problems.push({ field: "payload_json.options", message: "every option must be an object with an id and text" });
  }
  if (options.length > 0) {
    const ids = options.map((o) => o.id);
    if (ids.some((id) => !(typeof id === "string" && id.trim()) && typeof id !== "number")) {
      problems.push({ field: "payload_json.options", message: "every option needs a non-empty id" });
    } else if (new Set(ids.map(String)).size !== ids.length) {
      problems.push({ field: "payload_json.options", message: "option ids must be unique" });
    }
  }
  const deepFilled = (value: unknown): boolean => {
    const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
    while (stack.length) {
      const current = stack.pop()!;
      if (current.depth > 32) return false;
      const item = current.value;
      if (filled(item) || (typeof item === "number" && Number.isFinite(item))) return true;
      if (Array.isArray(item)) {
        // Preserve CUR's existing simulation shape rule: a non-empty work-item
        // collection is usable even when its only student-visible field is id.
        if (item.some((child) => isObject(child) && typeof child.id === "string" && child.id.trim().length > 0)) return true;
        for (const child of item) stack.push({ value: child, depth: current.depth + 1 });
      } else if (isObject(item)) {
        for (const [key, child] of Object.entries(item)) {
          if (!["type", "status", "version", "id", "method"].includes(key))
            stack.push({ value: child, depth: current.depth + 1 });
        }
      }
    }
    return false;
  };
  // A config that consists only of answer/hidden containers is not student work.
  // Test the exact object that will be serialized to students, not the authoring payload.
  const studentConfig = publicPayload(payload)?.config;
  const hasConfig = isObject(studentConfig) && deepFilled(studentConfig);

  // The shape decides, not the type name: a troubleshooting question is often a plain multiple choice,
  // and a simulation is worked on rather than answered. Judging by type alone would refuse real content.
  if (options.length > 0) {
    if (options.length < 2) {
      problems.push({ field: "payload_json.options", message: `a ${type} needs at least two options` });
    }
    if (type === "true_false" && options.length > 2) {
      problems.push({ field: "payload_json.options", message: "a true_false needs exactly two options" });
    }
    const withoutText = options.filter((option) => !filled(option.text_en) && !filled(option.text_ar));
    if (withoutText.length > 0) {
      problems.push({ field: "payload_json.options", message: `${withoutText.length} option(s) have no text` });
    }
    let duplicateText = false; for (const lang of ["text_en", "text_ar"] as const) { const texts = options.map((o) => o[lang]).filter(filled).map((s) => String(s).trim().toLowerCase().replace(/\s+/g, " ")); if (new Set(texts).size !== texts.length) duplicateText = true; } if (duplicateText) problems.push({ field: "payload_json.options", message: "option texts must be unique in each language" }); const correct = options.filter((option) => option.correct === true);
    if (correct.length === 0) {
      problems.push({ field: "payload_json.options", message: "no option is marked correct, so the answer cannot be graded" });
    }
    if ((type === "single_choice" || type === "true_false") && correct.length > 1) {
      problems.push({ field: "payload_json.options", message: `a ${type} must have exactly one correct option, this one has ${correct.length}` });
    }
    if (type === "multiple_select" && correct.length === options.length && options.length > 1) {
      problems.push({ field: "payload_json.options", message: "every option is marked correct, which is not a question" });
    }
  } else if (CHOICE_TYPES.has(type)) {
    problems.push({ field: "payload_json.options", message: `a ${type} needs at least two options` });
  } else if (hasConfig || SIMULATION_TYPES.has(type)) {
    if (!hasConfig) {
      problems.push({ field: "payload_json.config", message: `a ${type} needs a config, which is what the student works on` });
    }
    if (!isObject(payload.scoring) || !deepFilled(payload.scoring)) {
      problems.push({ field: "payload_json.scoring", message: `a ${type} needs a scoring block, or the server cannot grade it` });
    }
    if (!filled(payload.success_criteria_en) && !filled(payload.success_criteria_ar)) {
      problems.push({ field: "payload_json.success_criteria_en", message: `a ${type} needs success criteria` });
    }
  } else if (type !== "practical_task") {
    problems.push({
      field: "payload_json.options",
      message: `a ${type} needs either options to choose from or a config to work on`,
    });
  }

  if (type === "practical_task") {
    if (!filled(payload.success_criteria) && !filled(payload.success_criteria_en) && !filled(payload.success_criteria_ar)) {
      problems.push({ field: "payload_json.success_criteria", message: "a practical task needs success criteria, or nobody can tell when it is done" });
    }
  }

  return problems;
}

export interface ActivityForPublish {
  type: string;
  question_set: string;
  simulation_template?: string | null;
  payload_json?: unknown;
}

/** What is wrong with an activity that is about to be published. */
export function activityPublishProblems(activity: ActivityForPublish): Problem[] {
  const problems: Problem[] = [];
  if (activity.type === "simulation" && !filled(activity.simulation_template)) {
    problems.push({ field: "simulation_template", message: "required when type = simulation" });
  }
  // A quiz/diagnostic/challenge question must be gradable. A practical task
  // is gradable against its success criteria (the seed ships 22 of them in
  // the quiz set, and they must stay editable); simulations and mission
  // steps are worked on, not answered, so they cannot carry a quiz score.
  const GRADABLE_QUIZ_TYPES = new Set(["single_choice", "multiple_select", "true_false", "scenario", "troubleshooting", "practical_task"]);
  if (["quiz", "diagnostic", "challenge"].includes(activity.question_set) && !GRADABLE_QUIZ_TYPES.has(activity.type)) {
    problems.push({
      field: "type",
      message: `a ${activity.question_set} question must be a gradable type (single_choice, multiple_select, true_false, scenario, troubleshooting, practical_task), not ${activity.type}`,
    });
  }
  if (activity.question_set === "quiz" || activity.question_set === "diagnostic" || activity.question_set === "challenge") {
    if (!activity.payload_json) {
      problems.push({ field: "payload_json", message: `a ${activity.question_set} question cannot be published without content` });
    }
  }
  problems.push(...activityPayloadProblems(activity.type, activity.payload_json));
  return problems;
}

/** True when a student could answer this activity and the server could grade it. */
export function isAnswerable(activity: ActivityForPublish): boolean {
  return activityPublishProblems(activity).length === 0;
}

export interface PrerequisiteForPublish {
  id: number;
  code?: string | null;
  is_published: boolean;
  requirement_type: string;
}

export interface SkillForPublish {
  code?: string | null;
  is_published: boolean;
  prerequisites: PrerequisiteForPublish[];
  published_lessons: number;
  published_activities: number;
}

/**
 * What is wrong with a skill that is about to be published. A published skill with no content is a dead
 * end in the student's path, and a published skill whose required prerequisite is unpublished is a
 * prerequisite the student can never meet.
 */
export function skillPublishProblems(skill: SkillForPublish): Problem[] {
  if (!skill.is_published) return [];
  const problems: Problem[] = [];
  const missing = skill.prerequisites.filter((p) => p.requirement_type === "required" && !p.is_published);
  if (missing.length > 0) {
    problems.push({
      field: "prerequisites",
      message: `required prerequisites must be published first: ${missing.map((p) => p.code ?? `#${p.id}`).join(", ")}`,
    });
  }
  if (skill.published_lessons === 0 && skill.published_activities === 0) {
    problems.push({
      field: "content",
      message: "nothing published teaches this skill yet: add a published lesson or activity for it",
    });
  }
  return problems;
}
