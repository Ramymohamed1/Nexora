import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "../../generated/prisma/client";
import { certificateSerial } from "../lib/certificates";
import { createAppError } from "../lib/errors";
import { paginationQuery, toPageMeta, toSkipTake } from "../lib/pagination";
import { assertLinked, linkedStudentIds, parentOf } from "../lib/parentAccess";
import { prisma } from "../lib/prisma";
import { localToday, monthlyReport, recentActivity, reportMonths, weeklySummary } from "../lib/reports";
import { sendResponse } from "../lib/response";
import { idParam } from "../lib/schema";
import { DEFAULT_SETTINGS, SETTING_KEYS, settingsOf } from "../lib/settings";
import { requireAuth } from "../middlewares/auth";
import { getValid, validate } from "../middlewares/validate";

/** Parent website extras: settings, weekly summary, monthly reports, certificates, billing, premium requests. */
export const parentPortalRouter = Router();
parentPortalRouter.use(requireAuth("parent"));

const studentParams = { params: z.object({ studentId: idParam }) };
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const MONTH = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "YYYY-MM");

// ---------- Settings (profile: Notifications + Privacy & Safety) ----------
parentPortalRouter.get("/settings", async (req, res) => {
  const parent = await parentOf(req.user!.id);
  sendResponse(res, { data: await settingsOf(parent.id) });
});

const settingsBody = {
  body: z.object(Object.fromEntries(SETTING_KEYS.map((k) => [k, z.boolean().optional()]))).strict()
    .refine((b) => Object.keys(b).length > 0, "Send at least one setting"),
};
parentPortalRouter.patch("/settings", validate(settingsBody), async (req, res) => {
  const parent = await parentOf(req.user!.id);
  const changes = getValid(req, settingsBody).body as Partial<Record<(typeof SETTING_KEYS)[number], boolean>>;
  await prisma.parent_settings.upsert({
    where: { parent_id: parent.id },
    create: { parent_id: parent.id, ...DEFAULT_SETTINGS, ...changes },
    update: { ...changes, updated_at: new Date() },
  });
  sendResponse(res, { data: await settingsOf(parent.id) });
});

// ---------- Weekly summary (dashboard cards + "Learning time - this week" chart) ----------
const weeklySchema = { ...studentParams, query: z.object({ date: DATE.optional() }) };
parentPortalRouter.get("/students/:studentId/weekly-summary", validate(weeklySchema), async (req, res) => {
  const { params: { studentId }, query } = getValid(req, weeklySchema);
  const parent = await parentOf(req.user!.id);
  await assertLinked(parent.id, studentId);
  const [summary, settings] = await Promise.all([weeklySummary(studentId, query.date), settingsOf(parent.id)]);
  // "Show recent activity" off = the parent chose not to see the activity list.
  const recent = settings.show_recent_activity ? await recentActivity(studentId) : null;
  sendResponse(res, { data: { ...summary, recent_activity: recent } });
});

// ---------- Monthly reports ----------
parentPortalRouter.get("/students/:studentId/reports", validate(studentParams), async (req, res) => {
  const { studentId } = getValid(req, studentParams).params;
  const parent = await parentOf(req.user!.id);
  const link = await assertLinked(parent.id, studentId);
  const today = await localToday();
  const months = reportMonths(link.confirmed_at ?? link.created_at, today);
  sendResponse(res, { data: months.map((month) => ({ month, is_partial: month === today.slice(0, 7) })) });
});

const reportSchema = { params: z.object({ studentId: idParam, month: MONTH }) };
parentPortalRouter.get("/students/:studentId/reports/:month", validate(reportSchema), async (req, res) => {
  const { studentId, month } = getValid(req, reportSchema).params;
  const parent = await parentOf(req.user!.id);
  await assertLinked(parent.id, studentId);
  if (month > (await localToday()).slice(0, 7)) throw createAppError("VALIDATION_ERROR", "This month has not started yet");
  const student = await prisma.student_profile.findUnique({ where: { id: studentId }, select: { id: true, display_name: true, xp_points: true } });
  sendResponse(res, { data: { student, ...(await monthlyReport(studentId, month)) } });
});

// ---------- Certificates ----------
parentPortalRouter.get("/students/:studentId/certificates", validate(studentParams), async (req, res) => {
  const { studentId } = getValid(req, studentParams).params;
  const parent = await parentOf(req.user!.id);
  await assertLinked(parent.id, studentId);
  const rows = await prisma.certificate.findMany({ where: { student_id: studentId }, orderBy: { issued_at: "desc" } });
  sendResponse(res, { data: rows.map((c) => ({ ...c, serial: certificateSerial(c.id) })) });
});

// ---------- Billing history and receipts (payments this parent made) ----------
const PLAN_NAME: Record<string, { en: string; ar: string }> = {
  monthly: { en: "Premium (monthly)", ar: "بريميوم (شهري)" },
  annual: { en: "Premium (yearly)", ar: "بريميوم (سنوي)" },
};
const receiptNo = (id: bigint) => `NXR-${String(id).padStart(6, "0")}`;
const payState = (e: { success: boolean; event_type: string }) =>
  e.success ? "paid" : e.event_type === "payment.amount_mismatch" ? "review" : "failed";

