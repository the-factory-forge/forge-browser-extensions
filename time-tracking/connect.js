import { sitePermission } from "./site.js";

const byId = id => document.getElementById(id);
const confirm = byId("confirm");
const back = byId("back");
const status = byId("status");
const nonce = location.hash.slice(1);
let proposal;

async function request(type, details = {}) {
  const result = await chrome.runtime.sendMessage({ type, nonce, ...details });
  if (!result?.ok) throw Object.assign(new Error(result?.error || "The connection request could not be verified."), { status: result?.status });
  return result;
}

async function review() {
  try {
    proposal = await request("reviewPairing");
    byId("site").textContent = proposal.origin;
    if (proposal.previousEndpoint && new URL(proposal.previousEndpoint).origin !== proposal.origin) {
      byId("previous").textContent = "This will replace your connection to " + new URL(proposal.previousEndpoint).origin + ".";
      byId("previous").hidden = false;
    }
    status.textContent = "The extension will use your Forge login to read and update your timer on this site.";
    confirm.disabled = false;
  } catch (error) {
    status.textContent = error.message;
    confirm.hidden = true;
    back.textContent = "Go back";
  }
}

confirm.addEventListener("click", async () => {
  if (!proposal || confirm.disabled) return;
  confirm.disabled = true;
  back.disabled = true;
  try {
    // Chrome requires the permission prompt to start inside the user's click.
    const allowed = await chrome.permissions.request({ origins: [sitePermission(proposal.origin)] });
    if (!allowed) throw new Error("Allow access to this site to connect. You can try again or cancel.");
    status.textContent = "Checking your Forge session…";
    await request("confirmPairing", { reviewedOrigin: proposal.origin, previousEndpoint: proposal.previousEndpoint });
    proposal = null;
    byId("heading").textContent = "Site connected";
    byId("previous").hidden = true;
    status.textContent = "You can now use the timer from GitHub or the Corner toolbar icon.";
    confirm.hidden = true;
    back.textContent = "Return to Forge";
  } catch (error) {
    status.textContent = error.message;
    if (error.status === 409 || error.status === 410) {
      confirm.hidden = true;
      back.textContent = "Return to Forge";
    } else {
      confirm.disabled = false;
    }
  } finally {
    back.disabled = false;
    if (confirm.hidden) back.focus();
  }
});

back.addEventListener("click", async () => {
  if (back.disabled) return;
  back.disabled = true;
  confirm.disabled = true;
  try {
    if (proposal) await request("cancelPairing");
  } catch {
    // The site may already have replaced or withdrawn this proposal.
  } finally {
    history.back();
  }
});

review();
