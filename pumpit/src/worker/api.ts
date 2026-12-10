// The API under <base>/api: the part of upstream's route table (api/server.js) that the kept features
// use, with the same request and response bodies, plus Pump It's routes under /api/pumpit. Every
// route upstream has and this does not (sign-in, account, admin, trainers, Coach, integrations,
// tokens, calendar, watch, community library, uploads) answers 404, which the app reads as "this
// server does not offer that".

import { cleanNext, testPush } from "./upstream.ts";
import type { PushSchedulerStub } from "./bindings.ts";
import type { Settings, TrainingEnv } from "./env.ts";
import { LIBRARY_ID } from "./handoff.ts";
import type { Actor } from "./handoff.ts";
import { declaredOver, isFiniteNumber, isRecord, isText, parseJson } from "./json.ts";
import type { JsonObject, JsonValue } from "./json.ts";
import { deviceIdOf, pushEndpointError, pushKeyError, sendPush } from "./push.ts";
import { clearedCookie, isSecure, sessionOf } from "./session.ts";
import type { Session } from "./session.ts";
import { Store } from "./store.ts";
import type { AuditEntry, Plan, UserRow } from "./store.ts";
import { remindersOf } from "./reminders.ts";
import type { ReminderPlan } from "./reminders.ts";
import { changedAreas, checkPutState, commitState, forClient, isConflict, langOf } from "./sync.ts";
import { buildTemplates, isPlanId, publicPlan, routineIdsOf, validatePlan } from "./templates.ts";

/** Upstream's cap on a request body, and on what a gzipped one unzips to. */
const MAX_BODY = 5 * 1024 * 1024;

/** Lost compare-and-swap races a push without a base revision retries before giving up. */
const WRITE_ATTEMPTS = 3;

export interface ApiContext {
  readonly env: TrainingEnv;
  readonly settings: Settings;
  readonly store: Store;
  readonly request: Request;
  readonly url: URL;
  readonly nowMs: number;
  readonly wid: () => string;
}

interface SignedIn {
  readonly session: Session;
  readonly user: UserRow;
}

type BodyResult = { readonly ok: true; readonly body: JsonObject } | { readonly ok: false; readonly response: Response };

type Handler = (context: ApiContext) => Promise<Response>;

/**
 * Things only the Member does: they act on the Member's own devices, not on their data. A staff
 * session is refused rather than subscribing the staff browser to the Member's alerts.
 */
const STAFF_REFUSED = new Set([
  "POST /api/push/subscribe",
  "POST /api/push/unsubscribe",
  "POST /api/push/test",
  "POST /api/push/rest-timer",
  "POST /api/push/rest-timer/cancel",
  "POST /api/activity",
]);

export function json(status: number, body: JsonValue, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });
}

const notSignedIn = (): Response => json(401, { error: "not signed in" });

function actorJson(actor: Actor): JsonObject {
  return actor.kind === "staff" ? { kind: "staff", id: actor.id, name: actor.name } : { kind: "member" };
}

async function signedIn(context: ApiContext): Promise<SignedIn | null> {
  const session = await sessionOf(context.settings, context.request, context.nowMs);
  const user = session === null ? null : await context.store.userById(session.uid);

  return session === null || user === null ? null : { session, user };
}

async function unzipped(request: Request): Promise<string | null> {
  if (request.body === null) return "";

  const reader = request.body.pipeThrough(new DecompressionStream("gzip")).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;

  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.byteLength;

    if (size > MAX_BODY) {
      await reader.cancel();

      return null;
    }

    parts.push(part.value);
  }

  const joined = new Uint8Array(size);

  parts.reduce((offset, part) => {
    joined.set(part, offset);

    return offset + part.byteLength;
  }, 0);

  return new TextDecoder().decode(joined);
}

/** The JSON body as an object ({} when empty). A gzipped one (Content-Encoding: gzip) is unzipped first. */
export async function readBody(request: Request): Promise<BodyResult> {
  const gzip = (request.headers.get("content-encoding") ?? "").toLowerCase() === "gzip";
  let text: string | null;

  // A body that says it is too big is not read (a gzipped one is bounded as it is unzipped).
  if (!gzip && declaredOver(request, MAX_BODY)) return { ok: false, response: json(413, { error: "body too large" }) };

  try {
    text = gzip ? await unzipped(request) : await request.text();
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;

    return { ok: false, response: json(400, { error: "invalid gzip" }) };
  }

  if (text === null || text.length > MAX_BODY) return { ok: false, response: json(413, { error: "body too large" }) };

  if (text.trim() === "") return { ok: true, body: {} };

  const value = parseJson(text);

  if (value === undefined) return { ok: false, response: json(400, { error: "invalid json" }) };

  return { ok: true, body: isRecord(value) ? value : {} };
}

