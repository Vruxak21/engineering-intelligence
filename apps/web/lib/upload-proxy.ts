import "server-only";
import { NextResponse } from "next/server";
import {
  CREDENTIAL_IN_TEXT_FIELD_CODE,
  CREDENTIAL_IN_TEXT_FIELD_MESSAGE,
  looksLikeGitHubCredential,
} from "./credential-pattern";
import { readBoundedText, resolveApiOrigin, type ApiEnv } from "./api-client";
import {
  BINDING_HEADER,
  bindingFromRequest,
  guardRequest,
  MAX_PROXY_RESPONSE_BYTES,
  proxyError,
  sessionsFromRequest,
} from "./backend-proxy";
import { uploadDeadlines } from "./upload-deadline";
import { sendUpload, type UploadTransport } from "./upload-transport";

/**
 * ING-003 (Q11): the one proxy route that streams a request body instead of buffering a
 * small JSON document. The same boundary policy applies (loopback host, same-origin
 * mutation, session forwarding); the body is passed through unread to the API, which
 * enforces the size, quota and format limits.
 */

/** Generous transport bounds; the API enforces the configured limits. */
export const MAX_UPLOAD_TRANSPORT_BYTES = 8 * 1024 ** 3;
const ZIP_TYPES = new Set(["application/zip", "application/x-zip-compressed"]);
const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

function decodedName(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name; // The API refuses a malformed name.
  }
}

export async function handleUploadProxy(
  request: Request,
  projectId: string,
  options: { env?: ApiEnv; transport?: UploadTransport } = {},
): Promise<Response> {
  const guard = guardRequest(request, { mutation: true, jsonBody: false });
  if (!guard.ok) return guard.response;
  const type = request.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (!type || !ZIP_TYPES.has(type))
    return proxyError(
      415,
      "unsupported_media_type",
      "Uploads must be ZIP archives.",
    );
  if (new URL(request.url).search)
    return proxyError(
      400,
      "invalid_request",
      "This request does not accept query parameters.",
    );
  const length = request.headers.get("content-length");
  // A declared length lets the API refuse an oversized upload before reading it.
  const bytes =
    length !== null && /^\d{1,16}$/.test(length) ? Number(length) : NaN;
  if (!Number.isSafeInteger(bytes) || bytes <= 0)
    return proxyError(
      411,
      "length_required",
      "The upload size must be declared.",
    );
  if (bytes > MAX_UPLOAD_TRANSPORT_BYTES)
    return proxyError(413, "payload_too_large", "The archive is too large.");
  const name = request.headers.get("x-revfolio-filename");
  if (!name || name.length > 1024 || !/^[A-Za-z0-9%._~!*'()-]+$/.test(name))
    return proxyError(400, "invalid_request", "The file name is not valid.");
  // Review API-1: refused here as well, so the value goes no further. The API decides.
  if (looksLikeGitHubCredential(decodedName(name)))
    return proxyError(
      400,
      CREDENTIAL_IN_TEXT_FIELD_CODE,
      CREDENTIAL_IN_TEXT_FIELD_MESSAGE,
    );
  if (!request.body)
    return proxyError(400, "invalid_request", "The upload is empty.");

  let origin: string;
  try {
    origin = resolveApiOrigin(options.env);
  } catch {
    return proxyError(
      503,
      "backend_misconfigured",
      "The local API target is not configured correctly.",
    );
  }
  const deadline = AbortSignal.timeout(uploadDeadlines().proxyMs);
  const signal = AbortSignal.any([request.signal, deadline]);
  const sessions = sessionsFromRequest(request);
  const binding = bindingFromRequest(request);
  let response: Response;
  try {
    // Streams the body to the API instead of buffering it, and returns the API's answer
    // even when it comes before the body was sent in full (review UI-1).
    response = await (options.transport ?? sendUpload)(
      `${origin}/projects/${projectId}/uploads`,
      {
        headers: {
          accept: "application/json",
          "content-type": "application/zip",
          "content-length": String(bytes),
          "x-revfolio-filename": name,
          ...(sessions.length && binding
            ? {
                "x-revfolio-session": sessions.join(","),
                [BINDING_HEADER]: binding,
              }
            : {}),
        },
        body: request.body,
        signal,
      },
    );
  } catch {
    if (request.signal.aborted)
      return new Response(null, { status: 499, headers: NO_STORE });
    if (deadline.aborted)
      return proxyError(
        408,
        "upload_timeout",
        "The upload took too long and was stopped.",
      );
    return proxyError(
      502,
      "backend_unavailable",
      "The local API is not reachable.",
    );
  }
  if (!response.body)
    return proxyError(
      502,
      "backend_invalid_response",
      "The local API returned an invalid response.",
    );
  let text: string | null;
  try {
    text = await readBoundedText(
      response.body,
      response.headers.get("content-length"),
      MAX_PROXY_RESPONSE_BYTES,
      signal,
    );
  } catch {
    text = null;
  }
  try {
    const data: unknown = JSON.parse(text ?? "");
    const status =
      response.status >= 200 && response.status < 600 ? response.status : 502;
    return NextResponse.json(data, { status, headers: NO_STORE });
  } catch {
    return proxyError(
      502,
      "backend_invalid_response",
      "The local API returned an invalid response.",
    );
  }
}
