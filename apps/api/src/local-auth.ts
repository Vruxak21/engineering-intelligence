import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { sendApiError } from "./request-security.ts";

/**
 * Minimal local authentication (ING-002, owner decision Q13 and the focused approval of
 * 19 December 2026: an access-key file plus sessions, covering the whole API except
 * liveness, readiness and the unlock route itself).
 *
 * Loopback binding alone does not stop another account on the same computer, so Fastify
 * itself requires a session. A session is obtained only by presenting the 256-bit access
 * key from an owner-only file (`EI_ACCESS_KEY_FILE`), which other accounts cannot read.
 *
 * Split session secret (review R-01, owner-approved design of 20 December 2026). Browsers
 * send cookies to every port of a host, so a cookie alone cannot prove which local web
 * origin it came from. A session secret therefore has two independent random halves:
 * - the cookie half, kept by Next.js in an HttpOnly cookie and forwarded as
 *   `x-revfolio-session`;
 * - the binding half, kept by Revfolio's own page in origin-scoped storage (scheme, host
 *   and port) and sent by its script as `x-revfolio-binding`.
 * Only the SHA-256 of both halves is stored. A process on another port that obtains the
 * cookie never has the binding half, so it cannot use the session through Next.js or
 * against Fastify directly.
 *
 * Fail-closed: when no verifier is configured, every protected route answers 401.
 */

export const SESSION_HEADER = "x-revfolio-session";
export const BINDING_HEADER = "x-revfolio-binding";
const HALF_PATTERN = /^[0-9a-f]{64}$/;
const ACCESS_KEY_PATTERN = /^[0-9a-f]{64}$/;
/** A cookie planted by another port may arrive next to ours; a few candidates are tried. */
export const MAX_SESSION_CANDIDATES = 4;
const FAILURE_DELAY_MS = 250;
/** After this many failures in a minute, wrong keys get 429 and a longer delay. */
const FAILURES_BEFORE_SLOWDOWN = 10;
const SLOW_FAILURE_DELAY_MS = 1000;

export type UnlockResult =
  /** `secret` is both halves: the cookie half (64 hex) then the binding half (64 hex). */
  | { ok: true; secret: string; expiresAt: string }
  | { ok: false; reason: "invalid" | "unavailable" };

export type LocalAuth = {
  verifySession(secret: string): Promise<boolean>;
  unlock(accessKey: string): Promise<UnlockResult>;
  endSession(secret: string): Promise<void>;
  endAllSessions(): Promise<number>;
};

/** A stable, non-reversible identifier of the access key (for binding sessions). */
export function accessKeyIdentifier(key: Buffer) {
  return createHmac("sha256", key)
    .update("revfolio-access-key-v1")
    .digest("hex")
    .slice(0, 32);
}

/**
 * Production implementation over the access-key file and the session store. The key file
 * is re-read (through the caller's checked loader) at most once per second, so replacing
 * the file takes effect at once and ends every existing session.
 */
export function createLocalAuth(input: {
  loadAccessKey: () => Promise<Buffer>;
  sessions: {
    createSession(accessKeyId: string): Promise<{
      secret: string;
      expiresAt: string;
    }>;
    verifySession(secret: string, accessKeyId: string): Promise<boolean>;
    deleteSession(secret: string): Promise<void>;
    deleteAllSessions(): Promise<number>;
  };
  now?: () => number;
}): LocalAuth {
  const now = input.now ?? Date.now;
  let cached: { key: Buffer; id: string; at: number } | undefined;

  async function currentKey(): Promise<{ key: Buffer; id: string } | null> {
    if (cached && now() - cached.at < 1000) return cached;
    try {
      const key = await input.loadAccessKey();
      cached = { key, id: accessKeyIdentifier(key), at: now() };
      return cached;
    } catch {
      cached = undefined;
      return null;
    }
  }

  return {
    async verifySession(secret) {
      const key = await currentKey();
      if (!key) return false;
      return input.sessions.verifySession(secret, key.id);
    },
    async unlock(accessKey) {
      const key = await currentKey();
      if (!key) return { ok: false, reason: "unavailable" };
      if (!ACCESS_KEY_PATTERN.test(accessKey))
        return { ok: false, reason: "invalid" };
      const presented = Buffer.from(accessKey, "hex");
      if (!timingSafeEqual(presented, key.key))
        return { ok: false, reason: "invalid" };
      const session = await input.sessions.createSession(key.id);
      return { ok: true, ...session };
    },
    endSession: (secret) => input.sessions.deleteSession(secret),
    endAllSessions: () => input.sessions.deleteAllSessions(),
  };
}

declare module "fastify" {
  interface FastifyContextConfig {
    /** Reachable without a session (liveness, readiness, unlock). */
    public?: boolean;
  }
}

