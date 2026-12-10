import { endpointUrl, sitePermission } from "./site.js";

const defaultPath = "/api/extensions/time-tracking";
const repoPattern = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i;
const errors = {
  400: "Forge rejected this timer request. Refresh and try again.",
  401: "Sign in to your Forge site in this browser, then retry.",
  403: "Forge denied access. Check your employee account and project permissions.",
  404: "No timer API was found at this endpoint.",
  409: "The timer or account changed. Refresh and review the current timer.",
};

// Keep connection settings local to the extension. GitHub only receives change signals.
const storageReady = Promise.all([
  chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }),
  chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" }),
]).then(async () => {
  const { endpoint, connection, site, pendingPairings } = await chrome.storage.local.get(["endpoint", "connection", "site", "pendingPairings"]);
  if (pendingPairings?.some(p => p.expires <= Date.now())) {
    await savePairings(pendingPairings.filter(p => p.expires > Date.now()));
  }
  if (!connection && !site) return;
  // Previous builds saved a site or a connection object. Retain only the endpoint.
  if (!endpoint) {
    const address = connection?.endpoint ?? (site && new URL(defaultPath, site).href);
    if (address) await chrome.storage.local.set({ endpoint: endpointUrl(address) });
  }
  await chrome.storage.local.remove(["connection", "site"]);
});

function validText(value, limit) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= limit;
}

async function request(endpoint, body) {
  if (!await chrome.permissions.contains({ origins: [sitePermission(endpoint)] })) {
    throw new Error("Allow access to your API endpoint in the extension settings.");
  }
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw Object.assign(new Error("Could not reach the API endpoint. Check the current timer before trying again."), { transient: true });
  }
  if (!response.ok) {
    const message = errors[response.status] || "Forge is unavailable. Refresh and try again.";
    throw Object.assign(new Error(message), {
      status: response.status,
      transient: response.status >= 500 || response.status === 408 || response.status === 429,
    });
  }
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("This endpoint did not return a Forge timer response.");
  }
  try {
    return await response.json();
  } catch {
    throw new Error("The timer API returned an unreadable response.");
  }
}

async function readState(endpoint) {
  const state = await request(endpoint, { action: "state" });
  if (!state || !validText(state.actorId, 250) || !Array.isArray(state.projects) ||
      !state.projects.every(p => p && validText(p.id, 250) && typeof p.name === "string") ||
      !(state.running === null || state.running && validText(state.running.version, 4000) &&
        validText(state.running.projectId, 250) && typeof state.running.taskName === "string")) {
    throw new Error("This endpoint returned an invalid timer state.");
  }
  const { actorId, projects, running } = state;
  return {
    actorId,
    canCreateProject: state.canCreateProject === true,
    canDeleteRunning: state.canDeleteRunning === true && !!running,
    projects: projects.map(({ id, name }) => ({ id, name })),
    running: running && { projectId: running.projectId, taskName: running.taskName, version: running.version },
  };
}

function preferenceScope(endpoint) {
  const { origin } = new URL(endpoint);
  // The first release keyed choices for the standard route by the origin alone.
  return endpoint === origin + defaultPath ? origin : endpoint;
}

function toolbarPreferenceKey(endpoint, actorId) {
  return "project:" + JSON.stringify([preferenceScope(endpoint), actorId, null]);
}

function repositoryName(projectName) {
  // Keep the Forge repository naming convention, without its generic "project" fallback.
  return projectName.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-").replace(/[._-]{2,}/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "").slice(0, 100).replace(/[._-]+$/g, "");
}

function matchProject({ projects, canCreateProject }, repo) {
  const [, name] = repo.split("/");
  const target = name.toLowerCase();
  const matchingIds = new Set(projects
    .filter(project => project.name.trim().toLowerCase() === target || repositoryName(project.name) === target)
    .map(project => project.id));
  if (matchingIds.size === 1) return { projectId: [...matchingIds][0], canCreateProject: false };
  const projectMatchError = matchingIds.size
    ? `Multiple accessible Forge projects match “${name}”.`
    : `No accessible Forge project matches “${name}”.`;
  return { projectId: null, projectMatchError, canCreateProject: canCreateProject && matchingIds.size === 0 };
}

async function releasePermission(endpoint, keep) {
  if (!endpoint) return;
  const origin = sitePermission(endpoint);
  if (origin !== "https://github.com/*" && (!keep || sitePermission(keep) !== origin)) {
    // Policy-managed host grants can outlive a connection. Requests only use the saved endpoint.
    await chrome.permissions.remove({ origins: [origin] }).catch(() => {});
  }
}

