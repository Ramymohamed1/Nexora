import type { Prisma } from "../../generated/prisma/client";
import { logger } from "./logger";
import { prisma } from "./prisma";
import { DEFAULT_SETTINGS, type SettingKey } from "./settings";

export const NOTIFICATION_TYPES = [
  "lesson_completed", "quiz_result", "badge_earned", "certificate_earned", "inactivity", "focus_reminder",
  "weekly_report", "monthly_report", "payment_received", "payment_failed", "child_linked", "premium_request",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Which profile switch turns a type off. Types not listed here are always sent (money, links, requests, reports). */
const SWITCH: Partial<Record<NotificationType, SettingKey>> = {
  lesson_completed: "notify_lesson_completed",
  quiz_result: "notify_quiz_results",
  badge_earned: "notify_achievements",
  certificate_earned: "notify_achievements",
  inactivity: "notify_inactivity",
  focus_reminder: "notify_focus_reminders",
};

export interface NotificationContent {
  title_en: string;
  title_ar: string;
  body_en?: string;
  body_ar?: string;
  data?: Prisma.InputJsonValue;
  /** Same key for the same user = stored once (used by scheduled jobs that may run twice). */
  dedupe_key?: string;
}

/**
 * Notifies every parent actively linked to the student, except parents who switched this type off.
 * Never throws: a failed notification must not break the action that caused it (a payment, a lesson...).
 * Returns how many notifications were stored.
 */
export async function notifyParents(studentId: number, type: NotificationType, content: NotificationContent): Promise<number> {
  try {
    const links = await prisma.parent_student_link.findMany({
      where: { student_id: studentId, status: "active" },
      select: { parent_profile: { select: { user_id: true, parent_settings: true } } },
    });
    const key = SWITCH[type];
    const userIds = links
      .filter((l) => !key || (l.parent_profile.parent_settings?.[key] ?? DEFAULT_SETTINGS[key]))
      .map((l) => l.parent_profile.user_id);
    return await store(userIds, studentId, type, content);
  } catch (err) {
    logger.error({ err, studentId, type }, "notifyParents failed");
    return 0;
  }
}

/** Notifies one user (for example the parent who paid). Never throws. */
export async function notifyUser(userId: number, studentId: number | null, type: NotificationType, content: NotificationContent): Promise<number> {
  try {
    return await store([userId], studentId, type, content);
  } catch (err) {
    logger.error({ err, userId, type }, "notifyUser failed");
    return 0;
  }
}

async function store(userIds: number[], studentId: number | null, type: NotificationType, c: NotificationContent) {
  if (userIds.length === 0) return 0;
  const res = await prisma.notification.createMany({
    data: userIds.map((user_id) => ({
      user_id, student_id: studentId, type,
      title_en: c.title_en, title_ar: c.title_ar, body_en: c.body_en, body_ar: c.body_ar,
      data: c.data, dedupe_key: c.dedupe_key,
    })),
    skipDuplicates: true, // ON CONFLICT DO NOTHING: a repeated dedupe_key is ignored
  });
  return res.count;
}
