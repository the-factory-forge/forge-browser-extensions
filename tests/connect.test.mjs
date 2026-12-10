import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";

test("the confirmation page displays the proposed site, requests access on click and retries a decline", async () => {
  const controls = new Map();
  const element = id => {
    if (!controls.has(id)) controls.set(id, {
      addEventListener(event, handler) { this[event] = handler; },
      focus() {},
    });
    return controls.get(id);
  };
  globalThis.document = { getElementById: element };
  globalThis.location = { hash: "#one-time-proposal" };
  const messages = [];
  const requested = [];
  const origin = "https://customer.example:8443";
  const previousEndpoint = "https://previous.example/api/extensions/time-tracking";
  let allow = false;
  globalThis.chrome = {
    runtime: { async sendMessage(message) {
      messages.push(message);
      return message.type === "reviewPairing" ? { ok: true, origin, previousEndpoint } : { ok: true };
    } },
    permissions: { async request({ origins }) { requested.push(...origins); return allow; } },
  };
  await import("../time-tracking/connect.js");
  await settle();
  assert.deepEqual(requested, []);
  assert.equal(element("site").textContent, origin);
  assert.match(element("previous").textContent, /https:\/\/previous\.example/);
  assert.equal(element("confirm").disabled, false);

  const pending = element("confirm").click();
  assert.deepEqual(requested, ["https://customer.example/*"]);
  await pending;
  assert.deepEqual(messages.map(m => m.type), ["reviewPairing"]);
  assert.equal(element("confirm").disabled, false);

  allow = true;
  await element("confirm").click();
  assert.deepEqual(messages.at(-1), { type: "confirmPairing", nonce: "one-time-proposal", reviewedOrigin: origin, previousEndpoint });
  assert.equal(element("confirm").hidden, true);
  assert.equal(element("heading").textContent, "Site connected");
});
