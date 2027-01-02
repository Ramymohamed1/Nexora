import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
type SchemaObj = Record<string, unknown>;

const ref = (name: string): SchemaObj => ({ $ref: `#/components/schemas/${name}` });
const arr = (items: SchemaObj): SchemaObj => ({ type: 'array', items });
const str = (extra: SchemaObj = {}): SchemaObj => ({ type: 'string', ...extra });
const int = (extra: SchemaObj = {}): SchemaObj => ({ type: 'integer', ...extra });
const num = (extra: SchemaObj = {}): SchemaObj => ({ type: 'number', ...extra });
const bool = (extra: SchemaObj = {}): SchemaObj => ({ type: 'boolean', ...extra });

const nullable = (schema: SchemaObj): SchemaObj =>
  '$ref' in schema
    ? { anyOf: [schema, { type: 'null' }] }
    : { ...schema, type: Array.isArray(schema.type) ? [...schema.type, 'null'] : [schema.type, 'null'] };

const INT_ID = int({ format: 'int32', minimum: 1, example: 1 });
const BIG_ID = int({ format: 'int64', minimum: 1, example: 101 });
const TS = str({ format: 'date-time', description: 'ISO-8601 UTC timestamp' });
const DATE = str({ format: 'date', description: 'YYYY-MM-DD' });
const ANY_OBJ: SchemaObj = { type: 'object', additionalProperties: true };

const obj = (
  props: Record<string, SchemaObj>,
  required: string[] = Object.keys(props),
  description?: string
): SchemaObj => {
  const schema: SchemaObj = { type: 'object', properties: props };
  if (required.length) schema.required = required;
  if (description) schema.description = description;
  return schema;
};

const ok = (data: SchemaObj): SchemaObj => obj({ success: { type: 'boolean', const: true }, data });
const okPage = (items: SchemaObj): SchemaObj =>
  obj({ success: { type: 'boolean', const: true }, data: arr(items), meta: ref('PageMeta') });

const enumType = (...values: string[]): SchemaObj => ({ type: 'string', enum: values });
const bilingReq = (base: string): Record<string, SchemaObj> => ({
  [`${base}_ar`]: str(),
  [`${base}_en`]: str(),
});
const bilingOpt = (base: string): Record<string, SchemaObj> => ({
  [`${base}_ar`]: nullable(str()),
  [`${base}_en`]: nullable(str()),
});

const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'INVALID_CREDENTIALS',
  'ACCOUNT_SUSPENDED',
  'PARENT_LINK_REQUIRED',
  'USERNAME_TAKEN',
  'EMAIL_TAKEN',
  'AGE_OUT_OF_RANGE',
  'CODE_INVALID',
  'CODE_EXPIRED',
  'PARENT_APPROVAL_PENDING',
  'CODE_ATTEMPTS_EXCEEDED',
  'PARENT_LIMIT_REACHED',
  'LINK_ALREADY_EXISTS',
  'NOT_LINKED',
  'HINTS_NOT_ALLOWED',
  'NO_MORE_HINTS',
  'ATTEMPT_ALREADY_SUBMITTED',
  'PREREQUISITES_NOT_MET',
  'PREMIUM_REQUIRED',
  'SUBSCRIPTION_ALREADY_ACTIVE',
  'PREREQUISITE_CYCLE',
  'LESSON_NOT_PUBLISHABLE',
  'RATE_LIMITED',
  'INVALID_SIGNATURE',
  'PAYMENT_PROVIDER_UNAVAILABLE',
];

const activityProps = (payloadDescription: string): Record<string, SchemaObj> => ({
  id: INT_ID,
  lesson_id: nullable(INT_ID),
  skill_id: INT_ID,
  type: ref('ActivityType'),
  question_set: ref('QuestionSet'),
  simulation_template: nullable(str({ maxLength: 10 })),
  variant_number: int({ minimum: 1 }),
  difficulty: nullable(ref('ActivityDifficulty')),
  ...bilingOpt('title'),
  is_published: bool(),
  payload_json: nullable({ ...ANY_OBJ, description: payloadDescription }),
});

