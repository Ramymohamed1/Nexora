BEGIN;
-- ---------------------------------------------------------------------
-- 1) USERS / PROFILES
-- ---------------------------------------------------------------------
CREATE TABLE users (
    id                  integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username            varchar(50)  NOT NULL UNIQUE,
    email               varchar(255) UNIQUE,                
    password_hash       varchar(255) NOT NULL,
    role                text NOT NULL
                        CHECK (role IN ('student','parent','admin')),
    account_status      text NOT NULL DEFAULT 'active'
                        CHECK (account_status IN ('pending_parent_link','active','suspended')),
    preferred_language  varchar(10)  NOT NULL DEFAULT 'ar'
                        CHECK (preferred_language IN ('ar','en')),
  
    activation_deadline timestamptz,
    created_at          timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT chk_email_by_role CHECK (
        (role = 'parent'  AND email IS NOT NULL) OR
        (role = 'student' AND email IS NULL)     OR
        (role = 'admin')
    ),
    CONSTRAINT chk_pending_has_deadline CHECK (
        account_status <> 'pending_parent_link' OR activation_deadline IS NOT NULL
    )
);
CREATE UNIQUE INDEX uq_users_email_lower    ON users (lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX uq_users_username_lower ON users (lower(username));
CREATE FUNCTION trg_set_activation_deadline() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.role = 'student' AND NEW.account_status = 'pending_parent_link'
       AND NEW.activation_deadline IS NULL THEN
        NEW.activation_deadline := now() + interval '7 days';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER users_set_activation_deadline BEFORE INSERT ON users
    FOR EACH ROW EXECUTE FUNCTION trg_set_activation_deadline();
CREATE TABLE password_reset_token (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id        integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash      varchar(255) NOT NULL,
    sent_to        varchar(255) NOT NULL,
    attempts_count integer NOT NULL DEFAULT 0 CHECK (attempts_count >= 0),
    expires_at     timestamptz NOT NULL,
    used_at        timestamptz,
    created_at     timestamptz NOT NULL DEFAULT now(),
    CHECK (sent_to = lower(sent_to))
);

CREATE TABLE parent_profile (
    id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id      integer NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    display_name varchar(100) NOT NULL,
    phone        varchar(30)
);

CREATE TABLE student_profile (
    id                    integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id               integer NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    display_name          varchar(100) NOT NULL,
    birth_date            date NOT NULL CHECK (birth_date > DATE '1900-01-01'),
    grade_band            varchar(10) CHECK (grade_band IN ('10-12','13-15','16-18')),  
    learning_mode         text NOT NULL DEFAULT 'personalized'
                          CHECK (learning_mode IN ('self_directed','personalized')),
    diagnostic_completed  boolean NOT NULL DEFAULT false,
    onboarding_completed  boolean NOT NULL DEFAULT false,
    xp_points             integer NOT NULL DEFAULT 0 CHECK (xp_points >= 0),
    streak_days           integer NOT NULL DEFAULT 0 CHECK (streak_days >= 0),
    daily_goal_minutes    integer NOT NULL DEFAULT 15 CHECK (daily_goal_minutes > 0)
);
CREATE FUNCTION student_age(p_birth_date date) RETURNS integer
LANGUAGE sql STABLE AS $$ SELECT date_part('year', age(p_birth_date))::int $$;
CREATE FUNCTION student_age_band(p_birth_date date) RETURNS text
LANGUAGE sql STABLE AS $$
    SELECT CASE
        WHEN student_age(p_birth_date) BETWEEN 10 AND 12 THEN '10-12'
        WHEN student_age(p_birth_date) BETWEEN 13 AND 15 THEN '13-15'
        WHEN student_age(p_birth_date) BETWEEN 16 AND 18 THEN '16-18'
    END
$$;
CREATE FUNCTION trg_student_birth_date() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.birth_date > CURRENT_DATE THEN
        RAISE EXCEPTION 'birth_date cannot be in the future';
    END IF;
    NEW.grade_band := student_age_band(NEW.birth_date);
    IF NEW.grade_band IS NULL THEN
        RAISE EXCEPTION 'Learner age must be between 10 and 18 (got %)', student_age(NEW.birth_date);
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER student_profile_birth_date BEFORE INSERT OR UPDATE OF birth_date ON student_profile
    FOR EACH ROW EXECUTE FUNCTION trg_student_birth_date();
CREATE FUNCTION refresh_grade_bands() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
    UPDATE student_profile
       SET grade_band = COALESCE(student_age_band(birth_date), '16-18')
     WHERE grade_band IS DISTINCT FROM COALESCE(student_age_band(birth_date), '16-18');
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;
CREATE FUNCTION trg_check_profile_role() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actual text;
BEGIN
    SELECT role INTO actual FROM users WHERE id = NEW.user_id;
    IF actual IS DISTINCT FROM TG_ARGV[0] THEN
        RAISE EXCEPTION '% requires a user with role %', TG_TABLE_NAME, TG_ARGV[0];
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER student_profile_role BEFORE INSERT OR UPDATE OF user_id ON student_profile
    FOR EACH ROW EXECUTE FUNCTION trg_check_profile_role('student');
CREATE TRIGGER parent_profile_role BEFORE INSERT OR UPDATE OF user_id ON parent_profile
    FOR EACH ROW EXECUTE FUNCTION trg_check_profile_role('parent');

CREATE TABLE audit_log (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_user_id integer REFERENCES users(id) ON DELETE SET NULL,
    action        varchar(100) NOT NULL,
    target_type   varchar(50),
    target_id     integer,
    details_json  jsonb,                    
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE refresh_token (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id     integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash  varchar(64) NOT NULL UNIQUE,   -- SHA-256 of the opaque token
    family_id   uuid NOT NULL,                 -- all tokens of one login
    expires_at  timestamptz NOT NULL,          -- 7 days, renewed on use
    revoked_at  timestamptz,                   -- NULL = still active
    replaced_by bigint REFERENCES refresh_token(id),
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- 2) PARENT <-> STUDENT LINKING
-- ---------------------------------------------------------------------
CREATE TABLE parent_link_code (
    id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id     integer NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
    parent_email   varchar(255) NOT NULL,         
    parent_id      integer REFERENCES parent_profile(id) ON DELETE CASCADE,  
    code_hash      varchar(255) NOT NULL,
    attempts_count integer NOT NULL DEFAULT 0 CHECK (attempts_count >= 0),
    expires_at     timestamptz NOT NULL,
    approved_at    timestamptz,                    
    used_at        timestamptz,                    
    replaced_at    timestamptz,                 
    created_at     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT chk_parent_email_lower CHECK (parent_email = lower(parent_email)),
    CONSTRAINT chk_used_requires_approval CHECK (
        used_at IS NULL OR (parent_id IS NOT NULL AND approved_at IS NOT NULL)
    ),
    CONSTRAINT chk_used_not_replaced CHECK (used_at IS NULL OR replaced_at IS NULL)
);
CREATE UNIQUE INDEX uq_plc_one_open ON parent_link_code (student_id, parent_email)
    WHERE used_at IS NULL AND replaced_at IS NULL;

CREATE TABLE parent_student_link (
    id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent_id    integer NOT NULL REFERENCES parent_profile(id)  ON DELETE CASCADE,
    student_id   integer NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
    link_code_id integer REFERENCES parent_link_code(id) ON DELETE SET NULL,
    status       text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','active','revoked','rejected','expired')),
    created_at   timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz,                     
    confirmed_at timestamptz,
    revoked_at   timestamptz,
    revoked_by   text CHECK (revoked_by IN ('parent','student','admin')),
    CONSTRAINT chk_link_dates CHECK (
        (status <> 'active'  OR confirmed_at IS NOT NULL) AND
        (status <> 'revoked' OR (revoked_at IS NOT NULL AND revoked_by IS NOT NULL))
    )
);
CREATE UNIQUE INDEX uq_psl_open ON parent_student_link (parent_id, student_id)
    WHERE status IN ('pending','active');
CREATE FUNCTION trg_limit_parents() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IN ('pending','active') AND (
        SELECT count(*) FROM parent_student_link
        WHERE student_id = NEW.student_id AND status IN ('pending','active')
          AND id IS DISTINCT FROM NEW.id) >= 2 THEN
        RAISE EXCEPTION 'A student cannot have more than 2 linked parents';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER limit_parents BEFORE INSERT OR UPDATE ON parent_student_link
    FOR EACH ROW EXECUTE FUNCTION trg_limit_parents();
CREATE FUNCTION trg_activate_student_on_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status = 'active' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'active') THEN
        UPDATE users u
           SET account_status = 'active', activation_deadline = NULL
          FROM student_profile s
         WHERE s.id = NEW.student_id AND u.id = s.user_id
           AND u.account_status = 'pending_parent_link';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER activate_student_on_link AFTER INSERT OR UPDATE OF status ON parent_student_link
    FOR EACH ROW EXECUTE FUNCTION trg_activate_student_on_link();
CREATE TABLE subscription (
    id               integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id       integer NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
    parent_id        integer REFERENCES parent_profile(id) ON DELETE SET NULL,
    plan             text NOT NULL CHECK (plan IN ('monthly','annual')),
    status           text NOT NULL CHECK (status IN ('pending','active','cancelled','expired')),
    started_at       timestamptz NOT NULL DEFAULT now(),
    renews_at        timestamptz,
    cancelled_at     timestamptz,
    payment_provider varchar(50),
    provider_ref     varchar(255),               
    CONSTRAINT chk_sub_paid_has_renews CHECK (status NOT IN ('active','cancelled') OR renews_at IS NOT NULL),
    CONSTRAINT chk_sub_cancelled_has_date CHECK (status <> 'cancelled' OR cancelled_at IS NOT NULL)
);
CREATE UNIQUE INDEX uq_sub_one_active ON subscription (student_id) WHERE status IN ('active','cancelled');
CREATE TABLE payment_event (
    id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    subscription_id   integer NOT NULL REFERENCES subscription(id) ON DELETE CASCADE,
    provider          varchar(50) NOT NULL,           
    provider_event_id varchar(255) NOT NULL UNIQUE,    
    event_type        varchar(50) NOT NULL,            
    success           boolean NOT NULL,                
    amount_cents      integer,
    currency          varchar(3),
    payload           jsonb,                          
    created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE deletion_request (
    id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id   integer REFERENCES student_profile(id) ON DELETE SET NULL,
    requested_by integer REFERENCES parent_profile(id)  ON DELETE SET NULL,
    status       text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','approved','completed','rejected')),
    requested_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz
);

-- ---------------------------------------------------------------------
-- 3) CURRICULUM (Arabic + English)
-- ---------------------------------------------------------------------
CREATE TABLE domains (
    id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code        varchar(50) NOT NULL UNIQUE,       
    title_ar    varchar(200) NOT NULL,
    title_en    varchar(200) NOT NULL,
    order_index integer NOT NULL DEFAULT 0
);

CREATE TABLE competencies (
    id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    domain_id   integer NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
    title_ar    varchar(200) NOT NULL,
    title_en    varchar(200) NOT NULL,
    order_index integer NOT NULL DEFAULT 0
);

CREATE TABLE skills (
    id               integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    competency_id    integer NOT NULL REFERENCES competencies(id) ON DELETE CASCADE,
    code             varchar(20) NOT NULL UNIQUE,  
    title_ar         varchar(200) NOT NULL,
    title_en         varchar(200) NOT NULL,
    description_ar   text,
    description_en   text,
    age_band         varchar(10) CHECK (age_band IN ('10-12','13-15','16-18','10-15','13-18')),
    difficulty_level text CHECK (difficulty_level IN ('beginner','intermediate','advanced')),
    -- BKT parameters (refitted after the pilot)
    bkt_p_init       numeric(5,4) CHECK (bkt_p_init  BETWEEN 0 AND 1),
    bkt_p_learn      numeric(5,4) CHECK (bkt_p_learn BETWEEN 0 AND 1),
    bkt_p_guess      numeric(5,4) CHECK (bkt_p_guess BETWEEN 0 AND 1),
    bkt_p_slip       numeric(5,4) CHECK (bkt_p_slip  BETWEEN 0 AND 1),
    is_mvp           boolean NOT NULL DEFAULT false,
    is_published     boolean NOT NULL DEFAULT false
);

CREATE TABLE skill_prerequisite (
    skill_id              integer NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    prerequisite_skill_id integer NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    requirement_type      text NOT NULL DEFAULT 'required'
                          CHECK (requirement_type IN ('required','recommended')),
    PRIMARY KEY (skill_id, prerequisite_skill_id),
    CHECK (skill_id <> prerequisite_skill_id)
);

CREATE FUNCTION trg_prevent_prereq_cycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        WITH RECURSIVE chain(skill_id) AS (
            SELECT NEW.prerequisite_skill_id
            UNION
            SELECT sp.prerequisite_skill_id
            FROM skill_prerequisite sp JOIN chain c ON sp.skill_id = c.skill_id
        )
        SELECT 1 FROM chain WHERE skill_id = NEW.skill_id
    ) THEN
        RAISE EXCEPTION 'Prerequisite cycle detected between skills % and %',
            NEW.skill_id, NEW.prerequisite_skill_id;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER skill_prerequisite_no_cycle BEFORE INSERT OR UPDATE ON skill_prerequisite
    FOR EACH ROW EXECUTE FUNCTION trg_prevent_prereq_cycle();

