import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startServer } from "../src/server.js";

export async function makeApp(options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sightline-"));
  const app = await startServer({
    port: 0,
    host: "127.0.0.1",
    dbPath: path.join(dir, "sightline.sqlite"),
    configDir: path.join(dir, "config"),
    runDir: path.join(dir, "run"),
    quiet: true,
    timeZone: "UTC",
    fetchImpl: async () => {
      throw new Error("Live vendor APIs must not be called");
    },
    ...options,
  });
  return { app, dir };
}

export async function stopApp(app, dir) {
  if (app) await app.close();
  if (dir) await rm(dir, { recursive: true, force: true });
}

export function baseUrl(app) {
  const address = app.server.address();
  return `http://${address.address}:${address.port}`;
}

export async function request(app, method, pathname, { cookie = "", body, json = false, headers = {} } = {}) {
  const init = { method, redirect: "manual", headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (json) init.headers.accept = "application/json";
  if (body != null) {
    if (json) {
      init.headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    } else {
      init.headers["content-type"] = "application/x-www-form-urlencoded";
      init.body = new URLSearchParams(body).toString();
    }
  }
  const response = await fetch(`${baseUrl(app)}${pathname}`, init);
  const text = await response.text();
  const type = response.headers.get("content-type") || "";
  return {
    status: response.status,
    headers: response.headers,
    text,
    body: type.includes("application/json") && text ? JSON.parse(text) : text,
  };
}

export function cookieFrom(response) {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  return lines.map((line) => line.split(";")[0]).join("; ");
}

export function csrfFrom(html) {
  const match = String(html).match(/name="_csrf" value="([^"]+)"/);
  if (!match) throw new Error("CSRF token not found");
  return match[1];
}

export function mockFetch(handler) {
  const calls = [];
  const impl = async (url, options = {}) => {
    const call = {
      url: String(url),
      method: options.method || "GET",
      body: options.body == null ? null : String(options.body),
      headers: options.headers || {},
    };
    calls.push(call);
    const result = await handler(call);
    const text = typeof result.body === "string" ? result.body : JSON.stringify(result.body ?? {});
    return {
      ok: (result.status ?? 200) < 400,
      status: result.status ?? 200,
      async text() { return text; },
    };
  };
  impl.calls = calls;
  return impl;
}