/* ---------- account ---------- */

const config: Handler = async (context) => {
  const session = await sessionOf(context.settings, context.request, context.nowMs);
  const body: JsonObject = { invite_only: false, allow_guest: false, signed_in: session !== null, pumpit: { media: context.settings.media } };

  // PUT /api/data takes a gzipped body (upstream #1489); said to a session only, as upstream.
  if (session !== null) body["gzip_body"] = true;

  return json(200, body);
};

const me: Handler = async (context) => {
  const who = await signedIn(context);

  if (who === null) return notSignedIn();

  const library = who.user.memberId === LIBRARY_ID;

  const body: JsonObject = {
    user: { id: who.user.id, name: who.user.name, admin: false },
    actor: actorJson(who.session.actor),
    profile: library ? "library" : "member",
  };

  // profile and memberId tell the app which Training it shows, for the portal's postMessage protocol.
  if (!library) body["memberId"] = who.user.memberId;

  return json(200, body);
};

// The cookie is cleared either way. There is nothing to revoke: the cookie is the session.
const logout: Handler = async (context) =>
  json(200, { ok: true }, { "Set-Cookie": clearedCookie(context.settings, isSecure(context.request)) });

/* ---------- the profile document ---------- */

const getData: Handler = async (context) => {
  const who = await signedIn(context);

  if (who === null) return notSignedIn();

  const doc = await context.store.readDocument(who.user.id);

  return json(200, { state: forClient(doc?.state ?? null), rev: doc?.rev ?? 0 });
};

// Asked every half minute while the app is open, and on every return to it: one small row.
const getRev: Handler = async (context) => {
  const session = await sessionOf(context.settings, context.request, context.nowMs);
  const head = session === null ? null : await context.store.revOf(session.uid);

  if (head === null) return notSignedIn();

  const body: JsonObject = { rev: head.rev };

  if (head.wid !== null) body["wid"] = head.wid;

  return json(200, body);
};

/** The one push scheduler Durable Object: rest timers and reminders. */
const scheduler = (env: TrainingEnv): PushSchedulerStub => env.SCHEDULER.get(env.SCHEDULER.idFromName("push-scheduler"));

/** Tells the scheduler `plans`; a failure is logged and leaves users.remind as it was, so the next save tries again. */
async function tellScheduler(context: ApiContext, user: UserRow, plans: ReminderPlan[]): Promise<void> {
  try {
    await scheduler(context.env).plan(user.id, plans);
    await context.store.setRemind(user.id, JSON.stringify(plans));
  } catch (error) {
    if (!(error instanceof Error)) throw error;

    console.error("reminder planning failed", user.id, error.message);
  }
}

/**
 * Tells the scheduler a Member's reminders, when their reminder settings are not what it was last
 * told (users.remind): most saves leave them alone and cost it nothing. A failure leaves the save
 * standing and the next save tries again.
 */
async function replan(context: ApiContext, user: UserRow, state: JsonObject): Promise<void> {
  const plans = remindersOf(state);

  if (JSON.stringify(plans) !== user.remind) await tellScheduler(context, user, plans);
}

/**
 * A new push subscription: reminders that found the Member with none were parked, not settled, so
 * they are planned again (a window still open is due now), whatever users.remind says.
 */
async function replanAfterSubscribe(context: ApiContext, user: UserRow): Promise<void> {
  const state = (await context.store.readDocument(user.id))?.state ?? null;

  if (state !== null) await tellScheduler(context, user, remindersOf(state));
}

function staffAudit(actor: Actor, areas: ReadonlyArray<string>, nowMs: number, path: string): AuditEntry[] {
  if (actor.kind !== "staff") return [];

  return areas.map((area) => ({ ts: nowMs, staffId: actor.id, staffName: actor.name, area, method: "PUT", path }));
}

