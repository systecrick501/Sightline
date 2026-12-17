import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { hashApiKey } from "../src/api-keys.js";
import { cookieFrom, csrfFrom, makeApp, request, stopApp } from "./helpers.js";

test("operators manage read-only keys and cannot see admin keys", async () => {
  const { app, dir } = await makeApp({ scheduleIntervalMs: 24 * 60 * 60 * 1000 });
  try {
    const created = await request(app, "POST", "/setup", {
      json: true,
      body: { username: "ada", password: "local-admin-pass" },
    });
    const admin = cookieFrom(created);
    const csrf = csrfFrom((await request(app, "GET", "/", { cookie: admin })).text);
    await request(app, "POST", "/admin/users", {
      cookie: admin,
      body: { username: "olive", password: "operator-pass-1", role: "operator", _csrf: csrf },
    });
    const adminKey = await request(app, "POST", "/admin/api-keys", {
      cookie: admin,
      json: true,
      body: { _csrf: csrf, name: "writer", role: "admin" },
    });
    assert.equal(adminKey.body.role, "admin");
    assert.match(adminKey.body.token, /^sl_/);
    const writerId = adminKey.body.id;

    const olive = cookieFrom(await request(app, "POST", "/login", {
      json: true,
      body: { username: "olive", password: "operator-pass-1" },
    }));
    const home = await request(app, "GET", "/", { cookie: olive });
    const oliveCsrf = csrfFrom(home.text);
    const listed = await request(app, "GET", "/admin/api-keys", { cookie: olive });
    assert.equal(listed.status, 200);
    assert.doesNotMatch(listed.text, /writer/);
    assert.doesNotMatch(listed.text, new RegExp(adminKey.body.token));
    const hidden = await request(app, "POST", `/admin/api-keys/${writerId}/revoke`, {
      cookie: olive,
      json: true,
      body: { _csrf: oliveCsrf },
    });
    assert.equal(hidden.status, 404);
    const still = await request(app, "GET", "/api/dashboard", {
      json: true,
      headers: { authorization: `Bearer ${adminKey.body.token}` },
    });
    assert.equal(still.status, 200);

    const made = await request(app, "POST", "/admin/api-keys", {
      cookie: olive,
      body: { _csrf: oliveCsrf, name: "desk", role: "read-only" },
    });
    assert.equal(made.status, 200);
    const token = made.text.match(/<code>(sl_[^<]+)<\/code>/)[1];
    assert.match(made.text, /will not be shown again/);
    const again = await request(app, "GET", "/admin/api-keys", { cookie: olive });
    assert.match(again.text, /desk/);
    assert.doesNotMatch(again.text, new RegExp(token));
    assert.doesNotMatch(again.text, /writer/);
    const stored = app.db.db.prepare("SELECT key_hash, role FROM api_keys WHERE name = ?").get("desk");
    assert.equal(stored.role, "read-only");
    assert.equal(stored.key_hash, hashApiKey(token));
    assert.notEqual(stored.key_hash, token);
    app.db.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    assert.equal(fs.readFileSync(path.join(dir, "sightline.sqlite")).includes(token), false);

    const auth = { authorization: `Bearer ${token}` };
    const dashboard = await request(app, "GET", "/api/dashboard", { json: true, headers: auth });
    assert.equal(dashboard.status, 200);
    const tenants = await request(app, "GET", "/api/tenants", { json: true, headers: auth });
    assert.equal(tenants.status, 200);
    const assets = await request(app, "GET", "/api/infrastructure", { json: true, headers: auth });
    assert.equal(assets.status, 200);
    const denied = await request(app, "POST", "/api/sync", { json: true, headers: auth, body: {} });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error, "Read-only API keys cannot change settings.");

    const deskId = app.db.listApiKeys().find((key) => key.name === "desk").id;
    const revoked = await request(app, "POST", `/admin/api-keys/${deskId}/revoke`, {
      cookie: olive,
      json: true,
      body: { _csrf: oliveCsrf },
    });
    assert.equal(revoked.body.ok, true);
    const dead = await request(app, "GET", "/api/dashboard", { json: true, headers: auth });
    assert.equal(dead.status, 401);
  } finally {
    await stopApp(app, dir);
  }
});
