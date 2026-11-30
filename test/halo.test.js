import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { haloPath } from "../src/config-store.js";
import { buildHaloPayload, runHaloImport } from "../src/halo/importer.js";
import { cookieFrom, csrfFrom, makeApp, mockFetch, request, stopApp } from "./helpers.js";

function seed(app) {
  const tenantId = app.db.createTenant({ displayName: "Contoso", createdAt: "2026-11-30T00:00:00Z" });
  app.db.upsertMapping({
    tenantId,
    source: "halo",
    externalId: "90",
    externalName: "Contoso",
    haloContractId: "55",
    haloAssetId: "9",
  });
  app.db.upsertMapping({ tenantId, source: "ninjaone", externalId: "7", externalName: "Contoso" });
  app.db.applyCollection("ninjaone", {
    matched: [{
      mapping: { tenant_id: tenantId },
      customer: { externalId: "7", externalName: "Contoso", enabled: true, deviceCount: 4, licenseCount: null, licenses: [], error: null },
    }],
    unmatchedMappings: [],
    unmapped: [],
    collectedAt: "2026-11-30T12:00:00Z",
  });
  app.db.recordSourceSuccess("ninjaone", { trigger: "manual", at: "2026-11-30T12:00:00Z" });
  return tenantId;
}

test("dry run shows the Halo payload and does not send it", async () => {
  let fetches = 0;
  const { app, dir } = await makeApp({
    fetchImpl: async () => {
      fetches += 1;
      throw new Error("network");
    },
  });
  try {
    const created = await request(app, "POST", "/setup", {
      json: true,
      body: { username: "ada", password: "local-admin-pass" },
    });
    const cookie = cookieFrom(created);
    const csrf = csrfFrom((await request(app, "GET", "/", { cookie })).text);
    seed(app);
    assert.equal(app.db.getSetting("halo_importer_enabled"), "0");
    fs.mkdirSync(app.configDir, { recursive: true });
    fs.writeFileSync(haloPath(app.configDir), `${JSON.stringify({ enabled: true, clientSecret: "ignored" })}\n`);
    assert.equal(app.db.getSetting("halo_importer_enabled"), "0");

    const dry = await request(app, "POST", "/api/halo/dry-run", { cookie, json: true, body: { _csrf: csrf } });
    assert.equal(dry.status, 200);
    assert.equal(dry.body.sent, false);
    assert.equal(dry.body.dryRun, true);
    assert.equal(fetches, 0);
    const requests = dry.body.payload.requests;
    assert.equal(requests.length, 2);
    assert.deepEqual(requests.map((item) => item.path), ["/ClientContract", "/Asset"]);
    for (const item of requests) {
      assert.equal(item.method, "POST");
      assert.ok(item.body.every((row) => Number.isInteger(row.id) && row.id > 0));
    }
    assert.equal(requests[0].body[0].customfields[0].value, "4");

    const blocked = await request(app, "POST", "/api/halo/push", { cookie, json: true, body: { _csrf: csrf } });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.sent, false);
    assert.match(blocked.body.error, /disabled/);
    assert.equal(fetches, 0);
  } finally {
    await stopApp(app, dir);
  }
});

test("enabled importer posts only to Halo and omits source secrets", async () => {
  const fetchImpl = mockFetch(async (call) => {
    if (call.url.includes("/auth/token")) return { body: { access_token: "halo-token" } };
    return { status: 201, body: { ok: true } };
  });
  const { app, dir } = await makeApp({ fetchImpl });
  try {
    const created = await request(app, "POST", "/setup", {
      json: true,
      body: { username: "ada", password: "local-admin-pass" },
    });
    const cookie = cookieFrom(created);
    const csrf = csrfFrom((await request(app, "GET", "/", { cookie })).text);
    seed(app);
    fs.mkdirSync(app.configDir, { recursive: true });
    fs.writeFileSync(pathOf(app, "credentials.json"), `${JSON.stringify({
      ninjaone: { clientSecret: "SOURCE-SECRET-SENTINEL" },
    })}\n`);
    const saved = await request(app, "POST", "/admin/halo", {
      cookie,
      json: true,
      body: {
        _csrf: csrf,
        enabled: "1",
        authUrl: "https://contoso.halopsa.com/auth/token",
        resourceUrl: "https://contoso.halopsa.com/api",
        clientId: "halo-app",
        clientSecret: "halo-secret",
        deviceCountField: "SightlineDeviceCount",
        licenseCountField: "SightlineLicenseCount",
      },
    });
    assert.equal(saved.body.enabled, true);
    const pushed = await request(app, "POST", "/api/halo/push", { cookie, json: true, body: { _csrf: csrf } });
    assert.equal(pushed.status, 200);
    assert.equal(pushed.body.sent, true);
    assert.equal(fetchImpl.calls[0].method, "POST");
    assert.equal(fetchImpl.calls[0].url, "https://contoso.halopsa.com/auth/token");
    assert.match(fetchImpl.calls[0].body, /client_secret=halo-secret/);
    assert.ok(fetchImpl.calls.slice(1).every((call) => call.url.startsWith("https://contoso.halopsa.com/api/")));
    const blob = JSON.stringify(fetchImpl.calls);
    assert.equal(blob.includes("SOURCE-SECRET-SENTINEL"), false);
    assert.equal(blob.includes("graph.microsoft.com"), false);
    const direct = buildHaloPayload({
      tenants: app.db.listTenants(),
      mappings: app.db.listMappings(),
      snapshots: app.db.listSnapshots(),
      fieldNames: {},
      now: new Date("2026-11-30T12:00:00Z"),
    });
    assert.equal(direct.dryRun, true);
    const preview = await runHaloImport({
      db: app.db,
      haloConfig: { authUrl: "https://contoso.halopsa.com/auth/token", resourceUrl: "https://contoso.halopsa.com/api", clientId: "a", clientSecret: "b" },
      enabled: true,
      dryRun: true,
      fetchImpl: async () => { throw new Error("dry run must not send"); },
    });
    assert.equal(preview.sent, false);
  } finally {
    await stopApp(app, dir);
  }
});

function pathOf(app, name) {
  return `${app.configDir}/${name}`;
}

test("Halo client refuses source-vendor hosts and creates", async () => {
  const client = new (await import("../src/halo/client.js")).HaloClient({
    config: {
      authUrl: "https://graph.microsoft.com/oauth/token",
      resourceUrl: "https://graph.microsoft.com/api",
      clientId: "a",
      clientSecret: "b",
    },
    fetchImpl: async () => { throw new Error("should not fetch"); },
  });
  await assert.rejects(() => client.push([{ method: "POST", path: "/ClientContract", body: [{ id: 1, customfields: [] }] }]), /Halo/);
  const writer = new (await import("../src/halo/client.js")).HaloClient({
    config: {
      authUrl: "https://contoso.halopsa.com/auth/token",
      resourceUrl: "https://contoso.halopsa.com/api",
      clientId: "a",
      clientSecret: "b",
    },
    fetchImpl: mockFetch(async (call) => {
      if (call.url.includes("/auth/token")) return { body: { access_token: "t" } };
      return { body: {} };
    }),
  });
  await assert.rejects(
    () => writer.push([{ method: "POST", path: "/ClientContract", body: [{ customfields: [] }] }]),
    /create/,
  );
});
