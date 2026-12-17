import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { API_KEY_ROLES, generateApiKey, hashApiKey } from "./api-keys.js";
import { configurationError, loadHaloConfig, loadSourceCredentials, resolveConfigDir, resolveDbPath, saveHaloConfig, saveSourceCredentials } from "./config-store.js";
import {
  COLLECT_SOURCES,
  DEFAULT_HOST,
  MAPPING_SOURCES,
  SCHEDULE_INTERVAL_MS,
  resolveHost,
  resolvePort,
} from "./constants.js";
import { validateSourceUrls } from "./credential-urls.js";
import { SightlineDb } from "./db.js";
import { buildDashboard } from "./dashboard.js";
import { runHaloImport } from "./halo/importer.js";
import { assertHttpsUrl } from "./hosts.js";
import {
  accountPage,
  credentialsPage,
  apiKeysPage,
  httpsPage,
  dashboardPage,
  forbiddenPage,
  haloPage,
  loginPage,
  mappingsPage,
  messagePage,
  noticeText,
  setupPage,
  syncPage,
  usePageVersion,
  usersPage,
} from "./html.js";
import { REFRESH_SCRIPT } from "./refresh-client.js";
import { CREDENTIAL_FIELDS } from "./sources/fields.js";
import { readSourceVersion } from "./version.js";
import { hashPassword, validatePassword, validateUsername, verifyPassword } from "./passwords.js";
import { collectSecrets, redact } from "./redact.js";
import { tickSchedule } from "./scheduler.js";
import { runSync } from "./sync.js";
import { clearTls, createSelfSigned, loadTls, saveTls } from "./tls.js";

const rootDir = path.join(import.meta.dirname, "..");
const styles = fs.readFileSync(path.join(import.meta.dirname, "styles.css"), "utf8");
const favicon = fs.readFileSync(path.join(import.meta.dirname, "favicon.svg"));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function assertNodeRuntime() {
  if (process.versions?.bun) {
    throw new Error("Sightline runs on Node.js, not Bun.");
  }
}

function securityHeaders() {
  return {
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'self'; style-src 'self'; form-action 'self'; frame-ancestors 'none'",
    "cache-control": "no-store",
  };
}

function parseCookies(req) {
  const jar = {};
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    try {
      jar[key] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      jar[key] = part.slice(index + 1).trim();
    }
  }
  return jar;
}

async function readBody(req) {
  if (req.method === "GET" || req.method === "HEAD") return {};
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new HttpError(413, "Request body is too large");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  const type = req.headers["content-type"] || "";
  if (type.includes("application/json")) {
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new HttpError(400, "JSON body must be an object");
      }
      return parsed;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, "Invalid JSON");
    }
  }
  return Object.fromEntries(new URLSearchParams(raw));
}

const ROLES = new Set(["admin", "operator", "viewer"]);

function acceptedRole(value) {
  return ROLES.has(value) ? value : "";
}

function operatorMay(method, pathname) {
  if (method === "GET") {
    return pathname === "/admin/users"
      || pathname === "/admin/mappings"
      || pathname === "/admin/sync"
      || pathname === "/admin/api-keys";
  }
  if (method !== "POST") return false;
  return pathname === "/admin/mappings"
    || pathname === "/admin/tenants"
    || pathname === "/admin/unmapped/map"
    || pathname === "/admin/unmapped/create"
    || pathname === "/api/sync"
    || pathname === "/admin/api-keys"
    || /^\/admin\/tenants\/\d+\/delete$/.test(pathname)
    || /^\/admin\/api-keys\/\d+\/revoke$/.test(pathname);
}

function wantsJson(req) {
  return (req.headers.accept || "").includes("application/json");
}

