import type { Metadata } from "next";
import { Suspense } from "react";
import { RequireLogin } from "@/components/auth/RequireLogin";
import { Checkout } from "./Checkout";

export const metadata: Metadata = { title: "ชำระเงิน — ฟังแป๊บ" };

export default function CheckoutPage() {
  return (
    <Suspense>
      <RequireLogin>
        <Checkout />
      </RequireLogin>
    </Suspense>
  );
}
