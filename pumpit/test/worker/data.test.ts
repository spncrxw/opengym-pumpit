// The profile document: openGym 1.4.6's revision check (a stale write is a 409 carrying the current
// document), the compare-and-swap that makes it hold between two Worker instances, and the staff
// audit written in the same transaction as a staff change (R211).

import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { test } from "node:test";

import { listAt, recordAt } from "../../src/worker/json.ts";
import type { JsonObject } from "../../src/worker/json.ts";
import { Store, chunksOf } from "../../src/worker/store.ts";
import { changedAreas, commitState } from "../../src/worker/sync.ts";
import { MEMBER_HOST, STAFF_HOST, call, harness, jsonOf, signIn, staffToken } from "./fakes.ts";

const ROUTINE = { id: "r1", name: "Push", ex: [{ id: "bench", sets: 3 }] };

test("GET /api/data starts empty at revision 0", async () => {
  const h = harness();
  const body = await jsonOf(await call(h, "GET", "/api/data", await signIn(h)));

  assert.deepEqual(body, { state: null, rev: 0 });
});

test("a PUT from the revision read lands; one from a stale revision is a 409 with the current document", async () => {
  const h = harness();
  const cookie = await signIn(h);
  const first = await jsonOf(await call(h, "PUT", "/api/data", cookie, { state: { routines: [ROUTINE], theme: "dark" }, baseRev: 0, stamped: true }));

  assert.equal(first["ok"], true);
  assert.equal(first["rev"], 1);
  assert.equal(String(first["wid"]).length > 0, true);

  const rev = await jsonOf(await call(h, "GET", "/api/data/rev", cookie));

  assert.deepEqual(rev, { rev: 1, wid: first["wid"] ?? null });

  const stale = await call(h, "PUT", "/api/data", cookie, { state: { routines: [], theme: "light" }, baseRev: 0, stamped: true });
  const conflict = await jsonOf(stale);

  assert.equal(stale.status, 409);
  assert.equal(conflict["error"], "conflict");
  assert.equal(conflict["rev"], 1);
  assert.equal(recordAt(conflict, "state")["theme"], "dark");
  assert.equal(recordAt(conflict, "state")["_unstamped"], undefined);

  const stored = await jsonOf(await call(h, "GET", "/api/data", cookie));

  assert.equal(recordAt(stored, "state")["theme"], "dark");
});

test("a PUT naming another write id at the same revision is a conflict too", async () => {
  const h = harness();
  const cookie = await signIn(h);

  await call(h, "PUT", "/api/data", cookie, { state: { theme: "dark" }, baseRev: 0 });

  const response = await call(h, "PUT", "/api/data", cookie, { state: { theme: "light" }, baseRev: 1, baseWid: "someone-else" });

  assert.equal(response.status, 409);
});

test("in-progress workouts stay on the device; bad states are refused", async () => {
  const h = harness();
  const cookie = await signIn(h);

  await call(h, "PUT", "/api/data", cookie, { state: { theme: "dark", active: { started: 1 } } });

  const stored = await jsonOf(await call(h, "GET", "/api/data", cookie));

  assert.equal(recordAt(stored, "state")["active"], undefined);

  for (const body of [{}, { state: [] }, { state: { _rev: 3 } }, { state: { workouts: "x" } }]) {
    assert.equal((await call(h, "PUT", "/api/data", cookie, body)).status, 400, JSON.stringify(body));
  }
});

test("a gzipped PUT body is accepted (config says gzip_body to a session)", async () => {
  const h = harness();
  const cookie = await signIn(h);
  const config = await jsonOf(await call(h, "GET", "/api/config", cookie));

  assert.equal(config["gzip_body"], true);

  const body = gzipSync(JSON.stringify({ state: { theme: "dark" }, baseRev: 0 }));
  const headers = { cookie, "content-type": "application/json", "content-encoding": "gzip", "sec-fetch-site": "same-origin" };
  const response = await h.fetch(`${MEMBER_HOST}/opengym/api/data`, { method: "PUT", headers, body });

  assert.equal(response.status, 200);

  const broken = await h.fetch(`${MEMBER_HOST}/opengym/api/data`, { method: "PUT", headers, body: "not gzip" });

  assert.equal(broken.status, 400);
});

test("the document is split into chunks and read back whole", async () => {
  const h = harness();
  const cookie = await signIn(h);
  const workouts = Array.from({ length: 900 }, (_, index) => ({ d: `2026-01-${index}`, note: "x".repeat(200) }));

  assert.equal((await call(h, "PUT", "/api/data", cookie, { state: { workouts } })).status, 200);
  assert.equal(h.db.count("state_chunks") > 1, true);

  const stored = await jsonOf(await call(h, "GET", "/api/data", cookie));

  assert.equal(listAt(recordAt(stored, "state"), "workouts").length, 900);
});

