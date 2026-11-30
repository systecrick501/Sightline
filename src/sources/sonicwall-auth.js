import { assertHostname, assertHttpsUrl, originOf } from "../hosts.js";

async function readResponse(response, host, pathname) {
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    throw new Error(`POST ${host}${pathname} failed (${response.status})`);
  }
  return body;
}

export async function requestAccessCode({
  apiKey,
  tenantId,
  mswApiBase = "https://api.mysonicwall.com",
  fetchImpl = globalThis.fetch,
}) {
  const origin = originOf(mswApiBase, "https://api.mysonicwall.com");
  const url = assertHttpsUrl(`${origin}/api/generate-cscaccesscode`);
  assertHostname(url.hostname, ["mysonicwall.com"], "MySonicWall");
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "x-api-key": apiKey,
    },
    body: JSON.stringify({ tenantId, tileName: "ISNSMSAFEENABLED" }),
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await readResponse(response, url.host, url.pathname);
  const code = payload?.content?.accessCode;
  if (!code) throw new Error("MySonicWall did not return an NSM access code");
  return code;
}

export async function requestNsmSession({
  nsmBaseUrl,
  tenantSerial,
  accessCode,
  fetchImpl = globalThis.fetch,
}) {
  const origin = originOf(nsmBaseUrl);
  const url = assertHttpsUrl(`${origin}/api/manager/auth/sso`);
  assertHostname(url.hostname, ["sonicwall.com"], "SonicWall NSM");
  if (url.hostname.endsWith("mysonicwall.com")) {
    throw new Error("Refusing NSM session host");
  }
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ tenantSerial, code: accessCode }),
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await readResponse(response, url.host, url.pathname);
  const token = payload?.status?.info?.[0]?.message;
  if (!token) throw new Error("NSM did not return a session token");
  return token;
}
