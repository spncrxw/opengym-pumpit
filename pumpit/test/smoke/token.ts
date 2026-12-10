// A handoff token as pumpit-api mints it (R210): a compact JWS, HS256 over the shared secret.

import { createHmac, randomBytes } from "node:crypto";

import type { JsonObject } from "../../src/worker/json.ts";

export interface TokenClaims {
  readonly sub: string;
  readonly name: string;
  readonly portal: "member" | "staff";
  readonly staff?: { readonly id: string; readonly name: string };
  readonly profile?: "library";
  readonly iss?: string;
  readonly aud?: string;
  readonly iat?: number;
  readonly exp?: number;
  readonly jti?: string;
}

const segment = (value: JsonObject): string => Buffer.from(JSON.stringify(value)).toString("base64url");

/** Signs `claims` with `secret`. Anything not given is filled in as pumpit-api does: 60 s, a fresh 128-bit jti. */
export function signToken(secret: string, claims: TokenClaims, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const iat = claims.iat ?? nowSeconds;

  const body: JsonObject = {
    iss: "pumpit-api",
    aud: "opengym",
    ...claims,
    iat,
    exp: claims.exp ?? iat + 60,
    jti: claims.jti ?? randomBytes(16).toString("base64url"),
  };

  const signed = `${segment({ alg: "HS256", typ: "JWT" })}.${segment(body)}`;

  return `${signed}.${createHmac("sha256", secret).update(signed).digest("base64url")}`;
}
