import type { Prisma } from "../../generated/prisma/client";
import { createAppError } from "./errors";
import { isAnswerable, skillPublishProblems } from "./publishRules";
import { isSafePayloadStructure } from "./activityPayload";  /** Only the delegates these checks read, so a transaction client and the plain client both fit without a cast. */ export type CurriculumDb = Pick<Prisma.TransactionClient, "lesson" | "activities" | "skills" | "lesson_skill" | "skill_prerequisite">;

const PRACTICAL_TYPES = new Set(["practical_task", "simulation", "troubleshooting"]);
const hasMeaningfulContent = (value: unknown): boolean => {
  if (!isSafePayloadStructure(value)) return false;
  let meaningful = false;
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  while (stack.length) {
    const current = stack.pop()!;
    if (current.depth > 32) return false;
    const item = current.value;
    if (typeof item === "string") {
      if (item.trim().length > 0) meaningful = true;
    } else if (Array.isArray(item)) {
      for (const child of item) stack.push({ value: child, depth: current.depth + 1 });
    } else if (item && typeof item === "object") {
      for (const [key, child] of Object.entries(item as Record<string, unknown>)) {
        if (!["type", "status", "version", "id"].includes(key))
          stack.push({ value: child, depth: current.depth + 1 });
      }
    }
  }
  return meaningful;
};

const hasText = (value: unknown): boolean => typeof value === "string" && value.trim().length > 0;
/** content_ar / content_en are prose, never JSON: '["Delete"] removes a file' is content. */
const lessonHasContent = (lesson: { content_json?: unknown; content_ar?: unknown; content_en?: unknown } | null | undefined): boolean =>
  hasText(lesson?.content_ar) || hasText(lesson?.content_en) || hasMeaningfulContent(lesson?.content_json);

const PAGE_SIZE = 1000; /* A fixed take would silently drop rows past the cap, so a broken activity (or the only valid lesson) beyond it would never be judged. Page through every row instead; the cap bounds each query, not the check. */ async function findAllPages<T>(fetchPage: (skip: number, take: number) => Promise<T[]>): Promise<T[]> { const rows: T[] = []; for (let skip = 0; ; skip += PAGE_SIZE) { const page = await fetchPage(skip, PAGE_SIZE); rows.push(...page); if (page.length < PAGE_SIZE) return rows; } } async function countValidPages<T>(fetchPage: (skip: number, take: number) => Promise<T[]>, isValid: (row: T) => boolean): Promise<number> { for (let skip = 0; ; skip += PAGE_SIZE) { const page = await fetchPage(skip, PAGE_SIZE); const count = page.filter(isValid).length; if (count > 0 || page.length < PAGE_SIZE) return count; } } export async function lessonPublishProblems(db: CurriculumDb, lessonId: number) {
  const [lesson, activities] = await Promise.all([
    db.lesson.findUnique({ where: { id: lessonId }, select: { content_json: true, content_ar: true, content_en: true } }),
    findAllPages((skip, take) => db.activities.findMany({ where: { lesson_id: lessonId, is_published: true }, select: { type: true, question_set: true, simulation_template: true, payload_json: true }, orderBy: { id: "asc" }, skip, take })),
  ]);
  const problems: { field: string; message: string }[] = [];
  if (!lessonHasContent(lesson))
    problems.push({ field: "content", message: "the lesson has no content" });
  const quiz = activities.filter((a) => a.question_set === "quiz");
  const practical = activities.filter((a) => a.question_set === "activity" && PRACTICAL_TYPES.has(a.type));
  if (quiz.length === 0) problems.push({ field: "quiz", message: "the lesson has no published quiz question" });
  else if (quiz.some((a) => !isAnswerable(a)))
    problems.push({ field: "quiz", message: "its published quiz questions cannot be answered or graded (check payload_json)" });
  if (practical.length === 0) problems.push({ field: "practical", message: "the lesson has no published practical activity" });
  else if (practical.some((a) => !isAnswerable(a)))
    problems.push({ field: "practical", message: "its published practical activity has nothing a student can complete (check payload_json)" });
  const brokenOther = activities.filter((a) => a.question_set !== "quiz" && !(a.question_set === "activity" && PRACTICAL_TYPES.has(a.type)) && !isAnswerable(a)); if (brokenOther.length) problems.push({ field: "activities", message: "every published activity in a published lesson must be answerable; fix or unpublish the broken one(s)" }); return problems;
}

/**
 * One key per broken invariant of a published lesson (empty for a draft). Finer than the
 * messages, so a second broken activity still counts as making things worse.
 */
export async function lessonViolations(db: CurriculumDb, lessonId: number | null | undefined): Promise<Set<string>> {
  const keys = new Set<string>();
  if (!lessonId) return keys;
  const lesson = await db.lesson.findUnique({ where: { id: lessonId }, select: { is_published: true, content_json: true, content_ar: true, content_en: true } });
  if (!lesson?.is_published) return keys;
  const activities = await findAllPages((skip, take) => db.activities.findMany({ where: { lesson_id: lessonId, is_published: true }, select: { id: true, type: true, question_set: true, simulation_template: true, payload_json: true }, orderBy: { id: "asc" }, skip, take }));
  if (!lessonHasContent(lesson))
    keys.add("content");
  if (!activities.some((a) => a.question_set === "quiz" && isAnswerable(a))) keys.add("quiz");
  if (!activities.some((a) => a.question_set === "activity" && PRACTICAL_TYPES.has(a.type) && isAnswerable(a))) keys.add("practical");
  for (const a of activities) if (!isAnswerable(a)) keys.add(`activity:${a.id}`);
  return keys;
}

