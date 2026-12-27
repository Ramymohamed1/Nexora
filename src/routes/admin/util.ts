import { z } from "zod";
import { idParam } from "../../lib/schema";

/** PATCH bodies: every field of the create body is optional, but at least one must be sent. */
export function patchOf<T extends z.ZodObject>(schema: T) {
  return schema.partial().refine((v) => Object.keys(v).length > 0, { message: "Send at least one field to update" });
}

export const idParams = <K extends string>(key: K) => ({ params: z.object({ [key]: idParam } as Record<K, typeof idParam>) });

const noNul = (v: string) => !v.includes("\u0000");
export const text = (max?: number) =>
  (max ? z.string().trim().min(1).max(max) : z.string().trim().min(1)).refine(noNul, { message: "must not contain NUL characters" });
export const nullableText = z.string().trim().refine(noNul, { message: "must not contain NUL characters" }).nullable();
export const int32 = z.number().int().min(-2_147_483_648).max(2_147_483_647);
