// Local smoke of the Training Worker (pumpit-training-dev) in wrangler's local mode: the handoff
// (R210), the session, openGym 1.4.6's 409 merge answer, the Template library and weekly plans
// (Training v2), the staff audit (R211). Run it with `npm run smoke` from apps/training/pumpit.
//
// It generates its own secrets and a throwaway D1, starts and stops its own Worker, and exits
// non-zero if any step fails. SMOKE_TMP picks where the scratch folder (D1, logs) goes.

import { strict as assert } from "node:assert";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isRecord, isText } from "../src/worker/json.ts";
import type { JsonObject, JsonValue } from "../src/worker/json.ts";
import { newClient } from "./smoke/client.ts";
import type { Answer } from "./smoke/client.ts";
import { startDevServer } from "./smoke/dev-server.ts";
import { signToken } from "./smoke/token.ts";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");

const BASE = "/opengym";

interface Step {
  readonly name: string;
  readonly run: () => Promise<void>;
}

function object(value: JsonValue | undefined): JsonObject {
  assert.ok(isRecord(value), `expected an object, got ${JSON.stringify(value)}`);

  return value;
}

function list(value: JsonValue | undefined): JsonValue[] {
  assert.ok(Array.isArray(value), `expected a list, got ${JSON.stringify(value)}`);

  return value;
}

/** The headers every answer carries, from the Worker or from the assets layer's _headers (R210). */
function secured(answer: Answer): void {
  assert.match(answer.headers.get("content-security-policy") ?? "", /frame-ancestors 'self'/);
  assert.equal(answer.headers.get("x-robots-tag"), "noindex, nofollow, noarchive");
  assert.equal(answer.headers.get("strict-transport-security"), "max-age=31536000");
  assert.equal(answer.headers.get("x-content-type-options"), "nosniff");
}

const said = (answer: Answer, status: number): void => assert.equal(answer.status, status, `HTTP ${answer.status} ${answer.text.slice(0, 200)}`);

