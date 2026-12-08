import { SOURCE_LABELS } from "./constants.js";
import { assertHostname, assertHttpsUrl, hostnameOf } from "./hosts.js";

export function trimmed(value) {
  return String(value ?? "").trim();
}

export function checkOptionalHttpsUrl(value, parse = assertHttpsUrl) {
  const text = trimmed(value);
  if (!text) return;
  try {
    parse(text);
  } catch (error) {
    if (error instanceof TypeError) throw new Error(`Invalid URL: ${text}`);
    throw error;
  }
}

export function checkOptionalHost(value, suffixes, label) {
  const text = trimmed(value);
  if (!text) return;
  assertHostname(hostnameOf(text), suffixes, label);
}

const RULES = {
  microsoft365(fields) {
    checkOptionalHost(fields.loginHost, ["microsoftonline.com", "microsoftonline.us"], "Microsoft login");
    checkOptionalHost(fields.graphHost, ["microsoft.com", "microsoft.us"], "Microsoft Graph");
  },
  ninjaone(fields) {
    checkOptionalHttpsUrl(fields.baseUrl);
  },
  huntress(fields) {
    checkOptionalHttpsUrl(fields.baseUrl);
  },
  avanan(fields) {
    checkOptionalHttpsUrl(fields.baseUrl);
  },
  sonicwall(fields) {
    checkOptionalHttpsUrl(fields.baseUrl);
    checkOptionalHttpsUrl(fields.nsmBaseUrl);
  },
};

export function validateSourceUrls(incoming) {
  for (const source of Object.keys(incoming)) {
    const rule = RULES[source];
    if (!rule) continue;
    try {
      rule(incoming[source] || {});
    } catch (error) {
      const label = SOURCE_LABELS[source] || source;
      const message = error instanceof TypeError ? "Invalid URL" : error.message;
      const failure = new Error(message.startsWith(`${label}:`) ? message : `${label}: ${message}`);
      failure.source = source;
      throw failure;
    }
  }
}
