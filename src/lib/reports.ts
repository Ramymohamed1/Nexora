import { prisma } from "./prisma";

/** Days are counted in Egypt time, so "today" and the week/month borders match what the parent sees. */
export const TZ = "Africa/Cairo";
export const QUIZ_PASS = 70; // SRS BR-LEARN-09: a lesson quiz is passed with 70% or more

/** UTC instants of local midnight for two local dates (YYYY-MM-DD), end exclusive. */
async function bounds(fromDate: string, toDate: string) {
  const rows = await prisma.$queryRaw<{ from_ts: Date; to_ts: Date }[]>`
    SELECT (${fromDate}::date::timestamp AT TIME ZONE ${TZ}) AS from_ts,
           (${toDate}::date::timestamp AT TIME ZONE ${TZ})   AS to_ts`;
  return { from: rows[0].from_ts, to: rows[0].to_ts };
}

/** Today's local date as YYYY-MM-DD. */
export async function localToday(): Promise<string> {
  const rows = await prisma.$queryRaw<{ d: string }[]>`SELECT to_char(now() AT TIME ZONE ${TZ}, 'YYYY-MM-DD') AS d`;
  return rows[0].d;
}

const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** The Saturday that starts the week of `date` (the parent website chart runs Saturday → Friday). */
export const weekStart = (date: string) => {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday … 6 = Saturday
  return addDays(date, -((day + 1) % 7));
};

/** Seconds of learning per local day (from attempts.time_spent_sec, measured by the server). */
async function secondsPerDay(studentId: number, from: Date, to: Date) {
  const rows = await prisma.$queryRaw<{ d: string; sec: bigint }[]>`
    SELECT to_char(created_at AT TIME ZONE ${TZ}, 'YYYY-MM-DD') AS d, SUM(time_spent_sec)::bigint AS sec
    FROM attempts WHERE student_id = ${studentId} AND created_at >= ${from} AND created_at < ${to}
    GROUP BY 1`;
  return new Map(rows.map((r) => [r.d, Number(r.sec)]));
}

/** Numbers for one period: learning time, active days, lessons, quizzes, badges, certificates. */
export async function periodStats(studentId: number, from: Date, to: Date) {
  const perDay = await secondsPerDay(studentId, from, to);
  const quizRows = await prisma.$queryRaw<{ taken: bigint; passed: bigint }[]>`
    WITH q AS (
      SELECT DISTINCT a.lesson_id FROM attempts t JOIN activities a ON a.id = t.activity_id
      WHERE t.student_id = ${studentId} AND a.question_set = 'quiz' AND a.lesson_id IS NOT NULL
        AND t.created_at >= ${from} AND t.created_at < ${to})
    SELECT COUNT(*)::bigint AS taken,
           COUNT(*) FILTER (WHERE lp.best_quiz_score >= ${QUIZ_PASS})::bigint AS passed
    FROM q LEFT JOIN lesson_progress lp ON lp.lesson_id = q.lesson_id AND lp.student_id = ${studentId}`;
  const [lessons, badges, certificates] = await Promise.all([
    prisma.lesson_progress.count({ where: { student_id: studentId, is_completed: true, completed_at: { gte: from, lt: to } } }),
    prisma.student_achievement.findMany({
      where: { student_id: studentId, awarded_at: { gte: from, lt: to } },
      select: { awarded_at: true, achievement: { select: { code: true, title_en: true, title_ar: true } } },
      orderBy: { awarded_at: "asc" },
    }),
    prisma.certificate.count({ where: { student_id: studentId, issued_at: { gte: from, lt: to } } }),
  ]);
  return {
    learning_time_sec: [...perDay.values()].reduce((a, b) => a + b, 0),
    active_days: perDay.size,
    lessons_finished: lessons,
    quizzes_taken: Number(quizRows[0]?.taken ?? 0),
    quizzes_passed: Number(quizRows[0]?.passed ?? 0),
    badges_earned: badges.map((b) => ({ code: b.achievement.code, title_en: b.achievement.title_en, title_ar: b.achievement.title_ar, awarded_at: b.awarded_at })),
    certificates_earned: certificates,
    perDay,
  };
}

/** Current skill mastery with names, strongest first. */
export async function masterySnapshot(studentId: number) {
  const rows = await prisma.skill_mastery.findMany({
    where: { student_id: studentId, observations_count: { gt: 0 } },
    select: { mastery_score: true, mastery_band: true, skills: { select: { id: true, code: true, title_en: true, title_ar: true } } },
  });
  return rows
    .map((r) => ({ skill_id: r.skills.id, code: r.skills.code, title_en: r.skills.title_en, title_ar: r.skills.title_ar,
      mastery_pct: Math.round(Number(r.mastery_score ?? 0) * 100), mastery_band: r.mastery_band }))
    .sort((a, b) => b.mastery_pct - a.mastery_pct);
}

