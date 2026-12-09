import { endpointUrl, sitePermission } from "./site.js";

const byId = (id) => document.getElementById(id);
const settings = byId("settings");
const endpointInput = byId("endpoint");
const signIn = byId("sign-in");
const workspace = byId("workspace");
const entry = byId("entry");
const picker = byId("project-choice");
const task = byId("task");
const review = byId("review");
const edit = byId("edit");
const toggle = byId("timer-toggle");
const deleteRunning = byId("delete-running");
const switchTimer = byId("switch-timer");

let endpoint = null;
let configured = false;
let state = null;
let pendingAction = null;
let entryEdited = false;
let suspendedDraft = null;
let verified = false;
let revision = 0;
let loading = false;
let saving = false;

async function request(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok) {
    throw Object.assign(new Error(result?.error || "Forge could not be reached."), {
      transient: result?.transient === true,
      status: result?.status,
    });
  }
  return result;
}

function signInLink() {
  signIn.hidden = true;
  signIn.removeAttribute("href");
  const inSettings = !settings.hidden;
  if (!inSettings && byId("retry").hidden) return;
  let url;
  try {
    url = new URL(endpointUrl(inSettings ? endpointInput.value : endpoint));
  } catch {
    return;
  }
  signIn.href = url.origin;
  signIn.textContent = "Sign in at " + url.host;
  signIn.hidden = false;
}

function showStatus(message = "", canRetry = false) {
  byId("status").textContent = message;
  byId("retry").hidden = !canRetry;
  signInLink();
}

function controls() {
  for (const control of settings.elements) control.disabled = saving;
  edit.disabled = saving;
  picker.disabled = saving || !state?.projects.length;
  task.disabled = saving || !state;
  const running = !!state?.running;
  toggle.textContent = running ? "Stop timer" : "Start timer";
  toggle.setAttribute("data-running", String(running));
  toggle.disabled = !state || (!running && !picker.value);
  // Keep keyboard focus on the toggle during the write and its verification.
  toggle.setAttribute("aria-disabled", String(toggle.disabled || saving || !verified));
  deleteRunning.hidden = !running || !state.canDeleteRunning;
  deleteRunning.disabled = deleteRunning.hidden || saving || !verified;
  switchTimer.hidden = !running;
  switchTimer.disabled = saving || !verified || !picker.value;
  byId("confirm").disabled = saving || !verified;
  workspace.setAttribute("aria-busy", String(loading || saving));
}

function closeReview() {
  pendingAction = null;
  review.hidden = true;
  byId("review-text").textContent = "";
  entry.hidden = false;
}

function captureDraft() {
  if (!state) return suspendedDraft;
  return { endpoint: state.endpoint, actorId: state.actorId, projectId: picker.value, taskName: task.value, edited: entryEdited };
}

function clearState(draft = null) {
  suspendedDraft = draft;
  state = null;
  verified = false;
  task.value = "";
  entryEdited = false;
  closeReview();
  picker.replaceChildren(new Option("Choose a project", ""));
  byId("current").textContent = "";
  byId("project").textContent = "";
  controls();
}

function showSettings() {
  revision++;
  loading = false;
  clearState(captureDraft());
  settings.hidden = false;
  workspace.hidden = true;
  edit.hidden = true;
  endpointInput.value = endpoint || "";
  byId("connect").textContent = configured ? "Save connection" : "Connect";
  byId("cancel").hidden = !configured;
  byId("disconnect").hidden = !endpoint;
  showStatus();
  endpointInput.focus();
}

async function showWorkspace() {
  settings.hidden = true;
  workspace.hidden = false;
  edit.hidden = false;
  clearState(suspendedDraft);
  await refresh();
}

async function refresh(notice = "") {
  const currentRevision = ++revision;
  loading = true;
  verified = false;
  controls();
  showStatus("Loading timer…");
  try {
    const next = await request({ type: "state" });
    if (currentRevision !== revision) return;
    if (endpoint !== next.endpoint) {
      clearState();
      return initialize();
    }
    if (state && state.actorId !== next.actorId) clearState();
    let previous = picker.value;
    if (suspendedDraft?.endpoint === next.endpoint && suspendedDraft.actorId === next.actorId) {
      previous = suspendedDraft.projectId;
      task.value = suspendedDraft.taskName;
      entryEdited = suspendedDraft.edited;
    }
    suspendedDraft = null;
    if (pendingAction && (next.running?.version !== pendingAction.expected ||
        (pendingAction.type === "deleteRunning" ? !next.canDeleteRunning :
          !next.projects.some(p => p.id === pendingAction.projectId)))) {
      closeReview();
      notice = "Your timer or project access changed. Review the current entry.";
    }
    picker.replaceChildren(new Option("Choose a project", ""), ...next.projects.map(p => new Option(p.name, p.id)));
    const selection = [previous, next.projectId].find(id => next.projects.some(p => p.id === id));
    picker.value = selection || (next.projects.length === 1 ? next.projects[0].id : "");
    state = next;
    verified = true;
    const running = state.running;
    byId("current").textContent = running ? running.taskName || "Untitled task" : "No timer running.";
    byId("project").textContent = state.projects.find(p => p.id === running?.projectId)?.name || "";
    showStatus(notice || (state.projects.length ? "" : "No accessible projects."));
  } catch (error) {
    if (currentRevision !== revision) return;
    if (!error.transient) clearState();
    showStatus(error.message, true);
  } finally {
    if (currentRevision === revision) {
      loading = false;
      controls();
    }
  }
}

