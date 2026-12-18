import Stripe from "stripe";
import { config } from "../config";
import { db } from "../config/db";
import { AuthUser } from "../middleware/auth";
import { AppError } from "../middleware/error";
import { paidPeriod, verifyStripeEvent } from "./billing-state";
import { gameTransaction } from "./game";

const secret = process.env.STRIPE_SECRET_KEY;
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
const prices = new Map([
  ["plus_monthly", process.env.STRIPE_MONTHLY_PRICE_ID],
  ["plus_yearly", process.env.STRIPE_YEARLY_PRICE_ID],
]);
const configured = Boolean(
  secret &&
    webhookSecret &&
    [...prices.values()].every((id) => id?.startsWith("price_")) &&
    new Set(prices.values()).size === prices.size,
);
const stripe = configured ? new Stripe(secret!, { timeout: 8000, maxNetworkRetries: 1 }) : null;

export const billingMode = stripe
  ? secret!.startsWith("sk_test_") || secret!.startsWith("rk_test_")
    ? "test"
    : "live"
  : !config.production && !secret && !webhookSecret && ![...prices.values()].some(Boolean)
    ? "mock"
    : "disabled";

function requireStripe(): Stripe {
  if (!stripe) throw new AppError("payments_unavailable", "ระบบชำระเงินยังไม่เปิดให้บริการ", 503);
  return stripe;
}

export async function createCheckout(user: AuthUser, planId: string) {
  const client = requireStripe();
  const priceId = prices.get(planId);
  if (!priceId) throw new AppError("unknown_plan", "ไม่พบแพ็กเกจนี้", 400);

  return gameTransaction(user, async (tx) => {
    const {
      rows: [plan],
    } = await tx.query<{ price_thb: number; billing_interval: string }>(
      "SELECT price_thb,billing_interval FROM plans WHERE id=$1 AND active",
      [planId],
    );
    if (!plan) throw new AppError("unknown_plan", "ไม่พบแพ็กเกจนี้", 400);
    const price = await client.prices.retrieve(priceId);
    if (
      !price.active ||
      price.currency !== "thb" ||
      price.unit_amount !== plan.price_thb * 100 ||
      price.recurring?.interval !== plan.billing_interval ||
      price.recurring.interval_count !== 1
    ) {
      throw new AppError("price_mismatch", "ระบบชำระเงินยังไม่เปิดให้บริการ", 503);
    }
    const {
      rows: [existing],
    } = await tx.query<{
      customer_id: string;
      checkout_session_id: string | null;
      checkout_plan_id: string | null;
    }>("SELECT * FROM private.stripe_customers WHERE user_id=$1", [user.id]);
    const customer =
      existing?.customer_id ??
      (
        await client.customers.create(
          { email: user.email, metadata: { fang_paep_user_id: user.id } },
          { idempotencyKey: `fang-paep-customer-${user.id}` },
        )
      ).id;

    if (existing?.checkout_session_id) {
      const prior = await client.checkout.sessions.retrieve(existing.checkout_session_id);
      if (prior.status === "open") {
        if (existing.checkout_plan_id === planId && prior.url) return { url: prior.url };
        await client.checkout.sessions.expire(prior.id);
      }
    }

    for await (const subscription of client.subscriptions.list({ customer, status: "all" })) {
      if (subscription.status !== "canceled" && subscription.status !== "incomplete_expired") {
        return billingPortal(client, customer);
      }
    }

    const session = await client.checkout.sessions.create(
      {
        customer,
        mode: "subscription",
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: `${config.frontendUrl}/account?billing=processing`,
        cancel_url: `${config.frontendUrl}/checkout?plan=${planId}`,
      },
      {
        idempotencyKey: `fang-paep-checkout-${user.id}-${priceId}-${existing?.checkout_session_id ?? "first"}`,
      },
    );
    if (!session.url) throw new AppError("checkout_unavailable", "เปิดหน้าชำระเงินไม่ได้", 502);
    await tx.query(
      `INSERT INTO private.stripe_customers (user_id,customer_id,checkout_session_id,checkout_plan_id)
       VALUES ($1,$2,$3,$4) ON CONFLICT (user_id) DO UPDATE
       SET checkout_session_id=excluded.checkout_session_id,checkout_plan_id=excluded.checkout_plan_id`,
      [user.id, customer, session.id, planId],
    );
    return { url: session.url };
  });
}