const schemas: Record<string, SchemaObj> = {
  // ---------- Enums (aligned with the PostgreSQL CHECK constraints) ----------
  UserRole: enumType('student', 'parent', 'admin'),
  AccountStatus: enumType('pending_parent_link', 'active', 'suspended'),
  PreferredLanguage: enumType('ar', 'en'),
  LearningMode: enumType('self_directed', 'personalized'),
  StudentAgeBand: enumType('10-12', '13-15', '16-18'),
  SkillAgeBand: enumType('10-12', '13-15', '16-18', '10-15', '13-18'),
  SkillDifficulty: enumType('beginner', 'intermediate', 'advanced'),
  RequirementType: enumType('required', 'recommended'),
  LessonSkillRole: enumType('primary', 'secondary', 'review'),
  LinkStatus: enumType('pending', 'active', 'revoked', 'rejected', 'expired'),
  RevokedBy: enumType('parent', 'student', 'admin'),
  SubscriptionPlan: enumType('monthly', 'annual'),
  SubscriptionStatus: enumType('pending', 'active', 'cancelled', 'expired'),
  DeletionStatus: enumType('pending', 'approved', 'completed', 'rejected'),
  ActivityType: enumType(
    'single_choice',
    'multiple_select',
    'true_false',
    'scenario',
    'practical_task',
    'troubleshooting',
    'simulation',
    'mission_step'
  ),
  QuestionSet: enumType('practice', 'quiz', 'alternative', 'activity', 'diagnostic', 'challenge'),
  ActivityDifficulty: enumType('easy', 'medium', 'hard'),
  DiagnosticStatus: enumType('in_progress', 'completed', 'abandoned'),
  MasteryStatus: enumType('locked', 'unlocked', 'unlocked_by_challenge'),
  ConfidenceLevel: enumType('low', 'medium', 'high'),
  MasteryBand: enumType('not_enough_evidence', 'beginning', 'developing', 'nearly_mastered', 'mastered'),
  GapSeverity: enumType('low', 'medium', 'high'),
  RecommendationType: enumType(
    'alternative_question',
    'continue_lesson',
    'reinforcement',
    'independent_practice',
    'mission',
    'new_skill',
    'challenge',
    'prerequisite_review',
    'diagnostic',
    'start_here',
    'none'
  ),
  OutcomeStatus: enumType('pending', 'accepted', 'declined', 'completed'),
  ErrorCode: enumType(...ERROR_CODES),

  // ---------- Common ----------
  Error: obj(
    {
      success: { type: 'boolean', const: false },
      message: str(),
      code: ref('ErrorCode'),
      details: arr(obj({ field: str(), message: str() })),
    },
    ['success', 'message', 'code']
  ),
  PageMeta: obj({
    page: int({ minimum: 1 }),
    limit: int({ minimum: 1, maximum: 100 }),
    total: int({ minimum: 0 }),
  }),

  // ---------- Auth ----------
  User: obj({
    id: INT_ID,
    username: str({ maxLength: 50 }),
    email: nullable(str({ format: 'email' })),
    role: ref('UserRole'),
    account_status: ref('AccountStatus'),
    preferred_language: ref('PreferredLanguage'),
    activation_deadline: nullable(TS),
    created_at: TS,
  }),
  RegisterStudentRequest: obj(
    {
      role: { type: 'string', const: 'student' },
      username: str({ minLength: 3, maxLength: 50 }),
      password: str({ minLength: 8, maxLength: 72 }),
      display_name: str({ maxLength: 100 }),
      birth_date: DATE,
      parent_email: str({
        format: 'email',
        description:
          "Parent's email (stored lowercase). The link code and the website link are sent to it automatically.",
      }),
      preferred_language: ref('PreferredLanguage'),
    },
    ['role', 'username', 'password', 'display_name', 'birth_date', 'parent_email'],
    'Student age computed from birth_date must be between 10 and 18, otherwise 422 AGE_OUT_OF_RANGE.'
  ),
  RegisterParentRequest: obj(
    {
      role: { type: 'string', const: 'parent' },
      username: str({ minLength: 3, maxLength: 50 }),
      email: str({ format: 'email' }),
      password: str({ minLength: 8, maxLength: 72 }),
      display_name: str({ maxLength: 100 }),
      phone: str({ maxLength: 30 }),
      preferred_language: ref('PreferredLanguage'),
    },
    ['role', 'username', 'email', 'password', 'display_name']
  ),
  RegisterRequest: {
    oneOf: [ref('RegisterStudentRequest'), ref('RegisterParentRequest')],
    discriminator: {
      propertyName: 'role',
      mapping: {
        student: '#/components/schemas/RegisterStudentRequest',
        parent: '#/components/schemas/RegisterParentRequest',
      },
    },
  },
  LoginRequest: obj({
    identifier: str({ description: 'Students: username. Parents/admins: username or email.' }),
    password: str(),
  }),
  RefreshRequest: obj({ refreshToken: str({ description: 'The opaque refresh token received at login or at the previous refresh' }) }),
  AuthResponse: obj({
    accessToken: str({ description: 'Stateless JWT, valid 15 minutes.' }),
    refreshToken: str({ description: 'Random opaque token (not a JWT), valid 7 days, rotated on every refresh. Stored hashed in the refresh_token table.' }),
    scope: enumType('full', 'link_only'),
    user: ref('User'),
  }, ['accessToken', 'refreshToken', 'scope', 'user'], 'scope = link_only for students in pending_parent_link: only the endpoints marked x-allowed-while-pending are usable.'),
  PasswordResetRequest: obj({
    username: str({
      description: "Students: the code is sent to the linked parent's email; if no parent is linked yet (pending_parent_link), to the parent_email of the open link code. Parents/admins: to their own email.",
    }),
  }),
  PasswordResetVerifyRequest: obj({
    username: str(),
    code: str({ description: 'The code received by email' }),
  }),
  PasswordResetConfirm: obj({
    username: str(),
    code: str(),
    newPassword: str({ minLength: 8, maxLength: 72 }),
  }),
  UpdateLanguageRequest: obj({ preferred_language: ref('PreferredLanguage') }),

  // ---------- Profiles ----------
  StudentProfile: obj({
    id: INT_ID,
    user_id: INT_ID,
    display_name: str({ maxLength: 100 }),
    birth_date: DATE,
    grade_band: nullable(ref('StudentAgeBand')),
    learning_mode: ref('LearningMode'),
    diagnostic_completed: bool(),
    onboarding_completed: bool(),
    xp_points: int({ minimum: 0 }),
    streak_days: int({ minimum: 0 }),
    daily_goal_minutes: int({ minimum: 1 }),
  }),
  UpdateStudentProfileRequest: obj(
    {
      display_name: str({ maxLength: 100 }),
      learning_mode: ref('LearningMode'),
      onboarding_completed: bool(),
      daily_goal_minutes: int({ minimum: 1 }),
    },
    []
  ),
  ParentProfile: obj({
    id: INT_ID,
    user_id: INT_ID,
    display_name: str({ maxLength: 100 }),
    phone: nullable(str({ maxLength: 30 })),
  }),
  UpdateParentProfileRequest: obj(
    { display_name: str({ maxLength: 100 }), phone: nullable(str({ maxLength: 30 })) },
    []
  ),
  ResetChildPasswordRequest: obj({ new_password: str({ minLength: 8, maxLength: 72 }) }),

  // ---------- Parent <-> student linking ----------
  ParentLinkInvitationRequest: obj(
    {
      parent_email: str({
        format: 'email',
        description:
          'Optional. Omitted = resend to the email the current code was sent to. Sent and different = change of email: the old open code is marked replaced_at and the new code goes to the new email.',
      }),
    },
    []
  ),
  ParentLinkInvitation: obj({
    parent_email: str({ format: 'email' }),
    expires_at: TS,
    created_at: TS,
  }, ['parent_email', 'expires_at', 'created_at'], 'The code itself is never returned; it is only emailed to the parent.'),
  ApproveLinkCodeRequest: obj({ code: str({ description: 'Code received by email' }) }),
  ConfirmLinkCodeRequest: obj({
    code: str({ description: 'Code the parent shared with the student' }),
    confirm: bool({ description: 'true = student confirms (yes) and the link becomes active; false = reject' }),
  }),
  ParentStudentLink: obj({
    id: INT_ID,
    parent_id: INT_ID,
    student_id: INT_ID,
    link_code_id: nullable(INT_ID),
    status: ref('LinkStatus'),
    created_at: TS,
    expires_at: nullable(TS),
    confirmed_at: nullable(TS),
    revoked_at: nullable(TS),
    revoked_by: nullable(ref('RevokedBy')),
  }),

  // ---------- Subscriptions & privacy ----------
  Subscription: obj({
    id: INT_ID,
    student_id: INT_ID,
    parent_id: nullable(INT_ID),
    plan: ref('SubscriptionPlan'),
    status: ref('SubscriptionStatus'),
    started_at: TS,
    renews_at: nullable({ ...TS, description: 'Set by the server only after a verified payment webhook. While status = active it is the next renewal/charge date; once status = cancelled it is the END date of the paid period (the app must show "Premium ends on ...", not "renews on ...").' }),
    cancelled_at: nullable(TS),
    payment_provider: nullable(str({ maxLength: 50, description: 'Set by the server, never by the app.' })),
    provider_ref: nullable(str({ maxLength: 255, description: 'Payment provider order reference, set by the server.' })),
  }, undefined, 'status: pending (waiting for the first payment), active, cancelled (still valid until renews_at), expired (renews_at passed without a new payment). A student has at most one subscription in active or cancelled status at a time.'),
  CreateSubscriptionRequest: obj(
    {
      student_id: INT_ID,
      plan: ref('SubscriptionPlan'),
    },
    ['student_id', 'plan'],
    'No payment data ever comes from the app. The server creates the payment with the provider and decides when the subscription becomes active.'
  ),
  SubscriptionCheckout: obj(
    {
      subscription_id: INT_ID,
      checkout_url: nullable(str({ format: 'uri', description: "The payment provider's own payment page (Paymob), not a page of ours. Card data never touches our server." })),
      reactivated: bool({ description: 'true when a cancelled subscription that is still valid was reactivated: same row, no payment now, checkout_url is null, and the next charge happens at renews_at as usual.' }),
    },
    ['subscription_id', 'checkout_url', 'reactivated']
  ),
  PaymentWebhookPayload: {
    type: 'object',
    additionalProperties: true,
    description: 'Provider-defined payload (Paymob transaction callback). Only trusted after the HMAC signature is verified.',
  },
  DeletionRequest: obj({
    id: INT_ID,
    student_id: nullable(INT_ID),
    requested_by: nullable(INT_ID),
    status: ref('DeletionStatus'),
    requested_at: TS,
    completed_at: nullable(TS),
  }),
  CreateDeletionRequest: obj({ student_id: INT_ID }),

  // ---------- Curriculum ----------
  Domain: obj({ id: INT_ID, code: str({ maxLength: 50, example: 'HW' }), ...bilingReq('title'), order_index: int() }),
  Competency: obj({ id: INT_ID, domain_id: INT_ID, ...bilingReq('title'), order_index: int() }),
  AdminDomain: obj({ id: INT_ID, code: str({ maxLength: 50 }), ...bilingReq('title'), order_index: int(), competency_count: int({ minimum: 0 }), lesson_count: int({ minimum: 0 }) }),
  AdminCompetency: obj({ id: INT_ID, domain_id: INT_ID, ...bilingReq('title'), order_index: int(), skill_count: int({ minimum: 0 }) }),
  SkillPrerequisite: obj({
    skill_id: INT_ID,
    prerequisite_skill_id: INT_ID,
    requirement_type: ref('RequirementType'),
  }),
  Skill: obj(
    {
      id: INT_ID,
      competency_id: INT_ID,
      code: str({ maxLength: 20, example: 'HW-01' }),
      ...bilingReq('title'),
      ...bilingOpt('description'),
      age_band: nullable(ref('SkillAgeBand')),
      difficulty_level: nullable(ref('SkillDifficulty')),
      is_mvp: bool(),
      is_published: bool(),
      bkt_p_init: nullable(num({ minimum: 0, maximum: 1 })),
      bkt_p_learn: nullable(num({ minimum: 0, maximum: 1 })),
      bkt_p_guess: nullable(num({ minimum: 0, maximum: 1 })),
      bkt_p_slip: nullable(num({ minimum: 0, maximum: 1 })),
      prerequisites: arr(ref('SkillPrerequisite')),
    },
    ['id', 'competency_id', 'code', 'title_ar', 'title_en', 'is_mvp', 'is_published']
  ),
  LessonSkillMapping: obj({
    lesson_id: INT_ID,
    skill_id: INT_ID,
    role_in_lesson: ref('LessonSkillRole'),
    weight: num({ minimum: 0, maximum: 1 }),
  }),
  Lesson: obj(
    {
      id: INT_ID,
      domain_id: INT_ID,
      unit: str({ maxLength: 10 }),
      code: str({ maxLength: 20 }),
      ...bilingReq('title'),
      ...bilingOpt('objectives'),
      ...bilingOpt('content'),
      is_premium: bool(),
      is_published: bool(),
      order_index: int(),
      skills: arr(ref('LessonSkillMapping')),
      is_locked: bool({ description: 'Student lesson routes only: true when the lesson needs Premium and the caller does not have it.' }),
    },
    ['id', 'domain_id', 'unit', 'code', 'title_ar', 'title_en', 'is_premium', 'is_published', 'order_index']
  ),
  LessonProgress: obj({
    id: INT_ID,
    student_id: INT_ID,
    lesson_id: INT_ID,
    content_completed: bool(),
    best_quiz_score: nullable(num({ minimum: 0, maximum: 100 })),
    practical_completed: bool(),
    is_completed: bool({
      description: 'True when content_completed, practical_completed, and best_quiz_score >= 70',
    }),
    started_at: TS,
    completed_at: nullable(TS),
    updated_at: TS,
  }),
  UpdateLessonProgressRequest: obj(
    { content_completed: bool() },
    ['content_completed'],
    'Only the reading of the lesson content is reported by the app. practical_completed and best_quiz_score are computed by the server from graded attempts.'
  ),
  ActivityHint: obj({
    id: INT_ID,
    activity_id: INT_ID,
    hint_order: int({ minimum: 1, maximum: 3 }),
    ...bilingReq('hint_text'),
  }),
  // Student-facing: the answer key is removed from payload_json by the backend.
  StudentActivity: obj(
    activityProps('Question text, options and media only. The answer key is NEVER included.'),
    ['id', 'lesson_id', 'skill_id', 'type', 'question_set', 'simulation_template', 'variant_number', 'difficulty', 'title_ar', 'title_en', 'is_published', 'payload_json']
  ),
  // Admin-facing: full payload including the answer key.
  Activity: obj(
    activityProps('Full payload including the answer key (admin only).'),
    ['id', 'lesson_id', 'skill_id', 'type', 'question_set', 'simulation_template', 'variant_number', 'difficulty', 'title_ar', 'title_en', 'is_published', 'payload_json']
  ),
  Misconception: obj({ id: INT_ID, skill_id: INT_ID, code: str({ maxLength: 50 }), ...bilingReq('description') }),
  MisconceptionMapping: obj({
    id: INT_ID, skill_id: INT_ID, code: str({ maxLength: 50 }), ...bilingReq('description'),
    trigger_ref: str({ maxLength: 100, description: 'Canonical prefixed trigger: option:<wrongOptionId>, action:<wrongActionId>, targets, or a known payload section such as verify:<id>' }),
  }),
  AdminActivity: obj(
    {
      ...activityProps('Full payload including the answer key (admin only).'),
      hints: arr(ref('ActivityHint')),
      misconceptions: arr(ref('MisconceptionMapping')),
    },
    ['id', 'lesson_id', 'skill_id', 'type', 'question_set', 'simulation_template', 'variant_number', 'difficulty', 'title_ar', 'title_en', 'is_published', 'payload_json', 'hints', 'misconceptions']
  ),
  LessonMedia: obj(
    {
      code: str(), media_type: str(), source: nullable(str()), video_role: nullable(str()),
      placement: nullable(str()), language: nullable(str()), title: nullable(str()),
      channel: nullable(str()), url: nullable(str()), subtitles_url: nullable(str()),
      has_arabic_subtitles: bool(), duration_sec: nullable(int()), start_sec: nullable(int()),
      end_sec: nullable(int()), alt_ar: nullable(str()), alt_en: nullable(str()), order_index: int(),
    },
    ['code', 'media_type', 'has_arabic_subtitles', 'order_index']
  ),
  AdminLessonDetail: obj(
    {
      id: INT_ID, domain_id: INT_ID, unit: str({ maxLength: 10 }), code: str({ maxLength: 20 }),
      ...bilingReq('title'), ...bilingOpt('objectives'), ...bilingOpt('content'),
      is_premium: bool(), is_published: bool(), order_index: int(),
      skills: arr(ref('LessonSkillMapping')),
      content_json: nullable(ANY_OBJ),
      media: arr(ref('LessonMedia')),
      activity_counts: { type: 'object', additionalProperties: int({ minimum: 0 }) },
      publish_problems: arr(obj({ field: str(), message: str() })),
    },
    ['id', 'domain_id', 'unit', 'code', 'title_ar', 'title_en', 'is_premium', 'is_published', 'order_index', 'skills', 'activity_counts', 'publish_problems'],
    'Admin lesson detail. content_json and media are read-only here: authoring them through this API is rejected with 400.'
  ),

  // ---------- Diagnostic / attempts / mastery ----------
  DiagnosticSession: obj({
    id: INT_ID,
    student_id: INT_ID,
    form: str({ maxLength: 20 }),
    status: ref('DiagnosticStatus'),
    answers_json: nullable(ANY_OBJ),
    result_json: nullable(ANY_OBJ),
    started_at: TS,
    completed_at: nullable(TS),
  }),
  StartDiagnosticRequest: obj({ form: str({ maxLength: 20, description: 'Test form (e.g. T1/T2). Chosen by the server when omitted.' }) }, []),
  SaveDiagnosticAnswersRequest: obj({ answers_json: ANY_OBJ }),
  Attempt: obj({
    id: BIG_ID,
    student_id: INT_ID,
    activity_id: INT_ID,
    attempt_number: int({ minimum: 1 }),
    is_correct: nullable(bool()),
    mistakes_count: int({ minimum: 0 }),
    time_spent_sec: int({ minimum: 0 }),
    used_hint: bool(),
    hints_used_count: int({ minimum: 0 }),
    step_accuracy: nullable(num({ minimum: 0, maximum: 1 })),
    independence_score: nullable(num({ minimum: 0, maximum: 1 })),
    new_mastery: nullable(num({ minimum: 0, maximum: 1 })),
    student_answer: nullable(ANY_OBJ),
    created_at: TS,
  }, undefined, 'Every number here (is_correct, mistakes_count, time_spent_sec, hints_used_count, step_accuracy, independence_score, new_mastery) is computed by the server. created_at is the server clock at the start of the attempt.'),
  StartAttemptRequest: obj({ activity_id: INT_ID }),
  SubmitAttemptRequest: obj(
    {
      student_answer: {
        ...ANY_OBJ,
        description:
          'The raw answer only. For simulations / practical tasks send the log of the steps the student performed; the server re-evaluates it and computes the accuracy.',
      },
    },
    ['student_answer'],
    'The app sends the answer and nothing else. mistakes_count, step_accuracy, time_spent_sec and hints are computed by the server; any extra field is rejected with 400.'
  ),
  SkillMastery: obj({
    id: INT_ID,
    student_id: INT_ID,
    skill_id: INT_ID,
    status: ref('MasteryStatus'),
    mastery_score: nullable(num({ minimum: 0, maximum: 1 })),
    comprehension_score: nullable(num({ minimum: 0, maximum: 1 })),
    confidence_level: nullable(ref('ConfidenceLevel')),
    observations_count: int({ minimum: 0 }),
    attempt_count: int({ minimum: 0 }),
    correct_count: int({ minimum: 0 }),
    independent_practical_success: bool(),
    next_action: nullable(str()),
    mastery_band: ref('MasteryBand'),
    updated_at: TS,
  }),
  LearningGap: obj({
    id: INT_ID,
    student_id: INT_ID,
    skill_id: INT_ID,
    misconception_id: nullable(INT_ID),
    gap_severity: ref('GapSeverity'),
    is_resolved: bool(),
    detected_at: TS,
    resolved_at: nullable(TS),
  }),
  ChallengeAttemptRequest: obj({ answers_json: ANY_OBJ }, ['answers_json'], 'Answers only. The server grades them and computes score and passed.'),
  ChallengeAttempt: obj({
    id: INT_ID,
    student_id: INT_ID,
    skill_id: INT_ID,
    form: nullable(str({ maxLength: 20 })),
    score: nullable(num({ minimum: 0, maximum: 100 })),
    passed: bool(),
    answers_json: nullable(ANY_OBJ),
    started_at: TS,
    completed_at: nullable(TS),
  }),
  Recommendation: obj({
    id: INT_ID,
    student_id: INT_ID,
    skill_id: nullable(INT_ID),
    lesson_id: nullable(INT_ID),
    activity_id: nullable(INT_ID),
    type: ref('RecommendationType'),
    tier: nullable(int({ minimum: 0, maximum: 7 })),
    target_json: nullable(ANY_OBJ),
    ...bilingOpt('explanation'),
    reason_code: nullable(str({ maxLength: 40 })),
    rules_version: nullable(str({ maxLength: 30 })),
    score: nullable(num()),
    details_json: nullable(ANY_OBJ),
    unseen: bool(),
    difficulty_fit: nullable(num()),
    outcome_status: ref('OutcomeStatus'),
    mastery_gain: nullable(num()),
    created_at: TS,
    responded_at: nullable(TS),
  }),
  RespondRecommendationRequest: obj(
    { outcome_status: enumType('accepted', 'declined'), unseen: bool() },
    ['outcome_status'],
    'The student can only accept or decline. `completed` and mastery_gain are set by the server when the recommended activity is finished.'
  ),
  Achievement: obj({
    id: INT_ID,
    code: str({ maxLength: 50 }),
    ...bilingReq('title'),
    ...bilingOpt('description'),
    is_repeatable: bool(),
  }),
  StudentAchievement: obj(
    {
      id: INT_ID,
      student_id: INT_ID,
      achievement_id: INT_ID,
      skill_id: nullable(INT_ID),
      domain_id: nullable(INT_ID),
      repeat_no: int({ minimum: 1 }),
      awarded_at: TS,
      achievement: ref('Achievement'),
    },
    ['id', 'student_id', 'achievement_id', 'skill_id', 'domain_id', 'repeat_no', 'awarded_at']
  ),
  AttemptResult: obj({
    attempt: ref('Attempt'),
    skill_mastery: ref('SkillMastery'),
    detected_misconceptions: arr(ref('Misconception')),
    achievements_awarded: arr(ref('StudentAchievement')),
    next_recommendation: nullable(ref('Recommendation')),
  }),

  // ---------- Admin ----------
  AdminUpdateUserRequest: obj({ role: ref('UserRole'), account_status: ref('AccountStatus') }, []),
  UpsertDomainRequest: obj({ code: str({ maxLength: 50 }), ...bilingReq('title'), order_index: int() }, ['code', 'title_ar', 'title_en']),
  UpsertCompetencyRequest: obj({ domain_id: INT_ID, ...bilingReq('title'), order_index: int() }, ['domain_id', 'title_ar', 'title_en']),
  UpsertSkillRequest: obj(
    {
      competency_id: INT_ID,
      code: str({ maxLength: 20 }),
      ...bilingReq('title'),
      ...bilingOpt('description'),
      age_band: nullable(ref('SkillAgeBand')),
      difficulty_level: nullable(ref('SkillDifficulty')),
      bkt_p_init: num({ minimum: 0, maximum: 1 }),
      bkt_p_learn: num({ minimum: 0, maximum: 1 }),
      bkt_p_guess: num({ minimum: 0, maximum: 1 }),
      bkt_p_slip: num({ minimum: 0, maximum: 1 }),
      is_mvp: bool(),
      is_published: bool(),
    },
    ['competency_id', 'code', 'title_ar', 'title_en']
  ),
  SetPrerequisitesRequest: obj({
    prerequisites: arr(obj({ prerequisite_skill_id: INT_ID, requirement_type: ref('RequirementType') })),
  }),
  UpsertLessonRequest: obj(
    {
      domain_id: INT_ID,
      unit: str({ maxLength: 10 }),
      code: str({ maxLength: 20 }),
      ...bilingReq('title'),
      ...bilingOpt('objectives'),
      ...bilingOpt('content'),
      is_premium: bool(),
      is_published: bool(),
      order_index: int(),
      skills: arr(obj({ skill_id: INT_ID, role_in_lesson: ref('LessonSkillRole'), weight: num({ minimum: 0, maximum: 1 }) })),
    },
    ['domain_id', 'unit', 'code', 'title_ar', 'title_en'],
    'Lesson content_json/media authoring is not supported: sending content_json, media, lesson_media, contentJson or lessonMedia is refused with 400, never silently dropped.'
  ),
  UpsertActivityRequest: obj(
    {
      lesson_id: nullable(INT_ID),
      skill_id: INT_ID,
      type: ref('ActivityType'),
      question_set: ref('QuestionSet'),
      simulation_template: nullable(str({ maxLength: 10, description: 'Required when type = simulation' })),
      variant_number: int({ minimum: 1 }),
      difficulty: nullable(ref('ActivityDifficulty')),
      ...bilingOpt('title'),
      is_published: bool(),
      payload_json: ANY_OBJ,
    },
    ['skill_id', 'type', 'question_set'],
    'lesson_id may be null only when question_set is diagnostic or challenge. A quiz/diagnostic/challenge activity must use a gradable type.'
  ),
  UpsertHintsRequest: obj({
    hints: {
      type: 'array',
      maxItems: 3,
      items: obj({ hint_order: int({ minimum: 1, maximum: 3 }), ...bilingReq('hint_text') }),
    },
  }),
  UpsertMisconceptionRequest: obj(
    { skill_id: INT_ID, code: str({ maxLength: 50 }), ...bilingReq('description') },
    ['skill_id', 'code', 'description_ar', 'description_en']
  ),
  SetActivityMisconceptionsRequest: obj({
    mappings: arr(obj({ misconception_id: INT_ID, trigger_ref: str({ maxLength: 100, description: 'Wrong option/action id, bare or prefixed (option:/action:); normalised to the prefixed form, max 100 chars after normalisation' }) })),
  }),
  UpsertAchievementRequest: obj(
    { code: str({ maxLength: 50 }), ...bilingReq('title'), ...bilingOpt('description'), is_repeatable: bool() },
    ['code', 'title_ar', 'title_en']
  ),
  AuditLog: obj({
    id: BIG_ID,
    actor_user_id: nullable(INT_ID),
    action: str({ maxLength: 100 }),
    target_type: nullable(str({ maxLength: 50 })),
    target_id: nullable(INT_ID),
    details_json: nullable(ANY_OBJ),
    created_at: TS,
  }),
};

