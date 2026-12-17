import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { expiresWithinSixMonths, ninjaAsset, sonicWallAsset } from "../src/assets.js";
import { hashApiKey } from "../src/api-keys.js";
import { saveSourceCredentials } from "../src/config-store.js";
import { cookieFrom, csrfFrom, makeApp, request, stopApp } from "./helpers.js";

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

test("the all tenants view adds one combined totals row", async () => {
  const { app, dir } = await makeApp({
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    collectors: {
      ninjaone: async () => ({
        customers: [
          customer("1", "Contoso", 4, null, []),
          customer("2", "Fabrikam", 9, null, []),
        ],
      }),
      microsoft365: async () => ({
        customers: [
          customer("c", "Contoso", null, 3, []),
          customer("f", "Fabrikam", null, 6, []),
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
      microsoft365: { clientId: "app", clientSecret: "secret" },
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
        microsoft365__external_id: "c",
        microsoft365__external_name: "Contoso",
      },
    });
    await request(app, "POST", "/admin/mappings", {
      cookie,
      body: {
        _csrf: csrf,
        tenant_id: String(fabrikam.id),
        ninjaone__external_id: "2",
        ninjaone__external_name: "Fabrikam",
        microsoft365__external_id: "f",
        microsoft365__external_name: "Fabrikam",
      },
    });
    await request(app, "POST", "/api/sync", { cookie, json: true, body: { _csrf: csrf } });

    const all = await request(app, "GET", "/", { cookie });
    assert.match(all.text, /<th scope="row">All Tenants<\/th>\s*(?:<td><\/td>\s*){5}<td>13<\/td>\s*<td>9<\/td>/);
    const one = await request(app, "GET", `/?tenant=${contoso.id}`, { cookie });
    assert.doesNotMatch(one.text, /All Tenants/);
    assert.match(one.text, /<td>4<\/td>/);
    assert.match(one.text, /<td>3<\/td>/);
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
  assert.equal(ninjaAsset({
    id: 1,
    nodeClass: "WINDOWS_SERVER",
    displayName: "DC1",
    osName: "Windows Server 2022",
  }).osFirmware, "Windows Server 2022");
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
    assert.equal(dashboard.body.totals.deviceCount, 2);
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
    for (const [username, password] of [["olive", "operator-pass-1"], ["vera", "view-only-pass-1"]]) {
      const userCookie = cookieFrom(await request(app, "POST", "/login", {
        json: true,
        body: { username, password },
      }));
      const home = await request(app, "GET", "/", { cookie: userCookie });
      assert.doesNotMatch(home.text, /href="\/admin\/api-keys"/);
      const keys = await request(app, "GET", "/admin/api-keys", { cookie: userCookie });
      assert.equal(keys.status, 403);
      const userCsrf = csrfFrom(home.text);
      const attempt = await request(app, "POST", "/admin/api-keys", {
        cookie: userCookie,
        json: true,
        body: { _csrf: userCsrf, name: "stolen", role: "admin" },
      });
      assert.equal(attempt.status, 403);
    }
  } finally {
    await stopApp(app, dir);
  }
});
