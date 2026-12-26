import { prisma } from "./prisma";

export const SETTING_KEYS = [
  "notify_lesson_completed", "notify_quiz_results", "notify_achievements", "notify_inactivity",
  "notify_focus_reminders", "weekly_report_email", "show_recent_activity", "approve_new_links",
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];
export type ParentSettings = Record<SettingKey, boolean>;

export const DEFAULT_SETTINGS: ParentSettings = Object.fromEntries(SETTING_KEYS.map((k) => [k, true])) as ParentSettings;

/** A parent's settings; a parent who never saved them gets the defaults (everything on). */
export async function settingsOf(parentId: number): Promise<ParentSettings> {
  const row = await prisma.parent_settings.findUnique({ where: { parent_id: parentId } });
  if (!row) return { ...DEFAULT_SETTINGS };
  return Object.fromEntries(SETTING_KEYS.map((k) => [k, row[k]])) as ParentSettings;
}
