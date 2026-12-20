import { proxyIdRoute } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = proxyIdRoute(
  "GET",
  (id) => `/github/connections/${id}/repositories`,
  ["page", "visibility", "projectId"],
);
