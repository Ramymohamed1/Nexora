-- Parent portal extras (UI "parent website", 2026-12-26): notifications, parent settings,
-- unit certificates and premium requests. Billing history and monthly reports need no table:
-- they are read from payment_event / subscription and from the learning tables.

-- In-app notifications. The recipient is a user (a parent for now).
CREATE TABLE notification (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id     integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    student_id  integer REFERENCES student_profile(id) ON DELETE CASCADE,   -- the child it is about
    type        text NOT NULL CHECK (type IN (
                    'lesson_completed','quiz_result','badge_earned','certificate_earned',
                    'inactivity','focus_reminder','weekly_report','monthly_report',
                    'payment_received','payment_failed','child_linked','premium_request')),
    title_ar    varchar(200) NOT NULL,
    title_en    varchar(200) NOT NULL,
    body_ar     text,
    body_en     text,
    data        jsonb,                      -- ids the app needs to open the right screen
    dedupe_key  varchar(120),               -- scheduled jobs: the same alert is stored once
    read_at     timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_notif_user     ON notification (user_id, created_at DESC);
CREATE INDEX ix_notif_unread   ON notification (user_id) WHERE read_at IS NULL;
CREATE INDEX ix_notif_student  ON notification (student_id);
CREATE UNIQUE INDEX uq_notif_dedupe ON notification (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- Parent preferences (profile page: Notifications + Privacy & Safety). No row = all defaults (true).
CREATE TABLE parent_settings (
    parent_id                integer PRIMARY KEY REFERENCES parent_profile(id) ON DELETE CASCADE,
    notify_lesson_completed  boolean NOT NULL DEFAULT true,
    notify_quiz_results      boolean NOT NULL DEFAULT true,
    notify_achievements      boolean NOT NULL DEFAULT true,   -- badges and certificates
    notify_inactivity        boolean NOT NULL DEFAULT true,   -- child has not learned for 3 days
    notify_focus_reminders   boolean NOT NULL DEFAULT true,
    weekly_report_email      boolean NOT NULL DEFAULT true,   -- one email every Sunday
    show_recent_activity     boolean NOT NULL DEFAULT true,
    approve_new_links        boolean NOT NULL DEFAULT true,
    updated_at               timestamptz NOT NULL DEFAULT now()
);

-- Certificate of completion: one per student per finished unit (every published lesson of the unit completed).
CREATE TABLE certificate (
    id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id  integer NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
    domain_id   integer NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
    unit        varchar(10) NOT NULL,                 -- lesson.unit, e.g. '1.1'
    title_ar    varchar(200),
    title_en    varchar(200) NOT NULL,
    issued_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_certificate_unit UNIQUE (student_id, domain_id, unit)
);

-- A child asks a parent for Premium after opening a locked lesson.
CREATE TABLE premium_request (
    id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id    integer NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
    lesson_id     integer REFERENCES lesson(id) ON DELETE SET NULL,
    status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','dismissed')),
    created_at    timestamptz NOT NULL DEFAULT now(),
    responded_at  timestamptz,
    responded_by  integer REFERENCES parent_profile(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX uq_premreq_one_pending ON premium_request (student_id) WHERE status = 'pending';
CREATE INDEX ix_premreq_student ON premium_request (student_id, created_at DESC);