function sendJson(res, status, data) {
  res.writeHead(status, { ...securityHeaders(), "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function sendHtml(res, status, html) {
  res.writeHead(status, { ...securityHeaders(), "content-type": "text/html; charset=utf-8" });
  res.end(html);
}

function redirect(res, location) {
  res.writeHead(303, { ...securityHeaders(), location });
  res.end();
}

function sessionCookie(token) {
  return `sightline=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200`;
}

function clearCookie() {
  return "sightline=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0";
}

function groupSourceFields(body) {
  const incoming = {};
  for (const [key, value] of Object.entries(body)) {
    const parts = key.split("__");
    if (parts.length !== 2) continue;
    const [source, field] = parts;
    if (!COLLECT_SOURCES.includes(source)) continue;
    incoming[source] ??= {};
    incoming[source][field] = value;
  }
  return incoming;
}

function versionProvider(options) {
  if (typeof options.version === "function") return options.version;
  const fixed = options.version == null || options.version === "" ? readSourceVersion() : String(options.version);
  return () => fixed;
}

export function createApp(options = {}) {
  assertNodeRuntime();
  const dbPath = options.dbPath ?? resolveDbPath(rootDir, process.env.SIGHTLINE_DATA);
  const configDir = options.configDir ?? resolveConfigDir(rootDir, process.env.SIGHTLINE_CONFIG_DIR);
  const runDir = options.runDir === undefined ? path.join(rootDir, "run") : options.runDir;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const collectors = options.collectors;
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const port = resolvePort(options.port);
  const host = options.host ?? DEFAULT_HOST;
  const db = new SightlineDb(dbPath);
  const lock = { current: false };

  function loadUser(req) {
    const header = String(req.headers.authorization || "");
    if (/^Bearer\b/i.test(header)) {
      const match = header.match(/^Bearer\s+(\S+)\s*$/i);
      if (!match) return { auth: "invalid" };
      const key = db.findActiveApiKey(hashApiKey(match[1]));
      if (!key) return { auth: "invalid" };
      return {
        auth: "api-key",
        role: key.role,
        user_id: null,
        username: key.name,
        key_id: key.id,
        csrf_token: "",
        token: "",
        dashboard_tenant: "",
      };
    }
    db.deleteExpiredSessions(new Date().toISOString());
    const token = parseCookies(req).sightline;
    if (!token) return null;
    const session = db.getSession(token);
    if (!session) return null;
    if (session.expires_at <= new Date().toISOString()) {
      db.deleteSession(token);
      return null;
    }
    return session;
  }

  function startSession(res, userId) {
    const token = randomBytes(32).toString("hex");
    const csrfToken = randomBytes(24).toString("hex");
    const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
    db.createSession({ token, userId, csrfToken, expiresAt });
    res.setHeader("set-cookie", sessionCookie(token));
  }

  function tenantIdFromValue(choice) {
    if (!choice || choice === "all") return null;
    const id = Number(choice);
    if (!Number.isInteger(id) || !db.listTenants().some((tenant) => tenant.id === id)) return null;
    return id;
  }

  function tenantIdFromSession(user) {
    const choice = String(user.dashboard_tenant ?? "");
    if (!choice) return null;
    const id = tenantIdFromValue(choice);
    if (id == null) {
      db.setDashboardTenant(user.token, "");
      user.dashboard_tenant = "";
      return null;
    }
    return id;
  }

  function rememberTenant(user, url) {
    if (user.auth === "api-key") {
      return url.searchParams.has("tenant") ? tenantIdFromValue(String(url.searchParams.get("tenant") ?? "")) : null;
    }
    if (!url.searchParams.has("tenant")) return tenantIdFromSession(user);
    const requested = String(url.searchParams.get("tenant") ?? "");
    let tenantId = null;
    if (requested && requested !== "all") {
      const id = Number(requested);
      if (Number.isInteger(id) && db.listTenants().some((tenant) => tenant.id === id)) tenantId = id;
    }
    const saved = tenantId == null ? "" : String(tenantId);
    if (saved !== String(user.dashboard_tenant ?? "")) {
      db.setDashboardTenant(user.token, saved);
      user.dashboard_tenant = saved;
    }
    return tenantId;
  }

  async function performSync(trigger, now = new Date()) {
    const credentials = loadSourceCredentials(configDir);
    return runSync({ db, credentials, trigger, fetchImpl, collectors, now, lock });
  }

  async function tick(now = new Date()) {
    return tickSchedule({
      now,
      hour: Number(db.getSetting("daily_hour")),
      minute: Number(db.getSetting("daily_minute")),
      lastScheduledAt: db.getSetting("last_scheduled_at") || null,
      timeZone,
      run: ({ trigger }) => performSync(trigger, now),
    });
  }

  const versionOf = versionProvider(options);
  usePageVersion(versionOf);
  const scheduleIntervalMs = options.scheduleIntervalMs ?? SCHEDULE_INTERVAL_MS;
  const interval = setInterval(() => {
    tick().catch((error) => {
      console.error(`Scheduled sync failed: ${error.message}`);
    });
  }, scheduleIntervalMs);
  interval.unref?.();

  async function handle(req, res) {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = url.pathname;
    const notice = noticeText(url.searchParams.get("notice"));
    if (req.method === "GET" && pathname === "/health") {
      const address = server.address();
      sendJson(res, 200, {
        ok: true,
        service: "sightline",
        port: address?.port ?? port,
        host: address?.address ?? host,
      });
      return;
    }
    if (req.method === "GET" && pathname === "/styles.css") {
      res.writeHead(200, { ...securityHeaders(), "content-type": "text/css; charset=utf-8" });
      res.end(styles);
      return;
    }
    if (req.method === "GET" && pathname === "/favicon.svg") {
      res.writeHead(200, { ...securityHeaders(), "content-type": "image/svg+xml" });
      res.end(favicon);
      return;
    }
    if (req.method === "GET" && pathname === "/refresh.js") {
      res.writeHead(200, { ...securityHeaders(), "content-type": "text/javascript; charset=utf-8" });
      res.end(REFRESH_SCRIPT);
      return;
    }
    if (req.method === "GET" && pathname === "/version") {
      sendJson(res, 200, { version: versionOf() });
      return;
    }

    const userCount = db.countUsers();
    const user = loadUser(req);
    const body = await readBody(req);
    if (user?.auth === "invalid") throw new HttpError(401, "Invalid API key.");

    if (userCount === 0 && pathname !== "/setup") {
      if (wantsJson(req)) throw new HttpError(409, "Create the first admin at /setup.");
      redirect(res, "/setup");
      return;
    }
    if (pathname === "/setup") {
      if (userCount > 0) throw new HttpError(403, "Setup is closed. Sign in instead.");
      if (req.method === "GET") {
        sendHtml(res, 200, setupPage());
        return;
      }
      if (req.method === "POST") {
        const usernameError = validateUsername(body.username);
        const passwordError = validatePassword(body.password);
        if (usernameError || passwordError) {
          const message = usernameError || passwordError;
          if (wantsJson(req)) throw new HttpError(400, message);
          sendHtml(res, 400, setupPage({ error: message }));
          return;
        }
        const id = db.createUser({
          username: String(body.username),
          passwordHash: hashPassword(body.password),
          role: "admin",
          createdAt: new Date().toISOString(),
        });
        startSession(res, id);
        if (wantsJson(req)) {
          sendJson(res, 200, { ok: true, role: "admin" });
          return;
        }
        redirect(res, "/");
        return;
      }
    }

    if (!user && pathname !== "/login") {
      if (wantsJson(req)) throw new HttpError(401, "Sign in required.");
      redirect(res, "/login");
      return;
    }
    if (pathname === "/login") {
      if (req.method === "GET") {
        sendHtml(res, 200, loginPage());
        return;
      }
      if (req.method === "POST") {
        const account = db.getUserByUsername(String(body.username ?? ""));
        if (!account || !verifyPassword(String(body.password ?? ""), account.password_hash)) {
          if (wantsJson(req)) throw new HttpError(401, "Incorrect username or password.");
          sendHtml(res, 401, loginPage({ error: "Incorrect username or password." }));
          return;
        }
        startSession(res, account.id);
        if (wantsJson(req)) {
          sendJson(res, 200, { ok: true, role: account.role });
          return;
        }
        redirect(res, "/");
        return;
      }
    }

    if (req.method === "POST" && pathname === "/logout") {
      assertCsrf(user, body, req);
      db.deleteSession(user.token);
      res.setHeader("set-cookie", clearCookie());
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true });
        return;
      }
      redirect(res, "/login");
      return;
    }

    if (req.method === "GET" && pathname === "/") {
      const tenantId = rememberTenant(user, url);
      sendHtml(res, 200, dashboardPage({
        user,
        dashboard: buildDashboard(db, tenantId),
        timeZone,
        notice,
      }));
      return;
    }
    if (req.method === "GET" && pathname === "/api/dashboard") {
      const tenantId = user.auth === "api-key" ? rememberTenant(user, url) : tenantIdFromSession(user);
      sendJson(res, 200, buildDashboard(db, tenantId));
      return;
    }
    if (req.method === "GET" && pathname === "/api/tenants") {
      sendJson(res, 200, {
        tenants: db.listTenants().map((tenant) => ({ id: tenant.id, name: tenant.display_name })),
      });
      return;
    }
    if (req.method === "GET" && pathname === "/api/infrastructure") {
      const tenantId = user.auth === "api-key" ? rememberTenant(user, url) : tenantIdFromSession(user);
      const dashboard = buildDashboard(db, tenantId);
      sendJson(res, 200, {
        tenantId: dashboard.tenantId,
        tenantName: dashboard.tenantName,
        assets: dashboard.assets,
      });
      return;
    }
    if (req.method === "GET" && pathname === "/infrastructure") {
      redirect(res, `/${url.search}`);
      return;
    }
    if (pathname === "/account" || pathname === "/account/password") {
      if (req.method === "GET" && pathname === "/account/password") {
        redirect(res, `/account${url.search}`);
        return;
      }
      if (req.method === "GET" && pathname === "/account") {
        sendHtml(res, 200, accountPage({ user, notice }));
        return;
      }
      if (req.method === "POST" && pathname === "/account/password") {
        assertCsrf(user, body, req);
        const passwordError = validatePassword(body.password);
        if (passwordError) {
          if (wantsJson(req)) throw new HttpError(400, passwordError);
          sendHtml(res, 400, accountPage({ user, error: passwordError }));
          return;
        }
        db.updateUser(user.user_id, { passwordHash: hashPassword(body.password) });
        if (wantsJson(req)) {
          sendJson(res, 200, { ok: true });
          return;
        }
        redirect(res, "/account?notice=password-changed");
        return;
      }
    }

    if (pathname.startsWith("/admin") || pathname.startsWith("/api/")) {
      const allowed = user.role === "admin" || (user.role === "operator" && operatorMay(req.method, pathname));
      if (!allowed) {
        const message = user.role === "operator"
          ? "Operators cannot change that setting."
          : user.role === "read-only"
            ? "Read-only API keys cannot change settings."
            : "View-only users cannot change settings.";
        if (wantsJson(req) || req.method !== "GET") {
          throw new HttpError(403, message);
        }
        sendHtml(res, 403, forbiddenPage(user, message));
        return;
      }
      if (req.method === "POST") assertCsrf(user, body, req);
    }

    if (req.method === "GET" && pathname === "/admin/users") {
      sendHtml(res, 200, usersPage({ user, users: db.listUsers(), notice }));
      return;
    }
    if (req.method === "POST" && pathname === "/admin/users") {
      const usernameError = validateUsername(body.username);
      const passwordError = validatePassword(body.password);
      const role = acceptedRole(body.role);
      const message = usernameError || passwordError || (role ? "" : "Role must be admin, operator, or viewer.");
      if (message) throw new HttpError(400, message);
      try {
        db.createUser({
          username: String(body.username),
          passwordHash: hashPassword(body.password),
          role,
          createdAt: new Date().toISOString(),
        });
      } catch (error) {
        if (String(error.message).includes("UNIQUE")) throw new HttpError(409, "That username already exists.");
        throw error;
      }
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true });
        return;
      }
      redirect(res, "/admin/users?notice=user-created");
      return;
    }
    const userDelete = pathname.match(/^\/admin\/users\/(\d+)\/delete$/);
    if (req.method === "POST" && userDelete) {
      const id = Number(userDelete[1]);
      if (id === user.user_id) throw new HttpError(400, "You cannot delete the signed-in account.");
      const account = db.getUserById(id);
      if (!account) throw new HttpError(404, "User not found.");
      if (account.role === "admin" && db.countAdmins() <= 1) {
        throw new HttpError(400, "The last admin cannot be deleted.");
      }
      db.deleteUser(id);
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true });
        return;
      }
      redirect(res, "/admin/users?notice=user-deleted");
      return;
    }
    const userRole = pathname.match(/^\/admin\/users\/(\d+)\/role$/);
    if (req.method === "POST" && userRole) {
      const id = Number(userRole[1]);
      const account = db.getUserById(id);
      if (!account) throw new HttpError(404, "User not found.");
      const role = acceptedRole(body.role);
      if (!role) throw new HttpError(400, "Role must be admin, operator, or viewer.");
      if (account.role === "admin" && role !== "admin" && db.countAdmins() <= 1) {
        throw new HttpError(400, "The last admin cannot change role.");
      }
      db.updateUser(id, { role });
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true, role });
        return;
      }
      redirect(res, "/admin/users?notice=role-changed");
      return;
    }
    const userPassword = pathname.match(/^\/admin\/users\/(\d+)\/password$/);
    if (req.method === "POST" && userPassword) {
      const id = Number(userPassword[1]);
      const account = db.getUserById(id);
      if (!account) throw new HttpError(404, "User not found.");
      const passwordError = validatePassword(body.password);
      if (passwordError) {
        if (wantsJson(req)) throw new HttpError(400, passwordError);
        sendHtml(res, 400, usersPage({
          user,
          users: db.listUsers(),
          error: passwordError,
        }));
        return;
      }
      db.updateUser(id, { passwordHash: hashPassword(body.password) });
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true });
        return;
      }
      redirect(res, "/admin/users?notice=password-changed");
      return;
    }

    if (req.method === "GET" && pathname === "/admin/api-keys") {
      sendHtml(res, 200, apiKeysPage({ user, keys: keysFor(user), notice }));
      return;
    }
    if (req.method === "POST" && pathname === "/admin/api-keys") {
      const name = String(body.name ?? "").trim();
      if (!name || name.length > 80) throw new HttpError(400, "Key name is required.");
      if (!API_KEY_ROLES.has(body.role)) throw new HttpError(400, "Role must be admin or read-only.");
      if (user.role !== "admin" && body.role !== "read-only") {
        throw new HttpError(403, "Operators can create read-only keys only.");
      }
      const generated = generateApiKey();
      const id = db.createApiKey({
        name,
        role: body.role,
        keyHash: generated.keyHash,
        prefix: generated.prefix,
        createdAt: new Date().toISOString(),
      });
      if (wantsJson(req)) {
        sendJson(res, 200, {
          ok: true,
          id,
          name,
          role: body.role,
          prefix: generated.prefix,
          token: generated.secret,
        });
        return;
      }
      sendHtml(res, 200, apiKeysPage({
        user,
        keys: keysFor(user),
        revealed: generated.secret,
        notice: "Copy this key now. It will not be shown again.",
      }));
      return;
    }
    const apiKeyRevoke = pathname.match(/^\/admin\/api-keys\/(\d+)\/revoke$/);
    if (req.method === "POST" && apiKeyRevoke) {
      const id = Number(apiKeyRevoke[1]);
      const key = db.getApiKey(id);
      if (!key || key.revoked_at || (user.role !== "admin" && key.role !== "read-only")) {
        throw new HttpError(404, "API key not found.");
      }
      db.revokeApiKey(id, new Date().toISOString());
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true });
        return;
      }
      redirect(res, "/admin/api-keys?notice=saved");
      return;
    }

    if (req.method === "GET" && pathname === "/admin/https") {
      sendHtml(res, 200, httpsPage({ user, tls: tlsView(), notice }));
      return;
    }
    if (req.method === "POST" && pathname === "/admin/https") {
      const intent = String(body.intent || "");
      try {
        if (intent === "clear") {
          clearTls(configDir);
        } else if (intent === "generate") {
          const made = createSelfSigned(body.hostname);
          saveTls(configDir, made.certificate, made.key);
        } else if (intent === "import") {
          saveTls(configDir, body.certificate, body.key);
        } else {
          throw new HttpError(400, "Choose import, generate, or remove.");
        }
      } catch (error) {
        const message = error instanceof HttpError ? error.message : (error.message || "Certificate PEM is not valid.");
        if (wantsJson(req)) throw new HttpError(error.status || 400, message);
        sendHtml(res, error.status || 400, httpsPage({ user, tls: tlsView(), error: message }));
        return;
      }
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true, restart: true });
        return;
      }
      redirect(res, "/admin/https?notice=saved");
      return;
    }

    if (req.method === "GET" && pathname === "/admin/credentials") {
      const values = loadSourceCredentials(configDir);
      const requested = String(url.searchParams.get("edit") || "");
      const editing = COLLECT_SOURCES.includes(requested) ? requested : "";
      sendHtml(res, 200, credentialsPage({
        user,
        values,
        presence: presenceFrom(values),
        notice,
        editing,
      }));
      return;
    }
    if (req.method === "POST" && pathname === "/admin/credentials") {
      const sourceName = typeof body.source === "string" ? body.source.trim() : "";
      if (sourceName === "halo") throw new HttpError(400, "Halo credentials are saved separately.");
      if (sourceName && !COLLECT_SOURCES.includes(sourceName)) throw new HttpError(400, "Unknown source.");
      const grouped = groupSourceFields(body);
      const incoming = sourceName ? { [sourceName]: grouped[sourceName] || {} } : grouped;
      try {
        validateSourceUrls(incoming);
      } catch (error) {
        if (wantsJson(req)) throw new HttpError(400, error.message);
        const values = loadSourceCredentials(configDir);
        const posted = sourceName ? incoming[sourceName] : null;
        if (posted) {
          for (const field of CREDENTIAL_FIELDS[sourceName] || []) {
            if (field.secret || posted[field.name] == null) continue;
            values[sourceName][field.name] = String(posted[field.name]);
          }
        }
        sendHtml(res, 400, credentialsPage({
          user,
          values,
          presence: presenceFrom(values),
          error: error.message,
          editing: error.source || sourceName,
        }));
        return;
      }
      const stored = saveSourceCredentials(configDir, incoming, sourceName ? { only: [sourceName] } : {});
      const incomplete = (sourceName ? [sourceName] : Object.keys(incoming))
        .map((source) => configurationError(source, stored[source]))
        .find((problem) => problem && (sourceName || problem !== "Credentials are not configured"));
      if (incomplete) {
        if (wantsJson(req)) throw new HttpError(400, incomplete);
        sendHtml(res, 400, credentialsPage({
          user,
          values: stored,
          presence: presenceFrom(stored),
          error: incomplete,
          editing: sourceName,
        }));
        return;
      }
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true, editing: body.intent === "edit" ? sourceName : "" });
        return;
      }
      const location = sourceName && body.intent === "edit"
        ? `/admin/credentials?edit=${encodeURIComponent(sourceName)}&notice=saved`
        : "/admin/credentials?notice=saved";
      redirect(res, location);
      return;
    }

    if (req.method === "GET" && pathname === "/admin/mappings") {
      sendHtml(res, 200, mappingsPage({
        user,
        tenants: db.listTenants(),
        mappings: db.listMappings(),
        unmapped: db.listUnmapped(),
        notice,
      }));
      return;
    }
    if (req.method === "POST" && pathname === "/admin/tenants") {
      const displayName = String(body.display_name ?? "").trim();
      if (!displayName || displayName.length > 120) throw new HttpError(400, "Customer name is required.");
      db.createTenant({ displayName, createdAt: new Date().toISOString() });
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true });
        return;
      }
      redirect(res, "/admin/mappings?notice=tenant-created");
      return;
    }
    const tenantDelete = pathname.match(/^\/admin\/tenants\/(\d+)\/delete$/);
    if (req.method === "POST" && tenantDelete) {
      db.deleteTenant(Number(tenantDelete[1]));
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true });
        return;
      }
      redirect(res, "/admin/mappings?notice=tenant-deleted");
      return;
    }
    if (req.method === "POST" && pathname === "/admin/mappings") {
      const tenantId = Number(body.tenant_id);
      const tenant = db.listTenants().find((item) => item.id === tenantId);
      if (!tenant) throw new HttpError(404, "Customer not found.");
      for (const source of MAPPING_SOURCES) {
        const clear = String(body[`${source}__clear`] ?? "") === "1";
        const externalId = String(body[`${source}__external_id`] ?? "").trim();
        const externalName = String(body[`${source}__external_name`] ?? "").trim();
        if (!clear && !externalId && !externalName) continue;
        db.upsertMapping({
          tenantId,
          source,
          externalId: clear ? "" : externalId,
          externalName: clear ? "" : externalName,
          haloContractId: source === "halo" ? String(body.halo__halo_contract_id ?? "").trim() : "",
          haloAssetId: source === "halo" ? String(body.halo__halo_asset_id ?? "").trim() : "",
        });
      }
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true });
        return;
      }
      redirect(res, "/admin/mappings?notice=saved");
      return;
    }
    if (req.method === "POST" && pathname === "/admin/unmapped/map") {
      const linked = linkUnmapped(db, body, { create: false });
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true, tenantId: linked.tenantId });
        return;
      }
      redirect(res, "/admin/mappings?notice=tenant-mapped");
      return;
    }
    if (req.method === "POST" && pathname === "/admin/unmapped/create") {
      const linked = linkUnmapped(db, body, { create: true });
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true, tenantId: linked.tenantId });
        return;
      }
      redirect(res, "/admin/mappings?notice=tenant-created");
      return;
    }

    if (req.method === "GET" && pathname === "/admin/halo") {
      sendHtml(res, 200, renderHalo(user, notice));
      return;
    }
    if (req.method === "POST" && pathname === "/admin/halo") {
      const enabled = String(body.enabled) === "1" ? "1" : "0";
      try {
        if (body.authUrl) assertHttpsUrl(body.authUrl);
        if (body.resourceUrl) assertHttpsUrl(body.resourceUrl);
      } catch (error) {
        throw new HttpError(400, error.message);
      }
      saveHaloConfig(configDir, body);
      db.setSetting("halo_importer_enabled", enabled);
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true, enabled: enabled === "1" });
        return;
      }
      redirect(res, "/admin/halo?notice=saved");
      return;
    }

    if (req.method === "GET" && pathname === "/admin/sync") {
      sendHtml(res, 200, syncPage({
        user,
        dashboard: buildDashboard(db),
        hour: db.getSetting("daily_hour"),
        minute: db.getSetting("daily_minute"),
        timeZone,
        notice,
      }));
      return;
    }
    if (req.method === "POST" && pathname === "/admin/sync") {
      const hour = Number(body.daily_hour);
      const minute = Number(body.daily_minute);
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new HttpError(400, "Hour must be 0-23.");
      if (!Number.isInteger(minute) || minute < 0 || minute > 59) throw new HttpError(400, "Minute must be 0-59.");
      db.setSetting("daily_hour", String(hour));
      db.setSetting("daily_minute", String(minute));
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true, hour, minute });
        return;
      }
      redirect(res, "/admin/sync?notice=saved");
      return;
    }

    if (req.method === "POST" && pathname === "/api/sync") {
      const result = await performSync("manual");
      if (wantsJson(req)) {
        sendJson(res, 200, result);
        return;
      }
      redirect(res, "/?notice=sync-complete");
      return;
    }
    if (req.method === "POST" && (pathname === "/api/halo/dry-run" || pathname === "/api/halo/push")) {
      const dryRun = pathname.endsWith("/dry-run");
      const enabled = db.getSetting("halo_importer_enabled") === "1";
      const haloConfig = loadHaloConfig(configDir);
      let result;
      try {
        result = await runHaloImport({
          db,
          haloConfig,
          enabled,
          dryRun,
          fetchImpl,
        });
      } catch (error) {
        throw new HttpError(502, redact(error.message || error, collectSecrets({ halo: haloConfig })));
      }
      if (!dryRun && !result.sent) {
        if (wantsJson(req)) {
          sendJson(res, 409, result);
          return;
        }
        sendHtml(res, 409, renderHalo(user, "", result.error || "Halo importer is disabled"));
        return;
      }
      if (wantsJson(req)) {
        sendJson(res, 200, result);
        return;
      }
      if (dryRun) {
        sendHtml(res, 200, renderHalo(user, "", "", result.payload));
        return;
      }
      redirect(res, "/admin/halo?notice=halo-sent");
      return;
    }

    if (wantsJson(req)) throw new HttpError(404, "Not found.");
    sendHtml(res, 404, messagePage({ title: "Not found", user, message: "That page does not exist.", statusText: "error" }));
  }

  function renderHalo(user, notice = "", error = "", payload = null) {
    const config = loadHaloConfig(configDir);
    return haloPage({
      user,
      config,
      presence: presenceFrom({ halo: config }).halo,
      enabled: db.getSetting("halo_importer_enabled") === "1",
      payload,
      error,
      notice,
    });
  }

  function keysFor(account) {
    const keys = db.listApiKeys();
    if (account.role === "admin") return keys;
    return keys.filter((key) => key.role === "read-only");
  }

  function tlsView() {
    const current = loadTls(configDir);
    return {
      active: tlsAtStart.enabled,
      saved: Boolean(current.enabled),
      error: current.error || "",
      subject: current.subject || "",
      validTo: current.validTo || "",
    };
  }

  const tlsAtStart = loadTls(configDir);
  function onRequest(req, res) {
    handle(req, res).catch((error) => {
      if (res.headersSent) return;
      const status = error.status || 500;
      const message = status === 500 ? "Something went wrong." : error.message;
      if (status === 500) console.error(error);
      const account = status === 500 ? null : loadUser(req);
      if (wantsJson(req) || (req.headers.accept || "").includes("application/json")) {
        sendJson(res, status, { error: message });
        return;
      }
      sendHtml(res, status, messagePage({
        title: status === 403 ? "Not allowed" : "Sightline",
        user: account,
        message,
        statusText: "error",
      }));
    });
  }
  const server = tlsAtStart.enabled
    ? https.createServer({ cert: tlsAtStart.certificate, key: tlsAtStart.key }, onRequest)
    : http.createServer(onRequest);

  function close() {
    clearInterval(interval);
    return new Promise((resolve, reject) => {
      server.close((error) => {
        try {
          db.close();
          if (runDir) {
            const pidFile = path.join(runDir, "sightline.pid");
            if (fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8").trim() === String(process.pid)) {
              fs.rmSync(pidFile, { force: true });
            }
          }
        } catch (closeError) {
          if (!error) error = closeError;
        }
        if (error) reject(error);
        else resolve();
      });
    });
  }

  return {
    server,
    db,
    tick,
    interval,
    scheduleIntervalMs,
    configDir,
    runDir,
    timeZone,
    secure: tlsAtStart.enabled,
    tlsError: tlsAtStart.error || "",
    close,
  };
}