/** Latest things the child did (for "Recent activity"). */
export async function recentActivity(studentId: number, limit = 10) {
  const [done, started, badges, certs] = await Promise.all([
    prisma.lesson_progress.findMany({ where: { student_id: studentId, is_completed: true }, orderBy: { completed_at: "desc" }, take: limit,
      select: { completed_at: true, lesson: { select: { id: true, title_en: true, title_ar: true } } } }),
    prisma.lesson_progress.findMany({ where: { student_id: studentId }, orderBy: { started_at: "desc" }, take: limit,
      select: { started_at: true, lesson: { select: { id: true, title_en: true, title_ar: true } } } }),
    prisma.student_achievement.findMany({ where: { student_id: studentId }, orderBy: { awarded_at: "desc" }, take: limit,
      select: { awarded_at: true, achievement: { select: { title_en: true, title_ar: true } } } }),
    prisma.certificate.findMany({ where: { student_id: studentId }, orderBy: { issued_at: "desc" }, take: limit,
      select: { id: true, issued_at: true, title_en: true, title_ar: true } }),
  ]);
  const items = [
    ...done.map((d) => ({ type: "lesson_completed", at: d.completed_at!, title_en: d.lesson.title_en, title_ar: d.lesson.title_ar, lesson_id: d.lesson.id })),
    ...started.map((d) => ({ type: "lesson_started", at: d.started_at, title_en: d.lesson.title_en, title_ar: d.lesson.title_ar, lesson_id: d.lesson.id })),
    ...badges.map((b) => ({ type: "badge_earned", at: b.awarded_at, title_en: b.achievement.title_en, title_ar: b.achievement.title_ar })),
    ...certs.map((c) => ({ type: "certificate_earned", at: c.issued_at, title_en: c.title_en, title_ar: c.title_ar ?? c.title_en, certificate_id: c.id })),
  ];
  return items.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit);
}

/** Dashboard "Learning time - this week": 7 days Saturday → Friday, plus last week's total for the % change. */
export async function weeklySummary(studentId: number, anyDayOfWeek?: string) {
  const start = weekStart(anyDayOfWeek ?? (await localToday()));
  const end = addDays(start, 7);
  const [{ from, to }, prev] = await Promise.all([bounds(start, end), bounds(addDays(start, -7), start)]);
  const [stats, prevPerDay] = await Promise.all([periodStats(studentId, from, to), secondsPerDay(studentId, prev.from, prev.to)]);
  const prevTotal = [...prevPerDay.values()].reduce((a, b) => a + b, 0);
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(start, i);
    return { date, minutes: Math.round((stats.perDay.get(date) ?? 0) / 60) };
  });
  const { perDay: _omit, ...rest } = stats;
  return {
    week_start: start,
    week_end: addDays(start, 6),
    days,
    ...rest,
    previous_week_time_sec: prevTotal,
    change_pct: prevTotal > 0 ? Math.round(((stats.learning_time_sec - prevTotal) / prevTotal) * 100) : null,
  };
}

/** Monthly progress report (the "Monthly progress report" page and its printable PDF view). month = YYYY-MM. */
export async function monthlyReport(studentId: number, month: string) {
  const start = `${month}-01`;
  const d = new Date(`${start}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  const end = d.toISOString().slice(0, 10);
  const { from, to } = await bounds(start, end);
  const today = await localToday();
  const [stats, mastery, rec] = await Promise.all([
    periodStats(studentId, from, to),
    masterySnapshot(studentId),
    prisma.recommendation.findFirst({ where: { student_id: studentId }, orderBy: { created_at: "desc" },
      select: { explanation_en: true, explanation_ar: true } }),
  ]);
  const { perDay: _omit, ...rest } = stats;
  return {
    month,
    is_partial: today < end, // the month is not over yet
    ...rest,
    skills_mastery: mastery,
    went_well: mastery.filter((m) => m.mastery_pct >= 75).slice(0, 3),
    needs_practice: mastery.filter((m) => m.mastery_pct < 60).slice(-3).reverse(),
    try_at_home: rec ? { text_en: rec.explanation_en, text_ar: rec.explanation_ar } : null,
  };
}

/** Months that have a report: from the month the link started to the current month (newest first). */
export function reportMonths(linkedSince: Date, today: string) {
  const months: string[] = [];
  const cur = new Date(Date.UTC(linkedSince.getUTCFullYear(), linkedSince.getUTCMonth(), 1));
  const last = today.slice(0, 7);
  while (cur.toISOString().slice(0, 7) <= last) {
    months.push(cur.toISOString().slice(0, 7));
    cur.setUTCMonth(cur.getUTCMonth() + 1);
  }
  return months.reverse();
}