// ---------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------
const pathParam = (name: string, schema: SchemaObj = INT_ID, description = 'Resource identifier') => ({
  name,
  in: 'path',
  required: true,
  description,
  schema,
});
const queryParam = (name: string, schema: SchemaObj, description?: string) => ({
  name,
  in: 'query',
  required: false,
  schema,
  ...(description ? { description } : {}),
});
const PAGE_PARAMS = [
  queryParam('page', int({ minimum: 1, default: 1 })),
  queryParam('limit', int({ minimum: 1, maximum: 100, default: 20 })),
];

type Role = 'student' | 'parent' | 'admin';
const S: Role[] = ['student'];
const P: Role[] = ['parent'];
const A: Role[] = ['admin'];

const ERROR_TEXT: Record<string, string> = {
  '400': 'Validation error (code VALIDATION_ERROR)',
  '401': 'Missing or invalid access token',
  '403': 'Not allowed for this role or account status',
  '404': 'Resource not found',
  '409': 'Conflict with current state',
  '410': 'Code or request expired',
  '422': 'Business rule violated',
  '429': 'Too many attempts',
  '502': 'Payment provider unavailable (PAYMENT_PROVIDER_UNAVAILABLE)',
};

interface AddOptions {
  body?: SchemaObj;
  bodyExamples?: Record<string, unknown>;
  resp?: SchemaObj;
  params?: SchemaObj[];
  isPublic?: boolean;
  success?: string;
  roles?: Role[];
  page?: boolean;
  pendingOk?: boolean;
  description?: string;
  errors?: Record<string, string>;
}

