// @vitest-environment node
/* public/sw.js in Pump It Training: the handoff and the signed-out page (…/pumpit/…) and every API
   path stay out of the cache, so one Member's session or profile is never handed to the next
   person on the device. Evaluated as-is against a minimal worker environment, as upstream's
   sw-subpath test does. */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SW = readFileSync(fileURLToPath(new URL('../../../upstream/frontend/public/sw.js', import.meta.url)), 'utf8')

// A Request carries its url; the worker also passes bare url strings.
const keyOf = request => request.url ?? request

function worker(scriptUrl) {
  const handlers = {}
  const store = new Map()

  const cache = {
    put: async (request, response) => {
      store.set(keyOf(request), response)
    },
    match: async request => store.get(keyOf(request)),
    add: async () => {}
  }

  const env = {
    self: { addEventListener: (type, handler) => { handlers[type] = handler }, skipWaiting: () => {}, clients: { claim: () => {} }, registration: {} },
    caches: { open: async () => cache, keys: async () => [], delete: async () => true, match: async request => store.get(keyOf(request)) },
    location: new URL(scriptUrl),
    store
  }

  const fetchStub = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  new Function('self', 'caches', 'fetch', 'location', SW)(env.self, env.caches, fetchStub, env.location)
  env.get = async (url, method = 'GET') => {
    let responded = null
    handlers.fetch({ request: { url, method, mode: 'cors' }, respondWith: promise => { responded = promise } })

    if (!responded) return { intercepted: false }
    await responded
    await new Promise(resolve => setTimeout(resolve, 5)) // the cache.put runs after the response is handed over

    return { intercepted: true }
  }

  env.handlers = handlers

  return env
}

const BASE = 'https://members.pumpit.ca/opengym/'

describe('the service worker in Pump It Training', () => {
  it('never touches the API, the handoff or the signed-out page', async () => {
    const env = worker(BASE + 'sw.js')

    for (const path of ['api/data', 'api/me', 'api/pumpit/templates', 'pumpit/handoff', 'pumpit/signed-out?reason=expired', 'pumpit/signed-out']) {
      expect((await env.get(BASE + path)).intercepted, path).toBe(false)
    }

    expect(env.store.size).toBe(0)
  })

  it('still serves the app itself', async () => {
    const env = worker(BASE + 'sw.js')
    expect((await env.get(BASE + 'manifest.json')).intercepted).toBe(true)
  })

  it('its build cache is its own, and a notification carries the Pump It name', () => {
    expect(SW).toMatch(/const CACHE = 'pumpit-training-rt-__BUILD__'/)
    expect(SW).toContain("data.title || 'Pump It Training'")
  })
})
