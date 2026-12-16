import { z } from "zod";
import { idParam } from "../../lib/schema";

/** PATCH bodies: every field of the create body is optional, but at least one must be sent. */
export function patchOf<T extends z.ZodObject>(schema: T) {
  return schema.partial().refine((v) => Object.keys(v).length > 0, { message: "Send at least one field to update" });
}

export const idParams = <K extends string>(key: K) => ({ params: z.object({ [key]: idParam } as Record<K, typeof idParam>) });

export const text = (max?: number) => (max ? z.string().trim().min(1).max(max) : z.string().trim().min(1));
export const nullableText = z.string().trim().nullable();
