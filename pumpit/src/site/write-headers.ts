// Writes the _headers file into the built app (npm run build, after the frontend build and the media).
//   node src/site/write-headers.ts

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { headersFile } from "./headers.ts";

const target = fileURLToPath(new URL("../../../upstream/frontend/dist/_headers", import.meta.url).href);

writeFileSync(target, headersFile("/opengym"));

console.log(`wrote ${target}`);
