import Fastify from "fastify";

export function createApp() {
  const app = Fastify();
  app.addSchema({
    $id: "liveness",
    type: "object",
    required: ["status"],
    additionalProperties: false,
    properties: { status: { type: "string", enum: ["ok"] } },
  });
  app.get(
    "/health",
    { schema: { response: { 200: { $ref: "liveness#" } } } },
    async () => ({ status: "ok" }),
  );
  return app;
}
