import path from "node:path";
import Stripe from "stripe";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { migrate } from "../../scripts/migrate";
import { hasTestDatabase, resetTestDatabase, testDatabaseUrl, testPool } from "../test-db";
import { paidPeriod, verifyStripeEvent } from "./billing-state";

describe("Stripe subscription updates", () => {
  it("rejects modified webhook bodies", () => {
    const stripe = new Stripe("sk_test_example");
    const secret = "whsec_example";
    const payload = JSON.stringify({ id: "evt_test", type: "invoice.paid" });
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret });
    expect(verifyStripeEvent(stripe, Buffer.from(payload), signature, secret).id).toBe("evt_test");
    expect(() => verifyStripeEvent(stripe, Buffer.from(payload + " "), signature, secret)).toThrow();
  });

  it("requires a paid invoice for the current subscription period", () => {
    expect(paidPeriod("active", "paid", 100, 200, 100)).toEqual([100, 200]);
    expect(paidPeriod("active", "open", 100, 200, 100)).toBeNull();
    expect(paidPeriod("active", "paid", 100, 200, 0)).toBeNull();
    expect(paidPeriod("canceled", "paid", 100, 200, 100)).toBeNull();
  });
});

it.skipIf(!hasTestDatabase())(
  "applies signed payment updates once and revokes canceled subscriptions",
  async () => {
    const pool = testPool();
    const owner = "11111111-1111-4111-8111-111111111111";
    const secret = "whsec_billing_test_fixture";
    const start = Math.floor(Date.now() / 1000);
    const end = start + 3600;
    const invoice = {
      status: "open",
      lines: {
        data: [
          {
            parent: { subscription_item_details: { subscription_item: "si_test", proration: false } },
            period: { start, end },
          },
        ],
      },
    };
    const subscription = {
      customer: "cus_test",
      status: "active",
      cancel_at_period_end: false,
      latest_invoice: invoice,
      items: {
        data: [
          {
            id: "si_test",
            price: { id: "price_month" },
            quantity: 1,
            current_period_start: start,
            current_period_end: end,
          },
        ],
      },
    };
    const retrieve = vi.fn(async () => subscription);
    for (const [key, value] of Object.entries({
      DATABASE_URL: testDatabaseUrl(),
      FRONTEND_URL: "http://localhost:3000",
      JWT_SECRET: "stripe-access-fixture-12345678901234567",
      JWT_REFRESH_SECRET: "stripe-refresh-fixture-12345678901234567",
      STRIPE_SECRET_KEY: "sk_test_fixture",
      STRIPE_WEBHOOK_SECRET: secret,
      STRIPE_MONTHLY_PRICE_ID: "price_month",
      STRIPE_YEARLY_PRICE_ID: "price_year",
    }))
      vi.stubEnv(key, value);
    vi.doMock("stripe", () => ({
      default: class extends Stripe {
        constructor(key: string) {
          super(key);
          vi.spyOn(this.subscriptions, "retrieve").mockImplementation(retrieve as never);
        }
      },
    }));
    try {
      await resetTestDatabase(pool);
      await migrate(pool, path.resolve(__dirname, "../../migrations"));
      await pool.query(
        "INSERT INTO users(id,email,password_hash,email_verified) VALUES($1,'stripe@example.test','fixture',true)",
        [owner],
      );
      await pool.query("INSERT INTO profiles(id,display_name) VALUES($1,'Stripe fixture')", [owner]);
      await pool.query("INSERT INTO private.stripe_customers(user_id,customer_id) VALUES($1,'cus_test')", [
        owner,
      ]);
      const { createApp } = await import("../app");
      const app = createApp({ mailer: { send: async () => {} } });
      const stripe = new Stripe("sk_test_fixture");
      const payload = JSON.stringify({
        id: "evt_paid",
        type: "invoice.paid",
        livemode: false,
        data: {
          object: { customer: "cus_test", parent: { subscription_details: { subscription: "sub_test" } } },
        },
      });
      const signature = stripe.webhooks.generateTestHeaderString({ payload, secret });
      const deliver = (body: string) =>
        request(app).post("/api/stripe/webhook").type("json").set("Stripe-Signature", signature).send(body);
      const hasPlus = async () =>
        (await pool.query("SELECT private.is_plus($1) AS active", [owner])).rows[0].active;
      await deliver(payload + " ").expect(400);
      expect(retrieve).not.toHaveBeenCalled();
      await deliver(payload).expect(204);
      expect(await hasPlus()).toBe(false);
      invoice.status = "paid";
      await deliver(payload).expect(204);
      await deliver(payload).expect(204);
      expect(await hasPlus()).toBe(true);
      expect(
        (
          await pool.query(
            "SELECT stripe_subscription_id, extract(epoch FROM current_period_end)::int AS end FROM subscriptions",
          )
        ).rows,
      ).toEqual([{ stripe_subscription_id: "sub_test", end }]);
      subscription.status = "canceled";
      await deliver(payload).expect(204);
      expect(await hasPlus()).toBe(false);
    } finally {
      await (await import("../config/db")).db.end();
      await pool.end();
      vi.doUnmock("stripe");
      vi.unstubAllEnvs();
    }
  },
);
