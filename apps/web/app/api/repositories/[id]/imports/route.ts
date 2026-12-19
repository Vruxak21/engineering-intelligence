import { proxyIdRoute } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = proxyIdRoute("GET", (id) => `/repositories/${id}/imports`);
export const POST = proxyIdRoute("POST", (id) => `/repositories/${id}/imports`);
