import { assertHostname, hostnameOf } from "../hosts.js";
import { acquireClientCredentialsToken } from "./oauth.js";
import { readOnlyGet } from "./read-only-http.js";

const LOGIN_SUFFIXES = ["microsoftonline.com", "microsoftonline.us"];
const GRAPH_SUFFIXES = ["microsoft.com", "microsoft.us"];
const GRAPH_SCOPE = "https://graph.microsoft.com/.default";

function pick(credentials) {
  return {
    clientId: String(credentials?.clientId ?? ""),
    clientSecret: String(credentials?.clientSecret ?? ""),
    loginHost: hostnameOf(credentials?.loginHost, "login.microsoftonline.com"),
    graphHost: hostnameOf(credentials?.graphHost, "graph.microsoft.com"),
  };
}

export class Microsoft365Client {
  constructor({ credentials, mappings = [], fetchImpl } = {}) {
    this.credentials = pick(credentials);
    this.mappings = mappings;
    this.fetchImpl = fetchImpl;
  }

  async collect() {
    const { clientId, clientSecret, loginHost, graphHost } = this.credentials;
    if (!clientId || !clientSecret) throw new Error("Credentials are not configured");
    assertHostname(loginHost, LOGIN_SUFFIXES, "Microsoft login");
    assertHostname(graphHost, GRAPH_SUFFIXES, "Microsoft Graph");
    const customers = [];
    for (const mapping of this.mappings) {
      const tenantId = String(mapping.external_id ?? "").trim();
      const externalName = String(mapping.external_name ?? "").trim() || tenantId;
      if (!tenantId) {
        customers.push(emptyCustomer(tenantId, externalName, "Entra tenant id is required"));
        continue;
      }
      if (!/^[0-9a-fA-F-]{8,}$/.test(tenantId) && !/^[A-Za-z0-9.-]+$/.test(tenantId)) {
        customers.push(emptyCustomer(tenantId, externalName, "Entra tenant id is not valid"));
        continue;
      }
      try {
        const token = await acquireClientCredentialsToken({
          tokenUrl: `https://${loginHost}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
          clientId,
          clientSecret,
          scope: GRAPH_SCOPE,
          fetchImpl: this.fetchImpl,
          allowedHost: loginHost,
        });
        const payload = await readOnlyGet(`https://${graphHost}/v1.0/subscribedSkus`, {
          fetchImpl: this.fetchImpl,
          headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        });
        customers.push(normalizeSkus(tenantId, externalName, payload));
      } catch (error) {
        const status = error.status;
        if (status === 404) {
          customers.push({
            externalId: tenantId,
            externalName,
            enabled: false,
            deviceCount: null,
            licenseCount: 0,
            licenses: [],
            error: null,
            status: "not_found",
          });
        } else {
          customers.push(emptyCustomer(tenantId, externalName, error.message));
        }
      }
    }
    return { customers };
  }
}

function emptyCustomer(externalId, externalName, error) {
  return {
    externalId,
    externalName,
    enabled: null,
    deviceCount: null,
    licenseCount: null,
    licenses: [],
    error,
  };
}

function normalizeSkus(externalId, externalName, payload) {
  const values = Array.isArray(payload?.value) ? payload.value : [];
  const licenses = values.map((sku) => ({
    name: sku.skuPartNumber || sku.skuId || "Unknown SKU",
    count: Number(sku.consumedUnits ?? 0),
    enabled: Number(sku.prepaidUnits?.enabled ?? 0),
  }));
  const licenseCount = licenses.reduce((sum, license) => sum + license.count, 0);
  const purchased = licenses.reduce((sum, license) => sum + license.enabled, 0);
  return {
    externalId,
    externalName,
    enabled: purchased > 0 || licenseCount > 0,
    deviceCount: null,
    licenseCount,
    licenses,
    error: null,
  };
}
