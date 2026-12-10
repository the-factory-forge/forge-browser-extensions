import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { endpointUrl, sitePermission } from "../time-tracking/site.js";

const origin = "https://forge.example.test";
const endpoint = origin + "/tools/team-timer";
const popup = { id: "test", url: "chrome-extension://test/popup.html" };
const github = { id: "test", url: "https://github.com/acme/site/issues/12", frameId: 0, tab: { id: 1 } };
const repo = "acme/site";
let storage, signals, grants, state, requests, respond, loggedIn;
let alarms, onAlarm, onStartup, onExternal, onTabRemoved, badge;
const idleIcon = { 16: "icons/corner-16.png", 32: "icons/corner-32.png" };
const runningIcon = { 16: "icons/corner-running-16.png", 32: "icons/corner-running-32.png" };
const access = {};
globalThis.chrome = {
  runtime: {
    id: "test", getURL: name => "chrome-extension://test/" + name,
    onMessage: { addListener: callback => { respond = callback; } },
    onMessageExternal: { addListener: callback => { onExternal = callback; } },
    onStartup: { addListener: callback => { onStartup = callback; } },
  },
  tabs: { onRemoved: { addListener: callback => { onTabRemoved = callback; } } },
  action: {
    setBadgeText: async ({ text }) => { badge.text = text; },
    setIcon: async ({ path }) => { badge.icon = path; },
    setTitle: async ({ title }) => { badge.title = title; },
  },
  alarms: {
    onAlarm: { addListener: callback => { onAlarm = callback; } },
    get: async name => alarms.get(name),
    create: async (name, options) => { alarms.set(name, { name, ...options }); },
    clear: async name => alarms.delete(name),
  },
  permissions: {
    contains: async ({ origins }) => origins.every(origin => grants.has(origin)),
    remove: async ({ origins }) => origins.forEach(origin => grants.delete(origin)),
  },
  storage: {
    local: {
      setAccessLevel: async ({ accessLevel }) => { access.local = accessLevel; },
      get: async keys => keys === null ? { ...storage } :
        Object.fromEntries([keys].flat().map(key => [key, storage[key]])),
      set: async values => Object.assign(storage, values),
      remove: async keys => [keys].flat().forEach(key => delete storage[key]),
    },
    session: {
      setAccessLevel: async ({ accessLevel }) => { access.session = accessLevel; },
      set: async values => Object.assign(signals, values),
    },
  },
};
let generation = 0;
async function restartWorker() {
  await import("../time-tracking/background.js?startup=" + ++generation);
  await settle();
}

async function pollForge() {
  assert.equal(alarms.size, 1, "one configured timer alarm");
  await onAlarm(alarms.values().next().value);
  await settle();
}

function send(type, data = {}, sender = github) {
  return new Promise(resolve => respond({ type, ...data }, sender, resolve));
}

beforeEach(async () => {
  storage = { endpoint };
  alarms = new Map();
  badge = { text: "ON", icon: idleIcon, title: "Forge Time Tracking" };
  signals = {};
  grants = new Set([sitePermission(endpoint)]);
  state = { actorId: "employee", projects: [{ id: "p", name: "Site" }], running: null };
  requests = [];
  loggedIn = true;
  globalThis.fetch = async (url, init) => {
    assert.equal(init.credentials, "include");
    assert.deepEqual(init.headers, { "Content-Type": "application/json" });
    assert.equal(init.redirect, "error");
    const body = JSON.parse(init.body);
    requests.push({ url, body });
    if (!loggedIn) return new Response(null, { status: 401 });
    if (body.action === "state") return Response.json(state);
    if (body.action === "status") return Response.json({ running: !!state.running });
    if (body.actorId !== state.actorId || body.expected !== (state.running?.version ?? null)) {
      return new Response(null, { status: 409 });
    }
    state.running = ["stop", "deleteRunning"].includes(body.action) ? null : {
      version: "version-1", projectId: body.projectId, taskName: body.taskName,
    };
    return Response.json({ ok: true });
  };
  await restartWorker();
});
const start = { endpoint, actorId: "employee", expected: null, projectId: "p", taskName: "Prep proposal" };

