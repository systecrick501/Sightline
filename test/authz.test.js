import assert from "node:assert/strict";
import test from "node:test";
import { cookieFrom, csrfFrom, makeApp, request, stopApp } from "./helpers.js";

async function adminCookie(app) {
  const created = await request(app, "POST", "/setup", {
    json: true,
    body: { username: "ada", password: "local-admin-pass" },
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.role, "admin");
  return cookieFrom(created);
}

test("view-only users cannot change settings", async () => {
  const { app, dir } = await makeApp();
  try {
    const cookie = await adminCookie(app);
    const home = await request(app, "GET", "/", { cookie });
    const csrf = csrfFrom(home.text);
    const created = await request(app, "POST", "/admin/users", {
      cookie,
      json: true,
      body: { username: "vera", password: "view-only-pass-1", role: "viewer", _csrf: csrf },
    });
    assert.equal(created.status, 200);

    const viewerLogin = await request(app, "POST", "/login", {
      json: true,
      body: { username: "vera", password: "view-only-pass-1" },
    });
    assert.equal(viewerLogin.status, 200);
    assert.equal(viewerLogin.body.role, "viewer");
    const viewer = cookieFrom(viewerLogin);
    const dashboard = await request(app, "GET", "/", { cookie: viewer });
    assert.equal(dashboard.status, 200);
    assert.match(dashboard.text, /View only/);
    assert.doesNotMatch(dashboard.text, /href="\/admin\/credentials"/);
    const data = await request(app, "GET", "/api/dashboard", { cookie: viewer });
    assert.equal(data.status, 200);
    assert.equal(data.body.empty, true);

    const viewerHome = await request(app, "GET", "/", { cookie: viewer });
    const viewerCsrf = csrfFrom(viewerHome.text);
    const attempts = [
      ["/admin/credentials", { microsoft365__clientId: "x", _csrf: viewerCsrf }],
      ["/admin/users", { username: "other", password: "another-password", role: "admin", _csrf: viewerCsrf }],
      ["/admin/tenants", { display_name: "Contoso", _csrf: viewerCsrf }],
      ["/admin/mappings", { tenant_id: "1", _csrf: viewerCsrf }],
      ["/admin/halo", { enabled: "1", _csrf: viewerCsrf }],
      ["/admin/sync", { daily_hour: "3", daily_minute: "0", _csrf: viewerCsrf }],
      ["/api/sync", { _csrf: viewerCsrf }],
      ["/api/halo/dry-run", { _csrf: viewerCsrf }],
      ["/api/halo/push", { _csrf: viewerCsrf }],
    ];
    for (const [path, body] of attempts) {
      const response = await request(app, "POST", path, { cookie: viewer, json: true, body });
      assert.equal(response.status, 403, path);
      assert.equal(response.body.error, "View-only users cannot change settings.");
    }
    const adminPage = await request(app, "GET", "/admin/users", { cookie: viewer });
    assert.equal(adminPage.status, 403);
    assert.match(adminPage.text, /View-only users cannot change settings/);
    const credentialsPage = await request(app, "GET", "/admin/credentials", { cookie: viewer });
    assert.equal(credentialsPage.status, 403);

    const again = await request(app, "POST", "/setup", {
      json: true,
      body: { username: "second", password: "another-admin-pw" },
    });
    assert.equal(again.status, 403);
  } finally {
    await stopApp(app, dir);
  }
});

test("credential forms do not echo secrets", async () => {
  const { app, dir } = await makeApp();
  try {
    const cookie = await adminCookie(app);
    const home = await request(app, "GET", "/", { cookie });
    const csrf = csrfFrom(home.text);
    const secret = "source-secret-should-not-render";
    const saved = await request(app, "POST", "/admin/credentials", {
      cookie,
      json: true,
      body: {
        _csrf: csrf,
        microsoft365__clientId: "app-id",
        microsoft365__clientSecret: secret,
      },
    });
    assert.equal(saved.status, 200);
    const page = await request(app, "GET", "/admin/credentials", { cookie });
    assert.equal(page.status, 200);
    assert.equal(page.text.includes(secret), false);
    assert.match(page.text, /app-id/);
    assert.match(page.text, /\(saved\)/);
  } finally {
    await stopApp(app, dir);
  }
});
