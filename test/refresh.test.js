import assert from "node:assert/strict";
import test from "node:test";
import { REFRESH_SCRIPT } from "../src/refresh-client.js";
import { versionsDiffer } from "../src/version.js";
import { makeApp, request, stopApp } from "./helpers.js";

test("an open page is prompted when the server version no longer matches", async () => {
  let served = "build-alpha";
  const { app, dir } = await makeApp({
    scheduleIntervalMs: 24 * 60 * 60 * 1000,
    version: () => served,
    fetchImpl: async () => {
      throw new Error("Live vendor APIs must not be called");
    },
  });
  try {
    const page = await request(app, "GET", "/setup");
    assert.equal(page.status, 200);
    assert.match(page.text, /name="sightline-version" content="build-alpha"/);
    assert.match(page.text, /src="\/refresh.js"/);
    assert.match(page.text, /rel="icon" href="\/favicon.svg" type="image\/svg\+xml"/);
    const icon = await request(app, "GET", "/favicon.svg");
    assert.equal(icon.status, 200);
    assert.match(icon.headers.get("content-type"), /image\/svg\+xml/);
    assert.match(icon.text, /<svg/);
    assert.match(icon.text, /Sightline/);
    assert.doesNotMatch(icon.text, /microsoft|ninjaone|huntress|avanan|sonicwall|windows/i);
    const current = await request(app, "GET", "/version");
    assert.equal(current.status, 200);
    assert.equal(current.body.version, "build-alpha");
    assert.equal(versionsDiffer("build-alpha", current.body.version), false);

    served = "build-beta";
    const updated = await request(app, "GET", "/version");
    assert.equal(updated.body.version, "build-beta");
    assert.equal(versionsDiffer("build-alpha", updated.body.version), true);
    assert.equal(versionsDiffer("", "build-beta"), false);
    assert.equal(versionsDiffer("build-alpha", ""), false);

    const script = await request(app, "GET", "/refresh.js");
    assert.equal(script.status, 200);
    assert.equal(script.body, REFRESH_SCRIPT);
    assert.match(script.text, /Sightline was updated/);
    assert.match(script.text, /\/version/);
    assert.match(script.text, /will not reload on its own/);
    assert.doesNotMatch(script.text, /location\.reload|location\.replace|location\.assign/);
  } finally {
    await stopApp(app, dir);
  }
});
