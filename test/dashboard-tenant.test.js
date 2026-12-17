import assert from "node:assert/strict";
import test from "node:test";
import { saveSourceCredentials } from "../src/config-store.js";
import { cookieFrom, csrfFrom, makeApp, request, stopApp } from "./helpers.js";

function utcDay(monthsFromNow) {
  const date = new Date();
  date.setUTCMonth(date.getUTCMonth() + monthsFromNow);
  return date.toISOString().slice(0, 10);
}

function customer(externalId, externalName, deviceCount, asset) {
  return {
    externalId,
    externalName,
    enabled: true,
    deviceCount,
    licenseCount: null,
    licenses: [],
    assets: [asset],
    error: null,
  };
}

test("all tenants includes infrastructure and one tenant hides the others", async () => {
  const contosoDay = utcDay(1);
  const fabrikamDay = utcDay(2);
  let fetches = 0;
  const { app, dir } = await makeApp({
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    fetchImpl: async () => {
      fetches += 1;
      throw new Error("Live vendor APIs must not be called");
    },
    collectors: {
      ninjaone: async () => ({
        customers: [
          customer("1", "Contoso", 4, { kind: "server", deviceId: "dc", name: "Contoso-DC", renewalDate: contosoDay, endOfLifeDate: null }),
          customer("2", "Fabrikam", 9, { kind: "firewall", deviceId: "fw", name: "Fabrikam-FW", renewalDate: null, endOfLifeDate: fabrikamDay }),
        ],
      }),
    },
  });
  try {
    const created = await request(app, "POST", "/setup", {
      json: true,
      body: { username: "ada", password: "local-admin-pass" },
    });
    const cookie = cookieFrom(created);
    const home = await request(app, "GET", "/", { cookie });
    const csrf = csrfFrom(home.text);
    assert.match(home.text, /value="all" selected>All tenants/);
    saveSourceCredentials(app.configDir, {
      ninjaone: { baseUrl: "https://app.ninjarmm.com", clientId: "id", clientSecret: "secret" },
    });
    await request(app, "POST", "/admin/tenants", { cookie, body: { _csrf: csrf, display_name: "Contoso" } });
    await request(app, "POST", "/admin/tenants", { cookie, body: { _csrf: csrf, display_name: "Fabrikam" } });
    const tenants = app.db.listTenants();
    const contoso = tenants.find((tenant) => tenant.display_name === "Contoso");
    const fabrikam = tenants.find((tenant) => tenant.display_name === "Fabrikam");
    await request(app, "POST", "/admin/mappings", {
      cookie,
      body: { _csrf: csrf, tenant_id: String(contoso.id), ninjaone__external_id: "1", ninjaone__external_name: "Contoso" },
    });
    await request(app, "POST", "/admin/mappings", {
      cookie,
      body: { _csrf: csrf, tenant_id: String(fabrikam.id), ninjaone__external_id: "2", ninjaone__external_name: "Fabrikam" },
    });
    await request(app, "POST", "/api/sync", { cookie, json: true, body: { _csrf: csrf } });

    const all = await request(app, "GET", "/", { cookie });
    assert.equal(all.status, 200);
    assert.match(all.text, /value="all" selected>All tenants/);
    assert.match(all.text, /scope="row">All Tenants</);
    assert.equal([...all.text.matchAll(/scope="row">/g)].length, 1);
    assert.doesNotMatch(all.text, /scope="row">Contoso</);
    assert.doesNotMatch(all.text, /scope="row">Fabrikam</);
    assert.match(all.text, new RegExp(`value="${contoso.id}">Contoso`));
    assert.match(all.text, new RegExp(`value="${fabrikam.id}">Fabrikam`));
    assert.match(all.text, /Critical infrastructure/);
    assert.match(all.text, /Contoso-DC/);
    assert.match(all.text, new RegExp(contosoDay));
    assert.match(all.text, /Fabrikam-FW/);
    assert.match(all.text, new RegExp(fabrikamDay));
    assert.match(all.text, /Unknown/);
    assert.doesNotMatch(all.text, /href="\/infrastructure"/);

    const one = await request(app, "GET", `/?tenant=${fabrikam.id}`, { cookie });
    assert.match(one.text, new RegExp(`value="${fabrikam.id}" selected>Fabrikam`));
    assert.match(one.text, /scope="row">Fabrikam</);
    assert.match(one.text, /Fabrikam-FW/);
    assert.match(one.text, new RegExp(fabrikamDay));
    assert.doesNotMatch(one.text, /scope="row">Contoso</);
    assert.doesNotMatch(one.text, /Contoso-DC/);
    assert.doesNotMatch(one.text, new RegExp(contosoDay));

    const remembered = await request(app, "GET", "/", { cookie });
    assert.match(remembered.text, new RegExp(`value="${fabrikam.id}" selected>Fabrikam`));
    assert.doesNotMatch(remembered.text, /Contoso-DC/);

    const oldPage = await request(app, "GET", "/infrastructure", { cookie });
    assert.equal(oldPage.status, 303);
    assert.equal(oldPage.headers.get("location"), "/");

    await request(app, "POST", "/admin/users", {
      cookie,
      body: { username: "olive", password: "operator-pass-1", role: "operator", _csrf: csrf },
    });
    await request(app, "POST", "/admin/users", {
      cookie,
      body: { username: "vera", password: "view-only-pass-1", role: "viewer", _csrf: csrf },
    });
    const oliveLogin = await request(app, "POST", "/login", {
      json: true,
      body: { username: "olive", password: "operator-pass-1" },
    });
    const olive = cookieFrom(oliveLogin);
    const oliveHome = await request(app, "GET", "/", { cookie: olive });
    assert.match(oliveHome.text, /value="all" selected>All tenants/);
    assert.match(oliveHome.text, /Contoso-DC/);
    assert.match(oliveHome.text, /Fabrikam-FW/);
    const oliveOne = await request(app, "GET", `/?tenant=${contoso.id}`, { cookie: olive });
    assert.match(oliveOne.text, /Contoso-DC/);
    assert.doesNotMatch(oliveOne.text, /Fabrikam-FW/);
    const oliveCsrf = csrfFrom(oliveHome.text);
    const oliveDenied = await request(app, "POST", "/admin/credentials", {
      cookie: olive,
      json: true,
      body: { microsoft365__clientId: "x", _csrf: oliveCsrf },
    });
    assert.equal(oliveDenied.status, 403);

    const veraLogin = await request(app, "POST", "/login", {
      json: true,
      body: { username: "vera", password: "view-only-pass-1" },
    });
    const vera = cookieFrom(veraLogin);
    const veraAll = await request(app, "GET", "/", { cookie: vera });
    assert.match(veraAll.text, /value="all" selected>All tenants/);
    assert.match(veraAll.text, /Contoso-DC/);
    assert.match(veraAll.text, /Fabrikam-FW/);
    assert.doesNotMatch(veraAll.text, /Sync now/);
    const veraOne = await request(app, "GET", `/?tenant=${contoso.id}`, { cookie: vera });
    assert.equal(veraOne.status, 200);
    assert.match(veraOne.text, /Critical infrastructure/);
    assert.match(veraOne.text, /Contoso-DC/);
    assert.doesNotMatch(veraOne.text, /Fabrikam-FW/);
    const veraCsrf = csrfFrom(veraAll.text);
    const veraDenied = await request(app, "POST", "/admin/users", {
      cookie: vera,
      json: true,
      body: { username: "other", password: "another-password", role: "admin", _csrf: veraCsrf },
    });
    assert.equal(veraDenied.status, 403);
    assert.equal(veraDenied.body.error, "View-only users cannot change settings.");

    await request(app, "POST", "/logout", { cookie, body: { _csrf: csrf } });
    const again = cookieFrom(await request(app, "POST", "/login", {
      json: true,
      body: { username: "ada", password: "local-admin-pass" },
    }));
    const fresh = await request(app, "GET", "/", { cookie: again });
    assert.match(fresh.text, /value="all" selected>All tenants/);
    assert.match(fresh.text, /Contoso-DC/);
    assert.match(fresh.text, /Fabrikam-FW/);
    assert.equal(fetches, 0);
  } finally {
    await stopApp(app, dir);
  }
});
