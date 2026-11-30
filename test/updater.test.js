import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CREDENTIAL_FIELDS } from "../src/sources/fields.js";
import { HALO_FIELDS } from "../src/halo/fields.js";

const root = path.join(import.meta.dirname, "..");

test("example credential files list field names and no secret values", () => {
  const credentials = JSON.parse(fs.readFileSync(path.join(root, "config/credentials.example.json"), "utf8"));
  for (const [source, fields] of Object.entries(CREDENTIAL_FIELDS)) {
    assert.deepEqual(Object.keys(credentials[source]), fields.map((field) => field.name));
    for (const value of Object.values(credentials[source])) assert.equal(value, "");
  }
  const halo = JSON.parse(fs.readFileSync(path.join(root, "config/halo.example.json"), "utf8"));
  assert.deepEqual(Object.keys(halo), HALO_FIELDS.map((field) => field.name));
  for (const value of Object.values(halo)) assert.equal(value, "");
  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  for (const needle of [
    "3847",
    "does not use port 8080",
    "does not ship with a password",
    "dry run",
    "View only",
    "Working tree is dirty",
    "Organization.Read.All",
    "monitoring",
    "Task Scheduler",
    "cron",
  ]) {
    assert.match(readme, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  const source = fs.readFileSync(path.join(root, "src/db.js"), "utf8")
    + fs.readFileSync(path.join(root, "src/server.js"), "utf8");
  assert.doesNotMatch(source, /scrypt\$[0-9a-f]{16,}/);
});

test("updater does not pull a dirty tree and does pull a clean tree", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sightline-update-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const gitLog = path.join(dir, "git.log");
  const nodeLog = path.join(dir, "node.log");
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/bash
echo "$@" >> "${gitLog}"
if [[ "$1" == "status" ]]; then
  if [[ -n "\${DIRTY:-}" ]]; then echo " M README.md"; fi
  exit 0
fi
exit 0
`);
  fs.writeFileSync(path.join(bin, "node"), `#!/bin/bash
echo "$@" >> "${nodeLog}"
exit 0
`);
  fs.chmodSync(path.join(bin, "git"), 0o755);
  fs.chmodSync(path.join(bin, "node"), 0o755);
  const script = path.join(root, "scripts/update.sh");
  const dirty = spawnSync("bash", [script], {
    env: { ...process.env, SIGHTLINE_ROOT: dir, GIT: path.join(bin, "git"), NODE: path.join(bin, "node"), DIRTY: "1", PATH: `${bin}:${process.env.PATH}` },
    encoding: "utf8",
  });
  assert.equal(dirty.status, 0, dirty.stderr);
  assert.match(dirty.stdout, /Working tree is dirty; not pulling/);
  assert.equal(fs.readFileSync(gitLog, "utf8").includes("pull"), false);
  assert.equal(fs.existsSync(nodeLog), false);

  fs.writeFileSync(gitLog, "");
  const clean = spawnSync("bash", [script], {
    env: { ...process.env, SIGHTLINE_ROOT: dir, GIT: path.join(bin, "git"), NODE: path.join(bin, "node"), PATH: `${bin}:${process.env.PATH}` },
    encoding: "utf8",
  });
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /Updated and restarted/);
  assert.match(fs.readFileSync(gitLog, "utf8"), /pull --ff-only/);
  const deadline = Date.now() + 2000;
  while (!fs.existsSync(nodeLog) && Date.now() < deadline) {
    spawnSync("sleep", ["0.05"]);
  }
  assert.match(fs.readFileSync(nodeLog, "utf8"), /server\.js/);
  fs.rmSync(dir, { recursive: true, force: true });
});
