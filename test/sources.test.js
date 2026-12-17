import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { HaloClient } from "../src/halo/client.js";
import { AvananClient, avananSignature } from "../src/sources/avanan.js";
import { HuntressClient } from "../src/sources/huntress.js";
import { publicMethods, SOURCE_CLIENTS } from "../src/sources/index.js";
import { Microsoft365Client } from "../src/sources/microsoft365.js";
import { NinjaOneClient } from "../src/sources/ninjaone.js";
import { SonicWallClient } from "../src/sources/sonicwall.js";
import { mockFetch } from "./helpers.js";

const WRITE_METHOD = /^(create|update|delete|put|patch|post|remove|write|set|insert|upsert|modify|destroy|save|add|edit)/i;

test("source clients expose no write methods", () => {
  const sourceDir = path.join(import.meta.dirname, "../src/sources");
  const postAllowed = new Set(["oauth.js", "sonicwall-auth.js"]);
  for (const file of fs.readdirSync(sourceDir)) {
    if (!file.endsWith(".js")) continue;
    const text = fs.readFileSync(path.join(sourceDir, file), "utf8");
    assert.doesNotMatch(text, /\b(PUT|PATCH|DELETE)\b/, file);
    if (!postAllowed.has(file)) assert.doesNotMatch(text, /method:\s*"POST"/, file);
  }
  for (const [name, Client] of Object.entries(SOURCE_CLIENTS)) {
    assert.notEqual(Client, HaloClient, name);
    const methods = publicMethods(Client);
    assert.deepEqual(methods, ["collect"], name);
    for (const method of methods) assert.doesNotMatch(method, WRITE_METHOD, method);
  }
  const haloMethods = publicMethods(HaloClient);
  assert.ok(haloMethods.includes("push"));
  assert.equal(SOURCE_CLIENTS.halo, undefined);
});

test("Avanan signature matches the documented concatenation", () => {
  const requestId = "d290f1ee-6c54-4b01-90e6";
  const clientId = "US:myapp29";
  const date = "2021-04-10T00:00:00.000";
  const secret = "client_secret";
  const expected = createHash("sha256")
    .update(Buffer.from(`${requestId}${clientId}${date}${secret}`).toString("base64"))
    .digest("hex");
  assert.equal(avananSignature({ requestId, clientId, date, secret }), expected);
});

