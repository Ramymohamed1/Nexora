-- Brings the database up to Database/nexora_schema.sql (changes 7-10, 2026-12-09):
--  7. lesson_media: the videos and pictures of each lesson
--  8. lesson.content_json: the lesson split into the app's screens
--  9. student_profile.avatar_code: the avatar chosen on the Avatar screen
-- 10. parent_link_code.locked_until: 60-minute lock after too many wrong link codes

-- 8) lesson screens
ALTER TABLE lesson
    ADD COLUMN content_json jsonb CHECK (content_json IS NULL OR jsonb_typeof(content_json) = 'object');

-- 7) lesson media
CREATE TABLE lesson_media (
    id                   integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    lesson_id            integer NOT NULL REFERENCES lesson(id) ON DELETE CASCADE,
    code                 varchar(50) NOT NULL UNIQUE,       -- e.g. hw_l1_hook_home, HW-L1-NX
    media_type           text NOT NULL
                         CHECK (media_type IN ('video','image','diagram','photo','icon')),
    source               text NOT NULL CHECK (source IN ('nexora','youtube')),   -- made by us / embedded
    video_role           text CHECK (video_role IN ('main','extra','deep_dive')),
    placement            varchar(20) NOT NULL,              -- shown after: 'top', 'hook', 's1', 's2', ...
    language             varchar(2) CHECK (language IN ('ar','en')),
    title                varchar(300),
    channel              varchar(200),
    url                  text,              -- storage path or embed URL; NULL = picture not produced yet
    subtitles_url        text,
    has_arabic_subtitles boolean NOT NULL DEFAULT false,
    duration_sec         integer CHECK (duration_sec > 0),
    start_sec            integer CHECK (start_sec >= 0),
    end_sec              integer,
    alt_ar               text,              -- accessible description (required for pictures)
    alt_en               text,
    brief_en             text,              -- design brief for pictures still to be drawn
    review_status        text NOT NULL DEFAULT 'needs_review'
                         CHECK (review_status IN ('not_watched','needs_review','approved')),
    order_index          integer NOT NULL DEFAULT 0,
    CONSTRAINT chk_media_picture_alt CHECK (media_type = 'video' OR (alt_ar IS NOT NULL AND alt_en IS NOT NULL)),
    CONSTRAINT chk_media_video_fields CHECK (media_type <> 'video' OR
        (url IS NOT NULL AND duration_sec IS NOT NULL AND language IS NOT NULL AND title IS NOT NULL AND video_role IS NOT NULL)),
    CONSTRAINT chk_media_picture_ours CHECK (media_type = 'video' OR (source = 'nexora' AND video_role IS NULL)),
    CONSTRAINT chk_media_clip CHECK (end_sec IS NULL OR end_sec > COALESCE(start_sec, 0))
);
CREATE INDEX ix_media_lesson ON lesson_media (lesson_id, order_index);

-- 9) avatar
ALTER TABLE student_profile
    ADD COLUMN avatar_code varchar(20) CHECK (avatar_code ~ '^avatar_[1-9][0-9]?$');   -- NULL = not chosen yet

-- 10) link-code lock
ALTER TABLE parent_link_code
    ADD COLUMN locked_until timestamptz,   -- set for 60 minutes after too many wrong codes; NULL = not locked
    ADD CONSTRAINT chk_plc_lock_after_created CHECK (locked_until IS NULL OR locked_until > created_at);
