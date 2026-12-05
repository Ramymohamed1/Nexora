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

const ok = (data: SchemaObj): SchemaObj =>
  obj({
    success: { type: 'boolean', const: true },
    data,
  });

const enumType = (...values: string[]): SchemaObj => ({ type: 'string', enum: values });
const bilingReq = (base: string): Record<string, SchemaObj> => ({
  [`${base}_ar`]: str(),
  [`${base}_en`]: str(),
});
const bilingOpt = (base: string): Record<string, SchemaObj> => ({
  [`${base}_ar`]: nullable(str()),
  [`${base}_en`]: nullable(str()),
});

const schemas: Record<string, SchemaObj> = {
  // Enums aligned with Nexora PostgreSQL Schema & SRS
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

  // Error & Auth
  Error: obj(
    {
      success: { type: 'boolean', const: false },
      message: str(),
      code: str(),
      details: arr(obj({ field: str(), message: str() })),
    },
    ['success', 'message', 'code']
  ),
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
      password: str({ minLength: 8, maxLength: 255 }),
      display_name: str({ maxLength: 100 }),
      birth_date: DATE,
      guardian_email: str({ format: 'email', description: 'Required when student is under 13' }),
      preferred_language: ref('PreferredLanguage'),
    },
    ['role', 'username', 'password', 'display_name', 'birth_date']
  ),
  RegisterParentRequest: obj(
    {
      role: { type: 'string', const: 'parent' },
      username: str({ minLength: 3, maxLength: 50 }),
      email: str({ format: 'email' }),
      password: str({ minLength: 8, maxLength: 255 }),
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
    identifier: str({ description: 'Username or email' }),
    password: str(),
  }),
  RefreshRequest: obj({ refreshToken: str() }),
  AuthResponse: obj({
    accessToken: nullable(str()),
    refreshToken: nullable(str()),
    user: ref('User'),
  }),
  PasswordResetRequest: obj({ email: str({ format: 'email' }) }),
  PasswordResetConfirm: obj({
    email: str({ format: 'email' }),
    code: str(),
    newPassword: str({ minLength: 8, maxLength: 255 }),
  }),
  UpdateLanguageRequest: obj({ preferred_language: ref('PreferredLanguage') }),

  // Student, Parent, Linking, Subscriptions, Privacy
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
  GenerateLinkCodeRequest: obj({ parent_email: str({ format: 'email' }) }),
  LinkCodeResponse: obj({
    id: INT_ID,
    code: str({ description: 'Valid 15 minutes, single-use' }),
    parent_email: str({ format: 'email' }),
    expires_at: TS,
    created_at: TS,
  }),
  SubmitLinkCodeRequest: obj({ code: str() }),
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
  RespondLinkRequest: obj({ action: enumType('approve', 'reject') }),
  GuardianConsentRequest: obj({
    student_id: INT_ID,
    decision: enumType('granted', 'refused'),
  }),
  Subscription: obj({
    id: INT_ID,
    student_id: INT_ID,
    parent_id: nullable(INT_ID),
    plan: ref('SubscriptionPlan'),
    status: ref('SubscriptionStatus'),
    started_at: TS,
    renews_at: nullable(TS),
    cancelled_at: nullable(TS),
    payment_provider: nullable(str({ maxLength: 50 })),
    provider_ref: nullable(str({ maxLength: 255 })),
  }),
  CreateSubscriptionRequest: obj(
    {
      student_id: INT_ID,
      plan: ref('SubscriptionPlan'),
      payment_provider: str({ maxLength: 50 }),
      provider_ref: str({ maxLength: 255 }),
    },
    ['student_id', 'plan']
  ),
  DeletionRequest: obj({
    id: INT_ID,
    student_id: nullable(INT_ID),
    requested_by: nullable(INT_ID),
    status: ref('DeletionStatus'),
    requested_at: TS,
    completed_at: nullable(TS),
  }),
  CreateDeletionRequest: obj({ student_id: INT_ID }),

  // Curriculum, Lessons, Activities, Attempts, Mastery, Recommendations
  Domain: obj({
    id: INT_ID,
    code: str({ maxLength: 50, example: 'HW' }),
    ...bilingReq('title'),
    order_index: int(),
  }),
  Competency: obj({
    id: INT_ID,
    domain_id: INT_ID,
    ...bilingReq('title'),
    order_index: int(),
  }),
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
    {
      content_completed: bool(),
      practical_completed: bool(),
    },
    []
  ),
  ActivityHint: obj({
    id: INT_ID,
    activity_id: INT_ID,
    hint_order: int({ minimum: 1, maximum: 3 }),
    ...bilingReq('hint_text'),
  }),
  Activity: obj({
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
    payload_json: nullable(ANY_OBJ),
  }),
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
  SubmitDiagnosticRequest: obj(
    {
      form: str({ maxLength: 20 }),
      answers_json: ANY_OBJ,
      complete: bool(),
    },
    ['form', 'answers_json']
  ),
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
  }),
  CreateAttemptRequest: obj(
    {
      activity_id: INT_ID,
      student_answer: ANY_OBJ,
      mistakes_count: int({ minimum: 0 }),
      time_spent_sec: int({ minimum: 0 }),
      step_accuracy: num({ minimum: 0, maximum: 1 }),
    },
    ['activity_id', 'student_answer']
  ),
  RequestHintRequest: obj(
    {
      attempt_id: BIG_ID,
      hint_order: int({ minimum: 1, maximum: 3 }),
    },
    ['attempt_id']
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
  ChallengeAttemptRequest: obj(
    {
      form: str({ maxLength: 20 }),
      answers_json: ANY_OBJ,
    },
    ['answers_json']
  ),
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
    {
      outcome_status: enumType('accepted', 'declined', 'completed'),
      unseen: bool(),
    },
    ['outcome_status']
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

  // Admin
  AdminUpdateUserRequest: obj(
    {
      role: ref('UserRole'),
      account_status: ref('AccountStatus'),
    },
    []
  ),
  UpsertSkillRequest: obj(
    {
      competency_id: INT_ID,
      code: str({ maxLength: 20 }),
      ...bilingReq('title'),
      ...bilingOpt('description'),
      age_band: ref('SkillAgeBand'),
      difficulty_level: ref('SkillDifficulty'),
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
    prerequisites: arr(
      obj({
        prerequisite_skill_id: INT_ID,
        requirement_type: ref('RequirementType'),
      })
    ),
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
      skills: arr(
        obj({
          skill_id: INT_ID,
          role_in_lesson: ref('LessonSkillRole'),
          weight: num({ minimum: 0, maximum: 1 }),
        })
      ),
    },
    ['domain_id', 'unit', 'code', 'title_ar', 'title_en']
  ),
  UpsertActivityRequest: obj(
    {
      lesson_id: nullable(INT_ID),
      skill_id: INT_ID,
      type: ref('ActivityType'),
      question_set: ref('QuestionSet'),
      simulation_template: str({ maxLength: 10 }),
      variant_number: int({ minimum: 1 }),
      difficulty: ref('ActivityDifficulty'),
      ...bilingOpt('title'),
      is_published: bool(),
      payload_json: ANY_OBJ,
    },
    ['skill_id', 'type', 'question_set']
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

interface AddOptions {
  body?: SchemaObj;
  resp?: SchemaObj;
  params?: SchemaObj[];
  isPublic?: boolean;
  success?: string;
}

const paths: Record<string, Record<string, SchemaObj>> = {};
const add = (
  routePath: string,
  method: string,
  tag: string,
  summary: string,
  { body, resp, params, isPublic = false, success = '200' }: AddOptions = {}
) => {
  const op: SchemaObj = { tags: [tag], summary };
  if (params) op.parameters = params;
  if (body) op.requestBody = { required: true, content: { 'application/json': { schema: body } } };
  op.responses = {
    [success]: resp
      ? { description: 'Success', content: { 'application/json': { schema: resp } } }
      : { description: 'Success' },
    400: { description: 'Validation or business rule error', content: { 'application/json': { schema: ref('Error') } } },
    401: { description: 'Unauthorized', content: { 'application/json': { schema: ref('Error') } } },
    403: { description: 'Forbidden', content: { 'application/json': { schema: ref('Error') } } },
    404: { description: 'Not Found', content: { 'application/json': { schema: ref('Error') } } },
  };
  if (isPublic) op.security = [];
  paths[routePath] = paths[routePath] || {};
  paths[routePath][method] = op;
};

// System & Auth
add('/health', 'get', 'System', 'Health check', { isPublic: true, resp: ok(obj({ status: str({ example: 'ok' }) })) });
add('/auth/register', 'post', 'Auth', 'Register student or parent account', { isPublic: true, success: '201', body: ref('RegisterRequest'), resp: ok(ref('AuthResponse')) });
add('/auth/login', 'post', 'Auth', 'Log in with username/email and password', { isPublic: true, body: ref('LoginRequest'), resp: ok(ref('AuthResponse')) });
add('/auth/refresh', 'post', 'Auth', 'Refresh access token', { isPublic: true, body: ref('RefreshRequest'), resp: ok(ref('AuthResponse')) });
add('/auth/logout', 'post', 'Auth', 'Log out and revoke refresh session', { body: ref('RefreshRequest') });
add('/auth/password-reset/request', 'post', 'Auth', 'Request password reset code', { isPublic: true, success: '202', body: ref('PasswordResetRequest') });
add('/auth/password-reset/confirm', 'post', 'Auth', 'Confirm password reset code and set new password', { isPublic: true, body: ref('PasswordResetConfirm') });
add('/auth/me', 'get', 'Auth', 'Get current user and language preference', { resp: ok(ref('User')) });
add('/auth/me/language', 'patch', 'Auth', 'Switch preferred language (ar/en)', { body: ref('UpdateLanguageRequest'), resp: ok(ref('User')) });

// Student, Mastery, Assessments, Activities, Recommendations
add('/student/profile', 'get', 'Student', 'Get student profile', { resp: ok(ref('StudentProfile')) });
add('/student/profile', 'patch', 'Student', 'Update student profile and learning mode', { body: ref('UpdateStudentProfileRequest'), resp: ok(ref('StudentProfile')) });
add('/student/progress', 'get', 'Student', 'Get student lesson progress', {
  params: [
    queryParam('domainId', INT_ID),
    queryParam('skillId', INT_ID),
    queryParam('status', enumType('completed', 'in_progress', 'not_started')),
  ],
  resp: ok(arr(ref('LessonProgress'))),
});
add('/student/mastery', 'get', 'Mastery', 'Get student skill mastery estimates', { resp: ok(arr(ref('SkillMastery'))) });
add('/student/gaps', 'get', 'Mastery', 'Get student detected learning gaps', { resp: ok(arr(ref('LearningGap'))) });
add('/student/achievements', 'get', 'Achievements', 'Get earned student achievements', { resp: ok(arr(ref('StudentAchievement'))) });

add('/diagnostics/current', 'get', 'Assessments', 'Get diagnostic assessment questions', { resp: ok(arr(ref('Activity'))) });
add('/diagnostics/sessions', 'post', 'Assessments', 'Submit or save diagnostic session', { success: '201', body: ref('SubmitDiagnosticRequest'), resp: ok(ref('DiagnosticSession')) });

add('/activities', 'get', 'Activities', 'List activities by lesson, skill, or question set', {
  params: [
    queryParam('lessonId', INT_ID),
    queryParam('skillId', INT_ID),
    queryParam('questionSet', ref('QuestionSet')),
  ],
  resp: ok(arr(ref('Activity'))),
});
add('/activities/{activityId}', 'get', 'Activities', 'Get activity details', { params: [pathParam('activityId')], resp: ok(ref('Activity')) });
add('/attempts', 'post', 'Activities', 'Submit an activity/quiz/practice attempt', { success: '201', body: ref('CreateAttemptRequest'), resp: ok(ref('Attempt')) });
add('/attempts/hints', 'post', 'Activities', 'Request graduated hint (not allowed for quiz/diagnostic/challenge)', { success: '201', body: ref('RequestHintRequest'), resp: ok(ref('ActivityHint')) });

add('/skills/{skillId}/challenge', 'post', 'Assessments', 'Submit challenge (test-out) attempt to unlock a skill', { params: [pathParam('skillId')], body: ref('ChallengeAttemptRequest'), resp: ok(ref('ChallengeAttempt')) });

add('/student/recommendations', 'get', 'Recommendations', 'Get adaptive recommendations for student', { resp: ok(arr(ref('Recommendation'))) });
add('/student/recommendations/{recommendationId}/respond', 'post', 'Recommendations', 'Accept, decline, or complete a recommendation', { params: [pathParam('recommendationId')], body: ref('RespondRecommendationRequest'), resp: ok(ref('Recommendation')) });

// Curriculum & Lessons
add('/curriculum/domains', 'get', 'Curriculum', 'List curriculum domains', { resp: ok(arr(ref('Domain'))) });
add('/curriculum/domains/{domainId}/competencies', 'get', 'Curriculum', 'List competencies in a domain', { params: [pathParam('domainId')], resp: ok(arr(ref('Competency'))) });
add('/curriculum/skills', 'get', 'Curriculum', 'List published skills', {
  params: [queryParam('competencyId', INT_ID), queryParam('ageBand', ref('SkillAgeBand'))],
  resp: ok(arr(ref('Skill'))),
});
add('/curriculum/skills/{skillId}', 'get', 'Curriculum', 'Get skill details and prerequisites', { params: [pathParam('skillId')], resp: ok(ref('Skill')) });
add('/curriculum/lessons/{lessonId}', 'get', 'Curriculum', 'Get lesson details', { params: [pathParam('lessonId')], resp: ok(ref('Lesson')) });
add('/curriculum/lessons/{lessonId}/progress', 'patch', 'Curriculum', 'Update content or practical completion for a lesson', { params: [pathParam('lessonId')], body: ref('UpdateLessonProgressRequest'), resp: ok(ref('LessonProgress')) });

// Parent Linking, Consent, Subscriptions & Privacy
add('/student/link-codes', 'post', 'Linking & Guardian', 'Generate 15-minute parent linking code', { success: '201', body: ref('GenerateLinkCodeRequest'), resp: ok(ref('LinkCodeResponse')) });
add('/student/link-requests', 'get', 'Linking & Guardian', 'List pending/recent linking requests for student', { resp: ok(arr(ref('ParentStudentLink'))) });
add('/student/link-requests/{linkId}/respond', 'post', 'Linking & Guardian', 'Approve or reject a parent linking request', { params: [pathParam('linkId')], body: ref('RespondLinkRequest'), resp: ok(ref('ParentStudentLink')) });

add('/parent/profile', 'get', 'Linking & Guardian', 'Get parent profile', { resp: ok(ref('ParentProfile')) });
add('/parent/link-requests', 'post', 'Linking & Guardian', 'Submit student linking code to create pending link request', { success: '201', body: ref('SubmitLinkCodeRequest'), resp: ok(ref('ParentStudentLink')) });
add('/parent/students', 'get', 'Linking & Guardian', 'List linked students for parent', { resp: ok(arr(ref('StudentProfile'))) });
add('/parent/students/{studentId}/progress', 'get', 'Linking & Guardian', 'View authorized linked student progress', {
  params: [
    pathParam('studentId'),
    queryParam('domainId', INT_ID),
    queryParam('skillId', INT_ID),
    queryParam('status', enumType('completed', 'in_progress', 'not_started')),
  ],
  resp: ok(arr(ref('LessonProgress'))),
});
add('/parent/students/{studentId}/recommendations', 'get', 'Linking & Guardian', 'View permitted recommendations for linked student', { params: [pathParam('studentId')], resp: ok(arr(ref('Recommendation'))) });
add('/parent/consents', 'post', 'Linking & Guardian', 'Grant or refuse guardian consent for a child under 13', { body: ref('GuardianConsentRequest'), resp: ok(ref('User')) });
add('/associations/{linkId}', 'delete', 'Linking & Guardian', 'Revoke a parent-student association', { params: [pathParam('linkId')] });

add('/subscriptions', 'get', 'Subscriptions & Privacy', 'List subscriptions for linked students', { resp: ok(arr(ref('Subscription'))) });
add('/subscriptions', 'post', 'Subscriptions & Privacy', 'Subscribe a linked student to monthly or annual plan', { success: '201', body: ref('CreateSubscriptionRequest'), resp: ok(ref('Subscription')) });
add('/subscriptions/{subscriptionId}/cancel', 'post', 'Subscriptions & Privacy', 'Cancel an active subscription', { params: [pathParam('subscriptionId')], resp: ok(ref('Subscription')) });
add('/privacy/deletion-requests', 'post', 'Subscriptions & Privacy', 'Request child account and learning data deletion', { success: '201', body: ref('CreateDeletionRequest'), resp: ok(ref('DeletionRequest')) });

// Admin & Evaluation
add('/admin/users', 'get', 'Admin & Evaluation', 'List platform users', { resp: ok(arr(ref('User'))) });
add('/admin/users/{userId}', 'patch', 'Admin & Evaluation', 'Update user role or account status', { params: [pathParam('userId')], body: ref('AdminUpdateUserRequest'), resp: ok(ref('User')) });
add('/admin/skills', 'post', 'Admin & Evaluation', 'Create a skill', { success: '201', body: ref('UpsertSkillRequest'), resp: ok(ref('Skill')) });
add('/admin/skills/{skillId}/prerequisites', 'put', 'Admin & Evaluation', 'Replace skill prerequisites with cycle validation', { params: [pathParam('skillId')], body: ref('SetPrerequisitesRequest'), resp: ok(arr(ref('SkillPrerequisite'))) });
add('/admin/lessons', 'post', 'Admin & Evaluation', 'Create a lesson', { success: '201', body: ref('UpsertLessonRequest'), resp: ok(ref('Lesson')) });
add('/admin/lessons/{lessonId}/publish', 'post', 'Admin & Evaluation', 'Publish lesson after validating content, quiz, and practical activity', { params: [pathParam('lessonId')], resp: ok(ref('Lesson')) });
add('/admin/activities', 'post', 'Admin & Evaluation', 'Create an activity or practical task', { success: '201', body: ref('UpsertActivityRequest'), resp: ok(ref('Activity')) });
add('/admin/reports/summary', 'get', 'Admin & Evaluation', 'Get basic administrative reports and metrics', { resp: ok(ANY_OBJ) });
add('/admin/audit-logs', 'get', 'Admin & Evaluation', 'View audit log records', { resp: ok(arr(ref('AuditLog'))) });
add('/admin/privacy/deletion-requests/{requestId}/approve', 'post', 'Admin & Evaluation', 'Approve child data deletion request', { params: [pathParam('requestId')], resp: ok(ref('DeletionRequest')) });

const spec = {
  openapi: '3.1.0',
  info: {
    title: 'Nexora Adaptive Learning Platform API',
    version: '1.0.0',
    description: 'API specification aligned ',
  },
  servers: [{ url: 'http://localhost:3000/api/v1', description: 'Local Development' }],
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    },
    schemas,
  },
  paths,
};

const outPath = path.resolve(process.cwd(), 'docs', 'openapi.yaml');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, yaml.dump(spec, { noRefs: true, lineWidth: -1 }), 'utf8');
console.log('Generated:', outPath);