async function main(): Promise<boolean> {
  const server = await startDevServer(appDir);
  const results: Array<{ name: string; error: string | null }> = [];

  const secret = server.handoffSecret;
  const stopOnSignal = (): void => void server.stop().finally(() => process.exit(130));

  process.once("SIGINT", stopOnSignal);
  process.once("SIGTERM", stopOnSignal);

  const member = newClient(server.origin, BASE);
  const staffOnMember = newClient(server.origin, BASE);
  const library = newClient(server.origin, BASE);
  const stranger = newClient(server.origin, BASE);

  const memberToken = signToken(secret, { sub: "M-SMOKE1", name: "Sam Smoke", portal: "member" });
  const routine = { id: "R-smoke-1", name: "Smoke push day", emoji: "💪", ex: [] };

  const steps: Step[] = [
    {
      name: "health and signed-out config",
      run: async () => {
        const health = await stranger.get("/api/health");

        said(health, 200);

        const config = await stranger.get("/api/config");

        said(config, 200);
        assert.deepEqual(object(config.json), { invite_only: false, allow_guest: false, signed_in: false, pumpit: { media: true } });
      },
    },
    {
      name: "signed out: /api/me is 401, outside the base path is 404",
      run: async () => {
        said(await stranger.get("/api/me"), 401);
        said(await newClient(server.origin, "").get("/api/me"), 404);
        said(await stranger.get("/api/admin/users"), 404);
      },
    },
    {
      name: "handoff, member portal: 303 to /opengym/ and a gymsid cookie",
      run: async () => {
        const answer = await member.handoff(memberToken, "member");

        said(answer, 303);
        assert.equal(answer.location, `${BASE}/`);
        assert.match(answer.setCookie ?? "", /^gymsid=[^;]+; Path=\/opengym; HttpOnly; SameSite=Lax/);
        assert.match(answer.setCookie ?? "", /Max-Age=7776000/, "member session is SESSION_DAYS=90");
      },
    },
    {
      name: "GET /opengym/api/me: the Member, as the member actor",
      run: async () => {
        const answer = await member.get("/api/me");

        said(answer, 200);

        const body = object(answer.json);

        assert.equal(object(body["user"])["name"], "Sam Smoke");
        assert.equal(object(body["user"])["admin"], false);
        assert.deepEqual(body["actor"], { kind: "member" });
        assert.equal(body["profile"], "member");
        assert.equal(body["memberId"], "M-SMOKE1");
      },
    },
    {
      name: "handoff, replayed jti: 303 reason=replayed, no new session",
      run: async () => {
        const again = newClient(server.origin, BASE);
        const answer = await again.handoff(memberToken, "member");

        said(answer, 303);
        assert.equal(answer.location, `${BASE}/pumpit/signed-out?reason=replayed`);
        assert.equal(answer.setCookie, null);
      },
    },
    {
      name: "handoff refusals: wrong-portal, expired, invalid (bad signature, wrong aud, profile on a member sub)",
      run: async () => {
        const reason = async (token: string, portal: string): Promise<string | null> => {
          const answer = await newClient(server.origin, BASE).handoff(token, portal);

          said(answer, 303);
          assert.equal(answer.setCookie, null);

          return new URL(answer.location ?? "", server.origin).searchParams.get("reason");
        };

        assert.equal(await reason(signToken(secret, { sub: "M-SMOKE2", name: "Wrong Portal", portal: "member" }), "staff"), "wrong-portal");
        assert.equal(await reason(signToken(secret, { sub: "M-SMOKE2", name: "Old", portal: "member" }, Math.floor(Date.now() / 1000) - 600), "member"), "expired");
        assert.equal(await reason(signToken("not the secret", { sub: "M-SMOKE2", name: "Forged", portal: "member" }), "member"), "invalid");
        assert.equal(await reason(signToken(secret, { sub: "M-SMOKE2", name: "Aud", portal: "member", aud: "other" }), "member"), "invalid");
        assert.equal(await reason(signToken(secret, { sub: "M-SMOKE2", name: "Library", portal: "staff", profile: "library", staff: { id: "S-1", name: "Pat Staff" } }), "staff"), "invalid");
      },
    },
    {
      name: "PUT /opengym/api/data from rev 0: ok, rev 1",
      run: async () => {
        const answer = await member.send("PUT", "/api/data", { state: { workouts: [], routines: [] }, baseRev: 0 });

        said(answer, 200);

        const body = object(answer.json);

        assert.equal(body["ok"], true);
        assert.equal(body["rev"], 1);
        assert.ok(isText(body["wid"]), "the write id comes back");
      },
    },
    {
      name: "PUT /opengym/api/data again from the stale baseRev 0: 409 {error: conflict, rev, state}",
      run: async () => {
        const answer = await member.send("PUT", "/api/data", { state: { workouts: [], routines: [], theme: "stale" }, baseRev: 0 });

        said(answer, 409);

        const body = object(answer.json);

        assert.equal(body["error"], "conflict");
        assert.equal(body["rev"], 1);
        assert.equal(object(body["state"])["_rev"], 1, "the 409 carries the current document");
      },
    },
    {
      name: "the merge retry from the current rev lands, and GET /api/data reads it back",
      run: async () => {
        const retry = await member.send("PUT", "/api/data", { state: { workouts: [], routines: [], theme: "merged" }, baseRev: 1 });

        said(retry, 200);
        assert.equal(object(retry.json)["rev"], 2);

        const read = await member.get("/api/data");

        said(read, 200);
        assert.equal(object(object(read.json)["state"])["theme"], "merged");
        assert.equal(object(read.json)["rev"], 2);
        assert.deepEqual(list(object((await member.get("/api/pumpit/staff-changes")).json)["changes"]), []);
      },
    },
    {
      name: "a member session cannot read the templates (403) or write plans (403)",
      run: async () => {
        said(await member.get("/api/pumpit/templates"), 403);
        said(await member.send("POST", "/api/pumpit/templates/plans", { name: "Nope", week: {} }), 403);
      },
    },
    {
      name: "cross-origin writes are refused (403)",
      run: async () => {
        const answer = await member.request("PUT", "/api/data", {
          body: JSON.stringify({ state: { workouts: [] }, baseRev: 2 }),
          headers: { "content-type": "application/json", origin: "https://evil.example" },
        });

        said(answer, 403);
      },
    },
    {
      name: "staff library handoff (sub LIBRARY, profile library, portal staff): the library session",
      run: async () => {
        const token = signToken(secret, { sub: "LIBRARY", name: "Template library", portal: "staff", profile: "library", staff: { id: "S-LIB", name: "Lee Library" } });
        const answer = await library.handoff(token, "staff");

        said(answer, 303);
        assert.equal(answer.location, `${BASE}/`);
        assert.match(answer.setCookie ?? "", /Max-Age=14400/, "a staff session lasts at most 4 hours");

        const me = object((await library.get("/api/me")).json);

        assert.equal(me["profile"], "library");
        assert.deepEqual(me["actor"], { kind: "staff", id: "S-LIB", name: "Lee Library" });
        assert.equal("memberId" in me, false);
      },
    },
    {
      name: "library: put a routine through /api/data, with a staff audit row",
      run: async () => {
        const answer = await library.send("PUT", "/api/data", { state: { routines: [routine], workouts: [] }, baseRev: 0 });

        said(answer, 200);
        assert.equal(object(answer.json)["rev"], 1);
      },
    },
    {
      name: "library: POST /api/pumpit/templates/plans with that routine id",
      run: async () => {
        const created = await library.send("POST", "/api/pumpit/templates/plans", { name: "Smoke week", note: "Push on Mondays", week: { 1: routine.id } });

        said(created, 200);

        const plan = object(object(created.json)["plan"]);

        assert.match(String(plan["id"]), /^P-/);
        assert.deepEqual(plan["week"], { 1: routine.id });

        const unknown = await library.send("POST", "/api/pumpit/templates/plans", { name: "Bad", week: { 1: "R-missing" } });

        said(unknown, 400);
      },
    },
    {
      name: "library: GET /api/pumpit/templates lists the routine and the plan",
      run: async () => {
        const answer = await library.get("/api/pumpit/templates");

        said(answer, 200);

        const body = object(answer.json);
        const routines = list(body["routines"]).map(object);
        const plans = list(body["plans"]).map(object);

        assert.equal(routines.length, 1);
        assert.equal(routines[0]?.["id"], routine.id);
        assert.equal(routines[0]?.["name"], routine.name);
        assert.equal(routines[0]?.["exercises"], 0);
        assert.deepEqual(object(routines[0]?.["routine"])["id"], routine.id);
        assert.deepEqual(body["customEx"], []);
        assert.equal(plans.length, 1);
        assert.equal(plans[0]?.["name"], "Smoke week");
        assert.deepEqual(plans[0]?.["week"], { 1: routine.id });
      },
    },
    {
      name: "plans: PUT is partial, DELETE removes, an unknown id is 404",
      run: async () => {
        const id = String(object(list(object((await library.get("/api/pumpit/templates")).json)["plans"])[0])["id"]);
        const renamed = await library.send("PUT", `/api/pumpit/templates/plans/${id}`, { name: "Smoke week 2" });

        said(renamed, 200);
        assert.equal(object(object(renamed.json)["plan"])["name"], "Smoke week 2");
        assert.deepEqual(object(object(renamed.json)["plan"])["week"], { 1: routine.id });

        said(await library.request("DELETE", `/api/pumpit/templates/plans/${id}`), 200);
        said(await library.request("DELETE", `/api/pumpit/templates/plans/${id}`), 404);
        assert.deepEqual(object((await library.get("/api/pumpit/templates")).json)["plans"], []);
      },
    },
    {
      name: "staff session on a Member: reads the templates, cannot write plans, its writes are audited",
      run: async () => {
        const token = signToken(secret, { sub: "M-SMOKE1", name: "Sam Smoke", portal: "staff", staff: { id: "S-PAT", name: "Pat Staff" } });

        said(await staffOnMember.handoff(token, "staff"), 303);

        const me = object((await staffOnMember.get("/api/me")).json);

        assert.deepEqual(me["actor"], { kind: "staff", id: "S-PAT", name: "Pat Staff" });
        assert.equal(me["profile"], "member");

        const templates = await staffOnMember.get("/api/pumpit/templates");

        said(templates, 200);
        assert.equal(list(object(templates.json)["routines"]).length, 1);
        said(await staffOnMember.send("POST", "/api/pumpit/templates/plans", { name: "Nope", week: {} }), 403);

        // The import the portal asks for goes through the app's own PUT: a routine copied in.
        const current = object((await staffOnMember.get("/api/data")).json);
        const state = object(current["state"]);
        const written = await staffOnMember.send("PUT", "/api/data", { state: { ...state, routines: [{ ...routine, id: "R-copy-1" }] }, baseRev: current["rev"] ?? 0 });

        said(written, 200);

        // The Member sees it in "Changes by Pump It staff".
        const changes = list(object((await member.get("/api/pumpit/staff-changes")).json)["changes"]).map(object);

        assert.ok(
          changes.some((change) => change["staff"] === "Pat Staff" && change["area"] === "Routines"),
          `no Routines change by Pat Staff in ${JSON.stringify(changes)}`,
        );
      },
    },
    {
      name: "sign out clears the session",
      run: async () => {
        said(await member.send("POST", "/api/logout", {}), 200);
        assert.equal(member.cookie(), null);
        said(await member.get("/api/me"), 401);
      },
    },
    {
      name: "the app and its media switch: index carries the pumpit-media meta, a staged still is served",
      run: async () => {
        const page = await stranger.get("/");

        said(page, 200);
        assert.match(page.contentType, /text\/html/);
        assert.match(page.text, /<meta name="pumpit-media" content="on">/);

        const stills = join(appDir, "..", "upstream", "frontend", "dist", "exercise-media", "still");

        if (!existsSync(stills)) {
          console.log("      (no media staged: run scripts/stage-media.sh to check the files are served)");

          return;
        }

        // Status and type only: the file's bytes are never looked at.
        const first = readdirSync(stills).find((name) => name.endsWith(".webp"));

        assert.ok(first !== undefined, "exercise-media/still has no .webp");

        const media = await stranger.request("HEAD", `/exercise-media/still/${first}`);

        said(media, 200);
        assert.match(media.contentType, /image\/webp/);
        secured(media);
      },
    },
    {
      name: "f8: a media file that is not there is a 404, never the app shell; media answers are images or videos",
      run: async () => {
        for (const path of ["/exercise-media/still/no-such-exercise.webp", "/exercise-media/clip/no-such-exercise.mp4", "/exercise-media/"]) {
          const missing = await stranger.request("GET", path);

          said(missing, 404);
          assert.doesNotMatch(missing.contentType, /text\/html/, `${path} must not answer the app shell`);
        }
      },
    },
    {
      name: "static files (served without the Worker) and the Worker's own 404s carry the security headers",
      run: async () => {
        const script = readdirSync(join(appDir, "..", "upstream", "frontend", "dist", "assets")).find((name) => name.endsWith(".js"));

        assert.ok(script !== undefined, "the build has no assets/*.js");

        const file = await stranger.get(`/assets/${script}`);

        said(file, 200);
        secured(file);
        assert.match(file.headers.get("cache-control") ?? "", /immutable/);

        const missing = await stranger.get("/no/such/page");

        said(missing, 404);
        secured(missing);
      },
    },
  ];

  for (const step of steps) {
    try {
      await step.run();
      results.push({ name: step.name, error: null });
      console.log(`  PASS  ${step.name}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      results.push({ name: step.name, error: message });
      console.log(`  FAIL  ${step.name}\n        ${message.split("\n").join("\n        ")}`);
    }
  }

  await server.stop();

  const failed = results.filter((result) => result.error !== null);

  console.log(`\n${results.length - failed.length}/${results.length} steps passed. Worker log: ${server.logPath}`);

  return failed.length === 0;
}

main().then(
  (ok) => process.exit(ok ? 0 : 1),
  (error: Error) => {
    console.error(error);
    process.exit(1);
  },
);
