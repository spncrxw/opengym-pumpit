// Stand-ins for the Worker's bindings under node:test: D1 over node:sqlite with the real migrations,
// the assets directory as a map, and the rest-timer scheduler as a list of calls.

import { createHmac, randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLOutputValue, StatementSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { fetchTraining } from "../../src/worker/app.ts";
import type { PushSchedulerNamespace, SqlDatabase, SqlResult, SqlStatement, SqlValue } from "../../src/worker/bindings.ts";
import type { TrainingEnv } from "../../src/worker/env.ts";
import { isRecord, parseJson } from "../../src/worker/json.ts";
import type { JsonObject } from "../../src/worker/json.ts";
import type { ReminderPlan } from "../../src/worker/reminders.ts";
import type { RestJob } from "../../src/worker/rest-timers.ts";

export const HANDOFF_SECRET = "test-handoff-secret-not-real";

export const MEMBER_HOST = "https://members-dev.pumpit.ca";

export const STAFF_HOST = "https://staff-dev.pumpit.ca";

export type Row = Record<string, SQLOutputValue>;

const MIGRATIONS = fileURLToPath(new URL("../../migrations/", import.meta.url).href);

class FakeStatement implements SqlStatement {
  readonly #db: DatabaseSync;
  readonly #sql: string;
  readonly #args: ReadonlyArray<SqlValue>;

  constructor(db: DatabaseSync, sql: string, args: ReadonlyArray<SqlValue> = []) {
    this.#db = db;
    this.#sql = sql;
    this.#args = args;
  }

  bind(...args: SqlValue[]): FakeStatement {
    return new FakeStatement(this.#db, this.#sql, args);
  }

  #prepared(): StatementSync {
    return this.#db.prepare(this.#sql);
  }

  async first<Columns>(): Promise<Columns | null> {
    const row = this.#prepared().get(...this.#args);

    // SAFETY: as with D1, the caller names the row shape its own SELECT produces (store.ts).
    return row === undefined ? null : (row as Columns);
  }

  async all<Columns>(): Promise<SqlResult<Columns>> {
    return this.answer<Columns>();
  }

  async run<Columns>(): Promise<SqlResult<Columns>> {
    return this.answer<Columns>();
  }

  /** What D1 gives back: the rows of a query, or the change count of anything else. */
  answer<Columns>(): SqlResult<Columns> {
    const statement = this.#prepared();

    if (statement.columns().length === 0) return { results: [], meta: { changes: Number(statement.run(...this.#args).changes) } };

    // SAFETY: as with D1, the caller names the row shape its own SELECT produces (store.ts).
    const results = statement.all(...this.#args) as Columns[];

    return { results, meta: { changes: 0 } };
  }
}

/** D1 over an in-memory node:sqlite database, migrated. `raw` is the database itself, for assertions. */
export class FakeD1 implements SqlDatabase {
  readonly raw = new DatabaseSync(":memory:");

  constructor() {
    for (const file of readdirSync(MIGRATIONS).toSorted()) this.raw.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }

  prepare(sql: string): FakeStatement {
    return new FakeStatement(this.raw, sql);
  }

  /** As D1: every statement in one transaction, all or nothing. */
  async batch<Columns>(statements: SqlStatement[]): Promise<Array<SqlResult<Columns>>> {
    const mine = statements.filter((statement): statement is FakeStatement => statement instanceof FakeStatement);

    this.raw.exec("BEGIN");

    try {
      const answers = mine.map((statement) => statement.answer<Columns>());

      this.raw.exec("COMMIT");

      return answers;
    } catch (error) {
      this.raw.exec("ROLLBACK");

      throw error;
    }
  }

  count(table: string): number {
    return Number(this.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.["n"] ?? 0);
  }

  rows(sql: string, ...args: SqlValue[]): Row[] {
    return this.raw.prepare(sql).all(...args);
  }
}

/** A call the Worker made to the push scheduler. */
export interface RestCall {
  readonly kind: "schedule" | "cancel" | "plan";
  readonly plans?: ReminderPlan[];
  readonly job?: RestJob;
  readonly userId?: string;
  readonly deviceId?: string | null;
}

export interface Harness {
  readonly env: TrainingEnv;
  readonly db: FakeD1;
  readonly restCalls: RestCall[];
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
}

const INDEX = "<!doctype html><html><head><script>window.boot=1</script></head><body></body></html>";

/** The built app as the assets layer serves it: under /opengym/ (assets.base_path), nothing else. */
const FILES = new Map([
  ["/opengym/index.html", INDEX],
  ["/opengym/assets/app.js", "console.log('app')"],
  ["/opengym/exercise-media/still/0001.webp", "still"],
]);

function assetAnswer(request: Request): Response {
  const path = new URL(request.url).pathname;

  if (path === "/opengym/index.html") return new Response(null, { status: 307, headers: { location: "/opengym/" } });

  const file = path === "/opengym/" ? "/opengym/index.html" : path;
  const body = FILES.get(file);

  // not_found_handling "none".
  if (body === undefined) return new Response("Not Found", { status: 404 });

  return new Response(body, { headers: { "content-type": file.endsWith(".html") ? "text/html; charset=utf-8" : "text/plain" } });
}

const fakeAssets: Fetcher = {
  fetch: async (input, init) => assetAnswer(new Request(input, init)),
  connect: () => {
    throw new Error("the fake assets take no sockets");
  },
};

const shellFallbackAssets: Fetcher = {
  fetch: async (input, init) => {
    const answer = assetAnswer(new Request(input, init));

    return answer.status === 404 ? assetAnswer(new Request(new URL("/opengym/", new Request(input).url))) : answer;
  },
  connect: fakeAssets.connect,
};

function fakeScheduler(restCalls: RestCall[]): PushSchedulerNamespace {
  const scheduler = {
    schedule: async (job: RestJob) => {
      restCalls.push({ kind: "schedule", job });
    },
    cancel: async (userId: string, deviceId: string | null) => {
      restCalls.push({ kind: "cancel", userId, deviceId });
    },
    plan: async (userId: string, plans: ReminderPlan[]) => {
      restCalls.push({ kind: "plan", userId, plans });
    },
  };

  return {
    idFromName: (name: string) => ({ name, toString: () => name, equals: (other: DurableObjectId) => other.name === name }),
    get: () => scheduler,
  };
}

export interface Vars {
  /** An assets layer that answers the app shell for a file it lacks (not_found_handling "single-page-app"). */
  readonly shellFallback?: boolean;
  readonly MEDIA?: string;
  readonly SESSION_SECRET?: string;
  readonly TRAINING_HANDOFF_SECRET?: string;
}

/** A Worker environment over fresh fakes; `vars` overrides any var or secret. */
export function harness(vars: Vars = {}): Harness {
  const db = new FakeD1();
  const restCalls: RestCall[] = [];

  const env: TrainingEnv = {
    DB: db,
    ASSETS: vars.shellFallback === true ? shellFallbackAssets : fakeAssets,
    SCHEDULER: fakeScheduler(restCalls),
    SESSION_SECRET: vars.SESSION_SECRET ?? "session-secret-for-tests",
    TRAINING_HANDOFF_SECRET: vars.TRAINING_HANDOFF_SECRET ?? HANDOFF_SECRET,
    BASE_PATH: "/opengym",
    MEDIA: vars.MEDIA ?? "on",
    ORIGINS: `${MEMBER_HOST},${STAFF_HOST}`,
  };

  return { env, db, restCalls, fetch: async (url, init) => fetchTraining(new Request(url, init), env) };
}

const base64url = (text: string): string => Buffer.from(text).toString("base64url");

export interface MintOptions {
  readonly secret?: string;
  readonly header?: JsonObject;
  readonly nowMs?: number;
}

/** Claims to put in a token; one set to undefined is left out. */
export type Claims = Readonly<Record<string, string | number | JsonObject | undefined>>;

/** A handoff token as pumpit-api mints it; `over` replaces claims. */
export function mint(over: Claims = {}, options: MintOptions = {}): string {
  const iat = Math.floor((options.nowMs ?? Date.now()) / 1000);

  const claims = {
    iss: "pumpit-api",
    aud: "opengym",
    sub: "M-TRAINSTF",
    name: "Mia Member",
    portal: "member",
    iat,
    exp: iat + 60,
    jti: randomBytes(16).toString("base64url"),
    ...over,
  };

  const present = Object.fromEntries(Object.entries(claims).filter((entry) => entry[1] !== undefined));
  const signing = `${base64url(JSON.stringify(options.header ?? { alg: "HS256", typ: "JWT" }))}.${base64url(JSON.stringify(present))}`;

  const signature = createHmac("sha256", options.secret ?? HANDOFF_SECRET)
    .update(signing)
    .digest("base64url");

  return `${signing}.${signature}`;
}

export const STAFF = { id: "S-1", name: "Sam Staff" };

export function staffToken(over: Claims = {}): string {
  return mint({ portal: "staff", staff: STAFF, ...over });
}

export function libraryToken(): string {
  return mint({ portal: "staff", staff: STAFF, sub: "LIBRARY", name: "Template library", profile: "library" });
}

export interface HandoffOptions {
  readonly portal?: string | null;
  readonly host?: string;
  readonly type?: string;
  /** Extra request headers (Sec-Fetch-Site, Origin, Content-Length). */
  readonly headers?: Readonly<Record<string, string>>;
}

export function postHandoff(h: Harness, token: string, options: HandoffOptions = {}): Promise<Response> {
  const headers = new Headers({ "content-type": options.type ?? "application/x-www-form-urlencoded" });
  const portal = options.portal === undefined ? "member" : options.portal;

  if (portal !== null) headers.set("x-pumpit-portal", portal);

  Object.entries(options.headers ?? {}).forEach(([name, value]) => headers.set(name, value));

  return h.fetch(`${options.host ?? MEMBER_HOST}/opengym/pumpit/handoff`, { method: "POST", headers, body: `token=${encodeURIComponent(token)}` });
}

export const reasonOf = (response: Response): string | null => new URL(response.headers.get("location") ?? "", MEMBER_HOST).searchParams.get("reason");

/** The `name=value` part of the Set-Cookie header. */
export const cookieOf = (response: Response): string => (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

/** A signed-in session's cookie, for `portal`. */
export async function signIn(h: Harness, token: string = mint(), portal = "member"): Promise<string> {
  const response = await postHandoff(h, token, { portal, host: portal === "staff" ? STAFF_HOST : MEMBER_HOST });

  if (response.status !== 303 || reasonOf(response) !== null) throw new Error(`handoff refused: ${response.headers.get("location") ?? ""}`);

  return cookieOf(response);
}

/** A same-origin API call, as the app makes it. */
export function call(h: Harness, method: string, path: string, cookie: string | null, body?: JsonObject, host = MEMBER_HOST): Promise<Response> {
  const headers = new Headers({ "sec-fetch-site": "same-origin" });

  if (cookie !== null) headers.set("cookie", cookie);

  if (body !== undefined) headers.set("content-type", "application/json");

  return h.fetch(`${host}/opengym${path}`, { method, headers, body: body === undefined ? null : JSON.stringify(body) });
}

/** A response's JSON body, which must be an object. */
export async function jsonOf(response: Response): Promise<JsonObject> {
  const value = parseJson(await response.text());

  if (!isRecord(value)) throw new Error(`not a JSON object (${response.status})`);

  return value;
}