async function initialize() {
  const currentRevision = ++revision;
  try {
    const config = await request({ type: "config" });
    if (currentRevision !== revision) return;
    endpoint = config.endpoint;
    configured = config.configured;
    if (configured) await showWorkspace();
    else showSettings();
  } catch (error) {
    if (currentRevision === revision) {
      if (!error.transient) clearState();
      showStatus(error.message, true);
    }
  }
}

settings.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (saving) return;
  saving = true;
  controls();
  let next;
  try {
    next = endpointUrl(endpointInput.value);
    // Request access inside the submit gesture, before any asynchronous work.
    const allowed = await chrome.permissions.request({ origins: [sitePermission(next)] });
    if (!allowed) throw new Error("Allow access to that host to connect.");
    showStatus("Checking connection…");
    await request({ type: "connect", endpoint: next });
    if (endpoint !== next) clearState();
    endpoint = next;
    configured = true;
    await showWorkspace();
  } catch (error) {
    if (next === endpoint && (error.status === 401 || error.status === 403)) clearState();
    showStatus(error.message);
  } finally {
    saving = false;
    controls();
  }
});

endpointInput.addEventListener("input", signInLink);
edit.addEventListener("click", showSettings);
byId("cancel").addEventListener("click", showWorkspace);
byId("disconnect").addEventListener("click", async () => {
  if (saving) return;
  saving = true;
  controls();
  try {
    await request({ type: "disconnect" });
    endpoint = null;
    configured = false;
    clearState();
    showSettings();
  } catch (error) {
    showStatus(error.message);
  } finally {
    saving = false;
    controls();
  }
});

function mutation(type) {
  return { type, endpoint, actorId: state.actorId, expected: state.running?.version ?? null };
}

const timerNotices = {
  start: ["Starting timer…", "Timer started."],
  stop: ["Stopping timer…", "Timer stopped."],
  deleteRunning: ["Deleting entry…", "Entry deleted."],
};

async function saveTimer(message) {
  if (saving || !verified) return;
  saving = true;
  closeReview();
  controls();
  const [inProgress, success] = timerNotices[message.type];
  showStatus(inProgress);
  let notice = success;
  try {
    await request(message);
    if (message.type === "start") {
      task.value = "";
      entryEdited = false;
    } else if (message.type === "stop" && !entryEdited && state.projects.some(p => p.id === state.running.projectId)) {
      picker.value = state.running.projectId;
      task.value = state.running.taskName;
    }
  } catch (error) {
    if (!error.transient) clearState(error.status === 409 ? captureDraft() : null);
    notice = error.message;
  } finally {
    await refresh(notice);
    saving = false;
    controls();
  }
}

function reviewAction(message) {
  pendingAction = message;
  const deleting = message.type === "deleteRunning";
  const current = [byId("project").textContent, state.running.taskName || "Untitled task"].filter(Boolean).join(" · ");
  byId("review-heading").textContent = deleting ? "Delete running entry?" : "Switch timers?";
  byId("confirm").textContent = deleting ? "Delete entry" : "Switch timers";
  byId("confirm").className = deleting ? "danger" : "primary";
  byId("keep").textContent = deleting ? "Cancel" : "Keep current timer";
  if (deleting) {
    byId("review-text").textContent = `Delete “${current}” and discard its tracked time?`;
  } else {
    const next = [picker.selectedOptions[0].text, message.taskName].filter(Boolean).join(" · ");
    byId("review-text").textContent = `Stop “${current}” and start “${next}”?`;
  }
  entry.hidden = true;
  review.hidden = false;
  byId("keep").focus();
}

entry.addEventListener("submit", event => {
  event.preventDefault();
  if (saving || !verified || !state || !picker.value) return;
  const message = { ...mutation("start"), projectId: picker.value, taskName: task.value.trim() };
  if (!state.running) return saveTimer(message);
  reviewAction(message);
});
deleteRunning.addEventListener("click", () => {
  if (deleteRunning.disabled || !verified || !state?.running || !state.canDeleteRunning) return;
  reviewAction(mutation("deleteRunning"));
});
byId("confirm").addEventListener("click", async () => {
  const message = pendingAction;
  if (!message || saving || !verified) return;
  await saveTimer(message);
  if (message.type === "deleteRunning" && !workspace.hidden && verified && document.activeElement === document.body) {
    (toggle.disabled ? picker : toggle).focus();
  }
});
byId("keep").addEventListener("click", () => {
  const trigger = pendingAction?.type === "deleteRunning" ? deleteRunning : switchTimer;
  closeReview();
  trigger.focus();
});
toggle.addEventListener("click", () => {
  if (saving || !verified || toggle.disabled) return;
  if (state.running) return saveTimer(mutation("stop"));
  entry.requestSubmit();
});
entry.addEventListener("input", () => { entryEdited = true; });
picker.addEventListener("change", controls);
byId("retry").addEventListener("click", () => workspace.hidden ? initialize() : refresh());

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "session" || saving) return;
  if (changes.site) {
    clearState();
    initialize();
  } else if (changes.timerChanged && !workspace.hidden) {
    refresh();
  }
});
initialize();
