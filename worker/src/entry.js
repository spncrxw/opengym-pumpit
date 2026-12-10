/* The Worker's real entry point (wrangler `main`). The Durable Object class is re-exported here
   rather than from index.js because user-do.js imports `cloudflare:workers`, which plain Node
   cannot load — and the node:test suites import index.js directly. */
export { default } from './index.js'
export { RestTimer } from './user-do.js'
