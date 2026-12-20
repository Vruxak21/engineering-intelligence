import { handleProxyRequest } from "@/lib/backend-proxy";
import { signOut, unlock } from "@/lib/session-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: Request) {
  return handleProxyRequest(request, { method: "GET", path: "/session" });
}

export function POST(request: Request) {
  return unlock(request);
}

export function DELETE(request: Request) {
  return signOut(request, "/session");
}
