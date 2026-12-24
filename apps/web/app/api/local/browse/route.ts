import { handleProxyRequest } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** ING-003: folder names under a configured root (the path is validated by the API). */
export function GET(request: Request) {
  return handleProxyRequest(request, {
    method: "GET",
    path: "/local/browse",
    allowedQuery: ["path"],
    maxQueryValueLength: 4096,
  });
}
