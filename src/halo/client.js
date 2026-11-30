import { assertHostname, assertHttpsUrl, assertNotSourceVendor, hostnameOf } from "../hosts.js";

const ALLOWED_PATHS = new Set(["/ClientContract", "/Asset"]);

function pick(config) {
  return {
    authUrl: String(config?.authUrl ?? "").trim(),
    resourceUrl: String(config?.resourceUrl ?? "").trim().replace(/\/$/, ""),
    clientId: String(config?.clientId ?? ""),
    clientSecret: String(config?.clientSecret ?? ""),
    tenant: String(config?.tenant ?? "").trim(),
    scope: String(config?.scope ?? "").trim() || "all",
  };
}

export class HaloClient {
  constructor({ config, fetchImpl } = {}) {
    this.config = pick(config);
    this.fetchImpl = fetchImpl ?? globalThis.fetch;
  }

  async push(requests) {
    const token = await this.#token();
    const results = [];
    for (const request of requests) {
      results.push(await this.#postUpdate(request, token));
    }
    return results;
  }

  async #token() {
    const { authUrl, clientId, clientSecret, tenant, scope } = this.config;
    if (!authUrl || !clientId || !clientSecret) {
      throw new Error("Halo credentials are not configured");
    }
    const url = assertHttpsUrl(authUrl);
    assertNotSourceVendor(url.hostname, "Halo token");
    if (tenant && !url.searchParams.has("tenant")) url.searchParams.set("tenant", tenant);
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      scope,
    });
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body,
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!response.ok || !payload?.access_token) {
      throw new Error(`Halo token request failed (${response.status})`);
    }
    return payload.access_token;
  }

  async #postUpdate(request, token) {
    if (request?.method !== "POST") throw new Error("Halo importer only sends POST updates");
    if (!ALLOWED_PATHS.has(request.path)) throw new Error(`Unexpected Halo path ${request.path}`);
    if (!Array.isArray(request.body) || request.body.length === 0) {
      throw new Error("Halo update body must be a non-empty array");
    }
    const body = request.body.map((row) => {
      const id = Number(row?.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw new Error("Refusing a Halo write that would create a record");
      }
      const customfields = Array.isArray(row.customfields)
        ? row.customfields.map((field) => ({
            name: String(field.name),
            value: String(field.value ?? ""),
          }))
        : [];
      return { id, customfields };
    });
    const resource = assertHttpsUrl(this.config.resourceUrl);
    assertNotSourceVendor(resource.hostname, "Halo API");
    const url = assertHttpsUrl(`${resource.origin}${resource.pathname}${request.path}`);
    if (url.hostname !== resource.hostname) {
      throw new Error("Halo update host does not match the resource URL");
    }
    assertHostname(url.hostname, [url.hostname], "Halo");
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Halo ${request.path} failed (${response.status})`);
    }
    return { path: request.path, status: response.status, body: text.slice(0, 500) };
  }
}

export function haloHost(config) {
  return hostnameOf(config?.resourceUrl, "");
}
