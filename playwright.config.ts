import { defineConfig, devices } from "@playwright/test";

/** A developer's API_ORIGIN would take precedence over the fixture API_PORT. */
function withoutApiOrigin(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.API_ORIGIN;
  return env;
}

const e2ePort = process.env.E2E_WEB_PORT ?? "3100";
const apiPort = process.env.E2E_API_PORT ?? "3999";
const baseURL = `http://127.0.0.1:${e2ePort}`;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], channel: "chromium" },
    },
  ],
  webServer: {
    command:
      "pnpm --filter @local/web run build && pnpm --filter @local/web run start",
    url: `${baseURL}/`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...withoutApiOrigin(),
      WEB_PORT: e2ePort,
      API_PORT: apiPort,
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
