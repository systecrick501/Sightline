import { assertHostname, originOf } from "../hosts.js";
import { readOnlyGet } from "./read-only-http.js";

const HUNTRESS_SUFFIXES = ["huntress.io"];

function pick(credentials) {
  return {
    baseUrl: String(credentials?.baseUrl ?? "").trim(),
    apiKey: String(credentials?.apiKey ?? ""),
    apiSecret: String(credentials?.apiSecret ?? ""),
  };
}

export class HuntressClient {
  constructor({ credentials, fetchImpl } = {}) {
    this.credentials = pick(credentials);
    this.fetchImpl = fetchImpl;
  }

  async collect() {
    const { apiKey, apiSecret } = this.credentials;
    if (!apiKey || !apiSecret) throw new Error("Credentials are not configured");
    const origin = originOf(this.credentials.baseUrl, "https://api.huntress.io");
    const host = new URL(origin).hostname;
    assertHostname(host, HUNTRESS_SUFFIXES, "Huntress");
    const headers = {
      authorization: `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString("base64")}`,
      accept: "application/json",
    };
    const organizations = await listCollection(`${origin}/v1/organizations`, "organizations", headers, this.fetchImpl);
    const agents = await listCollection(`${origin}/v1/agents`, "agents", headers, this.fetchImpl);
    const counts = new Map();
    for (const agent of agents) {
      const orgId = agent.organization_id ?? agent.organizationId;
      if (orgId == null) continue;
      const key = String(orgId);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const customers = organizations.map((org) => {
      const externalId = String(org.id ?? "");
      return {
        externalId,
        externalName: String(org.name ?? ""),
        enabled: true,
        deviceCount: counts.get(externalId) ?? 0,
        licenseCount: null,
        licenses: [],
        error: null,
      };
    });
    return { customers };
  }
}

async function listCollection(firstUrl, key, headers, fetchImpl) {
  const items = [];
  let pageToken = "";
  for (let page = 0; page < 50; page += 1) {
    const url = new URL(firstUrl);
    url.searchParams.set("limit", "500");
    if (pageToken) url.searchParams.set("page_token", pageToken);
    const payload = await readOnlyGet(url, { headers, fetchImpl });
    const batch = Array.isArray(payload) ? payload : payload?.[key] || [];
    items.push(...batch);
    pageToken = payload?.pagination?.next_page_token || "";
    if (!pageToken) break;
  }
  return items;
}