const DEFAULT_ERROR_CODE: Record<string, string> = {
  '400': 'VALIDATION_ERROR',
  '401': 'UNAUTHORIZED',
  '403': 'FORBIDDEN',
  '404': 'NOT_FOUND',
  '409': 'VALIDATION_ERROR',
  '410': 'CODE_EXPIRED',
  '422': 'VALIDATION_ERROR',
  '429': 'RATE_LIMITED',
  '502': 'PAYMENT_PROVIDER_UNAVAILABLE',
};
// Picks the specific error code named in the description, else the default for that status.
const errorCodeFor = (status: string, text: string): string =>
  ERROR_CODES.find((code) => text.includes(code)) ?? DEFAULT_ERROR_CODE[status] ?? 'VALIDATION_ERROR';

const paths: Record<string, Record<string, SchemaObj>> = {};
const usedOperationIds = new Set<string>();

const operationId = (method: string, routePath: string): string => {
  const words = routePath
    .split('/')
    .filter(Boolean)
    .map((seg) =>
      seg.startsWith('{')
        ? 'By' + seg.slice(1, -1).replace(/^./, (c) => c.toUpperCase())
        : seg.replace(/[-_](.)/g, (_m, c: string) => c.toUpperCase()).replace(/^./, (c) => c.toUpperCase())
    );
  return method + words.join('');
};

// Curriculum bodies refuse unknown fields; PATCH takes any non-empty subset of the create body.
for (const name of ['Domain', 'Competency', 'Skill', 'Lesson', 'Activity', 'Misconception']) {
  schemas[`Upsert${name}Request`].additionalProperties = false;
  const { required: _required, ...partial } = schemas[`Upsert${name}Request`];
  schemas[`Patch${name}Request`] = { ...partial, minProperties: 1 };
}
// The replace-list bodies are strict too, including each item of the list.
for (const [name, list] of [
  ['SetPrerequisitesRequest', 'prerequisites'],
  ['UpsertHintsRequest', 'hints'],
  ['SetActivityMisconceptionsRequest', 'mappings'],
  ['UpsertLessonRequest', 'skills'],
] as const) {
  const schema = schemas[name] as { additionalProperties?: boolean; properties: Record<string, { items: SchemaObj }> };
  schema.additionalProperties = false;
  schema.properties[list].items.additionalProperties = false;
}

// ---------------------------------------------------------------------
const add = (
  routePath: string,
  method: string,
  tag: string,
  summary: string,
  {
    body,
    bodyExamples,
    resp,
    params,
    isPublic = false,
    success = '200',
    roles,
    page = false,
    pendingOk = false,
    description,
    errors = {},
  }: AddOptions = {}
) => {
  const errs: Record<string, string> = { ...errors };
  if (roles?.includes('student') && !pendingOk && !errs['403']) {
    errs['403'] = 'PARENT_LINK_REQUIRED (the student has no active parent link yet), or the caller has the wrong role';
  }
  const opId = operationId(method, routePath);
  if (usedOperationIds.has(opId)) throw new Error(`Duplicate operationId: ${opId}`);
  usedOperationIds.add(opId);

  const op: SchemaObj = { tags: [tag], summary, operationId: opId };
  const notes: string[] = [];
  if (description) notes.push(description);
  if (roles) notes.push(`Allowed roles: ${roles.join(', ')}.`);
  if (roles?.includes('student') && !pendingOk) {
    notes.push('Students in pending_parent_link status (limited link_only token) receive 403 PARENT_LINK_REQUIRED.');
  }
  if (pendingOk) notes.push('Also available while the student is in pending_parent_link status.');
  if (notes.length) op.description = notes.join('\n\n');
  if (roles) op['x-roles'] = roles;
  if (pendingOk) op['x-allowed-while-pending'] = true;

  const allParams = [...(params ?? []), ...(page ? PAGE_PARAMS : [])];
  if (allParams.length) op.parameters = allParams;
  if (body) {
    const media: SchemaObj = { schema: body };
    if (bodyExamples) {
      media.examples = Object.fromEntries(
        Object.entries(bodyExamples).map(([k, v]) => [k, { value: v }])
      );
    }
    op.requestBody = { required: true, content: { 'application/json': media } };
  }

  const hasPathParams = routePath.includes('{');
  const codes = new Set<string>();
  if (body || allParams.length) codes.add('400');
  if (!isPublic) codes.add('401');
  if (roles) codes.add('403');
  if (hasPathParams) codes.add('404');
  Object.keys(errs).forEach((c) => codes.add(c));

  const responses: Record<string, SchemaObj> = {
    [success]: resp
      ? { description: 'Success', content: { 'application/json': { schema: resp } } }
      : { description: 'Success' },
  };
  [...codes].sort().forEach((c) => {
    const text = errs[c] ?? ERROR_TEXT[c] ?? 'Error';
    responses[c] = {
      description: text,
      content: {
        'application/json': {
          schema: ref('Error'),
          example: { success: false, message: text, code: errorCodeFor(c, text) },
        },
      },
    };
  });
  op.responses = responses;
  if (isPublic) op.security = [];

  paths[routePath] = paths[routePath] || {};
  paths[routePath][method] = op;
};

// ===== System & Auth =====
add('/health', 'get', 'System', 'Health check', { isPublic: true, resp: ok(obj({ status: str({ example: 'ok' }) })) });

