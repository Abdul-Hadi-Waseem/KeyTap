import { Elysia } from "elysia";
import { GatewayError } from "../lib/errors";
import { providerStatuses } from "../providers/registry";
import { providerJson } from "./providers";

/** What a project needs to connect: base URL, key, and models from usable providers. */
export async function localInfo(port: number, apiKey: string) {
  const statuses = await providerStatuses();
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey,
    providers: statuses.map((s) => ({ ...providerJson(s.provider, s.health, s.models), usable: s.usable })),
    models: statuses.filter((s) => s.usable).flatMap((s) => s.models.map((m) => m.id)),
  };
}

export const dashboardRoutes = (apiKey: string) =>
  new Elysia().get(
    "/dashboard.json",
    ({ request, server }) => {
      // The payload holds the key: same-origin only. The Host check blocks DNS rebinding,
      // Sec-Fetch-Site blocks cross-site browser requests. No CORS headers are ever sent.
      const port = server?.port ?? 0;
      const host = request.headers.get("host");
      const site = request.headers.get("sec-fetch-site");
      const hostOk = host === `127.0.0.1:${port}` || host === `localhost:${port}`;
      if (!hostOk || (site && site !== "same-origin" && site !== "none")) {
        throw new GatewayError(403, "forbidden", "Forbidden");
      }
      return localInfo(port, apiKey);
    },
    { detail: { hide: true } }
  );
