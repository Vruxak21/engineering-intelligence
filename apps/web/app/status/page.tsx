import type { Metadata } from "next";
import { StatusDashboard } from "@/components/system/status-dashboard";

export const metadata: Metadata = {
  title: "System status",
  description:
    "Live readiness checks for local API, PostgreSQL, pgvector, queue, worker, storage and optional AI.",
};

export default function StatusPage() {
  return <StatusDashboard />;
}
