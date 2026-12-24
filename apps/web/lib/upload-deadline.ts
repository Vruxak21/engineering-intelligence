/**
 * Review API-2: one deadline for an upload, applied at every hop. The API enforces
 * IMPORT_UPLOAD_TOTAL_TIMEOUT_MS and explains itself (408); each hop in front of it waits a
 * little longer, so the API's answer is the one the browser gets:
 *
 *   API total  <  proxy (+1 min)  <  Next.js request timeout (+2 min)  <  browser
 *
 * The default and the bounds mirror packages/config; a test keeps them in agreement.
 */
export const DEFAULT_UPLOAD_TOTAL_MS = 30 * 60_000;
export const MIN_UPLOAD_TOTAL_MS = 60_000;
export const MAX_UPLOAD_TOTAL_MS = 6 * 3_600_000;
const HOP_MARGIN_MS = 60_000;

/** The browser does not know the configured total, so it outwaits the largest one. */
export const BROWSER_UPLOAD_TIMEOUT_MS =
  MAX_UPLOAD_TOTAL_MS + 3 * HOP_MARGIN_MS;

export function uploadDeadlines(
  env: Record<string, string | undefined> = process.env,
) {
  const configured = Number(env.IMPORT_UPLOAD_TOTAL_TIMEOUT_MS || NaN);
  // An invalid value stops the API at start-up; here it only falls back to the default.
  const totalMs =
    Number.isInteger(configured) &&
    configured >= MIN_UPLOAD_TOTAL_MS &&
    configured <= MAX_UPLOAD_TOTAL_MS
      ? configured
      : DEFAULT_UPLOAD_TOTAL_MS;
  return {
    totalMs,
    proxyMs: totalMs + HOP_MARGIN_MS,
    serverMs: totalMs + 2 * HOP_MARGIN_MS,
  };
}
