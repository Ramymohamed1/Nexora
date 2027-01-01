import assert from "node:assert/strict";
import { test } from "node:test";

// لازم السيرفر يكون شغال (npm run dev)
const BASE = "http://localhost:3000/api/v1/auth/password-reset";

async function post(path: string, body: unknown) {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as { code?: string } };
}

// يوزر جديد كل مرة، عشان العدادات ماتأثرش
const ghost = () => `ghost.${Date.now()}`;

test("request returns 202 for an unknown username", async () => {
  const res = await post("/request", { username: ghost() });
  assert.equal(res.status, 202);
});

test("verify locks an unknown username after 5 wrong codes", async () => {
  const body = { username: ghost(), code: "AAAAAAAA" };
  for (let i = 0; i < 5; i++) {
    const res = await post("/verify", body);
    assert.equal(res.status, 400);
    assert.equal(res.body.code, "CODE_INVALID");
  }
  const locked = await post("/verify", body);
  assert.equal(locked.status, 429);
});

test("confirm rejects a short password", async () => {
  const res = await post("/confirm", { username: ghost(), code: "AAAAAAAA", newPassword: "123" });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, "VALIDATION_ERROR");
});