// The static assets' own headers (Cloudflare's _headers file). The app's files under assets/ and
// exercise-media/ are served by the assets layer without running the Worker (wrangler
// run_worker_first), so the security headers the Worker gives its own responses are given here.

import { contentSecurityPolicy } from "../worker/pages.ts";

const SECURITY = [
  `Content-Security-Policy: ${contentSecurityPolicy([])}`,
  "X-Robots-Tag: noindex",
  "X-Content-Type-Options: nosniff",
  "Referrer-Policy: same-origin",
];

/** The _headers file for an app served under `basePath` ("/opengym"). */
export function headersFile(basePath: string): string {
  const rules = [
    `${basePath}/*`,
    ...SECURITY.map((line) => `  ${line}`),
    // Vite names every file under assets/ by its content hash: a new build is a new name.
    `${basePath}/assets/*`,
    "  Cache-Control: public, max-age=31536000, immutable",
    `${basePath}/exercise-media/*`,
    "  Cache-Control: public, max-age=604800",
  ];

  return `${rules.join("\n")}\n`;
}
