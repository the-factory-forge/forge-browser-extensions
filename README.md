# Forge browser extensions

## Time Tracking

Open the Corner **C** in the Chromium toolbar to record time from any tab. Pick a project, enter an optional task name and choose **Start**. Use **Stop timer** to save the entry, or the trash icon beside it to delete the running entry and discard its tracked time. Deletion asks you to confirm the task. You can also switch to another task. On a GitHub issue, click **Start timer** to track its repository, issue number and title. The extension matches the repository name to a Forge project you can track. For example, `the-corner-factory/up4it` matches **Up4it**. GitHub Projects issue panes use the selected issue’s repository. When no project matches and you can create Forge projects, **Start timer** asks you to confirm creating a project named after the repository and tracking the issue on it. If another timer is running, the confirmation also names the timer that will stop. Multiple matches require choosing a project from the toolbar.

Pin the Corner **C** to see a green dot in the icon’s upper-right corner while your timer runs. Starting or stopping from GitHub or the toolbar updates it immediately. While the popup is closed, the extension checks Forge about once a minute. Hover over the icon for its status. If Forge is unreachable, the badge clears until the next successful check.

### Install and connect

1. Install Forge Time Tracking in Chrome. For local development, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the [time-tracking](./time-tracking) folder.
2. In the same browser profile, sign in to your Forge site, open **Time Tracking**, and click **Connect browser extension**.
3. The extension shows the requesting site's address. Check it, click **Connect**, then allow access to that site if Chrome asks. When the extension confirms the connection, choose **Return to Forge**. Reload any GitHub issue that was already open when you installed the extension.

Connecting a different site replaces the current connection after the new site verifies your session. For older Forge sites or a custom endpoint, you can still enter the full HTTPS API endpoint in the extension's **Settings**. Local development also supports HTTP on `localhost` and `127.0.0.1`. **Disconnect** forgets the endpoint and its project preferences.

Existing installations keep their previously configured Forge site. The toolbar remembers its project choice per endpoint and employee. Chromium must allow extension requests to carry the site's session cookie. [Chromium extension cookie behavior](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies#partitioning-and-samesite-behavior)

### Host contract

Deploy the site's [Time Tracking extension adapter](https://github.com/the-factory-forge/forge-registry/blob/main/docs/time-tracking.md#browser-extension) at `/api/extensions/time-tracking` with the host's staff session resolver, permitted projects and timer service. Site pairing derives that endpoint from the requesting tab's origin. The worker sends credentialed JSON requests using the browser's Forge session cookie.

The registry handler defaults to the official Web Store extension, `cendminghofpnifmgijgjjighmidoiao`. To also support the unpacked build for development, configure the handler's `extensionOrigin` as `chrome-extension://hlhbbgmbfabhkeijojpahcfnkehdjagl`.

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

Run this command from the repository root to package the extension from the current commit.

```sh
python3 scripts/package-extension.py time-tracking
```

The command writes `dist/time-tracking.zip`. Pass a release tag as the second argument to package that revision.
