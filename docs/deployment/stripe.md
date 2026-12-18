# Stripe billing

Start in a Stripe sandbox. Create two recurring Prices in THB for Plus: 49 per month and 399 per year. Use an interval count of one. The server checks each Price against the displayed plan before opening Checkout.

1. Configure the [Stripe customer portal](https://docs.stripe.com/customer-management/integrate-customer-portal) for the same environment. Enable payment method updates, invoice history and cancellation at the end of the billing period. Leave plan and quantity changes disabled.
2. Apply `stripe_billing_3.sql` with the normal backend migration command. On Railway, configure only the backend service with `STRIPE_SECRET_KEY`, `STRIPE_MONTHLY_PRICE_ID`, `STRIPE_YEARLY_PRICE_ID`, and `STRIPE_WEBHOOK_SECRET`. Use the values from the same Stripe environment and keep the keys out of Git.
3. Create a snapshot webhook in Stripe Workbench targeting `/api/stripe/webhook` on the public frontend origin. Use API version `2026-11-18.endive` (the backend SDK version) and select `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated`, and `customer.subscription.deleted`. Use its signing secret for `STRIPE_WEBHOOK_SECRET`.
4. For local tests, use the [Stripe CLI](https://docs.stripe.com/stripe-cli/use-cli) with `stripe listen --forward-to localhost:4000/api/stripe/webhook` and use the signing secret it prints. Use the sandbox Prices and a test card. Check that completing, renewing and canceling a subscription updates the user's Plus status, and that replaying a webhook does not extend a period.

Checkout only opens after all four variables are configured. The return page waits for confirmation from Stripe. An unpaid renewal cannot extend access beyond the last paid period. Existing mock subscriptions retain their dates. Use a separate staging database for sandbox checkout before enabling live Stripe credentials in production.