const billingSchema = { query: paginationQuery.extend({ studentId: idParam.optional() }) };
parentPortalRouter.get("/payments", validate(billingSchema), async (req, res) => {
  const q = getValid(req, billingSchema).query;
  const parent = await parentOf(req.user!.id);
  const where: Prisma.payment_eventWhereInput = {
    subscription: { parent_id: parent.id, ...(q.studentId ? { student_id: q.studentId } : {}) },
  };
  const [rows, total] = await Promise.all([
    prisma.payment_event.findMany({
      where, orderBy: [{ created_at: "desc" }, { id: "desc" }], ...toSkipTake(q),
      select: { id: true, created_at: true, success: true, event_type: true, amount_cents: true, currency: true, payload: true,
        subscription: { select: { id: true, plan: true, student_profile: { select: { id: true, display_name: true } } } } },
    }),
    prisma.payment_event.count({ where }),
  ]);
  const data = rows.map((e) => {
    const p = (e.payload ?? {}) as Record<string, unknown>;
    return {
      id: Number(e.id),
      date: e.created_at,
      description_en: PLAN_NAME[e.subscription.plan]?.en ?? e.subscription.plan,
      description_ar: PLAN_NAME[e.subscription.plan]?.ar ?? e.subscription.plan,
      plan: e.subscription.plan,
      student: { id: e.subscription.student_profile.id, display_name: e.subscription.student_profile.display_name },
      subscription_id: e.subscription.id,
      amount_cents: e.amount_cents,
      currency: e.currency,
      status: payState(e),
      method: (p.method as string | null) ?? null,
      is_renewal: Boolean(p.is_renewal),
      receipt_available: e.success,
    };
  });
  sendResponse(res, { data, meta: toPageMeta(q, total) });
});

const paymentParams = { params: z.object({ paymentId: z.coerce.bigint().positive() }) };
parentPortalRouter.get("/payments/:paymentId/receipt", validate(paymentParams), async (req, res) => {
  const { paymentId } = getValid(req, paymentParams).params;
  const parent = await parentOf(req.user!.id);
  const e = await prisma.payment_event.findFirst({
    where: { id: paymentId, success: true, subscription: { parent_id: parent.id } },
    select: { id: true, created_at: true, amount_cents: true, currency: true, payload: true, provider: true,
      subscription: { select: { id: true, plan: true, status: true, renews_at: true, student_profile: { select: { id: true, display_name: true } } } } },
  });
  if (!e) throw createAppError("NOT_FOUND", "Receipt not found"); // failed payments have no receipt
  const p = (e.payload ?? {}) as Record<string, unknown>;
  sendResponse(res, {
    data: {
      receipt_no: receiptNo(e.id),
      payment_id: Number(e.id),
      paid_at: e.created_at,
      payer: { name: parent.display_name, email: parent.users.email },
      student: e.subscription.student_profile,
      plan: e.subscription.plan,
      description_en: PLAN_NAME[e.subscription.plan]?.en ?? e.subscription.plan,
      description_ar: PLAN_NAME[e.subscription.plan]?.ar ?? e.subscription.plan,
      amount_cents: e.amount_cents,
      currency: e.currency,
      method: (p.method as string | null) ?? null,
      provider: e.provider,
      payment_reference: (p.transaction_id as string | undefined) ?? null,
      order_reference: (p.order_id as string | undefined) ?? null,
      subscription_status: e.subscription.status,
      renews_at: e.subscription.renews_at,
    },
  });
});

// ---------- Premium requests from children ----------
const prSelect = {
  id: true, student_id: true, lesson_id: true, status: true, created_at: true, responded_at: true,
  student_profile: { select: { display_name: true } }, lesson: { select: { unit: true, title_en: true, title_ar: true } },
} as const;

const prListSchema = { query: z.object({ status: z.enum(["pending", "accepted", "dismissed", "all"]).default("pending") }) };
parentPortalRouter.get("/premium-requests", validate(prListSchema), async (req, res) => {
  const { status } = getValid(req, prListSchema).query;
  const parent = await parentOf(req.user!.id);
  const ids = await linkedStudentIds(parent.id);
  const rows = await prisma.premium_request.findMany({
    where: { student_id: { in: ids }, ...(status === "all" ? {} : { status }) },
    select: prSelect, orderBy: { created_at: "desc" }, take: 50,
  });
  sendResponse(res, { data: rows });
});

const prParams = { params: z.object({ requestId: idParam }) };
parentPortalRouter.post("/premium-requests/:requestId/dismiss", validate(prParams), async (req, res) => {
  const { requestId } = getValid(req, prParams).params;
  const parent = await parentOf(req.user!.id);
  const r = await prisma.premium_request.findUnique({ where: { id: requestId }, select: { id: true, student_id: true, status: true } });
  if (!r || !(await linkedStudentIds(parent.id)).includes(r.student_id)) throw createAppError("NOT_FOUND", "Request not found");
  if (r.status !== "pending") throw createAppError("VALIDATION_ERROR", `This request is already ${r.status}`, { status: 409 });
  const row = await prisma.premium_request.update({
    where: { id: r.id }, data: { status: "dismissed", responded_at: new Date(), responded_by: parent.id }, select: prSelect,
  });
  sendResponse(res, { data: row });
});
