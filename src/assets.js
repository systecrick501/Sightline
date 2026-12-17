const RENEWAL_KEYS = new Set([
  "renewal",
  "renewaldate",
  "supportexpiration",
  "supportexpires",
  "supportexpiry",
  "supportexpirydate",
  "licenseexpiration",
  "licenseexpiry",
  "licenseexpirydate",
  "expiration",
  "expirationdate",
  "expires",
  "expiry",
  "expirydate",
  "enddate",
  "warrantyend",
  "warrantyexpiration",
  "warrantyexpiry",
]);

const EOL_KEYS = new Set([
  "endoflife",
  "endoflifedate",
  "eol",
  "eoldate",
  "endofsupport",
  "endofsupportdate",
  "hardwareeol",
  "lifecycleend",
  "lifecycleenddate",
]);

const SERVER_CLASSES = new Set(["VMWARE_VM_HOST", "HYPERV_VMM_HOST"]);

function keyName(key) {
  return String(key).toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function parseDate(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value >= 1e11 ? value : value >= 1e9 ? value * 1000 : NaN;
    if (!Number.isFinite(ms)) return null;
    return isoDay(new Date(ms));
  }
  const text = String(value).trim();
  if (!text || text === "0") return null;
  if (/^\d{10,13}$/.test(text)) return parseDate(Number(text));
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return isoDay(new Date(text));
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) return null;
  return isoDay(new Date(parsed));
}

function isoDay(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const iso = date.toISOString().slice(0, 10);
  const year = Number(iso.slice(0, 4));
  if (year < 1990 || year > 2200) return null;
  return iso;
}

export function datesFrom(record) {
  const renewal = [];
  const eol = [];
  walk(record, 0, renewal, eol);
  renewal.sort();
  eol.sort();
  return { renewal: renewal[0] || null, eol: eol[0] || null };
}

function walk(value, depth, renewal, eol) {
  if (!value || typeof value !== "object" || depth > 3) return;
  if (Array.isArray(value)) {
    for (const item of value) walk(item, depth + 1, renewal, eol);
    return;
  }
  for (const [key, inner] of Object.entries(value)) {
    const name = keyName(key);
    if (RENEWAL_KEYS.has(name)) {
      const date = parseDate(inner);
      if (date) renewal.push(date);
    }
    if (EOL_KEYS.has(name)) {
      const date = parseDate(inner);
      if (date) eol.push(date);
    }
    if (inner && typeof inner === "object") walk(inner, depth + 1, renewal, eol);
  }
}

function firstText(record, keys) {
  for (const key of keys) {
    const value = record?.[key];
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return "";
}

export function ninjaKind(nodeClass) {
  const value = String(nodeClass || "").trim().toUpperCase();
  if (!value) return null;
  if (value.includes("FIREWALL")) return "firewall";
  if (value.includes("SERVER") || SERVER_CLASSES.has(value)) return "server";
  return null;
}

export function ninjaAsset(device) {
  const kind = ninjaKind(device?.nodeClass ?? device?.node_class);
  if (!kind) return null;
  const name = firstText(device, ["displayName", "systemName", "dnsName", "name"]) || "Server";
  const deviceId = firstText(device, ["id", "uid"]) || name;
  const dates = datesFrom(device);
  return {
    kind,
    deviceId,
    name,
    osFirmware: platformFrom(device),
    renewalDate: dates.renewal,
    endOfLifeDate: dates.eol,
  };
}

export function sonicWallAsset(device) {
  if (!device || typeof device !== "object" || Array.isArray(device)) return null;
  const name = firstText(device, ["friendlyName", "deviceName", "name", "productName", "serialNumber", "serial"]);
  const deviceId = firstText(device, ["serialNumber", "serial", "id", "deviceId"]) || name;
  if (!deviceId) return null;
  const dates = datesFrom(device);
  return {
    kind: "firewall",
    deviceId,
    name: name || deviceId,
    osFirmware: platformFrom(device),
    renewalDate: dates.renewal,
    endOfLifeDate: dates.eol,
  };
}

const PLATFORM_KEYS = [
  "osName",
  "operatingSystem",
  "operatingSystemName",
  "firmwareVersion",
  "firmware",
  "sonicOsVersion",
  "swVersion",
  "softwareVersion",
  "os",
];

function platformText(value) {
  if (typeof value === "string" || typeof value === "number") {
    const text = String(value).trim();
    return text && text !== "0" ? text : "";
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return firstText(value, ["name", "osName", "version", "firmwareVersion"]);
  }
  return "";
}

export function platformFrom(record) {
  if (!record || typeof record !== "object") return null;
  for (const key of PLATFORM_KEYS) {
    if (!Object.hasOwn(record, key)) continue;
    const text = platformText(record[key]);
    if (text) return text;
  }
  return null;
}

export function expirationOf(renewal, endOfLife) {
  const dates = [renewal, endOfLife].filter(Boolean).map((value) => String(value).slice(0, 10)).sort();
  return dates[0] || null;
}

export function expiresWithinSixMonths(expiration, now = new Date()) {
  if (!expiration) return false;
  const today = new Date(now);
  if (Number.isNaN(today.getTime())) return false;
  const limit = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  limit.setUTCMonth(limit.getUTCMonth() + 6);
  return String(expiration).slice(0, 10) <= limit.toISOString().slice(0, 10);
}

export function sonicWallProducts(tenant) {
  const lists = [tenant?.products, tenant?.arrProducts, tenant?.registeredProducts];
  return lists.flatMap((list) => (Array.isArray(list) ? list : []));
}
