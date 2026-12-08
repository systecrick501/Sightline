import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { haloPath, loadSourceCredentials } from "../src/config-store.js";
import { cookieFrom, csrfFrom, makeApp, request, stopApp } from "./helpers.js";

test("one source saves with blank URLs, edits later, and rejects a bad URL", async () => {
  let fetches = 0;
  const { app, dir } = await makeApp({
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    fetchImpl: async () => {
      fetches += 1;
      throw new Error("Live vendor APIs must not be called");
    },
  });
  try {
    const created = await request(app, "POST", "/setup", {
      json: true,
      body: { username: "ada", password: "local-admin-pass" },
    });
    const cookie = cookieFrom(created);
    const csrf = csrfFrom((await request(app, "GET", "/", { cookie })).text);
    const page = await request(app, "GET", "/admin/credentials", { cookie });
    assert.equal(page.status, 200);
    const forms = page.text.match(/<form method="post" action="\/admin\/credentials"/g) || [];
    assert.equal(forms.length, 5);
    for (const source of ["microsoft365", "ninjaone", "huntress", "avanan", "sonicwall"]) {
      assert.match(page.text, new RegExp(`name="source" value="${source}"`));
    }
    assert.doesNotMatch(page.text, /name="source" value="halo"/);
    assert.doesNotMatch(page.text, /id="huntress-baseUrl"[^>]*required/);

    const saved = await request(app, "POST", "/admin/credentials", {
      cookie,
      body: {
        _csrf: csrf,
        source: "huntress",
        huntress__apiKey: "huntress-key",
        huntress__apiSecret: "huntress-secret",
        huntress__baseUrl: "   ",
        microsoft365__loginHost: "",
        microsoft365__graphHost: "",
        ninjaone__baseUrl: "",
        avanan__baseUrl: "",
        sonicwall__baseUrl: "",
        sonicwall__nsmBaseUrl: "",
      },
    });
    assert.equal(saved.status, 303, saved.text);
    assert.equal(loadSourceCredentials(app.configDir).huntress.baseUrl, "");
    assert.deepEqual(loadSourceCredentials(app.configDir), {
      microsoft365: { clientId: "", clientSecret: "", loginHost: "", graphHost: "" },
      ninjaone: { baseUrl: "", clientId: "", clientSecret: "" },
      huntress: { baseUrl: "", apiKey: "huntress-key", apiSecret: "huntress-secret" },
      avanan: { baseUrl: "", clientId: "", clientSecret: "" },
      sonicwall: { baseUrl: "", nsmBaseUrl: "", apiKey: "" },
    });

    const edited = await request(app, "POST", "/admin/credentials", {
      cookie,
      body: {
        _csrf: csrf,
        source: "huntress",
        huntress__apiKey: "huntress-key-2",
        huntress__apiSecret: "",
        huntress__baseUrl: "https://api.huntress.io",
        ninjaone__baseUrl: "not a url",
        avanan__baseUrl: "",
      },
    });
    assert.equal(edited.status, 303, edited.text);
    const afterEdit = loadSourceCredentials(app.configDir);
    assert.deepEqual(afterEdit, {
      microsoft365: { clientId: "", clientSecret: "", loginHost: "", graphHost: "" },
      ninjaone: { baseUrl: "", clientId: "", clientSecret: "" },
      huntress: { baseUrl: "https://api.huntress.io", apiKey: "huntress-key-2", apiSecret: "huntress-secret" },
      avanan: { baseUrl: "", clientId: "", clientSecret: "" },
      sonicwall: { baseUrl: "", nsmBaseUrl: "", apiKey: "" },
    });
    const shown = await request(app, "GET", "/admin/credentials", { cookie });
    assert.match(shown.text, /value="https:\/\/api\.huntress\.io"/);
    assert.equal(shown.text.includes("huntress-secret"), false);

    const rejected = await request(app, "POST", "/admin/credentials", {
      cookie,
      body: {
        _csrf: csrf,
        source: "huntress",
        huntress__apiKey: "should-not-save",
        huntress__apiSecret: "should-not-save",
        huntress__baseUrl: "not a url",
      },
    });
    assert.equal(rejected.status, 400);
    assert.match(rejected.text, /Invalid URL/);
    assert.deepEqual(loadSourceCredentials(app.configDir), afterEdit);
    assert.equal(fs.existsSync(haloPath(app.configDir)), false);
    assert.equal(fetches, 0);
  } finally {
    await stopApp(app, dir);
  }
});
