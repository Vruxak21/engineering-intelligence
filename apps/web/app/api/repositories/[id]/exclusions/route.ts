import { proxyIdRoute } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const PUT = proxyIdRoute(
  "PUT",
  (id) => `/repositories/${id}/exclusions`,
);
