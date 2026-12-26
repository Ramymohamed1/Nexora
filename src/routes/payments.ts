import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "../../generated/prisma/client";
import { createAppError } from "../lib/errors";
import { logger } from "../lib/logger";
import { notifyUser } from "../lib/notify";
import { hmacSecret } from "../lib/payments";
import { verifyTransactionHmac } from "../lib/payments/paymob";
import { addPeriod, CURRENCY, PRICE_CENTS, type Plan } from "../lib/plans";
import { prisma } from "../lib/prisma";
import { sendResponse } from "../lib/response";

export const paymentsRouter = Router();

/** The fields of Paymob's transaction callback that we use. Everything else is ignored. */
const transactionSchema = z.object({
  id: z.union([z.number(), z.string()]),
  success: z.boolean(),
  pending: z.boolean(),
  amount_cents: z.number().int(),
  currency: z.string(),
  error_occured: z.boolean().optional(),
  is_refunded: z.boolean().optional(),
  is_voided: z.boolean().optional(),
  order: z.object({ id: z.union([z.number(), z.string()]) }),
  source_data: z.object({ type: z.string().optional(), sub_type: z.string().optional() }).partial().optional(),
  data: z.object({ message: z.string().optional() }).partial().optional(),
});

const ok = (res: Parameters<typeof sendResponse>[0]) => sendResponse(res, { data: { received: true } });

// POST /payments/webhook?hmac=...  — called by Paymob only, never with a user token.
// Verify the signature first: if it is wrong, nothing is read or recorded.
paymentsRouter.post("/webhook", async (req, res) => {
  const body = req.body as { type?: unknown; obj?: unknown } | undefined;
  const hmac = typeof req.query.hmac === "string" ? req.query.hmac : undefined;
  if (!body?.obj || !verifyTransactionHmac(body.obj, hmac, hmacSecret())) {
    throw createAppError("INVALID_SIGNATURE");
  }
  if (body.type !== "TRANSACTION") return ok(res); // other event types are not used

  const parsed = transactionSchema.safeParse(body.obj);
  if (!parsed.success) throw createAppError("VALIDATION_ERROR", "Unexpected transaction payload");
  const tx = parsed.data;
  if (tx.pending) return ok(res); // not final yet; Paymob sends another callback when it is

  const eventId = `paymob_txn_${tx.id}`;
  const sub = await prisma.subscription.findFirst({
    where: { provider_ref: String(tx.order.id) },
    select: { id: true, student_id: true, parent_id: true, plan: true, status: true, renews_at: true,
      parent_profile: { select: { user_id: true } }, student_profile: { select: { display_name: true } } },
  });
  if (!sub) {
    // Answer 200 so the provider stops retrying, but keep a trace for support.
    logger.warn({ orderId: String(tx.order.id), eventId }, "payment webhook for an unknown order");
    return ok(res);
  }

  const plan = sub.plan as Plan;
  const amountOk = tx.amount_cents === PRICE_CENTS[plan] && tx.currency.toUpperCase() === CURRENCY;
  const paid = tx.success && amountOk && !tx.is_refunded && !tx.is_voided;
  const payload: Prisma.InputJsonValue = {
    order_id: String(tx.order.id),
    transaction_id: String(tx.id),
    method: tx.source_data?.type ?? null,
    plan,
    is_renewal: sub.status !== "pending",
    ...(tx.success ? {} : { error: tx.data?.message ?? "payment failed" }),
    ...(tx.success && !amountOk ? { error: `amount ${tx.amount_cents} ${tx.currency} does not match the ${plan} price` } : {}),
  };

  let applied = false; // true once Premium was really opened or extended by this event
  try {
    await prisma.$transaction(async (db) => {
      // provider_event_id is UNIQUE: the same message delivered twice is recorded once.
      await db.payment_event.create({
        data: {
          subscription_id: sub.id,
          provider: "paymob",
          provider_event_id: eventId,
          event_type: paid ? "payment.succeeded" : tx.success ? "payment.amount_mismatch" : "payment.failed",
          success: paid,
          amount_cents: tx.amount_cents,
          currency: tx.currency.toUpperCase(),
          payload,
        },
      });
      if (!paid) return; // a failed first payment stays pending, and later expires

      const now = new Date();
      if (sub.status === "pending" || sub.status === "expired") {
        // A late payment for an old checkout only counts if the student has no other paid subscription.
        const other = await db.subscription.count({ where: { student_id: sub.student_id, id: { not: sub.id }, status: { in: ["active", "cancelled"] } } });
        if (other > 0) {
          logger.warn({ subscriptionId: sub.id, eventId }, "payment for a subscription that was replaced; needs a refund");
          return;
        }
        await db.subscription.update({ where: { id: sub.id }, data: { status: "active", renews_at: addPeriod(now, plan), cancelled_at: null } });
        applied = true;
      } else {
        // Renewal: extend from the current end date (or from now if it already passed).
        const from = sub.renews_at && sub.renews_at > now ? sub.renews_at : now;
        await db.subscription.update({ where: { id: sub.id }, data: { renews_at: addPeriod(from, plan) } });
        applied = true;
      }
      // The child's open "please get me Premium" request is answered by this payment.
      if (applied) {
        await db.premium_request.updateMany({
          where: { student_id: sub.student_id, status: "pending" },
          data: { status: "accepted", responded_at: now, responded_by: sub.parent_id ?? undefined },
        });
      }
    });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "P2002") return ok(res); // duplicate delivery
    throw err;
  }
  await notifyPayer(sub, plan, tx.amount_cents, tx.currency.toUpperCase(), applied ? "payment_received" : tx.success ? null : "payment_failed", eventId);
  ok(res);
});

/** Tells the parent who paid (notification centre). Called after the payment was recorded; never throws. */
async function notifyPayer(
  sub: { id: number; student_id: number; parent_profile: { user_id: number } | null; student_profile: { display_name: string } },
  plan: Plan, amountCents: number, currency: string, type: "payment_received" | "payment_failed" | null, eventId: string,
) {
  if (!type || !sub.parent_profile) return;
  const name = sub.student_profile.display_name;
  const amount = `${(amountCents / 100).toLocaleString("en-US")} ${currency}`;
  const planEn = plan === "annual" ? "yearly" : "monthly";
  const planAr = plan === "annual" ? "السنوي" : "الشهري";
  const fresh = await prisma.subscription.findUnique({ where: { id: sub.id }, select: { renews_at: true } });
  const renews = fresh?.renews_at?.toISOString().slice(0, 10);
  await notifyUser(sub.parent_profile.user_id, sub.student_id, type,
    type === "payment_received"
      ? { title_en: `Payment received: ${amount}`, title_ar: `تم استلام الدفع: ${amount}`,
          body_en: `Premium (${planEn}) for ${name}${renews ? `, renews on ${renews}` : ""}.`,
          body_ar: `الاشتراك ${planAr} لـ ${name}${renews ? `، يتجدد في ${renews}` : ""}.`,
          data: { subscription_id: sub.id }, dedupe_key: eventId }
      : { title_en: "Payment did not go through", title_ar: "لم يتم الدفع",
          body_en: `The payment for ${name}'s Premium (${planEn}) failed. You can try again from Subscriptions.`,
          body_ar: `فشل دفع اشتراك ${name} ${planAr}. يمكنك المحاولة مرة أخرى من صفحة الاشتراكات.`,
          data: { subscription_id: sub.id }, dedupe_key: eventId });
}
