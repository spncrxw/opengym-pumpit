// The front door: only /opengym, security headers on every response, the assets re-aimed under the
// prefix, the media switch, and the signed-out page.

import assert from "node:assert/strict";
import { test } from "node:test";

import { contentSecurityPolicy } from "../../src/worker/pages.ts";
import { MEMBER_HOST, harness, jsonOf, mint, postHandoff } from "./fakes.ts";

test("everything outside /opengym is 404; /opengym redirects to /opengym/", async () => {
  const h = harness();

  for (const path of ["/", "/api/me", "/opengymx/", "/index.html", "/exercise-media/still/0001.webp"]) assert.equal((await h.fetch(`${MEMBER_HOST}${path}`)).status, 404, path);

  assert.equal((await h.fetch(`${MEMBER_HOST}/opengym?x=1`)).headers.get("location"), "/opengym/?x=1");
});

test("security headers on every kind of response", async () => {
  const h = harness();

  for (const path of ["/opengym/", "/opengym/api/config", "/opengym/pumpit/signed-out", "/opengym/assets/app.js", "/nope", "/opengym/api/nope"]) {
    const response = await h.fetch(`${MEMBER_HOST}${path}`);
    const csp = response.headers.get("content-security-policy") ?? "";

    assert.match(csp, /frame-ancestors 'self'/, path);
    assert.match(csp, /object-src 'none'/, path);
    assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow, noarchive", path);
    assert.equal(response.headers.get("strict-transport-security"), "max-age=31536000", path);
    assert.match(response.headers.get("permissions-policy") ?? "", /^camera=\(self\), microphone=\(self\), geolocation=\(\)/, path);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
    assert.equal(response.headers.get("x-frame-options"), null, path);
  }

  assert.equal((await postHandoff(h, mint())).headers.get("x-robots-tag"), "noindex, nofollow, noarchive");
  assert.equal((await postHandoff(h, mint())).headers.get("strict-transport-security"), "max-age=31536000");
});

test("the app document: media meta injected, its inline script allowed by hash and nothing else inline", async () => {
  const h = harness();
  const response = await h.fetch(`${MEMBER_HOST}/opengym/`);
  const html = await response.text();
  const csp = response.headers.get("content-security-policy") ?? "";

  assert.match(html, /<meta name="pumpit-media" content="on">/);
  assert.match(csp, /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.equal(contentSecurityPolicy([]).includes("script-src 'self'"), true);
});

test("files come from the assets layer under the base path; its redirects pass through; only GET and HEAD", async () => {
  const h = harness();

  assert.equal(await (await h.fetch(`${MEMBER_HOST}/opengym/assets/app.js`)).text(), "console.log('app')");
  assert.equal((await h.fetch(`${MEMBER_HOST}/opengym/index.html`)).headers.get("location"), "/opengym/");
  assert.equal((await h.fetch(`${MEMBER_HOST}/opengym/nothing/here.js`)).status, 404);
  assert.equal((await h.fetch(`${MEMBER_HOST}/opengym/assets/app.js`, { method: "POST" })).status, 404);
});

test("MEDIA=off: no stills or clips served, and the app is told", async () => {
  const on = harness();
  const off = harness({ MEDIA: "off" });

  assert.equal((await on.fetch(`${MEMBER_HOST}/opengym/exercise-media/still/0001.webp`)).status, 200);
  assert.equal((await off.fetch(`${MEMBER_HOST}/opengym/exercise-media/still/0001.webp`)).status, 404);
  assert.match(await (await off.fetch(`${MEMBER_HOST}/opengym/`)).text(), /content="off"/);
  assert.deepEqual((await jsonOf(await off.fetch(`${MEMBER_HOST}/opengym/api/config`)))["pumpit"], { media: false });
  assert.deepEqual((await jsonOf(await on.fetch(`${MEMBER_HOST}/opengym/api/config`)))["pumpit"], { media: true });
});

test("the signed-out page renders without reflecting the reason", async () => {
  const response = await harness().fetch(`${MEMBER_HOST}/opengym/pumpit/signed-out?reason=<script>x</script>`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /Open Training again from the portal/);
  assert.equal(html.includes("<script>x"), false);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("no SESSION_SECRET: the Worker refuses to answer", async () => {
  assert.equal((await harness({ SESSION_SECRET: "" }).fetch(`${MEMBER_HOST}/opengym/api/config`)).status, 500);
});

test("f8: a media file that is not there is a 404, even when the assets layer would answer the app shell", async () => {
  for (const shellFallback of [false, true]) {
    const h = harness({ shellFallback });

    for (const path of ["/opengym/exercise-media/still/missing.webp", "/opengym/exercise-media/clip/missing.mp4", "/opengym/exercise-media/"]) {
      const answer = await h.fetch(`${MEMBER_HOST}${path}`);

      assert.equal(answer.status, 404, `${path} (shellFallback ${shellFallback})`);
      assert.doesNotMatch(answer.headers.get("content-type") ?? "", /text\/html/, path);
    }

    assert.equal((await h.fetch(`${MEMBER_HOST}/opengym/exercise-media/still/0001.webp`)).status, 200);
  }
});