test("starts a free-form or unnamed timer in the toolbar and stops its reviewed revision", async () => {
  for (const taskName of [start.taskName, ""]) {
    assert.deepEqual(await send("start", { ...start, taskName }, popup), { ok: true });
    assert.deepEqual(badge.icon, runningIcon);
    const current = await send("state", {}, popup);
    assert.equal(current.running.taskName, taskName);
    assert.equal(current.projectId, "p");
    assert.deepEqual(await send("stop", { ...start, expected: current.running.version }, popup), { ok: true });
    assert.deepEqual(badge.icon, idleIcon);
  }
  assert.ok(requests.every(({ url }) => url === endpoint));
  assert.equal(state.running, null);
});

test("only the popup can discard a running entry using its reviewed actor and revision", async () => {
  state.running = { projectId: "p", taskName: "Discard me", version: "running-v2" };
  const target = { endpoint, actorId: state.actorId, expected: state.running.version };
  assert.equal((await send("state", {}, popup)).canDeleteRunning, false);
  state.canDeleteRunning = true;
  assert.equal((await send("state", {}, popup)).canDeleteRunning, true);
  assert.deepEqual(badge.icon, runningIcon);
  assert.equal((await send("deleteRunning", { ...target, repo })).ok, false);
  assert.equal((await send("deleteRunning", { ...target, expected: null }, popup)).ok, false);
  assert.ok(requests.every(({ body }) => body.action !== "deleteRunning"));
  assert.equal((await send("deleteRunning", { ...target, expected: "old" }, popup)).status, 409);
  assert.equal(state.running.version, "running-v2");

  assert.deepEqual(await send("deleteRunning", target, popup), { ok: true });
  assert.deepEqual(requests.at(-1).body, { action: "deleteRunning", actorId: "employee", expected: "running-v2" });
  assert.deepEqual(badge.icon, idleIcon);
  assert.ok(signals.timerChanged);
  assert.equal((await send("state", {}, popup)).canDeleteRunning, false);
  assert.ok(requests.every(({ body }) => body.action !== "stop"));
});

test("GitHub retains issue context and shares one timer with the toolbar", async () => {
  assert.equal((await send("start", { ...start, repo })).ok, false);
  const taskName = "acme/site#12 Fix header";
  assert.equal((await send("start", { ...start, repo, taskName })).ok, true);
  assert.deepEqual(badge.icon, runningIcon);
  assert.equal((await send("state", { repo: "ACME/SITE" })).projectId, "p");
  const current = await send("state", {}, popup);
  assert.equal(current.running.taskName, taskName);
  assert.equal(current.projectId, null);
  assert.deepEqual(storage, { endpoint });
  assert.equal((await send("start", start, popup)).ok, false);
  state.actorId = "next-user";
  assert.equal((await send("stop", { ...start, expected: "version-1" }, popup)).ok, false);
  assert.equal((await send("state", { repo })).projectId, "p");
});

test("GitHub matches a unique authorized project by repository name or Forge slug", async () => {
  state.projects = [
    { id: "direct", name: " UP4it " }, { id: "slug", name: "Café mobile" },
    { id: "unrelated", name: "Other" }, { id: "empty", name: "!?!" },
  ];
  for (const [repo, projectId] of [["acme/up4it", "direct"], ["other/CaFe-MOBILE", "slug"]]) {
    const result = await send("state", { repo });
    assert.equal(result.projectId, projectId);
    assert.equal(result.projectMatchError, undefined);
  }
  for (const repo of ["up4it/unmatched", "acme/project"]) {
    const result = await send("state", { repo });
    assert.equal(result.projectId, null);
    assert.match(result.projectMatchError, /No accessible/);
  }
  state.projects.push({ id: "another", name: "Cafe-Mobile" });
  const ambiguous = await send("state", { repo: "acme/cafe-mobile" });
  assert.equal(ambiguous.projectId, null);
  assert.match(ambiguous.projectMatchError, /Multiple.*cafe-mobile/);
});

