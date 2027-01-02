import { z } from "zod";
import { idParam } from "../../lib/schema";

/** PATCH bodies: every field of the create body is optional, but at least one must be sent. */
export function patchOf<T extends z.ZodObject>(schema: T) {
  return schema.partial().refine((v) => Object.keys(v).length > 0, { message: "Send at least one field to update" });
}

export const idParams = <K extends string>(key: K) => ({ params: z.object({ [key]: idParam } as Record<K, typeof idParam>) });

// NUL and lone surrogates (\ud800) both make Postgres reject the write
// (jsonb/text), which surfaced as a 500; refuse them as 400 input instead.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
export const cleanText = (v: string) => !v.includes("\u0000") && !LONE_SURROGATE.test(v);
const cleanMessage = { message: "must not contain NUL characters or lone surrogates" };
export const text = (max?: number) =>
  (max ? z.string().trim().min(1).max(max) : z.string().trim().min(1).max(20000)).refine(cleanText, cleanMessage);
export const nullableText = z.string().trim().max(20000).refine(cleanText, cleanMessage).transform((v) => v || null).nullable();
export const int32 = z.number().int().min(-2_147_483_648).max(2_147_483_647);
/**
 * A row id in a JSON body. Unlike idParam (for URL strings) it does not coerce:
 * true or [5] must not silently become row 1 or row 5.
 */
export const bodyId = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().min(1).max(2_147_483_647));
