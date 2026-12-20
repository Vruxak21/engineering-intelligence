import { signOut } from "@/lib/session-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** "Sign out everywhere": ends every session, including this one. */
export function DELETE(request: Request) {
  return signOut(request, "/sessions");
}