/** Splits a stored-form secret (128 hex) into its cookie and binding halves. */
export function splitSessionSecret(secret: string) {
  return { session: secret.slice(0, 64), binding: secret.slice(64) };
}

/**
 * Every well-formed secret the request could mean: each cookie-half candidate (Next.js
 * forwards every same-name cookie, comma-separated, so a tossed cookie cannot hide ours)
 * joined with the single binding half. Empty when either part is missing or malformed.
 */
function candidatesFrom(request: FastifyRequest): string[] {
  const sessions = request.headers[SESSION_HEADER];
  const binding = request.headers[BINDING_HEADER];
  if (typeof sessions !== "string" || typeof binding !== "string") return [];
  if (!HALF_PATTERN.test(binding)) return [];
  const halves = sessions.split(",").map((value) => value.trim());
  if (halves.length > MAX_SESSION_CANDIDATES) return [];
  return [...new Set(halves.filter((half) => HALF_PATTERN.test(half)))].map(
    (half) => `${half}${binding}`,
  );
}

/** The first candidate that names a live session, or null. */
async function verifiedSecret(
  auth: LocalAuth | undefined,
  request: FastifyRequest,
): Promise<string | null> {
  if (!auth) return null;
  for (const candidate of candidatesFrom(request))
    if (await auth.verifySession(candidate)) return candidate;
  return null;
}

declare module "fastify" {
  interface FastifyRequest {
    /** The verified session secret (both halves), set by the authentication hook. */
    revfolioSession?: string;
  }
}

/** Registers the session check and the session routes. */
export function registerLocalAuth(
  app: FastifyInstance,
  auth: LocalAuth | undefined,
  options: { now?: () => number } = {},
) {
  const now = options.now ?? Date.now;
  // Failure times in the last minute, bounded so a burst cannot grow it without limit.
  let failures: number[] = [];

  app.addHook(
    "onRequest",
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (request.routeOptions.config?.public === true) return;
      const secret = await verifiedSecret(auth, request);
      if (!secret)
        return sendApiError(
          reply,
          401,
          "authentication_required",
          "Unlock Revfolio to continue.",
        );
      request.revfolioSession = secret;
    },
  );

  app.get("/session", { config: { public: true } }, async (request) => ({
    authenticated: (await verifiedSecret(auth, request)) !== null,
  }));

  app.post<{ Body: { accessKey: string } }>(
    "/session",
    {
      config: { public: true },
      bodyLimit: 1024,
      schema: {
        body: {
          type: "object",
          required: ["accessKey"],
          additionalProperties: false,
          properties: { accessKey: { type: "string", maxLength: 200 } },
        },
      },
    },
    async (request, reply) => {
      // Review R-07 and R-08: the correct key is always accepted, so failed attempts by
      // another local process can never lock the owner out. A failure is counted and its
      // response chosen in one synchronous step (no check-then-act gap between concurrent
      // attempts), and the limit only slows down and refuses wrong keys. The access key
      // is 256 random bits, so this limit is a courtesy, not the protection.
      if (!auth)
        return sendApiError(
          reply,
          503,
          "access_key_unavailable",
          "The access key file is missing or insecure. See SETUP.md (local access).",
        );
      const result = await auth.unlock(request.body.accessKey.trim());
      if (!result.ok) {
        if (result.reason === "unavailable")
          return sendApiError(
            reply,
            503,
            "access_key_unavailable",
            "The access key file is missing or insecure. See SETUP.md (local access).",
          );
        const current = now();
        failures = failures.filter((at) => current - at < 60_000);
        if (failures.length < FAILURES_BEFORE_SLOWDOWN * 10)
          failures.push(current);
        const slowed = failures.length > FAILURES_BEFORE_SLOWDOWN;
        await new Promise((resolve) =>
          setTimeout(
            resolve,
            slowed ? SLOW_FAILURE_DELAY_MS : FAILURE_DELAY_MS,
          ),
        );
        return slowed
          ? sendApiError(
              reply,
              429,
              "unlock_rate_limited",
              "That access key is not correct, and there have been many failed attempts. Wait a minute and try again.",
            )
          : sendApiError(
              reply,
              401,
              "access_key_invalid",
              "That access key is not correct.",
            );
      }
      // Next.js keeps the cookie half in an HttpOnly cookie and hands the binding half to
      // the page, which keeps it in origin-scoped storage (R-01).
      const { session, binding } = splitSessionSecret(result.secret);
      return reply
        .code(201)
        .send({ session, binding, expiresAt: result.expiresAt });
    },
  );

  app.delete("/session", async (request, reply) => {
    const secret = request.revfolioSession;
    if (auth && secret) await auth.endSession(secret);
    return reply.code(204).send();
  });

  app.delete("/sessions", async (_request, reply) => {
    const ended = auth ? await auth.endAllSessions() : 0;
    return reply.code(200).send({ ended });
  });
}
