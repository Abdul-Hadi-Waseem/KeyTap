import { tmpdir } from "node:os";
import { config } from "../config";
import { ProviderError } from "../lib/errors";
import { flattenMessages } from "../lib/messages";
import { TTLCache, memoize } from "../lib/model-cache";
import { cliHealth, runWithStdin } from "../lib/cli-spawn";
import type { ChatChunk, ChatRequest, HealthStatus, ModelInfo, Provider } from "./types";
import { DEFAULT_CAPS } from "./types";

const FALLBACK_MODELS = [
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-opus-4-7",
  "claude-sonnet-4-6",
  "claude-haiku-4-5",
  "claude-sonnet-4-5",
];

// Prompts can carry untrusted text (e.g. job postings): no tools, MCP, hooks or CLAUDE.md.
const ISOLATION_ARGS = ["--safe-mode", "--strict-mcp-config", "--tools", ""];
const DEFAULT_SYSTEM_PROMPT = "You are a helpful assistant.";

const modelsCache = new TTLCache<ModelInfo[]>(5 * 60 * 1000);

export class ClaudeCodeProvider implements Provider {
  id = "claude-code";
  capabilities = {
    ...DEFAULT_CAPS,
    text: true,
    imageInput: true,
    tools: false,
    streaming: false,
    jsonMode: true,
    reasoningEffort: true,
  };

  healthCheck(): Promise<HealthStatus> {
    // `claude auth status` prints JSON with `loggedIn`; reads local auth, sends no prompt.
    return cliHealth(config.bin.claudeCode, ["auth", "status", "--json"], (out) => JSON.parse(out).loggedIn === true);
  }

  async listModels(): Promise<ModelInfo[]> {
    return memoize(modelsCache, "all", async () => {
      const ids = FALLBACK_MODELS;
      return ids.map((m) => this.toModelInfo(m));
    });
  }

  private toModelInfo(nativeId: string): ModelInfo {
    return {
      id: `${this.id}/${nativeId}`,
      nativeId,
      provider: this.id,
      capabilities: this.capabilities,
    };
  }

  async *chat(req: ChatRequest): AsyncIterable<ChatChunk> {
    const isSystem = (m: ChatRequest["messages"][number]) => m.role === "system" || m.role === "developer";
    const system = flattenMessages(req.messages.filter(isSystem)) || DEFAULT_SYSTEM_PROMPT;
    let prompt = flattenMessages(req.messages.filter((m) => !isSystem(m)));
    if (req.jsonMode) {
      prompt += "\n\nRespond with ONLY a single valid JSON object. No prose, no code fences, no explanation.";
    }

    const args = [
      "--print",
      "--output-format",
      "json",
      "--no-session-persistence",
      "--disable-slash-commands",
      ...ISOLATION_ARGS,
      "--system-prompt",
      system,
      "--model",
      req.model,
      ...(req.reasoningEffort ? ["--effort", req.reasoningEffort] : []),
      ...(req.jsonSchema ? ["--json-schema", JSON.stringify(req.jsonSchema)] : []),
    ];
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(req.reasoningEffort ? { CLAUDE_CODE_EFFORT_LEVEL: req.reasoningEffort } : {}),
    };

    if (config.log) {
      console.log(`[claude-code] -> model=${req.model} effort=${req.reasoningEffort ?? "default"} chars=${prompt.length}`);
    }
    const startedAt = Date.now();
    let stdout = "";
    let stderr = "";
    try {
      const result = await runWithStdin(config.bin.claudeCode, args, { stdin: prompt, env, cwd: tmpdir() });
      stdout = result.stdout;
      stderr = result.stderr;
    } catch (err) {
      throw new ProviderError(this.id, err instanceof Error ? err.message : String(err));
    }

    type ResultEvent = { type?: string; is_error?: boolean; result?: string; structured_output?: unknown; usage?: { input_tokens?: number; output_tokens?: number } };
    let parsed: ResultEvent;
    try {
      const raw = JSON.parse(stdout) as ResultEvent | ResultEvent[];
    const found = Array.isArray(raw)
        ? raw.filter((e: ResultEvent) => e.type === "result").pop()
        : raw;
      if (!found) {
        throw new ProviderError(this.id, `no result event in output: ${stdout.slice(0, 300)}`);
      }
      parsed = found;
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError(this.id, `non-JSON output: ${(err as Error).message}. Output: ${stdout.slice(0, 300)}`);
    }
    if (parsed.is_error || parsed.type !== "result") {
      throw new ProviderError(this.id, parsed.result || `error result. stderr: ${stderr.trim().slice(0, 300) || "(empty)"}`);
    }
    if (req.jsonSchema && parsed.structured_output === undefined) {
      throw new ProviderError(this.id, "no structured output for the requested JSON schema");
    }
    const text = req.jsonSchema ? JSON.stringify(parsed.structured_output) : (parsed.result ?? "").trim();
    if (!text) throw new ProviderError(this.id, "empty result");

    if (config.log) {
      console.log(`[claude-code] <- model=${req.model} ${Date.now() - startedAt}ms outChars=${text.length}`);
    }

    yield {
      delta: text,
      finishReason: "stop",
      usage: parsed.usage
        ? {
            prompt_tokens: parsed.usage.input_tokens,
            completion_tokens: parsed.usage.output_tokens,
            total_tokens: (parsed.usage.input_tokens ?? 0) + (parsed.usage.output_tokens ?? 0),
          }
        : undefined,
    };
  }
}
