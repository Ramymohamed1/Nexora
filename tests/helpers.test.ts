import { test } from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, isPasswordTooLong } from "../src/lib/password";
import { calculateAge, isAgeAllowed } from "../src/lib/age";
import { generateLinkCode, hashLinkCode } from "../src/lib/link-code";
import { signAccessToken, verifyAccessToken } from "../src/lib/jwt";

test("password: hash and verify", async () => {
  const h = await hashPassword("Test@1234");
  assert.ok(h.startsWith("$2b$12$"));
  assert.equal(await verifyPassword("Test@1234", h), true);
  assert.equal(await verifyPassword("wrong", h), false);
});

test("password: longer than 72 bytes is rejected", async () => {
  const long = "a".repeat(73);
  assert.equal(isPasswordTooLong(long), true);
  await assert.rejects(() => hashPassword(long));
  assert.equal(await verifyPassword(long, "irrelevant"), false);
});

test("age: calculated from birth date", () => {
  const today = new Date(2026, 11, 19);
  assert.equal(calculateAge("2016-12-19", today), 10);
  assert.equal(calculateAge("2016-12-20", today), 9);
  assert.equal(calculateAge("2008-12-20", today), 17);
});

test("age: allowed range is 10 to 18", () => {
  assert.equal(isAgeAllowed(9), false);
  assert.equal(isAgeAllowed(10), true);
  assert.equal(isAgeAllowed(18), true);
  assert.equal(isAgeAllowed(19), false);
});

test("link code: format, hash and normalization", () => {
  const c = generateLinkCode();
  assert.match(c, /^[A-HJKMNP-Z2-9]{8}$/);
  assert.equal(hashLinkCode(c).length, 64);
  assert.equal(hashLinkCode(c), hashLinkCode(` ${c.toLowerCase()} `));
  assert.notEqual(generateLinkCode(), generateLinkCode());
});

test("jwt: sign, verify and reject a tampered token", () => {
  const t = signAccessToken({ sub: "42", role: "student", scope: "link_only" });
  assert.deepEqual(verifyAccessToken(t), { sub: "42", role: "student", scope: "link_only" });
  assert.equal(verifyAccessToken(t + "x"), null);
  assert.equal(verifyAccessToken("not-a-token"), null);
});