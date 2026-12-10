// The rest-timer book the scheduler Durable Object keeps: one job per user and device, the earliest
// due time for the single alarm, and jobs taken once.

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue, SQLOutputValue } from "node:sqlite";
import { test } from "node:test";

import { RestTimerBook } from "../../src/worker/rest-timers.ts";
import type { JobSql } from "../../src/worker/rest-timers.ts";

/** A cell as the Durable Object's SQL storage would give it: text or null is all the book reads. */
const cell = (value: SQLOutputValue): string | null => (value === null || value instanceof Uint8Array ? null : String(value));

function sqlOf(db: DatabaseSync): JobSql {
  return {
    exec: (query: string, ...bindings: ReadonlyArray<SQLInputValue>) => {
      const statement = db.prepare(query);

      if (statement.columns().length === 0) {
        statement.run(...bindings);

        return { toArray: () => [] };
      }

      const rows = statement.all(...bindings);

      return { toArray: () => rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, cell(value)]))) };
    },
  };
}

const job = (userId: string, deviceId: string | null, due: number) => ({ userId, deviceId, due, lang: "en", next: null });

test("one job per user and device; the alarm goes to the earliest", () => {
  const book = new RestTimerBook(sqlOf(new DatabaseSync(":memory:")));

  assert.equal(book.nextDue(), null);

  book.schedule(job("u1", "d1", 3000));
  book.schedule(job("u1", "d1", 2000));
  book.schedule(job("u2", null, 5000));

  assert.equal(book.nextDue(), 2000);
  assert.deepEqual(
    book.takeDue(2500, 100).map((taken) => taken.userId),
    ["u1"],
  );
  assert.equal(book.nextDue(), 5000);
  assert.deepEqual(book.takeDue(2500, 100), []);
});

test("cancel: one device, or every job of an older client that sends none", () => {
  const book = new RestTimerBook(sqlOf(new DatabaseSync(":memory:")));

  book.schedule(job("u1", "d1", 1000));
  book.schedule(job("u1", "d2", 1000));
  book.cancel("u1", "d1");

  assert.deepEqual(
    book.takeDue(5000, 100).map((taken) => taken.deviceId),
    ["d2"],
  );

  book.schedule(job("u1", "d1", 1000));
  book.schedule(job("u1", "d2", 1000));
  book.cancel("u1", null);

  assert.equal(book.nextDue(), null);
});

test("a user keeps at most eight pending timers", () => {
  const book = new RestTimerBook(sqlOf(new DatabaseSync(":memory:")));

  for (let index = 0; index < 12; index += 1) book.schedule(job("u1", `device-${index}`, 1000 + index));

  assert.equal(book.takeDue(10_000, 100).length, 8);
});
