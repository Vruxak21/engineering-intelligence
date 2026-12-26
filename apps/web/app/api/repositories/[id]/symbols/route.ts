import { proxyIdRoute } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = proxyIdRoute(
  "GET",
  (id) => `/repositories/${id}/symbols`,
  ["q", "kind", "language", "cursor", "limit"],
  // A cursor holds the name it stopped at.
  2_000,
);
