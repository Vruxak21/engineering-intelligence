import type { createApp } from "../../apps/api/src/app.ts";
import {
  BINDING_HEADER,
  SESSION_HEADER,
  type LocalAuth,
} from "../../apps/api/src/local-auth.ts";

/**
 * A fixed session accepted by {@link testAuth}. Test-only, never a real key. Since review
 * R-01 a session has two halves: the cookie half and the origin-bound binding half; the
 * stored form is both, concatenated.
 */
export const TEST_SESSION_COOKIE = "a".repeat(64);
export const TEST_SESSION_BINDING = "e".repeat(64);
export const TEST_SESSION = `${TEST_SESSION_COOKIE}${TEST_SESSION_BINDING}`;
export const TEST_ACCESS_KEY = "b".repeat(64);

/** The two request headers that carry a stored-form session secret to Fastify. */
export function sessionHeaders(secret: string = TEST_SESSION) {
  return {
    [SESSION_HEADER]: secret.slice(0, 64),
    [BINDING_HEADER]: secret.slice(64),
  };
}

/** An in-memory LocalAuth for API tests: one access key, sessions held in a Set. */
export function testAuth(): LocalAuth & { sessions: Set<string> } {
  const sessions = new Set([TEST_SESSION]);
  let counter = 0;
  return {
    sessions,
    async verifySession(secret) {
      return sessions.has(secret);
    },
    async unlock(accessKey) {
      if (accessKey !== TEST_ACCESS_KEY)
        return { ok: false, reason: "invalid" };
      const session = (++counter).toString(16).padStart(128, "c");
      sessions.add(session);
      return {
        ok: true,
        secret: session,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      };
    },
    async endSession(secret) {
      sessions.delete(secret);
    },
    async endAllSessions() {
      const ended = sessions.size;
      sessions.clear();
      return ended;
    },
  };
}

/**
 * Makes every `app.inject({...})` call carry the test session unless the call sets the
 * session header itself, so ING-001 tests keep exercising their routes behind ING-002's
 * authentication.
 */
type App = ReturnType<typeof createApp>;
type InjectOptions = { headers?: Record<string, string> } & Record<
  string,
  unknown
>;

export function withSession(app: App): App {
  const inject = app.inject.bind(app) as unknown as (
    options: InjectOptions,
  ) => unknown;
  (app as { inject: unknown }).inject = (options: InjectOptions) =>
    inject({
      ...options,
      headers: { ...sessionHeaders(), ...(options.headers ?? {}) },
    });
  return app;
}
