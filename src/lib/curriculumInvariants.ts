import type { Prisma } from "../../generated/prisma/client";
import { createAppError } from "./errors";
import { isAnswerable, skillPublishProblems } from "./publishRules";

const PRACTICAL_TYPES = new Set(["practical_task", "simulation", "troubleshooting"]);

export async function lessonPublishProblems(db: Prisma.TransactionClient, lessonId: number) {
  const [lesson, activities] = await Promise.all([
    db.lesson.findUnique({ where: { id: lessonId }, select: { content_json: true, content_ar: true, content_en: true } }),
    db.activities.findMany({
      where: { lesson_id: lessonId, is_published: true },
      select: { type: true, question_set: true, simulation_template: true, payload_json: true },
    }),
  ]);
  const problems: { field: string; message: string }[] = [];
  if (!lesson?.content_json && !lesson?.content_ar && !lesson?.content_en)
    problems.push({ field: "content", message: "the lesson has no content" });
  const quiz = activities.filter((a) => a.question_set === "quiz");
  const practical = activities.filter((a) => a.question_set !== "quiz" && (a.question_set === "activity" || PRACTICAL_TYPES.has(a.type)));
  if (quiz.length === 0) problems.push({ field: "quiz", message: "the lesson has no published quiz question" });
  else if (!quiz.some(isAnswerable))
    problems.push({ field: "quiz", message: "its published quiz questions cannot be answered or graded (check payload_json)" });
  if (practical.length === 0) problems.push({ field: "practical", message: "the lesson has no published practical activity" });
  else if (!practical.some(isAnswerable))
    problems.push({ field: "practical", message: "its published practical activity has nothing a student can complete (check payload_json)" });
  return problems;
}

/** If the lesson is (still) published, it must remain completable after the change. */
export async function assertPublishedLessonValid(db: Prisma.TransactionClient, lessonId: number | null | undefined) {
  if (!lessonId) return;
  const lesson = await db.lesson.findUnique({ where: { id: lessonId }, select: { is_published: true } });
  if (!lesson?.is_published) return;
  const problems = await lessonPublishProblems(db, lessonId);
  // Breaking already-published content conflicts with current state (409),
  // unlike a failed publish attempt, which is a business-rule violation (422).
  if (problems.length)
    throw createAppError("LESSON_NOT_PUBLISHABLE", "Change would break a published lesson", { status: 409, details: problems });
}

export async function skillProblems(db: Prisma.TransactionClient, skillId: number) {
  const [skill, prerequisites, publishedLessons, publishedActivities] = await Promise.all([
    db.skills.findUnique({ where: { id: skillId }, select: { code: true, is_published: true } }),
    db.skill_prerequisite.findMany({ where: { skill_id: skillId }, select: { requirement_type: true, prerequisite_skill_id: true } }),
    db.lesson_skill.count({ where: { skill_id: skillId, lesson: { is_published: true } } }),
    db.activities.count({
      where: {
        skill_id: skillId,
        is_published: true,
        OR: [{ lesson_id: null }, { lesson: { is_published: true } }],
      },
    }),
  ]);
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

/** A published skill must stay reachable and taught after any curriculum change. */
export async function assertPublishedSkillValid(db: Prisma.TransactionClient, skillId: number | null | undefined) {
  if (!skillId) return;
  const problems = await skillProblems(db, skillId);
  if (problems.length)
    throw createAppError("VALIDATION_ERROR", "Change would strand a published skill", { status: 409, details: problems });
}

export async function assertSkillsOfLessonValid(db: Prisma.TransactionClient, lessonId: number) {
  // A lesson also teaches the skills of its activities, mapped or not:
  // unpublishing it can strand a published skill whose only published
  // content is an activity inside this lesson.
  const [mapped, activitySkills] = await Promise.all([
    db.lesson_skill.findMany({ where: { lesson_id: lessonId }, select: { skill_id: true } }),
    db.activities.findMany({ where: { lesson_id: lessonId }, select: { skill_id: true }, distinct: ["skill_id"] }),
  ]);
  const skillIds = new Set([...mapped.map((m) => m.skill_id), ...activitySkills.map((a) => a.skill_id)]);
  for (const skillId of skillIds) await assertPublishedSkillValid(db, skillId);
}
