import { NextResponse } from "next/server";
import { fetchBackendStatus } from "../../../../lib/api-client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  let snapshot;
  try {
    snapshot = await fetchBackendStatus({ signal: request.signal });
  } catch (error) {
    // The browser cancelled or replaced this request; nobody is waiting for a result.
    if (request.signal.aborted)
      return new Response(null, {
        status: 499,
        headers: { "cache-control": "no-store, max-age=0" },
      });
    throw error;
  }

  const statusCode = snapshot.apiProcess === "available" ? 200 : 503;

  return NextResponse.json(snapshot, {
    status: statusCode,
    headers: {
      "cache-control": "no-store, max-age=0",
    },
  });
}