async function putOnce(context: ApiContext, who: SignedIn, body: JsonObject, state: JsonObject): Promise<Response | null> {
  const doc = await context.store.readDocument(who.user.id);
  const rev = doc?.rev ?? 0;
  const cur = doc?.state ?? null;
  const wid = doc?.wid ?? null;

  // Another device wrote since this one read: the current document travels back with the 409.
  if (isConflict(body, rev, wid)) return json(409, { error: "conflict", rev, state: forClient(cur) });

  const next: JsonObject = JSON.parse(JSON.stringify(state));
  const commit = commitState(cur, next, { overRead: body["baseRev"] === rev, stamped: body["stamped"] === true, wid: context.wid() });

  if (!commit.ok) return json(400, { error: commit.error });

  // A staff write is recorded with the staff member, in the same transaction as the write itself.
  const audit = staffAudit(who.session.actor, changedAreas(forClient(cur), commit.next), context.nowMs, "/api/data");

  const landed = await context.store.writeDocument({
    userId: who.user.id,
    fromRev: rev,
    fromWid: wid,
    next: commit.next,
    rev: commit.storedRev,
    wid: commit.wid,
    lang: langOf(commit.next),
    nowMs: context.nowMs,
    audit,
  });

  if (!landed) return null;

  await replan(context, who.user, commit.next);

  return json(200, { ok: true, ts: commit.next["_ts"] ?? null, rev: commit.rev, wid: commit.wid });
}

const putData: Handler = async (context) => {
  const who = await signedIn(context);

  if (who === null) return notSignedIn();

  const read = await readBody(context.request);

  if (!read.ok) return read.response;

  const check = checkPutState(read.body["state"]);

  if (!check.ok) return json(400, { error: check.error });

  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const answer = await putOnce(context, who, read.body, check.state);

    if (answer !== null) return answer;
  }

  return json(503, { error: "busy, try again" });
};

/* ---------- push ---------- */

const publicKey: Handler = async (context) =>
  context.settings.vapid === null ? json(404, { error: "push is off" }) : json(200, { key: context.settings.vapid.publicKey });

const subscribe: Handler = async (context) => {
  const who = await signedIn(context);

  if (who === null) return notSignedIn();

  const read = await readBody(context.request);

  if (!read.ok) return read.response;

  const subscription = read.body["subscription"];
  const keys = isRecord(subscription) ? subscription["keys"] : undefined;
  const endpoint = isRecord(subscription) ? subscription["endpoint"] : undefined;
  const p256dh = isRecord(keys) ? keys["p256dh"] : undefined;
  const auth = isRecord(keys) ? keys["auth"] : undefined;

  if (!isText(endpoint) || !isText(p256dh) || !isText(auth)) return json(400, { error: "invalid subscription" });

  const bad = pushEndpointError(endpoint) ?? pushKeyError(p256dh) ?? pushKeyError(auth);

  if (bad !== null) return json(400, { error: bad });

  // A row filed under another account moves only for a caller that holds its keys (upstream).
  const held = await context.store.subByEndpoint(endpoint);

  if (held !== null && held.userId !== who.user.id && (held.p256dh !== p256dh || held.auth !== auth)) {
    return json(409, { error: "this subscription belongs to another account" });
  }

  const deviceId = deviceIdOf(isText(read.body["deviceId"]) ? read.body["deviceId"] : null);

  await context.store.putSub({ endpoint, userId: who.user.id, p256dh, auth, deviceId }, context.nowMs);
  await replanAfterSubscribe(context, who.user);

  return json(200, { ok: true });
};

const pushStatus: Handler = async (context) => {
  const who = await signedIn(context);

  if (who === null) return notSignedIn();

  const held = await context.store.subByEndpoint(context.url.searchParams.get("endpoint") ?? "");

  return json(200, held !== null && held.userId === who.user.id ? { subscribed: true, deviceId: held.deviceId } : { subscribed: false });
};

const unsubscribe: Handler = async (context) => {
  const who = await signedIn(context);

  if (who === null) return notSignedIn();

  const read = await readBody(context.request);

  if (!read.ok) return read.response;

  const endpoint = read.body["endpoint"];

  await context.store.removeSub(who.user.id, isText(endpoint) ? endpoint : "");

  return json(200, { ok: true });
};

const pushTest: Handler = async (context) => {
  const who = await signedIn(context);

  if (who === null) return notSignedIn();

  await sendPush(context.store, context.settings.vapid, { userId: who.user.id, deviceId: null }, testPush(who.user.lang));

  return json(200, { ok: true });
};


