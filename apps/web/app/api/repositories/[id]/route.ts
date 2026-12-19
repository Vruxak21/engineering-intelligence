import { proxyIdRoute } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = proxyIdRoute("GET", (id) => `/repositories/${id}`);
export const DELETE = proxyIdRoute("DELETE", (id) => `/repositories/${id}`);