CREATE TABLE lesson (
    id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    domain_id      integer NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
    unit           varchar(10) NOT NULL,           
    code           varchar(20) NOT NULL UNIQUE,    
    title_ar       varchar(200) NOT NULL,
    title_en       varchar(200) NOT NULL,
    objectives_ar  text,
    objectives_en  text,
    content_ar     text,
    content_en     text,
    is_premium     boolean NOT NULL DEFAULT false,
    is_published   boolean NOT NULL DEFAULT false,
    order_index    integer NOT NULL DEFAULT 0
);

CREATE TABLE lesson_skill (
    lesson_id      integer NOT NULL REFERENCES lesson(id) ON DELETE CASCADE,
    skill_id       integer NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    role_in_lesson text NOT NULL DEFAULT 'primary'
                   CHECK (role_in_lesson IN ('primary','secondary','review')),
    weight         numeric(4,3) NOT NULL DEFAULT 1 CHECK (weight >= 0 AND weight <= 1),
    PRIMARY KEY (lesson_id, skill_id)
);

CREATE TABLE activities (
    id                  integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    lesson_id           integer REFERENCES lesson(id) ON DELETE CASCADE,
    skill_id            integer NOT NULL REFERENCES skills(id),   
    type                text NOT NULL CHECK (type IN (
                            'single_choice','multiple_select','true_false','scenario',
                            'practical_task','troubleshooting','simulation','mission_step')),
    question_set        text NOT NULL CHECK (question_set IN (
                            'practice','quiz','alternative','activity','diagnostic','challenge')),
    simulation_template varchar(10),                             
    variant_number      integer NOT NULL DEFAULT 1,
    difficulty          text CHECK (difficulty IN ('easy','medium','hard')),
    title_ar            varchar(200),
    title_en            varchar(200),
    is_published        boolean NOT NULL DEFAULT false,
    payload_json        jsonb,
    CHECK (type <> 'simulation' OR simulation_template IS NOT NULL),
    CHECK (lesson_id IS NOT NULL OR question_set IN ('diagnostic','challenge'))
);

