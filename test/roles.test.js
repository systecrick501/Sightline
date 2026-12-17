import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SightlineDb } from "../src/db.js";
import { cookieFrom, csrfFrom, makeApp, request, stopApp } from "./helpers.js";

async function adminSession(app) {
  const created = await request(app, "POST", "/setup", {
    json: true,
    body: { username: "ada", password: "local-admin-pass" },
  });
  const cookie = cookieFrom(created);
  const csrf = csrfFrom((await request(app, "GET", "/", { cookie })).text);
  return { cookie, csrf };
}

async function signIn(app, username, password) {
  const login = await request(app, "POST", "/login", {
    json: true,
    body: { username, password },
  });
  assert.equal(login.status, 200);
  const cookie = cookieFrom(login);
  const csrf = csrfFrom((await request(app, "GET", "/", { cookie })).text);
  return { cookie, csrf, role: login.body.role };
}

test("the account page replaces the password tab and hides the stored password", async () => {
  const { app, dir } = await makeApp();
  try {
    const { cookie, csrf } = await adminSession(app);
    const home = await request(app, "GET", "/", { cookie });
    assert.match(home.text, /href="\/account"/);
    assert.doesNotMatch(home.text, /href="\/account\/password"/);
    assert.doesNotMatch(home.text, />Password</);
    const old = await request(app, "GET", "/account/password", { cookie });
    assert.equal(old.status, 303);
    assert.equal(old.headers.get("location"), "/account");
    const page = await request(app, "GET", "/account", { cookie });
    assert.equal(page.status, 200);
    assert.match(page.text, /<h1>Account<\/h1>/);
    assert.match(page.text, /Change password/);
    assert.equal(page.text.includes("scrypt$"), false);
    const short = await request(app, "POST", "/account/password", {
      cookie,
      json: true,
      body: { password: "short", _csrf: csrf },
    });
    assert.equal(short.status, 400);
    assert.match(short.body.error, /at least 12 characters/);
    const changed = await request(app, "POST", "/account/password", {
      cookie,
      json: true,
      body: { password: "ada-chosen-pass", _csrf: csrf },
    });
    assert.equal(changed.status, 200);
    assert.equal(JSON.stringify(changed.body).includes("ada-chosen-pass"), false);
    const again = await request(app, "POST", "/login", {
      json: true,
      body: { username: "ada", password: "ada-chosen-pass" },
    });
    assert.equal(again.status, 200);
  } finally {
    await stopApp(app, dir);
  }
});

test("an admin can change a role to operator and set another user's password", async () => {
  const { app, dir } = await makeApp();
  try {
    const { cookie, csrf } = await adminSession(app);
    const created = await request(app, "POST", "/admin/users", {
      cookie,
      json: true,
      body: { username: "vera", password: "view-only-pass-1", role: "viewer", _csrf: csrf },
    });
    assert.equal(created.status, 200);
    const vera = app.db.listUsers().find((account) => account.username === "vera");
    const users = await request(app, "GET", "/admin/users", { cookie });
    assert.match(users.text, /value="operator"/);
    assert.match(users.text, /Save role/);
    assert.match(users.text, /type="password"/);
    assert.equal(users.text.includes("scrypt$"), false);
    const role = await request(app, "POST", `/admin/users/${vera.id}/role`, {
      cookie,
      json: true,
      body: { role: "operator", _csrf: csrf },
    });
    assert.equal(role.status, 200);
    assert.equal(role.body.role, "operator");
    assert.equal(app.db.getUserById(vera.id).role, "operator");
    const reset = await request(app, "POST", `/admin/users/${vera.id}/password`, {
      cookie,
      json: true,
      body: { password: "replacement-pass", _csrf: csrf },
    });
    assert.equal(reset.status, 200);
    assert.equal(JSON.stringify(reset.body).includes("replacement-pass"), false);
    const login = await request(app, "POST", "/login", {
      json: true,
      body: { username: "vera", password: "replacement-pass" },
    });
    assert.equal(login.status, 200);
    assert.equal(login.body.role, "operator");
    const demote = await request(app, "POST", `/admin/users/${app.db.getUserByUsername("ada").id}/role`, {
      cookie,
      json: true,
      body: { role: "viewer", _csrf: csrf },
    });
    assert.equal(demote.status, 400);
    assert.equal(app.db.getUserByUsername("ada").role, "admin");
  } finally {
    await stopApp(app, dir);
  }
});

