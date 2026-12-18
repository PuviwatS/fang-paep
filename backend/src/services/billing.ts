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

export const promptpayEnabled = Boolean(stripe && process.env.STRIPE_PROMPTPAY_ENABLED === "true");

function requireStripe(): Stripe {
  if (!stripe) throw new AppError("payments_unavailable", "ระบบชำระเงินยังไม่เปิดให้บริการ", 503);
  return stripe;
}

export async function createCheckout(user: AuthUser, planId: string, method: "card" | "promptpay" = "card") {
  return method === "promptpay" ? createPromptPayCheckout(user, planId) : createCardCheckout(user, planId);
}

async function rejectOverlappingMembership(
  tx: { query: typeof db.query },
  userId: string,
  providers?: "stripe_promptpay",
) {
  const active = await tx.query(
    `SELECT 1 FROM subscriptions WHERE user_id=$1 AND current_period_end > now()
     ${providers ? "AND provider='stripe_promptpay'" : ""} LIMIT 1`,
    [userId],
  );
  if (active.rowCount) throw new AppError("active_membership", "สมาชิกพลัสยังใช้งานอยู่", 409);
}

async function createCardCheckout(user: AuthUser, planId: string) {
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
    await rejectOverlappingMembership(tx, user.id, "stripe_promptpay");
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

    const {
      rows: [pendingPromptPay],
    } = await tx.query<{ checkout_session_id: string }>(
      "SELECT checkout_session_id FROM private.stripe_promptpay_orders WHERE user_id=$1 AND status='pending' ORDER BY created_at DESC LIMIT 1",
      [user.id],
    );
    if (pendingPromptPay) {
      const promptPay = await client.checkout.sessions.retrieve(pendingPromptPay.checkout_session_id);
      if (promptPay.status !== "expired")
        throw new AppError("promptpay_pending", "มีรายการ PromptPay ที่รอชำระอยู่", 409);
      await tx.query(
        "UPDATE private.stripe_promptpay_orders SET status='expired' WHERE checkout_session_id=$1",
        [pendingPromptPay.checkout_session_id],
      );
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
        allowed_payment_method_types: ["card"],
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

async function createPromptPayCheckout(user: AuthUser, planId: string) {
  const client = requireStripe();
  if (!promptpayEnabled) throw new AppError("payments_unavailable", "PromptPay ยังไม่เปิดให้บริการ", 503);
  return gameTransaction(user, async (tx) => {
    const {
      rows: [plan],
    } = await tx.query<{ id: string; name: string; price_thb: number; billing_interval: "month" | "year" }>(
      "SELECT id,name,price_thb,billing_interval FROM plans WHERE id=$1 AND active",
      [planId],
    );
    if (!plan) throw new AppError("unknown_plan", "ไม่พบแพ็กเกจนี้", 400);
    await rejectOverlappingMembership(tx, user.id);
    const {
      rows: [existing],
    } = await tx.query<{ customer_id: string; checkout_session_id: string | null }>(
      "SELECT * FROM private.stripe_customers WHERE user_id=$1",
      [user.id],
    );
    const customer =
      existing?.customer_id ??
      (
        await client.customers.create(
          { email: user.email, metadata: { fang_paep_user_id: user.id } },
          { idempotencyKey: `fang-paep-customer-${user.id}` },
        )
      ).id;
    if (existing?.checkout_session_id) {
      const card = await client.checkout.sessions.retrieve(existing.checkout_session_id);
      if (card.status === "open" || (card.status === "complete" && card.payment_status !== "paid"))
        throw new AppError("card_checkout_pending", "มีรายการบัตรที่รอชำระอยู่", 409);
    }
    for await (const subscription of client.subscriptions.list({ customer, status: "all" })) {
      if (!["canceled", "incomplete_expired"].includes(subscription.status))
        throw new AppError("active_membership", "สมาชิกพลัสยังใช้งานอยู่", 409);
    }
    const {
      rows: [pending],
    } = await tx.query<{ checkout_session_id: string; plan_id: string }>(
      "SELECT checkout_session_id,plan_id FROM private.stripe_promptpay_orders WHERE user_id=$1 AND status='pending' ORDER BY created_at DESC LIMIT 1",
      [user.id],
    );
    if (pending) {
      const previous = await client.checkout.sessions.retrieve(pending.checkout_session_id);
      if (previous.status === "open" && previous.url) {
        if (pending.plan_id === planId) return { url: previous.url };
        throw new AppError("promptpay_pending", "มีรายการ PromptPay ที่รอชำระอยู่", 409);
      }
      if (previous.status !== "expired")
        throw new AppError("promptpay_pending", "กำลังยืนยันการชำระ PromptPay", 409);
      await tx.query(
        "UPDATE private.stripe_promptpay_orders SET status='expired' WHERE checkout_session_id=$1",
        [pending.checkout_session_id],
      );
    }
    const {
      rows: [{ attempts }],
    } = await tx.query<{ attempts: string }>(
      "SELECT count(*)::text AS attempts FROM private.stripe_promptpay_orders WHERE user_id=$1 AND plan_id=$2",
      [user.id, plan.id],
    );
    const amount = plan.price_thb * 100;
    const session = await client.checkout.sessions.create(
      {
        customer,
        mode: "payment",
        allowed_payment_method_types: ["promptpay"],
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: "thb",
              unit_amount: amount,
              product_data: {
                name: `${plan.name} (${plan.billing_interval === "month" ? "1 เดือน" : "1 ปี"})`,
              },
            },
          },
        ],
        metadata: { fang_paep_provider: "promptpay", fang_paep_plan_id: plan.id },
        success_url: `${config.frontendUrl}/account?billing=processing`,
        cancel_url: `${config.frontendUrl}/checkout?plan=${plan.id}`,
      } as Stripe.Checkout.SessionCreateParams,
      { idempotencyKey: `fang-paep-promptpay-${user.id}-${plan.id}-${Number(attempts) + 1}` },
    );
    if (!session.url) throw new AppError("checkout_unavailable", "เปิดหน้าชำระเงินไม่ได้", 502);
    await tx.query(
      `INSERT INTO private.stripe_customers (user_id,customer_id)
       VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET customer_id=excluded.customer_id`,
      [user.id, customer],
    );
    await tx.query(
      `INSERT INTO private.stripe_promptpay_orders
       (checkout_session_id,user_id,customer_id,plan_id,billing_interval,amount_satang,currency,livemode)
       VALUES ($1,$2,$3,$4,$5,$6,'thb',$7)`,
      [session.id, user.id, customer, plan.id, plan.billing_interval, amount, billingMode === "live"],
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
  if (
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded"
  ) {
    await fulfillPromptPay(event.data.object as Stripe.Checkout.Session, event.livemode);
    return;
  }
  if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
    const session = event.data.object as Stripe.Checkout.Session;
    await db.query(
      "UPDATE private.stripe_promptpay_orders SET status='expired' WHERE checkout_session_id=$1 AND livemode=$2 AND status='pending'",
      [session.id, event.livemode],
    );
    return;
  }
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
       WHERE (subscriptions.provider <> 'stripe_promptpay' OR subscriptions.current_period_end <= now())
         AND (subscriptions.provider <> 'stripe' OR subscriptions.stripe_subscription_id=excluded.stripe_subscription_id
          OR subscriptions.current_period_end <= now() OR subscriptions.current_period_start < excluded.current_period_start)`,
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

async function fulfillPromptPay(session: Stripe.Checkout.Session, livemode: boolean) {
  if (
    session.mode !== "payment" ||
    session.payment_status !== "paid" ||
    session.metadata?.fang_paep_provider !== "promptpay" ||
    !session.customer
  )
    return;
  const customerId = stripeId(session.customer);
  const {
    rows: [order],
  } = await db.query<{
    user_id: string;
    customer_id: string;
    plan_id: string;
    amount_satang: number;
    billing_interval: "month" | "year";
    currency: string;
    livemode: boolean;
    status: string;
  }>(
    `SELECT user_id,customer_id,plan_id,billing_interval,amount_satang,currency,livemode,status
     FROM private.stripe_promptpay_orders WHERE checkout_session_id=$1`,
    [session.id],
  );
  if (
    !order ||
    !["pending", "expired"].includes(order.status) ||
    order.customer_id !== customerId ||
    order.livemode !== livemode ||
    order.currency !== session.currency ||
    order.amount_satang !== session.amount_total ||
    session.metadata?.fang_paep_plan_id !== order.plan_id
  )
    return;
  await gameTransaction({ id: order.user_id }, async (tx) => {
    const locked = await tx.query<{
      customer_id: string;
      plan_id: string;
      amount_satang: number;
      billing_interval: "month" | "year";
      currency: string;
      livemode: boolean;
      status: string;
    }>(
      `SELECT customer_id,plan_id,billing_interval,amount_satang,currency,livemode,status
       FROM private.stripe_promptpay_orders WHERE checkout_session_id=$1 FOR UPDATE`,
      [session.id],
    );
    const pending = locked.rows[0];
    if (
      !pending ||
      !["pending", "expired"].includes(pending.status) ||
      pending.customer_id !== customerId ||
      pending.livemode !== livemode ||
      pending.currency !== "thb" ||
      pending.amount_satang !== session.amount_total
    )
      return;
    const customer = await tx.query(
      "SELECT 1 FROM private.stripe_customers WHERE user_id=$1 AND customer_id=$2",
      [order.user_id, customerId],
    );
    if (!customer.rowCount) return;
    const granted = await tx.query(
      `INSERT INTO subscriptions (user_id,plan_id,provider,status,current_period_start,current_period_end,cancel_at_period_end)
       VALUES ($1,$2,'stripe_promptpay','active',now(),now() + CASE $3 WHEN 'month' THEN interval '1 month' ELSE interval '1 year' END,false)
       ON CONFLICT (user_id) DO UPDATE SET plan_id=excluded.plan_id,provider=excluded.provider,status=excluded.status,
       current_period_start=excluded.current_period_start,
       current_period_end=greatest(subscriptions.current_period_end,now()) + CASE $3 WHEN 'month' THEN interval '1 month' ELSE interval '1 year' END,
       cancel_at_period_end=false,stripe_subscription_id=NULL,updated_at=now()
       WHERE subscriptions.current_period_end <= now() OR subscriptions.provider='stripe_promptpay'`,
      [order.user_id, pending.plan_id, pending.billing_interval],
    );
    await tx.query(
      "INSERT INTO payments (user_id,plan_id,amount_thb,provider,status) VALUES ($1,$2,$3,'stripe_promptpay','paid')",
      [order.user_id, pending.plan_id, pending.amount_satang / 100],
    );
    if (!granted.rowCount) {
      await tx.query(
        "UPDATE private.stripe_promptpay_orders SET status='conflict' WHERE checkout_session_id=$1",
        [session.id],
      );
      console.error("Paid PromptPay order requires reconciliation with existing membership", session.id);
      return;
    }
    await tx.query(
      "UPDATE private.stripe_promptpay_orders SET status='paid',fulfilled_at=now() WHERE checkout_session_id=$1",
      [session.id],
    );
  });
}