CREATE TABLE activity_hints (
    id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    activity_id  integer NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
    hint_order   integer NOT NULL CHECK (hint_order BETWEEN 1 AND 3),  
    hint_text_ar text NOT NULL,
    hint_text_en text NOT NULL,
    UNIQUE (activity_id, hint_order)
);

CREATE FUNCTION trg_no_hints_for_assessments() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE qs text;
BEGIN
    SELECT question_set INTO qs FROM activities WHERE id = NEW.activity_id;
    IF qs IN ('quiz','diagnostic','challenge') THEN
        RAISE EXCEPTION 'Hints are not allowed for % questions', qs;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER activity_hints_no_assessment BEFORE INSERT OR UPDATE OF activity_id ON activity_hints
    FOR EACH ROW EXECUTE FUNCTION trg_no_hints_for_assessments();

CREATE TABLE misconception (
    id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    skill_id       integer NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    code           varchar(50) NOT NULL UNIQUE,   
    description_ar text NOT NULL,
    description_en text NOT NULL
);

CREATE TABLE activity_misconception (
    activity_id      integer NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
    misconception_id integer NOT NULL REFERENCES misconception(id) ON DELETE CASCADE,
    trigger_ref      varchar(100) NOT NULL,        
    PRIMARY KEY (activity_id, misconception_id, trigger_ref)
);

