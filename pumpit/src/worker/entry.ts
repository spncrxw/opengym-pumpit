// The Worker's module: the fetch handler and the push scheduler's Durable Object class. No
// cron: nothing runs unless a request or the scheduler's one alarm asks for it.

import { fetchTraining } from "./app.ts";
import type { TrainingEnv } from "./env.ts";

export { PushScheduler } from "./scheduler.ts";

export default {
  fetch: (request, env) => fetchTraining(request, env),
} satisfies ExportedHandler<TrainingEnv>;
