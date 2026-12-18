import type Stripe from "stripe";
import { AppError } from "../middleware/error";

export function verifyStripeEvent(stripe: Stripe, body: Buffer, signature: string, secret: string) {
  try {
    return stripe.webhooks.constructEvent(body, signature, secret);
  } catch {
    throw new AppError("invalid_stripe_signature", "Invalid Stripe webhook signature", 400);
  }
}

export function paidPeriod(
  status: Stripe.Subscription.Status,
  invoiceStatus: Stripe.Invoice.Status | null,
  start: number,
  end: number,
  invoiceLineStart: number | undefined,
) {
  return status === "active" && invoiceStatus === "paid" && invoiceLineStart === start
    ? ([start, end] as const)
    : null;
}