test("GitHub rechecks the reviewed project and employee before starting or switching", async () => {
  const issue = { ...start, repo, taskName: "acme/site#12 Fix header" };
  const other = { id: "renamed", name: "site" };
  assert.equal((await send("state", { repo })).projectId, issue.projectId);
  for (const projects of [[{ id: "p", name: "Different" }], [other], [state.projects[0], other]]) {
    state.projects = projects;
    assert.equal((await send("start", issue)).status, 409);
  }
  state.actorId = "other-employee";
  state.projects = [{ id: "p", name: "site" }];
  assert.equal((await send("start", issue)).status, 409);
  assert.ok(requests.every(({ body }) => body.action !== "start"));

  state.actorId = issue.actorId;
  state.running = { projectId: "unrelated", taskName: "Other work", version: "v1" };
  assert.equal((await send("start", issue)).status, 409);
  assert.equal((await send("start", { ...issue, expected: "v1" })).ok, true);
  assert.equal(state.running.projectId, "p");
  state.projects = [];
  assert.equal((await send("state", { repo })).projectId, null);
  assert.equal((await send("stop", { ...issue, expected: state.running.version })).ok, true);
});

test("a confirmed missing repository starts its new Forge project in one request", async () => {
  const repo = "ngx-translate/core";
  const issue = { repo, endpoint, actorId: "employee", expected: null, taskName: repo + "#350 Refactor directive" };
  state.canCreateProject = true;
  assert.equal((await send("state", { repo })).canCreateProject, true);
  const fetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.action !== "createAndStart") return fetch(url, init);
    requests.push({ url, body });
    const project = { id: "new-project", name: "core" };
    state.projects.push(project);
    state.running = { projectId: project.id, taskName: issue.taskName, version: "created" };
    return Response.json({ ok: true });
  };
  assert.deepEqual(await send("createAndStart", issue), { ok: true });
  const writes = requests.map(({ body }) => body).filter(body => !["status", "state"].includes(body.action));
  assert.deepEqual(writes, [{ action: "createAndStart", repo, actorId: issue.actorId, expected: null, taskName: issue.taskName }]);
  assert.deepEqual(badge.icon, runningIcon);
  const after = await send("state", { repo });
  assert.equal(after.projectId, "new-project");
  assert.equal(after.running.projectId, after.projectId);
  assert.equal(after.canCreateProject, false);
  assert.equal((await send("createAndStart", issue)).status, 409);
});

test("project creation requires a current GitHub issue, permission and zero matches", async () => {
  const issue = { repo, endpoint, actorId: "employee", expected: null, taskName: repo + "#2 Fix tests" };
  state.projects = [];
  for (const advertised of [undefined, false, "true"]) {
    state.canCreateProject = advertised;
    assert.equal((await send("state", { repo })).canCreateProject, false);
    assert.equal((await send("createAndStart", issue)).status, 403);
  }
  state.canCreateProject = true;
  assert.equal((await send("createAndStart", issue, popup)).ok, false);
  for (const taskName of ["other/repo#2 Fix tests", repo + "#abc", repo + "#2 "]) {
    assert.equal((await send("createAndStart", { ...issue, taskName })).ok, false);
  }
  state.projects = [{ id: "first", name: "Site" }];
  assert.equal((await send("createAndStart", issue)).status, 409);
  state.projects.push({ id: "second", name: "site" });
  assert.equal((await send("state", { repo })).canCreateProject, false);
  assert.equal((await send("createAndStart", issue)).status, 409);
  state.projects = [];
  state.running = { projectId: "other", taskName: "Another task", version: "newer" };
  assert.equal((await send("createAndStart", issue)).status, 409);
  state.actorId = "different-employee";
  assert.equal((await send("createAndStart", { ...issue, expected: "newer" })).status, 409);
  assert.ok(requests.every(({ body }) => ["state", "status"].includes(body.action)));
});