// Order connection changes and saved choices without blocking Disconnect on a timer POST.
let connectionRevision = 0;
let pendingConnectionWrite = Promise.resolve();

function queueConnectionWrite(write) {
  const result = pendingConnectionWrite.then(write);
  pendingConnectionWrite = result.catch(() => {});
  return result;
}

const statusAlarm = "time-tracking-status";
let indicatorRevision = 0;
let lastMutation = 0;

const idleIcon = { 16: "icons/corner-16.png", 32: "icons/corner-32.png" };
const runningIcon = { 16: "icons/corner-running-16.png", 32: "icons/corner-running-32.png" };
let iconUpdate = Promise.resolve();

function showIndicator(running, status = running ? "Timer running" : "Timer stopped") {
  // Chromium loads icon files asynchronously. Apply updates in timer order.
  iconUpdate = iconUpdate.catch(() => {}).then(() => Promise.all([
    chrome.action.setIcon({ path: running ? runningIcon : idleIcon }),
    chrome.action.setBadgeText({ text: "" }),
    chrome.action.setTitle({ title: status ? "Forge Time Tracking — " + status : "Forge Time Tracking" }),
  ]));
  return iconUpdate;
}

async function ensureStatusAlarm() {
  if (!await chrome.alarms.get(statusAlarm)) {
    await chrome.alarms.create(statusAlarm, { periodInMinutes: 1 });
    return true;
  }
  return false;
}

// A delayed read must never repaint over a newer read, confirmed write or connection change.
async function observeTimer(read, runningFrom) {
  const revision = ++indicatorRevision;
  try {
    const result = await read();
    const running = runningFrom(result);
    if (typeof running !== "boolean") throw new Error("Invalid timer status.");
    if (revision === indicatorRevision) await showIndicator(running);
    return result;
  } catch (error) {
    if (revision === indicatorRevision) await showIndicator(false, "Status unavailable");
    throw error;
  }
}

async function pollIndicator() {
  await storageReady;
  const connection = connectionRevision;
  const { endpoint, statusUnsupported } = await chrome.storage.local.get(["endpoint", "statusUnsupported"]);
  if (!endpoint || statusUnsupported || connection !== connectionRevision) return;
  try {
    await observeTimer(() => request(endpoint, { action: "status" }), result => result?.running);
  } catch (error) {
    // Older hosts renew the session before rejecting this action. Stop probing until reconnected.
    if (error.status === 400) await queueConnectionWrite(async () => {
      if (connection !== connectionRevision) return;
      await chrome.storage.local.set({ statusUnsupported: true });
      await chrome.alarms.clear(statusAlarm);
      await showIndicator(false, "Update the Forge timer adapter and reconnect");
    });
  }
}

async function configure(message, requireSession = false) {
  const { endpoint: previous } = await chrome.storage.local.get("endpoint");
  if (message.type === "connect") {
    const endpoint = endpointUrl(message.endpoint);
    let state;
    try {
      state = await readState(endpoint);
    } catch (error) {
      // A first-time session connection can finish signing in on the host, then retry.
      if (requireSession || previous || error.status !== 401) {
        if (endpoint === previous && (error.status === 401 || error.status === 403)) {
          indicatorRevision++;
          await showIndicator(false, "Check your Forge sign-in and access");
        }
        await releasePermission(endpoint, previous);
        throw error;
      }
    }
    await chrome.storage.local.set({ endpoint });
    connectionRevision++;
    indicatorRevision++;
    await chrome.storage.local.remove("statusUnsupported");
    await ensureStatusAlarm();
    if (state) await showIndicator(!!state.running);
    else await showIndicator(false, "Sign in to check timer status");
    await releasePermission(previous, endpoint);
  } else {
    const keys = ["endpoint", "statusUnsupported"];
    if (previous) {
      const prefix = "project:" + JSON.stringify([preferenceScope(previous)]).slice(0, -1) + ",";
      keys.push(...Object.keys(await chrome.storage.local.get(null)).filter(key => key.startsWith(prefix)));
    }
    await chrome.storage.local.remove(keys);
    connectionRevision++;
    indicatorRevision++;
    await chrome.alarms.clear(statusAlarm);
    await showIndicator(false, "");
    await releasePermission(previous, null);
  }
  await chrome.storage.session.set({ site: crypto.randomUUID() });
  return {};
}

