// `npm run dev`: the dev Worker on this machine (local mode), secrets from .dev.vars, data in
// .wrangler/state. Started through wrangler's API with file watching off: the CLI's `wrangler dev`
// always watches the assets directory, and with the ~13,000 staged exercise media in it every child
// process it starts afterwards fails with `spawn EBADF` on macOS. Restart it to pick up a rebuild.
//   npm run dev            (PORT=8787 by default)

import { unstable_startWorker } from "wrangler";

const port = Number(process.env["PORT"] ?? "8787");

const worker = await unstable_startWorker({ config: "wrangler.dev.jsonc", dev: { watch: false, server: { hostname: "127.0.0.1", port } } });

await worker.ready;

console.log(`Training: ${(await worker.url).origin}/opengym/ (Ctrl-C stops it)`);

const stop = (): void => void worker.dispose().finally(() => process.exit(0));

process.once("SIGINT", stop);

process.once("SIGTERM", stop);
