import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "../../../generated/prisma/client";
import { audit } from "../../lib/audit";
import { ActivityDifficulty, ActivityType, QuestionSet } from "../../lib/enums";
import { createAppError } from "../../lib/errors";
import { paginationQuery, toPageMeta, toSkipTake } from "../../lib/pagination";
import { prisma } from "../../lib/prisma";
import { activityPublishProblems } from "../../lib/publishRules";
import { curriculumTransaction, lockCurriculumRow } from "../../lib/curriculumTransaction";
import { assertPublishedLessonValid, assertPublishedSkillValid } from "../../lib/curriculumInvariants";
import { sendResponse } from "../../lib/response";
import { idParam } from "../../lib/schema";
import { activitySelect } from "../../lib/serialize";
import { getValid, validate } from "../../middlewares/validate";
import { idParams, int32, patchOf, text } from "./util";
import { queryBool } from "../../lib/enums";

export const adminActivitiesRouter = Router();

/* ───────────────────────── Activities (full payload, with the answer key) ───────────────────────── */

const activityFields = z.object({
  lesson_id: idParam.nullable().optional(),
  skill_id: idParam,
  type: ActivityType,
  question_set: QuestionSet,
  simulation_template: z.string().trim().min(1).max(10).nullable().optional(),
  variant_number: int32.min(1).optional(),
  difficulty: ActivityDifficulty.nullable().optional(),
  title_ar: text(200).nullable().optional(),
  title_en: text(200).nullable().optional(),
  is_published: z.boolean().optional(),
  payload_json: z.record(z.string(), z.unknown()).optional(),
});
type ActivityFields = Partial<z.output<typeof activityFields>>;

/** Same rules as the CHECK constraints on activities, with clear messages. */
function activityProblems(a: ActivityFields) {
  const problems: { field: string; message: string }[] = [];
  if (a.lesson_id == null && a.question_set && !["diagnostic", "challenge"].includes(a.question_set)) {
    problems.push({ field: "lesson_id", message: "lesson_id may be null only when question_set is diagnostic or challenge" });
  }
  if (a.type === "simulation" && !a.simulation_template) {
    problems.push({ field: "simulation_template", message: "required when type = simulation" });
  }
  return problems;
}

/** Publishing is a promise that a student can answer it, so an unanswerable activity is refused. */
function assertPublishable(a: ActivityFields) {
  if (a.is_published !== true) return;
  const problems = activityPublishProblems({
    type: a.type as string,
    question_set: a.question_set as string,
    simulation_template: a.simulation_template ?? null,
    payload_json: a.payload_json,
  });
  if (problems.length) throw createAppError("VALIDATION_ERROR", "Activity is not publishable", { status: 422, details: problems });
}

const toDb = ({ payload_json, ...rest }: ActivityFields) => ({
  ...rest,
  ...(payload_json !== undefined ? { payload_json: payload_json as Prisma.InputJsonValue } : {}),
});

const hintSelect = { id: true, activity_id: true, hint_order: true, hint_text_ar: true, hint_text_en: true } as const;
const misconceptionSelect = { id: true, skill_id: true, code: true, description_ar: true, description_en: true } as const;

async function adminActivity(activityId: number) {
  const row = await prisma.activities.findUnique({
    where: { id: activityId },
    select: {
      ...activitySelect,
      activity_hints: { select: hintSelect, orderBy: { hint_order: "asc" } },
      activity_misconception: { select: { trigger_ref: true, misconception: { select: misconceptionSelect } }, orderBy: { trigger_ref: "asc" } },
    },
  });
  if (!row) throw createAppError("NOT_FOUND", "Activity not found");
  const { activity_hints, activity_misconception, ...a } = row;
  return {
    ...a,
    hints: activity_hints,
    misconceptions: activity_misconception.map((m) => ({ ...m.misconception, trigger_ref: m.trigger_ref })),
  };
}

