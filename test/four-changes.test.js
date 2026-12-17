import { expiresWithinSixMonths } from "../src/assets.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { haloPath, saveSourceCredentials } from "../src/config-store.js";
import { COLLECT_SOURCES } from "../src/constants.js";
import { NinjaOneClient } from "../src/sources/ninjaone.js";
import { SonicWallClient } from "../src/sources/sonicwall.js";
import { cookieFrom, csrfFrom, makeApp, mockFetch, request, stopApp } from "./helpers.js";

function collectorsFor(handlers) {
  return Object.fromEntries(COLLECT_SOURCES.map((source) => [
    source,
    async (input) => (handlers[source] ? handlers[source](input) : { customers: [] }),
  ]));
}

function saveAllCredentials(configDir) {
  saveSourceCredentials(configDir, {
    microsoft365: { clientId: "app", clientSecret: "secret" },
    ninjaone: { baseUrl: "https://app.ninjarmm.com", clientId: "id", clientSecret: "secret" },
    huntress: { apiKey: "key", apiSecret: "secret" },
    avanan: { baseUrl: "https://smart-api-production-1-us.avanan.net", clientId: "app", clientSecret: "secret" },
    sonicwall: { apiKey: "msw" },
  });
}

async function adminSession(app) {
  const created = await request(app, "POST", "/setup", {
    json: true,
    body: { username: "ada", password: "local-admin-pass" },
  });
  const cookie = cookieFrom(created);
  const csrf = csrfFrom((await request(app, "GET", "/", { cookie })).text);
  return { cookie, csrf };
}

test("an admin can set a password and a view-only user can change only their own", async () => {
  const { app, dir } = await makeApp({ scheduleIntervalMs: 24 * 60 * 60 * 1000 });
  try {
    const { cookie, csrf } = await adminSession(app);
    const created = await request(app, "POST", "/admin/users", {
      cookie,
      json: true,
      body: { username: "vera", password: "view-only-pass-1", role: "viewer", _csrf: csrf },
    });
    assert.equal(created.status, 200);
    const vera = app.db.listUsers().find((account) => account.username === "vera");
    const stored = app.db.getUserById(vera.id).password_hash;
    assert.match(stored, /^scrypt\$/);

    const tooShort = await request(app, "POST", `/admin/users/${vera.id}/password`, {
      cookie,
      json: true,
      body: { password: "short-pass", _csrf: csrf },
    });
    assert.equal(tooShort.status, 400);
    assert.match(tooShort.body.error, /at least 12 characters/);

    const reset = await request(app, "POST", `/admin/users/${vera.id}/password`, {
      cookie,
      json: true,
      body: { password: "replacement-pass", _csrf: csrf },
    });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.ok, true);
    assert.equal(JSON.stringify(reset.body).includes("replacement-pass"), false);
    assert.equal(JSON.stringify(reset.body).includes(stored), false);
    const users = await request(app, "GET", "/admin/users", { cookie });
    assert.equal(users.text.includes(stored), false);
    assert.equal(users.text.includes("replacement-pass"), false);
    assert.match(users.text, /type="password"/);
    assert.equal(users.text.includes("scrypt$"), false);

    const oldLogin = await request(app, "POST", "/login", {
      json: true,
      body: { username: "vera", password: "view-only-pass-1" },
    });
    assert.equal(oldLogin.status, 401);
    const viewerLogin = await request(app, "POST", "/login", {
      json: true,
      body: { username: "vera", password: "replacement-pass" },
    });
    assert.equal(viewerLogin.status, 200);
    const viewer = cookieFrom(viewerLogin);
    const viewerCsrf = csrfFrom((await request(app, "GET", "/", { cookie: viewer })).text);
    const blocked = await request(app, "POST", `/admin/users/${app.db.getUserByUsername("ada").id}/password`, {
      cookie: viewer,
      json: true,
      body: { password: "another-admin-pw", _csrf: viewerCsrf },
    });
    assert.equal(blocked.status, 403);
    const ownShort = await request(app, "POST", "/account/password", {
      cookie: viewer,
      json: true,
      body: { password: "short", _csrf: viewerCsrf },
    });
    assert.equal(ownShort.status, 400);
    const own = await request(app, "POST", "/account/password", {
      cookie: viewer,
      json: true,
      body: { password: "vera-chosen-pass", _csrf: viewerCsrf },
    });
    assert.equal(own.status, 200);
    assert.equal(JSON.stringify(own.body).includes("vera-chosen-pass"), false);
    const page = await request(app, "GET", "/account", { cookie: viewer });
    assert.equal(page.status, 200);
    assert.match(page.text, /Change password/);
    assert.equal(page.text.includes("scrypt$"), false);
    const again = await request(app, "POST", "/login", {
      json: true,
      body: { username: "vera", password: "vera-chosen-pass" },
    });
    assert.equal(again.status, 200);
    const adminStill = await request(app, "POST", "/login", {
      json: true,
      body: { username: "ada", password: "local-admin-pass" },
    });
    assert.equal(adminStill.status, 200);
  } finally {
    await stopApp(app, dir);
  }
});

