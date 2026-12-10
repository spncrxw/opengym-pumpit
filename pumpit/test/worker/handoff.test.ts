// The handoff (R210) and the session it opens: ported from opengym-pumpit's worker/test/pumpit.test.js,
// whose behaviour this Worker keeps.

import assert from "node:assert/strict";
import { test } from "node:test";

import { verifyHandoffToken } from "../../src/worker/handoff.ts";
import { recordAt } from "../../src/worker/json.ts";
import type { JsonObject } from "../../src/worker/json.ts";
import { HANDOFF_SECRET, MEMBER_HOST, STAFF_HOST, call, cookieOf, harness, jsonOf, mint, postHandoff, reasonOf, signIn, staffToken } from "./fakes.ts";

const base64url = (value: JsonObject): string => Buffer.from(JSON.stringify(value)).toString("base64url");

test("a good member token opens a session and 303s to /opengym/", async () => {
  const h = harness();
  const response = await postHandoff(h, mint());
  const cookie = response.headers.get("set-cookie") ?? "";

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/opengym/");
  assert.match(cookie, /^__Secure-gymsid=/);
  assert.match(cookie, /Path=\/opengym;/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, new RegExp(`Max-Age=${90 * 86_400}`));

  const me = await jsonOf(await call(h, "GET", "/api/me", cookieOf(response)));

  assert.deepEqual(me, { user: { id: recordAt(me, "user")["id"] ?? "", name: "Mia Member", admin: false }, actor: { kind: "member" }, profile: "member", memberId: "M-TRAINSTF" });
});

test("plain http (local development) gets the plain gymsid cookie without Secure", async () => {
  const h = harness();
  const response = await postHandoff(h, mint(), { host: "http://localhost:8787" });
  const cookie = response.headers.get("set-cookie") ?? "";

  assert.match(cookie, /^gymsid=/);
  assert.doesNotMatch(cookie, /Secure/);
});

test("find-or-create: same Member, same user, name refreshed; the portal does not matter", async () => {
  const h = harness();
  const first = await signIn(h);
  const renamed = await signIn(h, mint({ name: "Mia Renamed" }));

  await signIn(h, staffToken({ name: "Mia Renamed" }), "staff");

  assert.equal(h.db.count("users"), 1);

  const me = await jsonOf(await call(h, "GET", "/api/me", renamed));
  const before = await jsonOf(await call(h, "GET", "/api/me", first));

  assert.equal(recordAt(me, "user")["name"], "Mia Renamed");
  assert.equal(recordAt(before, "user")["id"], recordAt(me, "user")["id"]);
});

test("staff session: actor in /api/me, four hours at most", async () => {
  const h = harness();
  const response = await postHandoff(h, staffToken({}), { portal: "staff", host: STAFF_HOST });

  assert.match(response.headers.get("set-cookie") ?? "", /Max-Age=14400/);

  const me = await jsonOf(await call(h, "GET", "/api/me", cookieOf(response), undefined, STAFF_HOST));

  assert.deepEqual(me["actor"], { kind: "staff", id: "S-1", name: "Sam Staff" });
});

test("refusals: bad signature, tampered claims, not a token", async () => {
  const h = harness();
  const [header = "", , signature = ""] = mint().split(".");
  const forged = `${header}.${base64url({ iss: "pumpit-api", aud: "opengym", sub: "M-OTHER", name: "X", portal: "member", iat: 1, exp: 99_999_999_999, jti: "a".repeat(22) })}.${signature}`;

  for (const token of [mint({}, { secret: "other" }), forged, "not.a.token", ""]) assert.equal(reasonOf(await postHandoff(h, token)), "invalid");

  assert.equal(h.db.count("users"), 0);
});

test("refusals: any alg but HS256", async () => {
  const h = harness();
  const none = `${base64url({ alg: "none" })}.${mint().split(".")[1] ?? ""}.`;

  assert.equal(reasonOf(await postHandoff(h, mint({}, { header: { alg: "HS512", typ: "JWT" } }))), "invalid");
  assert.equal(reasonOf(await postHandoff(h, none)), "invalid");
});

