// A local `wrangler dev` of the dev Worker for the smoke: its own throwaway D1, secrets and port,
// all removed again. Nothing here touches Cloudflare (local mode).
//
// The Worker is started through wrangler's own API (unstable_startWorker) rather than the CLI, with
// file watching off: the CLI always watches the assets directory, and with the ~13,000 exercise
// media files in it that watcher made every later child process fail with `spawn EBADF` on macOS.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { unstable_startWorker } from "wrangler";

const CONFIG = "wrangler.dev.jsonc";

export interface DevServer {
  readonly origin: string;
  readonly handoffSecret: string;
  readonly logPath: string;
  readonly stop: () => Promise<void>;
}

function run(command: string, args: string[], cwd: string, logPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    // stdin stays an open pipe: esbuild, inside wrangler, fails to spawn with EBADF when it is /dev/null.
    const child = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    const chunks: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", reject);
    child.once("close", (code) => {
      writeFileSync(logPath, Buffer.concat(chunks));
      resolve(code ?? 1);
    });
  });
}

/**
 * Applies the migrations to a fresh local D1 and starts the dev Worker on a free port with generated
 * SESSION_SECRET and TRAINING_HANDOFF_SECRET. The Worker's own log lines go to this process's output.
 */
export async function startDevServer(appDir: string): Promise<DevServer> {
  const dir = mkdtempSync(join(process.env["SMOKE_TMP"] ?? tmpdir(), "pumpit-training-smoke-"));
  const logPath = join(dir, "migrations.log");
  const handoffSecret = randomBytes(32).toString("base64url");
  const wrangler = join(appDir, "node_modules", ".bin", "wrangler");
  const migrated = await run(wrangler, ["d1", "migrations", "apply", "DB", "--local", "-c", CONFIG, "--persist-to", dir], appDir, logPath);

  if (migrated !== 0) throw new Error(`wrangler d1 migrations apply exited ${migrated} (log: ${logPath})`);

  const worker = await unstable_startWorker({
    config: join(appDir, CONFIG),
    bindings: {
      SESSION_SECRET: { type: "plain_text", value: randomBytes(32).toString("base64url") },
      TRAINING_HANDOFF_SECRET: { type: "plain_text", value: handoffSecret },
    },
    dev: { watch: false, persist: dir, inspector: false, server: { hostname: "127.0.0.1", port: 0 } },
  });

  try {
    await worker.ready;
  } catch (error) {
    await worker.dispose();

    throw error;
  }

  const origin = (await worker.url).origin;

  return { origin, handoffSecret, logPath, stop: () => worker.dispose() };
}