-- ---------------------------------------------------------------------
-- 4) STUDENT LEARNING DATA
-- ---------------------------------------------------------------------
CREATE TABLE diagnostic_session (
    id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id   integer NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
    form         varchar(20) NOT NULL,
    status       text NOT NULL DEFAULT 'in_progress'
                 CHECK (status IN ('in_progress','completed','abandoned')),
    answers_json jsonb,
    result_json  jsonb,
    started_at   timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz
);

CREATE TABLE lesson_progress (
    id                  integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id          integer NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
    lesson_id           integer NOT NULL REFERENCES lesson(id) ON DELETE CASCADE,
    content_completed   boolean NOT NULL DEFAULT false,
    best_quiz_score     numeric(5,2) CHECK (best_quiz_score BETWEEN 0 AND 100),
    practical_completed boolean NOT NULL DEFAULT false,
    is_completed        boolean NOT NULL DEFAULT false,
    started_at          timestamptz NOT NULL DEFAULT now(),
    completed_at        timestamptz,
    updated_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (student_id, lesson_id),
    CHECK (NOT is_completed OR (content_completed AND practical_completed
                                AND COALESCE(best_quiz_score, 0) >= 70))
);

CREATE TABLE attempts (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id         integer NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
    activity_id        integer NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
    attempt_number     integer NOT NULL DEFAULT 1 CHECK (attempt_number > 0),
    is_correct         boolean,                  
    mistakes_count     integer NOT NULL DEFAULT 0 CHECK (mistakes_count >= 0),
    time_spent_sec     integer NOT NULL DEFAULT 0 CHECK (time_spent_sec >= 0),  
    used_hint          boolean NOT NULL DEFAULT false,
    hints_used_count   integer NOT NULL DEFAULT 0 CHECK (hints_used_count >= 0),
    step_accuracy      numeric(5,4) CHECK (step_accuracy BETWEEN 0 AND 1),
    independence_score numeric(5,4) CHECK (independence_score BETWEEN 0 AND 1),
    new_mastery        numeric(5,4) CHECK (new_mastery BETWEEN 0 AND 1),
    student_answer     jsonb,
    created_at         timestamptz NOT NULL DEFAULT now(),   
    UNIQUE (student_id, activity_id, attempt_number)
);

