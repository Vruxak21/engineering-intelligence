import { guardRequest, uuidParam } from "@/lib/backend-proxy";
import { handleUploadProxy } from "@/lib/upload-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** ING-003: streams a ZIP upload to the API (never buffered here). */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const guard = guardRequest(request, { mutation: true, jsonBody: false });
  if (!guard.ok) return guard.response;
  const id = await uuidParam(context.params);
  if (!id.ok) return id.response;
  return handleUploadProxy(request, id.id);
}
