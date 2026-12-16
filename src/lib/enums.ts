import { z } from "zod";

// Same values as the CHECK constraints in the database and the enums in docs/openapi.yaml.
export const AgeBand = z.enum(["10-12", "13-15", "16-18", "10-15", "13-18"]);
export const SkillDifficulty = z.enum(["beginner", "intermediate", "advanced"]);
export const RequirementType = z.enum(["required", "recommended"]);
export const LessonSkillRole = z.enum(["primary", "secondary", "review"]);
export const ActivityType = z.enum([
  "single_choice", "multiple_select", "true_false", "scenario",
  "practical_task", "troubleshooting", "simulation", "mission_step",
]);
export const QuestionSet = z.enum(["practice", "quiz", "alternative", "activity", "diagnostic", "challenge"]);
export const ActivityDifficulty = z.enum(["easy", "medium", "hard"]);
export const UserRole = z.enum(["student", "parent", "admin"]);
export const AccountStatus = z.enum(["pending_parent_link", "active", "suspended"]);
export const DeletionStatus = z.enum(["pending", "approved", "completed", "rejected"]);

/** "true" / "false" in a query string. */
export const queryBool = z.enum(["true", "false"]).transform((v) => v === "true");
