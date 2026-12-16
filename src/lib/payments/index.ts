import { randomInt } from "node:crypto";
import { env } from "../../config/env";
import { createAppError } from "../errors";
import { createPaymobCheckout, type Checkout, type CheckoutInput } from "./paymob";

/** Fixed secret for the local mock provider only (env refuses mock in production). */
const MOCK_HMAC_SECRET = "nexora-mock-hmac-secret-development-only";

export const hmacSecret = () => (env.PAYMENT_PROVIDER === "paymob" ? env.PAYMOB_HMAC_SECRET! : env.PAYMOB_HMAC_SECRET || MOCK_HMAC_SECRET);
export const providerName = () => env.PAYMENT_PROVIDER;

/** Asks the payment provider for a payment page. Any provider failure -> 502 PAYMENT_PROVIDER_UNAVAILABLE. */
export async function createCheckout(input: CheckoutInput): Promise<Checkout> {
  if (env.PAYMENT_PROVIDER === "mock") {
    const providerRef = `mock_ord_${randomInt(100_000_000, 999_999_999)}`;
    return { providerRef, checkoutUrl: `${env.APP_BASE_URL}/dev/mock-checkout/${providerRef}` };
  }
  try {
    return await createPaymobCheckout(input);
  } catch (err) {
    throw createAppError("PAYMENT_PROVIDER_UNAVAILABLE", undefined, { cause: err });
  }
}
