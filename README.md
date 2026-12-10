# Forge browser extensions

## Time Tracking

Open the Corner **C** in the Chromium toolbar to record time from any tab. Pick a project, enter an optional task name and choose **Start**. Use **Stop timer** to save the entry, or the trash icon beside it to delete the running entry and discard its tracked time. Deletion asks you to confirm the task. You can also switch to another task. On a GitHub issue, click **Start timer** to track its repository, issue number and title. The extension matches the repository name to a Forge project you can track. For example, `the-corner-factory/up4it` matches **Up4it**. GitHub Projects issue panes use the selected issue’s repository. When no project matches and you can create Forge projects, **Start timer** asks you to confirm creating a project named after the repository and tracking the issue on it. If another timer is running, the confirmation also names the timer that will stop. Multiple matches require choosing a project from the toolbar.

Pin the Corner **C** to see a green dot in the icon’s upper-right corner while your timer runs. Starting or stopping from GitHub or the toolbar updates it immediately. While the popup is closed, the extension checks Forge about once a minute. Hover over the icon for its status. If Forge is unreachable, the badge clears until the next successful check.

### Install and connect

1. Deploy the site's [Time Tracking extension adapter](https://github.com/the-factory-forge/forge-registry/blob/main/docs/time-tracking.md#browser-extension) and sign in to Forge as an employee in the same Chromium profile.
2. In `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the [time-tracking](./time-tracking) folder. Reload any already-open GitHub issues.
3. Open **Forge Time Tracking** from the toolbar and enter the full API endpoint. On The Corner Factory site, append `/api/extensions/time-tracking` to the site's origin. Choose **Connect** and grant access to that host. Use HTTPS, or HTTP on localhost or 127.0.0.1 for development.
4. If asked to sign in, follow the site link, then reopen the popup. Signing out of Forge ends timer access. **Disconnect** forgets the endpoint and its project choices in this browser.

Existing installations keep their previously configured Forge site. The toolbar remembers its project choice per endpoint and employee. Chromium must allow extension requests to carry the site's session cookie. [Chromium extension cookie behavior](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies#partitioning-and-samesite-behavior)

### Host contract

The worker sends credentialed JSON requests to the configured endpoint. The browser supplies the Forge session cookie. The unpacked extension ID is `hlhbbgmbfabhkeijojpahcfnkehdjagl`. Mount the registry handler with its trusted extension origin, the host's employee session resolver, permitted projects and timer service. Keep the deployed extension ID and the origin allowlist aligned.

| Request | Successful JSON response |
| --- | --- |
| `{ action: "status" }` | `{ running: boolean }` |
| `{ action: "state" }` | `{ actorId, projects: [{ id, name }], running: null \| { projectId, taskName, version } }` |
| `{ action: "createAndStart", actorId, expected, repo, taskName }` | `{ ok: true }` |
| `{ action: "start", actorId, expected, projectId, taskName }` | `{ ok: true }` |
| `{ action: "stop", actorId, expected }` | `{ ok: true }` |
| `{ action: "deleteRunning", actorId, expected }` | `{ ok: true }` |

Background status checks require the adapter with `status` support. They check the current employee session without renewing it. If upgrading an older adapter, reconnect the extension to resume background checks.

Hosts that support project creation include `canCreateProject: true` in the state response for eligible employees. The host rechecks permission and saves the project and timer in one transaction.

Hosts that support deleting the employee’s current entry include `canDeleteRunning: true` in the state response when that entry can be deleted.

Use the current timer revision for `expected`, or `null` when idle. A conflict returns 409 so the user can review a changed account or timer. Forge applies its existing project access, billing and minimum-duration rules.

The extension stores the endpoint and project choices locally. Starting from an issue sends its repository, number and title to the configured Forge endpoint. The popup uses the task name the employee enters.

### Verify

Run `node --test tests/*.test.mjs` with Node.js 22.12 or later.

### Package for the Chrome Web Store

Run this command from the repository root to package the first release candidate.

```sh
python3 scripts/package-extension.py time-tracking v0.0.1-rc.0
```

The command writes `dist/time-tracking.zip`. Omit the tag to package the current commit.