add('/auth/register', 'post', 'Auth', 'Register a student or parent account', {
  isPublic: true,
  success: '201',
  body: ref('RegisterRequest'),
  resp: ok(ref('AuthResponse')),
  description:
    'Student: registers with username + birth_date + parent_email. The account is created as `pending_parent_link` with an `activation_deadline` (1 week). The system generates a link code (valid 48 hours, never beyond the activation deadline) and emails it, with the website link, to parent_email; the code is never returned to the student. The response contains a limited token (scope = link_only) so the student can enter the code later. Unlinked student accounts are deleted after the deadline.\n\nParent: creates a parent account (the email must match the address the code was sent to in order to approve a code).',
  bodyExamples: {
    student: {
      role: 'student',
      username: 'omar.ali',
      password: 'S3cure#Pass',
      display_name: 'Omar',
      birth_date: '2013-05-20',
      parent_email: 'parent@example.com',
      preferred_language: 'ar',
    },
    parent: {
      role: 'parent',
      username: 'mona.parent',
      email: 'parent@example.com',
      password: 'S3cure#Pass',
      display_name: 'Mona',
      phone: '+201000000000',
    },
  },
  errors: {
    '409': 'USERNAME_TAKEN or EMAIL_TAKEN',
    '422': 'AGE_OUT_OF_RANGE (student age must be 10-18)',
  },
});
add('/auth/login', 'post', 'Auth', 'Log in', {
  isPublic: true,
  body: ref('LoginRequest'),
  resp: ok(ref('AuthResponse')),
  description:
    'Students log in with their username. A student in `pending_parent_link` receives a limited token (scope = link_only) and can only use the endpoints marked x-allowed-while-pending; every other endpoint returns 403 PARENT_LINK_REQUIRED. Returns an access token (15 min) and an opaque refresh token (7 days).',
  errors: { '401': 'INVALID_CREDENTIALS', '403': 'ACCOUNT_SUSPENDED', '429': 'RATE_LIMITED' },
});
add('/auth/refresh', 'post', 'Auth', 'Refresh the access token', {
  isPublic: true,
  body: ref('RefreshRequest'),
  resp: ok(ref('AuthResponse')),
  description:
    'Rotation: every call returns a NEW refresh token and revokes the old one. Reusing an already-rotated token revokes the whole token family (stolen-token protection). The account status is re-read from the database, so a student who just got linked receives a full-scope token without logging in again.',
  errors: { '401': 'Refresh token invalid, expired, revoked or reused', '403': 'ACCOUNT_SUSPENDED' },
});
add('/auth/logout', 'post', 'Auth', 'Log out', {
  body: ref('RefreshRequest'),
  pendingOk: true,
  description: 'Revokes the refresh token family of this device session. The access token expires on its own (max 15 minutes).',
});
add('/auth/password-reset/request', 'post', 'Auth', 'Request a password reset code', {
  isPublic: true,
  success: '202',
  body: ref('PasswordResetRequest'),
  description:
    'Step 1 of 3 of the forgot-password screens (request, verify, confirm). Always returns 202, whether or not the username exists. Students: the code goes to the linked parent email, or to the parent_email of the open link code while the student is still pending_parent_link. Parents/admins: to their own email.',
  errors: { '429': 'RATE_LIMITED' },
});
add('/auth/password-reset/verify', 'post', 'Auth', 'Check the reset code before asking for a new password', {
  isPublic: true,
  body: ref('PasswordResetVerifyRequest'),
  resp: ok(obj({ valid: bool() })),
  description:
    'Step 2 of 3 of the forgot-password screens (request, verify, confirm). It checks the code only, so a wrong code is reported on the verify screen and not after the new password was typed. It does not consume the code: the code stays valid until it expires or is used by confirm, and confirm checks it again, so a password can never be set without a valid code. Every wrong code counts toward the same 5-attempt limit as confirm. A wrong code and an unknown username give the same answer (CODE_INVALID), so the endpoint cannot be used to find out which usernames exist.',
  errors: { '400': 'CODE_INVALID (wrong code or unknown username)', '410': 'CODE_EXPIRED', '429': 'CODE_ATTEMPTS_EXCEEDED' },
});
add('/auth/password-reset/confirm', 'post', 'Auth', 'Confirm the reset code and set a new password', {
  isPublic: true,
  body: ref('PasswordResetConfirm'),
  description:
    'Step 3 of 3. Checks the code again, consumes it, and sets the new password. On success all refresh tokens of the user are revoked, so every device is logged out.',
  errors: { '400': 'CODE_INVALID (wrong code or unknown username), or a password that does not meet the rules', '410': 'CODE_EXPIRED', '429': 'CODE_ATTEMPTS_EXCEEDED' },
});
add('/auth/me', 'get', 'Auth', 'Get the current user', { resp: ok(ref('User')), pendingOk: true });
add('/auth/me/language', 'patch', 'Auth', 'Switch preferred language (ar/en)', {
  body: ref('UpdateLanguageRequest'),
  resp: ok(ref('User')),
  pendingOk: true,
});

// ===== Parent linking =====
add('/student/links', 'get', 'Parent Linking', 'List the student\'s parent links (pending, active, ...)', {
  roles: S,
  pendingOk: true,
  resp: ok(arr(ref('ParentStudentLink'))),
});
add('/student/link-codes/resend', 'post', 'Parent Linking', 'Resend the link code, or change the parent email', {
  roles: S,
  pendingOk: true,
  success: '201',
  body: ref('ParentLinkInvitationRequest'),
  resp: ok(ref('ParentLinkInvitation')),
  description:
    'Use it when the code expired, was locked after 5 wrong attempts, or the student typed a wrong parent email at registration (the student stays locked until the account is deleted after 7 days). parent_email is optional: omitted = same email; a different email replaces the open code (replaced_at) and a new code is emailed to the new address. The same request is also used to invite a second parent after the first one is linked (at most 2 linked parents). Every call counts against the same resend rate limit. The new code is valid 48 hours (never beyond activation_deadline).',
  errors: { '409': 'PARENT_LIMIT_REACHED', '429': 'RATE_LIMITED' },
});
add('/parent/link-codes/approve', 'post', 'Parent Linking', 'Parent approves the link code received by email', {
  roles: P,
  body: ref('ApproveLinkCodeRequest'),
  resp: ok(ref('ParentStudentLink')),
  description:
    'Sets approved_at and parent_id on the code and creates a `pending` link. The parent must be registered with the same email the code was sent to.',
  errors: {
    '403': 'Parent email does not match the code',
    '404': 'CODE_INVALID',
    '409': 'PARENT_LIMIT_REACHED or LINK_ALREADY_EXISTS',
    '410': 'CODE_EXPIRED',
    '429': 'CODE_ATTEMPTS_EXCEEDED',
  },
});
add('/student/link-codes/confirm', 'post', 'Parent Linking', 'Student enters the code and confirms the link', {
  roles: S,
  pendingOk: true,
  body: ref('ConfirmLinkCodeRequest'),
  resp: ok(ref('ParentStudentLink')),
  description:
    'confirm=true activates the link (confirmed_at) and the student account becomes `active`. confirm=false rejects it.',
  errors: {
    '404': 'CODE_INVALID',
    '409': 'PARENT_APPROVAL_PENDING (the parent has not approved yet)',
    '410': 'CODE_EXPIRED',
    '429': 'CODE_ATTEMPTS_EXCEEDED',
  },
});
add('/links/{linkId}/revoke', 'post', 'Parent Linking', 'Revoke a parent-student link', {
  roles: ['student', 'parent', 'admin'],
  pendingOk: true,
  params: [pathParam('linkId')],
  resp: ok(ref('ParentStudentLink')),
  description:
    'Records revoked_at and revoked_by (parent / student / admin). If one parent leaves, the other parent keeps access. When a parent revokes a link, the affected student sessions are closed.',
});

// ===== Student =====
add('/student/profile', 'get', 'Student', 'Get the student profile', { roles: S, resp: ok(ref('StudentProfile')) });
add('/student/profile', 'patch', 'Student', 'Update the student profile and learning mode', {
  roles: S,
  body: ref('UpdateStudentProfileRequest'),
  resp: ok(ref('StudentProfile')),
});
add('/student/progress', 'get', 'Student', 'Get lesson progress', {
  roles: S,
  params: [
    queryParam('domainId', INT_ID),
    queryParam('skillId', INT_ID),
    queryParam('status', enumType('completed', 'in_progress', 'not_started')),
  ],
  page: true,
  resp: okPage(ref('LessonProgress')),
});
add('/student/mastery', 'get', 'Mastery', 'Get skill mastery estimates', {
  roles: S,
  params: [queryParam('skillId', INT_ID), queryParam('domainId', INT_ID)],
  resp: ok(arr(ref('SkillMastery'))),
});
add('/student/gaps', 'get', 'Mastery', 'Get detected learning gaps', {
  roles: S,
  params: [queryParam('resolved', bool())],
  resp: ok(arr(ref('LearningGap'))),
});
add('/student/achievements', 'get', 'Achievements', 'Get earned achievements', {
  roles: S,
  resp: ok(arr(ref('StudentAchievement'))),
});
add('/achievements', 'get', 'Achievements', 'Achievement catalogue (earned and not yet earned)', {
  roles: ['student', 'parent', 'admin'],
  resp: ok(arr(ref('Achievement'))),
});

// ===== Diagnostic =====
add('/diagnostics/current', 'get', 'Assessments', 'Get the diagnostic questions for the student', {
  roles: S,
  resp: ok(arr(ref('StudentActivity'))),
  params: [queryParam('form', str({ maxLength: 20 }))],
});
add('/diagnostics/sessions', 'post', 'Assessments', 'Start a diagnostic session', {
  roles: S,
  success: '201',
  body: ref('StartDiagnosticRequest'),
  resp: ok(ref('DiagnosticSession')),
  errors: { '409': 'A diagnostic session is already in progress' },
});
add('/diagnostics/sessions/{sessionId}', 'get', 'Assessments', 'Get a diagnostic session', {
  roles: S,
  params: [pathParam('sessionId')],
  resp: ok(ref('DiagnosticSession')),
});
add('/diagnostics/sessions/{sessionId}', 'patch', 'Assessments', 'Save answers of an in-progress session', {
  roles: S,
  params: [pathParam('sessionId')],
  body: ref('SaveDiagnosticAnswersRequest'),
  resp: ok(ref('DiagnosticSession')),
  errors: { '409': 'Session is not in progress' },
});
add('/diagnostics/sessions/{sessionId}/complete', 'post', 'Assessments', 'Complete the session and score it', {
  roles: S,
  params: [pathParam('sessionId')],
  resp: ok(ref('DiagnosticSession')),
  description: 'The server scores the saved answers, fills result_json, sets diagnostic_completed, and triggers initial mastery and recommendations.',
  errors: { '409': 'Session is not in progress' },
});