test("compare-and-swap: of two writes from the same revision, exactly one lands", async () => {
  const h = harness();
  const cookie = await signIn(h);
  const me = await jsonOf(await call(h, "GET", "/api/me", cookie));
  const userId = String(recordAt(me, "user")["id"]);
  const store = new Store(h.env.DB);
  const write = (theme: string, wid: string) => store.writeDocument({ userId, fromRev: 0, fromWid: null, next: { theme }, rev: 1, wid, lang: null, nowMs: 1, audit: [] });

  assert.equal(await write("dark", "w1"), true);
  assert.equal(await write("light", "w2"), false);

  const doc = await store.readDocument(userId);

  assert.equal(doc?.state?.["theme"], "dark");
  assert.equal(doc?.wid, "w1");
});

test("staff writes are audited per area; a write that changes nothing leaves no record", async () => {
  const h = harness();
  const staff = await signIn(h, staffToken(), "staff");
  const put = async (state: JsonObject) => call(h, "PUT", "/api/data", staff, { state }, STAFF_HOST);

  assert.equal((await put({ routines: [ROUTINE], theme: "dark" })).status, 200);
  assert.equal((await put({ routines: [ROUTINE], theme: "dark" })).status, 200);

  const rows = h.db.rows("SELECT area, staff_id, staff_name, method, path FROM staff_audit ORDER BY id");

  assert.deepEqual(
    rows.map((row) => row["area"]).toSorted(),
    ["Routines", "Settings"],
  );
  assert.equal(rows[0]?.["staff_id"], "S-1");
  assert.equal(rows[0]?.["staff_name"], "Sam Staff");

  const member = await signIn(h);
  const changes = listAt(await jsonOf(await call(h, "GET", "/api/pumpit/staff-changes", member)), "changes");

  assert.equal(changes.length, 2);
  assert.deepEqual(Object.keys(changes[0] ?? {}).toSorted(), ["area", "staff", "ts"]);

  await call(h, "PUT", "/api/data", member, { state: { workouts: [{ d: "x" }] } });

  assert.equal(h.db.count("staff_audit"), 2);
});

test("f7: a staff import into an empty profile audits only the areas it filled", async () => {
  const h = harness();
  const staff = await signIn(h, staffToken(), "staff");
  const empty = { routines: [ROUTINE], workouts: [], customEx: [], exWeights: {}, measurements: [], dayNotes: {}, bodyweight: [], week: {} };

  assert.equal((await call(h, "PUT", "/api/data", staff, { state: empty }, STAFF_HOST)).status, 200);
  assert.deepEqual(h.db.rows("SELECT area FROM staff_audit").map((row) => row["area"]), ["Routines"]);
});

test("staff cannot touch the Member's devices: push, rest timer, activity", async () => {
  const h = harness();
  const staff = await signIn(h, staffToken(), "staff");

  for (const path of ["/api/push/subscribe", "/api/push/unsubscribe", "/api/push/test", "/api/push/rest-timer", "/api/push/rest-timer/cancel", "/api/activity"]) {
    assert.equal((await call(h, "POST", path, staff, {}, STAFF_HOST)).status, 403, path);
  }
});

test("rest timer: scheduled with the user's device, capped at an hour; cancelled", async () => {
  const h = harness();
  const cookie = await signIn(h);

  assert.equal((await call(h, "POST", "/api/push/rest-timer", cookie, { seconds: 0 })).status, 400);
  assert.equal((await call(h, "POST", "/api/push/rest-timer", cookie, { seconds: 90_000, deviceId: "device-123", next: "Bench\u0000 80 kg" })).status, 200);
  assert.equal((await call(h, "POST", "/api/push/rest-timer/cancel", cookie, { deviceId: "device-123" })).status, 200);

  const [scheduled, cancelled] = h.restCalls;

  assert.equal(scheduled?.job?.deviceId, "device-123");
  assert.equal(scheduled?.job?.next, "Bench 80 kg");
  assert.equal((scheduled?.job?.due ?? 0) - Date.now() <= 3_600_000, true);
  assert.equal(cancelled?.kind, "cancel");
});

test("push without VAPID keys: no public key, so the app's switch stays off", async () => {
  const h = harness();

  assert.equal((await call(h, "GET", "/api/push/public-key", null)).status, 404);
});

test("the routes upstream has and this does not answer 404", async () => {
  const h = harness();
  const cookie = await signIn(h);

  const gone = [
    ["POST", "/api/register/options"],
    ["POST", "/api/login/options"],
    ["POST", "/api/pair/create"],
    ["POST", "/api/logout/all"],
    ["GET", "/api/admin/users"],
    ["DELETE", "/api/account"],
    ["GET", "/api/coach/status"],
    ["GET", "/api/trainers"],
    ["GET", "/api/shared"],
    ["GET", "/api/tokens"],
    ["GET", "/api/integrations"],
    ["POST", "/api/webdav/backup"],
  ];

  for (const [method = "GET", path = ""] of gone) assert.equal((await call(h, method, path, cookie, method === "GET" ? undefined : {})).status, 404, `${method} ${path}`);
});