test("Forge changes update the toolbar with no popup or GitHub tab and recover after sign-in", async () => {
  assert.equal(alarms.size, 1);
  assert.equal(alarms.values().next().value.periodInMinutes, 1);
  state.running = { version: "forge-1", projectId: "p", taskName: "Private task" };
  await pollForge();
  assert.deepEqual(badge.icon, runningIcon);
  assert.match(badge.title, /running/i);
  assert.doesNotMatch(badge.title, /Private task/);
  state.running = null;
  await pollForge();
  assert.deepEqual(badge.icon, idleIcon);
  state.running = { version: "forge-2", projectId: "p", taskName: "Other task" };
  await pollForge();
  loggedIn = false;
  await pollForge();
  assert.deepEqual(badge.icon, idleIcon);
  loggedIn = true;
  await pollForge();
  assert.deepEqual(badge.icon, runningIcon);
  assert.ok(requests.every(({ body }) => body.action === "status"));
});

test("running uses the corner dot alone and a slow icon load cannot undo Stop", async () => {
  const original = chrome.action.setIcon;
  const loading = Promise.withResolvers(), resume = Promise.withResolvers();
  badge.text = "ON";
  chrome.action.setIcon = async options => {
    if (options.path[16] === runningIcon[16]) {
      loading.resolve();
      await resume.promise;
    }
    await original(options);
  };
  try {
    const pendingStart = send("start", start, popup);
    await loading.promise;
    assert.equal(badge.text, "");
    const pendingStop = send("stop", { ...start, expected: "version-1" }, popup);
    await settle();
    resume.resolve();
    assert.equal((await pendingStart).ok, true);
    assert.equal((await pendingStop).ok, true);
    assert.deepEqual(badge.icon, idleIcon);
    assert.match(badge.title, /stopped/i);
  } finally {
    resume.resolve();
    chrome.action.setIcon = original;
  }
});

test("an unavailable or older host clears the badge without making a session-renewing fallback request", async () => {
  state.running = { version: "forge-v1", projectId: "p", taskName: "Task" };
  await send("state", { repo });
  assert.deepEqual(badge.icon, runningIcon);
  const fetch = globalThis.fetch;
  for (const status of [503, 400]) {
    const actions = [];
    globalThis.fetch = async (url, init) => {
      actions.push(JSON.parse(init.body).action);
      return new Response(null, { status });
    };
    await pollForge();
    assert.deepEqual(actions, ["status"]);
    assert.deepEqual(badge.icon, idleIcon);
    if (status === 503) {
      globalThis.fetch = fetch;
      await pollForge();
      assert.deepEqual(badge.icon, runningIcon);
    } else {
      assert.equal(alarms.size, 0);
      await restartWorker();
      await onStartup();
      await settle();
      assert.equal(alarms.size, 0);
      assert.deepEqual(actions, ["status"]);
    }
  }
  globalThis.fetch = fetch;
  assert.deepEqual(await send("connect", { endpoint }, popup), { ok: true });
  await pollForge();
  assert.deepEqual(badge.icon, runningIcon);
});

test("a worker restart restores a missing alarm, and Disconnect stops polling", async () => {
  alarms.clear();
  state.running = { version: "forge-1", projectId: "p", taskName: "Task" };
  await restartWorker();
  await onStartup();
  await settle();
  assert.equal(alarms.size, 1);
  await pollForge();
  assert.deepEqual(badge.icon, runningIcon);
  const [alarm] = alarms.values();
  assert.deepEqual(await send("disconnect", {}, popup), { ok: true });
  assert.deepEqual(badge.icon, idleIcon);
  assert.equal(alarms.size, 0);
  const before = requests.length;
  await onAlarm(alarm);
  await settle();
  await restartWorker();
  assert.equal(requests.length, before);
  assert.equal(alarms.size, 0);
  grants.add(sitePermission(endpoint));
  assert.deepEqual(await send("connect", { endpoint }, popup), { ok: true });
  assert.equal(alarms.size, 1);
  assert.deepEqual(badge.icon, runningIcon);
});

