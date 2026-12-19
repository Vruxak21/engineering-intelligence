import { handleProxyRequest } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: Request) {
  return handleProxyRequest(request, { method: "GET", path: "/projects" });
}

export function POST(request: Request) {
  return handleProxyRequest(request, { method: "POST", path: "/projects" });
}
