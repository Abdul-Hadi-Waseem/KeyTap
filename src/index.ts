import { Elysia } from "elysia";
import { openapi } from "@elysia/openapi";
import { node } from "@elysia/node";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { config } from "./config";
import { loadOrCreateKey } from "./lib/api-key";
import { GatewayError, toOpenAIError } from "./lib/errors";
import { chatRoutes } from "./routes/chat";
import { dashboardRoutes, localInfo } from "./routes/dashboard";
import { imageRoutes } from "./routes/images";
import { modelsRoutes } from "./routes/models";
import { providersRoutes } from "./routes/providers";
import { HealthResponseSchema } from "./openapi-schemas";
import { stat, readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { isWithinDirectory } from "./lib/path-safety";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
};

const apiKey = await loadOrCreateKey();

// Runs on Bun natively, and on Node (npx, pnpm dlx, yarn dlx) through the node adapter.
const app = new Elysia(typeof Bun === "undefined" ? { adapter: node() } : {})
  .use(
    openapi({
      documentation: {
        info: {
          title: "KeyTap",
          version: "0.1.0",
          description: "OpenAI-compatible gateway for local and hosted AI providers.",
        },
      },
      exclude: {
        paths: ["/*", "/generated/*", "/v1/models/*"],
      },
      scalar: { version: "1.89.0" },
    })
  )
  .onError(({ error, set }) => {
    const { status, body } = toOpenAIError(error);
    set.status = status;
    return body;
  })
  // Any web page can call localhost, so /v1/* needs the local key.
  // Check the raw URL: with a short Host, URL parsing and Elysia's router can disagree on the path.
  .onRequest(({ request }) => {
    if (!request.url.includes("/v1/")) return;
    if (request.headers.get("authorization") !== `Bearer ${apiKey}`) {
      throw new GatewayError(401, "invalid_api_key", "Missing or wrong API key. Send 'Authorization: Bearer <key>' (shown at startup).");
    }
  })
  .get(
    "/",
    async ({ request, set }) => {
      set.headers["X-Frame-Options"] = "DENY";
      const accept = request.headers.get("accept") ?? "";
      if (accept.includes("text/html")) {
        const indexPath = fileURLToPath(new URL("../public/index.html", import.meta.url));
        const info = await stat(indexPath).catch(() => null);
        if (info?.isFile()) {
          set.headers["Content-Type"] = "text/html; charset=utf-8";
          return new Response(await readFile(indexPath));
        }
      }
      return {
        name: "keytap",
        version: "0.1.0",
        docs: "/openapi",
        routes: ["/openapi", "/v1/models", "/v1/models/:id", "/v1/providers", "/v1/providers/:id", "/v1/providers/:id/models", "/v1/chat/completions", "/v1/images/generations"],
      };
    },
    {
      detail: {
        summary: "Service info",
        description: "Returns the landing page for browsers, or gateway metadata JSON for API clients.",
        tags: ["system"],
      },
    }
  )
  .get(
    "/healthz",
    () => ({ ok: true }),
    {
      response: {
        200: HealthResponseSchema,
      },
      detail: {
        summary: "Health check",
        description: "Returns ok=true when the gateway process is alive.",
        tags: ["system"],
      },
    }
  )
  // Static serve for generated/ — image gen URL responses
  .get("/generated/*", async ({ params, set }) => {
    const rel = (params as { "*": string })["*"];
    const root = resolve(process.cwd(), "generated");
    const safe = resolve(root, rel);
    if (!isWithinDirectory(root, safe)) {
      set.status = 403;
      return "forbidden";
    }
    const info = await stat(safe).catch(() => null);
    if (!info?.isFile()) {
      set.status = 404;
      return "not found";
    }
    const ext = extname(safe).toLowerCase();
    set.headers["Content-Type"] = MIME[ext] ?? "application/octet-stream";
    return new Response(await readFile(safe));
  })
  .use(modelsRoutes)
  .use(providersRoutes)
  .use(chatRoutes)
  .use(imageRoutes)
  .use(dashboardRoutes(apiKey))
  .all(
    "*",
    ({ set }) => {
      set.status = 404;
      return { error: { message: "Not found", type: "not_found", code: "not_found" } };
    },
    {
      detail: {
        hide: true,
      },
    }
  );

const isFree = (port: number) =>
  new Promise<boolean>((done) => {
    const probe = createServer()
      .once("error", () => done(false))
      .once("listening", () => probe.close(() => done(true)))
      .listen(port, "127.0.0.1");
  });

// An explicit PORT must be free; the default walks up to the next free port.
async function listen(): Promise<number> {
  const tries = process.env.PORT ? 1 : 10;
  for (let port = config.port; port < config.port + tries; port++) {
    if (await isFree(port)) {
      app.listen({ port, hostname: "127.0.0.1" });
      return port;
    }
    console.warn(`[keytap] port ${port} is busy`);
  }
  console.error(`[keytap] no free port. Start with PORT=<free port> keytap`);
  process.exit(1);
}

const port = await listen();
console.log(`keytap listening on http://127.0.0.1:${port}, checking providers...`);

const info = await localInfo(port, apiKey);
const status = (p: (typeof info.providers)[number]) =>
  !p.healthy ? "not available" : p.logged_in === true ? "logged in" : p.logged_in === false ? "NOT logged in" : p.version ? "installed, login unknown" : "ready";
const shown = info.models.slice(0, 6).join(", ") + (info.models.length > 6 ? ` (+${info.models.length - 6} more)` : "");
console.log(`
Providers: ${info.providers.map((p) => `${p.id} (${status(p)})`).join(", ")}
Base URL:  ${info.baseUrl}
API key:   ${info.apiKey}
Models:    ${shown || "none: install and log in to claude, codex or opencode, then restart"}
.env:
OPENAI_BASE_URL=${info.baseUrl}
OPENAI_API_KEY=${info.apiKey}
OPENAI_MODEL=${info.models[0] ?? ""}

Dashboard: http://127.0.0.1:${port}/
`);
