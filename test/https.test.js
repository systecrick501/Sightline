import assert from "node:assert/strict";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { X509Certificate } from "node:crypto";
import { createSelfSigned, saveTls, tlsCertPath, tlsKeyPath, validateTlsPair } from "../src/tls.js";
import { cookieFrom, csrfFrom, makeApp, request, stopApp } from "./helpers.js";
import { startServer } from "../src/server.js";

function marker(pem) {
  return pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "").slice(20, 60);
}

test("a mismatched certificate is rejected without revealing the key", () => {
  const first = createSelfSigned("lan-box.local");
  const second = createSelfSigned("other.local");
  const parsed = validateTlsPair(first.certificate, first.key);
  assert.match(parsed.subject, /lan-box\.local/);
  assert.throws(() => validateTlsPair(first.certificate, second.key), /do not match/);
  try {
    validateTlsPair(first.certificate, second.key);
  } catch (error) {
    assert.doesNotMatch(error.message, /PRIVATE KEY/);
    assert.equal(error.message.includes(marker(second.key)), false);
  }
  assert.throws(() => validateTlsPair(first.certificate, "-----BEGIN ENCRYPTED PRIVATE KEY-----\nSECRETDATA\n-----END ENCRYPTED PRIVATE KEY-----"), /encrypted/);
  assert.throws(() => createSelfSigned("bad host"), /hostname or IPv4/);
  const ip = new X509Certificate(createSelfSigned("10.1.2.3").certificate);
  assert.match(ip.subjectAltName, /10\.1\.2\.3/);
});

test("an admin can save a certificate and the private key stays off the page", async () => {
  const { app, dir } = await makeApp({ scheduleIntervalMs: 24 * 60 * 60 * 1000 });
  try {
    const created = await request(app, "POST", "/setup", {
      json: true,
      body: { username: "ada", password: "local-admin-pass" },
    });
    const cookie = cookieFrom(created);
    const csrf = csrfFrom((await request(app, "GET", "/", { cookie })).text);
    await request(app, "POST", "/admin/users", {
      cookie,
      body: { username: "olive", password: "operator-pass-1", role: "operator", _csrf: csrf },
    });
    const home = await request(app, "GET", "/", { cookie });
    assert.match(home.text, /href="\/admin\/https"/);
    const olive = cookieFrom(await request(app, "POST", "/login", {
      json: true,
      body: { username: "olive", password: "operator-pass-1" },
    }));
    const blocked = await request(app, "GET", "/admin/https", { cookie: olive });
    assert.equal(blocked.status, 403);

    const page = await request(app, "GET", "/admin/https", { cookie });
    assert.match(page.text, /serving HTTP on port 3847/);
    assert.match(page.text, /self-signed/i);
    assert.match(page.text, /browser warns/i);
    const generated = await request(app, "POST", "/admin/https", {
      cookie,
      body: { _csrf: csrf, intent: "generate", hostname: "lan-box.local" },
    });
    assert.equal(generated.status, 303);
    const key = fs.readFileSync(tlsKeyPath(app.configDir), "utf8");
    const cert = fs.readFileSync(tlsCertPath(app.configDir), "utf8");
    assert.match(cert, /BEGIN CERTIFICATE/);
    assert.match(key, /BEGIN PRIVATE KEY/);
    assert.equal(fs.statSync(tlsKeyPath(app.configDir)).mode & 0o777, 0o600);
    assert.equal(fs.statSync(tlsCertPath(app.configDir)).mode & 0o777, 0o600);
    const shown = await request(app, "GET", "/admin/https", { cookie });
    assert.match(shown.text, /lan-box\.local/);
    assert.match(shown.text, /Restart Sightline/);
    assert.equal(shown.text.includes(marker(key)), false);
    assert.doesNotMatch(shown.text, /BEGIN PRIVATE KEY/);
    app.db.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    assert.equal(fs.readFileSync(path.join(dir, "sightline.sqlite")).includes("PRIVATE KEY"), false);

    const other = createSelfSigned("elsewhere.local");
    const mismatch = await request(app, "POST", "/admin/https", {
      cookie,
      body: { _csrf: csrf, intent: "import", certificate: cert, key: other.key },
    });
    assert.equal(mismatch.status, 400);
    assert.match(mismatch.text, /do not match/);
    assert.equal(mismatch.text.includes(marker(other.key)), false);
    assert.equal(fs.readFileSync(tlsKeyPath(app.configDir), "utf8"), key);

    await app.close();
    const restarted = await startServer({
      port: 0,
      host: "127.0.0.1",
      dbPath: path.join(dir, "sightline.sqlite"),
      configDir: app.configDir,
      runDir: path.join(dir, "run"),
      quiet: true,
      timeZone: "UTC",
      scheduleIntervalMs: 24 * 60 * 60 * 1000,
      fetchImpl: async () => {
        throw new Error("Live vendor APIs must not be called");
      },
    });
    try {
      assert.equal(restarted.secure, true);
      const address = restarted.server.address();
      assert.notEqual(address.port, 8080);
      const body = await new Promise((resolve, reject) => {
        const req = https.request({
          host: "127.0.0.1",
          port: address.port,
          path: "/health",
          rejectUnauthorized: false,
          servername: "lan-box.local",
        }, (response) => {
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
        });
        req.on("error", reject);
        req.end();
      });
      assert.equal(body.ok, true);
      assert.equal(body.port, address.port);
    } finally {
      await restarted.close();
    }
  } finally {
    try {
      await app.close();
    } catch {
      // The server was already closed before the HTTPS restart.
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("HTTP stays up when no certificate is configured or the pair does not match", async () => {
  const { app, dir } = await makeApp({ port: 0 });
  try {
    assert.equal(app.secure, false);
    assert.equal(app.tlsError, "");
    const health = await request(app, "GET", "/health");
    assert.equal(health.status, 200);
  } finally {
    await stopApp(app, dir);
  }

  const brokenDir = fs.mkdtempSync(path.join(os.tmpdir(), "sightline-tls-"));
  const configDir = path.join(brokenDir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  const first = createSelfSigned("lan-box.local");
  const second = createSelfSigned("other.local");
  saveTls(configDir, first.certificate, first.key);
  fs.writeFileSync(tlsKeyPath(configDir), second.key);
  const broken = await startServer({
    port: 0,
    host: "127.0.0.1",
    dbPath: path.join(brokenDir, "sightline.sqlite"),
    configDir,
    runDir: path.join(brokenDir, "run"),
    quiet: true,
    fetchImpl: async () => {
      throw new Error("Live vendor APIs must not be called");
    },
  });
  try {
    assert.equal(broken.secure, false);
    assert.match(broken.tlsError, /do not match/);
    assert.equal(broken.tlsError.includes(marker(second.key)), false);
    const health = await request(broken, "GET", "/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
  } finally {
    await broken.close();
    fs.rmSync(brokenDir, { recursive: true, force: true });
  }
});
