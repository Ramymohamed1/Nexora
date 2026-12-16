import { Router } from "express";
import { z } from "zod";
import { createAppError } from "../lib/errors";
import { createCheckout, providerName } from "../lib/payments";
import { CURRENCY, PRICE_CENTS } from "../lib/plans";
import { prisma } from "../lib/prisma";
import { sendResponse } from "../lib/response";
import { idParam } from "../lib/schema";
import { requireAuth } from "../middlewares/auth";
import { getValid, validate } from "../middlewares/validate";

export const subscriptionsRouter = Router();

export const subscriptionSelect = {
  id: true, student_id: true, parent_id: true, plan: true, status: true, started_at: true,
  renews_at: true, cancelled_at: true, payment_provider: true, provider_ref: true,
} as const;

/** The caller's parent profile (with name/email/phone for the payment page). */
async function parentOf(userId: number) {
  const parent = await prisma.parent_profile.findUnique({
    where: { user_id: userId },
    select: { id: true, display_name: true, phone: true, users: { select: { email: true } } },
  });
  if (!parent) throw createAppError("FORBIDDEN", "This account has no parent profile");
  return parent;
}

/** Student ids this parent may manage: active links only. */
async function linkedStudentIds(parentId: number) {
  const links = await prisma.parent_student_link.findMany({ where: { parent_id: parentId, status: "active" }, select: { student_id: true } });
  return links.map((l) => l.student_id);
}

async function assertLinked(parentId: number, studentId: number) {
  const link = await prisma.parent_student_link.findFirst({ where: { parent_id: parentId, student_id: studentId, status: "active" }, select: { id: true } });
  if (!link) throw createAppError("NOT_LINKED");
}

/** A subscription the caller may see: the student's own, or one of a linked child. Others look like 404. */
async function visibleSubscription(user: NonNullable<Express.Request["user"]>, subscriptionId: number) {
  const sub = await prisma.subscription.findUnique({ where: { id: subscriptionId }, select: subscriptionSelect });
  if (!sub) throw createAppError("NOT_FOUND", "Subscription not found");
  if (user.role === "student") {
    const me = await prisma.student_profile.findUnique({ where: { user_id: user.id }, select: { id: true } });
    if (me?.id !== sub.student_id) throw createAppError("NOT_FOUND", "Subscription not found");
  } else {
    const parent = await parentOf(user.id);
    if (!(await linkedStudentIds(parent.id)).includes(sub.student_id)) throw createAppError("NOT_FOUND", "Subscription not found");
  }
  return sub;
}

// GET /subscriptions  (parent: linked children's subscriptions; student: own)
subscriptionsRouter.get("/", requireAuth("parent", "student"), async (req, res) => {
  let studentIds: number[];
  if (req.user!.role === "student") {
    const me = await prisma.student_profile.findUnique({ where: { user_id: req.user!.id }, select: { id: true } });
    studentIds = me ? [me.id] : [];
  } else {
    studentIds = await linkedStudentIds((await parentOf(req.user!.id)).id);
  }
  const data = await prisma.subscription.findMany({
    where: { student_id: { in: studentIds } },
    select: subscriptionSelect,
    orderBy: [{ started_at: "desc" }, { id: "desc" }],
  });
  sendResponse(res, { data });
});

