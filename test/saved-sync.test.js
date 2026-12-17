import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { COLLECT_SOURCES } from "../src/constants.js";
import { credentialsPath, loadSourceCredentials, resolveConfigDir, resolveDbPath } from "../src/config-store.js";
import { cookieFrom, csrfFrom, makeApp, request, stopApp } from "./helpers.js";

function collectorsFor(handlers) {
  return Object.fromEntries(COLLECT_SOURCES.map((source) => [
    source,
    async (input) => {
      if (handlers[source]) return handlers[source](input);
      return { customers: [] };
    },
  ]));
}

function pillsFor(html, customer) {
  const start = html.indexOf(`scope="row">${customer}<`);
  assert.ok(start > 0, customer);
  const row = html.slice(start, html.indexOf("</tr>", start));
  return [...row.matchAll(/class="pill [^"]*">([^<]+)/g)].map((match) => match[1]);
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

test("config and database paths stay on the application directory", () => {
  assert.equal(resolveConfigDir("/app"), "/app/config");
  assert.equal(resolveConfigDir("/app", ""), "/app/config");
  assert.equal(resolveConfigDir("/app", "config"), "/app/config");
  assert.equal(resolveConfigDir("/app", "/app/config"), "/app/config");
  assert.equal(resolveDbPath("/app"), "/app/data/sightline.sqlite");
  assert.equal(resolveDbPath("/app", "data/sightline.sqlite"), "/app/data/sightline.sqlite");
  assert.equal(resolveDbPath("/app", "/app/data/sightline.sqlite"), "/app/data/sightline.sqlite");
});

test("a credential saved in the UI is visible to sync", async () => {
  const seen = [];
  let fetches = 0;
  const { app, dir } = await makeApp({
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    fetchImpl: async () => {
      fetches += 1;
      throw new Error("Live vendor APIs must not be called");
    },
    collectors: collectorsFor({
      ninjaone: async ({ credentials }) => {
        seen.push(credentials);
        return { customers: [] };
      },
      sonicwall: async ({ credentials }) => {
        seen.push(credentials);
        return { customers: [] };
      },
    }),
  });
  try {
    const { cookie, csrf } = await adminSession(app);
    const partial = await request(app, "POST", "/admin/credentials", {
      cookie,
      body: {
        _csrf: csrf,
        source: "ninjaone",
        intent: "save",
        ninjaone__clientId: "ninja-client",
        ninjaone__clientSecret: "ninja-secret",
        ninjaone__baseUrl: "",
      },
    });
    assert.equal(partial.status, 400, partial.text);
    assert.match(partial.text, /NinjaOne: Region base URL is required/);
    assert.match(partial.text, /id="credentials-ninjaone"/);
    assert.equal(partial.text.includes("Credentials are not configured"), false);
    assert.equal(loadSourceCredentials(app.configDir).ninjaone.clientSecret, "ninja-secret");

    const saved = await request(app, "POST", "/admin/credentials", {
      cookie,
      body: {
        _csrf: csrf,
        source: "ninjaone",
        intent: "save",
        ninjaone__clientId: "ninja-client",
        ninjaone__clientSecret: "",
        ninjaone__baseUrl: "https://app.ninjarmm.com",
      },
    });
    assert.equal(saved.status, 303, saved.text);
    const onDisk = JSON.parse(fs.readFileSync(credentialsPath(app.configDir), "utf8"));
    assert.equal(onDisk.ninjaone.clientSecret, "ninja-secret");
    assert.equal(onDisk.ninjaone.baseUrl, "https://app.ninjarmm.com");

    const edited = await request(app, "POST", "/admin/credentials", {
      cookie,
      body: {
        _csrf: csrf,
        source: "sonicwall",
        intent: "edit",
        sonicwall__apiKey: "msw-key",
      },
    });
    assert.equal(edited.status, 303, edited.text);
    assert.equal(edited.headers.get("location"), "/admin/credentials?edit=sonicwall&notice=saved");

    const sync = await request(app, "POST", "/api/sync", {
      cookie,
      json: true,
      body: { _csrf: csrf },
    });
    assert.equal(sync.status, 200, sync.text);
    const ninja = sync.body.results.find((result) => result.source === "ninjaone");
    const sonic = sync.body.results.find((result) => result.source === "sonicwall");
    const m365 = sync.body.results.find((result) => result.source === "microsoft365");
    assert.equal(ninja.ok, true, ninja.error);
    assert.equal(sonic.ok, true, sonic.error);
    assert.match(m365.error, /Credentials are not configured/);
    assert.equal(seen.some((credentials) => credentials.clientSecret === "ninja-secret" && credentials.baseUrl === "https://app.ninjarmm.com"), true);
    assert.equal(seen.some((credentials) => credentials.apiKey === "msw-key"), true);
    assert.equal(fetches, 0);
  } finally {
    await stopApp(app, dir);
  }
});

test("a saved mapping stays mapped when a source returns an error", async () => {
  let fetches = 0;
  const { app, dir } = await makeApp({
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    fetchImpl: async () => {
      fetches += 1;
      throw new Error("Live vendor APIs must not be called");
    },
    collectors: collectorsFor({
      ninjaone: async () => {
        throw new Error("GET example.test/v1/organizations failed (401)");
      },
    }),
  });
  try {
    const { cookie, csrf } = await adminSession(app);
    await request(app, "POST", "/admin/credentials", {
      cookie,
      body: {
        _csrf: csrf,
        source: "ninjaone",
        intent: "save",
        ninjaone__baseUrl: "https://app.ninjarmm.com",
        ninjaone__clientId: "ninja-client",
        ninjaone__clientSecret: "ninja-secret",
      },
    });
    await request(app, "POST", "/admin/tenants", {
      cookie,
      body: { _csrf: csrf, display_name: "SYSTEC" },
    });
    const tenantId = app.db.listTenants()[0].id;
    const mapped = await request(app, "POST", "/admin/mappings", {
      cookie,
      body: {
        _csrf: csrf,
        tenant_id: String(tenantId),
        ninjaone__external_id: "42",
        ninjaone__external_name: "SYSTEC",
        microsoft365__external_id: "tenant-guid",
        microsoft365__external_name: "SYSTEC, LLC",
      },
    });
    assert.equal(mapped.status, 303, mapped.text);

    const sync = await request(app, "POST", "/api/sync", {
      cookie,
      json: true,
      body: { _csrf: csrf },
    });
    assert.equal(sync.status, 200, sync.text);
    assert.match(sync.body.results.find((result) => result.source === "ninjaone").error, /401/);
    assert.match(sync.body.results.find((result) => result.source === "microsoft365").error, /Credentials are not configured/);

    const dashboard = await request(app, "GET", "/", { cookie });
    assert.deepEqual(pillsFor(dashboard.text, "All Tenants"), [
      "Mapped",
      "Mapped",
      "Not mapped",
      "Not mapped",
      "Not mapped",
    ]);
    const ninja = app.db.listMappings("ninjaone").find((row) => row.tenant_id === tenantId);
    const m365 = app.db.listMappings("microsoft365").find((row) => row.tenant_id === tenantId);
    assert.equal(ninja.external_id, "42");
    assert.equal(ninja.external_name, "SYSTEC");
    assert.equal(m365.external_id, "tenant-guid");
    assert.equal(m365.external_name, "SYSTEC, LLC");

    const blank = await request(app, "POST", "/admin/mappings", {
      cookie,
      body: {
        _csrf: csrf,
        tenant_id: String(tenantId),
        ninjaone__external_id: "",
        ninjaone__external_name: "",
        microsoft365__external_id: " ",
        microsoft365__external_name: "",
      },
    });
    assert.equal(blank.status, 303, blank.text);
    assert.equal(app.db.listMappings("ninjaone").find((row) => row.tenant_id === tenantId).external_id, "42");
    assert.equal(app.db.listMappings("microsoft365").find((row) => row.tenant_id === tenantId).external_name, "SYSTEC, LLC");

    await request(app, "POST", "/api/sync", { cookie, json: true, body: { _csrf: csrf } });
    const again = await request(app, "GET", "/", { cookie });
    assert.deepEqual(pillsFor(again.text, "All Tenants"), [
      "Mapped",
      "Mapped",
      "Not mapped",
      "Not mapped",
      "Not mapped",
    ]);
    assert.equal(app.db.listMappings("ninjaone").find((row) => row.tenant_id === tenantId).external_id, "42");

    await request(app, "POST", "/admin/mappings", {
      cookie,
      body: {
        _csrf: csrf,
        tenant_id: String(tenantId),
        ninjaone__clear: "1",
        ninjaone__external_id: "42",
        ninjaone__external_name: "SYSTEC",
      },
    });
    const cleared = await request(app, "GET", "/", { cookie });
    assert.equal(pillsFor(cleared.text, "All Tenants")[1], "Not mapped");
    assert.equal(app.db.listMappings("microsoft365").find((row) => row.tenant_id === tenantId).external_id, "tenant-guid");
    assert.equal(fetches, 0);
  } finally {
    await stopApp(app, dir);
  }
});
