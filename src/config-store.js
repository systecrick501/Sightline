import fs from "node:fs";
import path from "node:path";
import { COLLECT_SOURCES } from "./constants.js";
import { HALO_FIELDS } from "./halo/fields.js";
import { CREDENTIAL_FIELDS } from "./sources/index.js";

function emptySourceCredentials() {
  const credentials = {};
  for (const source of COLLECT_SOURCES) {
    credentials[source] = {};
    for (const field of CREDENTIAL_FIELDS[source]) credentials[source][field.name] = "";
  }
  return credentials;
}

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, "utf8");
  return JSON.parse(text);
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function pickFields(raw, fields) {
  const picked = {};
  for (const field of fields) {
    const value = raw?.[field.name];
    picked[field.name] = value == null ? "" : String(value);
  }
  return picked;
}

export function credentialsPath(configDir) {
  return path.join(configDir, "credentials.json");
}

export function haloPath(configDir) {
  return path.join(configDir, "halo.json");
}

export function loadSourceCredentials(configDir) {
  const blank = emptySourceCredentials();
  let parsed;
  try {
    parsed = readJson(credentialsPath(configDir));
  } catch (error) {
    const failure = new Error(`Could not read source credentials: ${error.message}`);
    failure.cause = error;
    throw failure;
  }
  if (!parsed) return blank;
  const credentials = {};
  for (const source of COLLECT_SOURCES) {
    credentials[source] = pickFields(parsed[source], CREDENTIAL_FIELDS[source]);
  }
  return credentials;
}

export function loadHaloConfig(configDir) {
  const blank = pickFields({}, HALO_FIELDS);
  let parsed;
  try {
    parsed = readJson(haloPath(configDir));
  } catch (error) {
    const failure = new Error(`Could not read Halo credentials: ${error.message}`);
    failure.cause = error;
    throw failure;
  }
  if (!parsed) return blank;
  return pickFields(parsed, HALO_FIELDS);
}

export function saveSourceCredentials(configDir, incoming, { replace = false, only = null } = {}) {
  const existing = loadSourceCredentials(configDir);
  const limit = only ?? COLLECT_SOURCES;
  const next = {};
  for (const source of COLLECT_SOURCES) {
    if (!limit.includes(source)) {
      next[source] = { ...existing[source] };
      continue;
    }
    next[source] = {};
    for (const field of CREDENTIAL_FIELDS[source]) {
      const posted = incoming?.[source]?.[field.name];
      const clear = incoming?.[source]?.[`clear_${field.name}`] === "1";
      if (field.secret) {
        if (clear) next[source][field.name] = "";
        else if (posted) next[source][field.name] = String(posted);
        else next[source][field.name] = existing[source][field.name] || "";
      } else if (replace || posted != null) {
        next[source][field.name] = posted == null ? "" : String(posted).trim();
      } else {
        next[source][field.name] = existing[source][field.name] || "";
      }
    }
  }
  writeJson(credentialsPath(configDir), next);
  return next;
}

export function saveHaloConfig(configDir, incoming) {
  const existing = loadHaloConfig(configDir);
  const next = {};
  for (const field of HALO_FIELDS) {
    const posted = incoming?.[field.name];
    const clear = incoming?.[`clear_${field.name}`] === "1";
    if (field.secret) {
      if (clear) next[field.name] = "";
      else if (posted) next[field.name] = String(posted);
      else next[field.name] = existing[field.name] || "";
    } else {
      next[field.name] = posted == null ? existing[field.name] || "" : String(posted);
    }
  }
  writeJson(haloPath(configDir), next);
  return next;
}

export function isConfigured(source, credentials) {
  const fields = CREDENTIAL_FIELDS[source] || [];
  return fields.filter((field) => field.required).every((field) => {
    const value = credentials?.[field.name];
    return typeof value === "string" && value.trim() !== "";
  });
}

export function credentialPresence(credentials) {
  const presence = {};
  for (const source of COLLECT_SOURCES) {
    presence[source] = {};
    for (const field of CREDENTIAL_FIELDS[source]) {
      presence[source][field.name] = Boolean(credentials?.[source]?.[field.name]);
    }
  }
  return presence;
}

export function haloPresence(config) {
  const presence = {};
  for (const field of HALO_FIELDS) presence[field.name] = Boolean(config?.[field.name]);
  return presence;
}
