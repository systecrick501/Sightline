import assert from "node:assert/strict";
import test from "node:test";
import { resolvePort, SCHEDULE_INTERVAL_MS } from "../src/constants.js";
import { baseUrl, makeApp, request, stopApp } from "./helpers.js";

test("refuses port 8080 and defaults to 3847", () => {
  assert.equal(resolvePort(undefined), 3847);
  assert.equal(resolvePort(""), 3847);
  assert.throws(() => resolvePort(8080), /3847/);
  assert.throws(() => resolvePort("8080"), /3847/);
});

test("server listens on 127.0.0.1:3847", async () => {
  const { app, dir } = await makeApp({ port: undefined });
  try {
    const address = app.server.address();
    assert.equal(address.port, 3847);
    assert.equal(address.address, "127.0.0.1");
    const health = await request(app, "GET", "/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.port, 3847);
    assert.equal(health.body.host, "127.0.0.1");
    assert.equal(baseUrl(app), "http://127.0.0.1:3847");
    const setup = await request(app, "GET", "/setup");
    assert.equal(setup.status, 200);
    assert.match(setup.text, /does not ship with a password/);
    const login = await request(app, "GET", "/login");
    assert.equal(login.status, 303);
    assert.equal(login.headers.get("location"), "/setup");
    assert.equal(app.db.countUsers(), 0);
    assert.equal(app.scheduleIntervalMs, SCHEDULE_INTERVAL_MS);
    assert.equal(SCHEDULE_INTERVAL_MS, 60_000);
    assert.ok(app.interval);
  } finally {
    await stopApp(app, dir);
  }
});
