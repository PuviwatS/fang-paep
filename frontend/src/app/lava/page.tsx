import type { Metadata } from "next";
import { LavaRoom } from "./LavaRoom";

export const metadata: Metadata = { title: "หนีลาวา — ฟังแป๊บ" };

export default function LavaPage() {
  return <LavaRoom />;
}
