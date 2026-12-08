import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function versionsDiffer(pageVersion, serverVersion) {
  const page = String(pageVersion ?? "").trim();
  const server = String(serverVersion ?? "").trim();
  if (!page || !server) return false;
  return page !== server;
}

export function sourceVersion(rootDir) {
  const hash = crypto.createHash("sha256");
  const dir = path.join(rootDir, "src");
  const files = [];
  function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".js") || entry.name.endsWith(".css")) files.push(full);
    }
  }
  walk(dir);
  files.sort();
  for (const file of files) {
    hash.update(path.relative(dir, file).split(path.sep).join("/"));
    hash.update("\0");
    hash.update(fs.readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 20);
}

export function readSourceVersion() {
  return sourceVersion(path.join(import.meta.dirname, ".."));
}