// ===== Activities & attempts =====
add('/activities', 'get', 'Activities', 'List activities by lesson, skill, or question set', {
  roles: S,
  params: [queryParam('lessonId', INT_ID), queryParam('skillId', INT_ID), queryParam('questionSet', ref('QuestionSet'))],
  page: true,
  resp: okPage(ref('StudentActivity')),
  errors: { '403': 'PREMIUM_REQUIRED for premium lessons without an active subscription' },
});
add('/activities/{activityId}', 'get', 'Activities', 'Get activity details', {
  roles: S,
  params: [pathParam('activityId')],
  resp: ok(ref('StudentActivity')),
  errors: { '403': 'PREMIUM_REQUIRED for premium lessons without an active subscription' },
});
add('/attempts', 'post', 'Activities', 'Start an attempt on an activity', {
  roles: S,
  success: '201',
  body: ref('StartAttemptRequest'),
  resp: ok(ref('Attempt')),
  description: 'Creates the attempt (is_correct = null) so hints can be opened before submitting. The server records the start time itself (created_at); the app never sends time.',
  errors: { '403': 'PREMIUM_REQUIRED', '409': 'PREREQUISITES_NOT_MET' },
});
add('/attempts/{attemptId}/hints', 'post', 'Activities', 'Open the next graduated hint', {
  roles: S,
  success: '201',
  params: [pathParam('attemptId', BIG_ID)],
  resp: ok(ref('ActivityHint')),
  description: 'No request body: the server decides which hint is next and counts the hints itself (hints_used_count). Not allowed for quiz, diagnostic or challenge questions. At most 3 hints per activity.',
  errors: { '403': 'HINTS_NOT_ALLOWED', '409': 'NO_MORE_HINTS or ATTEMPT_ALREADY_SUBMITTED' },
});
add('/attempts/{attemptId}/submit', 'post', 'Activities', 'Submit the answer of an attempt', {
  roles: S,
  params: [pathParam('attemptId', BIG_ID)],
  body: ref('SubmitAttemptRequest'),
  resp: ok(ref('AttemptResult')),
  description:
    'The app sends only the answer. The server grades it against the answer key it holds, computes mistakes_count, step_accuracy and time_spent_sec (submit time minus the created_at it recorded at start, capped at a sensible maximum so an attempt left open overnight does not distort mastery) and hints_used_count (from the hints it served), then updates mastery. The attempt is closed atomically (UPDATE ... WHERE id = :id AND is_correct IS NULL), so two parallel submits cannot both count. Returns the updated mastery, detected misconceptions, achievements awarded, and the next recommendation.',
  errors: { '403': 'The attempt belongs to another student', '409': 'ATTEMPT_ALREADY_SUBMITTED' },
});

// ===== Challenge =====
add('/skills/{skillId}/challenge', 'get', 'Assessments', 'Get the challenge (test-out) questions for a skill', {
  roles: S,
  params: [pathParam('skillId')],
  resp: ok(arr(ref('StudentActivity'))),
});
add('/skills/{skillId}/challenge', 'post', 'Assessments', 'Submit a challenge (test-out) attempt', {
  roles: S,
  success: '201',
  params: [pathParam('skillId')],
  body: ref('ChallengeAttemptRequest'),
  resp: ok(ref('ChallengeAttempt')),
  description: 'The server grades the answers and computes score and passed. A passed challenge unlocks the skill (status unlocked_by_challenge). A cooldown between failed attempts limits guessing against the answer key.',
  errors: { '429': 'RATE_LIMITED (cooldown after a failed challenge attempt)' },
});

// ===== Recommendations =====
add('/student/recommendations', 'get', 'Recommendations', 'Get adaptive recommendations', {
  roles: S,
  resp: ok(arr(ref('Recommendation'))),
});
add('/student/recommendations/{recommendationId}/respond', 'post', 'Recommendations', 'Accept or decline a recommendation', {
  roles: S,
  params: [pathParam('recommendationId')],
  body: ref('RespondRecommendationRequest'),
  resp: ok(ref('Recommendation')),
});

// ===== Curriculum =====
add('/curriculum/domains', 'get', 'Curriculum', 'List domains', { roles: ['student', 'parent', 'admin'], resp: ok(arr(ref('Domain'))) });
add('/curriculum/domains/{domainId}/competencies', 'get', 'Curriculum', 'List competencies in a domain', {
  roles: ['student', 'parent', 'admin'],
  params: [pathParam('domainId')],
  resp: ok(arr(ref('Competency'))),
});
add('/curriculum/skills', 'get', 'Curriculum', 'List published skills', {
  roles: ['student', 'parent', 'admin'],
  params: [queryParam('competencyId', INT_ID), queryParam('ageBand', ref('SkillAgeBand'))],
  page: true,
  resp: okPage(ref('Skill')),
});
add('/curriculum/skills/{skillId}', 'get', 'Curriculum', 'Get a skill with its prerequisites', {
  roles: ['student', 'parent', 'admin'],
  params: [pathParam('skillId')],
  resp: ok(ref('Skill')),
});
add('/curriculum/lessons', 'get', 'Curriculum', 'List published lessons', {
  roles: ['student', 'parent', 'admin'],
  params: [queryParam('domainId', INT_ID), queryParam('unit', str({ maxLength: 10 })), queryParam('skillId', INT_ID)],
  page: true,
  resp: okPage(ref('Lesson')),
});
add('/curriculum/lessons/{lessonId}', 'get', 'Curriculum', 'Get a lesson', {
  roles: ['student', 'parent', 'admin'],
  params: [pathParam('lessonId')],
  resp: ok(ref('Lesson')),
  errors: { '403': 'PREMIUM_REQUIRED for premium lessons without an active subscription' },
});
add('/curriculum/lessons/{lessonId}/progress', 'patch', 'Curriculum', 'Update content / practical completion of a lesson', {
  roles: S,
  params: [pathParam('lessonId')],
  body: ref('UpdateLessonProgressRequest'),
  resp: ok(ref('LessonProgress')),
  description: 'Only content_completed comes from the app. Practical completion and quiz score are computed by the server from graded attempts, and is_completed is computed by the server (content + practical + quiz >= 70).',
});

// ===== Parent =====
add('/parent/profile', 'get', 'Parent', 'Get the parent profile', { roles: P, resp: ok(ref('ParentProfile')) });
add('/parent/profile', 'patch', 'Parent', 'Update the parent profile', {
  roles: P,
  body: ref('UpdateParentProfileRequest'),
  resp: ok(ref('ParentProfile')),
});
add('/parent/students', 'get', 'Parent', 'List linked students', { roles: P, resp: ok(arr(ref('StudentProfile'))) });
const linkedErr = { '403': 'NOT_LINKED (the student is not actively linked to this parent)' };
add('/parent/students/{studentId}/progress', 'get', 'Parent', 'View a linked student\'s lesson progress', {
  roles: P,
  params: [
    pathParam('studentId'),
    queryParam('domainId', INT_ID),
    queryParam('skillId', INT_ID),
    queryParam('status', enumType('completed', 'in_progress', 'not_started')),
  ],
  page: true,
  resp: okPage(ref('LessonProgress')),
  errors: linkedErr,
});
add('/parent/students/{studentId}/mastery', 'get', 'Parent', 'View a linked student\'s skill mastery', {
  roles: P,
  params: [pathParam('studentId')],
  resp: ok(arr(ref('SkillMastery'))),
  errors: linkedErr,
});
add('/parent/students/{studentId}/gaps', 'get', 'Parent', 'View a linked student\'s learning gaps', {
  roles: P,
  params: [pathParam('studentId')],
  resp: ok(arr(ref('LearningGap'))),
  errors: linkedErr,
});
add('/parent/students/{studentId}/achievements', 'get', 'Parent', 'View a linked student\'s achievements', {
  roles: P,
  params: [pathParam('studentId')],
  resp: ok(arr(ref('StudentAchievement'))),
  errors: linkedErr,
});
add('/parent/students/{studentId}/recommendations', 'get', 'Parent', 'View a linked student\'s recommendations', {
  roles: P,
  params: [pathParam('studentId')],
  resp: ok(arr(ref('Recommendation'))),
  errors: linkedErr,
});
add('/parent/students/{studentId}/reset-password', 'post', 'Parent', 'Reset the linked student\'s password', {
  roles: P,
  params: [pathParam('studentId')],
  body: ref('ResetChildPasswordRequest'),
  errors: linkedErr,
});