const restTimer: Handler = async (context) => {
  const who = await signedIn(context);

  if (who === null) return notSignedIn();

  const read = await readBody(context.request);

  if (!read.ok) return read.response;

  const raw = read.body["seconds"];
  const seconds = isFiniteNumber(raw) || isText(raw) ? Number(raw) : Number.NaN;

  if (!(seconds >= 1)) return json(400, { error: "seconds required" });

  const next = read.body["next"];

  await scheduler(context.env).schedule({
    userId: who.user.id,
    deviceId: deviceIdOf(isText(read.body["deviceId"]) ? read.body["deviceId"] : null),
    due: context.nowMs + Math.min(3600, Math.round(seconds)) * 1000,
    lang: who.user.lang,
    next: isText(next) ? cleanNext(next) : null,
  });

  return json(200, { ok: true });
};

const restTimerCancel: Handler = async (context) => {
  const who = await signedIn(context);

  if (who === null) return notSignedIn();

  const read = await readBody(context.request);

  if (!read.ok) return read.response;

  await scheduler(context.env).cancel(who.user.id, deviceIdOf(isText(read.body["deviceId"]) ? read.body["deviceId"] : null));

  return json(200, { ok: true });
};

// The live-workout heartbeat feeds upstream's admin dashboard and trainers, both off here: answered
// without storing anything (no D1 access), so the app's pings cost nothing but the request.
const activity: Handler = async (context) =>
  (await sessionOf(context.settings, context.request, context.nowMs)) === null ? notSignedIn() : json(200, { ok: true });

/* ---------- Pump It: staff changes and the Template library ---------- */

const staffChanges: Handler = async (context) => {
  const who = await signedIn(context);

  if (who === null) return notSignedIn();

  const changes = await context.store.staffChanges(who.user.id);

  return json(200, { changes: changes.map((change) => ({ ts: change.ts, staff: change.staff, area: change.area })) });
};

const templates: Handler = async (context) => {
  const who = await signedIn(context);

  if (who === null) return notSignedIn();

  if (who.session.actor.kind !== "staff") return json(403, { error: "staff only" });

  const library = await context.store.userByMember(LIBRARY_ID);
  const doc = library === null ? null : await context.store.readDocument(library.id);

  return json(200, buildTemplates(doc?.state ?? null, await context.store.listPlans()));
};

/** The signed-in staff member of a library session, or the refusal. */
async function libraryWriter(context: ApiContext): Promise<{ readonly who: SignedIn; readonly actor: Actor } | Response> {
  const who = await signedIn(context);

  if (who === null) return notSignedIn();

  if (who.session.actor.kind !== "staff" || who.user.memberId !== LIBRARY_ID) return json(403, { error: "only in the Template library" });

  return { who, actor: who.session.actor };
}

async function planAudit(context: ApiContext, who: SignedIn, method: string, path: string): Promise<void> {
  const actor = who.session.actor;

  if (actor.kind !== "staff") return;

  // Recorded before the write and awaited: no record, no change.
  await context.store.addStaffAudit(who.user.id, { ts: context.nowMs, staffId: actor.id, staffName: actor.name, area: "Weekly plan templates", method, path });
}

async function checkedPlan(context: ApiContext, who: SignedIn, partial: boolean): Promise<Plan | Response> {
  const read = await readBody(context.request);

  if (!read.ok) return read.response;

  const doc = await context.store.readDocument(who.user.id);
  const checked = validatePlan(read.body, routineIdsOf(doc?.state ?? null), partial);

  if (!checked.ok) return json(400, { error: checked.error });

  return { id: "", name: checked.plan.name ?? "", note: checked.plan.note ?? "", week: checked.plan.week ?? {} };
}

function newPlanId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));

  return `P-${btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_")}`;
}

const createPlan: Handler = async (context) => {
  const writer = await libraryWriter(context);

  if (writer instanceof Response) return writer;

  const checked = await checkedPlan(context, writer.who, false);

  if (checked instanceof Response) return checked;

  const plan: Plan = { ...checked, id: newPlanId() };

  await planAudit(context, writer.who, "POST", "/api/pumpit/templates/plans");
  await context.store.savePlan(plan, context.nowMs);

  return json(200, { plan: publicPlan(plan) });
};

