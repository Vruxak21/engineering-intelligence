export type OllamaStatus = {
  available: boolean;
  version: string | null;
  chatModelAvailable: boolean | null;
  embeddingModelAvailable: boolean | null;
};

function validateLoopbackBaseUrl(baseUrl: string) {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("OLLAMA_BASE_URL must be a valid HTTP URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("OLLAMA_BASE_URL must use HTTP or HTTPS");
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (!["127.0.0.1", "localhost", "::1"].includes(hostname))
    throw new Error("OLLAMA_BASE_URL must remain on loopback");
  if (url.username || url.password || url.search || url.hash)
    throw new Error("OLLAMA_BASE_URL must not contain credentials or a query");
  url.pathname = "/";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/, "");
}

export function createOllamaAdapter(options: {
  baseUrl?: string;
  chatModel?: string;
  embeddingModel?: string;
  timeoutMs?: number;
}) {
  const baseUrl = validateLoopbackBaseUrl(
    options.baseUrl ?? "http://127.0.0.1:11434",
  );
  const chatModel = options.chatModel ?? "qwen2.5-coder:7b";
  const embeddingModel = options.embeddingModel ?? "nomic-embed-text:latest";
  const timeoutMs = options.timeoutMs ?? 3000;

  async function request(path: string) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${baseUrl}${path}`, {
        signal: controller.signal,
        redirect: "error",
        headers: { accept: "application/json" },
      });
      if (!response.ok)
        throw new Error("Ollama returned an unsuccessful response");
      const value = await response.json();
      if (!value || typeof value !== "object")
        throw new Error("Ollama returned an invalid response");
      return value as Record<string, unknown>;
    } finally {
      clearTimeout(timer);
    }
  }

  async function status(): Promise<OllamaStatus> {
    try {
      const [version, tags] = await Promise.all([
        request("/api/version"),
        request("/api/tags"),
      ]);
      const models = Array.isArray(tags.models) ? tags.models : [];
      const names = new Set(
        models
          .map((model) =>
            model && typeof model === "object" && "name" in model
              ? String(model.name)
              : "",
          )
          .filter(Boolean),
      );
      return {
        available: true,
        version: typeof version.version === "string" ? version.version : null,
        chatModelAvailable: names.has(chatModel),
        embeddingModelAvailable: names.has(embeddingModel),
      };
    } catch {
      return {
        available: false,
        version: null,
        chatModelAvailable: null,
        embeddingModelAvailable: null,
      };
    }
  }

  return { baseUrl, chatModel, embeddingModel, status };
}
