/** Runs once when the Next.js server starts (`next start` and `next dev`). */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { alignRequestTimeout } =
      await import("./lib/server-request-timeout");
    alignRequestTimeout();
  }
}
