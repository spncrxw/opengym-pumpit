// The parts of the Worker's bindings it uses, as interfaces of its own: Cloudflare's D1Database and
// Durable Object namespace satisfy them, and so do the node:test fakes, without a cast.

import type { ReminderPlan } from "./reminders.ts";
import type { RestJob } from "./rest-timers.ts";

export type SqlValue = string | number | null;

export interface SqlResult<Row> {
  readonly results: Row[];
  readonly meta: { readonly changes: number };
}

export interface SqlStatement {
  bind(...values: SqlValue[]): SqlStatement;
  first<Row>(): Promise<Row | null>;
  all<Row>(): Promise<SqlResult<Row>>;
  run<Row>(): Promise<SqlResult<Row>>;
}

/** D1, as store.ts uses it: `batch` runs its statements in one transaction. */
export interface SqlDatabase {
  prepare(query: string): SqlStatement;
  batch<Row>(statements: SqlStatement[]): Promise<Array<SqlResult<Row>>>;
}

/** The push scheduler Durable Object's RPC methods (scheduler.ts). */
export interface PushSchedulerStub {
  schedule(job: RestJob): Promise<void>;
  cancel(userId: string, deviceId: string | null): Promise<void>;
  plan(userId: string, plans: ReminderPlan[]): Promise<void>;
}

export interface PushSchedulerNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): PushSchedulerStub;
}
