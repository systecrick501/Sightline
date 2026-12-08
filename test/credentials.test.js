import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { haloPath, loadSourceCredentials } from "../src/config-store.js";
import { checkOptionalHttpsUrl, validateSourceUrls } from "../src/credential-urls.js";
import { SOURCE_LABELS, COLLECT_SOURCES } from "../src/constants.js";
import { cookieFrom, csrfFrom, makeApp, request, stopApp } from "./helpers.js";

function formChunk(html, source) {
  const marker = `id="credentials-${source}"`;
  const start = html.indexOf(marker);
  assert.ok(start > 0, source);
  const formStart = html.lastIndexOf("<form", start);
  const formEnd = html.indexOf("</form>", start);
  assert.ok(formStart >= 0 && formEnd > formStart, source);
  return html.slice(formStart, formEnd);
}

test("a blank optional URL does not call the URL parser", () => {
  let calls = 0;
  const parse = () => {
    calls += 1;
    throw new TypeError("Invalid URL");
  };
  checkOptionalHttpsUrl("   ", parse);
  checkOptionalHttpsUrl("", parse);
  checkOptionalHttpsUrl(undefined, parse);
  assert.equal(calls, 0);
  assert.doesNotThrow(() => validateSourceUrls({
    huntress: { baseUrl: "   " },
    microsoft365: { loginHost: "", graphHost: " " },
    ninjaone: { baseUrl: "" },
    avanan: { baseUrl: "" },
    sonicwall: { baseUrl: "", nsmBaseUrl: "" },
  }));
  assert.throws(() => checkOptionalHttpsUrl("not a url", parse), /Invalid URL: not a url/);
  assert.equal(calls, 1);
  assert.throws(() => validateSourceUrls({ huntress: { baseUrl: "not a url" } }), /Huntress: Invalid URL: not a url/);
});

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
    assert.equal(forms.length, COLLECT_SOURCES.length);
    for (const source of COLLECT_SOURCES) {
      const chunk = formChunk(page.text, source);
      const label = SOURCE_LABELS[source];
      assert.match(chunk, new RegExp(`name="source" value="${source}"`));
      assert.match(chunk, new RegExp(`>Save ${label}<`));
      assert.match(chunk, new RegExp(`>Edit ${label}<`));
      for (const other of COLLECT_SOURCES) {
        if (other === source) continue;
        assert.equal(chunk.includes(`${other}__`), false, `${source} form includes ${other}`);
      }
    }
    assert.doesNotMatch(page.text, /name="source" value="halo"/);
    assert.doesNotMatch(page.text, /id="huntress-baseUrl"[^>]*required/);
    assert.equal((page.text.match(/<form method="post" action="\/admin\/credentials"/g) || []).length, 5);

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

    const editedOnly = await request(app, "POST", "/admin/credentials", {
      cookie,
      body: {
        _csrf: csrf,
        source: "ninjaone",
        intent: "edit",
        ninjaone__baseUrl: "not a url",
        huntress__baseUrl: "not a url",
      },
    });
    assert.equal(editedOnly.status, 400, editedOnly.text);
    assert.match(editedOnly.text, /NinjaOne: Invalid URL: not a url/);
    assert.match(editedOnly.text, /id="credentials-ninjaone"/);
    assert.equal((editedOnly.text.match(/<form method="post" action="\/admin\/credentials"/g) || []).length, 5);
    assert.deepEqual(loadSourceCredentials(app.configDir), afterEdit);

    const rejected = await request(app, "POST", "/admin/credentials", {
      cookie,
      body: {
        _csrf: csrf,
        source: "huntress",
        intent: "save",
        huntress__apiKey: "should-not-save",
        huntress__apiSecret: "should-not-save",
        huntress__baseUrl: "not a url",
      },
    });
    assert.equal(rejected.status, 400);
    assert.match(rejected.text, /Huntress: Invalid URL: not a url/);
    assert.match(rejected.text, /id="credentials-huntress"/);
    assert.match(rejected.text, />Save Huntress</);
    assert.equal((rejected.text.match(/<form method="post" action="\/admin\/credentials"/g) || []).length, 5);
    assert.doesNotMatch(rejected.text, /<h1>Sightline<\/h1>/);
    assert.deepEqual(loadSourceCredentials(app.configDir), afterEdit);
    assert.equal(fs.existsSync(haloPath(app.configDir)), false);
    assert.equal(fetches, 0);
  } finally {
    await stopApp(app, dir);
  }
});
