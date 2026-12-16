import { prisma } from "./prisma";

/** Premium access rule (nexora_schema.sql): status IN ('active','cancelled') AND renews_at > now(). */
export async function studentHasPremium(userId: number): Promise<boolean> {
  const count = await prisma.subscription.count({
    where: {
      student_profile: { user_id: userId },
      status: { in: ["active", "cancelled"] },
      renews_at: { gt: new Date() },
    },
  });
  return count > 0;
}

/** Premium lessons are locked only for students without an active plan; parents and admins see everything. */
export async function premiumUnlocked(user: NonNullable<Express.Request["user"]>): Promise<boolean> {
  if (user.role !== "student") return true;
  return studentHasPremium(user.id);
}
