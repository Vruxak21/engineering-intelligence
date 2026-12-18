import type { Metadata } from "next";
import { SettingsView } from "@/components/system/settings-view";

export const metadata: Metadata = {
  title: "Settings",
  description:
    "Appearance preferences and local-first instance posture for Revfolio.",
};

export default function SettingsPage() {
  return <SettingsView />;
}
