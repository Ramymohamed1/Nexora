import { createAppError } from "./errors";
import { prisma } from "./prisma";

/** The caller's parent profile, or 403 when the account has none. */
export async function parentOf(userId: number) {
  const parent = await prisma.parent_profile.findUnique({
    where: { user_id: userId },
    select: { id: true, display_name: true, phone: true, users: { select: { email: true } } },
  });
  if (!parent) throw createAppError("FORBIDDEN", "This account has no parent profile");
  return parent;
}

/** Student ids this parent may see: active links only. */
export async function linkedStudentIds(parentId: number): Promise<number[]> {
  const links = await prisma.parent_student_link.findMany({ where: { parent_id: parentId, status: "active" }, select: { student_id: true } });
  return links.map((l) => l.student_id);
}

/** 403 NOT_LINKED unless the parent has an active link to the student. Returns the link (for its start date). */
export async function assertLinked(parentId: number, studentId: number) {
  const link = await prisma.parent_student_link.findFirst({
    where: { parent_id: parentId, student_id: studentId, status: "active" },
    select: { id: true, created_at: true, confirmed_at: true },
  });
  if (!link) throw createAppError("NOT_LINKED");
  return link;
}

/** The caller's student profile id, or 403. */
export async function studentIdOf(userId: number): Promise<number> {
  const me = await prisma.student_profile.findUnique({ where: { user_id: userId }, select: { id: true } });
  if (!me) throw createAppError("FORBIDDEN", "This account has no student profile");
  return me.id;
}
