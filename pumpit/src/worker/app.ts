// The Worker's front door: everything under BASE_PATH (/opengym), nothing outside it. The handoff
// and the signed-out page are Pump It's; /api is api.ts; everything else is the built app, from the
// static assets binding (run_worker_first sends every request here first).

import { handleApi, json } from "./api.ts";
import { settingsOf } from "./env.ts";
import type { Settings, TrainingEnv } from "./env.ts";
import { actorOf, base64urlOf, verifyHandoffToken } from "./handoff.ts";
import type { Refusal } from "./handoff.ts";
import { inlineScriptHashes, signedOutPage, withMediaMeta, withSecurityHeaders } from "./pages.ts";
import { isSecure, sessionCookie } from "./session.ts";
import { Store } from "./store.ts";

/** A handoff is one small form field. */
const MAX_FORM = 8 * 1024;

/** How long past its expiry a burned jti is kept: the token's own skew allowance, twice. */
const JTI_KEEP_MS = 60_000;

const MEDIA_PREFIX = "/exercise-media/";

const notFound = (): Response => json(404, { error: "not found" });

const randomId = (bytes: number): string => base64urlOf(crypto.getRandomValues(new Uint8Array(bytes)));

function redirect(location: string, headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store", ...headers } });
}

/**
 * POST <base>/pumpit/handoff: the only way into a session. Every failure is the same 303 to the
 * signed-out page, with a reason from a fixed list and nothing else about what went wrong.
 */
export async function handoff(request: Request, env: TrainingEnv, settings: Settings, nowMs: number): Promise<Response> {
  const fail = (reason: Refusal): Response => redirect(`${settings.basePath}/pumpit/signed-out?reason=${reason}`);
  const type = (request.headers.get("content-type") ?? "").toLowerCase();

  if (!type.startsWith("application/x-www-form-urlencoded")) return fail("invalid");

  const text = await request.text();

  if (text.length > MAX_FORM) return fail("invalid");

  // pumpit-master deletes any client-sent copy and sets this from the host it chose; without it
  // (or with anything else) the request did not come through a portal.
  const portal = request.headers.get("x-pumpit-portal") ?? "";
  const checked = await verifyHandoffToken(new URLSearchParams(text).get("token"), settings.handoffSecret, portal, nowMs);

  if (!checked.ok) return fail(checked.reason);

  const { claims } = checked;
  const store = new Store(env.DB);

  // Burned after every check has passed, so a refused token cannot be used up by someone else, and
  // before any user is touched, so a replay creates nothing.
  if (!(await store.burnJti(claims.jti, claims.exp * 1000 + JTI_KEEP_MS, nowMs))) return fail("replayed");

  const user = await store.upsertMemberUser(claims.sub, claims.name === "" ? "Member" : claims.name, randomId(12), nowMs);

  if (user === null) return fail("invalid");

  const cookie = await sessionCookie(settings, { uid: user.id, actor: actorOf(claims) }, isSecure(request), nowMs);

  return redirect(`${settings.basePath}/`, { "Set-Cookie": cookie });
}

/** The app's document with the media switch in it, and the CSP hashes its inline script needs. */
async function appDocument(response: Response, settings: Settings): Promise<{ readonly response: Response; readonly hashes: string[] }> {
  const html = await response.text();
  const headers = new Headers(response.headers);

  headers.delete("content-length");
  headers.delete("etag");
  headers.set("Cache-Control", "no-cache");

  return {
    response: new Response(withMediaMeta(html, settings.media), { status: response.status, headers }),
    hashes: await inlineScriptHashes(html),
  };
}

async function asset(request: Request, env: TrainingEnv, settings: Settings, rel: string): Promise<{ readonly response: Response; readonly hashes: string[] }> {
  // MEDIA=off: no stills or clips are served at all.
  if (!settings.media && rel.startsWith(MEDIA_PREFIX)) return { response: notFound(), hashes: [] };

  // The assets binding knows nothing of the prefix: the request is re-aimed at the unprefixed path.
  const inner = new URL(request.url);

  inner.pathname = rel;

  const answer = await env.ASSETS.fetch(new Request(inner, request));
  const location = answer.headers.get("location");

  // An asset redirect (/index.html -> /) carries an unprefixed Location: the prefix goes back on.
  if (location !== null && location.startsWith("/")) {
    const out = new Response(answer.body, answer);

    out.headers.set("Location", `${settings.basePath}${location}`);

    return { response: out, hashes: [] };
  }

  const html = (answer.headers.get("content-type") ?? "").startsWith("text/html");

  return html && answer.ok && request.method === "GET" ? appDocument(answer, settings) : { response: answer, hashes: [] };
}

async function route(request: Request, env: TrainingEnv): Promise<{ readonly response: Response; readonly hashes: string[] }> {
  const settings = settingsOf(env);
  const url = new URL(request.url);
  const base = settings.basePath;
  const path = url.pathname;
  const plain = (response: Response) => ({ response, hashes: [] });

  if (base !== "" && path !== base && !path.startsWith(`${base}/`)) return plain(notFound());

  if (base !== "" && path === base) return plain(redirect(`${base}/${url.search}`));

  if (settings.sessionSecret === "") {
    console.error("SESSION_SECRET is not set: every session would be forgeable. Refusing.");

    return plain(json(500, { error: "server misconfigured" }));
  }

  const rel = path.slice(base.length);
  const nowMs = Date.now();

  if (rel === "/pumpit/handoff") return plain(request.method === "POST" ? await handoff(request, env, settings, nowMs) : notFound());

  if (rel === "/pumpit/signed-out") return plain(request.method === "GET" ? signedOutPage() : notFound());

  if (rel.startsWith("/api/")) {
    const store = new Store(env.DB);
    const wid = () => randomId(9);

    return plain(await handleApi({ env, settings, store, request, url, nowMs, wid }, rel));
  }

  if (request.method !== "GET" && request.method !== "HEAD") return plain(notFound());

  return asset(request, env, settings, rel);
}

export async function fetchTraining(request: Request, env: TrainingEnv): Promise<Response> {
  try {
    const { response, hashes } = await route(request, env);

    return withSecurityHeaders(response, hashes);
  } catch (error) {
    console.error("unhandled", error);

    return withSecurityHeaders(json(500, { error: "server error" }));
  }
}
