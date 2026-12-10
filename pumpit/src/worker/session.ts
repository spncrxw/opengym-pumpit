// The session cookie: `uid:exp:actor`, HMAC-SHA256 signed with SESSION_SECRET. The actor says who is
// driving the session ("m" the Member, or "s<base64url JSON>" a Pump It staff member) and, being
// inside the MAC, cannot be changed by the browser. Cookie `__Secure-gymsid` (plain `gymsid` on
// http localhost), `Path=/opengym; HttpOnly; SameSite=Lax` (R210).

import { base64urlOf, bytesOfBase64url } from "./handoff.ts";
import type { Actor } from "./handoff.ts";
import { isRecord, isShortText, parseJson } from "./json.ts";
import type { Settings } from "./env.ts";

export interface Session {
  readonly uid: string;
  readonly actor: Actor;
}

const encoder = new TextEncoder();

export function cookieName(secure: boolean): string {
  return secure ? "__Secure-gymsid" : "gymsid";
}

/** Secure everywhere but plain-http local development. */
export function isSecure(request: Request): boolean {
  return new URL(request.url).protocol === "https:";
}

export function encodeActor(actor: Actor): string {
  if (actor.kind !== "staff") return "m";

  return `s${base64urlOf(encoder.encode(JSON.stringify({ id: actor.id, name: actor.name })))}`;
}

export function decodeActor(text: string): Actor | null {
  if (text === "m") return { kind: "member" };

  const bytes = text.startsWith("s") ? bytesOfBase64url(text.slice(1)) : null;
  const value = bytes === null ? undefined : parseJson(new TextDecoder().decode(bytes));

  if (!isRecord(value)) return null;

  const id = value["id"];
  const name = value["name"];

  return isShortText(id, 64) && isShortText(name, 120) ? { kind: "staff", id, name } : null;
}

async function macOf(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);

  return base64urlOf(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payload))));
}

async function macHolds(secret: string, payload: string, mac: string): Promise<boolean> {
  const signature = bytesOfBase64url(mac);

  if (signature === null) return false;

  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);

  return crypto.subtle.verify("HMAC", key, signature, encoder.encode(payload));
}

function attributes(settings: Settings, secure: boolean): string {
  return `Path=${settings.basePath === "" ? "/" : settings.basePath}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/** The Set-Cookie value that starts a session. A staff session lasts at most four hours. */
export async function sessionCookie(settings: Settings, session: Session, secure: boolean, nowMs: number): Promise<string> {
  const lifeMs = session.actor.kind === "staff" ? settings.staffSessionMs : settings.memberSessionMs;
  const payload = `${session.uid}:${nowMs + lifeMs}:${encodeActor(session.actor)}`;
  const mac = await macOf(settings.sessionSecret, payload);

  return `${cookieName(secure)}=${payload}.${mac}; ${attributes(settings, secure)}; Max-Age=${Math.floor(lifeMs / 1000)}`;
}

export function clearedCookie(settings: Settings, secure: boolean): string {
  return `${cookieName(secure)}=; ${attributes(settings, secure)}; Max-Age=0`;
}

/** Every value sent under `name`, in order: picking one silently would hand a shadowing cookie the session. */
export function cookieValues(header: string | null, name: string): string[] {
  return (header ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`))
    .map((part) => part.slice(name.length + 1));
}

async function sessionOfToken(settings: Settings, token: string, nowMs: number): Promise<Session | null> {
  const dot = token.lastIndexOf(".");

  if (dot < 0) return null;

  const payload = token.slice(0, dot);

  if (!(await macHolds(settings.sessionSecret, payload, token.slice(dot + 1)))) return null;

  const [uid = "", exp = "", actorText = ""] = payload.split(":");
  const actor = decodeActor(actorText);

  if (uid === "" || !(Number(exp) > nowMs) || actor === null) return null;

  return { uid, actor };
}

/** The session the request's cookie proves, if any. The user row is the caller's to look up. */
export async function sessionOf(settings: Settings, request: Request, nowMs: number): Promise<Session | null> {
  for (const token of cookieValues(request.headers.get("cookie"), cookieName(isSecure(request)))) {
    const session = await sessionOfToken(settings, token, nowMs);

    if (session !== null) return session;
  }

  return null;
}
