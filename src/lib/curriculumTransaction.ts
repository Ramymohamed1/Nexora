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
