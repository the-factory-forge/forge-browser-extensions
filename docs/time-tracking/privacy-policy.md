# Forge Time Tracking privacy policy

The Corner Factory SA provides the Forge Time Tracking browser extension. You choose the Forge server that receives your time entries.

## Data used to track time

The extension reads your current timer, user identifier and accessible projects from that server. When you start a timer from the toolbar, it sends your chosen project and optional task name. When you start one from GitHub, the task includes the repository name, issue number and issue title. The extension also sends timer actions and the current entry's revision to your Forge server so it can apply changes to the correct entry.

Your browser uses your existing Forge sign-in cookie to authenticate requests to your chosen server. The extension periodically asks that server whether a timer is running so it can update the toolbar icon.

## Storage and sharing

The extension saves the server address and project preferences in your browser. Timer requests go to the Forge server you configure. The extension includes no advertising or analytics service. Your Forge server operator manages the stored time entries and access to them.

## Your controls

Choose Settings, then Disconnect to remove the saved connection and its project preferences from the extension. To review or delete entries already saved in Forge, use that service or contact the organization that operates it.

For questions about the extension, [contact The Corner Factory](https://the-corner.swiss/contact).
