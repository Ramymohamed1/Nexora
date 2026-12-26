import type { Prisma } from "../../generated/prisma/client";
import { prisma } from "./prisma";

/**
 * Serializes every curriculum write. Publish/delete/cycle checks read several
 * tables; without one lock two admins could each pass a check against a state
 * the other is about to invalidate. The lock is transaction-scoped, so it is
 * released on commit or rollback and never leaks across pooled connections.
 */
export async function curriculumTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nexora:curriculum-admin'))`;
    return fn(tx);
  });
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
