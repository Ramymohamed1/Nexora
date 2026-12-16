import type { Request } from "express";
import type { Prisma } from "../../generated/prisma/client";

/**
 * One audit_log row per admin change, written in the same transaction as the change, so a change and its
 * log row are saved together or not at all.
 */
export function audit(
  tx: Prisma.TransactionClient,
  req: Request,
  action: string,
  target: { type: string; id: number | null },
  details?: Record<string, unknown>,
) {
  return tx.audit_log.create({
    data: {
      actor_user_id: req.user?.id ?? null,
      action,
      target_type: target.type,
      target_id: target.id,
      details_json: details ? (JSON.parse(JSON.stringify(details)) as Prisma.InputJsonValue) : undefined,
    },
  });
}
