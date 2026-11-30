const SOURCE_SUFFIXES = [
  "microsoft.com",
  "microsoft.us",
  "microsoftonline.com",
  "microsoftonline.us",
  "ninjarmm.com",
  "ninjaone.com",
  "huntress.io",
  "avanan.net",
  "mysonicwall.com",
  "sonicwall.com",
];

export function hostnameOf(value, fallbackHost) {
  const raw = String(value ?? "").trim();
  if (!raw) return fallbackHost;
  try {
    if (raw.includes("://")) return new URL(raw).hostname.toLowerCase();
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  return raw.toLowerCase();
}

export function originOf(value, fallbackOrigin) {
  const raw = String(value ?? "").trim();
  const basis = raw || fallbackOrigin;
  const url = basis.includes("://") ? new URL(basis) : new URL(`https://${basis}`);
  url.hash = "";
  url.search = "";
  url.pathname = "";
  return url.origin;
}

function suffixMatch(hostname, suffix) {
  const host = hostname.toLowerCase();
  return host === suffix || host.endsWith(`.${suffix}`);
}

export function isSourceVendorHost(hostname) {
  return SOURCE_SUFFIXES.some((suffix) => suffixMatch(hostname, suffix));
}

export function assertHostname(hostname, suffixes, label) {
  const host = String(hostname || "").toLowerCase();
  const ok = suffixes.some((suffix) => suffixMatch(host, suffix));
  if (!ok) {
    throw new Error(`Refusing ${label} host ${hostname}`);
  }
  return host;
}

export function assertNotSourceVendor(hostname, label) {
  if (isSourceVendorHost(hostname)) {
    throw new Error(`Refusing to send Halo credentials to ${hostname} (${label})`);
  }
}

export function assertHttpsUrl(url) {
  const parsed = url instanceof URL ? url : new URL(String(url));
  const host = parsed.hostname.toLowerCase();
  const testHost = host === "127.0.0.1" || host.endsWith(".test");
  if (parsed.protocol === "https:") return parsed;
  if (parsed.protocol === "http:" && testHost) return parsed;
  throw new Error(`Refusing non-HTTPS URL ${parsed.origin}`);
}
