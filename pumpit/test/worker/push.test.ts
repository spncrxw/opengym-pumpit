// Push subscriptions: the endpoint must be a real push service (R182), never a host the caller picks.

import assert from "node:assert/strict";
import { test } from "node:test";

import { pushEndpointError } from "../../src/worker/push.ts";
import { call, harness, signIn } from "./fakes.ts";

const KEY = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u";

test("pushEndpointError: the browsers' push services pass, any other host does not (F1, R182)", () => {
  for (const ok of [
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/QGxyz",
    "https://api.push.apple.com/3/device/abc",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
  ]) {
    assert.equal(pushEndpointError(ok), null, ok);
  }

  for (const bad of [
    "https://attacker.example/x",
    "https://fcm.googleapis.com.attacker.example/x",
    "https://evilfcm.googleapis.com/x",
    "https://push.apple.com/x",
    "https://notify.windows.com/x",
    "https://user:pw@fcm.googleapis.com/x",
    "https://fcm.googleapis.com:8443/x",
    "http://fcm.googleapis.com/x",
    "not a url",
  ]) {
    assert.notEqual(pushEndpointError(bad), null, bad);
  }
});

test("POST /api/push/subscribe: an endpoint on another host is a 400 and nothing is stored (F1)", async () => {
  const h = harness();
  const cookie = await signIn(h);
  const subscribe = (endpoint: string) => call(h, "POST", "/api/push/subscribe", cookie, { subscription: { endpoint, keys: { p256dh: KEY, auth: KEY } } });

  assert.equal((await subscribe("https://attacker.example/x")).status, 400);
  assert.equal(h.db.count("push_subs"), 0);
  assert.equal((await subscribe("https://fcm.googleapis.com/fcm/send/abc")).status, 200);
  assert.equal(h.db.count("push_subs"), 1);
});
