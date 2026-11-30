import assert from "node:assert/strict";
import test from "node:test";
import { saveSourceCredentials } from "../src/config-store.js";
import { SightlineDb } from "../src/db.js";
import { matchCustomers } from "../src/match.js";
import { shouldRunDaily } from "../src/scheduler.js";
import { runSync } from "../src/sync.js";
import { cookieFrom, csrfFrom, makeApp, request, stopApp } from "./helpers.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("daily schedule runs once per local day and manual sync stays available", () => {
  const zone = "UTC";
  assert.equal(shouldRunDaily({
    now: new Date("2026-11-30T01:59:00Z"),
    hour: 2,
    minute: 0,
    lastRunAt: null,
    timeZone: zone,
  }), false);
  assert.equal(shouldRunDaily({
    now: new Date("2026-11-30T02:00:00Z"),
    hour: 2,
    minute: 0,
    lastRunAt: null,
    timeZone: zone,
  }), true);
  assert.equal(shouldRunDaily({
    now: new Date("2026-11-30T15:00:00Z"),
    hour: 2,
    minute: 0,
    lastRunAt: "2026-11-30T02:00:00Z",
    timeZone: zone,
  }), false);
  assert.equal(shouldRunDaily({
    now: new Date("2026-12-01T02:00:00Z"),
    hour: 2,
    minute: 0,
    lastRunAt: "2026-11-30T02:00:00Z",
    timeZone: zone,
  }), true);
});