// Keep proposals in trusted storage across service worker restarts. Each tab can hold one.
const pairingLifetime = 5 * 60 * 1000;

async function savePairings(pairings) {
  if (pairings.length) await chrome.storage.local.set({ pendingPairings: pairings });
  else await chrome.storage.local.remove("pendingPairings");
}

chrome.runtime.onMessageExternal.addListener((message, sender, reply) => {
  if (message?.type !== "forge-time-tracking:connect" || Object.keys(message).length !== 1 ||
      sender.id || sender.frameId !== 0 || !Number.isInteger(sender.tab?.id) || sender.tab.id < 0) return;
  let endpoint;
  try {
    const { origin } = new URL(sender.url);
    if (origin !== sender.origin) return;
    endpoint = endpointUrl(new URL(defaultPath, origin).href);
  } catch { return; }
  queueConnectionWrite(async () => {
    await storageReady;
    const { pendingPairings = [] } = await chrome.storage.local.get("pendingPairings");
    const now = Date.now();
    const existing = pendingPairings.find(p => p.tabId === sender.tab.id && p.endpoint === endpoint && p.expires > now);
    if (existing) return { nonce: existing.nonce };
    const recent = pendingPairings.filter(p => p.tabId !== sender.tab.id && p.expires > now);
    const nonce = crypto.randomUUID();
    await savePairings([...recent.slice(-31), { tabId: sender.tab.id, endpoint, nonce, expires: now + pairingLifetime }]);
    return { nonce };
  }).then(reply, () => reply({}));
  return true;
});

chrome.tabs.onRemoved.addListener(tabId => queueConnectionWrite(async () => {
  await storageReady;
  const { pendingPairings } = await chrome.storage.local.get("pendingPairings");
  if (pendingPairings?.some(p => p.tabId === tabId || p.expires <= Date.now())) {
    await savePairings(pendingPairings.filter(p => p.tabId !== tabId && p.expires > Date.now()));
  }
}));

async function handlePairing(message, sender) {
  const { pendingPairings = [], endpoint = null } = await chrome.storage.local.get(["pendingPairings", "endpoint"]);
  const proposal = pendingPairings.find(p => p.nonce === message.nonce && p.tabId === sender.tab.id && p.expires > Date.now());
  if (!proposal) {
    if (message.type === "confirmPairing") await releasePermission(endpointUrl(message.reviewedOrigin), endpoint);
    throw Object.assign(new Error("This connection request expired. Return to Time Tracking and choose Connect browser extension again."), { status: 410 });
  }
  if (message.type === "reviewPairing") return { origin: new URL(proposal.endpoint).origin, previousEndpoint: endpoint };
  if (message.type === "confirmPairing") {
    if (message.reviewedOrigin !== new URL(proposal.endpoint).origin || message.previousEndpoint !== endpoint) {
      await releasePermission(proposal.endpoint, endpoint);
      throw Object.assign(new Error("Your connection changed. Return to Time Tracking and review the site again."), { status: 409 });
    }
    await configure({ type: "connect", endpoint: proposal.endpoint }, true);
  } else if (message.type !== "cancelPairing") {
    throw new Error("Unknown connection action.");
  }
  await savePairings(pendingPairings.filter(p => p !== proposal && p.expires > Date.now()));
  return {};
}