test("a slow Forge poll cannot restore the badge after a GitHub stop or Disconnect", async () => {
  const fetch = globalThis.fetch;
  for (const action of ["stop", "disconnect"]) {
    state.running = { version: "forge-v1", projectId: "p", taskName: "acme/site#12 Fix header" };
    await pollForge();
    assert.deepEqual(badge.icon, runningIcon);
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    globalThis.fetch = async (...args) => {
      const snapshot = await fetch(...args);
      globalThis.fetch = fetch;
      started.resolve();
      await resume.promise;
      return snapshot;
    };
    const delayed = pollForge();
    await started.promise;
    const reply = action === "stop"
      ? await send("stop", { ...start, repo, expected: "forge-v1" })
      : await send("disconnect", {}, popup);
    assert.deepEqual(reply, { ok: true });
    assert.deepEqual(badge.icon, idleIcon);
    resume.resolve();
    await delayed;
    await settle();
    assert.deepEqual(badge.icon, idleIcon);
  }
});

test("a late Start acknowledgment cannot undo the badge from a newer confirmed Stop", async () => {
  const committed = Promise.withResolvers();
  const acknowledge = Promise.withResolvers();
  const fetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (JSON.parse(init.body).action === "start") {
      committed.resolve();
      await acknowledge.promise;
    }
    return response;
  };
  const lateStart = send("start", { ...start, repo, taskName: "acme/site#12 Fix header" });
  await committed.promise;
  const current = await send("state", {}, popup);
  assert.deepEqual(badge.icon, runningIcon);
  assert.deepEqual(await send("stop", { ...start, expected: current.running.version }, popup), { ok: true });
  assert.deepEqual(badge.icon, idleIcon);
  acknowledge.resolve();
  assert.deepEqual(await lateStart, { ok: true });
  await settle();
  assert.deepEqual(badge.icon, idleIcon);
});

test("only the popup can replace the endpoint after a successful connection", async () => {
  const other = "https://elsewhere.test/custom/v1";
  grants.add(sitePermission(other));
  assert.equal((await send("connect", { endpoint: other, repo })).ok, false);
  loggedIn = false;
  assert.equal((await send("connect", { endpoint: other }, popup)).ok, false);
  assert.equal(storage.endpoint, endpoint);
  assert.equal(grants.has(sitePermission(other)), false);
  loggedIn = true;
  grants.add(sitePermission(other));
  assert.deepEqual(await send("connect", { endpoint: other }, popup), { ok: true });
  assert.equal(requests.at(-1).url, other);
  assert.deepEqual(await send("config", {}, popup), { endpoint: other, configured: true, ok: true });
  assert.equal(grants.has(sitePermission(endpoint)), false);
  assert.equal((await send("start", start, popup)).ok, false);
});

test("disconnect clears the saved endpoint and project choices even under browser-managed permissions", async () => {
  assert.equal(access.local, "TRUSTED_CONTEXTS");
  await send("start", start, popup);
  const remove = chrome.permissions.remove;
  chrome.permissions.remove = async () => { throw new Error("Administrator-managed grant"); };
  try {
    assert.deepEqual(await send("disconnect", {}, popup), { ok: true });
    assert.deepEqual(storage, {});
    assert.equal((await send("state", { repo })).ok, false);
  } finally {
    chrome.permissions.remove = remove;
  }
});

test("an in-flight toolbar start cannot restore a forgotten choice after reconnecting", async () => {
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const fetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (JSON.parse(init.body).action === "start") {
      started.resolve();
      await resume.promise;
    }
    return fetch(url, init);
  };
  const pending = send("start", start, popup);
  await started.promise;
  assert.deepEqual(await send("disconnect", {}, popup), { ok: true });
  grants.add(sitePermission(endpoint));
  assert.deepEqual(await send("connect", { endpoint }, popup), { ok: true });
  resume.resolve();
  assert.deepEqual(await pending, { ok: true });
  assert.deepEqual(badge.icon, idleIcon);
  assert.equal((await send("state", {}, popup)).projectId, null);
});

