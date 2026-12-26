import { proxySnapshotFileRoute } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = proxySnapshotFileRoute("/content", ["from", "to"]);