test("Microsoft 365 collect only reads subscribed SKUs", async () => {
  const fetchImpl = mockFetch(async (call) => {
    if (call.method === "POST") return { body: { access_token: "graph-token" } };
    return {
      body: {
        value: [
          { skuPartNumber: "ENTERPRISEPACK", consumedUnits: 10, prepaidUnits: { enabled: 12 } },
        ],
      },
    };
  });
  const client = new Microsoft365Client({
    credentials: {
      clientId: "app",
      clientSecret: "graph-secret",
      loginHost: "https://login.microsoftonline.com",
      haloClientSecret: "HALO-SECRET-SENTINEL",
    },
    mappings: [{ external_id: "11111111-1111-1111-1111-111111111111", external_name: "Contoso" }],
    fetchImpl,
  });
  const result = await client.collect();
  assert.equal(fetchImpl.calls[0].method, "POST");
  assert.match(fetchImpl.calls[0].url, /^https:\/\/login\.microsoftonline\.com\//);
  assert.match(fetchImpl.calls[0].body, /scope=https%3A%2F%2Fgraph\.microsoft\.com%2F\.default/);
  assert.equal(fetchImpl.calls[1].method, "GET");
  assert.equal(fetchImpl.calls[1].url, "https://graph.microsoft.com/v1.0/subscribedSkus");
  assert.equal(result.customers[0].licenseCount, 10);
  assert.equal(result.customers[0].enabled, true);
  assert.equal(JSON.stringify(fetchImpl.calls).includes("HALO-SECRET-SENTINEL"), false);
  const refused = new Microsoft365Client({
    credentials: { clientId: "app", clientSecret: "x", loginHost: "login.halopsa.com" },
    mappings: [{ external_id: "tenant" }],
    fetchImpl: async () => { throw new Error("should not fetch"); },
  });
  await assert.rejects(() => refused.collect(), /Refusing Microsoft login host/);
});

test("NinjaOne requests only the monitoring scope and GET device lists", async () => {
  const fetchImpl = mockFetch(async (call) => {
    if (call.method === "POST") return { body: { access_token: "ninja-token" } };
    if (call.url.includes("/v2/organizations")) return { body: [{ id: 7, name: "Contoso" }] };
    return { body: [{ id: 1, organizationId: 7 }, { id: 2, organizationId: 7 }] };
  });
  const client = new NinjaOneClient({
    credentials: {
      baseUrl: "https://app.ninjarmm.com",
      clientId: "id",
      clientSecret: "ninja-secret",
      leaked: "HALO-SECRET-SENTINEL",
    },
    fetchImpl,
  });
  const result = await client.collect();
  assert.equal(fetchImpl.calls[0].method, "POST");
  assert.equal(fetchImpl.calls[0].url, "https://app.ninjarmm.com/ws/oauth/token");
  assert.match(fetchImpl.calls[0].body, /scope=monitoring/);
  assert.doesNotMatch(fetchImpl.calls[0].body, /management|control/i);
  assert.equal(fetchImpl.calls.filter((call) => call.method !== "GET" && call.method !== "POST").length, 0);
  assert.ok(fetchImpl.calls.slice(1).every((call) => call.method === "GET"));
  assert.ok(fetchImpl.calls.some((call) => call.method === "GET" && new URL(call.url).pathname === "/v2/devices-detailed"));
  assert.equal(fetchImpl.calls.some((call) => /\/v2\/device\/[^/]+$/.test(new URL(call.url).pathname)), false);
  assert.equal(result.customers[0].deviceCount, 2);
  assert.equal(JSON.stringify(fetchImpl.calls).includes("HALO-SECRET-SENTINEL"), false);
  const refused = new NinjaOneClient({
    credentials: { baseUrl: "https://tenant.halopsa.com", clientId: "a", clientSecret: "b" },
    fetchImpl: async () => { throw new Error("should not fetch"); },
  });
  await assert.rejects(() => refused.collect(), /Refusing NinjaOne host/);
});

test("Huntress and Avanan data calls are GET only", async () => {
  const huntressFetch = mockFetch(async (call) => {
    assert.equal(call.method, "GET");
    if (call.url.includes("/organizations")) {
      return { body: { organizations: [{ id: 4, name: "Northwind" }], pagination: {} } };
    }
    return { body: { agents: [{ id: 1, organization_id: 4 }], pagination: {} } };
  });
  const huntress = await new HuntressClient({
    credentials: { apiKey: "key", apiSecret: "secret" },
    fetchImpl: huntressFetch,
  }).collect();
  assert.equal(huntress.customers[0].deviceCount, 1);
  assert.ok(huntressFetch.calls.every((call) => call.url.startsWith("https://api.huntress.io/")));

  const avananFetch = mockFetch(async (call) => {
    assert.equal(call.method, "GET");
    if (call.url.endsWith("/v1.0/auth")) return { body: "header.payload.sig" };
    if (call.url.endsWith("/v1.0/msp/licenses")) {
      return { body: { responseData: [{ id: 3, codeName: "complete", displayName: "Complete" }] } };
    }
    return {
      body: {
        responseData: [{ id: 9, domain: "northwind.com", maxLicensedUsers: 40, package: { codeName: "complete" } }],
      },
    };
  });
  const avanan = await new AvananClient({
    credentials: { baseUrl: "https://smart-api-production-1-us.avanan.net", clientId: "app", clientSecret: "secret" },
    fetchImpl: avananFetch,
    now: () => new Date("2026-11-30T12:00:00.000Z"),
  }).collect();
  assert.deepEqual(avananFetch.calls.map((call) => new URL(call.url).pathname), [
    "/v1.0/auth",
    "/v1.0/msp/tenants",
    "/v1.0/msp/licenses",
  ]);
  assert.equal(avanan.customers[0].licenseCount, 40);
  assert.equal(avanan.customers[0].licenses[0].name, "Complete");
});

test("SonicWall inventory uses GET plus the documented token exchange", async () => {
  const fetchImpl = mockFetch(async (call) => {
    if (call.url.includes("/api/hgms/get-cloud-tenants")) {
      assert.equal(call.method, "GET");
      return {
        body: {
          content: {
            arrTenants: [{
              productGroupID: "44",
              name: "Fabrikam",
              cloudServices: [{ serviceName: "NGMGMT", tenantSerial: "SERIAL1" }],
            }],
          },
        },
      };
    }
    if (call.url.includes("/api/generate-cscaccesscode")) {
      assert.equal(call.method, "POST");
      assert.equal(call.body.includes("HALO-SECRET-SENTINEL"), false);
      return { body: { content: { accessCode: "code-1" } } };
    }
    if (call.url.includes("/api/manager/auth/sso")) {
      assert.equal(call.method, "POST");
      return { body: { status: { info: [{ message: "nsm-token" }] } } };
    }
    assert.equal(call.method, "GET");
    assert.match(call.url, /\/api\/manager\/devices\/tenant$/);
    return { body: [{ serialNumber: "ABC", friendlyName: "FW1", licenses3: [{ name: "Gateway Anti-Virus" }] }] };
  });
  const result = await new SonicWallClient({
    credentials: { apiKey: "msw-key", leaked: "HALO-SECRET-SENTINEL" },
    fetchImpl,
  }).collect();
  assert.equal(result.customers[0].deviceCount, 1);
  assert.equal(result.customers[0].licenses[0].name, "Gateway Anti-Virus");
  assert.equal(JSON.stringify(fetchImpl.calls).includes("HALO-SECRET-SENTINEL"), false);
  assert.ok(fetchImpl.calls.every((call) => call.method === "GET" || call.method === "POST"));
});