test("cross-origin writes are refused; the portals' origins are not cross-origin", async () => {
  const h = harness();
  const cookie = await signIn(h);

  const put = (headers: Record<string, string>) =>
    h.fetch(`${MEMBER_HOST}/opengym/api/data`, { method: "PUT", headers: { cookie, "content-type": "application/json", ...headers }, body: JSON.stringify({ state: { theme: "x" } }) });

  assert.equal((await put({ "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await put({ origin: "https://evil.example" })).status, 403);
  assert.equal((await put({ origin: STAFF_HOST })).status, 200);
});

test("changedAreas: what a Member reads, without bookkeeping or restamping", () => {
  assert.deepEqual(changedAreas({ a: 1 }, { a: 1 }), []);
  assert.deepEqual(changedAreas(null, { routines: [1], week: { 1: "x" } }).toSorted(), ["Routines", "Weekly plan"]);
  assert.deepEqual(changedAreas({ _ts: 1, active: 1 }, { _ts: 2 }), []);
  // f7: a first write to an empty profile names only the areas it fills, not the empty defaults the client sends
  assert.deepEqual(changedAreas(null, { routines: [1], workouts: [], week: {}, customEx: [], dayNotes: {}, bodyweight: [], theme: "" }), ["Routines"]);
  assert.deepEqual(changedAreas({ lang: "en" }, { lang: "fr" }), ["Settings"]);
  assert.deepEqual(changedAreas({ routines: [{ id: "r", _u: 1 }] }, { routines: [{ id: "r", _u: 2 }] }), []);
});

test("commitState keeps the reset stamp moving forward and the write-id history bounded", () => {
  const cur = { resetAt: 50, resetIds: { r: 1 }, _rev: 4, _wid: "w4", _wids: Array.from({ length: 50 }, (_, index) => `w${index}`) };
  const commit = commitState(cur, { theme: "dark", resetAt: 10 }, { overRead: true, stamped: true, wid: "w5" });

  assert.equal(commit.ok, true);

  if (!commit.ok) return;

  assert.equal(commit.next["resetAt"], 50);
  assert.deepEqual(commit.next["resetIds"], { r: 1 });
  assert.equal(commit.rev, 5);
  assert.equal(listAt(commit.next, "_wids").length, 50);
  assert.equal(listAt(commit.next, "_wids").at(-1), "w4");
});

test("f2: chunksOf never cuts an emoji in half, and the pieces join back to the text", () => {
  const chunk = 64 * 1024;

  for (const offset of [0, 1]) {
    // A surrogate pair straddling the first boundary, at each alignment.
    const text = `${"a".repeat(chunk - 1 - offset)}😀${"b".repeat(chunk)}😀`;
    const pieces = chunksOf(text);

    assert.equal(pieces.join(""), text);
    assert.ok(pieces.every((piece) => piece.length <= chunk));
    assert.ok(pieces.every((piece) => piece.isWellFormed()));
  }

  assert.deepEqual(chunksOf(""), [""]);
  assert.deepEqual(chunksOf("abc"), ["abc"]);
});

test("f2: a profile with emoji across the chunk boundary is read back unchanged", async () => {
  // A run of emoji over the boundary, at both alignments: one of them puts the cut between a pair's halves.
  for (const pad of [0, 1]) {
    const h = harness();
    const cookie = await signIn(h);
    const note = `${"a".repeat(64 * 1024 - 60 + pad)}${"😀".repeat(100)} ok`;
    const state = { workouts: [{ d: "2026-01-01", note }] };

    assert.equal((await call(h, "PUT", "/api/data", cookie, { state })).status, 200);
    assert.equal(h.db.count("state_chunks") > 1, true);

    const stored = recordAt(await jsonOf(await call(h, "GET", "/api/data", cookie)), "state");

    assert.deepEqual(stored["workouts"], state.workouts, `pad ${pad}`);
  }
});

test("f8: a JSON body that declares itself over the limit is a 413 without being read", async () => {
  const h = harness();
  const cookie = await signIn(h);

  const put = (length: string) =>
    h.fetch(`${MEMBER_HOST}/opengym/api/data`, { method: "PUT", headers: { cookie, "content-type": "application/json", "content-length": length }, body: JSON.stringify({ state: { theme: "x" } }) });

  assert.equal((await put(String(5 * 1024 * 1024 + 1))).status, 413);
});