CREATE TABLE attempt_hints (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    attempt_id bigint  NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
    hint_id    integer NOT NULL REFERENCES activity_hints(id) ON DELETE CASCADE,
    opened_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (attempt_id, hint_id)
);

CREATE TABLE attempt_misconception (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    attempt_id       bigint  NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
    misconception_id integer NOT NULL REFERENCES misconception(id) ON DELETE CASCADE,
    UNIQUE (attempt_id, misconception_id)
);

CREATE TABLE skill_mastery (
    id                            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id                    integer NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
    skill_id                      integer NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    status                        text NOT NULL DEFAULT 'locked'         
                                  CHECK (status IN ('locked','unlocked','unlocked_by_challenge')),
    mastery_score                 numeric(5,4) CHECK (mastery_score BETWEEN 0 AND 1), 
    comprehension_score           numeric(5,4) CHECK (comprehension_score BETWEEN 0 AND 1),
    confidence_level              text CHECK (confidence_level IN ('low','medium','high')),
    observations_count            integer NOT NULL DEFAULT 0 CHECK (observations_count >= 0),
    attempt_count                 integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    correct_count                 integer NOT NULL DEFAULT 0 CHECK (correct_count >= 0),
    independent_practical_success boolean NOT NULL DEFAULT false,
    next_action                   text,
    mastery_band                  text NOT NULL DEFAULT 'not_enough_evidence'   
                                  CHECK (mastery_band IN ('not_enough_evidence','beginning','developing',
                                                          'nearly_mastered','mastered')),
    updated_at                    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (student_id, skill_id),
    CHECK (correct_count <= attempt_count)
);