// GET /admin/activities?lessonId&skillId&questionSet&page&limit
const listActivities = {
  query: paginationQuery.extend({ lessonId: idParam.optional(), skillId: idParam.optional(), questionSet: QuestionSet.optional(), published: queryBool.optional() }),
};
adminActivitiesRouter.get("/activities", validate(listActivities), async (req, res) => {
  const q = getValid(req, listActivities).query;
  const where = {
    ...(q.lessonId ? { lesson_id: q.lessonId } : {}),
    ...(q.skillId ? { skill_id: q.skillId } : {}),
    ...(q.questionSet ? { question_set: q.questionSet } : {}),
    ...(q.published !== undefined ? { is_published: q.published } : {}),
  };
  const [total, data] = await Promise.all([
    prisma.activities.count({ where }),
    prisma.activities.findMany({ where, select: activitySelect, orderBy: [{ lesson_id: "asc" }, { id: "asc" }], ...toSkipTake(q) }),
  ]);
  sendResponse(res, { data, meta: toPageMeta(q, total) });
});

// POST /admin/activities
const createActivity = { body: activityFields };
adminActivitiesRouter.post("/activities", validate(createActivity), async (req, res) => {
  const body = getValid(req, createActivity).body;
  const problems = activityProblems(body);
  if (problems.length) throw createAppError("VALIDATION_ERROR", undefined, { status: 422, details: problems });
  assertPublishable(body);
  const id = await curriculumTransaction(async (tx) => {
    const row = await tx.activities.create({ data: { lesson_id: null, ...toDb(body) } as Prisma.activitiesUncheckedCreateInput, select: { id: true } });
    await assertPublishedLessonValid(tx, body.lesson_id);
    await assertPublishedSkillValid(tx, body.skill_id);
    await audit(tx, req, "activity.create", { type: "activity", id: row.id }, { ...body, payload_json: undefined });
    return row.id;
  });
  sendResponse(res, { status: 201, data: await adminActivity(id) });
});

// GET /admin/activities/:activityId  (adds hints and misconception mappings)
const activityParams = idParams("activityId");
adminActivitiesRouter.get("/activities/:activityId", validate(activityParams), async (req, res) => {
  const { activityId } = getValid(req, activityParams).params;
  sendResponse(res, { data: await adminActivity(activityId) });
});

// PATCH /admin/activities/:activityId
const updateActivity = { ...activityParams, body: patchOf(activityFields) };
adminActivitiesRouter.patch("/activities/:activityId", validate(updateActivity), async (req, res) => {
  const { params, body } = getValid(req, updateActivity);
  await curriculumTransaction(async (tx) => {
    const current = await tx.activities.findUnique({
      where: { id: params.activityId },
      select: { lesson_id: true, skill_id: true, type: true, question_set: true, simulation_template: true, payload_json: true, is_published: true },
    });
    if (!current) throw createAppError("NOT_FOUND", "Activity not found");
    const merged = { ...current, ...body } as ActivityFields;
    const problems = activityProblems(merged);
    if (problems.length) throw createAppError("VALIDATION_ERROR", undefined, { status: 422, details: problems });
    assertPublishable(merged);
    const semantic = ["lesson_id", "skill_id", "type", "question_set", "simulation_template", "payload_json"] as const;
    if (semantic.some((k) => body[k] !== undefined && JSON.stringify(body[k]) !== JSON.stringify(current[k]))) {
      const attempts = await tx.attempts.count({ where: { activity_id: params.activityId } });
      if (attempts)
        throw createAppError("VALIDATION_ERROR", "Activity has attempts; its answer, set, skill and lesson cannot change", { status: 409 });
    }
    if (body.question_set && ["quiz", "diagnostic", "challenge"].includes(body.question_set)) {
      const hints = await tx.activity_hints.count({ where: { activity_id: params.activityId } });
      if (hints)
        throw createAppError("HINTS_NOT_ALLOWED", "Remove the hints first: quiz, diagnostic and challenge questions cannot have hints", { status: 422 });
    }
    await tx.activities.update({ where: { id: params.activityId }, data: toDb(body) as Prisma.activitiesUncheckedUpdateInput });
    // Moving/unpublishing/breaking an activity must not strand its old or new lesson/skill.
    await assertPublishedLessonValid(tx, current.lesson_id);
    await assertPublishedLessonValid(tx, merged.lesson_id);
    await assertPublishedSkillValid(tx, current.skill_id);
    await assertPublishedSkillValid(tx, merged.skill_id);
    await audit(tx, req, "activity.update", { type: "activity", id: params.activityId }, {
      ...body,
      payload_json: body.payload_json ? "(changed)" : undefined,
    });
  });
  sendResponse(res, { data: await adminActivity(params.activityId) });
});

