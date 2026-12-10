// Web Push (rest-timer alerts), with upstream's copy. web-push does the VAPID JWT and the RFC 8291
// payload encryption (generateRequestDetails) and fetch sends it; its node:https sender is not used.
// Without VAPID keys (two optional secrets) nothing is sent and the app's push switch stays off.

import webpush from "web-push";
import type { VapidKeys } from "./env.ts";
import type { PushSub, Store } from "./store.ts";

export interface PushPayload {
  readonly title?: string;
  readonly body?: string;
  readonly tag?: string;
  readonly url?: string;
}

const DEVICE_ID = /^[A-Za-z0-9_-]{8,64}$/;

const MAX_ENDPOINT = 2048;

/** A device id is a short token the browser made up for itself (upstream lib/push.js); anything else is absent. */
export function deviceIdOf(value: string | null): string | null {
  return value !== null && DEVICE_ID.test(value) ? value : null;
}

/**
 * Upstream refuses endpoints that resolve to a private address, because its API container sits on a
 * home network. A Worker has no private network to reach, so only the URL's form is checked.
 */
export function pushEndpointError(endpoint: string): string | null {
  if (endpoint.length > MAX_ENDPOINT || !URL.canParse(endpoint)) return "invalid endpoint";

  return new URL(endpoint).protocol === "https:" ? null : "endpoint must be https";
}

/** A subscription key: base64url, of a sane length. */
export function pushKeyError(key: string): string | null {
  return /^[A-Za-z0-9_=-]{8,200}$/.test(key) ? null : "invalid subscription";
}

async function sendOne(vapid: VapidKeys, sub: PushSub, body: string): Promise<string | null> {
  const details = webpush.generateRequestDetails({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, body, {
    vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
    contentEncoding: "aes128gcm",
    urgency: "high",
    TTL: 3600,
  });

  const answer = await fetch(details.endpoint, { method: details.method, headers: details.headers, body: details.body });

  // 404/410: the subscription is gone. 403: it was made against a key this Worker no longer has.
  return answer.status === 404 || answer.status === 410 || answer.status === 403 ? sub.endpoint : null;
}

/** Sends `payload` to the user's subscriptions (only `deviceId`'s, and those with none, when given). */
export async function sendPush(store: Store, vapid: VapidKeys | null, target: { readonly userId: string; readonly deviceId: string | null }, payload: PushPayload): Promise<void> {
  if (vapid === null) return;

  const subs = (await store.subsOf(target.userId)).filter((sub) => target.deviceId === null || sub.deviceId === null || sub.deviceId === target.deviceId);
  const body = JSON.stringify(payload);

  const gone = await Promise.all(
    subs.map((sub) =>
      sendOne(vapid, sub, body).catch((error: Error) => {
        console.error("push send failed", target.userId, error.message);

        return null;
      }),
    ),
  );

  await store.dropSubs(gone.filter((endpoint): endpoint is string => endpoint !== null));
}
