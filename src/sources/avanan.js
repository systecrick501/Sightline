import { createHash, randomUUID } from "node:crypto";
import { assertHostname, originOf } from "../hosts.js";
import { readOnlyGet } from "./read-only-http.js";

const AVANAN_SUFFIXES = ["avanan.net"];

export function avananSignature({ requestId, clientId, date, secret, requestString = "" }) {
  const raw = `${requestId}${clientId}${date}${requestString}${secret}`;
  const encoded = Buffer.from(raw, "utf8").toString("base64");
  return createHash("sha256").update(encoded).digest("hex");
}

export function avananDate(now = new Date()) {
  return now.toISOString().replace(/Z$/, "");
}

function pick(credentials) {
  return {
    baseUrl: String(credentials?.baseUrl ?? "").trim(),
    clientId: String(credentials?.clientId ?? ""),
    clientSecret: String(credentials?.clientSecret ?? ""),
  };
}

export class AvananClient {
  constructor({ credentials, fetchImpl, now } = {}) {
    this.credentials = pick(credentials);
    this.fetchImpl = fetchImpl;
    this.now = now ?? (() => new Date());
  }

  async collect() {
    const { baseUrl, clientId, clientSecret } = this.credentials;
    if (!baseUrl || !clientId || !clientSecret) {
      throw new Error("Credentials are not configured");
    }
    const origin = originOf(baseUrl);
    const host = new URL(origin).hostname;
    assertHostname(host, AVANAN_SUFFIXES, "Avanan");
    const token = await this.#getToken(origin);
    const tenantsPayload = await this.#signedGet(origin, "/v1.0/msp/tenants", token);
    const licensesPayload = await this.#signedGet(origin, "/v1.0/msp/licenses", token);
    const licenseNames = licenseCatalog(licensesPayload);
    const tenants = unwrapList(tenantsPayload);
    const customers = tenants.map((tenant) => normalizeTenant(tenant, licenseNames));
    return { customers };
  }

  async #getToken(origin) {
    const body = await this.#signedGet(origin, "/v1.0/auth", "");
    const token = typeof body === "string" ? body.trim().replace(/^"|"$/g, "") : body?.token || body?.access_token;
    if (!token) throw new Error("Avanan token response was empty");
    return token;
  }

  async #signedGet(origin, pathname, token) {
    const requestId = randomUUID();
    const date = avananDate(this.now());
    const requestString = pathname === "/v1.0/auth" ? "" : pathname;
    const headers = {
      accept: "application/json",
      "x-av-req-id": requestId,
      "x-av-app-id": this.credentials.clientId,
      "x-av-date": date,
      "x-av-token": token,
      "x-av-sig": avananSignature({
        requestId,
        clientId: this.credentials.clientId,
        date,
        secret: this.credentials.clientSecret,
        requestString,
      }),
    };
    return readOnlyGet(`${origin}${pathname}`, { headers, fetchImpl: this.fetchImpl });
  }
}

function unwrapList(payload) {
  if (Array.isArray(payload)) return payload;
  const data = payload?.responseData ?? payload?.data ?? [];
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.TenantList)) return data.TenantList;
  return [];
}

function licenseCatalog(payload) {
  const names = new Map();
  for (const license of unwrapList(payload)) {
    const id = license.id ?? license.codeName;
    const name = license.displayName || license.codeName || license.name;
    if (id != null && name) names.set(String(id), String(name));
    if (license.codeName && name) names.set(String(license.codeName), String(name));
  }
  return names;
}

function normalizeTenant(tenant, licenseNames) {
  const externalId = String(tenant.id ?? tenant.domain ?? "");
  const externalName = String(tenant.domain ?? tenant.name ?? externalId);
  const statusText = JSON.stringify(tenant.status ?? "").toLowerCase();
  const disabled = statusText.includes("disabled") || statusText.includes("inactive");
  const packageName = packageLabel(tenant.package, licenseNames);
  const licenseCount = numberOrNull(tenant.maxLicensedUsers) ?? numberOrNull(tenant.users) ?? 0;
  return {
    externalId,
    externalName,
    enabled: !disabled,
    deviceCount: null,
    licenseCount,
    licenses: packageName ? [{ name: packageName, count: licenseCount }] : [],
    error: null,
  };
}

function packageLabel(pkg, licenseNames) {
  if (!pkg) return "";
  if (typeof pkg === "string") return licenseNames.get(pkg) || pkg;
  const keys = [pkg.codeName, pkg.id, pkg.name].filter((value) => value != null).map(String);
  for (const key of keys) {
    if (licenseNames.has(key)) return licenseNames.get(key);
  }
  return String(pkg.displayName || pkg.name || pkg.codeName || "");
}

function numberOrNull(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