// DELETE /admin/activities/:activityId (409 with dependency counts)
adminActivitiesRouter.delete("/activities/:activityId", validate(activityParams), async (req, res) => {
  const { activityId } = getValid(req, activityParams).params;
  await curriculumTransaction(async (tx) => {
    const activity = await tx.activities.findUnique({ where: { id: activityId }, select: { id: true, lesson_id: true, skill_id: true, question_set: true } });
    if (!activity) throw createAppError("NOT_FOUND", "Activity not found");
    await lockCurriculumRow(tx, "activities", activityId);
    const counts = {
      attempts: await tx.attempts.count({ where: { activity_id: activityId } }),
      recommendation: await tx.recommendation.count({ where: { activity_id: activityId } }),
    };
    const details = Object.entries(counts).filter(([, n]) => n > 0)
      .map(([field, n]) => ({ field, message: `${n} ${field} row(s) reference this activity` }));
    if (details.length)
      throw createAppError("VALIDATION_ERROR", "Activity is in use; unpublish it instead", { status: 409, details });
    await tx.activities.delete({ where: { id: activityId } });
    await assertPublishedLessonValid(tx, activity.lesson_id);
    await assertPublishedSkillValid(tx, activity.skill_id);
    await audit(tx, req, "activity.delete", { type: "activity", id: activityId }, { lesson_id: activity.lesson_id, question_set: activity.question_set });
  });
  res.status(204).end();
});

// PUT /admin/activities/:activityId/hints  (replaces the hints; max 3; none for quiz/diagnostic/challenge)
const setHints = {
  ...activityParams,
  body: z.object({
    hints: z
      .array(z.object({ hint_order: z.number().int().min(1).max(3), hint_text_ar: text(), hint_text_en: text() }))
      .max(3)
      .refine((a) => new Set(a.map((h) => h.hint_order)).size === a.length, { message: "duplicate hint_order" }),
  }),
};
adminActivitiesRouter.put("/activities/:activityId/hints", validate(setHints), async (req, res) => {
  const { params, body } = getValid(req, setHints);
  const data = await curriculumTransaction(async (tx) => {
    const activity = await tx.activities.findUnique({ where: { id: params.activityId }, select: { question_set: true } });
    if (!activity) throw createAppError("NOT_FOUND", "Activity not found");
    if (body.hints.length && ["quiz", "diagnostic", "challenge"].includes(activity.question_set)) {
      throw createAppError("HINTS_NOT_ALLOWED", `Hints are not allowed for ${activity.question_set} questions`, { status: 422 });
    }
    const existing = await tx.activity_hints.findMany({ where: { activity_id: params.activityId }, select: hintSelect });
    const keepOrders = new Set(body.hints.map((h) => h.hint_order));
    for (const old of existing) {
      if (!keepOrders.has(old.hint_order)) {
        const used = await tx.attempt_hints.count({ where: { hint_id: old.id } });
        if (used)
          throw createAppError("VALIDATION_ERROR", "Hint has student usage and cannot be removed", {
            status: 409,
            details: [{ field: "hints", message: `hint ${old.hint_order} was opened ${used} time(s)` }],
          });
        await tx.activity_hints.delete({ where: { id: old.id } });
      }
    }
    // Update in place by hint_order so hint ids (and attempt_hints) survive a re-save.
    for (const h of body.hints) {
      await tx.activity_hints.upsert({
        where: { activity_id_hint_order: { activity_id: params.activityId, hint_order: h.hint_order } },
        create: { activity_id: params.activityId, ...h },
        update: { hint_text_ar: h.hint_text_ar, hint_text_en: h.hint_text_en },
      });
    }
    await audit(tx, req, "activity.hints.set", { type: "activity", id: params.activityId }, { count: body.hints.length });
    return tx.activity_hints.findMany({ where: { activity_id: params.activityId }, select: hintSelect, orderBy: { hint_order: "asc" } });
  });
  sendResponse(res, { data });
});