function linkUnmapped(db, body, { create }) {
  const source = String(body.source ?? "").trim();
  const externalId = String(body.external_id ?? "").trim();
  if (!COLLECT_SOURCES.includes(source)) throw new HttpError(400, "Unknown source.");
  const row = db.getUnmapped(source, externalId);
  if (!row) throw new HttpError(404, "That source record is no longer unmapped.");
  let tenantId = Number(body.tenant_id);
  if (create) {
    const displayName = String(row.external_name || row.external_id).trim().slice(0, 120);
    if (!displayName) throw new HttpError(400, "Customer name is required.");
    tenantId = db.createTenant({ displayName, createdAt: new Date().toISOString() });
  } else {
    const tenant = db.listTenants().find((item) => item.id === tenantId);
    if (!tenant) throw new HttpError(400, "Choose a customer.");
  }
  db.upsertSourceLink({
    tenantId,
    source,
    externalId: row.external_id,
    externalName: row.external_name,
  });
  db.deleteUnmapped(source, externalId);
  return { tenantId };
}

function presenceFrom(values) {
  const presence = {};
  for (const [source, fields] of Object.entries(values)) {
    presence[source] = {};
    for (const [field, value] of Object.entries(fields)) {
      presence[source][field] = Boolean(value);
    }
  }
  return presence;
}

function assertCsrf(user, body, req) {
  if (user?.auth === "api-key") return;
  const sent = body?._csrf || req.headers["x-csrf-token"];
  if (!user || !sent || sent !== user.csrf_token) {
    throw new HttpError(403, "Missing or invalid CSRF token.");
  }
}

function writePid(app) {
  if (!app.runDir) return;
  fs.mkdirSync(app.runDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(app.runDir, "sightline.pid"), String(process.pid));
}

export async function startServer(options = {}) {
  assertNodeRuntime();
  const port = resolvePort(options.port);
  const host = resolveHost(options.host);
  const app = createApp({ ...options, port, host });
  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    app.server.once("error", onError);
    app.server.listen(port, host, () => {
      app.server.off("error", onError);
      resolve();
    });
  });
  writePid(app);
  const address = app.server.address();
  if (!options.quiet) {
    if (app.tlsError) console.error(`Sightline TLS was not enabled: ${app.tlsError}`);
    const scheme = app.secure ? "https" : "http";
    console.log(`Sightline listening on ${scheme}://${address.address}:${address.port}`);
  }
  return app;
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === thisFile) {
  startServer().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
