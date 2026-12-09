-- Achievements from SRS FR-EVAL-18 .. FR-EVAL-21. Safe to run more than once.
INSERT INTO achievement (code, title_ar, title_en, description_ar, description_en) VALUES
 ('FIRST_LESSON_COMPLETED',
  'أول درس مكتمل', 'First Lesson Completed',
  'أكملت أول درس لك بنجاح.', 'You completed your first lesson.'),
 ('FIRST_PRACTICAL_COMPLETED',
  'أول نشاط عملي', 'First Practical Activity Completed',
  'أنهيت أول نشاط عملي بنجاح.', 'You completed your first practical activity.'),
 ('SKILL_MASTERED',
  'إتقان مهارة', 'Skill Mastered',
  'حققت شروط إتقان مهارة.', 'You met the mastery criteria for a skill.'),
 ('DOMAIN_COMPLETED',
  'إكمال مجال تعليمي', 'Learning Domain Completed',
  'أكملت كل مكونات مجال تعليمي.', 'You completed all required components of a learning domain.')
ON CONFLICT (code) DO UPDATE
SET title_ar       = EXCLUDED.title_ar,
    title_en       = EXCLUDED.title_en,
    description_ar = EXCLUDED.description_ar,
    description_en = EXCLUDED.description_en;
