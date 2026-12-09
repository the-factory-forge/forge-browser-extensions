export function endpointUrl(input) {
  const invalid = "Enter a full HTTPS API endpoint, such as https://forge.example.com/api/extensions/time-tracking.";
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error(invalid);
  }
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if ((!local && url.protocol !== "https:") || url.username || url.password ||
      url.hostname.includes("*") || url.hash) {
    throw new Error(invalid);
  }
  return url.href;
}

export function sitePermission(endpoint) {
  const url = new URL(endpoint);
  return url.protocol + "//" + url.hostname + "/*";
}
