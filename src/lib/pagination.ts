import { z } from "zod";
import type { PageMeta } from "./response";

export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1), // capped: unbounded page overflows skip into a 500
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type Pagination = z.output<typeof paginationQuery>;

export const toSkipTake = ({ page, limit }: Pagination) => ({ skip: (page - 1) * limit, take: limit });

export const toPageMeta = ({ page, limit }: Pagination, total: number): PageMeta => ({ page, limit, total });