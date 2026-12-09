// GitHub Projects keeps the board URL when opening an issue in its side pane.
const issuePath = /^\/([\w.-]+)\/([\w.-]+)\/issues\/([1-9]\d*)\/?$/;
const projectPath = /^\/(?:orgs|users)\/[\w.-]+\/projects\/\d+(?:\/views\/\d+)?\/?$/;

function readIssue(url, page) {
  if (url.origin !== "https://github.com") return null;
  const inProject = projectPath.test(url.pathname);
  if (inProject ? url.searchParams.get("pane") !== "issue" : !issuePath.test(url.pathname)) return null;

  const title = page.querySelector(inProject
    ? '[role="dialog"] h1 [data-testid="issue-title"]'
    : 'h1 [data-testid="issue-title"], h1 .js-issue-title');
  const heading = title?.closest("h1");
  const name = title?.textContent.trim();
  if (!heading || !name || heading.closest('[hidden], [aria-hidden="true"]')) return null;

  const issueLink = [...heading.querySelectorAll('a[href]')].find(link =>
    !title.contains(link) && /^#\d+$/.test(link.textContent.trim()));
  const path = inProject ? issueLink?.pathname : url.pathname;
  const match = path && issuePath.exec(path);
  if (!match || (issueLink && (issueLink.origin !== url.origin || issueLink.pathname.replace(/\/$/, "") !== path.replace(/\/$/, "")))) return null;
  const [, owner, repository, number] = match;
  const repo = `${owner}/${repository}`;
  const selected = inProject && url.searchParams.get("issue");
  if (selected && selected.toLowerCase() !== `${owner}|${repository}|${number}`.toLowerCase()) return null;

  // A GitHub navigation can update the URL before replacing the previous heading.
  const numberVisible = [...heading.querySelectorAll("a, span")].some(node =>
    !title.contains(node) && node.textContent.trim() === "#" + number);
  if (!numberVisible) return null;
  if (!inProject) {
    const pageRepo = page.querySelector('meta[name="octolytics-dimension-repository_nwo"]')?.content;
    if (pageRepo && repo.toLowerCase() !== pageRepo.toLowerCase()) return null;
  }

  const key = repo + "#" + number;
  const taskName = (key + " " + name).slice(0, 250).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
  return { repo, key, taskName, heading, scope: inProject ? heading.closest('[role="dialog"]') : page };
}

function actionFor(running, key) {
  if (!running) return "Start";
  return running.taskName.toLowerCase().startsWith(key.toLowerCase() + " ") ? "Stop" : "Switch";
}

function confirmedIssueMutation(issue, state) {
  const verb = actionFor(state.running, issue.key);
  const mutation = { repo: issue.repo, endpoint: state.endpoint, actorId: state.actorId,
    expected: state.running?.version ?? null };
  if (verb === "Stop") return { ...mutation, type: "stop" };

  const creating = !state.projectId;
  if (creating && !state.canCreateProject) return null;
  if (creating || verb === "Switch") {
    const warning = creating
      ? `This will create a new Forge project named “${issue.repo.split("/")[1]}”.\n\n` : "";
    let question = `Start tracking “${issue.taskName}”?`;
    if (verb === "Switch") {
      const project = state.projects.find(item => item.id === state.running.projectId);
      const active = [project?.name, state.running.taskName].filter(Boolean).join(" · ") || "Untitled timer";
      question = `Stop “${active}” and start tracking “${issue.taskName}”?`;
    }
    if (!window.confirm(warning + question)) return null;
  }
  return creating ? { ...mutation, type: "createAndStart", taskName: issue.taskName }
    : { ...mutation, type: "start", taskName: issue.taskName, projectId: state.projectId };
}

function mountIssueTimer() {
  const host = document.createElement("div");
  host.id = "forge-github-timer";
  const shadow = host.attachShadow({ mode: "closed" });
  shadow.innerHTML = `
    <style>
      :host { display: block; margin: .5rem 0; }
      section { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem; font: 13px/1.45 system-ui, sans-serif; color: var(--fgColor-default, CanvasText); }
      button { font: inherit; color: inherit; background: var(--button-default-bgColor-rest, ButtonFace); border: 1px solid var(--borderColor-default, GrayText); border-radius: 6px; min-height: 28px; padding: 2px 8px; max-width: 100%; }
      button:enabled { cursor: pointer; }
      .timer-action { display: inline-flex; align-items: center; gap: .35rem; margin-inline-start: auto; }
      button:disabled, [role="status"] { color: var(--fgColor-muted, GrayText); }
      :focus-visible { outline: 2px solid var(--focus-outlineColor, Highlight); outline-offset: 2px; }
      [role="status"] { flex-basis: 100%; overflow-wrap: anywhere; }
      [hidden], [role="status"]:empty { display: none; }
    </style>
    <section aria-label="Forge time tracking">
      <button class="timer-action" type="button" aria-label="Start timer in Forge"><img alt="" width="16" height="16"><span aria-hidden="true"></span> <strong></strong></button>
      <span role="status" aria-live="polite"></span>
      <button type="button" hidden>Retry</button>
    </section>`;
  const [action, retry] = shadow.querySelectorAll("button");
  action.querySelector("img").src = chrome.runtime.getURL("icons/corner-32.png");
  const symbol = action.querySelector("span");
  const caption = action.querySelector("strong");
  const status = shadow.querySelector('[role="status"]');
  let issue = null;
  let state = null;
  let request = 0;
  let writing = false;
  let loading = false;
  let stale = false;
  let frame = 0;

  function render(message = "", failed = false) {
    const verb = actionFor(state?.running, issue?.key);
    symbol.textContent = verb === "Stop" ? "■" : "▶";
    caption.textContent = verb + " timer";
    action.setAttribute("aria-label", verb + " timer in Forge");
    const needsMatch = !!state && verb !== "Stop" && !state.projectId && !state.canCreateProject;
    const targetId = verb === "Stop" ? state?.running?.projectId : state?.projectId;
    const target = state?.projects.find(project => project.id === targetId);
    action.title = target ? `${verb} timer in ${target.name}` : "";
    action.disabled = !state || writing || loading || stale || needsMatch;
    action.setAttribute("aria-busy", String(writing || loading));
    retry.hidden = !failed && (!needsMatch || loading || writing);
    status.textContent = message || (needsMatch ? state.projectMatchError : "");
  }

  function reset() {
    state = null;
    stale = false;
    loading = false;
  }

  async function refresh(message = "") {
    if (!issue || writing) return;
    const revision = ++request;
    loading = true;
    render("Loading timer…");
    try {
      const result = await chrome.runtime.sendMessage({ type: "state", repo: issue.repo });
      if (revision !== request) return;
      if (!result?.ok) {
        throw Object.assign(new Error(result?.error || "Unable to load the Forge timer."), {
          transient: result?.transient === true,
        });
      }
      state = result;
      loading = false;
      stale = false;
      render(message);
    } catch (error) {
      if (revision !== request) return;
      loading = false;
      if (error.transient) stale = true;
      else reset();
      render(error.message || "Unable to load the Forge timer. Check the extension settings.", true);
    }
  }

  function currentIssue() {
    return readIssue(new URL(location.href), document);
  }

  function sync() {
    frame = 0;
    const next = currentIssue();
    const changed = issue?.key.toLowerCase() !== next?.key.toLowerCase();
    issue = next;
    if (changed) {
      request++;
      writing = false;
      reset();
    }
    if (!issue) {
      host.remove();
      return;
    }
    const sidebar = issue.scope.querySelector('[data-testid="sidebar-assignees-section"]');
    if (sidebar && host.parentElement !== sidebar) sidebar.append(host);
    if (!sidebar && host.previousElementSibling !== issue.heading) issue.heading.after(host);
    if (changed) void refresh();
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(sync);
  }

  retry.addEventListener("click", event => {
    if (event.isTrusted) void refresh();
  });
  action.addEventListener("click", async event => {
    if (!event.isTrusted || action.disabled || !state || writing || !issue) return;
    const visible = currentIssue();
    if (visible?.key.toLowerCase() !== issue.key.toLowerCase()) {
      sync();
      return;
    }
    const mutation = confirmedIssueMutation(visible, state);
    if (!mutation) return;
    writing = true;
    const revision = ++request;
    render("Saving timer…");
    let message = "";
    try {
      const result = await chrome.runtime.sendMessage(mutation);
      if (!result?.ok) {
        if (revision === request && !result?.transient) {
          reset();
          render();
        }
        throw new Error(result?.error || "The timer could not be saved.");
      }
    } catch (error) {
      message = error.message || "The timer could not be saved.";
    } finally {
      if (revision === request) {
        writing = false;
        await refresh(message);
      }
    }
  });

  new MutationObserver(schedule).observe(document.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ["href", "content", "data-testid", "hidden", "aria-hidden"],
  });
  window.addEventListener("popstate", schedule);
  window.navigation?.addEventListener("currententrychange", schedule);
  document.addEventListener("turbo:load", schedule);
  function refreshVisible() {
    const before = issue?.key;
    sync();
    if (before && before === issue?.key && !document.hidden) void refresh();
  }
  window.addEventListener("focus", refreshVisible);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshVisible(); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "session" || !issue || (!changes.timerChanged && !changes.site)) return;
    if (changes.site) {
      request++;
      writing = false;
      reset();
      render("Loading timer…");
    }
    if (!document.hidden) void refresh();
  });
  sync();
}

if (typeof document !== "undefined") mountIssueTimer();
