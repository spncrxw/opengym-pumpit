// A local `wrangler dev` of the dev Worker for the smoke: its own throwaway D1, secrets and ports,
// all removed again. Nothing here touches Cloudflare (--local).

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CONFIG = "wrangler.dev.jsonc";

/** First line of the .dev.vars this script writes: anything else there is a person's and is left alone. */
const MARKER = "# written by test/smoke.ts: throwaway values, deleted when the run ends";

export interface DevServer {
  readonly origin: string;
  readonly handoffSecret: string;
  readonly logPath: string;
  readonly stop: () => Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();

    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      // SAFETY: a TCP server listening on a host and port reports an AddressInfo, never a pipe path.
      const { port } = server.address() as AddressInfo;

      server.close(() => resolve(port));
    });
  });
}

function run(command: string, args: string[], cwd: string, logPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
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

async function waitFor(origin: string, child: ChildProcess, timeoutMs: number): Promise<void> {
  const until = Date.now() + timeoutMs;

  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`wrangler dev exited with ${child.exitCode} before it was ready`);

    try {
      const answer = await fetch(`${origin}/opengym/api/health`);

      if (answer.status === 200) return;
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(`wrangler dev not ready after ${timeoutMs} ms`);
}

/**
 * Applies the migrations to a fresh local D1 and starts `wrangler dev --local` on a free port, with
 * generated SESSION_SECRET and TRAINING_HANDOFF_SECRET in a .dev.vars that is removed on stop.
 */
export async function startDevServer(appDir: string): Promise<DevServer> {
  const varsPath = join(appDir, ".dev.vars");

  if (existsSync(varsPath) && !readFileSync(varsPath, "utf8").startsWith(MARKER)) {
    throw new Error(`${varsPath} exists and is not the smoke's: move it aside, the smoke writes its own`);
  }

  const dir = mkdtempSync(join(process.env["SMOKE_TMP"] ?? tmpdir(), "pumpit-training-smoke-"));
  const logPath = join(dir, "wrangler-dev.log");
  const handoffSecret = randomBytes(32).toString("base64url");
  const wrangler = join(appDir, "node_modules", ".bin", "wrangler");

  writeFileSync(varsPath, `${MARKER}\nSESSION_SECRET=${randomBytes(32).toString("base64url")}\nTRAINING_HANDOFF_SECRET=${handoffSecret}\n`);

  const migrated = await run(wrangler, ["d1", "migrations", "apply", "DB", "--local", "-c", CONFIG, "--persist-to", dir], appDir, join(dir, "migrations.log"));

  if (migrated !== 0) {
    rmSync(varsPath, { force: true });

    throw new Error(`wrangler d1 migrations apply exited ${migrated} (log: ${join(dir, "migrations.log")})`);
  }

  const port = await freePort();
  const inspector = await freePort();
  const logChunks: Buffer[] = [];

  const child = spawn(wrangler, ["dev", "-c", CONFIG, "--local", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(inspector), "--persist-to", dir], {
    cwd: appDir,
    // Its own process group, so stopping it takes workerd with it.
    detached: true,
    // stdin stays an open pipe: esbuild, inside wrangler, fails to spawn with EBADF when it is /dev/null.
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
  });

  child.stdout.on("data", (chunk: Buffer) => logChunks.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => logChunks.push(chunk));

  const stop = async (): Promise<void> => {
    if (child.pid !== undefined && child.exitCode === null) {
      process.kill(-child.pid, "SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
        }, 5000);

        child.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    writeFileSync(logPath, Buffer.concat(logChunks));
    rmSync(varsPath, { force: true });
  };

  const origin = `http://127.0.0.1:${port}`;

  try {
    await waitFor(origin, child, 120_000);
  } catch (error) {
    await stop();

    throw error;
  }

  return { origin, handoffSecret, logPath, stop };
}