async function handle(message, sender) {
  if (sender.id !== chrome.runtime.id) throw new Error("Unknown extension sender.");
  if (sender.frameId === 0 && Number.isInteger(sender.tab?.id) &&
      sender.url?.split("#")[0] === chrome.runtime.getURL("connect.html")) {
    await storageReady;
    return queueConnectionWrite(() => handlePairing(message, sender));
  }
  const popup = sender.url === chrome.runtime.getURL("popup.html");
  const github = new URL(sender.url).origin === "https://github.com" && sender.frameId === 0 && sender.tab;
  if (!popup && !github) throw new Error("Unknown timer page.");

  await storageReady;
  const { type } = message;
  if (popup && (type === "connect" || type === "disconnect")) {
    return queueConnectionWrite(() => configure(message));
  }
  const revision = connectionRevision;
  const { endpoint = null } = await chrome.storage.local.get("endpoint");
  if (revision !== connectionRevision) throw new Error("The connection changed. Refresh and try again.");
  if (popup && type === "config") return { endpoint, configured: !!endpoint };
  if (!endpoint) throw new Error("Connect your Forge API endpoint in the extension settings.");

  const repo = github ? message.repo : null;
  if (github && (!validText(repo, 250) || !repoPattern.test(repo))) throw new Error("Invalid GitHub repository.");

  if (type === "state") {
    const state = await observeTimer(() => readState(endpoint), result => !!result.running);
    if (github) return { ...state, endpoint, ...matchProject(state, repo) };
    const key = toolbarPreferenceKey(endpoint, state.actorId);
    const saved = (await chrome.storage.local.get(key))[key];
    return { ...state, endpoint, projectId: state.projects.some(p => p.id === saved) ? saved : null };
  }

  const creating = github && type === "createAndStart";
  const starting = type === "start" || creating;
  if (!starting && type !== "stop" && !(popup && type === "deleteRunning")) throw new Error("Unknown timer action.");
  if (message.endpoint !== endpoint || !validText(message.actorId, 250) ||
      !(validText(message.expected, 4000) || (starting && message.expected === null))) {
    throw new Error("The timer or endpoint changed. Refresh and try again.");
  }
  const body = { action: type, actorId: message.actorId, expected: message.expected };
  if (starting) {
    if (!creating && !validText(message.projectId, 250)) throw new Error("Choose a Forge project.");
    if (typeof message.taskName !== "string" || message.taskName.length > 250 ||
        (github && !message.taskName.toLowerCase().startsWith(repo.toLowerCase() + "#"))) {
      throw new Error("Check the task name and try again.");
    }
    if (creating && !/^#[1-9]\d* \S/u.test(message.taskName.slice(repo.length))) {
      throw new Error("Choose a GitHub issue to create its Forge project.");
    }
    if (github) {
      const state = await observeTimer(() => readState(endpoint), result => !!result.running);
      if (revision !== connectionRevision || state.actorId !== message.actorId ||
          (state.running?.version ?? null) !== message.expected) {
        throw Object.assign(new Error("The connection, account or timer changed. Refresh and try again."), { status: 409 });
      }
      const match = matchProject(state, repo);
      if (creating && !state.canCreateProject) {
        throw Object.assign(new Error("Creating projects from GitHub is unavailable for this account."), { status: 403 });
      }
      if (creating ? !match.canCreateProject : match.projectId !== message.projectId) {
        throw Object.assign(new Error(match.projectMatchError || "The matching Forge project changed. Refresh and try again."), { status: 409 });
      }
    }
    if (creating) body.repo = repo;
    else body.projectId = message.projectId;
    body.taskName = message.taskName.trim();
  }
  const mutation = ++lastMutation;
  const indicatorBeforeWrite = indicatorRevision;
  try {
    const result = await request(endpoint, body);
    if (result?.ok !== true) throw new Error("Refresh Forge to check the current timer.");
  } catch (error) {
    if (revision === connectionRevision && mutation === lastMutation) {
      indicatorRevision++;
      await showIndicator(false, "Status unavailable");
    }
    throw error;
  }
  if (revision === connectionRevision && mutation === lastMutation) {
    if (indicatorBeforeWrite === indicatorRevision) {
      indicatorRevision++;
      await showIndicator(starting);
    } else {
      // Another observation overlapped this write. Read back what Forge committed.
      await pollIndicator();
    }
  }
  if (popup && type === "start") {
    await queueConnectionWrite(async () => {
      if (revision === connectionRevision) {
        await chrome.storage.local.set({ [toolbarPreferenceKey(endpoint, message.actorId)]: message.projectId });
      }
    });
  }
  await chrome.storage.session.set({ timerChanged: crypto.randomUUID() });
  return {};
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === statusAlarm) return pollIndicator();
});
chrome.runtime.onStartup.addListener(pollIndicator);

// Recover a missing alarm on worker startup, including existing installations after an update.
storageReady.then(() => queueConnectionWrite(async () => {
  const { endpoint, statusUnsupported } = await chrome.storage.local.get(["endpoint", "statusUnsupported"]);
  if (endpoint && !statusUnsupported) return ensureStatusAlarm();
  return false;
})).then(created => { if (created) return pollIndicator(); });

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  handle(message, sender).then(
    result => reply({ ...result, ok: true }),
    error => reply({
      ok: false,
      error: error.message || "Could not read the Forge timer.",
      transient: error.transient === true,
      status: error.status,
    }),
  );
  return true;
});
