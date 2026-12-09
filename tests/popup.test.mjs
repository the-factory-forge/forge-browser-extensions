import assert from "node:assert/strict";
import { setImmediate as settle } from "node:timers/promises";
import { test } from "node:test";

const endpoint = "https://forge.example.test/timer";
const projects = ["web", "design"].map(id => ({ id, name: id }));
const running = { projectId: "web", taskName: "Employee A's timer", version: "v1" };
const employee = (actorId, active = null) => ({ ok: true, endpoint, actorId, projects, running: active });
const denied = { ok: false, status: 401, error: "Sign in" };
const offline = { ok: false, transient: true, error: "Try again" };
let generation = 0;

async function popup() {
  const controls = new Map();
  function element(id) {
    if (!controls.has(id)) controls.set(id, {
      value: "", textContent: "", disabled: false, hidden: false, elements: [], options: [],
      addEventListener(type, listener) { this[type] = listener; },
      replaceChildren(...options) { this.options = options; this.value = options[0]?.value ?? ""; },
      get selectedOptions() { return this.options.filter(option => option.value === this.value); },
      setAttribute(name, value) { this[name] = value; },
      removeAttribute(name) { delete this[name]; },
      requestSubmit() { this.submit({ preventDefault() {} }); },
      focus() {},
    });
    return controls.get(id);
  }
  globalThis.document = { getElementById: element };
  globalThis.Option = class { constructor(text, value) { Object.assign(this, { text, value }); } };
  const host = { read: employee("A", running), write: { ok: true }, writes: [] };
  let changed;
  globalThis.chrome = {
    runtime: { async sendMessage(message) {
      if (message.type === "config") return { ok: true, endpoint, configured: true };
      if (message.type === "state") return host.read;
      host.writes.push(message);
      return host.write;
    } },
    storage: { onChanged: { addListener(fn) { changed = fn; } } },
    permissions: { request: async () => true },
  };
  await import("../time-tracking/popup.js?test=" + ++generation);
  await settle();
  return {
    element, host,
    async refresh(reply) {
      host.read = reply;
      changed({ timerChanged: {} }, "session");
      await settle();
    },
    async click(id) { element(id).click(); await settle(); },
    draft() {
      element("project-choice").value = "design";
      element("task").value = "A private draft";
      element("entry").input();
      element("project-choice").change();
    },
    review() { element("entry").submit({ preventDefault() {} }); },
  };
}

test("denied refresh erases the old employee's timer, draft and confirmation", async () => {
  const ui = await popup();
  ui.draft();
  ui.review();
  assert.equal(ui.element("review").hidden, false);
  await ui.refresh(denied);
  for (const id of ["project", "current", "review-text"]) assert.equal(ui.element(id).textContent, "");
  assert.equal(ui.element("task").value, "");
  assert.equal(ui.element("project-choice").options.length, 1);
  await ui.refresh(employee("B"));
  assert.equal(ui.element("task").value, "");
  assert.equal(ui.element("project-choice").value, "");
  assert.equal(ui.element("review").hidden, true);
});

test("Cancel restores a settings draft only after confirming the same endpoint and employee", async () => {
  const ui = await popup();
  ui.draft();
  await ui.click("edit");
  let resolve;
  ui.host.read = new Promise(done => { resolve = done; });
  await ui.click("cancel");
  assert.equal(ui.element("task").value, "");
  assert.equal(ui.element("workspace")["aria-busy"], "true");
  resolve(employee("A", running));
  await settle();
  assert.equal(ui.element("task").value, "A private draft");
  assert.equal(ui.element("project-choice").value, "design");
  await ui.click("edit");
  ui.host.read = employee("B");
  await ui.click("cancel");
  assert.equal(ui.element("task").value, "");
  assert.equal(ui.element("project-choice").value, "");
});

test("a denied reconnection to the same endpoint discards its suspended draft", async () => {
  const ui = await popup();
  ui.draft();
  await ui.click("edit");
  ui.host.write = denied;
  await ui.element("settings").submit({ preventDefault() {} });
  await ui.click("cancel");
  assert.equal(ui.element("task").value, "");
  assert.equal(ui.element("project-choice").value, "");
});

