import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const KEY_PATH = join(homedir(), ".config", "keytap", "key");

/** Read the local API key, creating it (mode 600) on first run. */
export async function loadOrCreateKey(path = KEY_PATH): Promise<string> {
  const existing = (await readFile(path, "utf8").catch(() => "")).trim();
  if (existing) return existing;
  const key = `sk-local-${randomBytes(24).toString("hex")}`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // Write then rename, so a crash never leaves a half-written key behind.
  await writeFile(`${path}.tmp`, `${key}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
  return key;
}
