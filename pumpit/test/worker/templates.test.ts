// The Template library's JSON API (Training v2): staff read it, only a library session writes plans,
// every plan write is audited, and plans are read without days whose routine is gone.

import assert from "node:assert/strict";
import { test } from "node:test";

import { listAt, recordAt } from "../../src/worker/json.ts";
import type { JsonObject } from "../../src/worker/json.ts";
import { validatePlan } from "../../src/worker/templates.ts";
import { STAFF_HOST, call, harness, jsonOf, libraryToken, signIn, staffToken } from "./fakes.ts";

const ROUTINES = [
  { id: "r1", name: "Push", emoji: "💪", ex: [{ id: "bench" }, { id: "c-press" }] },
  { id: "r2", name: "Pull", ex: [{ id: "row" }] },
];

const CUSTOM = [
  { id: "c-press", name: "Gym press" },
  { id: "c-unused", name: "Unused" },
];

async function library() {
  const h = harness();
  const cookie = await signIn(h, libraryToken(), "staff");

  await call(h, "PUT", "/api/data", cookie, { state: { routines: ROUTINES, customEx: CUSTOM } }, STAFF_HOST);

  const send = (method: string, path: string, body?: JsonObject) => call(h, method, path, cookie, body, STAFF_HOST);

  return { h, cookie, send };
}

test("GET templates: routines with their counts, only the custom exercises they use", async () => {
  const { send } = await library();
  const body = await jsonOf(await send("GET", "/api/pumpit/templates"));
  const [push] = listAt(body, "routines");

  assert.deepEqual(Object.keys(body).toSorted(), ["customEx", "plans", "routines"]);
  assert.equal(listAt(body, "routines").length, 2);
  assert.equal(recordAt({ push: push ?? null }, "push")["exercises"], 2);
  assert.equal(recordAt({ push: push ?? null }, "push")["emoji"], "💪");
  assert.equal(listAt(body, "customEx").length, 1);
  assert.deepEqual(listAt(body, "plans"), []);
});

test("plans: create, partial update, delete; ids P-…; each write audited", async () => {
  const { h, send } = await library();
  const created = await send("POST", "/api/pumpit/templates/plans", { name: "  Starter  ", week: { 1: "r1", 4: "r2" } });
  const plan = recordAt(await jsonOf(created), "plan");
  const id = String(plan["id"]);

  assert.equal(created.status, 200);
  assert.match(id, /^P-[A-Za-z0-9_-]+$/);
  assert.deepEqual(plan, { id, name: "Starter", note: "", week: { 1: "r1", 4: "r2" } });

  const updated = recordAt(await jsonOf(await send("PUT", `/api/pumpit/templates/plans/${id}`, { note: "Three weeks" })), "plan");

  assert.deepEqual(updated, { id, name: "Starter", note: "Three weeks", week: { 1: "r1", 4: "r2" } });
  assert.equal((await send("DELETE", `/api/pumpit/templates/plans/${id}`)).status, 200);
  assert.equal((await send("DELETE", `/api/pumpit/templates/plans/${id}`)).status, 404);
  assert.deepEqual(
    h.db.rows("SELECT area, method FROM staff_audit WHERE area = 'Weekly plan templates' ORDER BY id").map((row) => row["method"]),
    ["POST", "PUT", "DELETE"],
  );
});

test("f5: a plan id with a malformed percent-escape is a 404, not a 500", async () => {
  const { send } = await library();

  for (const id of ["%E0%A4%A", "%", "%zz", "P-%E0%A4%A"]) {
    assert.equal((await send("DELETE", `/api/pumpit/templates/plans/${id}`)).status, 404, id);
    assert.equal((await send("PUT", `/api/pumpit/templates/plans/${id}`, { note: "x" })).status, 404, id);
  }
});

test("plans: bad bodies are refused", async () => {
  const { send } = await library();
  const bad = [{ week: { 1: "r1" } }, { name: "x".repeat(81), week: {} }, { name: "A", week: { 7: "r1" } }, { name: "A", week: { 1: "nope" } }, { name: "A", week: {}, note: "x".repeat(501) }];

  for (const body of bad) assert.equal((await send("POST", "/api/pumpit/templates/plans", body)).status, 400, JSON.stringify(body));
});

test("GET prunes days whose routine has since been deleted", async () => {
  const { send } = await library();

  await send("POST", "/api/pumpit/templates/plans", { name: "Both", week: { 1: "r1", 3: "r2" } });
  await send("PUT", "/api/data", { state: { routines: ROUTINES.slice(0, 1), customEx: CUSTOM } });

  const [plan] = listAt(await jsonOf(await send("GET", "/api/pumpit/templates")), "plans");

  assert.deepEqual(recordAt({ plan: plan ?? null }, "plan")["week"], { 1: "r1" });
});

test("who may: members 403 on reads; staff outside the library 403 on writes; signed out 401", async () => {
  const { h } = await library();
  const member = await signIn(h);
  const staff = await signIn(h, staffToken(), "staff");

  assert.equal((await call(h, "GET", "/api/pumpit/templates", member)).status, 403);
  assert.equal((await call(h, "GET", "/api/pumpit/templates", staff, undefined, STAFF_HOST)).status, 200);
  assert.equal((await call(h, "POST", "/api/pumpit/templates/plans", staff, { name: "X", week: {} }, STAFF_HOST)).status, 403);
  assert.equal((await call(h, "GET", "/api/pumpit/templates", null)).status, 401);
});

test("validatePlan: partial bodies keep absent fields absent; note null clears it", () => {
  const ids = new Set(["r1"]);

  assert.deepEqual(validatePlan({ note: null }, ids, true), { ok: true, plan: { note: "" } });
  assert.deepEqual(validatePlan({}, ids, true), { ok: true, plan: {} });
  assert.deepEqual(validatePlan({ name: "A", week: { 0: "r1" } }, ids, false), { ok: true, plan: { name: "A", note: "", week: { 0: "r1" } } });
});
