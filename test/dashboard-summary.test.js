import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { expiresWithinSixMonths, ninjaAsset, sonicWallAsset } from "../src/assets.js";
import { hashApiKey } from "../src/api-keys.js";
import { saveSourceCredentials } from "../src/config-store.js";
import { cookieFrom, csrfFrom, makeApp, mockFetch, request, stopApp } from "./helpers.js";

function utcDay(monthsFromNow, now = new Date()) {
  const date = new Date(now);
  date.setUTCMonth(date.getUTCMonth() + monthsFromNow);
  return date.toISOString().slice(0, 10);
}

function customer(externalId, externalName, deviceCount, licenseCount, assets) {
  return {
    externalId,
    externalName,
    enabled: true,
    deviceCount,
    licenseCount,
    licenses: [],
    assets,
    error: null,
  };
}

async function signIn(app, username, password) {
  const created = await request(app, "POST", "/setup", {
    json: true,
    body: { username, password },
  });
  if (created.status === 200) return cookieFrom(created);
  const login = await request(app, "POST", "/login", {
    json: true,
    body: { username, password },
  });
  assert.equal(login.status, 200);
  return cookieFrom(login);
}

function sourceCells(html, customer) {
  const start = html.indexOf(`scope="row">${customer}<`);
  assert.ok(start > 0, customer);
  const row = html.slice(start, html.indexOf("</tr>", start));
  return [...row.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((match) => match[1]);
}

test("all tenants sums device and license totals under each product", async () => {
  const { app, dir } = await makeApp({
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    collectors: {
      ninjaone: async () => ({
        customers: [
          customer("1", "Contoso", 4, null, []),
          customer("2", "Fabrikam", 9, null, []),
        ],
      }),
      huntress: async () => ({
        customers: [
          customer("h1", "Contoso", 2, null, []),
          customer("h2", "Fabrikam", 5, null, []),
        ],
      }),
      microsoft365: async () => ({
        customers: [
          customer("c", "Contoso", null, 3, []),
          customer("f", "Fabrikam", null, 6, []),
        ],
      }),
      avanan: async () => ({
        customers: [
          customer("a1", "Contoso", null, 1, []),
          customer("a2", "Fabrikam", null, 4, []),
        ],
      }),
    },
  });
  try {
    const cookie = await signIn(app, "ada", "local-admin-pass");
    const home = await request(app, "GET", "/", { cookie });
    const csrf = csrfFrom(home.text);
    saveSourceCredentials(app.configDir, {
      ninjaone: { baseUrl: "https://app.ninjarmm.com", clientId: "id", clientSecret: "secret" },
      huntress: { apiKey: "key", apiSecret: "secret" },
      microsoft365: { clientId: "app", clientSecret: "secret" },
      avanan: { baseUrl: "https://smart-api-production-1-us.avanan.net", clientId: "app", clientSecret: "secret" },
    });
    await request(app, "POST", "/admin/tenants", { cookie, body: { _csrf: csrf, display_name: "Contoso" } });
    await request(app, "POST", "/admin/tenants", { cookie, body: { _csrf: csrf, display_name: "Fabrikam" } });
    const tenants = app.db.listTenants();
    const contoso = tenants.find((tenant) => tenant.display_name === "Contoso");
    const fabrikam = tenants.find((tenant) => tenant.display_name === "Fabrikam");
    await request(app, "POST", "/admin/mappings", {
      cookie,
      body: {
        _csrf: csrf,
        tenant_id: String(contoso.id),
        ninjaone__external_id: "1",
        ninjaone__external_name: "Contoso",
        huntress__external_id: "h1",
        huntress__external_name: "Contoso",
        microsoft365__external_id: "c",
        microsoft365__external_name: "Contoso",
        avanan__external_id: "a1",
        avanan__external_name: "Contoso",
      },
    });
    await request(app, "POST", "/admin/mappings", {
      cookie,
      body: {
        _csrf: csrf,
        tenant_id: String(fabrikam.id),
        ninjaone__external_id: "2",
        ninjaone__external_name: "Fabrikam",
        huntress__external_id: "h2",
        huntress__external_name: "Fabrikam",
        microsoft365__external_id: "f",
        microsoft365__external_name: "Fabrikam",
        avanan__external_id: "a2",
        avanan__external_name: "Fabrikam",
      },
    });
    await request(app, "POST", "/api/sync", { cookie, json: true, body: { _csrf: csrf } });

    const all = await request(app, "GET", "/", { cookie });
    assert.match(all.text, /<th scope="row">All Tenants<\/th>/);
    assert.equal([...all.text.matchAll(/scope="row">/g)].length, 1);
    assert.doesNotMatch(all.text, /<th>Devices<\/th>/);
    assert.doesNotMatch(all.text, /<th>Licenses<\/th>/);
    assert.doesNotMatch(all.text, /scope="row">Contoso/);
    assert.doesNotMatch(all.text, /scope="row">Fabrikam/);
    assert.match(all.text, /value="all" selected>All tenants/);
    assert.match(all.text, new RegExp(`value="${contoso.id}">Contoso`));
    assert.match(all.text, new RegExp(`value="${fabrikam.id}">Fabrikam`));
    const summed = sourceCells(all.text, "All Tenants");
    assert.match(summed[0], /9 licenses/);
    assert.match(summed[1], /13 devices/);
    assert.match(summed[2], /7 devices/);
    assert.match(summed[3], /5 licenses/);
    assert.doesNotMatch(summed[4], /devices|licenses/);
    assert.doesNotMatch(summed[1], /licenses/);
    assert.doesNotMatch(summed[0], /devices/);

    const one = await request(app, "GET", `/?tenant=${contoso.id}`, { cookie });
    assert.doesNotMatch(one.text, /All Tenants/);
    assert.match(one.text, /scope="row">Contoso/);
    assert.doesNotMatch(one.text, /<th>Devices<\/th>/);
    assert.doesNotMatch(one.text, /<th>Licenses<\/th>/);
    const own = sourceCells(one.text, "Contoso");
    assert.match(own[0], /3 licenses/);
    assert.match(own[1], /4 devices/);
    assert.match(own[2], /2 devices/);
    assert.match(own[3], /1 license/);
    assert.doesNotMatch(own[4], /devices|licenses/);
    assert.doesNotMatch(one.text, /13 devices/);
    assert.doesNotMatch(one.text, /9 licenses/);
    assert.doesNotMatch(one.text, /7 devices/);
    assert.doesNotMatch(one.text, /5 licenses/);
  } finally {
    await stopApp(app, dir);
  }
});

test("all tenants keeps infrastructure that expires within six months", async () => {
  const now = new Date("2026-12-17T15:00:00Z");
  assert.equal(expiresWithinSixMonths("2026-06-17", now), true);
  assert.equal(expiresWithinSixMonths("2027-06-17", now), true);
  assert.equal(expiresWithinSixMonths("2027-06-18", now), false);
  assert.equal(expiresWithinSixMonths(null, now), false);
  const named = ninjaAsset({
    id: 1,
    nodeClass: "WINDOWS_SERVER",
    displayName: "DC1",
    osName: "Windows Server 2022",
  });
  assert.equal(named.osFirmware, "Windows Server 2022");
  assert.equal(named.manufacturer, null);
  assert.equal(named.model, null);
  const detailed = ninjaAsset({
    id: 3,
    nodeClass: "WINDOWS_SERVER",
    displayName: "DC2",
    os: { name: "Windows Server 2022", version: "2022", buildNumber: "20348", releaseId: "21H2" },
    system: { manufacturer: "Dell Inc.", model: "PowerEdge R740" },
  });
  assert.equal(detailed.osFirmware, "Windows Server 2022 · release 21H2 · build 20348");
  assert.equal(detailed.manufacturer, "Dell Inc.");
  assert.equal(detailed.model, "PowerEdge R740");
  assert.equal(ninjaAsset({ id: 4, nodeClass: "WINDOWS_WORKSTATION", displayName: "PC1" }), null);
  assert.equal(ninjaAsset({ id: 2, nodeClass: "WINDOWS_SERVER", displayName: "Bare" }).osFirmware, null);
  assert.equal(sonicWallAsset({
    serialNumber: "ABC",
    friendlyName: "FW1",
    firmwareVersion: "SonicOS 7.1",
  }).osFirmware, "SonicOS 7.1");

  const soon = utcDay(1);
  const far = utcDay(24);
  const { app, dir } = await makeApp({
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    collectors: {
      ninjaone: async () => ({
        customers: [
          customer("1", "Contoso", 3, null, [
            { kind: "server", deviceId: "soon", name: "Due-DC", osFirmware: "Windows Server 2022", renewalDate: soon, endOfLifeDate: null },
            { kind: "firewall", deviceId: "far", name: "Later-FW", osFirmware: "SonicOS 7.1", renewalDate: far, endOfLifeDate: null },
            { kind: "server", deviceId: "bare", name: "Undated-Host", osFirmware: null, renewalDate: null, endOfLifeDate: null },
          ]),
        ],
      }),
    },
  });
  try {
    const cookie = await signIn(app, "ada", "local-admin-pass");
    const csrf = csrfFrom((await request(app, "GET", "/", { cookie })).text);
    saveSourceCredentials(app.configDir, {
      ninjaone: { baseUrl: "https://app.ninjarmm.com", clientId: "id", clientSecret: "secret" },
    });
    await request(app, "POST", "/admin/tenants", { cookie, body: { _csrf: csrf, display_name: "Contoso" } });
    const tenantId = app.db.listTenants()[0].id;
    await request(app, "POST", "/admin/mappings", {
      cookie,
      body: { _csrf: csrf, tenant_id: String(tenantId), ninjaone__external_id: "1", ninjaone__external_name: "Contoso" },
    });
    await request(app, "POST", "/api/sync", { cookie, json: true, body: { _csrf: csrf } });

    const all = await request(app, "GET", "/", { cookie });
    assert.match(all.text, /OS or firmware/);
    assert.match(all.text, /Due-DC/);
    assert.match(all.text, /Windows Server 2022/);
    assert.match(all.text, new RegExp(soon));
    assert.doesNotMatch(all.text, /Later-FW/);
    assert.doesNotMatch(all.text, /Undated-Host/);

    const one = await request(app, "GET", `/?tenant=${tenantId}`, { cookie });
    assert.match(one.text, /Due-DC/);
    assert.match(one.text, /Later-FW/);
    assert.match(one.text, /SonicOS 7\.1/);
    assert.match(one.text, new RegExp(far));
    assert.match(one.text, /Undated-Host/);
    assert.match(one.text, /Unknown/);
  } finally {
    await stopApp(app, dir);
  }
});

test("admin and read-only agent keys keep their limits", async () => {
  const soon = utcDay(1);
  const { app, dir } = await makeApp({
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    collectors: {
      ninjaone: async () => ({
        customers: [
          customer("1", "Contoso", 2, null, [
            { kind: "server", deviceId: "dc", name: "Contoso-DC", osFirmware: "Windows Server 2022", renewalDate: soon, endOfLifeDate: null },
          ]),
        ],
      }),
    },
  });
  try {
    const cookie = await signIn(app, "ada", "local-admin-pass");
    const page = await request(app, "GET", "/admin/api-keys", { cookie });
    assert.equal(page.status, 200);
    assert.match(page.text, /Agent keys/);
    const csrf = csrfFrom(page.text);
    saveSourceCredentials(app.configDir, {
      ninjaone: { baseUrl: "https://app.ninjarmm.com", clientId: "id", clientSecret: "secret" },
    });
    await request(app, "POST", "/admin/tenants", { cookie, body: { _csrf: csrf, display_name: "Contoso" } });
    const tenantId = app.db.listTenants()[0].id;
    await request(app, "POST", "/admin/mappings", {
      cookie,
      body: { _csrf: csrf, tenant_id: String(tenantId), ninjaone__external_id: "1", ninjaone__external_name: "Contoso" },
    });
    await request(app, "POST", "/api/sync", { cookie, json: true, body: { _csrf: csrf } });

    const created = await request(app, "POST", "/admin/api-keys", {
      cookie,
      body: { _csrf: csrf, name: "reader", role: "read-only" },
    });
    const token = created.text.match(/<code>(sl_[^<]+)<\/code>/)[1];
    assert.match(created.text, /will not be shown again/);
    const again = await request(app, "GET", "/admin/api-keys", { cookie });
    assert.doesNotMatch(again.text, new RegExp(token));
    const stored = app.db.db.prepare("SELECT key_hash, prefix FROM api_keys WHERE name = ?").get("reader");
    assert.equal(stored.key_hash, hashApiKey(token));
    assert.notEqual(stored.key_hash, token);
    assert.equal(stored.prefix, token.slice(0, 12));
    app.db.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    assert.equal(fs.readFileSync(path.join(dir, "sightline.sqlite")).includes(token), false);

    const auth = { authorization: `Bearer ${token}` };
    const dashboard = await request(app, "GET", "/api/dashboard", { json: true, headers: auth });
    assert.equal(dashboard.status, 200);
    assert.equal(dashboard.body.totals, undefined);
    assert.equal(dashboard.body.rows[0].name, "All Tenants");
    assert.equal(dashboard.body.rows[0].deviceCount, undefined);
    assert.equal(dashboard.body.rows[0].licenseCount, undefined);
    assert.equal(dashboard.body.rows[0].services.ninjaone.deviceCount, 2);
    assert.equal(dashboard.body.rows[0].services.microsoft365.licenseCount, undefined);
    assert.equal(dashboard.body.assets[0].deviceName, "Contoso-DC");
    const tenants = await request(app, "GET", "/api/tenants", { json: true, headers: auth });
    assert.equal(tenants.body.tenants[0].name, "Contoso");
    const assets = await request(app, "GET", "/api/infrastructure", { json: true, headers: auth });
    assert.equal(assets.body.assets[0].osFirmware, "Windows Server 2022");
    const focused = await request(app, "GET", `/api/infrastructure?tenant=${tenantId}`, { json: true, headers: auth });
    assert.equal(focused.body.tenantId, tenantId);

    for (const [path, body] of [
      ["/admin/tenants", { display_name: "Blocked" }],
      ["/api/sync", {}],
      ["/admin/users", { username: "extra", password: "view-only-pass-1", role: "viewer" }],
      ["/api/halo/push", {}],
    ]) {
      const denied = await request(app, "POST", path, { json: true, headers: auth, body });
      assert.equal(denied.status, 403);
      assert.equal(denied.body.error, "Read-only API keys cannot change settings.");
    }
    const hidden = await request(app, "GET", "/admin/api-keys", { json: true, headers: auth });
    assert.equal(hidden.status, 403);

    const adminCreated = await request(app, "POST", "/admin/api-keys", {
      cookie,
      json: true,
      body: { _csrf: csrf, name: "writer", role: "admin" },
    });
    const adminToken = adminCreated.body.token;
    assert.match(adminToken, /^sl_/);
    assert.equal(adminCreated.body.role, "admin");
    const listed = await request(app, "GET", "/admin/api-keys", { cookie });
    assert.doesNotMatch(listed.text, new RegExp(adminToken));
    const changed = await request(app, "POST", "/admin/tenants", {
      json: true,
      headers: { authorization: `Bearer ${adminToken}` },
      body: { display_name: "Northwind" },
    });
    assert.equal(changed.status, 200);
    assert.ok(app.db.listTenants().some((tenant) => tenant.display_name === "Northwind"));

    const badRole = await request(app, "POST", "/admin/api-keys", {
      cookie,
      json: true,
      body: { _csrf: csrf, name: "nope", role: "operator" },
    });
    assert.equal(badRole.status, 400);
    assert.match(badRole.body.error, /admin or read-only/);

    const keyId = app.db.listApiKeys().find((key) => key.name === "reader").id;
    const revoked = await request(app, "POST", `/admin/api-keys/${keyId}/revoke`, {
      cookie,
      json: true,
      body: { _csrf: csrf },
    });
    assert.equal(revoked.body.ok, true);
    const dead = await request(app, "GET", "/api/dashboard", { json: true, headers: auth });
    assert.equal(dead.status, 401);
    assert.equal(dead.body.error, "Invalid API key.");
    const missing = await request(app, "GET", "/api/dashboard", {
      json: true,
      headers: { authorization: "Bearer sl_not-a-real-key" },
    });
    assert.equal(missing.status, 401);

    await request(app, "POST", "/admin/users", {
      cookie,
      body: { username: "olive", password: "operator-pass-1", role: "operator", _csrf: csrf },
    });
    await request(app, "POST", "/admin/users", {
      cookie,
      body: { username: "vera", password: "view-only-pass-1", role: "viewer", _csrf: csrf },
    });
    const oliveCookie = cookieFrom(await request(app, "POST", "/login", {
      json: true,
      body: { username: "olive", password: "operator-pass-1" },
    }));
    const oliveHome = await request(app, "GET", "/", { cookie: oliveCookie });
    assert.match(oliveHome.text, /href="\/admin\/api-keys"/);
    assert.doesNotMatch(oliveHome.text, /href="\/admin\/https"/);
    const oliveKeys = await request(app, "GET", "/admin/api-keys", { cookie: oliveCookie });
    assert.equal(oliveKeys.status, 200);
    assert.doesNotMatch(oliveKeys.text, /writer/);
    assert.doesNotMatch(oliveKeys.text, /value="admin"/);
    const oliveCsrf = csrfFrom(oliveHome.text);
    const oliveAdmin = await request(app, "POST", "/admin/api-keys", {
      cookie: oliveCookie,
      json: true,
      body: { _csrf: oliveCsrf, name: "stolen", role: "admin" },
    });
    assert.equal(oliveAdmin.status, 403);
    assert.equal(oliveAdmin.body.error, "Operators can create read-only keys only.");
    const veraCookie = cookieFrom(await request(app, "POST", "/login", {
      json: true,
      body: { username: "vera", password: "view-only-pass-1" },
    }));
    const veraHome = await request(app, "GET", "/", { cookie: veraCookie });
    assert.doesNotMatch(veraHome.text, /href="\/admin\/api-keys"/);
    const veraKeys = await request(app, "GET", "/admin/api-keys", { cookie: veraCookie });
    assert.equal(veraKeys.status, 403);
    const veraCsrf = csrfFrom(veraHome.text);
    const veraAttempt = await request(app, "POST", "/admin/api-keys", {
      cookie: veraCookie,
      json: true,
      body: { _csrf: veraCsrf, name: "stolen", role: "read-only" },
    });
    assert.equal(veraAttempt.status, 403);
  } finally {
    await stopApp(app, dir);
  }
});

test("ninjaone server fields are saved on the sync snapshot and shown without a live call", async () => {
  const soon = utcDay(1);
  const far = utcDay(24);
  const fetchImpl = mockFetch(async (call) => {
    assert.notEqual(call.method, "PUT");
    assert.notEqual(call.method, "PATCH");
    assert.notEqual(call.method, "DELETE");
    assert.doesNotMatch(call.url, /warrant/i);
    if (call.method === "POST") {
      assert.equal(new URL(call.url).pathname, "/ws/oauth/token");
      return { body: { access_token: "ninja-token" } };
    }
    assert.equal(call.method, "GET");
    const pathname = new URL(call.url).pathname;
    if (pathname === "/v2/organizations") return { body: [{ id: 7, name: "Contoso" }] };
    if (pathname === "/v2/devices-detailed") {
      return {
        body: [
          {
            id: 10,
            organizationId: 7,
            nodeClass: "WINDOWS_WORKSTATION",
            displayName: "Front-Desk",
            os: { name: "Windows 11", buildNumber: "22631", releaseId: "23H2" },
            system: { manufacturer: "Dell", model: "OptiPlex" },
            expiration: soon,
          },
          {
            id: 11,
            organizationId: 7,
            nodeClass: "WINDOWS_SERVER",
            displayName: "Full-DC",
            os: { name: "Windows Server 2022", buildNumber: "20348", releaseId: "21H2" },
            system: { manufacturer: "Dell Inc.", model: "PowerEdge R740" },
            expiration: soon,
          },
          {
            id: 12,
            organizationId: 7,
            nodeClass: "WINDOWS_SERVER",
            displayName: "Thin-DC",
            osName: "Windows Server 2019",
            expiration: soon,
          },
          {
            organizationId: 7,
            nodeClass: "WINDOWS_SERVER",
            displayName: "Bare-Host",
            expiration: soon,
          },
          {
            id: 14,
            organizationId: 7,
            nodeClass: "WINDOWS_SERVER",
            displayName: "Later-Host",
            os: { name: "Windows Server 2022", buildNumber: "20348", releaseId: "21H2" },
            system: { manufacturer: "Lenovo", model: "ThinkSystem" },
            expiration: far,
          },
        ],
      };
    }
    if (pathname === "/v2/device/12") {
      return {
        body: {
          os: { buildNumber: "17763", releaseId: "1809" },
          system: { manufacturer: "HPE", model: "ProLiant DL380" },
        },
      };
    }
    throw new Error(`Unexpected ${call.method} ${call.url}`);
  });
  const { app, dir } = await makeApp({
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    fetchImpl,
  });
  try {
    const cookie = await signIn(app, "ada", "local-admin-pass");
    const csrf = csrfFrom((await request(app, "GET", "/", { cookie })).text);
    saveSourceCredentials(app.configDir, {
      ninjaone: { baseUrl: "https://app.ninjarmm.com", clientId: "id", clientSecret: "secret" },
    });
    await request(app, "POST", "/admin/tenants", { cookie, body: { _csrf: csrf, display_name: "Contoso" } });
    const tenantId = app.db.listTenants()[0].id;
    await request(app, "POST", "/admin/mappings", {
      cookie,
      body: { _csrf: csrf, tenant_id: String(tenantId), ninjaone__external_id: "7", ninjaone__external_name: "Contoso" },
    });
    const sync = await request(app, "POST", "/api/sync", { cookie, json: true, body: { _csrf: csrf } });
    assert.equal(sync.body.results.find((result) => result.source === "ninjaone").ok, true);
    const detailPaths = fetchImpl.calls.map((call) => new URL(call.url).pathname);
    assert.deepEqual(detailPaths.filter((pathname) => pathname.startsWith("/v2/device/")), ["/v2/device/12"]);
    assert.equal(fetchImpl.calls.filter((call) => call.method === "POST").length, 1);
    const callsAfterSync = fetchImpl.calls.length;

    const stored = app.db.listSnapshots().find((row) => row.source === "ninjaone");
    const saved = Object.fromEntries(stored.detail.assets.map((asset) => [asset.name, asset]));
    assert.equal(saved["Front-Desk"], undefined);
    assert.equal(saved["Full-DC"].osFirmware, "Windows Server 2022 · release 21H2 · build 20348");
    assert.equal(saved["Full-DC"].manufacturer, "Dell Inc.");
    assert.equal(saved["Full-DC"].model, "PowerEdge R740");
    assert.equal(saved["Thin-DC"].osFirmware, "Windows Server 2019 · release 1809 · build 17763");
    assert.equal(saved["Thin-DC"].manufacturer, "HPE");
    assert.equal(saved["Thin-DC"].model, "ProLiant DL380");
    assert.equal(saved["Bare-Host"].osFirmware, null);
    assert.equal(saved["Bare-Host"].manufacturer, null);
    assert.equal(saved["Bare-Host"].model, null);
    const table = Object.fromEntries(app.db.listAssets().map((asset) => [asset.name, asset]));
    assert.equal(table["Full-DC"].manufacturer, "Dell Inc.");
    assert.equal(table["Full-DC"].model, "PowerEdge R740");
    assert.equal(table["Thin-DC"].os_firmware, "Windows Server 2019 · release 1809 · build 17763");

    const all = await request(app, "GET", "/", { cookie });
    assert.equal(fetchImpl.calls.length, callsAfterSync);
    assert.match(all.text, /<th>Manufacturer<\/th>/);
    assert.match(all.text, /<th>Model<\/th>/);
    assert.doesNotMatch(all.text, /<th>Devices<\/th>/);
    assert.doesNotMatch(all.text, /<th>Licenses<\/th>/);
    assert.match(all.text, /scope="row">All Tenants</);
    assert.doesNotMatch(all.text, /scope="row">Contoso</);
    assert.match(all.text, /Full-DC/);
    assert.match(all.text, /Windows Server 2022 · release 21H2 · build 20348/);
    assert.match(all.text, /Dell Inc\./);
    assert.match(all.text, /PowerEdge R740/);
    assert.match(all.text, /Thin-DC/);
    assert.match(all.text, /HPE/);
    assert.match(all.text, /ProLiant DL380/);
    assert.match(all.text, /Bare-Host/);
    assert.match(all.text, /Unknown/);
    assert.doesNotMatch(all.text, /Front-Desk/);
    assert.doesNotMatch(all.text, /Later-Host/);
    assert.doesNotMatch(all.text, /OptiPlex/);

    const one = await request(app, "GET", `/?tenant=${tenantId}`, { cookie });
    assert.equal(fetchImpl.calls.length, callsAfterSync);
    assert.match(one.text, /scope="row">Contoso</);
    assert.doesNotMatch(one.text, /All Tenants/);
    assert.doesNotMatch(one.text, /<th>Devices<\/th>/);
    assert.doesNotMatch(one.text, /<th>Licenses<\/th>/);
    assert.match(one.text, /Later-Host/);
    assert.match(one.text, /ThinkSystem/);
    assert.match(one.text, /Bare-Host/);
    assert.doesNotMatch(one.text, /Front-Desk/);
    const bareRow = one.text.slice(one.text.indexOf("Bare-Host"), one.text.indexOf("</tr>", one.text.indexOf("Bare-Host")));
    assert.match(bareRow, /Unknown/);
  } finally {
    await stopApp(app, dir);
  }
});
