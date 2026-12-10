// A tiny browser stand-in: one cookie jar per session, redirects never followed (the handoff's 303
// is the thing being checked), JSON in and out.

import { parseJson } from "../../src/worker/json.ts";
import type { JsonValue } from "../../src/worker/json.ts";

export interface Answer {
  readonly status: number;
  readonly location: string | null;
  readonly setCookie: string | null;
  readonly contentType: string;
  readonly headers: Headers;
  readonly text: string;
  readonly json: JsonValue | undefined;
}

export interface Client {
  readonly cookie: () => string | null;
  readonly request: (method: string, path: string, init?: { readonly body?: string; readonly headers?: Record<string, string> }) => Promise<Answer>;
  readonly get: (path: string) => Promise<Answer>;
  readonly send: (method: "POST" | "PUT" | "DELETE", path: string, body: JsonValue) => Promise<Answer>;
  /** POST <base>/pumpit/handoff as the portal would: the token as a form field, the portal header set. */
  readonly handoff: (token: string, portal: string) => Promise<Answer>;
}

export function newClient(origin: string, base: string): Client {
  let cookie: string | null = null;

  const request: Client["request"] = async (method, path, init = {}) => {
    const headers = new Headers(init.headers);

    if (cookie !== null) headers.set("cookie", cookie);

    const response = await fetch(`${origin}${base}${path}`, { method, headers, body: init.body ?? null, redirect: "manual" });
    const setCookie = response.headers.get("set-cookie");
    const text = await response.text();

    // Name=value only; Max-Age=0 clears, as a browser would.
    if (setCookie !== null) cookie = /Max-Age=0/i.test(setCookie) ? null : (setCookie.split(";")[0] ?? null);

    return { status: response.status, location: response.headers.get("location"), setCookie, contentType: response.headers.get("content-type") ?? "", headers: response.headers, text, json: parseJson(text) };
  };

  return {
    cookie: () => cookie,
    request,
    get: (path) => request("GET", path),
    send: (method, path, body) => request(method, path, { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    handoff: (token, portal) =>
      request("POST", "/pumpit/handoff", {
        body: new URLSearchParams({ token }).toString(),
        headers: { "content-type": "application/x-www-form-urlencoded", "x-pumpit-portal": portal },
      }),
  };
}
