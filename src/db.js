import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { COLLECT_SOURCES } from "./constants.js";

export class SightlineDb {
  constructor(file) {
    if (file !== ":memory:") {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec("PRAGMA journal_mode = WAL");
    this.#migrate();
  }

  #migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin', 'viewer', 'operator')),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        csrf_token TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        dashboard_tenant TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS tenants (
        id INTEGER PRIMARY KEY,
        display_name TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tenant_mappings (
        id INTEGER PRIMARY KEY,
        tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        source TEXT NOT NULL,
        external_id TEXT NOT NULL DEFAULT '',
        external_name TEXT NOT NULL DEFAULT '',
        halo_contract_id TEXT NOT NULL DEFAULT '',
        halo_asset_id TEXT NOT NULL DEFAULT '',
        UNIQUE(tenant_id, source)
      );

      CREATE TABLE IF NOT EXISTS sync_status (
        source TEXT PRIMARY KEY,
        last_success_at TEXT,
        last_error_at TEXT,
        last_error TEXT,
        last_run_at TEXT,
        last_trigger TEXT
      );

      CREATE TABLE IF NOT EXISTS snapshots (
        tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        source TEXT NOT NULL,
        collected_at TEXT NOT NULL,
        enabled INTEGER,
        device_count INTEGER,
        license_count INTEGER,
        detail_json TEXT NOT NULL,
        PRIMARY KEY (tenant_id, source)
      );

      CREATE TABLE IF NOT EXISTS unmapped (
        source TEXT NOT NULL,
        external_id TEXT NOT NULL,
        external_name TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (source, external_id)
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assets (
        source TEXT NOT NULL,
        device_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('server', 'firewall')),
        name TEXT NOT NULL,
        os_firmware TEXT,
        manufacturer TEXT,
        model TEXT,
        renewal_date TEXT,
        end_of_life_date TEXT,
        tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
        customer_name TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (source, device_id)
      );

      CREATE TABLE IF NOT EXISTS api_keys (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin', 'read-only')),
        key_hash TEXT NOT NULL UNIQUE,
        prefix TEXT NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
    `);
    const defaults = {
      daily_hour: "2",
      daily_minute: "0",
      halo_importer_enabled: "0",
      last_scheduled_at: "",
    };
    const insert = this.db.prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING",
    );
    for (const [key, value] of Object.entries(defaults)) insert.run(key, value);
    const status = this.db.prepare(
      "INSERT INTO sync_status (source) VALUES (?) ON CONFLICT(source) DO NOTHING",
    );
    for (const source of COLLECT_SOURCES) status.run(source);
    this.#allowOperatorRole();
    this.#rememberDashboardTenant();
    this.#addAssetOsFirmware();
    this.#addAssetHardware();
  }

  #addAssetHardware() {
    const columns = this.db.prepare("PRAGMA table_info(assets)").all();
    if (!columns.length) return;
    if (!columns.some((column) => column.name === "manufacturer")) {
      this.db.exec("ALTER TABLE assets ADD COLUMN manufacturer TEXT");
    }
    if (!columns.some((column) => column.name === "model")) {
      this.db.exec("ALTER TABLE assets ADD COLUMN model TEXT");
    }
  }

  #addAssetOsFirmware() {
    const columns = this.db.prepare("PRAGMA table_info(assets)").all();
    if (!columns.length || columns.some((column) => column.name === "os_firmware")) return;
    this.db.exec("ALTER TABLE assets ADD COLUMN os_firmware TEXT");
  }

  #rememberDashboardTenant() {
    const columns = this.db.prepare("PRAGMA table_info(sessions)").all();
    if (columns.some((column) => column.name === "dashboard_tenant")) return;
    this.db.exec("ALTER TABLE sessions ADD COLUMN dashboard_tenant TEXT NOT NULL DEFAULT ''");
  }

  #allowOperatorRole() {
    const row = this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
    if (!row || String(row.sql).includes("'operator'")) return;
    this.db.exec("PRAGMA foreign_keys = OFF");
    try {
      this.#tx(() => {
        this.db.exec(`
          CREATE TABLE users_next (
            id INTEGER PRIMARY KEY,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('admin', 'viewer', 'operator')),
            created_at TEXT NOT NULL
          );
          INSERT INTO users_next (id, username, password_hash, role, created_at)
            SELECT id, username, password_hash, role, created_at FROM users;
          DROP TABLE users;
          ALTER TABLE users_next RENAME TO users;
        `);
      });
    } finally {
      this.db.exec("PRAGMA foreign_keys = ON");
    }
  }

  close() {
    this.db.close();
  }

  #tx(fn) {
    this.db.exec("BEGIN");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // The transaction may already be closed.
      }
      throw error;
    }
  }

  countUsers() {
    return this.db.prepare("SELECT COUNT(*) AS count FROM users").get().count;
  }

  createUser({ username, passwordHash, role, createdAt }) {
    const result = this.db
      .prepare(
        "INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(username, passwordHash, role, createdAt);
    return Number(result.lastInsertRowid);
  }

  listUsers() {
    return this.db
      .prepare(
        "SELECT id, username, role, created_at FROM users ORDER BY username COLLATE NOCASE",
      )
      .all();
  }

  getUserByUsername(username) {
    return this.db.prepare("SELECT * FROM users WHERE username = ?").get(username);
  }

  getUserById(id) {
    return this.db.prepare("SELECT * FROM users WHERE id = ?").get(id);
  }

  countAdmins() {
    return this.db
      .prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'")
      .get().count;
  }

  updateUser(id, { role, passwordHash }) {
    if (role) {
      this.db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, id);
    }
    if (passwordHash) {
      this.db
        .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
        .run(passwordHash, id);
    }
  }

  deleteUser(id) {
    this.#tx(() => {
      this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
      this.db.prepare("DELETE FROM users WHERE id = ?").run(id);
    });
  }

  createSession({ token, userId, csrfToken, expiresAt }) {
    this.db
      .prepare(
        "INSERT INTO sessions (token, user_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)",
      )
      .run(token, userId, csrfToken, expiresAt);
  }

  getSession(token) {
    return this.db
      .prepare(
        `SELECT sessions.token, sessions.csrf_token, sessions.expires_at,
                sessions.dashboard_tenant,
                users.id AS user_id, users.username, users.role
         FROM sessions JOIN users ON users.id = sessions.user_id
         WHERE sessions.token = ?`,
      )
      .get(token);
  }

  setDashboardTenant(token, tenantId) {
    this.db.prepare("UPDATE sessions SET dashboard_tenant = ? WHERE token = ?").run(String(tenantId ?? ""), token);
  }

  deleteSession(token) {
    this.db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
  }

  deleteExpiredSessions(nowIso) {
    this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(nowIso);
  }

  getSetting(key) {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
    return row ? row.value : "";
  }

  setSetting(key, value) {
    this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, String(value));
  }

  listTenants() {
    return this.db
      .prepare("SELECT id, display_name, created_at FROM tenants ORDER BY display_name COLLATE NOCASE")
      .all();
  }

  createTenant({ displayName, createdAt }) {
    const result = this.db
      .prepare("INSERT INTO tenants (display_name, created_at) VALUES (?, ?)")
      .run(displayName, createdAt);
    return Number(result.lastInsertRowid);
  }

  deleteTenant(id) {
    this.db.prepare("DELETE FROM tenants WHERE id = ?").run(id);
  }

  listMappings(source) {
    if (source) {
      return this.db
        .prepare(
          "SELECT * FROM tenant_mappings WHERE source = ? ORDER BY tenant_id",
        )
        .all(source);
    }
    return this.db.prepare("SELECT * FROM tenant_mappings ORDER BY tenant_id, source").all();
  }

  upsertMapping(mapping) {
    this.db
      .prepare(
        `INSERT INTO tenant_mappings
           (tenant_id, source, external_id, external_name, halo_contract_id, halo_asset_id)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, source) DO UPDATE SET
           external_id = excluded.external_id,
           external_name = excluded.external_name,
           halo_contract_id = excluded.halo_contract_id,
           halo_asset_id = excluded.halo_asset_id`,
      )
      .run(
        mapping.tenantId,
        mapping.source,
        mapping.externalId ?? "",
        mapping.externalName ?? "",
        mapping.haloContractId ?? "",
        mapping.haloAssetId ?? "",
      );
  }

  listSnapshots() {
    return this.db.prepare("SELECT * FROM snapshots").all().map(hydrateSnapshot);
  }

  listSyncStatus() {
    return this.db.prepare("SELECT * FROM sync_status ORDER BY source").all();
  }

  getSyncStatus(source) {
    return this.db.prepare("SELECT * FROM sync_status WHERE source = ?").get(source);
  }

  listUnmapped() {
    return this.db
      .prepare("SELECT * FROM unmapped ORDER BY source, external_name COLLATE NOCASE")
      .all();
  }

  getUnmapped(source, externalId) {
    return this.db
      .prepare("SELECT * FROM unmapped WHERE source = ? AND external_id = ?")
      .get(source, externalId);
  }

  deleteUnmapped(source, externalId) {
    this.db.prepare("DELETE FROM unmapped WHERE source = ? AND external_id = ?").run(source, externalId);
  }

  upsertSourceLink({ tenantId, source, externalId, externalName }) {
    const existing = this.db
      .prepare("SELECT halo_contract_id, halo_asset_id FROM tenant_mappings WHERE tenant_id = ? AND source = ?")
      .get(tenantId, source);
    this.upsertMapping({
      tenantId,
      source,
      externalId,
      externalName,
      haloContractId: existing?.halo_contract_id ?? "",
      haloAssetId: existing?.halo_asset_id ?? "",
    });
  }

  listAssets() {
    return this.db
      .prepare(
        `SELECT assets.source, assets.device_id, assets.kind, assets.name, assets.os_firmware,
                assets.manufacturer, assets.model,
                assets.renewal_date, assets.end_of_life_date, assets.customer_name,
                assets.tenant_id, tenants.display_name AS tenant_name
         FROM assets
         LEFT JOIN tenants ON tenants.id = assets.tenant_id
         ORDER BY assets.kind, assets.name COLLATE NOCASE`,
      )
      .all();
  }

  recordSourceSuccess(source, { trigger, at }) {
    this.db
      .prepare(
        `UPDATE sync_status
         SET last_run_at = ?, last_trigger = ?, last_success_at = ?,
             last_error_at = NULL, last_error = NULL
         WHERE source = ?`,
      )
      .run(at, trigger, at, source);
  }

  recordSourceError(source, { trigger, at, message }) {
    this.db
      .prepare(
        `UPDATE sync_status
         SET last_run_at = ?, last_trigger = ?, last_error_at = ?, last_error = ?
         WHERE source = ?`,
      )
      .run(at, trigger, at, message, source);
  }

  applyCollection(source, { matched, unmatchedMappings, unmapped, collectedAt }) {
    this.#tx(() => {
      const upsert = this.db.prepare(
        `INSERT INTO snapshots
           (tenant_id, source, collected_at, enabled, device_count, license_count, detail_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, source) DO UPDATE SET
           collected_at = excluded.collected_at,
           enabled = excluded.enabled,
           device_count = excluded.device_count,
           license_count = excluded.license_count,
           detail_json = excluded.detail_json`,
      );
      for (const item of matched) {
        const customer = item.customer;
        upsert.run(
          item.mapping.tenant_id,
          source,
          collectedAt,
          customer.error ? null : customer.enabled ? 1 : 0,
          numberOrNull(customer.deviceCount),
          numberOrNull(customer.licenseCount),
          JSON.stringify(customer),
        );
      }
      for (const mapping of unmatchedMappings) {
        const detail = {
          externalId: mapping.external_id,
          externalName: mapping.external_name,
          enabled: false,
          deviceCount: 0,
          licenseCount: 0,
          licenses: [],
          error: null,
          status: "not_found",
        };
        upsert.run(
          mapping.tenant_id,
          source,
          collectedAt,
          0,
          0,
          0,
          JSON.stringify(detail),
        );
      }
      this.db.prepare("DELETE FROM unmapped WHERE source = ?").run(source);
      const insertUnmapped = this.db.prepare(
        "INSERT INTO unmapped (source, external_id, external_name) VALUES (?, ?, ?)",
      );
      for (const customer of unmapped) {
        insertUnmapped.run(
          source,
          String(customer.externalId ?? ""),
          String(customer.externalName ?? ""),
        );
      }
      this.#replaceAssets(source, matched, unmapped);
    });
  }

  #replaceAssets(source, matched, unmapped) {
    const rows = new Map();
    const push = (customer, tenantId) => {
      for (const asset of customer?.assets || []) {
        if (!asset || (asset.kind !== "server" && asset.kind !== "firewall")) continue;
        const deviceId = String(asset.deviceId ?? "").trim();
        if (!deviceId) continue;
        rows.set(deviceId, {
          deviceId,
          kind: asset.kind,
          name: String(asset.name || deviceId),
          osFirmware: asset.osFirmware || null,
          manufacturer: asset.manufacturer || null,
          model: asset.model || null,
          renewalDate: asset.renewalDate || null,
          endOfLifeDate: asset.endOfLifeDate || null,
          tenantId: tenantId ?? null,
          customerName: String(customer.externalName || ""),
        });
      }
    };
    for (const item of matched) push(item.customer, item.mapping.tenant_id);
    for (const customer of unmapped) push(customer, null);
    this.db.prepare("DELETE FROM assets WHERE source = ?").run(source);
    const insert = this.db.prepare(
      `INSERT INTO assets
         (source, device_id, kind, name, os_firmware, manufacturer, model, renewal_date, end_of_life_date, tenant_id, customer_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const asset of rows.values()) {
      insert.run(
        source,
        asset.deviceId,
        asset.kind,
        asset.name,
        asset.osFirmware,
        asset.manufacturer,
        asset.model,
        asset.renewalDate,
        asset.endOfLifeDate,
        asset.tenantId,
        asset.customerName,
      );
    }
  }

  createApiKey({ name, role, keyHash, prefix, createdAt }) {
    const result = this.db
      .prepare(
        "INSERT INTO api_keys (name, role, key_hash, prefix, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(name, role, keyHash, prefix, createdAt);
    return Number(result.lastInsertRowid);
  }

  listApiKeys() {
    return this.db
      .prepare(
        `SELECT id, name, role, prefix, created_at
         FROM api_keys
         WHERE revoked_at IS NULL
         ORDER BY created_at, id`,
      )
      .all();
  }

  getApiKey(id) {
    return this.db.prepare("SELECT id, name, role, prefix, revoked_at FROM api_keys WHERE id = ?").get(id);
  }

  findActiveApiKey(keyHash) {
    return this.db
      .prepare(
        `SELECT id, name, role, prefix
         FROM api_keys
         WHERE key_hash = ? AND revoked_at IS NULL`,
      )
      .get(keyHash);
  }

  revokeApiKey(id, at) {
    this.db.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(at, id);
  }
}

function numberOrNull(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function hydrateSnapshot(row) {
  let detail = {};
  try {
    detail = JSON.parse(row.detail_json);
  } catch {
    detail = {};
  }
  return { ...row, detail };
}