export async function createBillingPortal(user: AuthUser) {
  const client = requireStripe();
  const {
    rows: [row],
  } = await db.query<{ customer_id: string }>(
    "SELECT customer_id FROM private.stripe_customers WHERE user_id=$1",
    [user.id],
  );
  if (!row) throw new AppError("billing_customer_missing", "ไม่พบข้อมูลการชำระเงิน", 404);
  return billingPortal(client, row.customer_id);
}

async function billingPortal(client: Stripe, customer: string) {
  const session = await client.billingPortal.sessions.create({
    customer,
    return_url: `${config.frontendUrl}/account`,
  });
  return { url: session.url };
}

const stripeId = (object: string | { id: string }) => (typeof object === "string" ? object : object.id);

export async function handleStripeWebhook(body: Buffer, signature: string) {
  const client = requireStripe();
  const event = verifyStripeEvent(client, body, signature, webhookSecret!);
  if (event.livemode !== (billingMode === "live")) return;
  let subscriptionId: string;
  let customerId: string;
  switch (event.type) {
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      subscriptionId = event.data.object.id;
      customerId = stripeId(event.data.object.customer);
      break;
    case "invoice.paid":
    case "invoice.payment_failed": {
      const invoice = event.data.object;
      const subscription = invoice.parent?.subscription_details?.subscription;
      if (!invoice.customer || !subscription) return;
      subscriptionId = stripeId(subscription);
      customerId = stripeId(invoice.customer);
      break;
    }
    default:
      return;
  }

  const {
    rows: [owner],
  } = await db.query<{ user_id: string }>(
    "SELECT user_id FROM private.stripe_customers WHERE customer_id=$1",
    [customerId],
  );
  if (!owner) return;

  // Serialize by account and read current Stripe state even when events arrive out of order.
  await gameTransaction({ id: owner.user_id }, async (tx) => {
    const mapped = await tx.query(
      "SELECT 1 FROM private.stripe_customers WHERE user_id=$1 AND customer_id=$2",
      [owner.user_id, customerId],
    );
    if (!mapped.rowCount) return;
    const subscription = await client.subscriptions.retrieve(subscriptionId, { expand: ["latest_invoice"] });
    if (stripeId(subscription.customer) !== customerId) return;
    if (["canceled", "unpaid", "paused", "incomplete_expired"].includes(subscription.status)) {
      await tx.query(
        `UPDATE subscriptions SET status='canceled',current_period_end=least(current_period_end,now()),updated_at=now()
         WHERE user_id=$1 AND stripe_subscription_id=$2`,
        [owner.user_id, subscriptionId],
      );
      return;
    }
    const [item] = subscription.items.data;
    if (!item || subscription.items.data.length !== 1 || item.quantity !== 1) return;
    const plan = [...prices].find(([, priceId]) => priceId === item.price.id)?.[0];
    const invoice = subscription.latest_invoice;
    if (!plan || !invoice || typeof invoice === "string") return;
    const line = invoice.lines.data.find(
      (part) =>
        part.parent?.subscription_item_details?.subscription_item === item.id &&
        !part.parent.subscription_item_details.proration &&
        part.period.end === item.current_period_end,
    );
    const period = paidPeriod(
      subscription.status,
      invoice.status,
      item.current_period_start,
      item.current_period_end,
      line?.period.start,
    );
    if (!period) return;
    await tx.query(
      `INSERT INTO subscriptions (user_id,plan_id,provider,status,current_period_start,current_period_end,cancel_at_period_end,stripe_subscription_id)
       VALUES ($1,$2,'stripe',$3,to_timestamp($4),to_timestamp($5),$6,$7)
       ON CONFLICT (user_id) DO UPDATE SET plan_id=excluded.plan_id,provider=excluded.provider,status=excluded.status,
       current_period_start=excluded.current_period_start,current_period_end=excluded.current_period_end,
       cancel_at_period_end=excluded.cancel_at_period_end,stripe_subscription_id=excluded.stripe_subscription_id,updated_at=now()
       WHERE subscriptions.provider <> 'stripe' OR subscriptions.stripe_subscription_id=excluded.stripe_subscription_id
          OR subscriptions.current_period_end <= now() OR subscriptions.current_period_start < excluded.current_period_start`,
      [
        owner.user_id,
        plan,
        subscription.cancel_at_period_end ? "canceled" : "active",
        ...period,
        subscription.cancel_at_period_end,
        subscriptionId,
      ],
    );
  });
}
