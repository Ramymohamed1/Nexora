import type { Prisma } from "../../generated/prisma/client";

/**
 * The one student-visibility predicate for activities, shared by list and
 * detail so the two can never drift apart.
 *
 * A lesson-bound activity is governed by its lesson: publishing the lesson
 * makes its published activities visible even while their skill is still a
 * draft, otherwise a published lesson's quiz would be unreachable. The skill
 * filter therefore applies only to standalone activities (lesson_id null),
 * which have no lesson to vouch for them.
 *
 * Premium lessons are excluded unless includePremium is set; the detail
 * route sets it so it can answer PREMIUM_REQUIRED instead of NOT_FOUND.
 */
export function studentActivityWhere(includePremium: boolean): Prisma.activitiesWhereInput {
  return {
    is_published: true,
    OR: [
      { lesson_id: null, skills: { is_published: true } },
      { lesson: { is_published: true, ...(includePremium ? {} : { is_premium: false }) } },
    ],
  };
}
