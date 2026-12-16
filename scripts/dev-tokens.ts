/**
 * Prints access tokens (valid 7 days) for real users in the local dev database, so the endpoints
 * can be tried in Swagger before the login endpoint exists:
 * a free student, a Premium student, a linked parent (with the student ids they can manage), and an admin.
 * Usage: npm run dev:tokens
 */
import "dotenv/config";
import jwt from "jsonwebtoken";
import { prisma } from "../src/lib/prisma";

if (process.env.NODE_ENV === "production") throw new Error("dev tokens are for local development only");
const secret = process.env.JWT_ACCESS_SECRET;
if (!secret) throw new Error("JWT_ACCESS_SECRET is not set");

const sign = (id: number, role: string) => jwt.sign({ role, scope: "full" }, secret, { subject: String(id), expiresIn: "7d" });
async function main() {
  const now = new Date();
  const paid = { status: { in: ["active", "cancelled"] }, renews_at: { gt: now } };

  // Query the subscription table directly: a student can have several rows (only one active or cancelled).
  const paidSub = await prisma.subscription.findFirst({
    where: { ...paid, student_profile: { users: { account_status: "active" } } },
    select: { student_id: true },
    orderBy: { student_id: "asc" },
  });
  const premium = paidSub
    ? await prisma.student_profile.findUnique({
        where: { id: paidSub.student_id },
        select: { id: true, users: { select: { id: true, username: true } } },
      })
    : null;
  const everSubscribed = (await prisma.subscription.findMany({ distinct: ["student_id"], select: { student_id: true } })).map(
    (r) => r.student_id,
  );
  const free = await prisma.student_profile.findFirst({
    where: { users: { account_status: "active" }, id: { notIn: everSubscribed }, parent_student_link: { some: { status: "active" } } },
    select: { id: true, users: { select: { id: true, username: true } } },
    orderBy: { id: "asc" },
  });
  // A parent whose linked child has no subscription yet, so the payment flow can be tried.
  const parentLink = free
    ? await prisma.parent_student_link.findFirst({
        where: { student_id: free.id, status: "active" },
        select: { parent_profile: { select: { id: true, users: { select: { id: true, username: true } } } } },
      })
    : null;
  const admin = await prisma.users.findFirst({
    where: { role: "admin", account_status: "active" },
    select: { id: true, username: true },
    orderBy: { id: "asc" },
  });

  const rows: [string, { id: number; username: string } | undefined, string, string][] = [
    ["free student", free?.users, "student", free ? `student_profile.id=${free.id}` : ""],
    ["premium student", premium?.users, "student", premium ? `student_profile.id=${premium.id}` : ""],
    ["parent", parentLink?.parent_profile.users, "parent", free ? `child student_id=${free.id} (no subscription yet)` : ""],
    ["admin", admin ?? undefined, "admin", ""],
  ];
  for (const [label, user, role, note] of rows) {
    if (!user) {
      console.log(`${label.padEnd(16)} (none in this database)`);
      continue;
    }
    console.log(`${label.padEnd(16)} ${user.username} (users.id=${user.id}${note ? ", " + note : ""})`);
    console.log(`${"".padEnd(16)} ${sign(user.id, role)}`);
  }
}

main().finally(() => prisma.$disconnect());
