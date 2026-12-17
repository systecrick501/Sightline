import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.join(import.meta.dirname, "..");

test("Docker image uses Node.js 22 and does not bake in secrets", () => {
  const dockerfile = fs.readFileSync(path.join(root, "Dockerfile"), "utf8");
  assert.match(dockerfile, /^FROM node:22/m);
  assert.doesNotMatch(dockerfile, /^FROM\s+\S*bun/im);
  assert.match(dockerfile, /SIGHTLINE_HOST=0\.0\.0\.0/);
  assert.match(dockerfile, /SIGHTLINE_PORT=3847/);
  assert.match(dockerfile, /SIGHTLINE_CONFIG_DIR=\/app\/config/);
  assert.match(dockerfile, /SIGHTLINE_DATA=\/app\/data\/sightline\.sqlite/);
  assert.doesNotMatch(dockerfile, /8080/);
  assert.doesNotMatch(dockerfile, /COPY[^\n]*credentials\.json/);
  assert.doesNotMatch(dockerfile, /COPY[^\n]*halo\.json/);
  assert.doesNotMatch(dockerfile, /COPY\s+\.\s/);
  assert.match(dockerfile, /COPY src \.\/src/);
  assert.equal(fs.existsSync(path.join(root, "src/favicon.svg")), true);

  const ignore = fs.readFileSync(path.join(root, ".dockerignore"), "utf8");
  assert.match(ignore, /config\/credentials\.json/);
  assert.match(ignore, /config\/halo\.json/);
  assert.match(ignore, /config\/tls\.key/);
  assert.match(ignore, /config\/tls\.crt/);
  assert.match(ignore, /^data$/m);
});

test("Compose publishes 3847, restarts, and persists the database and credentials", () => {
  const compose = fs.readFileSync(path.join(root, "docker-compose.yml"), "utf8");
  assert.match(compose, /"3847:3847"/);
  assert.doesNotMatch(compose, /8080/);
  assert.match(compose, /SIGHTLINE_HOST:\s*0\.0\.0\.0/);
  assert.match(compose, /SIGHTLINE_PORT:\s*"3847"/);
  assert.match(compose, /SIGHTLINE_CONFIG_DIR:\s*\/app\/config/);
  assert.match(compose, /SIGHTLINE_DATA:\s*\/app\/data\/sightline\.sqlite/);
  assert.match(compose, /restart:\s*unless-stopped/);
  assert.match(compose, /\.\/data:\/app\/data/);
  assert.match(compose, /\.\/config:\/app\/config/);

  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  for (const needle of [
    "Docker Desktop",
    "docker compose up -d",
    "docker compose logs -f",
    "docker compose stop",
    "docker compose up -d --build",
    "data/sightline.sqlite",
    "config/credentials.json",
    "config/halo.json",
    "SIGHTLINE_HOST",
    "0.0.0.0",
  ]) {
    assert.match(readme, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});
