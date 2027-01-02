import { mediaUrl } from "./media";

/** Prisma returns numeric columns as Decimal and bigint ids as BigInt; the API sends plain numbers. */
export const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export const skillSelect = {
  id: true, competency_id: true, code: true, title_ar: true, title_en: true,
  description_ar: true, description_en: true, age_band: true, difficulty_level: true,
  is_mvp: true, is_published: true,
} as const;

export interface PrerequisiteRef {
  skill_id: number;
  prerequisite_skill_id: number;
  requirement_type: string;
}

export const prereqSelect = {
  skill_prerequisite_skill_prerequisite_skill_idToskills: {
    select: { skill_id: true, prerequisite_skill_id: true, requirement_type: true },
    orderBy: { prerequisite_skill_id: "asc" as const },
  },
} as const;

export function withPrerequisites<T extends { skill_prerequisite_skill_prerequisite_skill_idToskills: PrerequisiteRef[] }>(
  row: T,
): Omit<T, "skill_prerequisite_skill_prerequisite_skill_idToskills"> & { prerequisites: PrerequisiteRef[] } {
  const { skill_prerequisite_skill_prerequisite_skill_idToskills: prerequisites, ...rest } = row;
  return { ...rest, prerequisites };
}

export interface LessonSkillRef {
  lesson_id: number;
  skill_id: number;
  role_in_lesson: string;
  weight: unknown;
}

export interface SerializedLessonSkill {
  lesson_id: number;
  skill_id: number;
  role_in_lesson: string;
  weight: number | null;
}

export const lessonSelect = {
  id: true, domain_id: true, unit: true, code: true, title_ar: true, title_en: true,
  objectives_ar: true, objectives_en: true, is_premium: true, is_published: true, order_index: true,
  lesson_skill: { select: { lesson_id: true, skill_id: true, role_in_lesson: true, weight: true }, orderBy: { skill_id: "asc" as const } },
} as const;

export const lessonDetailSelect = {
  ...lessonSelect,
  content_ar: true,
  content_en: true,
  content_json: true,
  lesson_media: {
    select: {
      code: true, media_type: true, source: true, video_role: true, placement: true, language: true,
      title: true, channel: true, url: true, subtitles_url: true, has_arabic_subtitles: true,
      duration_sec: true, start_sec: true, end_sec: true, alt_ar: true, alt_en: true, order_index: true,
    },
    orderBy: { order_index: "asc" as const },
  },
} as const;


type LessonMediaRow = {
  url: string | null;
  subtitles_url: string | null;
} & Record<string, unknown>;

type LessonRow = { lesson_skill: LessonSkillRef[]; lesson_media?: LessonMediaRow[] } & Record<string, unknown>;

export function toLesson<T extends LessonRow>(row: T) {
  const { lesson_skill, lesson_media, ...rest } = row as T & { lesson_media?: { url: string | null; subtitles_url: string | null }[] };
  return {
    ...rest,
    skills: lesson_skill.map((s): SerializedLessonSkill => ({ ...s, weight: num(s.weight) })),
    ...(lesson_media
      ? {
          media: lesson_media
            .filter((m) => m.url) // pictures not produced yet have no file
            .map((m) => ({ ...m, url: mediaUrl(m.url), subtitles_url: mediaUrl(m.subtitles_url) })),
        }
      : {}),
  };
}

export const activitySelect = {
  id: true, lesson_id: true, skill_id: true, type: true, question_set: true, simulation_template: true,
  variant_number: true, difficulty: true, title_ar: true, title_en: true, is_published: true, payload_json: true,
} as const;
