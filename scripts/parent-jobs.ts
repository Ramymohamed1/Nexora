/**
 * Scheduled parent-portal jobs. Run from cron on the server (times are Egypt time):
 *   npm run jobs:daily     every day 18:00   -> "X has not learned for 3 days" alerts
 *   npm run jobs:weekly    Sunday 09:00      -> weekly report notification + email (if the parent keeps it on)
 *   npm run jobs:monthly   1st of month 09:00 -> "monthly report for <last month> is ready"
 * Running a job twice is safe: each alert has a dedupe_key and is stored once.
 */
import { sendEmail } from "../src/lib/mailer";
import { notifyParents } from "../src/lib/notify";
import { prisma } from "../src/lib/prisma";
import { localToday, weeklySummary } from "../src/lib/reports";
import { DEFAULT_SETTINGS } from "../src/lib/settings";

const INACTIVE_DAYS = 3;
const fmt = (sec: number) => `${Math.floor(sec / 3600)}h ${Math.round((sec % 3600) / 60)}m`;

/** Students with at least one active parent link. */
async function linkedStudents() {
  const rows = await prisma.parent_student_link.findMany({
    where: { status: "active" }, distinct: ["student_id"],
    select: { student_profile: { select: { id: true, display_name: true } } },
  });
  return rows.map((r) => r.student_profile);
}

async function daily() {
  const today = await localToday();
  const since = new Date(Date.now() - INACTIVE_DAYS * 24 * 3600 * 1000);
  let sent = 0;
  for (const s of await linkedStudents()) {
    const last = await prisma.attempts.findFirst({ where: { student_id: s.id }, orderBy: { created_at: "desc" }, select: { created_at: true } });
    if (!last || last.created_at >= since) continue; // never started yet, or learned recently
    const days = Math.floor((Date.now() - last.created_at.getTime()) / (24 * 3600 * 1000));
    // one alert per inactive stretch: keyed by the date of the last activity
    sent += await notifyParents(s.id, "inactivity", {
      title_en: `${s.display_name} has not learned for ${days} days`,
      title_ar: `${s.display_name} لم يتعلّم منذ ${days} أيام`,
      body_en: "A short lesson today keeps the streak going.",
      body_ar: "درس قصير اليوم يحافظ على الاستمرار.",
      data: { student_id: s.id },
      dedupe_key: `inactivity:${s.id}:${last.created_at.toISOString().slice(0, 10)}`,
    });
  }
  console.log(`daily ${today}: ${sent} inactivity alert(s)`);
}

async function weekly() {
  const today = await localToday();
  // the week that just ended (yesterday was Saturday's week's last day when this runs on Sunday)
  const lastWeekDay = new Date(`${today}T00:00:00Z`);
  lastWeekDay.setUTCDate(lastWeekDay.getUTCDate() - 2);
  let notes = 0, emails = 0;
  for (const s of await linkedStudents()) {
    const w = await weeklySummary(s.id, lastWeekDay.toISOString().slice(0, 10));
    const badges = w.badges_earned.length;
    const content = {
      title_en: `Weekly report for ${s.display_name} is ready`,
      title_ar: `التقرير الأسبوعي لـ ${s.display_name} جاهز`,
      body_en: `${fmt(w.learning_time_sec)} of learning, ${w.lessons_finished} lesson(s) and ${badges} new badge(s) this week.`,
      body_ar: `${fmt(w.learning_time_sec)} تعلّم، و${w.lessons_finished} درس، و${badges} شارة جديدة هذا الأسبوع.`,
      data: { student_id: s.id, week_start: w.week_start },
      dedupe_key: `weekly:${s.id}:${w.week_start}`,
    };
    const created = await notifyParents(s.id, "weekly_report", content);
    notes += created;
    if (created === 0) continue; // this week was already reported (job ran twice): no second email
    const parents = await prisma.parent_student_link.findMany({
      where: { student_id: s.id, status: "active" },
      select: { parent_profile: { select: { users: { select: { email: true } }, parent_settings: true } } },
    });
    for (const p of parents) {
      const on = p.parent_profile.parent_settings?.weekly_report_email ?? DEFAULT_SETTINGS.weekly_report_email;
      if (!on || !p.parent_profile.users.email) continue;
      await sendEmail({ to: p.parent_profile.users.email, subject: content.title_en, text: content.body_en });
      emails++;
    }
  }
  console.log(`weekly ${today}: ${notes} notification(s), ${emails} email(s)`);
}

async function monthly() {
  const today = await localToday();
  const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  const month = d.toISOString().slice(0, 7);
  const name = d.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  let sent = 0;
  for (const s of await linkedStudents()) {
    sent += await notifyParents(s.id, "monthly_report", {
      title_en: `Monthly report for ${s.display_name}: ${name}`,
      title_ar: `التقرير الشهري لـ ${s.display_name}: ${month}`,
      body_en: "Available as a PDF.",
      body_ar: "متاح كملف PDF.",
      data: { student_id: s.id, month },
      dedupe_key: `monthly:${s.id}:${month}`,
    });
  }
  console.log(`monthly ${month}: ${sent} notification(s)`);
}

const jobs: Record<string, () => Promise<void>> = { daily, weekly, monthly };
const name = process.argv[2] ?? "";
if (!jobs[name]) {
  console.error("usage: tsx scripts/parent-jobs.ts daily|weekly|monthly");
  process.exit(1);
}
jobs[name]()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
