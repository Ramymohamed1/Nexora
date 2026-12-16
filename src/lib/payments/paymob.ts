import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env";

/**
 * Paymob "transaction processed" callback: the HMAC is SHA-512 over these fields of `obj`, in this order,
 * joined without separators (booleans as "true"/"false"), keyed with the HMAC secret.
 */
const HMAC_FIELDS = [
  "amount_cents", "created_at", "currency", "error_occured", "has_parent_transaction", "id", "integration_id",
  "is_3d_secure", "is_auth", "is_capture", "is_refunded", "is_standalone_payment", "is_voided", "order.id",
  "owner", "pending", "source_data.pan", "source_data.sub_type", "source_data.type", "success",
] as const;

const pick = (obj: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);

export function transactionHmac(obj: unknown, secret: string): string {
  const message = HMAC_FIELDS.map((f) => {
    const v = pick(obj, f);
    return v === undefined || v === null ? "" : String(v);
  }).join("");
  return createHmac("sha512", secret).update(message).digest("hex");
}

/** Constant-time comparison of the received signature with the one we compute. */
export function verifyTransactionHmac(obj: unknown, received: string | undefined, secret: string): boolean {
  if (!received || !/^[0-9a-f]{128}$/i.test(received)) return false;
  const expected = Buffer.from(transactionHmac(obj, secret), "hex");
  const got = Buffer.from(received.toLowerCase(), "hex");
  return expected.length === got.length && timingSafeEqual(expected, got);
}

export interface CheckoutInput {
  subscriptionId: number;
  plan: "monthly" | "annual";
  amountCents: number;
  currency: string;
  payer: { name: string; email: string | null; phone: string | null };
}
export interface Checkout {
  providerRef: string;
  checkoutUrl: string;
}

/**
 * Creates a Paymob payment intention and returns its hosted checkout page.
 * provider_ref = Paymob's order id, which comes back as obj.order.id in the webhook.
 * NOTE: written from Paymob's public docs; not tried against a real Paymob account yet.
 */
export async function createPaymobCheckout(input: CheckoutInput): Promise<Checkout> {
  const [first, ...rest] = input.payer.name.trim().split(/\s+/);
  const res = await fetch(`${env.PAYMOB_BASE_URL}/v1/intention/`, {
    method: "POST",
    headers: { Authorization: `Token ${env.PAYMOB_SECRET_KEY}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      amount: input.amountCents,
      currency: input.currency,
      payment_methods: env.PAYMOB_INTEGRATION_IDS,
      items: [{ name: `Nexora Premium (${input.plan})`, amount: input.amountCents, description: "Nexora Premium", quantity: 1 }],
      billing_data: {
        first_name: first || "Parent",
        last_name: rest.join(" ") || "Nexora",
        email: input.payer.email ?? "NA",
        phone_number: input.payer.phone ?? "NA",
        apartment: "NA", floor: "NA", street: "NA", building: "NA", city: "NA", state: "NA", country: "EG", postal_code: "NA",
      },
      special_reference: `nexora-sub-${input.subscriptionId}-${Date.now()}`,
      notification_url: `${env.APP_BASE_URL}/api/v1/payments/webhook`,
      ...(env.PAYMENT_RETURN_URL ? { redirection_url: env.PAYMENT_RETURN_URL } : {}),
    }),
  });
  if (!res.ok) throw new Error(`Paymob intention failed with HTTP ${res.status}`);
  const body = (await res.json()) as { client_secret?: string; intention_order_id?: number | string };
  if (!body.client_secret || body.intention_order_id === undefined) throw new Error("Paymob intention response is missing fields");
  return {
    providerRef: String(body.intention_order_id),
    checkoutUrl: `${env.PAYMOB_BASE_URL}/unifiedcheckout/?publicKey=${encodeURIComponent(env.PAYMOB_PUBLIC_KEY!)}&clientSecret=${encodeURIComponent(body.client_secret)}`,
  };
}
