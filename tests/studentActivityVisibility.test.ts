import assert from "node:assert/strict";
import test from "node:test";
import { studentActivityWhere } from "../src/lib/studentActivityVisibility";

test("skill filter applies only to standalone activities", () => {
  const where = studentActivityWhere(true) as any;
  assert.equal(where.is_published, true);
  assert.deepEqual(where.OR[0], { lesson_id: null, skills: { is_published: true } });
  // Lesson-bound: governed by the lesson alone, no skill filter.
  assert.deepEqual(where.OR[1], { lesson: { is_published: true } });
});

test("premium lessons excluded unless included", () => {
  const locked = studentActivityWhere(false) as any;
  assert.deepEqual(locked.OR[1], { lesson: { is_published: true, is_premium: false } });
  const unlocked = studentActivityWhere(true) as any;
  assert.equal("is_premium" in unlocked.OR[1].lesson, false);
});
