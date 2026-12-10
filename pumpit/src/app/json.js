// Pump It: the checks the portal's messages and /api/me answers go through before anything is
// trusted. The same two guards the Worker uses (src/worker/json.ts): no `typeof`, which would only
// narrow a representation, but "is this value its own string / object form".

/** A string, including the empty one. */
export const isText = value => String(value) === value

/** A plain object or array-free record: not null, not an array. */
export const isRecord = value => value !== null && value !== undefined && !Array.isArray(value) && Object(value) === value