test("critical infrastructure lists servers and firewalls and unknown dates", async () => {
  const ninjaFetch = mockFetch(async (call) => {
    if (call.method === "POST") return { body: { access_token: "ninja-token" } };
    if (call.url.includes("/v2/organizations")) return { body: [{ id: 7, name: "Contoso" }] };
    assert.equal(call.method, "GET");
    assert.equal(call.url.includes("/warranty"), false);
    return {
      body: [
        { id: 1, organizationId: 7, nodeClass: "WINDOWS_SERVER", displayName: "DC1", warranty: { endDate: "2027-05-01" } },
        { id: 2, organizationId: 7, nodeClass: "WINDOWS_WORKSTATION", displayName: "Laptop" },
        { id: 3, organizationId: 7, nodeClass: "NMS_FIREWALL", displayName: "Edge", endOfLife: "2031-04-01" },
      ],
    };
  });
  const ninja = await new NinjaOneClient({
    credentials: { baseUrl: "https://app.ninjarmm.com", clientId: "id", clientSecret: "secret" },
    fetchImpl: ninjaFetch,
  }).collect();
  assert.deepEqual(ninja.customers[0].assets.map((asset) => asset.name), ["DC1", "Edge"]);
  assert.equal(ninja.customers[0].assets[0].kind, "server");
  assert.equal(ninja.customers[0].assets[0].renewalDate, "2027-05-01");
  assert.equal(ninja.customers[0].assets[0].endOfLifeDate, null);
  assert.equal(ninja.customers[0].assets[1].kind, "firewall");
  assert.equal(ninja.customers[0].assets[1].renewalDate, null);
  assert.equal(ninja.customers[0].assets[1].endOfLifeDate, "2031-04-01");
  assert.deepEqual(
    ninjaFetch.calls.filter((call) => call.method === "GET").map((call) => new URL(call.url).pathname),
    ["/v2/organizations", "/v2/devices-detailed", "/v2/device/1"],
  );

  const sonicFetch = mockFetch(async (call) => {
    if (call.url.includes("/api/hgms/get-cloud-tenants")) {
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
    if (call.url.includes("/api/generate-cscaccesscode")) return { body: { content: { accessCode: "code-1" } } };
    if (call.url.includes("/api/manager/auth/sso")) return { body: { status: { info: [{ message: "nsm-token" }] } } };
    assert.match(call.url, /\/api\/manager\/devices\/tenant$/);
    return {
      body: [
        { serialNumber: "ABC", friendlyName: "FW1", licenses3: [{ name: "Gateway Anti-Virus", expiration: "2026-12-01" }] },
        { serialNumber: "DEF", friendlyName: "FW2" },
      ],
    };
  });
  const sonic = await new SonicWallClient({
    credentials: { apiKey: "msw-key" },
    fetchImpl: sonicFetch,
  }).collect();
  assert.equal(sonic.customers[0].assets[0].kind, "firewall");
  assert.equal(sonic.customers[0].assets[0].renewalDate, "2026-12-01");
  assert.equal(sonic.customers[0].assets[0].endOfLifeDate, null);
  assert.equal(sonic.customers[0].assets[1].renewalDate, null);
  assert.equal(sonic.customers[0].assets[1].endOfLifeDate, null);
  assert.equal(sonicFetch.calls.some((call) => call.url.includes("/eol")), false);

  let fetches = 0;
  const { app, dir } = await makeApp({
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    fetchImpl: async () => {
      fetches += 1;
      throw new Error("Live vendor APIs must not be called");
    },
    collectors: collectorsFor({
      ninjaone: async () => ninja,
      sonicwall: async () => sonic,
    }),
  });
  try {
    const { cookie, csrf } = await adminSession(app);
    saveAllCredentials(app.configDir);
    await request(app, "POST", "/admin/tenants", {
      cookie,
      body: { _csrf: csrf, display_name: "Contoso" },
    });
    const tenantId = app.db.listTenants()[0].id;
    await request(app, "POST", "/admin/mappings", {
      cookie,
      body: {
        _csrf: csrf,
        tenant_id: String(tenantId),
        ninjaone__external_id: "7",
        ninjaone__external_name: "Contoso",
        sonicwall__external_id: "44",
        sonicwall__external_name: "Fabrikam",
      },
    });
    await request(app, "POST", "/api/sync", { cookie, json: true, body: { _csrf: csrf } });
    const page = await request(app, "GET", "/", { cookie });
    assert.equal(page.status, 200);
    for (const [name, day] of [["DC1", "2027-05-01"], ["Edge", "2031-04-01"], ["FW1", "2026-12-01"]]) {
      if (expiresWithinSixMonths(day)) assert.match(page.text, new RegExp(name));
      else assert.doesNotMatch(page.text, new RegExp(`>${name}<`));
    }
    assert.doesNotMatch(page.text, />FW2</);
    assert.equal(page.text.includes("Laptop"), false);
    assert.match(page.text, /Microsoft 365, Huntress, and Avanan do not return servers/);
    const full = await request(app, "GET", `/?tenant=${tenantId}`, { cookie });
    assert.match(full.text, /OS or firmware/);
    assert.match(full.text, /DC1/);
    assert.match(full.text, /2027-05-01/);
    assert.match(full.text, /Unknown/);
    assert.match(full.text, /FW1/);
    assert.match(full.text, /2026-12-01/);
    assert.match(full.text, /FW2/);
    assert.match(full.text, /Edge/);

    const viewerLogin = await request(app, "POST", "/login", {
      json: true,
      body: { username: "ada", password: "local-admin-pass" },
    });
    await request(app, "POST", "/admin/users", {
      cookie,
      body: { username: "vera", password: "view-only-pass-1", role: "viewer", _csrf: csrf },
    });
    const viewer = cookieFrom(await request(app, "POST", "/login", {
      json: true,
      body: { username: "vera", password: "view-only-pass-1" },
    }));
    const viewerPage = await request(app, "GET", `/?tenant=${tenantId}`, { cookie: viewer });
    assert.equal(viewerPage.status, 200);
    assert.match(viewerPage.text, /Critical infrastructure/);
    assert.match(viewerPage.text, /Edge/);
    assert.equal(viewerLogin.status, 200);
    assert.equal(fetches, 0);
  } finally {
    await stopApp(app, dir);
  }
});

test("a later successful sync clears the previous source error", async () => {
  let huntressRuns = 0;
  let ninjaRuns = 0;
  const { app, dir } = await makeApp({
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    fetchImpl: async () => { throw new Error("Live vendor APIs must not be called"); },
    collectors: collectorsFor({
      huntress: async () => {
        huntressRuns += 1;
        if (huntressRuns === 1) throw new Error("old failure");
        return { customers: [] };
      },
      ninjaone: async () => {
        ninjaRuns += 1;
        if (ninjaRuns > 1) throw new Error("current failure");
        return { customers: [] };
      },
    }),
  });
  try {
    const { cookie, csrf } = await adminSession(app);
    saveAllCredentials(app.configDir);
    await request(app, "POST", "/api/sync", { cookie, json: true, body: { _csrf: csrf } });
    assert.match(app.db.getSyncStatus("huntress").last_error, /old failure/);
    const during = await request(app, "GET", "/", { cookie });
    assert.match(during.text, /old failure/);
    await request(app, "POST", "/api/sync", { cookie, json: true, body: { _csrf: csrf } });
    assert.equal(app.db.getSyncStatus("huntress").last_error, null);
    assert.match(app.db.getSyncStatus("ninjaone").last_error, /current failure/);
    const dashboard = await request(app, "GET", "/", { cookie });
    const syncPage = await request(app, "GET", "/admin/sync", { cookie });
    assert.equal(dashboard.text.includes("old failure"), false);
    assert.equal(syncPage.text.includes("old failure"), false);
    assert.match(dashboard.text, /current failure/);
    assert.match(syncPage.text, /current failure/);
  } finally {
    await stopApp(app, dir);
  }
});

test("an admin can map a pulled tenant or create a customer from it", async () => {
  let fetches = 0;
  const { app, dir } = await makeApp({
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    fetchImpl: async () => {
      fetches += 1;
      throw new Error("Live vendor APIs must not be called");
    },
    collectors: collectorsFor({
      ninjaone: async () => ({
        customers: [
          { externalId: "8", externalName: "Fabrikam", enabled: true, deviceCount: 1, licenseCount: null, licenses: [], assets: [], error: null },
          { externalId: "9", externalName: "Northwind", enabled: true, deviceCount: 2, licenseCount: null, licenses: [], assets: [], error: null },
        ],
      }),
    }),
  });
  try {
    const { cookie, csrf } = await adminSession(app);
    saveAllCredentials(app.configDir);
    await request(app, "POST", "/admin/tenants", {
      cookie,
      body: { _csrf: csrf, display_name: "Contoso" },
    });
    const contosoId = app.db.listTenants()[0].id;
    await request(app, "POST", "/api/sync", { cookie, json: true, body: { _csrf: csrf } });
    const listed = await request(app, "GET", "/admin/mappings", { cookie });
    assert.match(listed.text, /Pulled from sources/);
    assert.match(listed.text, /Fabrikam/);
    assert.match(listed.text, /Create customer/);
    assert.equal(listed.text.includes("Halo client"), true);

    const mapped = await request(app, "POST", "/admin/unmapped/map", {
      cookie,
      json: true,
      body: { _csrf: csrf, source: "ninjaone", external_id: "8", tenant_id: String(contosoId) },
    });
    assert.equal(mapped.status, 200);
    const link = app.db.listMappings("ninjaone").find((row) => row.tenant_id === contosoId);
    assert.equal(link.external_id, "8");
    assert.equal(link.external_name, "Fabrikam");
    assert.equal(app.db.getUnmapped("ninjaone", "8"), undefined);

    const created = await request(app, "POST", "/admin/unmapped/create", {
      cookie,
      json: true,
      body: { _csrf: csrf, source: "ninjaone", external_id: "9" },
    });
    assert.equal(created.status, 200);
    const northwind = app.db.listTenants().find((tenant) => tenant.display_name === "Northwind");
    assert.ok(northwind);
    const createdLink = app.db.listMappings("ninjaone").find((row) => row.tenant_id === northwind.id);
    assert.equal(createdLink.external_id, "9");
    assert.equal(createdLink.external_name, "Northwind");
    assert.equal(app.db.listUnmapped().length, 0);
    assert.equal(app.db.listMappings("halo").length, 0);
    assert.equal(fs.existsSync(haloPath(app.configDir)), false);

    await request(app, "POST", "/admin/users", {
      cookie,
      body: { username: "vera", password: "view-only-pass-1", role: "viewer", _csrf: csrf },
    });
    const viewer = cookieFrom(await request(app, "POST", "/login", {
      json: true,
      body: { username: "vera", password: "view-only-pass-1" },
    }));
    const viewerCsrf = csrfFrom((await request(app, "GET", "/", { cookie: viewer })).text);
    const denied = await request(app, "POST", "/admin/unmapped/create", {
      cookie: viewer,
      json: true,
      body: { _csrf: viewerCsrf, source: "ninjaone", external_id: "9" },
    });
    assert.equal(denied.status, 403);
    assert.equal(fetches, 0);
  } finally {
    await stopApp(app, dir);
  }
});
