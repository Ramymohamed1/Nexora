import assert from "node:assert/strict";
import { after, test } from "node:test";
import { generateLinkCode, hashLinkCode } from "../src/lib/link-code";
import { prisma } from "../src/lib/prisma";

// لازم السيرفر يكون شغال (npm run dev)
const BASE = "http://localhost:3000/api/v1";
const run = Date.now();
const email = `parent.${run}@example.com`;
const student = `student.${run}`;
const password = "S3cure#Pass";
const code = generateLinkCode();

let parentToken = "";
let studentToken = "";
let linkId = 0;

async function post(path: string, body: unknown, token?: string) {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as any;
  return { status: res.status, code: json.code, data: json.data };
}

after(() => prisma.$disconnect());

test("register parent and student", async () => {
  const p = await post("/auth/register", {
    role: "parent", username: `parent.${run}`, email, password, display_name: "Test Parent",
  });
  assert.equal(p.status, 201);
  parentToken = p.data.accessToken;

  const s = await post("/auth/register", {
    role: "student", username: student, password, display_name: "Test Student",
    birth_date: "2012-05-10", parent_email: email,
  });
  assert.equal(s.status, 201);
  assert.equal(s.data.scope, "link_only");
  studentToken = s.data.accessToken;

  // الكود الحقيقي بيتطبع في الـ terminal بس، فبنحط كود معروف في الداتابيز
  await prisma.parent_link_code.updateMany({
    where: { parent_email: email },
    data: { code_hash: hashLinkCode(code) },
  });
});

test("student cannot confirm before parent approves", async () => {
  const res = await post("/student/link-codes/confirm", { code, confirm: true }, studentToken);
  assert.equal(res.status, 409);
  assert.equal(res.code, "PARENT_APPROVAL_PENDING");
});

test("wrong code is rejected", async () => {
  const res = await post("/parent/link-codes/approve", { code: "WRONG123" }, parentToken);
  assert.equal(res.status, 400);
  assert.equal(res.code, "CODE_INVALID");
});

test("approve then confirm activates the student", async () => {
  const a = await post("/parent/link-codes/approve", { code }, parentToken);
  assert.equal(a.status, 200);

  const c = await post("/student/link-codes/confirm", { code, confirm: true }, studentToken);
  assert.equal(c.status, 200);
  assert.equal(c.data.status, "active");
  linkId = c.data.id;

  const login = await post("/auth/login", { identifier: student, password });
  assert.equal(login.data.scope, "full");
});

test("revoking the only link returns the student to pending", async () => {
  const r = await post(`/links/${linkId}/revoke`, {}, parentToken);
  assert.equal(r.status, 200);

  const login = await post("/auth/login", { identifier: student, password });
  assert.equal(login.data.scope, "link_only");
});