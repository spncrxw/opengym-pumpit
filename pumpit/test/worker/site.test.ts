// The assets layer's _headers file: the same security headers as the Worker's answers, long caching
// for the content-hashed build files.

import assert from "node:assert/strict";
import { test } from "node:test";

import { headersFile } from "../../src/site/headers.ts";
import { contentSecurityPolicy } from "../../src/worker/pages.ts";

test("_headers: security headers on everything under the base path", () => {
  const lines = headersFile("/opengym").split("\n");
  const all = lines.indexOf("/opengym/*");

  assert.notEqual(all, -1);
  assert.deepEqual(lines.slice(all + 1, all + 5), [
    `  Content-Security-Policy: ${contentSecurityPolicy([])}`,
    "  X-Robots-Tag: noindex",
    "  X-Content-Type-Options: nosniff",
    "  Referrer-Policy: same-origin",
  ]);
  assert.equal(lines[lines.indexOf("/opengym/assets/*") + 1], "  Cache-Control: public, max-age=31536000, immutable");
});