// PUT /admin/activities/:activityId/misconceptions  (replaces the mappings; trigger_ref = wrong option or action id)
const setMappings = {
  ...activityParams,
  body: z.object({ mappings: z.array(z.object({ misconception_id: idParam, trigger_ref: text(100) })) }),
};
adminActivitiesRouter.put("/activities/:activityId/misconceptions", validate(setMappings), async (req, res) => {
  const { params, body } = getValid(req, setMappings);
  const unique = [...new Map(body.mappings.map((m) => [`${m.misconception_id}|${m.trigger_ref}`, m])).values()];
  await curriculumTransaction(async (tx) => {
    const activity = await tx.activities.findUnique({ where: { id: params.activityId }, select: { skill_id: true, payload_json: true } });
    if (!activity) throw createAppError("NOT_FOUND", "Activity not found");
    const ids = [...new Set(unique.map((m) => m.misconception_id))];
    const found = await tx.misconception.findMany({ where: { id: { in: ids } }, select: { id: true, skill_id: true } });
    const details: { field: string; message: string }[] = [];
    for (const id of ids) {
      const row = found.find((f) => f.id === id);
      if (!row) details.push({ field: "mappings", message: `misconception ${id} does not exist` });
      else if (row.skill_id !== activity.skill_id)
        details.push({ field: "mappings", message: `misconception ${id} belongs to another skill` });
    }
    // trigger_ref must name a wrong option/action in the payload, never the correct answer.
    const payload = (activity.payload_json ?? {}) as Record<string, unknown>;
    const options = Array.isArray(payload.options) ? payload.options : [];
    const wrong = new Set<string>();
    const correct = new Set<string>();
    for (const o of options) {
      if (o && typeof o === "object" && "id" in o) {
        const id = String((o as any).id);
        ((o as any).correct === true ? correct : wrong).add(id);
      }
    }
    const collectActions = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(collectActions);
      if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        for (const k of ["wrong_actions", "misconception_actions"]) {
          const list = o[k];
          if (Array.isArray(list)) for (const a of list) wrong.add(String(typeof a === "object" && a ? (a as any).id ?? a : a));
        }
        Object.values(o).forEach(collectActions);
      }
    };
    collectActions(payload);
    for (const m of unique) {
      if (correct.has(m.trigger_ref))
        details.push({ field: "mappings", message: `trigger_ref ${m.trigger_ref} is the correct answer` });
      else if (wrong.size && !wrong.has(m.trigger_ref))
        details.push({ field: "mappings", message: `trigger_ref ${m.trigger_ref} is not a wrong option or action of this activity` });
      else if (!wrong.size)
        details.push({ field: "mappings", message: `trigger_ref ${m.trigger_ref} cannot be verified: activity has no wrong options or actions` });
    }
    if (details.length) throw createAppError("VALIDATION_ERROR", undefined, { status: 422, details });
    await tx.activity_misconception.deleteMany({ where: { activity_id: params.activityId } });
    if (unique.length) await tx.activity_misconception.createMany({ data: unique.map((m) => ({ activity_id: params.activityId, ...m })) });
    await audit(tx, req, "activity.misconceptions.set", { type: "activity", id: params.activityId }, { mappings: unique });
  });
  sendResponse(res, { data: (await adminActivity(params.activityId)).misconceptions });
});

/* ───────────────────────── Misconceptions ───────────────────────── */

const misconceptionBody = z.object({
  skill_id: idParam,
  code: text(50),
  description_ar: text(),
  description_en: text(),
});

