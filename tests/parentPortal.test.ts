/**
 * Integration tests for the parent-portal extras. They need a THROWAWAY database:
 *   createdb nexora_pp_test && DATABASE_URL=.../nexora_pp_test npx prisma migrate deploy
 *   npx tsx --test tests/parentPortal.test.ts
 * The test refuses to run unless the database name ends with "_test" (it deletes rows).
 */
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import jwt from "jsonwebtoken";
import { env } from "../src/config/env";
import { createApp } from "../src/app";
import { issueUnitCertificateIfComplete } from "../src/lib/certificates";
import { hmacSecret } from "../src/lib/payments";
import { transactionHmac } from "../src/lib/payments/paymob";
import { prisma } from "../src/lib/prisma";

const dbName = new URL(env.DATABASE_URL).pathname.slice(1);
if (!dbName.endsWith("_test")) throw new Error(`Refusing to run against "${dbName}": use a *_test database`);

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
const token = (userId: number, role: string) => jwt.sign({ role, scope: "full" }, env.JWT_ACCESS_SECRET, { subject: String(userId), algorithm: "HS256", expiresIn: "10m" });
async function call(method: string, path: string, tok?: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const ids: Record<string, number> = {};
let parentTok = "", otherParentTok = "", studentTok = "", stranger = "";

before(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE users, domains, achievement RESTART IDENTITY CASCADE`);
  const mk = async (username: string, role: string, email: string | null) =>
    (await prisma.users.create({ data: { username, role, email, password_hash: "x" } })).id;
  const pUser = await mk("mohamed", "parent", "mohamed@example.com");
  const p2User = await mk("mona_mum", "parent", "mona@example.com");
  const p3User = await mk("stranger", "parent", "stranger@example.com");
  const sUser = await mk("ahmed12", "student", null);
  ids.parent = (await prisma.parent_profile.create({ data: { user_id: pUser, display_name: "Mohamed" } })).id;
  ids.parent2 = (await prisma.parent_profile.create({ data: { user_id: p2User, display_name: "Mona" } })).id;
  await prisma.parent_profile.create({ data: { user_id: p3User, display_name: "Stranger" } });
  ids.student = (await prisma.student_profile.create({ data: { user_id: sUser, display_name: "Ahmed", birth_date: new Date("2014-03-01") } })).id;
  const linkedAt = new Date("2026-11-11T10:00:00Z");
  for (const parent_id of [ids.parent, ids.parent2]) {
    await prisma.parent_student_link.create({ data: { parent_id, student_id: ids.student, status: "active", confirmed_at: linkedAt, created_at: linkedAt } });
  }
  // parent 2 switched off lesson/badge notifications
  await prisma.parent_settings.create({ data: { parent_id: ids.parent2, notify_achievements: false } });

  const d = await prisma.domains.create({ data: { code: "HW", title_en: "Hardware", title_ar: "العتاد" } });
  ids.domain = d.id;
  const c = await prisma.competencies.create({ data: { domain_id: d.id, title_en: "C1", title_ar: "C1" } });
  const sk = await prisma.skills.create({ data: { competency_id: c.id, code: "HW-S1", title_en: "Parts inside a computer", title_ar: "مكونات" } });
  const l1 = await prisma.lesson.create({ data: { domain_id: d.id, unit: "1.1", code: "HW-01", title_en: "L1", title_ar: "د1", is_published: true } });
  const l2 = await prisma.lesson.create({ data: { domain_id: d.id, unit: "1.1", code: "HW-02", title_en: "L2", title_ar: "د2", is_published: true } });
  const l3 = await prisma.lesson.create({ data: { domain_id: d.id, unit: "1.3", code: "HW-15", title_en: "Premium lesson", title_ar: "درس", is_published: true, is_premium: true } });
  Object.assign(ids, { l1: l1.id, l2: l2.id, l3: l3.id, skill: sk.id });
  const quiz = await prisma.activities.create({ data: { lesson_id: l1.id, skill_id: sk.id, type: "single_choice", question_set: "quiz", is_published: true } });
  // learning this week: two attempts of 30 and 20 minutes
  await prisma.attempts.createMany({ data: [
    { student_id: ids.student, activity_id: quiz.id, attempt_number: 1, time_spent_sec: 1800, is_correct: true },
    { student_id: ids.student, activity_id: quiz.id, attempt_number: 2, time_spent_sec: 1200, is_correct: true },
  ] });
  await prisma.skill_mastery.create({ data: { student_id: ids.student, skill_id: sk.id, mastery_score: 0.82, observations_count: 5 } });
  const badge = await prisma.achievement.create({ data: { code: "inside_explorer", title_en: "Inside explorer", title_ar: "مستكشف" } });
  await prisma.student_achievement.create({ data: { student_id: ids.student, achievement_id: badge.id } });

  parentTok = token(pUser, "parent"); otherParentTok = token(p2User, "parent"); studentTok = token(sUser, "student"); stranger = token(p3User, "parent");
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});

after(async () => { server?.close(); await prisma.$disconnect(); });

describe("settings", () => {
  it("returns defaults, then saves only what changed", async () => {
    const r1 = await call("GET", "/parent/settings", parentTok);
    assert.equal(r1.status, 200);
    assert.equal(r1.body.data.weekly_report_email, true);
    const r2 = await call("PATCH", "/parent/settings", parentTok, { weekly_report_email: false, show_recent_activity: false });
    assert.equal(r2.status, 200);
    assert.equal(r2.body.data.weekly_report_email, false);
    assert.equal(r2.body.data.notify_inactivity, true);
  });
  it("rejects unknown keys, empty bodies and students", async () => {
    assert.equal((await call("PATCH", "/parent/settings", parentTok, { hack: true })).status, 400);
    assert.equal((await call("PATCH", "/parent/settings", parentTok, {})).status, 400);
    assert.equal((await call("GET", "/parent/settings", studentTok)).status, 403);
    assert.equal((await call("GET", "/parent/settings")).status, 401);
  });
});

describe("weekly summary and reports", () => {
  it("adds up this week's learning time and hides recent activity when switched off", async () => {
    const r = await call("GET", `/parent/students/${ids.student}/weekly-summary`, parentTok);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.learning_time_sec, 3000);
    assert.equal(r.body.data.days.length, 7);
    assert.equal(r.body.data.days.reduce((a: number, d: any) => a + d.minutes, 0), 50);
    assert.equal(r.body.data.quizzes_taken, 1);
    assert.equal(r.body.data.badges_earned.length, 1);
    assert.equal(r.body.data.recent_activity, null); // parent 1 turned show_recent_activity off
    const r2 = await call("GET", `/parent/students/${ids.student}/weekly-summary`, otherParentTok);
    assert.ok(Array.isArray(r2.body.data.recent_activity));
  });
  it("blocks parents who are not linked", async () => {
    assert.equal((await call("GET", `/parent/students/${ids.student}/weekly-summary`, stranger)).status, 403);
  });
  it("lists months from the link month and returns a monthly report", async () => {
    const list = await call("GET", `/parent/students/${ids.student}/reports`, parentTok);
    assert.equal(list.status, 200);
    assert.equal(list.body.data.at(-1).month, "2026-11");
    const month = list.body.data[0].month;
    const rep = await call("GET", `/parent/students/${ids.student}/reports/${month}`, parentTok);
    assert.equal(rep.status, 200);
    assert.equal(rep.body.data.went_well[0].mastery_pct, 82);
    assert.equal((await call("GET", `/parent/students/${ids.student}/reports/2026-13`, parentTok)).status, 400);
    assert.equal((await call("GET", `/parent/students/${ids.student}/reports/2099-01`, parentTok)).status, 400);
  });
});

describe("certificates", () => {
  it("is issued once when every lesson of the unit is completed, and respects the badge switch", async () => {
    await prisma.lesson_progress.create({ data: { student_id: ids.student, lesson_id: ids.l1, is_completed: true, completed_at: new Date(), content_completed: true, practical_completed: true, best_quiz_score: 90 } });
    assert.equal(await issueUnitCertificateIfComplete(ids.student, ids.l1), null); // L2 not done yet
    await prisma.lesson_progress.create({ data: { student_id: ids.student, lesson_id: ids.l2, is_completed: true, completed_at: new Date(), content_completed: true, practical_completed: true, best_quiz_score: 80 } });
    const cert = await issueUnitCertificateIfComplete(ids.student, ids.l2);
    assert.ok(cert);
    assert.equal(cert.title_en, "Devices and Components");
    assert.equal(await issueUnitCertificateIfComplete(ids.student, ids.l2), null); // never twice
    ids.cert = cert.id;
    const p1 = await prisma.notification.count({ where: { type: "certificate_earned", users: { username: "mohamed" } } });
    const p2 = await prisma.notification.count({ where: { type: "certificate_earned", users: { username: "mona_mum" } } });
    assert.deepEqual([p1, p2], [1, 0]); // parent 2 switched achievements off
  });
  it("can be read by the child and linked parents only", async () => {
    assert.equal((await call("GET", `/certificates/${ids.cert}`, studentTok)).body.data.serial, `NX-C-${String(ids.cert).padStart(6, "0")}`);
    assert.equal((await call("GET", `/certificates/${ids.cert}`, parentTok)).status, 200);
    assert.equal((await call("GET", `/certificates/${ids.cert}`, stranger)).status, 404);
    assert.equal((await call("GET", `/parent/students/${ids.student}/certificates`, parentTok)).body.data.length, 1);
    assert.equal((await call("GET", "/student/certificates", studentTok)).body.data.length, 1);
  });
});

describe("premium requests, payment, billing and notifications", () => {
  it("child asks once; both parents are told; asking again returns the same request", async () => {
    const r = await call("POST", "/student/premium-requests", studentTok, { lesson_id: ids.l3 });
    assert.equal(r.status, 201);
    ids.req = r.body.data.id;
    const again = await call("POST", "/student/premium-requests", studentTok, {});
    assert.equal(again.status, 200);
    assert.equal(again.body.data.already_requested, true);
    assert.equal(await prisma.notification.count({ where: { type: "premium_request" } }), 2);
    const list = await call("GET", "/parent/premium-requests", parentTok);
    assert.equal(list.body.data[0].lesson.unit, "1.3");
    assert.equal((await call("POST", "/parent/premium-requests/999/dismiss", parentTok)).status, 404);
  });
  it("dismiss, then the child must wait a day", async () => {
    assert.equal((await call("POST", `/parent/premium-requests/${ids.req}/dismiss`, parentTok)).status, 200);
    assert.equal((await call("POST", `/parent/premium-requests/${ids.req}/dismiss`, parentTok)).status, 409);
    assert.equal((await call("POST", "/student/premium-requests", studentTok, {})).status, 429);
    // pretend a day passed, ask again (stays pending for the payment test)
    await prisma.premium_request.update({ where: { id: ids.req }, data: { responded_at: new Date(Date.now() - 25 * 3600 * 1000) } });
    assert.equal((await call("POST", "/student/premium-requests", studentTok, {})).status, 201);
  });
  it("a paid webhook activates Premium, closes the request, notifies the payer and makes a receipt", async () => {
    const sub = await prisma.subscription.create({ data: { student_id: ids.student, parent_id: ids.parent, plan: "annual", status: "pending", payment_provider: "mock", provider_ref: "ord_1" } });
    const obj = { id: 555, success: true, pending: false, amount_cents: 149000, currency: "EGP", order: { id: "ord_1" }, source_data: { type: "card" },
      error_occured: false, is_refunded: false, is_voided: false, created_at: "2026-12-26T10:00:00", integration_id: 1, is_3d_secure: true,
      is_auth: false, is_capture: false, is_standalone_payment: true, owner: 1, has_parent_transaction: false };
    const hmac = transactionHmac(obj, hmacSecret());
    const w = await call("POST", `/payments/webhook?hmac=${hmac}`, undefined, { type: "TRANSACTION", obj });
    assert.equal(w.status, 200);
    assert.equal((await prisma.subscription.findUnique({ where: { id: sub.id } }))!.status, "active");
    assert.equal(await prisma.premium_request.count({ where: { student_id: ids.student, status: "pending" } }), 0);
    const notes = await call("GET", "/notifications?unread=true", parentTok);
    assert.ok(notes.body.data.some((n: any) => n.type === "payment_received"));
    assert.equal(await prisma.notification.count({ where: { type: "payment_received", users: { username: "mona_mum" } } }), 0); // only the payer
    const bill = await call("GET", "/parent/payments", parentTok);
    assert.equal(bill.body.data[0].status, "paid");
    assert.equal(bill.body.data[0].amount_cents, 149000);
    const rec = await call("GET", `/parent/payments/${bill.body.data[0].id}/receipt`, parentTok);
    assert.equal(rec.status, 200);
    assert.equal(rec.body.data.student.display_name, "Ahmed");
    assert.equal((await call("GET", `/parent/payments/${bill.body.data[0].id}/receipt`, otherParentTok)).status, 404);
    assert.equal((await call("GET", "/parent/payments", otherParentTok)).body.data.length, 0);
    assert.equal((await call("POST", "/student/premium-requests", studentTok, {})).status, 409); // has Premium now
  });
  it("marks notifications read (own only)", async () => {
    const list = await call("GET", "/notifications", parentTok);
    const first = list.body.data[0];
    assert.ok(list.body.meta.unread > 0);
    assert.equal((await call("POST", `/notifications/${first.id}/read`, otherParentTok)).status, 404);
    assert.ok((await call("POST", `/notifications/${first.id}/read`, parentTok)).body.data.read_at);
    const all = await call("POST", "/notifications/read-all", parentTok, {});
    assert.ok(all.body.data.marked >= 1);
    assert.equal((await call("GET", "/notifications", parentTok)).body.meta.unread, 0);
  });
});
