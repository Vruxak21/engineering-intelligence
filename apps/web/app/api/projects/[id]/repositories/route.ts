import { proxyIdRoute } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = proxyIdRoute("GET", (id) => `/projects/${id}/repositories`);
export const POST = proxyIdRoute(
  "POST",
  (id) => `/projects/${id}/repositories`,
);
