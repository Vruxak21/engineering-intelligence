import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createApp } from "../apps/api/src/app.ts";
import type {
  SourceApiStore,
  SourceRouteOptions,
} from "../apps/api/src/source-routes.ts";
import { handleUploadProxy } from "../apps/web/lib/upload-proxy.ts";
import { sessionHeaders, testAuth } from "./helpers/test-auth.ts";

/**
 * Review UI-1, end to end without a browser: the real upload proxy in front of the real API
 * route over loopback HTTP. The API refuses before it reads the body, answers, reads a
 * bounded part of the rest and closes, while the proxy is still sending.
 */
const MiB = 1024 * 1024;
const root = mkdtempSync(join(tmpdir(), "ing003-chain-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let app: ReturnType<typeof createApp> | undefined;
afterEach(async () => {
  app?.server.closeAllConnections();
  await app?.close();
  app = undefined;
});

async function start(store: Partial<SourceApiStore>) {
  app = createApp({
    auth: testAuth(),
    sources: {
      sources: {
        storageUsage: async () => 0,
        beginUpload: async () => ({ ok: true, id: randomUUID() }),
        finishUpload: async () => "received",
        touchUpload: async () => true,
        abortUpload: async () => undefined,
        abandonSource: async () => "not_found",
        ...store,
      } as unknown as SourceApiStore,
      repositories: {} as SourceRouteOptions["repositories"],
      jobs: {
        sendImport: async () => undefined,
        sendInspect: async () => undefined,
      },
      storage: {
        root,
        ensureDirectory: async (relative) => {
          await mkdir(join(root, relative), { recursive: true });
          return join(root, relative);
        },
      },
      limits: {
        maxUploadBytes: 1024 * MiB,
        maxStorageBytes: 1024 * MiB,
        minFreeBytes: 0,
        uploadTtlMs: 60_000,
        uploadIdleMs: 60_000,
        uploadTotalMs: 600_000,
        maxAttempts: 3,
      },
      freeBytes: async () => 100 * 1024 * MiB,
    },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  return { API_PORT: String((app.server.address() as AddressInfo).port) };
}

function browserUpload(
  mib: number,
  firstBytes: number[],
  name = "project.zip",
) {
  const session = sessionHeaders() as Record<string, string>;
  let sent = 0;
  return new Request(
    `http://127.0.0.1:3000/api/projects/${randomUUID()}/uploads`,
    {
      method: "POST",
      headers: {
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:3000",
        "content-type": "application/zip",
        "content-length": String(mib * MiB),
        "x-revfolio-filename": name,
        cookie: `revfolio_session=${session["x-revfolio-session"]}`,
        "x-revfolio-binding": session["x-revfolio-binding"]!,
      },
      body: new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= mib) return controller.close();
          const chunk = new Uint8Array(MiB);
          if (sent === 0) chunk.set(firstBytes);
          sent += 1;
          controller.enqueue(chunk);
        },
      }),
      duplex: "half",
    } as RequestInit,
  );
}

const ZIP_START = [0x50, 0x4b, 0x03, 0x04];

describe("early API refusals through the upload proxy (review UI-1)", () => {
  it.each([
    [
      "a full quota",
      { storageUsage: async () => 1024 * MiB },
      ZIP_START,
      507,
      "storage_quota",
    ],
    [
      "another upload in progress",
      { beginUpload: async () => ({ ok: false, reason: "busy" }) as const },
      ZIP_START,
      409,
      "upload_busy",
    ],
    [
      "a missing project",
      {
        beginUpload: async () =>
          ({ ok: false, reason: "project_not_found" }) as const,
      },
      ZIP_START,
      404,
      "not_found",
    ],
    ["content that is not a ZIP", {}, [1, 2, 3, 4], 415, "archive_invalid"],
  ])(
    "%s keeps its status and code for every size",
    async (_label, store, firstBytes, status, code) => {
      const env = await start(store);
      for (const mib of [1, 32, 256, 32, 256]) {
        const response = await handleUploadProxy(
          browserUpload(mib, firstBytes),
          randomUUID(),
          { env },
        );
        expect([mib, response.status]).toEqual([mib, status]);
        expect(await response.json()).toMatchObject({ error: { code } });
      }
      expect(
        readdirSync(join(root), { recursive: true }).filter((name) =>
          String(name).includes(".zip"),
        ),
      ).toEqual([]);
    },
    60_000,
  );

  it("a complete upload still succeeds", async () => {
    const env = await start({});
    const response = await handleUploadProxy(
      browserUpload(64, ZIP_START),
      randomUUID(),
      { env },
    );
    expect(response.status).toBe(201);
  });
});
