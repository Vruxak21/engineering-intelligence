import type { Metadata } from "next";
import { Suspense } from "react";
import { UnlockView } from "@/components/auth/unlock-view";

export const metadata: Metadata = {
  title: "Unlock",
  description: "Enter this instance's access key to open Revfolio.",
};

export default function UnlockPage() {
  return (
    <Suspense>
      <UnlockView />
    </Suspense>
  );
}
