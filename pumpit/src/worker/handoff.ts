// The handoff token (R210): a compact JWS, HS256 over TRAINING_HANDOFF_SECRET, minted by pumpit-api
// and POSTed by a portal page into the Training frame. This checks it; the jti burn, the user and the
// session are the caller's (app.ts).

import { isFiniteNumber, isRecord, isShortText, isText, parseJson } from "./json.ts";
import type { JsonObject } from "./json.ts";

/** pumpit_member_id of the one shared Template library profile. */
export const LIBRARY_ID = "LIBRARY";

/** Clock skew allowed either way, in seconds. */
const SKEW_S = 30;

/** pumpit-api mints 60 s; a little slack, nothing longer. */
const MAX_LIFETIME_S = 90;

const MAX_TOKEN = 4096;

const SUB = /^[A-Za-z0-9_-]{1,64}$/;

const BASE64URL = /^[A-Za-z0-9_-]*$/;

export type Portal = "member" | "staff";

export interface StaffActor {
  readonly kind: "staff";
  readonly id: string;
  readonly name: string;
}

export type Actor = { readonly kind: "member" } | StaffActor;

export interface HandoffClaims {
  readonly sub: string;
  readonly name: string;
  readonly portal: Portal;
  readonly staff: { readonly id: string; readonly name: string } | null;
  readonly library: boolean;
  readonly jti: string;
  readonly exp: number;
}

/** The reasons the signed-out page knows. `replayed` comes from the jti burn, not from here. */
export type Refusal = "expired" | "invalid" | "wrong-portal" | "replayed";

export type HandoffResult = { readonly ok: true; readonly claims: HandoffClaims } | { readonly ok: false; readonly reason: Refusal };

const encoder = new TextEncoder();

const INVALID: HandoffResult = { ok: false, reason: "invalid" };

export function bytesOfBase64url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!BASE64URL.test(text)) return null;

  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));

    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch (error) {
    if (error instanceof DOMException) return null;

    throw error;
  }
}

export function base64urlOf(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function jsonOfSegment(segment: string): JsonObject | null {
  const bytes = bytesOfBase64url(segment);

  if (bytes === null) return null;

  const value = parseJson(new TextDecoder().decode(bytes));

  return isRecord(value) ? value : null;
}

async function signatureHolds(secret: string, signed: string, signature: Uint8Array<ArrayBuffer>): Promise<boolean> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);

  // subtle.verify compares the MAC in constant time (R185).
  return crypto.subtle.verify("HMAC", key, signature, encoder.encode(signed));
}

function staffOf(claims: JsonObject): HandoffClaims["staff"] | "bad" {
  const staff = claims["staff"];

  if (claims["portal"] === "member") return staff === undefined ? null : "bad";

  if (!isRecord(staff)) return "bad";

  const id = staff["id"];
  const name = staff["name"];

  return isShortText(id, 64) && isShortText(name, 120) ? { id, name } : "bad";
}

/** The claims, checked for form only (not time or portal), or null. */
function claimsOf(claims: JsonObject): HandoffClaims | null {
  const { sub, name, jti, iat, exp, portal, profile } = claims;

  if (claims["iss"] !== "pumpit-api" || claims["aud"] !== "opengym") return null;

  if (!isText(sub) || !SUB.test(sub) || !isShortText(name, 120)) return null;

  if (!isShortText(jti, 128) || jti.length < 16) return null;

  if (!isFiniteNumber(iat) || !isFiniteNumber(exp)) return null;

  if (portal !== "member" && portal !== "staff") return null;

  const staff = staffOf(claims);

  if (staff === "bad") return null;

  // The Template library: `profile: "library"` goes with sub LIBRARY on the staff portal and nowhere
  // else, and that sub never opens without it. Member tokens never carry a profile.
  if (profile !== undefined && profile !== "library") return null;

  const library = profile === "library";

  if (library !== (sub === LIBRARY_ID) || (library && portal !== "staff")) return null;

  if (exp <= iat || exp - iat > MAX_LIFETIME_S) return null;

  return { sub, name: name.trim(), portal, staff, library, jti, exp };
}

/**
 * Checks a handoff token: HS256 only, the signature, `iss`, `aud`, the claims' form, `iat` not in the
 * future, `exp` (30 s skew), and that `portal` is the `x-pumpit-portal` header the request came with.
 */
export async function verifyHandoffToken(token: string | null, secret: string, portal: string, nowMs: number): Promise<HandoffResult> {
  if (secret === "" || token === null || token.length > MAX_TOKEN) return INVALID;

  const parts = token.split(".");
  const [headerPart = "", claimsPart = "", signaturePart = ""] = parts;

  if (parts.length !== 3) return INVALID;

  const header = jsonOfSegment(headerPart);
  const signature = bytesOfBase64url(signaturePart);

  // alg is pinned: "none", RS256, HS384... are refused rather than interpreted.
  if (header === null || header["alg"] !== "HS256" || signature === null) return INVALID;

  if (!(await signatureHolds(secret, `${headerPart}.${claimsPart}`, signature))) return INVALID;

  const raw = jsonOfSegment(claimsPart);
  const claims = raw === null ? null : claimsOf(raw);

  if (raw === null || claims === null) return INVALID;

  const now = Math.floor(nowMs / 1000);

  if (Number(raw["iat"]) > now + SKEW_S) return INVALID;

  if (now > claims.exp + SKEW_S) return { ok: false, reason: "expired" };

  if (claims.portal !== portal) return { ok: false, reason: "wrong-portal" };

  return { ok: true, claims };
}

export function actorOf(claims: HandoffClaims): Actor {
  return claims.staff === null ? { kind: "member" } : { kind: "staff", id: claims.staff.id, name: claims.staff.name };
}