test("admin, operator, and view-only keep their own access", async () => {
  const { app, dir } = await makeApp({
    fetchImpl: async () => {
      throw new Error("Live vendor APIs must not be called");
    },
  });
  try {
    const admin = await adminSession(app);
    await request(app, "POST", "/admin/users", {
      cookie: admin.cookie,
      body: { username: "olive", password: "operator-pass-1", role: "operator", _csrf: admin.csrf },
    });
    await request(app, "POST", "/admin/users", {
      cookie: admin.cookie,
      body: { username: "vera", password: "view-only-pass-1", role: "viewer", _csrf: admin.csrf },
    });
    const olive = await signIn(app, "olive", "operator-pass-1");
    const vera = await signIn(app, "vera", "view-only-pass-1");
    assert.equal(olive.role, "operator");
    assert.equal(vera.role, "viewer");

    const adminHome = await request(app, "GET", "/", { cookie: admin.cookie });
    assert.match(adminHome.text, /Sync now/);
    assert.match(adminHome.text, /href="\/admin\/credentials"/);
    assert.match(adminHome.text, /href="\/admin\/halo"/);
    const credentials = await request(app, "GET", "/admin/credentials", { cookie: admin.cookie });
    assert.equal(credentials.status, 200);

    const operatorHome = await request(app, "GET", "/", { cookie: olive.cookie });
    assert.match(operatorHome.text, /Sync now/);
    assert.match(operatorHome.text, /href="\/admin\/users"/);
    assert.match(operatorHome.text, /href="\/admin\/mappings"/);
    assert.match(operatorHome.text, /href="\/account"/);
    assert.doesNotMatch(operatorHome.text, /href="\/admin\/credentials"/);
    assert.doesNotMatch(operatorHome.text, /href="\/admin\/halo"/);
    assert.doesNotMatch(operatorHome.text, /href="\/account\/password"/);
    const listed = await request(app, "GET", "/admin/users", { cookie: olive.cookie });
    assert.equal(listed.status, 200);
    assert.match(listed.text, /ada/);
    assert.match(listed.text, /olive/);
    assert.match(listed.text, /vera/);
    assert.match(listed.text, /Operator/);
    assert.doesNotMatch(listed.text, /Create user/);
    assert.doesNotMatch(listed.text, /Set password/);
    assert.doesNotMatch(listed.text, /Save role/);
    assert.doesNotMatch(listed.text, /Delete/);
    assert.doesNotMatch(listed.text, /type="password"/);
    assert.equal(listed.text.includes("scrypt$"), false);

    const hash = app.db.getUserByUsername("olive").password_hash;
    const blocked = [
      ["/admin/users", { username: "other", password: "another-password", role: "admin", _csrf: olive.csrf }],
      [`/admin/users/${app.db.getUserByUsername("vera").id}/delete`, { _csrf: olive.csrf }],
      [`/admin/users/${app.db.getUserByUsername("olive").id}/password`, { password: "olive-from-users", _csrf: olive.csrf }],
      [`/admin/users/${app.db.getUserByUsername("vera").id}/role`, { role: "admin", _csrf: olive.csrf }],
      ["/admin/credentials", { microsoft365__clientId: "x", _csrf: olive.csrf }],
      ["/admin/halo", { enabled: "1", _csrf: olive.csrf }],
      ["/admin/sync", { daily_hour: "3", daily_minute: "15", _csrf: olive.csrf }],
      ["/api/halo/dry-run", { _csrf: olive.csrf }],
      ["/api/halo/push", { _csrf: olive.csrf }],
    ];
    for (const [path, body] of blocked) {
      const response = await request(app, "POST", path, { cookie: olive.cookie, json: true, body });
      assert.equal(response.status, 403, path);
      assert.equal(response.body.error, "Operators cannot change that setting.");
    }
    assert.equal(app.db.getUserByUsername("olive").password_hash, hash);
    assert.equal(app.db.getUserByUsername("vera").role, "viewer");
    assert.equal(app.db.getSetting("daily_hour"), "2");
    const hidden = await request(app, "GET", "/admin/credentials", { cookie: olive.cookie });
    assert.equal(hidden.status, 403);
    assert.match(hidden.text, /Operators cannot change that setting/);
    const syncPage = await request(app, "GET", "/admin/sync", { cookie: olive.cookie });
    assert.equal(syncPage.status, 200);
    assert.match(syncPage.text, /Sync now/);
    assert.doesNotMatch(syncPage.text, /Save schedule/);

    const added = await request(app, "POST", "/admin/tenants", {
      cookie: olive.cookie,
      json: true,
      body: { display_name: "Contoso", _csrf: olive.csrf },
    });
    assert.equal(added.status, 200);
    const tenantId = app.db.listTenants()[0].id;
    const mapped = await request(app, "POST", "/admin/mappings", {
      cookie: olive.cookie,
      json: true,
      body: {
        _csrf: olive.csrf,
        tenant_id: String(tenantId),
        ninjaone__external_id: "7",
        ninjaone__external_name: "Contoso",
      },
    });
    assert.equal(mapped.status, 200);
    assert.equal(app.db.listMappings("ninjaone")[0].external_id, "7");
    const synced = await request(app, "POST", "/api/sync", {
      cookie: olive.cookie,
      json: true,
      body: { _csrf: olive.csrf },
    });
    assert.equal(synced.status, 200);
    const own = await request(app, "POST", "/account/password", {
      cookie: olive.cookie,
      json: true,
      body: { password: "olive-chosen-pass", _csrf: olive.csrf },
    });
    assert.equal(own.status, 200);
    assert.equal(JSON.stringify(own.body).includes("olive-chosen-pass"), false);

    const viewerHome = await request(app, "GET", "/", { cookie: vera.cookie });
    assert.equal(viewerHome.status, 200);
    assert.match(viewerHome.text, /View only/);
    assert.match(viewerHome.text, /href="\/account"/);
    assert.match(viewerHome.text, /Critical infrastructure/);
    assert.doesNotMatch(viewerHome.text, /href="\/infrastructure"/);
    assert.doesNotMatch(viewerHome.text, /Sync now/);
    assert.doesNotMatch(viewerHome.text, /href="\/admin\//);
    assert.doesNotMatch(viewerHome.text, /href="\/account\/password"/);
    const account = await request(app, "GET", "/account", { cookie: vera.cookie });
    assert.equal(account.status, 200);
    assert.match(account.text, /Change password/);
    assert.equal(account.text.includes("scrypt$"), false);
    const viewerUsers = await request(app, "GET", "/admin/users", { cookie: vera.cookie });
    assert.equal(viewerUsers.status, 403);
    assert.match(viewerUsers.text, /View-only users cannot change settings/);
    const viewerSync = await request(app, "POST", "/api/sync", {
      cookie: vera.cookie,
      json: true,
      body: { _csrf: vera.csrf },
    });
    assert.equal(viewerSync.status, 403);
    assert.equal(viewerSync.body.error, "View-only users cannot change settings.");
    const viewerMap = await request(app, "POST", "/admin/mappings", {
      cookie: vera.cookie,
      json: true,
      body: { tenant_id: String(tenantId), _csrf: vera.csrf },
    });
    assert.equal(viewerMap.status, 403);
    const viewerPassword = await request(app, "POST", "/account/password", {
      cookie: vera.cookie,
      json: true,
      body: { password: "vera-chosen-pass", _csrf: vera.csrf },
    });
    assert.equal(viewerPassword.status, 200);
  } finally {
    await stopApp(app, dir);
  }
});

test("an existing database accepts the operator role", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sightline-role-"));
  const file = path.join(dir, "sightline.sqlite");
  const raw = new DatabaseSync(file);
  raw.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'viewer')),
      created_at TEXT NOT NULL
    );
    INSERT INTO users (username, password_hash, role, created_at)
      VALUES ('ada', 'hash', 'admin', '2026-01-01T00:00:00.000Z');
  `);
  raw.close();
  const db = new SightlineDb(file);
  try {
    const id = db.createUser({
      username: "olive",
      passwordHash: "hash",
      role: "operator",
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    assert.equal(db.getUserById(id).role, "operator");
    assert.equal(db.getUserByUsername("ada").role, "admin");
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