test("existing signed-in installations ignore legacy repository choices", async () => {
  state.projects = [{ id: "p", name: "Unrelated" }];
  storage = { site: origin, ['project:' + JSON.stringify([origin, "employee", repo])]: "p" };
  await restartWorker();
  loggedIn = false;
  const suggested = origin + "/api/extensions/time-tracking";
  assert.deepEqual(await send("config", {}, popup), { endpoint: suggested, configured: true, ok: true });
  assert.equal((await send("state", { repo })).ok, false);
  assert.equal(storage.endpoint, suggested);
  assert.equal(storage.site, undefined);
  loggedIn = true;
  assert.equal((await send("state", { repo })).projectId, null);
  state.projects.push({ id: "new-match", name: "Site" });
  assert.equal((await send("state", { repo })).projectId, "new-match");
});

test("custom endpoint paths are preserved and credentials require a secure transport", () => {
  assert.equal(endpointUrl("https://EXAMPLE.org/tools/api?v=1"), "https://example.org/tools/api?v=1");
  assert.equal(endpointUrl("http://127.0.0.1:3456/timer"), "http://127.0.0.1:3456/timer");
  assert.equal(sitePermission("http://localhost:3456/api"), "http://localhost/*");
  for (const bad of ["http://example.org/api", "https://*.example.org", "https://u:pw@forge.test",
    "https://forge.test/timer#fragment", "file:///etc/hosts"]) assert.throws(() => endpointUrl(bad));
});

test("first connection remembers the endpoint while the employee signs in, then uses the current employee session", async () => {
  storage = {};
  loggedIn = false;
  assert.deepEqual(await send("connect", { endpoint }, popup), { ok: true });
  assert.deepEqual(storage, { endpoint });
  assert.match((await send("state", {}, popup)).error, /sign in/i);
  loggedIn = true;
  assert.deepEqual(await send("start", start, popup), { ok: true });
  assert.equal((await send("state", {}, popup)).running.taskName, start.taskName);
  assert.deepEqual(await send("stop", { ...start, expected: "version-1" }, popup), { ok: true });
  loggedIn = false;
  assert.match((await send("state", {}, popup)).error, /sign in/i);
});

test("upgrading an earlier settings object discards every field except the endpoint", async () => {
  storage = { connection: { endpoint, obsolete: "unused value" } };
  await restartWorker();
  assert.equal((await send("config", {}, popup)).endpoint, endpoint);
  assert.deepEqual(storage, { endpoint });
});

test("refreshes distinguish temporary outages from denied access and invalid timer data", async () => {
  for (const [status, transient] of [[401, false], [403, false], [429, true], [503, true]]) {
    globalThis.fetch = async () => new Response(null, { status });
    const reply = await send("state", { repo });
    assert.equal(reply.ok, false);
    assert.equal(reply.status, status);
    assert.equal(reply.transient, transient);
  }
  globalThis.fetch = async () => { throw new TypeError("offline"); };
  assert.equal((await send("state", { repo })).transient, true);
  globalThis.fetch = async () => Response.json({ projects: [] });
  assert.equal((await send("state", { repo })).transient, false);
});

const customer = "https://customer.example.test:9443";
const external = { origin: customer, url: customer + "/intranet/time/tracking#week", tab: { id: 11 }, frameId: 0 };
const connectionPage = { id: "test", url: "chrome-extension://test/connect.html", tab: external.tab, frameId: 0 };
const pairingMessage = { type: "forge-time-tracking:connect" };

function propose(sender = external, message = pairingMessage) {
  return new Promise(resolve => {
    if (onExternal(message, sender, resolve) !== true) resolve(null);
  });
}