test("refusals: iss, aud, missing claims, staff without staff, sub form", async () => {
  const h = harness();

  const bad = [
    mint({ iss: "someone-else" }),
    mint({ aud: "other" }),
    mint({ sub: undefined }),
    mint({ jti: undefined }),
    mint({ jti: "short" }),
    mint({ portal: "staff" }),
    mint({ staff: { id: "S-1", name: "Sam" } }),
    mint({ sub: "has space" }),
    mint({ sub: "x".repeat(65) }),
  ];

  for (const token of bad) assert.equal(reasonOf(await postHandoff(h, token)), "invalid");
});

test("refusals: lifetime over 90 s, exp before iat", async () => {
  const h = harness();
  const iat = Math.floor(Date.now() / 1000);

  assert.equal(reasonOf(await postHandoff(h, mint({ iat, exp: iat + 91 }))), "invalid");
  assert.equal(reasonOf(await postHandoff(h, mint({ iat, exp: iat }))), "invalid");
});

test("expiry: refused beyond 30 s of skew, accepted within it", async () => {
  const h = harness();

  assert.equal(reasonOf(await postHandoff(h, mint({}, { nowMs: Date.now() - 100_000 }))), "expired");
  assert.equal((await postHandoff(h, mint({}, { nowMs: Date.now() - 80_000 }))).headers.get("location"), "/opengym/");
});

test("iat in the future: refused beyond the skew, accepted within it", async () => {
  const h = harness();

  assert.equal(reasonOf(await postHandoff(h, mint({}, { nowMs: Date.now() + 120_000 }))), "invalid");
  assert.equal((await postHandoff(h, mint({}, { nowMs: Date.now() + 10_000 }))).headers.get("location"), "/opengym/");
});

test("portal must equal x-pumpit-portal, both ways and when absent; nothing is burned", async () => {
  const h = harness();

  assert.equal(reasonOf(await postHandoff(h, staffToken(), { portal: "member" })), "wrong-portal");

  for (const portal of ["staff", null, "bogus"]) assert.equal(reasonOf(await postHandoff(h, mint(), { portal })), "wrong-portal");

  assert.equal(h.db.count("handoff_jti"), 0);
});

test("replay: a token's second use is refused and opens no session", async () => {
  const h = harness();
  const token = mint();

  assert.equal((await postHandoff(h, token)).headers.get("location"), "/opengym/");

  const again = await postHandoff(h, token);

  assert.equal(again.status, 303);
  assert.equal(reasonOf(again), "replayed");
  assert.equal(again.headers.get("set-cookie"), null);
});

test("jti rows are swept once expired", async () => {
  const h = harness();

  await signIn(h);
  h.db.raw.exec("UPDATE handoff_jti SET exp = 1");
  await signIn(h);

  assert.equal(h.db.count("handoff_jti"), 1);
});

test("the library: profile library with sub LIBRARY on the staff portal only", async () => {
  const h = harness();
  const library = { sub: "LIBRARY", name: "Template library", portal: "staff", staff: { id: "S-1", name: "Sam" } };

  assert.equal(reasonOf(await postHandoff(h, mint(library), { portal: "staff", host: STAFF_HOST })), "invalid");
  assert.equal(reasonOf(await postHandoff(h, mint({ profile: "library" }), { portal: "member" })), "invalid");
  assert.equal(reasonOf(await postHandoff(h, mint({ ...library, sub: "M-1", profile: "library" }), { portal: "staff" })), "invalid");
  assert.equal(reasonOf(await postHandoff(h, mint({ ...library, profile: "other" }), { portal: "staff" })), "invalid");

  const cookie = await signIn(h, mint({ ...library, profile: "library" }), "staff");
  const me = await jsonOf(await call(h, "GET", "/api/me", cookie, undefined, STAFF_HOST));

  assert.equal(me["profile"], "library");
  assert.equal(me["memberId"], undefined);
});