// POST /subscriptions  (parent) — start a new subscription, or reactivate a cancelled one that is still paid.
const createBody = { body: z.object({ student_id: idParam, plan: z.enum(["monthly", "annual"]) }) };
subscriptionsRouter.post("/", requireAuth("parent"), validate(createBody), async (req, res) => {
  const { student_id, plan } = getValid(req, createBody).body;
  const parent = await parentOf(req.user!.id);
  await assertLinked(parent.id, student_id);
  const now = new Date();

  const current = await prisma.subscription.findFirst({
    where: { student_id, status: { in: ["active", "cancelled"] } },
    select: { id: true, status: true, renews_at: true },
  });
  if (current?.status === "active" && current.renews_at && current.renews_at > now) {
    throw createAppError("SUBSCRIPTION_ALREADY_ACTIVE");
  }
  if (current?.status === "cancelled" && current.renews_at && current.renews_at > now) {
    // Reactivation: same row, no payment now; the next charge is at renews_at as usual.
    await prisma.subscription.update({ where: { id: current.id }, data: { status: "active", cancelled_at: null } });
    return sendResponse(res, { status: 201, data: { subscription_id: current.id, checkout_url: null, reactivated: true } });
  }

  // Anything left over is no longer paid: close it so the new one can become active later.
  // Older unpaid checkouts are closed too, so only the newest payment page can activate Premium.
  await prisma.subscription.updateMany({
    where: { student_id, OR: [{ status: { in: ["active", "cancelled"] } }, { status: "pending" }] },
    data: { status: "expired" },
  });

  const sub = await prisma.subscription.create({
    data: { student_id, parent_id: parent.id, plan, status: "pending", payment_provider: providerName() },
    select: { id: true },
  });
  let checkout;
  try {
    checkout = await createCheckout({
      subscriptionId: sub.id,
      plan,
      amountCents: PRICE_CENTS[plan],
      currency: CURRENCY,
      payer: { name: parent.display_name, email: parent.users.email, phone: parent.phone },
    });
  } catch (err) {
    await prisma.subscription.update({ where: { id: sub.id }, data: { status: "expired" } });
    throw err;
  }
  await prisma.subscription.update({ where: { id: sub.id }, data: { provider_ref: checkout.providerRef } });
  sendResponse(res, { status: 201, data: { subscription_id: sub.id, checkout_url: checkout.checkoutUrl, reactivated: false } });
});

// GET /subscriptions/:subscriptionId
const subParams = { params: z.object({ subscriptionId: idParam }) };
subscriptionsRouter.get("/:subscriptionId", requireAuth("parent", "student"), validate(subParams), async (req, res) => {
  const { subscriptionId } = getValid(req, subParams).params;
  sendResponse(res, { data: await visibleSubscription(req.user!, subscriptionId) });
});

// POST /subscriptions/:subscriptionId/cancel  (parent) — Premium stays open until renews_at (now the end date).
subscriptionsRouter.post("/:subscriptionId/cancel", requireAuth("parent"), validate(subParams), async (req, res) => {
  const { subscriptionId } = getValid(req, subParams).params;
  const sub = await visibleSubscription(req.user!, subscriptionId);
  if (sub.status !== "active") {
    throw createAppError("VALIDATION_ERROR", `Only an active subscription can be cancelled (this one is ${sub.status})`);
  }
  const data = await prisma.subscription.update({
    where: { id: subscriptionId },
    data: { status: "cancelled", cancelled_at: new Date() },
    select: subscriptionSelect,
  });
  sendResponse(res, { data });
});

// POST /subscriptions/:subscriptionId/renew  (parent) — a new payment page; renews_at moves only after the webhook.
subscriptionsRouter.post("/:subscriptionId/renew", requireAuth("parent"), validate(subParams), async (req, res) => {
  const { subscriptionId } = getValid(req, subParams).params;
  const sub = await visibleSubscription(req.user!, subscriptionId);
  if (sub.status !== "active") throw createAppError("VALIDATION_ERROR", "Subscription is not active", { status: 409 });
  const parent = await parentOf(req.user!.id);
  const plan = sub.plan as keyof typeof PRICE_CENTS;
  const checkout = await createCheckout({
    subscriptionId,
    plan,
    amountCents: PRICE_CENTS[plan],
    currency: CURRENCY,
    payer: { name: parent.display_name, email: parent.users.email, phone: parent.phone },
  });
  // A renewal opens a new provider order, so the webhook is matched by the new reference.
  await prisma.subscription.update({ where: { id: subscriptionId }, data: { provider_ref: checkout.providerRef } });
  sendResponse(res, { data: { subscription_id: subscriptionId, checkout_url: checkout.checkoutUrl, reactivated: false } });
});