test("transient refresh keeps authorized data and drafts but gates writes until retry", async () => {
  const ui = await popup();
  ui.draft();
  ui.review();
  await ui.refresh(offline);
  assert.equal(ui.element("task").value, "A private draft");
  assert.equal(ui.element("current").textContent, running.taskName);
  assert.equal(ui.element("project-choice").value, "design");
  for (const id of ["switch-timer", "confirm"]) assert.equal(ui.element(id).disabled, true);
  assert.equal(ui.element("timer-toggle")["aria-disabled"], "true");
  await ui.click("timer-toggle");
  assert.equal(ui.element("edit").disabled, false);
  assert.equal(ui.element("retry").hidden, false);
  await ui.click("confirm");
  assert.equal(ui.host.writes.length, 0);
  ui.host.read = { ...employee("A", running), projects: [projects[0]] };
  await ui.click("retry");
  assert.equal(ui.element("review").hidden, true);
  assert.equal(ui.element("review-text").textContent, "");
  assert.equal(ui.element("timer-toggle")["aria-disabled"], "false");
  await ui.click("confirm");
  assert.equal(ui.host.writes.length, 0);
});

test("denied mutation scrubs private content even when the follow-up read is offline", async () => {
  const ui = await popup();
  ui.draft();
  ui.host.write = { ...denied, status: 403 };
  ui.host.read = offline;
  await ui.click("timer-toggle");
  assert.equal(ui.host.writes[0].actorId, "A");
  assert.equal(ui.element("current").textContent, "");
  assert.equal(ui.element("task").value, "");
  await ui.refresh(employee("B"));
  assert.equal(ui.element("task").value, "");
  assert.equal(ui.element("project-choice").value, "");
});

test("the same timer button stops and restarts the current task without a duplicate write", async () => {
  const ui = await popup();
  const toggle = ui.element("timer-toggle");
  assert.equal(toggle.textContent, "Stop timer");
  assert.equal(toggle["data-running"], "true");
  ui.host.read = employee("A");
  const pending = Promise.withResolvers();
  ui.host.write = pending.promise;
  await ui.click("timer-toggle");
  assert.equal(toggle["aria-disabled"], "true");
  await ui.click("timer-toggle");
  assert.equal(ui.host.writes.length, 1);
  assert.equal(ui.host.writes[0].expected, "v1");
  pending.resolve({ ok: true });
  await settle();
  assert.equal(toggle.textContent, "Start timer");
  assert.equal(toggle["data-running"], "false");
  assert.equal(toggle["aria-disabled"], "false");
  assert.equal(ui.element("switch-timer").hidden, true);

  ui.host.read = employee("A", running);
  await ui.click("timer-toggle");
  assert.deepEqual(ui.host.writes[1], {
    type: "start", endpoint, actorId: "A", expected: null,
    projectId: running.projectId, taskName: running.taskName,
  });
  assert.equal(toggle.textContent, "Stop timer");
  assert.equal(ui.element("switch-timer").hidden, false);
});

test("deleting names the running entry, preserves the draft and writes only after confirmation", async () => {
  const ui = await popup();
  assert.equal(ui.element("delete-running").hidden, true);
  await ui.refresh({ ...employee("A", running), canDeleteRunning: true });
  ui.draft();
  await ui.click("delete-running");
  assert.equal(ui.element("review").hidden, false);
  assert.equal(ui.element("confirm").textContent, "Delete entry");
  assert.match(ui.element("review-text").textContent, /web.*Employee A's timer/);
  await ui.click("keep");
  assert.equal(ui.element("review").hidden, true);
  assert.deepEqual(ui.host.writes, []);

  await ui.click("delete-running");
  ui.host.read = employee("A");
  await ui.click("confirm");
  assert.deepEqual(ui.host.writes, [{ type: "deleteRunning", endpoint, actorId: "A", expected: "v1" }]);
  assert.equal(ui.element("delete-running").hidden, true);
  assert.equal(ui.element("timer-toggle").textContent, "Start timer");
  assert.equal(ui.element("task").value, "A private draft");
  assert.equal(ui.element("status").textContent, "Entry deleted.");
});

test("a changed timer or lost permission invalidates the reviewed deletion", async () => {
  const ui = await popup();
  const allowed = { ...employee("A", running), canDeleteRunning: true };
  for (const change of [
    { ...allowed, running: { ...running, version: "v2" } },
    { ...allowed, canDeleteRunning: false },
    employee("B"),
  ]) {
    await ui.refresh(allowed);
    await ui.click("delete-running");
    await ui.refresh(offline);
    assert.equal(ui.element("confirm").disabled, true);
    await ui.click("confirm");
    await ui.refresh(change);
    assert.equal(ui.element("review").hidden, true);
    await ui.click("confirm");
  }
  assert.deepEqual(ui.host.writes, []);
});