test("refusals: GET, a JSON body, an oversized form, no secret", async () => {
  const h = harness();

  assert.equal((await h.fetch(`${MEMBER_HOST}/opengym/pumpit/handoff`)).status, 404);
  assert.equal(reasonOf(await postHandoff(h, mint(), { type: "application/json" })), "invalid");
  assert.equal(reasonOf(await postHandoff(h, `${mint()}${"x".repeat(9000)}`)), "invalid");
  assert.equal(reasonOf(await postHandoff(harness({ TRAINING_HANDOFF_SECRET: "" }), mint())), "invalid");
});

test("f4: a handoff from another site is refused and burns nothing (login CSRF)", async () => {
  const h = harness();
  const token = mint();

  for (const headers of [{ "sec-fetch-site": "cross-site", origin: "https://evil.example" }, { "sec-fetch-site": "same-site" }, { origin: "https://evil.example" }]) {
    const refused = await postHandoff(h, token, { headers });

    assert.equal(reasonOf(refused), "invalid", JSON.stringify(headers));
    assert.equal(refused.headers.get("set-cookie"), null, JSON.stringify(headers));
  }

  assert.equal(h.db.count("handoff_jti"), 0);
  assert.equal(h.db.count("users"), 0);

  // The same token still works from the portal's own page: same-origin, or an Origin that is the portal's.
  assert.equal(cookieOf(await postHandoff(h, token, { headers: { "sec-fetch-site": "same-origin", origin: MEMBER_HOST } })).startsWith("__Secure-gymsid="), true);
  assert.equal(cookieOf(await postHandoff(h, mint(), { headers: { origin: STAFF_HOST } })).startsWith("__Secure-gymsid="), true);
  assert.equal(cookieOf(await postHandoff(h, mint())).startsWith("__Secure-gymsid="), true);
});

test("f8: a handoff form that declares itself too big is not read", async () => {
  const h = harness();
  let pulled = false;

  // highWaterMark 0: nothing is pulled until something reads the body.
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulled = true;
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );

  // SAFETY: `duplex: "half"` is required by undici for a stream body and is absent from the Workers RequestInit type; the request is otherwise a plain RequestInit.
  const answer = await h.fetch(`${MEMBER_HOST}/opengym/pumpit/handoff`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-pumpit-portal": "member", "content-length": "9000" },
    body,
    duplex: "half",
  } as RequestInit);

  assert.equal(reasonOf(answer), "invalid");
  assert.equal(pulled, false);
});

test("a forged actor or a bearer token is not a session", async () => {
  const h = harness();
  const cookie = await signIn(h);
  const [name = "", value = ""] = cookie.split("=");
  const dot = value.lastIndexOf(".");
  const parts = value.slice(0, dot).split(":");

  parts[2] = `s${base64url({ id: "S-9", name: "Evil" })}`;

  const forged = `${name}=${parts.join(":")}.${value.slice(dot + 1)}`;

  assert.equal((await call(h, "GET", "/api/me", forged)).status, 401);

  const bearer = await h.fetch(`${MEMBER_HOST}/opengym/api/me`, { headers: { authorization: `Bearer ${value}` } });

  assert.equal(bearer.status, 401);
});

test("logout clears the cookie on the same path", async () => {
  const h = harness();
  const response = await call(h, "POST", "/api/logout", await signIn(h), {});

  assert.match(response.headers.get("set-cookie") ?? "", /Max-Age=0/);
  assert.match(response.headers.get("set-cookie") ?? "", /Path=\/opengym;/);
});

test("verifyHandoffToken on its own", async () => {
  const now = Date.now();

  assert.equal((await verifyHandoffToken(mint(), HANDOFF_SECRET, "member", now)).ok, true);
  assert.equal((await verifyHandoffToken(mint(), "", "member", now)).ok, false);
  assert.equal((await verifyHandoffToken(null, HANDOFF_SECRET, "member", now)).ok, false);
});
