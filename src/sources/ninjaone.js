import { ninjaAsset, ninjaServerNeedsDetail } from "../assets.js";
import { assertHostname, originOf } from "../hosts.js";
import { acquireClientCredentialsToken } from "./oauth.js";
import { readOnlyGet } from "./read-only-http.js";

const NINJA_SCOPE = "monitoring";
const NINJA_SUFFIXES = ["ninjarmm.com", "ninjaone.com"];

function pick(credentials) {
  return {
    baseUrl: String(credentials?.baseUrl ?? "").trim(),
    clientId: String(credentials?.clientId ?? ""),
    clientSecret: String(credentials?.clientSecret ?? ""),
  };
}

export class NinjaOneClient {
  constructor({ credentials, fetchImpl } = {}) {
    this.credentials = pick(credentials);
    this.fetchImpl = fetchImpl;
  }

  async collect() {
    const { baseUrl, clientId, clientSecret } = this.credentials;
    if (!baseUrl || !clientId || !clientSecret) {
      throw new Error("Credentials are not configured");
    }
    const origin = originOf(baseUrl);
    const host = new URL(origin).hostname;
    assertHostname(host, NINJA_SUFFIXES, "NinjaOne");
    const token = await acquireClientCredentialsToken({
      tokenUrl: `${origin}/ws/oauth/token`,
      clientId,
      clientSecret,
      scope: NINJA_SCOPE,
      fetchImpl: this.fetchImpl,
      allowedHost: host,
    });
    const headers = { authorization: `Bearer ${token}`, accept: "application/json" };
    const organizations = await readPages(`${origin}/v2/organizations`, headers, this.fetchImpl);
    const listed = await readPages(`${origin}/v2/devices-detailed`, headers, this.fetchImpl);
    const devices = await enrichServers(origin, headers, this.fetchImpl, listed);
    const counts = new Map();
    for (const device of devices) {
      const orgId = device.organizationId ?? device.organization_id;
      if (orgId == null) continue;
      const key = String(orgId);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const customers = organizations.map((org) => {
      const externalId = String(org.id ?? "");
      const deviceCount = counts.get(externalId) ?? 0;
      const assets = devices
        .filter((device) => String(device.organizationId ?? device.organization_id ?? "") === externalId)
        .map((device) => ninjaAsset(device))
        .filter(Boolean);
      return {
        externalId,
        externalName: String(org.name ?? ""),
        enabled: true,
        deviceCount,
        licenseCount: null,
        licenses: [],
        assets,
        error: null,
      };
    });
    return { customers };
  }
}

async function enrichServers(origin, headers, fetchImpl, devices) {
  const enriched = [];
  for (const device of devices) {
    if (!ninjaServerNeedsDetail(device)) {
      enriched.push(device);
      continue;
    }
    const id = device?.id ?? device?.deviceId;
    if (id == null || String(id).trim() === "") {
      enriched.push(device);
      continue;
    }
    try {
      const detail = await readOnlyGet(`${origin}/v2/device/${encodeURIComponent(String(id))}`, { headers, fetchImpl });
      enriched.push(mergeDevice(device, detail));
    } catch {
      enriched.push(device);
    }
  }
  return enriched;
}

function mergeDevice(base, extra) {
  if (!extra || typeof extra !== "object" || Array.isArray(extra)) return base;
  return mergeRecord(base, extra);
}

function mergeRecord(base, extra) {
  const out = base && typeof base === "object" && !Array.isArray(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(extra)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      out[key] = mergeRecord(out[key], value);
      continue;
    }
    if (value != null && String(value).trim() !== "") out[key] = value;
    else if (out[key] == null) out[key] = value;
  }
  return out;
}

async function readPages(firstUrl, headers, fetchImpl) {
  const items = [];
  let after = null;
  for (let page = 0; page < 100; page += 1) {
    const url = new URL(firstUrl);
    url.searchParams.set("pageSize", "200");
    if (after != null) url.searchParams.set("after", String(after));
    const payload = await readOnlyGet(url, { headers, fetchImpl });
    const batch = Array.isArray(payload) ? payload : payload?.results || payload?.items || [];
    items.push(...batch);
    if (batch.length < 200) break;
    const last = batch[batch.length - 1];
    const next = last?.id;
    if (next == null || String(next) === String(after)) break;
    after = next;
  }
  return items;
}