/**
 * A change to a published lesson must not break it further. `before` is lessonViolations()
 * taken in the same transaction, ahead of the write.
 */
export async function assertPublishedLessonValid(db: CurriculumDb, lessonId: number | null | undefined, before: ReadonlySet<string> = new Set<string>()) {
  if (!lessonId) return;
  const after = await lessonViolations(db, lessonId);
  if ([...after].every((key) => before.has(key))) return;
  const problems = await lessonPublishProblems(db, lessonId);
  // Breaking already-published content conflicts with current state (409),
  // unlike a failed publish attempt, which is a business-rule violation (422).
  throw createAppError("LESSON_NOT_PUBLISHABLE", "Change would break a published lesson", { status: 409, details: problems });
}

export async function skillProblems(db: CurriculumDb, skillId: number) {
  const [skill, prerequisites, publishedLessons, publishedActivities] = await Promise.all([
    db.skills.findUnique({ where: { id: skillId }, select: { code: true, is_published: true } }),
    db.skill_prerequisite.findMany({ where: { skill_id: skillId }, select: { requirement_type: true, prerequisite_skill_id: true } }),
    countValidPages((skip, take) => db.lesson_skill.findMany({ where: { skill_id: skillId, lesson: { is_published: true } }, select: { lesson: { select: { content_json: true, content_ar: true, content_en: true } } }, orderBy: { lesson_id: "asc" }, skip, take }), (r) => lessonHasContent(r.lesson)),
    countValidPages((skip, take) => db.activities.findMany({ select: { type: true, question_set: true, simulation_template: true, payload_json: true }, orderBy: { id: "asc" }, skip, take, where: { skill_id: skillId, is_published: true, OR: [{ lesson_id: null }, { lesson: { is_published: true } }] } }), isAnswerable),]);
  if (!skill) throw createAppError("NOT_FOUND", "Skill not found");
  const rows = await db.skills.findMany({
    where: { id: { in: prerequisites.map((p) => p.prerequisite_skill_id) } },
    select: { id: true, code: true, is_published: true },
  });
  return skillPublishProblems({
    code: skill.code,
    is_published: skill.is_published,
    prerequisites: prerequisites.map((p) => {
      const row = rows.find((s) => s.id === p.prerequisite_skill_id);
      return { id: p.prerequisite_skill_id, code: row?.code ?? null, is_published: row?.is_published ?? false, requirement_type: p.requirement_type };
    }),
    published_lessons: publishedLessons,
    published_activities: publishedActivities,
  });
}

/** One key per broken invariant of a published skill (empty for a draft or unknown skill). */
export async function skillViolations(db: CurriculumDb, skillId: number | null | undefined): Promise<Set<string>> {
  if (!skillId) return new Set<string>();
  const skill = await db.skills.findUnique({ where: { id: skillId }, select: { is_published: true } });
  if (!skill?.is_published) return new Set<string>();
  const problems = await skillProblems(db, skillId);
  const keys = new Set<string>(problems.filter((p) => p.field !== "prerequisites").map((p) => p.field));
  if (problems.some((p) => p.field === "prerequisites")) {
    const required = await db.skill_prerequisite.findMany({ where: { skill_id: skillId, requirement_type: "required" }, select: { prerequisite_skill_id: true } });
    const drafts = await db.skills.findMany({ where: { id: { in: required.map((r) => r.prerequisite_skill_id) }, is_published: false }, select: { id: true } });
    for (const draft of drafts) keys.add(`prerequisite:${draft.id}`);
  }
  return keys;
}

/** skillViolations() for several skills, taken ahead of a write. */
export async function snapshotSkills(db: CurriculumDb, skillIds: Iterable<number>) {
  const baseline = new Map<number, Set<string>>();
  for (const skillId of skillIds) baseline.set(skillId, await skillViolations(db, skillId));
  return baseline;
}

/** A change must not strand a published skill, or strand it further than `before`. */
export async function assertPublishedSkillValid(db: CurriculumDb, skillId: number | null | undefined, before: ReadonlySet<string> = new Set<string>()) {
  if (!skillId) return;
  const after = await skillViolations(db, skillId);
  if ([...after].every((key) => before.has(key))) return;
  const problems = await skillProblems(db, skillId);
  throw createAppError("VALIDATION_ERROR", "Change would strand a published skill", { status: 409, details: problems });
}

/**
 * A lesson also teaches the skills of its activities, mapped or not: unpublishing it can
 * strand a published skill whose only published content is an activity inside this lesson.
 */
export async function lessonSkillIds(db: CurriculumDb, lessonId: number) {
  const [mapped, activitySkills] = await Promise.all([
    db.lesson_skill.findMany({ where: { lesson_id: lessonId }, select: { skill_id: true } }),
    db.activities.findMany({ where: { lesson_id: lessonId }, select: { skill_id: true }, distinct: ["skill_id"] }),
  ]);
  return [...new Set([...mapped.map((m) => m.skill_id), ...activitySkills.map((a) => a.skill_id)])];
}

export async function assertSkillsOfLessonValid(db: CurriculumDb, lessonId: number, before: ReadonlyMap<number, ReadonlySet<string>> = new Map()) {
  for (const skillId of await lessonSkillIds(db, lessonId)) await assertPublishedSkillValid(db, skillId, before.get(skillId));
}