CREATE TABLE learning_gap (
    id               integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id       integer NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
    skill_id         integer NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    misconception_id integer REFERENCES misconception(id) ON DELETE SET NULL,  
    gap_severity     text NOT NULL CHECK (gap_severity IN ('low','medium','high')),
    is_resolved      boolean NOT NULL DEFAULT false,
    detected_at      timestamptz NOT NULL DEFAULT now(),
    resolved_at      timestamptz,
    CHECK (is_resolved = (resolved_at IS NOT NULL))
);

CREATE TABLE challenge_attempt (
    id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id   integer NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
    skill_id     integer NOT NULL REFERENCES skills(id) ON DELETE CASCADE,  
    form         varchar(20),
    score        numeric(5,2) CHECK (score BETWEEN 0 AND 100),
    passed       boolean NOT NULL DEFAULT false,
    answers_json jsonb,
    started_at   timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz
);

CREATE TABLE recommendation (
    id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id     integer NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
    skill_id       integer REFERENCES skills(id) ON DELETE CASCADE,      
    lesson_id      integer REFERENCES lesson(id) ON DELETE SET NULL,
    activity_id    integer REFERENCES activities(id) ON DELETE SET NULL,
    type           text NOT NULL CHECK (type IN (
                       'alternative_question','continue_lesson','reinforcement','independent_practice',
                       'mission','new_skill','challenge','prerequisite_review',
                       'diagnostic','start_here','none')),
    tier           smallint CHECK (tier BETWEEN 0 AND 7),                       
    target_json    jsonb,                 
    explanation_ar text,
    explanation_en text,
    reason_code    varchar(40),
    rules_version  varchar(30),           
    score          numeric(6,4),          
    details_json   jsonb,             
    unseen         boolean NOT NULL DEFAULT true,
    difficulty_fit numeric(5,4),
    outcome_status text NOT NULL DEFAULT 'pending'
                   CHECK (outcome_status IN ('pending','accepted','declined','completed')),
    mastery_gain   numeric(5,4),
    created_at     timestamptz NOT NULL DEFAULT now(),
    responded_at   timestamptz
);

-- ---------------------------------------------------------------------
-- 5) ACHIEVEMENTS (SRS FR-EVAL-07 .. FR-EVAL-22)
-- ---------------------------------------------------------------------
CREATE TABLE achievement (
    id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code           varchar(50) NOT NULL UNIQUE,
    title_ar       varchar(200) NOT NULL,
    title_en       varchar(200) NOT NULL,
    description_ar text,
    description_en text,
    is_repeatable  boolean NOT NULL DEFAULT false
);

