import { sonicWallAsset, sonicWallProducts } from "../assets.js";
import { assertHostname, originOf } from "../hosts.js";
import { readOnlyGet } from "./read-only-http.js";
import { requestAccessCode, requestNsmSession } from "./sonicwall-auth.js";

function pick(credentials) {
  return {
    baseUrl: String(credentials?.baseUrl ?? "").trim(),
    nsmBaseUrl: String(credentials?.nsmBaseUrl ?? "").trim(),
    apiKey: String(credentials?.apiKey ?? ""),
  };
}

export class SonicWallClient {
  constructor({ credentials, fetchImpl } = {}) {
    this.credentials = pick(credentials);
    this.fetchImpl = fetchImpl;
  }

  async collect() {
    const { apiKey } = this.credentials;
    if (!apiKey) throw new Error("Credentials are not configured");
    const mswOrigin = originOf(this.credentials.baseUrl, "https://mysonicwall.com");
    const nsmOrigin = originOf(this.credentials.nsmBaseUrl, "https://nsm-uswest.sonicwall.com");
    assertHostname(new URL(mswOrigin).hostname, ["mysonicwall.com"], "MySonicWall");
    const nsmHost = new URL(nsmOrigin).hostname;
    assertHostname(nsmHost, ["sonicwall.com"], "SonicWall NSM");
    if (nsmHost.endsWith("mysonicwall.com")) throw new Error("NSM base URL must be an NSM host");

    const content = await readOnlyGet(`${mswOrigin}/api/hgms/get-cloud-tenants`, {
      fetchImpl: this.fetchImpl,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "x-api-key": apiKey,
      },
    });
    const tenants = content?.content?.arrTenants || content?.arrTenants || [];
    const customers = [];
    for (const tenant of tenants) {
      customers.push(await this.#customerFromTenant(tenant, nsmOrigin, apiKey));
    }
    return { customers };
  }

  async #customerFromTenant(tenant, nsmOrigin, apiKey) {
    const externalId = String(tenant.productGroupID ?? tenant.tenantId ?? tenant.id ?? "");
    const externalName = String(tenant.name ?? tenant.tenantName ?? externalId);
    const service = (tenant.cloudServices || []).find((item) => item.serviceName === "NGMGMT")
      || (tenant.cloudServices || []).find((item) =>
        String(item.serviceNameDisp || "").toLowerCase().includes("network security manager"));
    if (!externalId || !service?.tenantSerial) {
      const productCount = numberOrNull(tenant.productCount);
      const assets = sonicWallProducts(tenant).map((product) => sonicWallAsset(product)).filter(Boolean);
      return {
        externalId,
        externalName,
        enabled: true,
        deviceCount: productCount ?? assets.length,
        licenseCount: null,
        licenses: [],
        assets,
        error: null,
        status: service ? "missing_nsm_serial" : "no_nsm_service",
      };
    }
    try {
      const accessCode = await requestAccessCode({
        apiKey,
        tenantId: externalId,
        fetchImpl: this.fetchImpl,
      });
      const session = await requestNsmSession({
        nsmBaseUrl: nsmOrigin,
        tenantSerial: service.tenantSerial,
        accessCode,
        fetchImpl: this.fetchImpl,
      });
      const payload = await readOnlyGet(`${nsmOrigin}/api/manager/devices/tenant`, {
        fetchImpl: this.fetchImpl,
        headers: { authorization: `Bearer ${session}`, accept: "application/json" },
      });
      const devices = Array.isArray(payload)
        ? payload
        : payload?.devices || payload?.content || [];
      return normalizeDevices(externalId, externalName, devices);
    } catch (error) {
      return {
        externalId,
        externalName,
        enabled: null,
        deviceCount: null,
        licenseCount: null,
        licenses: [],
        error: error.message,
      };
    }
  }
}

function normalizeDevices(externalId, externalName, devices) {
  const licenses = [];
  let sawLicenseField = false;
  for (const device of devices) {
    const entries = licenseEntries(device);
    if (entries) {
      sawLicenseField = true;
      licenses.push(...entries);
    }
  }
  return {
    externalId,
    externalName,
    enabled: true,
    deviceCount: devices.length,
    licenseCount: sawLicenseField ? licenses.length : null,
    licenses,
    assets: devices.map((device) => sonicWallAsset(device)).filter(Boolean),
    error: null,
  };
}

function licenseEntries(device) {
  const raw = device.licenses3 ?? device.licenses;
  if (raw == null) return null;
  const list = Array.isArray(raw) ? raw : Object.values(raw);
  return list
    .map((entry) => {
      if (typeof entry === "string") return { name: entry, count: 1 };
      const name = entry?.name || entry?.serviceName || entry?.licenseName || entry?.sku;
      if (!name) return null;
      return { name: String(name), count: Number(entry.count ?? entry.nodeCount ?? 1) };
    })
    .filter(Boolean);
}

function numberOrNull(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