test("a site proposes only its own origin; its top-level extension page verifies, connects and consumes the request", async () => {
  const before = requests.length;
  const offer = await propose();
  assert.deepEqual(Object.keys(offer), ["nonce"]);
  assert.match(offer.nonce, /^[0-9a-f-]{36}$/);
  assert.equal(storage.endpoint, endpoint);
  assert.equal(requests.length, before);
  assert.equal(grants.size, 1);
  await restartWorker();
  const page = { ...connectionPage, url: connectionPage.url + "#" + offer.nonce };
  assert.deepEqual(await send("reviewPairing", offer, page), { ok: true, origin: customer, previousEndpoint: endpoint });
  for (const caller of [{ ...page, tab: { id: 12 } }, { ...page, frameId: 1 }, github, external]) {
    assert.equal((await send("reviewPairing", offer, caller)).ok, false);
  }
  grants.add(sitePermission(customer));
  const approval = { ...offer, reviewedOrigin: customer, previousEndpoint: endpoint };
  assert.deepEqual(await send("confirmPairing", approval, page), { ok: true });
  assert.equal(storage.endpoint, customer + "/api/extensions/time-tracking");
  assert.deepEqual(requests.at(-1), { url: storage.endpoint, body: { action: "state" } });
  assert.equal(storage.pendingPairings, undefined);
  assert.equal(grants.has(sitePermission(endpoint)), false);
  assert.equal((await send("confirmPairing", approval, page)).ok, false);
  assert.equal(grants.has(sitePermission(customer)), true);
});

test("external messages reject frame, origin, transport and payload mismatches before any pairing state", async () => {
  for (const sender of [
    { ...external, frameId: 1 }, { ...external, tab: undefined }, { ...external, id: "other-extension" },
    { ...external, origin: "null" }, { ...external, url: "https://somewhere-else.example/time" },
    { ...external, origin: "http://customer.example.test", url: "http://customer.example.test/time" },
  ]) assert.equal(await propose(sender), null);
  assert.equal(await propose(external, { ...pairingMessage, endpoint }), null);
  assert.equal(await propose(external, { type: "state" }), null);
  assert.deepEqual(storage, { endpoint });
  assert.ok((await propose({ ...external, origin: "http://localhost:4000", url: "http://localhost:4000/time" })).nonce);
});

test("pairing never stores an unauthenticated site, even on the first connection", async () => {
  storage = {};
  const offer = await propose();
  const approval = { ...offer, reviewedOrigin: customer, previousEndpoint: null };
  loggedIn = false;
  grants.add(sitePermission(customer));
  assert.equal((await send("confirmPairing", approval, connectionPage)).status, 401);
  assert.equal(storage.endpoint, undefined);
  assert.equal(grants.has(sitePermission(customer)), false);
  loggedIn = true;
  grants.add(sitePermission(customer));
  assert.equal((await send("confirmPairing", approval, connectionPage)).ok, true);
});

test("stale, cancelled and expired requests preserve the current site; closing a tab discards its proposal", async () => {
  const earlier = { ...external, url: "https://earlier.example/time", origin: "https://earlier.example" };
  const superseded = await propose(earlier);
  assert.deepEqual(await propose(earlier), superseded);
  const current = await propose();
  const otherTab = await propose({ ...external, tab: { id: 12 } });
  assert.equal((await send("reviewPairing", superseded, connectionPage)).ok, false);
  assert.equal((await send("reviewPairing", current, connectionPage)).ok, true);
  await onTabRemoved(12);
  assert.equal(storage.pendingPairings.some(p => p.nonce === otherTab.nonce), false);
  assert.deepEqual(await send("cancelPairing", current, connectionPage), { ok: true });
  assert.equal(storage.pendingPairings, undefined);
  const expired = await propose();
  storage.pendingPairings[0].expires = Date.now() - 1;
  const count = requests.length;
  const approval = { ...expired, reviewedOrigin: customer, previousEndpoint: endpoint };
  grants.add(sitePermission(customer));
  assert.equal((await send("confirmPairing", approval, connectionPage)).ok, false);
  assert.equal(grants.has(sitePermission(customer)), false);
  const stale = await propose();
  storage.endpoint = "https://new.example.test/api/timer";
  grants.add(sitePermission(customer));
  assert.equal((await send("confirmPairing", { ...approval, ...stale }, connectionPage)).ok, false);
  assert.equal(storage.endpoint, "https://new.example.test/api/timer");
  assert.equal(grants.has(sitePermission(customer)), false);
  assert.equal(requests.length, count);
});
