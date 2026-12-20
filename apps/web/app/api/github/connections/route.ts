import { handleProxyRequest } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: Request) {
  return handleProxyRequest(request, {
    method: "GET",
    path: "/github/connections",
  });
}

export function POST(request: Request) {
  return handleProxyRequest(request, {
    method: "POST",
    path: "/github/connections",
  });
}