// ===== Subscriptions & privacy =====
add('/subscriptions', 'get', 'Subscriptions & Privacy', 'List subscriptions', {
  roles: ['parent', 'student'],
  resp: ok(arr(ref('Subscription'))),
  description: 'Parent: subscriptions of linked students. Student: own subscriptions.',
});
add('/subscriptions', 'post', 'Subscriptions & Privacy', 'Start (or reactivate) a subscription for a linked student', {
  roles: P,
  success: '201',
  body: ref('CreateSubscriptionRequest'),
  resp: ok(ref('SubscriptionCheckout')),
  description:
    "Step 1 of the payment flow. The app sends only { student_id, plan } and no payment data. The server checks that the parent is linked to the student.\n\nNew subscription: the student has no active or cancelled subscription. The server creates a `pending` subscription, asks the payment provider (Paymob) for a payment page for the right amount, and returns { subscription_id, checkout_url, reactivated: false }. The app opens checkout_url (the provider's page, not ours). The subscription becomes `active` only when the provider's signed webhook arrives (POST /payments/webhook); coming back to the app is never proof of payment.\n\nReactivation: the student still has a `cancelled` subscription whose renews_at is in the future. The same row goes back to `active` and automatic charging resumes; no new row and no payment now (checkout_url = null, reactivated = true). The next payment happens at renews_at as usual. This prevents paying twice for the same period (a unique index allows only one active or cancelled subscription per student).",
  errors: { '403': 'NOT_LINKED', '409': 'SUBSCRIPTION_ALREADY_ACTIVE (the student already has an active subscription)', '502': 'PAYMENT_PROVIDER_UNAVAILABLE' },
});
add('/subscriptions/{subscriptionId}', 'get', 'Subscriptions & Privacy', 'Get a subscription', {
  roles: ['parent', 'student'],
  params: [pathParam('subscriptionId')],
  resp: ok(ref('Subscription')),
  description:
    'The app shows the status stored in the database here (for example on the "payment done" screen). Premium content is open while the subscription is `active`, or `cancelled` with renews_at still in the future. When status is `cancelled`, renews_at is the end date of Premium: show "Premium ends on ...", not "renews on ...".',
});
add('/subscriptions/{subscriptionId}/cancel', 'post', 'Subscriptions & Privacy', 'Cancel a subscription', {
  roles: P,
  params: [pathParam('subscriptionId')],
  resp: ok(ref('Subscription')),
  description:
    'Sets status = cancelled and stops the automatic card charge. Premium stays open until renews_at because that period is already paid; after that it closes. From now on renews_at means the END date of Premium ("Premium ends on ..."). Before that date the parent can reactivate it with POST /subscriptions.',
});
add('/subscriptions/{subscriptionId}/renew', 'post', 'Subscriptions & Privacy', 'Pay for the next period (returns a new payment page)', {
  roles: P,
  params: [pathParam('subscriptionId')],
  resp: ok(ref('SubscriptionCheckout')),
  description:
    "Never renews by itself. It returns a NEW checkout_url and renews_at is extended only when the provider's signed webhook confirms the payment. Cards are charged automatically by the provider each period (each charge sends a new webhook); wallet and Fawry have no automatic charge, so the parent gets a reminder before the date and pays again through this endpoint.\n\nOnly an `active` subscription can be renewed. A `cancelled` one still inside its paid period is reactivated with POST /subscriptions; an `expired` one is replaced by a new subscription with POST /subscriptions.",
  errors: { '409': 'Subscription is not active', '502': 'PAYMENT_PROVIDER_UNAVAILABLE' },
});
add('/payments/webhook', 'post', 'Payments', 'Payment provider webhook (called by Paymob only)', {
  isPublic: true,
  params: [
    {
      name: 'hmac',
      in: 'query',
      required: true,
      description: 'HMAC signature computed by the provider. The server recomputes it with the shared secret and compares in constant time.',
      schema: str(),
    },
  ],
  body: ref('PaymentWebhookPayload'),
  resp: ok(obj({ received: bool() })),
  description:
    'Called directly by the payment provider, never by the app. The server verifies the HMAC signature, finds the subscription from the provider order reference it stored itself (provider_ref), checks that the amount and currency in the event match the price of the plan, then records the event in payment_event with provider_event_id UNIQUE, so the same message delivered twice counts once (the duplicate still answers 200). Success: status = active and renews_at = now + 1 month / 1 year (extended from the current renews_at when renewing). Failure: the subscription stays `pending` and later becomes `expired`. This endpoint is not usable with a user token.',
  errors: { '401': 'INVALID_SIGNATURE (nothing is recorded)' },
});
add('/privacy/deletion-requests', 'post', 'Subscriptions & Privacy', 'Request deletion of a child\'s account and learning data', {
  roles: P,
  success: '201',
  body: ref('CreateDeletionRequest'),
  resp: ok(ref('DeletionRequest')),
  errors: { '403': 'NOT_LINKED' },
});
add('/privacy/deletion-requests', 'get', 'Subscriptions & Privacy', 'List the parent\'s deletion requests', {
  roles: P,
  resp: ok(arr(ref('DeletionRequest'))),
});

// ===== Admin =====
const ADM = 'Admin';
add('/admin/users', 'get', ADM, 'List users', {
  roles: A,
  params: [queryParam('role', ref('UserRole')), queryParam('accountStatus', ref('AccountStatus'))],
  page: true,
  resp: okPage(ref('User')),
});
add('/admin/users/{userId}', 'patch', ADM, 'Update a user\'s role or account status', {
  roles: A,
  description: 'Setting account_status = suspended revokes all refresh tokens of the user immediately.',
  params: [pathParam('userId')],
  body: ref('AdminUpdateUserRequest'),
  resp: ok(ref('User')),
});

add('/admin/domains', 'get', ADM, 'List domains with competency/lesson counts', { roles: A, page: true, resp: okPage(ref('AdminDomain')) });
add('/admin/competencies', 'get', ADM, 'List competencies with skill counts', { roles: A, params: [queryParam('domainId', INT_ID)], page: true, resp: okPage(ref('AdminCompetency')) });
add('/admin/domains/{domainId}', 'get', ADM, 'Get a domain with counts', { roles: A, params: [pathParam('domainId')], resp: ok(ref('AdminDomain')) });
add('/admin/competencies/{competencyId}', 'get', ADM, 'Get a competency with skill count', { roles: A, params: [pathParam('competencyId')], resp: ok(ref('AdminCompetency')) });
add('/admin/domains', 'post', ADM, 'Create a domain', { roles: A, success: '201', body: ref('UpsertDomainRequest'), resp: ok(ref('Domain')), errors: { '409': 'Duplicate code' } });
add('/admin/domains/{domainId}', 'patch', ADM, 'Update a domain', { roles: A, params: [pathParam('domainId')], body: ref('PatchDomainRequest'), resp: ok(ref('Domain')), errors: { '409': 'Duplicate code' } });
add('/admin/competencies', 'post', ADM, 'Create a competency', { roles: A, success: '201', body: ref('UpsertCompetencyRequest'), resp: ok(ref('Competency')), errors: { '409': 'A conflicting write is in progress; retry' } });
add('/admin/competencies/{competencyId}', 'patch', ADM, 'Update a competency', { roles: A, params: [pathParam('competencyId')], body: ref('PatchCompetencyRequest'), resp: ok(ref('Competency')), errors: { '409': 'A conflicting write is in progress; retry' } });
add('/admin/domains/{domainId}', 'delete', ADM, 'Delete a domain', { roles: A, success: '204', params: [pathParam('domainId')], description: 'Fails with 409 while competencies, skills, lessons or awarded student achievements still belong to it.', errors: { '409': 'Domain is in use' } });
add('/admin/competencies/{competencyId}', 'delete', ADM, 'Delete a competency', { roles: A, success: '204', params: [pathParam('competencyId')], description: 'Fails with 409 while skills still belong to it.', errors: { '409': 'Competency is in use' } });

add('/admin/skills', 'get', ADM, 'List skills (including unpublished)', {
  roles: A,
  params: [queryParam('competencyId', INT_ID), queryParam('published', bool())],
  page: true,
  resp: okPage(ref('Skill')),
});
add('/admin/skills', 'post', ADM, 'Create a skill', { roles: A, success: '201', body: ref('UpsertSkillRequest'), resp: ok(ref('Skill')), errors: { '409': 'Duplicate code', '422': 'A new skill cannot be created published' } });
add('/admin/skills/{skillId}', 'get', ADM, 'Get a skill', { roles: A, params: [pathParam('skillId')], resp: ok(ref('Skill')) });
add('/admin/skills/graph', 'get', ADM, 'Every skill and prerequisite edge in one read, with layer order and any cycle found in the data', {
  roles: A,
  resp: ok(obj({
    skills: arr(obj({
      id: INT_ID,
      code: { type: 'string' },
      title_en: { type: 'string' },
      title_ar: { type: 'string' },
      is_published: { type: 'boolean' },
      competency_id: INT_ID,
    })),
    edges: arr(obj({ skill_id: INT_ID, prerequisite_skill_id: INT_ID, requirement_type: { type: 'string' } })),
    layers: arr(arr(INT_ID)),
    cycle: { type: ['array', 'null'], items: INT_ID },
  })),
});
add('/admin/skills/{skillId}', 'patch', ADM, 'Update a skill', { roles: A, params: [pathParam('skillId')], body: ref('PatchSkillRequest'), resp: ok(ref('Skill')), errors: { '409': 'Published skills require this skill, or duplicate code', '422': 'Skill is not publishable' } });
add('/admin/skills/{skillId}', 'delete', ADM, 'Delete a skill', { roles: A, success: '204', params: [pathParam('skillId')], description: 'Fails with 409 when learner data references the skill; unpublish it instead.', errors: { '409': 'Skill is in use' } });
add('/admin/skills/{skillId}/prerequisites', 'put', ADM, 'Replace skill prerequisites (cycle validated)', {
  roles: A,
  params: [pathParam('skillId')],
  body: ref('SetPrerequisitesRequest'),
  resp: ok(arr(ref('SkillPrerequisite'))),
  errors: { '409': 'Change would strand a published skill', '422': 'PREREQUISITE_CYCLE' },
});

