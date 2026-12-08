import { expect, it } from "vitest";
import { createApp } from "../apps/api/src/app.ts";

it("returns only the schema-defined liveness response", async () => {
  const app = createApp();
  try {
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(response.json()).toStrictEqual({ status: "ok" });
  } finally {
    await app.close();
  }
});

it("defines a closed response schema for liveness", async () => {
  const app = createApp();
  try {
    expect(app.getSchema("liveness")).toMatchObject({
      type: "object",
      required: ["status"],
      additionalProperties: false,
      properties: { status: { type: "string", enum: ["ok"] } },
    });
  } finally {
    await app.close();
  }
});
