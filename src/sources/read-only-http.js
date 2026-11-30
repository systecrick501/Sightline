import { assertHttpsUrl } from "../hosts.js";

export async function readOnlyGet(url, { headers = {}, fetchImpl = globalThis.fetch, signal } = {}) {
  const parsed = assertHttpsUrl(url);
  const response = await fetchImpl(parsed, {
    method: "GET",
    headers,
    signal: signal ?? AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let body = text;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  } else {
    body = null;
  }
  if (!response.ok) {
    const error = new Error(`GET ${parsed.host}${parsed.pathname} failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return body;
}
