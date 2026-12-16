/** Prices decided on 2026-12-10 (UI): 149 EGP a month, 1,490 EGP a year (2 months free). Same values as the seed data. */
export const CURRENCY = "EGP";
export const PRICE_CENTS = { monthly: 14_900, annual: 149_000 } as const;
export type Plan = keyof typeof PRICE_CENTS;

/** End of one paid period that starts at `from`. */
export function addPeriod(from: Date, plan: Plan): Date {
  const d = new Date(from);
  if (plan === "monthly") d.setUTCMonth(d.getUTCMonth() + 1);
  else d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d;
}

/** Premium is open while active, or cancelled with renews_at (the end date) still ahead. */
export const PAID_NOW = (now = new Date()) => ({ status: { in: ["active", "cancelled"] }, renews_at: { gt: now } });
