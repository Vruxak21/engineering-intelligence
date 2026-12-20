import { proxyIdRoute } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = proxyIdRoute(
  "POST",
  (id) => `/projects/${id}/repositories/private`,
);