/** The plan id in the path; "" (never a plan id, so a 404) when its percent-escapes are malformed. */
function planIdOf(context: ApiContext): string {
  try {
    return decodeURIComponent(context.url.pathname.split("/").at(-1) ?? "");
  } catch (error) {
    if (!(error instanceof URIError)) throw error;

    return "";
  }
}

const updatePlan: Handler = async (context) => {
  const writer = await libraryWriter(context);

  if (writer instanceof Response) return writer;

  const id = planIdOf(context);
  const current = isPlanId(id) ? await context.store.getPlan(id) : null;

  if (current === null) return json(404, { error: "not found" });

  const read = await readBody(context.request.clone());

  if (!read.ok) return read.response;

  const checked = await checkedPlan(context, writer.who, true);

  if (checked instanceof Response) return checked;

  // A PUT is partial: only the fields it carries change.
  const plan: Plan = {
    id: current.id,
    name: read.body["name"] === undefined ? current.name : checked.name,
    note: read.body["note"] === undefined ? current.note : checked.note,
    week: read.body["week"] === undefined ? current.week : checked.week,
  };

  await planAudit(context, writer.who, "PUT", `/api/pumpit/templates/plans/${current.id}`);
  await context.store.savePlan(plan, context.nowMs);

  return json(200, { plan: publicPlan(plan) });
};

const deletePlan: Handler = async (context) => {
  const writer = await libraryWriter(context);

  if (writer instanceof Response) return writer;

  const id = planIdOf(context);

  if (!isPlanId(id) || (await context.store.getPlan(id)) === null) return json(404, { error: "not found" });

  await planAudit(context, writer.who, "DELETE", `/api/pumpit/templates/plans/${id}`);
  await context.store.deletePlan(id);

  return json(200, { ok: true });
};

/* ---------- dispatch ---------- */

const ROUTES = new Map<string, Handler>([
  ["GET /api/health", async () => json(200, { ok: true })],
  ["GET /api/config", config],
  ["GET /api/me", me],
  ["POST /api/logout", logout],
  ["GET /api/data", getData],
  ["GET /api/data/rev", getRev],
  ["PUT /api/data", putData],
  ["GET /api/push/public-key", publicKey],
  ["POST /api/push/subscribe", subscribe],
  ["GET /api/push/status", pushStatus],
  ["POST /api/push/unsubscribe", unsubscribe],
  ["POST /api/push/test", pushTest],
  ["POST /api/push/rest-timer", restTimer],
  ["POST /api/push/rest-timer/cancel", restTimerCancel],
  ["POST /api/activity", activity],
  ["GET /api/pumpit/staff-changes", staffChanges],
  ["GET /api/pumpit/templates", templates],
  ["POST /api/pumpit/templates/plans", createPlan],
  ["PUT /api/pumpit/templates/plans/:id", updatePlan],
  ["DELETE /api/pumpit/templates/plans/:id", deletePlan],
]);

const PLAN_PATH = /^\/api\/pumpit\/templates\/plans\/[^/]+$/;

/** Sec-Fetch-Site is set by the browser and no page can forge it; without it, the Origin must be ours. */
export function crossOrigin(request: Request, settings: Settings): boolean {
  if (request.method === "GET" || request.method === "HEAD") return false;

  const site = request.headers.get("sec-fetch-site");

  if (site !== null) return site !== "same-origin" && site !== "none";

  const origin = request.headers.get("origin");

  if (origin === null) return false;

  const bare = origin.replace(/\/+$/, "");

  return bare !== new URL(request.url).origin && !settings.origins.includes(bare);
}

/** `path` is the pathname with the base path taken off ("/api/me"), so the keys stay upstream's. */
export async function handleApi(context: ApiContext, path: string): Promise<Response> {
  const method = context.request.method;
  const key = `${method} ${PLAN_PATH.test(path) ? "/api/pumpit/templates/plans/:id" : path}`;
  const handler = ROUTES.get(key);

  if (handler === undefined) return json(404, { error: "not found" });

  if (crossOrigin(context.request, context.settings)) {
    console.warn("refused cross-origin", key, context.request.headers.get("origin"));

    return json(403, { error: "cross-origin request refused" });
  }

  if (STAFF_REFUSED.has(key)) {
    const session = await sessionOf(context.settings, context.request, context.nowMs);

    if (session?.actor.kind === "staff") return json(403, { error: "not available in a staff session" });
  }

  return handler(context);
}
