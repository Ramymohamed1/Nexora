import express, { Router } from "express";
import { prisma } from "../lib/prisma";
import { hmacSecret } from "../lib/payments";
import { transactionHmac } from "../lib/payments/paymob";
import { PRICE_CENTS, type Plan } from "../lib/plans";

/**
 * Local test checkout page for PAYMENT_PROVIDER=mock (development only; env refuses mock in production).
 * It stands in for Paymob's page: "Pay" or "Fail" sends a correctly signed Paymob-style webhook
 * to our own /api/v1/payments/webhook, so the whole flow runs exactly like with Paymob, with no real money.
 */
export const devCheckoutRouter = Router();
devCheckoutRouter.use(express.urlencoded({ extended: false, limit: "2kb" }));

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;max-width:420px;margin:60px auto;padding:0 16px;color:#1f2937}
.card{border:1px solid #e5e7eb;border-radius:12px;padding:24px}.tag{display:inline-block;background:#fef3c7;color:#92400e;border-radius:6px;padding:2px 8px;font-size:12px}
button{font-size:16px;padding:10px 18px;border-radius:8px;border:0;margin-right:8px;cursor:pointer}.pay{background:#4f46e5;color:#fff}.fail{background:#e5e7eb}</style></head>
<body><div class="card"><span class="tag">TEST CHECKOUT — no real payment</span>${body}</div></body></html>`;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

devCheckoutRouter.get("/mock-checkout/:ref", async (req, res) => {
  const sub = await prisma.subscription.findFirst({ where: { provider_ref: req.params.ref }, select: { id: true, plan: true, status: true } });
  if (!sub) return res.status(404).send(page("Not found", "<h2>Unknown payment</h2>"));
  const egp = PRICE_CENTS[sub.plan as Plan] / 100;
  res.send(
    page(
      "Nexora test checkout",
      `<h2>Nexora Premium — ${esc(sub.plan)}</h2><p>Amount: <b>${egp.toLocaleString("en")} EGP</b></p>
<p>Subscription #${sub.id} (status: ${esc(sub.status)})</p>
<form method="post"><button class="pay" name="result" value="pay">Pay</button><button class="fail" name="result" value="fail">Fail</button></form>`,
    ),
  );
});

devCheckoutRouter.post("/mock-checkout/:ref", async (req, res) => {
  const sub = await prisma.subscription.findFirst({ where: { provider_ref: req.params.ref }, select: { id: true, plan: true } });
  if (!sub) return res.status(404).send(page("Not found", "<h2>Unknown payment</h2>"));
  const success = req.body?.result === "pay";
  const txId = Date.now();
  const obj = {
    id: txId, pending: false, success, amount_cents: PRICE_CENTS[sub.plan as Plan], currency: "EGP",
    created_at: new Date().toISOString(), error_occured: !success, has_parent_transaction: false, integration_id: 0,
    is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false,
    order: { id: req.params.ref }, owner: 0, source_data: { pan: "0000", sub_type: "MasterCard", type: "card" },
    data: success ? {} : { message: "Test card declined" },
  };
  const hmac = transactionHmac(obj, hmacSecret());
  const port = req.socket.localPort; // this same server
  const r = await fetch(`http://127.0.0.1:${port}/api/v1/payments/webhook?hmac=${hmac}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "TRANSACTION", obj }),
  });
  const after = await prisma.subscription.findUnique({ where: { id: sub.id }, select: { status: true, renews_at: true } });
  res.send(
    page(
      success ? "Payment done" : "Payment failed",
      `<h2>${success ? "Payment succeeded" : "Payment failed"}</h2>
<p>Webhook answered HTTP ${r.status}.</p><p>Subscription #${sub.id}: <b>${esc(after?.status ?? "?")}</b>${after?.renews_at ? `, Premium until ${after.renews_at.toISOString().slice(0, 10)}` : ""}</p>
<p>You can close this page and return to the app.</p>`,
    ),
  );
});
