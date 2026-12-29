import type { Prisma } from "../../generated/prisma/client";
import { prisma } from "./prisma";

/**
 * Serializes every curriculum write. Publish/delete/cycle checks read several
 * tables; without one lock two admins could each pass a check against a state
 * the other is about to invalidate. The lock is transaction-scoped, so it is
 * released on commit or rollback and never leaks across pooled connections.
 */
export async function curriculumTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '10s'`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nexora:curriculum-admin'))`;
        return fn(tx);
      },
      { maxWait: 15_000, timeout: 20_000 },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    // "Unable to start a transaction" (P2028): every pooled connection was busy waiting for
    // the curriculum lock. Nothing ran, so it is the same retryable conflict as a lock timeout.
    // A deadlock (40P01) or serialization failure (40001) is likewise retryable: Postgres
    // already rolled this transaction back, so nothing was partially applied.
    if (/lock timeout|55P03|deadlock detected|40P01|could not serialize access|40001|Unable to start a transaction in the given time/i.test(msg)) {
      const { createAppError } = await import("./errors");
      throw createAppError("VALIDATION_ERROR", "A conflicting write is in progress; retry", { status: 409, cause: err });
    }
    throw err;
  }
}

const LOCKABLE_TABLES = {
  domains: "domains",
  competencies: "competencies",
  skills: "skills",
  lesson: "lesson",
  activities: "activities",
  misconception: "misconception",
} as const;

/**
 * Locks the row a delete is about to count dependencies for. Child inserts
 * (learner data included, which the advisory lock does not cover) take a
 * shared lock on the referenced row, so holding FOR UPDATE before counting
 * means nothing can attach between the counts and the delete.
 */
export async function lockCurriculumRow(
  tx: Prisma.TransactionClient,
  table: keyof typeof LOCKABLE_TABLES,
  id: number,
): Promise<void> {
  await tx.$queryRawUnsafe(`SELECT id FROM ${LOCKABLE_TABLES[table]} WHERE id = $1 FOR UPDATE`, id);
}