test("manual sync records per-source success and error without calling the network when unconfigured", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sightline-sync-"));
  const db = new SightlineDb(path.join(dir, "sightline.sqlite"));
  let fetches = 0;
  try {
    const first = await runSync({
      db,
      credentials: {},
      trigger: "manual",
      fetchImpl: async () => {
        fetches += 1;
        throw new Error("network");
      },
      now: new Date("2026-11-30T12:00:00Z"),
    });
    assert.equal(fetches, 0);
    assert.equal(first.trigger, "manual");
    assert.ok(first.results.every((result) => result.ok === false));
    assert.match(first.results[0].error, /Credentials are not configured/);
    const status = db.getSyncStatus("ninjaone");
    assert.equal(status.last_error, "Credentials are not configured");
    assert.equal(status.last_success_at, null);
    assert.equal(status.last_trigger, "manual");

    db.createTenant({ displayName: "Contoso", createdAt: "2026-11-30T12:00:00Z" });
    const tenantId = db.listTenants()[0].id;
    db.upsertMapping({ tenantId, source: "ninjaone", externalId: "7", externalName: "Contoso" });
    saveSourceCredentials(dir, {
      ninjaone: { baseUrl: "https://app.ninjarmm.com", clientId: "id", clientSecret: "secret" },
    });
    const credentials = {
      ninjaone: { baseUrl: "https://app.ninjarmm.com", clientId: "id", clientSecret: "secret" },
      halo: { clientSecret: "HALO-SECRET-SENTINEL" },
    };
    const blocked = await runSync({
      db,
      credentials,
      trigger: "manual",
      fetchImpl: async () => {
        fetches += 1;
        throw new Error("network");
      },
      collectors: {
        ninjaone: async () => {
          throw new Error("collector should not see Halo credentials");
        },
      },
    });
    assert.equal(fetches, 0);
    assert.match(blocked.results.find((result) => result.source === "ninjaone").error, /Halo credentials/);
    assert.equal(JSON.stringify(blocked).includes("HALO-SECRET-SENTINEL"), false);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("server exposes manual and daily sync paths", async () => {
  const calls = [];
  const collectors = Object.fromEntries(["microsoft365", "ninjaone", "huntress", "avanan", "sonicwall"].map((source) => [
    source,
    async () => {
      calls.push(source);
      if (source === "ninjaone") {
        return { customers: [{ externalId: "7", externalName: "Contoso", enabled: true, deviceCount: 3, licenseCount: null, licenses: [], error: null }] };
      }
      return { customers: [] };
    },
  ]));
  const { app, dir } = await makeApp({
    collectors,
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    fetchImpl: async () => { throw new Error("network"); },
  });
  try {
    const created = await request(app, "POST", "/setup", {
      json: true,
      body: { username: "ada", password: "local-admin-pass" },
    });
    const cookie = cookieFrom(created);
    const home = await request(app, "GET", "/", { cookie });
    assert.match(home.text, /No customers yet/);
    const csrf = csrfFrom(home.text);
    saveSourceCredentials(app.configDir, {
      microsoft365: { clientId: "app", clientSecret: "secret" },
      ninjaone: { baseUrl: "https://app.ninjarmm.com", clientId: "id", clientSecret: "secret" },
      huntress: { apiKey: "key", apiSecret: "secret" },
      avanan: { baseUrl: "https://smart-api-production-1-us.avanan.net", clientId: "app", clientSecret: "secret" },
      sonicwall: { apiKey: "msw" },
    });
    await request(app, "POST", "/admin/tenants", {
      cookie,
      json: true,
      body: { display_name: "Contoso", _csrf: csrf },
    });
    const tenantId = app.db.listTenants()[0].id;
    await request(app, "POST", "/admin/mappings", {
      cookie,
      json: true,
      body: {
        _csrf: csrf,
        tenant_id: String(tenantId),
        ninjaone__external_id: "7",
        ninjaone__external_name: "Contoso",
        halo__external_id: "90",
        halo__external_name: "Contoso",
        halo__halo_contract_id: "55",
      },
    });
    const manual = await request(app, "POST", "/api/sync", { cookie, json: true, body: { _csrf: csrf } });
    assert.equal(manual.status, 200);
    assert.equal(manual.body.trigger, "manual");
    assert.equal(manual.body.results.find((result) => result.source === "ninjaone").ok, true);
    assert.equal(app.db.getSyncStatus("ninjaone").last_trigger, "manual");
    const dashboard = await request(app, "GET", "/", { cookie });
    assert.match(dashboard.text, /Contoso/);
    assert.match(dashboard.text, /On/);
    assert.equal(app.db.getSetting("last_scheduled_at"), "");

    calls.length = 0;
    const scheduled = await app.tick(new Date("2026-11-30T02:10:00Z"));
    assert.equal(scheduled.ran, true);
    assert.equal(scheduled.result.trigger, "schedule");
    assert.equal(calls.length, 5);
    assert.ok(app.db.getSetting("last_scheduled_at"));
    const again = await app.tick(new Date("2026-11-30T18:00:00Z"));
    assert.equal(again.ran, false);
    assert.equal(calls.length, 5);
    const nextDay = await app.tick(new Date("2026-12-01T02:00:00Z"));
    assert.equal(nextDay.ran, true);
    assert.equal(typeof app.tick, "function");

    const failed = await runSync({
      db: app.db,
      credentials: {
        microsoft365: { clientId: "app", clientSecret: "secret" },
        ninjaone: { baseUrl: "https://app.ninjarmm.com", clientId: "id", clientSecret: "secret" },
        huntress: { apiKey: "key", apiSecret: "secret" },
        avanan: { baseUrl: "https://smart-api-production-1-us.avanan.net", clientId: "app", clientSecret: "secret" },
        sonicwall: { apiKey: "msw" },
      },
      trigger: "manual",
      collectors: {
        ...collectors,
        huntress: async () => { throw new Error("Huntress timed out"); },
      },
      lock: { current: false },
    });
    assert.equal(failed.results.find((result) => result.source === "huntress").ok, false);
    assert.match(app.db.getSyncStatus("huntress").last_error, /Huntress timed out/);
    assert.ok(app.db.getSyncStatus("ninjaone").last_success_at);
    const errored = await request(app, "GET", "/", { cookie });
    assert.match(errored.text, /Huntress timed out/);
  } finally {
    await stopApp(app, dir);
  }
});

test("names and ids map the same customer across sources", () => {
  const customers = [
    { externalId: "7", externalName: "Contoso Ltd" },
    { externalId: "8", externalName: "Fabrikam" },
  ];
  const mappings = [
    { tenant_id: 1, external_id: "", external_name: "Contoso Ltd" },
    { tenant_id: 2, external_id: "8", external_name: "Something else" },
  ];
  const result = matchCustomers(customers, mappings);
  assert.equal(result.matched.length, 2);
  assert.equal(result.unmapped.length, 0);
  assert.equal(result.matched[0].mapping.tenant_id, 1);
  assert.equal(result.matched[1].customer.externalId, "8");
});