add('/admin/lessons', 'get', ADM, 'List lessons (including unpublished)', {
  roles: A,
  params: [queryParam('domainId', INT_ID), queryParam('published', bool())],
  page: true,
  resp: okPage(ref('Lesson')),
});
add('/admin/lessons', 'post', ADM, 'Create a lesson', { roles: A, success: '201', body: ref('UpsertLessonRequest'), resp: ok(ref('Lesson')), errors: { '409': 'Duplicate code', '422': 'LESSON_NOT_PUBLISHABLE: create unpublished first' } });
add('/admin/lessons/{lessonId}', 'get', ADM, 'Get a lesson with content, media, activity counts and publish problems', { roles: A, params: [pathParam('lessonId')], resp: ok(ref('AdminLessonDetail')) });
add('/admin/lessons/{lessonId}', 'patch', ADM, 'Update a lesson', { roles: A, params: [pathParam('lessonId')], body: ref('PatchLessonRequest'), resp: ok(ref('Lesson')), errors: { '409': 'Change would break the published lesson or strand a published skill, or duplicate code', '422': 'LESSON_NOT_PUBLISHABLE' } });
add('/admin/lessons/{lessonId}', 'delete', ADM, 'Delete a lesson', { roles: A, success: '204', params: [pathParam('lessonId')], errors: { '409': 'Lesson is in use, deleting it would strand a published skill, or a conflicting write is in progress' } });
add('/admin/lessons/{lessonId}/publish', 'post', ADM, 'Publish a lesson after validating content, quiz and practical activity', {
  roles: A,
  params: [pathParam('lessonId')],
  resp: ok(ref('Lesson')),
  errors: { '409': 'Publishing would strand a published skill, or a conflicting write is in progress', '422': 'LESSON_NOT_PUBLISHABLE (missing content, quiz or practical activity)' },
});
add('/admin/lessons/{lessonId}/unpublish', 'post', ADM, 'Unpublish a lesson', { roles: A, params: [pathParam('lessonId')], resp: ok(ref('Lesson')), errors: { '409': 'Unpublishing would strand a published skill' } });

add('/admin/activities', 'get', ADM, 'List activities (including unpublished, with answer key)', {
  roles: A,
  params: [queryParam('lessonId', INT_ID), queryParam('skillId', INT_ID), queryParam('questionSet', ref('QuestionSet')), queryParam('published', bool())],
  page: true,
  resp: okPage(ref('Activity')),
});
add('/admin/activities', 'post', ADM, 'Create an activity or practical task', { roles: A, success: '201', body: ref('UpsertActivityRequest'), resp: ok(ref('AdminActivity')), errors: { '409': 'Change would break a published lesson or strand a published skill', '422': 'Violates activity rules (simulation_template, lesson_id, gradable quiz type, publishable payload)' } });
add('/admin/activities/{activityId}', 'get', ADM, 'Get an activity with hints and misconception mappings', { roles: A, params: [pathParam('activityId')], resp: ok(ref('AdminActivity')) });
add('/admin/activities/{activityId}', 'patch', ADM, 'Update an activity', { roles: A, params: [pathParam('activityId')], body: ref('PatchActivityRequest'), resp: ok(ref('AdminActivity')), errors: { '409': 'Change would break a published lesson, strand a published skill, or change an attempted activity', '422': 'Activity is not publishable' } });
add('/admin/activities/{activityId}', 'delete', ADM, 'Delete an activity', { roles: A, success: '204', params: [pathParam('activityId')], errors: { '409': 'Activity is in use, deleting it would break a published lesson or strand a published skill, or a conflicting write is in progress' } });
add('/admin/activities/{activityId}/hints', 'put', ADM, 'Replace the activity hints (max 3)', {
  roles: A,
  params: [pathParam('activityId')],
  body: ref('UpsertHintsRequest'),
  resp: ok(arr(ref('ActivityHint'))),
  errors: { '409': 'A hint with student usage cannot be removed', '422': 'HINTS_NOT_ALLOWED: hints are not allowed for diagnostic, challenge or quiz activities' },
});
add('/admin/activities/{activityId}/misconceptions', 'put', ADM, 'Replace the misconception mappings of an activity', {
  roles: A,
  params: [pathParam('activityId')],
  body: ref('SetActivityMisconceptionsRequest'),
  resp: ok(arr(ref('MisconceptionMapping'))), errors: { '409': 'A conflicting write is in progress; retry', '422': 'trigger_ref is invalid, is the correct answer, or is too long after normalisation' },
});

add('/admin/misconceptions', 'get', ADM, 'List misconceptions', {
  roles: A,
  params: [queryParam('skillId', INT_ID)],
  page: true,
  resp: okPage(ref('Misconception')),
});
add('/admin/misconceptions', 'post', ADM, 'Create a misconception', { roles: A, success: '201', body: ref('UpsertMisconceptionRequest'), resp: ok(ref('Misconception')), errors: { '409': 'Duplicate code' } });
add('/admin/misconceptions/{misconceptionId}', 'patch', ADM, 'Update a misconception', { roles: A, params: [pathParam('misconceptionId')], body: ref('PatchMisconceptionRequest'), resp: ok(ref('Misconception')), errors: { '409': 'Misconception in use cannot move skill' } });
add('/admin/misconceptions/{misconceptionId}', 'delete', ADM, 'Delete a misconception', { roles: A, success: '204', params: [pathParam('misconceptionId')], errors: { '409': 'Misconception is in use' } });

add('/admin/achievements', 'post', ADM, 'Create an achievement', { roles: A, success: '201', body: ref('UpsertAchievementRequest'), resp: ok(ref('Achievement')), errors: { '409': 'Duplicate code' } });
add('/admin/achievements/{achievementId}', 'patch', ADM, 'Update an achievement', { roles: A, params: [pathParam('achievementId')], body: ref('UpsertAchievementRequest'), resp: ok(ref('Achievement')) });

add('/admin/reports/summary', 'get', ADM, 'Basic administrative reports and metrics', { roles: A, resp: ok(ANY_OBJ) });
add('/admin/audit-logs', 'get', ADM, 'View audit log records', {
  roles: A,
  params: [queryParam('actorUserId', INT_ID), queryParam('action', str({ maxLength: 100 })), queryParam('targetType', str({ maxLength: 50 }))],
  page: true,
  resp: okPage(ref('AuditLog')),
});
add('/admin/privacy/deletion-requests', 'get', ADM, 'List deletion requests', {
  roles: A,
  params: [queryParam('status', ref('DeletionStatus'))],
  page: true,
  resp: okPage(ref('DeletionRequest')),
});
add('/admin/privacy/deletion-requests/{requestId}/approve', 'post', ADM, 'Approve a deletion request', {
  roles: A,
  params: [pathParam('requestId')],
  resp: ok(ref('DeletionRequest')),
  errors: { '409': 'Request is not pending' },
});
add('/admin/privacy/deletion-requests/{requestId}/reject', 'post', ADM, 'Reject a deletion request', {
  roles: A,
  params: [pathParam('requestId')],
  resp: ok(ref('DeletionRequest')),
  errors: { '409': 'Request is not pending' },
});

// ---------------------------------------------------------------------
// Spec
// ---------------------------------------------------------------------
const spec = {
  openapi: '3.1.0',
  info: {
    title: 'Nexora Adaptive Learning Platform API',
    version: '1.0.0',
    description:
      'REST API of the Nexora learning platform (students aged 10-18, parents, admins). Aligned with the agreed ERD, class diagram and PostgreSQL schema.\n\nConventions: every success response is `{ success: true, data, meta? }`; every error is `{ success: false, message, code, details? }`. Timestamps are ISO-8601 UTC. Lists support `page` and `limit`.\n\nStudent registration: username + birth_date + parent_email. The link code is emailed to the parent, who approves it; the student then enters the code and confirms. Unlinked student accounts are deleted after one week. A student can have at most 2 linked parents. Link codes are valid 48 hours.\n\nAuthentication: access token = stateless JWT (15 min); refresh token = opaque random token (7 days) stored hashed in the refresh_token table and rotated on every refresh. Students in pending_parent_link get a limited token (scope = link_only); other endpoints answer 403 PARENT_LINK_REQUIRED.\n\nTrust boundary (security rule): the server never trusts the app for anything that affects mastery, XP, badges or money. The app sends raw answers only; the server grades them, measures time and hints itself and updates mastery. Payments are confirmed only by the payment provider\'s signed webhook (HMAC), never by the app.',
  },
  servers: [{ url: 'http://localhost:3000/api/v1', description: 'Local Development' }],
  security: [{ bearerAuth: [] }],
  tags: [
    { name: 'System', description: 'Health and service status' },
    { name: 'Auth', description: 'Registration, login, tokens, password reset, language' },
    { name: 'Parent Linking', description: 'Link code flow between a student and up to 2 parents' },
    { name: 'Student', description: 'Student profile and progress' },
    { name: 'Mastery', description: 'Skill mastery estimates and learning gaps' },
    { name: 'Achievements', description: 'Achievement catalogue and earned achievements' },
    { name: 'Assessments', description: 'Diagnostic sessions and skill challenges' },
    { name: 'Activities', description: 'Activities, attempts and hints' },
    { name: 'Recommendations', description: 'Adaptive recommendations' },
    { name: 'Curriculum', description: 'Domains, competencies, skills and lessons' },
    { name: 'Parent', description: 'Parent profile and linked-student views' },
    { name: 'Subscriptions & Privacy', description: 'Subscriptions and deletion requests' },
    { name: 'Payments', description: 'Payment provider webhook' },
    { name: 'Admin', description: 'Content, user and audit management' },
  ],
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas,
  },
  paths,
};

const outPath = path.resolve(process.cwd(), 'docs', 'openapi.yaml');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, yaml.dump(spec, { noRefs: true, lineWidth: -1 }), 'utf8');
console.log('Generated:', outPath);
