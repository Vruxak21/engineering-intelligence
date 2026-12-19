import { proxyIdRoute } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const DELETE = proxyIdRoute("DELETE", (id) => `/projects/${id}`);