// GET /admin/misconceptions?skillId&page&limit
const listMisconceptions = { query: paginationQuery.extend({ skillId: idParam.optional() }) };
adminActivitiesRouter.get("/misconceptions", validate(listMisconceptions), async (req, res) => {
  const q = getValid(req, listMisconceptions).query;
  const where = q.skillId ? { skill_id: q.skillId } : {};
  const [total, data] = await Promise.all([
    prisma.misconception.count({ where }),
    prisma.misconception.findMany({ where, select: misconceptionSelect, orderBy: [{ skill_id: "asc" }, { code: "asc" }], ...toSkipTake(q) }),
  ]);
  sendResponse(res, { data, meta: toPageMeta(q, total) });
});

// POST /admin/misconceptions
const createMisconception = { body: misconceptionBody };
adminActivitiesRouter.post("/misconceptions", validate(createMisconception), async (req, res) => {
  const body = getValid(req, createMisconception).body;
  const data = await curriculumTransaction(async (tx) => {
    const row = await tx.misconception.create({ data: body, select: misconceptionSelect });
    await audit(tx, req, "misconception.create", { type: "misconception", id: row.id }, body);
    return row;
  });
  sendResponse(res, { status: 201, data });
});

// PATCH /admin/misconceptions/:misconceptionId
const misconceptionParams = idParams("misconceptionId");
const updateMisconception = { ...misconceptionParams, body: patchOf(misconceptionBody) };
adminActivitiesRouter.patch("/misconceptions/:misconceptionId", validate(updateMisconception), async (req, res) => {
  const { params, body } = getValid(req, updateMisconception);
  const data = await curriculumTransaction(async (tx) => {
    const current = await tx.misconception.findUnique({ where: { id: params.misconceptionId }, select: { skill_id: true } });
    if (!current) throw createAppError("NOT_FOUND", "Misconception not found");
    if (body.skill_id !== undefined && body.skill_id !== current.skill_id) {
      const [mapped, gaps, attempts] = await Promise.all([
        tx.activity_misconception.count({ where: { misconception_id: params.misconceptionId } }),
        tx.learning_gap.count({ where: { misconception_id: params.misconceptionId } }),
        tx.attempt_misconception.count({ where: { misconception_id: params.misconceptionId } }),
      ]);
      if (mapped + gaps + attempts > 0)
        throw createAppError("VALIDATION_ERROR", "Misconception is in use and cannot move to another skill", { status: 409 });
    }
    const row = await tx.misconception.update({ where: { id: params.misconceptionId }, data: body, select: misconceptionSelect });
    await audit(tx, req, "misconception.update", { type: "misconception", id: row.id }, body);
    return row;
  });
  sendResponse(res, { data });
});

// DELETE /admin/misconceptions/:misconceptionId (409 with dependency counts)
adminActivitiesRouter.delete("/misconceptions/:misconceptionId", validate(misconceptionParams), async (req, res) => {
  const { misconceptionId } = getValid(req, misconceptionParams).params;
  await curriculumTransaction(async (tx) => {
    const row = await tx.misconception.findUnique({ where: { id: misconceptionId }, select: { code: true } });
    if (!row) throw createAppError("NOT_FOUND", "Misconception not found");
    await lockCurriculumRow(tx, "misconception", misconceptionId);
    const counts = {
      attempt_misconception: await tx.attempt_misconception.count({ where: { misconception_id: misconceptionId } }),
      learning_gap: await tx.learning_gap.count({ where: { misconception_id: misconceptionId } }),
      activity_misconception: await tx.activity_misconception.count({ where: { misconception_id: misconceptionId } }),
    };
    const details = Object.entries(counts).filter(([, n]) => n > 0)
      .map(([field, n]) => ({ field, message: `${n} ${field} row(s) reference this misconception` }));
    if (details.length)
      throw createAppError("VALIDATION_ERROR", "Misconception is in use", { status: 409, details });
    await tx.misconception.delete({ where: { id: misconceptionId } });
    await audit(tx, req, "misconception.delete", { type: "misconception", id: misconceptionId }, { code: row.code });
  });
  res.status(204).end();
});
