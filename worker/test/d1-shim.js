/* A just-enough D1 over node:sqlite, so the Worker's own code (store.js, index.js) runs under
   node:test against the real migrations. Implements prepare/bind/first/all/run and batch. */
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'

export function makeDb() {
  const db = new DatabaseSync(':memory:')
  const dir = new URL('../migrations/', import.meta.url)
  for (const f of fs.readdirSync(dir).sort()) db.exec(fs.readFileSync(new URL(f, dir), 'utf8'))
  const stmt = sql => {
    let args = []
    const s = {
      bind(...a) {
        args = a
        return s
      },
      async first() {
        return db.prepare(sql).get(...args) ?? null
      },
      async all() {
        return { results: db.prepare(sql).all(...args) }
      },
      async run() {
        const r = db.prepare(sql).run(...args)
        return { success: true, meta: { changes: Number(r.changes) } }
      }
    }
    return s
  }
  return {
    raw: db,
    prepare: stmt,
    async batch(list) {
      const out = []
      for (const s of list) out.push(await s.run())
      return out
    }
  }
}
