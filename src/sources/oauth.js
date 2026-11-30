import { assertHttpsUrl } from "../hosts.js";

export async function acquireClientCredentialsToken({
  tokenUrl,
  clientId,
  clientSecret,
  scope,
  fetchImpl = globalThis.fetch,
  allowedHost,
}) {
  const url = assertHttpsUrl(tokenUrl);
  if (allowedHost && url.hostname.toLowerCase() !== allowedHost.toLowerCase()) {
    throw new Error(`Refusing token host ${url.hostname}`);
  }
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
    scope,
  });
  const response = await fetchImpl(url, {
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
    throw new Error(`Token request to ${url.host} failed (${response.status})`);
  }
  return payload.access_token;
}