CREATE TABLE student_achievement (
    id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id     integer NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
    achievement_id integer NOT NULL REFERENCES achievement(id) ON DELETE CASCADE,
    skill_id       integer REFERENCES skills(id)  ON DELETE CASCADE,   
    domain_id      integer REFERENCES domains(id) ON DELETE CASCADE,   
    repeat_no      integer NOT NULL DEFAULT 1 CHECK (repeat_no > 0),
    awarded_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_student_achievement ON student_achievement
    (student_id, achievement_id, COALESCE(skill_id, 0), COALESCE(domain_id, 0), repeat_no);
CREATE FUNCTION trg_achievement_repeat() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.repeat_no > 1 AND NOT (SELECT is_repeatable FROM achievement WHERE id = NEW.achievement_id) THEN
        RAISE EXCEPTION 'Achievement % is not repeatable', NEW.achievement_id;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER student_achievement_repeat BEFORE INSERT OR UPDATE ON student_achievement
    FOR EACH ROW EXECUTE FUNCTION trg_achievement_repeat();

-- ---------------------------------------------------------------------
-- 6) INDEXES (all foreign keys + common lookups)
-- ---------------------------------------------------------------------
CREATE INDEX ix_prt_user           ON password_reset_token (user_id);
CREATE INDEX ix_rt_user_active     ON refresh_token (user_id) WHERE revoked_at IS NULL;
CREATE INDEX ix_plc_student        ON parent_link_code (student_id);
CREATE INDEX ix_plc_parent         ON parent_link_code (parent_id);
CREATE INDEX ix_plc_parent_email   ON parent_link_code (parent_email);
CREATE INDEX ix_psl_student        ON parent_student_link (student_id);
CREATE INDEX ix_psl_parent         ON parent_student_link (parent_id);
CREATE INDEX ix_psl_link_code      ON parent_student_link (link_code_id);
CREATE INDEX ix_sub_student        ON subscription (student_id);
CREATE INDEX ix_sub_parent         ON subscription (parent_id);
CREATE INDEX ix_pe_subscription    ON payment_event (subscription_id);
CREATE INDEX ix_delreq_student     ON deletion_request (student_id);
CREATE INDEX ix_delreq_parent      ON deletion_request (requested_by);
CREATE INDEX ix_audit_actor        ON audit_log (actor_user_id);
CREATE INDEX ix_audit_target       ON audit_log (target_type, target_id);
CREATE INDEX ix_comp_domain        ON competencies (domain_id);
CREATE INDEX ix_skill_comp         ON skills (competency_id);
CREATE INDEX ix_skillpre_prereq    ON skill_prerequisite (prerequisite_skill_id);
CREATE INDEX ix_lesson_domain_unit ON lesson (domain_id, unit, order_index);
CREATE INDEX ix_lessonskill_skill  ON lesson_skill (skill_id);
CREATE INDEX ix_act_lesson         ON activities (lesson_id, question_set);
CREATE INDEX ix_act_skill          ON activities (skill_id, question_set);
CREATE INDEX ix_misc_skill         ON misconception (skill_id);
CREATE INDEX ix_actmisc_misc       ON activity_misconception (misconception_id);
CREATE INDEX ix_diag_student       ON diagnostic_session (student_id);
CREATE INDEX ix_lp_lesson          ON lesson_progress (lesson_id);
CREATE INDEX ix_att_student        ON attempts (student_id, created_at DESC);
CREATE INDEX ix_att_activity       ON attempts (activity_id);
CREATE INDEX ix_atthint_hint       ON attempt_hints (hint_id);
CREATE INDEX ix_attmisc_misc       ON attempt_misconception (misconception_id);
CREATE INDEX ix_sm_skill           ON skill_mastery (skill_id);
CREATE INDEX ix_gap_student_open   ON learning_gap (student_id) WHERE NOT is_resolved;
CREATE INDEX ix_gap_skill          ON learning_gap (skill_id);
CREATE INDEX ix_gap_misc           ON learning_gap (misconception_id);
CREATE INDEX ix_chal_student       ON challenge_attempt (student_id);
CREATE INDEX ix_chal_skill         ON challenge_attempt (skill_id);
CREATE INDEX ix_rec_student        ON recommendation (student_id, created_at DESC);
CREATE INDEX ix_rec_skill          ON recommendation (skill_id);
CREATE INDEX ix_rec_lesson         ON recommendation (lesson_id);
CREATE INDEX ix_rec_activity       ON recommendation (activity_id);
CREATE INDEX ix_sach_achievement   ON student_achievement (achievement_id);
CREATE INDEX ix_sach_skill         ON student_achievement (skill_id);
CREATE INDEX ix_sach_domain        ON student_achievement (domain_id);
CREATE INDEX ix_users_pending      ON users (activation_deadline) WHERE account_status = 'pending_parent_link';

-- ---------------------------------------------------------------------
-- 7) CLEANUP: delete student accounts whose parent never linked
-- ---------------------------------------------------------------------
CREATE FUNCTION purge_unlinked_students() RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
    DELETE FROM users
    WHERE role = 'student'
      AND account_status = 'pending_parent_link'
      AND activation_deadline < now();
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;

-- ---------------------------------------------------------------------
-- 8) SUBSCRIPTION EXPIRY
-- ---------------------------------------------------------------------
CREATE FUNCTION expire_subscriptions() RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
    UPDATE subscription
       SET status = 'expired'
     WHERE (status IN ('active','cancelled') AND renews_at < now())
        OR (status = 'pending' AND started_at < now() - interval '1 day');
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;
CREATE UNIQUE INDEX uq_diag_one_in_progress ON diagnostic_session (student_id)
    WHERE status = 'in_progress';

COMMIT;
