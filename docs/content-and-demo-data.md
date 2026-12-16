# Lesson content and demo data

This branch adds the Computer Hardware learning content (domain D1) and a demo data set of students,
parents and subscriptions. It changes no existing table or file except two additions noted below.

## What is added

| Path | Kind | What it is |
|---|---|---|
| `prisma/migrations/1_lesson_content/migration.sql` | DDL | New table `lesson_media`; new columns `lesson.content_json`, `student_profile.avatar_code`, `parent_link_code.locked_until`. After it, the database matches `nexora_schema.sql` exactly (checked column by column and constraint by constraint). |
| `prisma/schema.prisma` | Prisma | The same additions, from `prisma db pull`. Nothing removed or renamed. |
| `prisma/seeds/02_hardware_curriculum.sql` | Content | 1 domain, 3 competencies, 8 skills (HW-01…HW-08), 10 prerequisites, 19 lessons with `content_json`, lesson↔skill mapping, 282 lesson media rows. |
| `prisma/seeds/03_hardware_activities.sql` | Content | 388 activities (practice, quiz, alternative, simulation), 513 hints, 42 misconceptions, 620 activity↔misconception mappings. |
| `prisma/demo/01_students.sql` | Demo data | 5,000 students and 4,359 parents with link codes and parent links. |
| `prisma/demo/02_subscriptions.sql` | Demo data | 820 subscriptions and 1,091 Paymob payment events. |
| `prisma/seed-demo.ts` + `npm run db:seed:demo` | Script | Loads `prisma/demo/*.sql`. Refuses to run when `NODE_ENV=production`. |

`package.json` gets one new line (the `db:seed:demo` script).

## Load it

```bash
npm install
npm run db:deploy      # applies 0_init and 1_lesson_content
npm run db:seed        # achievements + Hardware content (runs on every environment)
npm run db:seed:demo   # OPTIONAL: demo students, parents, subscriptions (development only)
```

Every INSERT ends with `ON CONFLICT DO NOTHING`, so both seed commands can run more than once.
Tested on an empty PostgreSQL 16 database: migrate, then each seed twice, with no errors.

## Content rules worth knowing

- **Free vs Premium:** units 1.1 and 1.2 are free; unit 1.3 (lessons 13–19) is Premium (`lesson.is_premium`).
  Premium access rule: a subscription with `status IN ('active','cancelled') AND renews_at > now()`.
- **Answer keys** live inside `activities.payload_json` (`options[].correct`, `config.answer`, …).
  Student-facing endpoints must strip them; only admin endpoints may return them.
- **Hints** exist only for practice / alternative / activity questions (the database refuses hints on quiz, diagnostic and challenge).
- **Media:** `lesson_media.url` is a relative path such as `pictures/d1/HW-L1/hw_l1_hook_home.png` or
  `videos/d1/HW-L1_What_Is_a_Computer.mp4`; YouTube rows hold a full URL. The picture and video files
  themselves (about 3 GB) are **not** in this repository. The API should build full links from a base URL
  setting (for example `MEDIA_BASE_URL`), so the files can move to cloud storage later without changing data.

## Demo data rules

- All people are fictional; parent emails use the reserved `example.com`, `example.net` and `example.org` domains.
- Passwords are stored only as bcrypt hashes (cost 10). No plain password is in these files.
- The data follows the agreed sign-up flow: students start `pending_parent_link`, a parent approves the
  emailed code, the student confirms, and the account becomes `active`. At most 2 parents per student.
- Snapshot time is 2026-12-08 12:00 Cairo time. Some subscriptions are still `active` with a `renews_at`
  in the past, because nothing has run the `expire_subscriptions()` function since then.
- Prices: 149 EGP / month, 1,490 EGP / year (`amount_cents` 14,900 / 149,000).
- The demo data has **no admin account**; create one for local testing if needed.
