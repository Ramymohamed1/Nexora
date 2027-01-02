import assert from "node:assert/strict";
import { test } from "node:test";

process.env.DATABASE_URL ??= "postgresql://unused:unused@localhost:5432/unused";
process.env.JWT_ACCESS_SECRET ??= "unit-test-secret-32-characters!!!!";

/** Sends one thrown error through the real app and returns the HTTP answer. */
async function answer(thrown: unknown) {
  const { Router } = await import("express");
  const { createApp } = await import("../src/app");
  const router = Router();
  router.get("/boom", () => {
    throw thrown;
  });
  const server = createApp(router).listen(0);
  try {
    const { port } = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/boom`);
    return { status: res.status, body: (await res.json()) as { code?: unknown; details?: unknown } };
  } finally {
    server.close();
  }
}

test("duplicate value names the field (driver adapter error shape)", async () => {
  const err = Object.assign(new Error("unique"), {
    name: "PrismaClientKnownRequestError",
    code: "P2002",
    meta: { driverAdapterError: { cause: { constraint: { index: "domains_code_key" }, table: "domains" } } },
  });
  const res = await answer(err);
  assert.equal(res.status, 409);
  assert.deepEqual(res.body.details, [{ field: "code", message: "already exists" }]);
});

test("a write that cannot start a transaction is a retryable 409, not a 500", async () => {
  const { prisma } = await import("../src/lib/prisma");
  const { curriculumTransaction } = await import("../src/lib/curriculumTransaction");
  const original = prisma.$transaction;
  (prisma as any).$transaction = async () => {
    throw new Error("Transaction API error: Unable to start a transaction in the given time.");
  };
  try {
    await assert.rejects(curriculumTransaction(async () => 1), { status: 409 });
  } finally {
    (prisma as any).$transaction = original;
  }
});

test("deadlock 40P01 and serialization failure 40001 are retryable 409s, not 500s", async () => {
  const { prisma } = await import("../src/lib/prisma");
  const { curriculumTransaction } = await import("../src/lib/curriculumTransaction");
  const original = prisma.$transaction;
  try {
    for (const message of [
      "Transaction failed due to a write conflict or a deadlock. Please retry your transaction",
      "deadlock detected (40P01)",
      "could not serialize access due to concurrent update (40001)",
    ]) {
      (prisma as any).$transaction = async () => { throw new Error(message); };
      await assert.rejects(curriculumTransaction(async () => 1), { status: 409 });
    }
  } finally {
    (prisma as any).$transaction = original;
  }
});

test("malformed URI (URIError, status 400) is a VALIDATION_ERROR 400, not a 500", async () => {
  const err = Object.assign(new URIError("Failed to decode param '%E0%A4%A'"), { status: 400 });
  const res = await answer(err);
  assert.equal(res.status, 400);
  assert.equal(res.body.code, "VALIDATION_ERROR");
});
