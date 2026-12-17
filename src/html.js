import { MAPPING_SOURCES, SOURCE_LABELS } from "./constants.js";
import { CREDENTIAL_FIELDS } from "./sources/fields.js";
import { HALO_FIELDS } from "./halo/fields.js";

const NOTICES = {
  saved: "Saved.",
  "sync-complete": "Sync finished. Review the last success and last error for each source.",
  "user-created": "User created.",
  "user-deleted": "User deleted.",
  "tenant-created": "Customer added.",
  "tenant-deleted": "Customer removed.",
  "tenant-mapped": "Mapped that source record to the customer.",
  "password-changed": "Password updated.",
  "role-changed": "Role updated.",
  "halo-sent": "Halo importer sent the update.",
};

export function noticeText(code) {
  return NOTICES[code] || "";
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[char]));
}

function formatTime(iso, timeZone) {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Never";
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

let versionProvider = () => "";

export function usePageVersion(provider) {
  versionProvider = typeof provider === "function" ? provider : () => String(provider ?? "");
}

function roleLabel(role) {
  if (role === "admin") return "Admin";
  if (role === "operator") return "Operator";
  return "View only";
}

function roleOptions(selected) {
  return [["viewer", "View only"], ["operator", "Operator"], ["admin", "Admin"]]
    .map(([value, label]) => `<option value="${value}"${selected === value ? " selected" : ""}>${label}</option>`)
    .join("");
}

function layout({ title, user, body, notice, error }) {
  const version = versionProvider();
  const links = ["<a href=\"/\">Dashboard</a>"];
  const staff = user?.role === "admin" || user?.role === "operator";
  if (staff) links.push("<a href=\"/admin/users\">Users</a>");
  if (user?.role === "admin") links.push("<a href=\"/admin/credentials\">Credentials</a>");
  if (user?.role === "admin") links.push("<a href=\"/admin/https\">HTTPS</a>");
  if (staff) links.push("<a href=\"/admin/mappings\">Tenants</a>");
  if (user?.role === "admin") links.push("<a href=\"/admin/halo\">Halo importer</a>");
  if (staff) links.push("<a href=\"/admin/sync\">Sync</a>");
  if (user?.role === "admin" || user?.role === "operator") links.push("<a href=\"/admin/api-keys\">Agent keys</a>");
  const nav = user
    ? `<nav>
        ${links.join("")}
        <details class="user-menu">
          <summary>${escapeHtml(user.username)} <span class="role">${roleLabel(user.role)}</span></summary>
          <div class="menu">
            <a href="/account">Account</a>
            <form method="post" action="/logout">
              <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
              <button class="linkish" type="submit">Sign out</button>
            </form>
          </div>
        </details>
      </nav>`
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="sightline-version" content="${escapeHtml(version)}">
  <title>${escapeHtml(title)} · Sightline</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/styles.css">
  <script src="/refresh.js" defer></script>
</head>
<body>
  <header class="top">
    <div class="brand"><a href="/">Sightline</a></div>
    ${nav}
  </header>
  <main>
    ${error ? `<p class="banner" role="alert">${escapeHtml(error)}</p>` : ""}
    ${notice ? `<p class="notice">${escapeHtml(notice)}</p>` : ""}
    ${body}
  </main>
</body>
</html>`;
}

export function setupPage({ error } = {}) {
  return layout({
    title: "First-run setup",
    error,
    body: `<h1>Create the first admin</h1>
      <p class="lede">Sightline does not ship with a password. Choose the admin username and password for this computer. After this account exists, setup is closed.</p>
      <form method="post" action="/setup" class="panel">
        <label for="username">Username</label>
        <input id="username" name="username" autocomplete="username" required>
        <label for="password">Password</label>
        <input id="password" name="password" type="password" autocomplete="new-password" minlength="12" required>
        <div class="actions"><button type="submit">Create admin</button></div>
      </form>`,
  });
}

export function loginPage({ error } = {}) {
  return layout({
    title: "Sign in",
    error,
    body: `<h1>Sign in</h1>
      <form method="post" action="/login" class="panel">
        <label for="username">Username</label>
        <input id="username" name="username" autocomplete="username" required>
        <label for="password">Password</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required>
        <div class="actions"><button type="submit">Sign in</button></div>
      </form>`,
  });
}

export function forbiddenPage(user, message = "View-only users cannot change settings.") {
  const heading = user?.role === "operator" ? "Not allowed" : "Dashboard only";
  return layout({
    title: "Not allowed",
    user,
    error: message,
    body: `<h1>${escapeHtml(heading)}</h1><p><a href="/">Back to the dashboard</a></p>`,
  });
}

function sourceCards(sources, timeZone) {
  return `<section class="cards">${sources.map((source) => `<article class="card${source.failing ? " error" : ""}">
      <h2>${escapeHtml(source.label)}</h2>
      <p>Last success<br><time datetime="${escapeHtml(source.lastSuccessAt)}">${escapeHtml(formatTime(source.lastSuccessAt, timeZone))}</time></p>
      <p>Last error<br><time datetime="${escapeHtml(source.lastErrorAt)}">${escapeHtml(formatTime(source.lastErrorAt, timeZone))}</time></p>
      ${source.failing ? `<p role="alert">${escapeHtml(source.lastError)}</p>` : `<p class="muted">${source.lastError ? `Previous error: ${escapeHtml(source.lastError)}` : "No error recorded."}</p>`}
    </article>`).join("")}</section>`;
}

function countLabel(count, singular, plural) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function serviceMetric(cell) {
  if (!cell || cell.state === "unmapped") return "";
  if (cell.licenseCount != null) return countLabel(cell.licenseCount, "license", "licenses");
  if (cell.deviceCount != null) return countLabel(cell.deviceCount, "device", "devices");
  return "";
}

function serviceCell(cell, lines = []) {
  const metric = serviceMetric(cell);
  const names = lines.length ? licenseDetails(lines) : "";
  return `<td><span class="pill ${escapeHtml(cell.state)}">${escapeHtml(cell.label)}</span>${metric ? `<span class="count">${escapeHtml(metric)}</span>` : ""}${cell.detail ? `<span class="count">${escapeHtml(cell.detail)}</span>` : ""}${names}</td>`;
}

function shownOrUnknown(value) {
  return value ? escapeHtml(value) : `<span class="muted">Unknown</span>`;
}

function infrastructureSection(dashboard) {
  const rows = dashboard.assets.map((asset) => `<tr>
    <td>${escapeHtml(asset.tenantName)}</td>
    <td>${escapeHtml(asset.deviceName)}</td>
    <td>${shownOrUnknown(asset.osFirmware)}</td>
    <td>${shownOrUnknown(asset.manufacturer)}</td>
    <td>${shownOrUnknown(asset.model)}</td>
    <td>${shownOrUnknown(asset.expiration)}</td>
  </tr>`).join("");
  const limited = dashboard.tenantId == null;
  const table = dashboard.assets.length
    ? `<div class="panel scroll"><table>
        <thead><tr><th>Tenant</th><th>Device</th><th>OS or firmware</th><th>Manufacturer</th><th>Model</th><th>Expiration</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`
    : limited
      ? `<div class="panel empty-state"><h2>Nothing due within 6 months</h2><p>All tenants lists servers and firewalls that are already expired or expire within 6 months. A missing expiration stays off this list.</p></div>`
      : `<div class="panel empty-state"><h2>No servers or firewalls yet</h2><p>Sync NinjaOne and SonicWall to list them. A missing field is shown as Unknown.</p></div>`;
  return `<section id="infrastructure">
    <h2>Critical infrastructure</h2>
    <p class="lede">${limited
      ? "All tenants shows servers and firewalls that are expired or expire within 6 months. Choose one tenant to see its full list."
      : "This tenant's servers and firewalls, including dates that are further out."} A NinjaOne server OS includes the version, build number, and release ID when that sync saved them, plus manufacturer and model. A missing field stays Unknown. Microsoft 365, Huntress, and Avanan do not return servers or firewalls.</p>
    ${table}
  </section>`;
}

export function dashboardPage({ user, dashboard, timeZone, notice }) {
  const errors = dashboard.failingSources.map((source) => `${source.label}: ${source.lastError}`).join(" ");
  const options = [`<option value="all"${dashboard.tenantId == null ? " selected" : ""}>All tenants</option>`]
    .concat(dashboard.tenants.map((tenant) => `<option value="${tenant.id}"${dashboard.tenantId === tenant.id ? " selected" : ""}>${escapeHtml(tenant.name)}</option>`))
    .join("");
  const selector = `<form class="tenant-select" method="get" action="/">
      <div>
        <label for="tenant">Tenant</label>
        <select id="tenant" name="tenant">${options}</select>
      </div>
      <button type="submit">Show</button>
    </form>`;
  const table = dashboard.empty
    ? `<div class="panel empty-state"><h2>No customers yet</h2><p>An admin can add a tenant and map it to Microsoft 365, NinjaOne, Huntress, Avanan, SonicWall, and HaloPSA.</p></div>`
    : `<div id="customers" class="panel scroll"><table>
        <thead><tr><th>Customer</th>${dashboard.sources.map((source) => `<th>${escapeHtml(source.label)}</th>`).join("")}<th>Last sync</th></tr></thead>
        <tbody>
          ${dashboard.rows.map((row) => `<tr>
            <th scope="row">${escapeHtml(row.name)}</th>
            ${dashboard.sources.map((source) => serviceCell(row.services[source.source], (row.licenseLines || []).filter((line) => line.source === source.source))).join("")}
            <td><time datetime="${escapeHtml(row.lastSyncAt)}">${escapeHtml(formatTime(row.lastSyncAt, timeZone))}</time></td>
          </tr>`).join("")}
        </tbody>
      </table></div>`;
  const unmapped = dashboard.unmapped.length
    ? `<p class="muted">${dashboard.unmapped.length} source record${dashboard.unmapped.length === 1 ? " is" : "s are"} not mapped to a customer.</p>`
    : "";
  const sync = user.role === "admin" || user.role === "operator"
    ? `<form method="post" action="/api/sync"><input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}"><button type="submit">Sync now</button></form>`
    : "";
  const lede = dashboard.tenantId == null
    ? "One combined row for every customer. Each product shows the synced device or license total across tenants. Choose a tenant to open that customer."
    : `Services and infrastructure for ${escapeHtml(dashboard.tenantName)}. Each product shows this tenant's synced device or license total.`;
  return layout({
    title: "Dashboard",
    user,
    notice,
    error: errors,
    body: `<h1>${dashboard.tenantId == null ? "Customers" : escapeHtml(dashboard.tenantName)}</h1>
      <p class="lede">${lede}</p>
      ${selector}
      ${sync}
      ${sourceCards(dashboard.sources, timeZone)}
      ${unmapped}
      ${table}
      ${infrastructureSection(dashboard)}`,
  });
}

function licenseDetails(lines) {
  const items = lines.map((line) => {
    const extra = line.enabled != null ? ` (${line.count} consumed / ${line.enabled} enabled)` : ` (${line.count})`;
    return `<li>${escapeHtml(line.label)}: ${escapeHtml(line.name)}${escapeHtml(extra)}</li>`;
  }).join("");
  return `<details><summary>License names</summary><ul>${items}</ul></details>`;
}

export function usersPage({ user, users, error, notice }) {
  const manage = user.role === "admin";
  const rows = users.map((account) => {
    const roleCell = manage
      ? `<form method="post" action="/admin/users/${account.id}/role">
          <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
          <select class="compact" name="role">${roleOptions(account.role)}</select>
          <button type="submit">Save role</button>
        </form>`
      : escapeHtml(roleLabel(account.role));
    const passwordCell = manage
      ? `<td><form method="post" action="/admin/users/${account.id}/password">
          <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
          <input class="compact" type="password" name="password" minlength="12" required autocomplete="new-password" placeholder="New password">
          <button type="submit">Set password</button>
        </form></td>`
      : "";
    const actionCell = manage
      ? `<td>${account.id === user.user_id ? "Signed in" : `<form method="post" action="/admin/users/${account.id}/delete"><input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}"><button class="secondary" type="submit">Delete</button></form>`}</td>`
      : "";
    return `<tr>
      <td>${escapeHtml(account.username)}</td>
      <td>${roleCell}</td>
      ${passwordCell}
      ${actionCell}
    </tr>`;
  }).join("");
  const create = manage
    ? `<form method="post" action="/admin/users" class="panel">
        <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
        <div class="grid">
          <div><label for="username">Username</label><input id="username" name="username" required></div>
          <div><label for="password">Password</label><input id="password" name="password" type="password" minlength="12" required></div>
          <div><label for="role">Role</label><select id="role" name="role">${roleOptions("viewer")}</select></div>
        </div>
        <div class="actions"><button type="submit">Create user</button></div>
      </form>`
    : "";
  const lede = manage
    ? "Admins manage users, credentials, tenant mappings, and the Halo importer. Change a user's role here, including Operator. A new password replaces the saved one. Stored passwords are never shown."
    : "Every account is listed here. This page does not create users or change roles or passwords. Change your own password from Account.";
  const head = manage
    ? "<th>Username</th><th>Role</th><th>Password</th><th></th>"
    : "<th>Username</th><th>Role</th>";
  return layout({
    title: "Users",
    user,
    error,
    notice,
    body: `<h1>Users</h1>
      <p class="lede">${lede}</p>
      ${create}
      <div class="panel scroll"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`,
  });
}

export function credentialsPage({ user, presence, values, error, notice, editing }) {
  const blocks = Object.entries(CREDENTIAL_FIELDS).map(([source, fields]) => {
    const label = SOURCE_LABELS[source];
    const inputs = fields.map((field) => {
      const saved = presence?.[source]?.[field.name];
      const shown = field.secret ? "" : (values?.[source]?.[field.name] ?? "");
      const mustFill = field.required && !(field.secret && saved);
      return `<label for="${source}-${field.name}">${escapeHtml(field.label)}${saved && field.secret ? " (saved)" : ""}</label>
        <input id="${source}-${field.name}" name="${source}__${field.name}" type="${field.secret ? "password" : "text"}" value="${escapeHtml(shown)}" autocomplete="off" ${field.secret ? 'placeholder="Leave blank to keep the saved value"' : ""} ${mustFill ? "required" : ""}>
        ${field.secret && saved ? `<label class="check"><input type="checkbox" name="${source}__clear_${field.name}" value="1"> Clear saved secret</label>` : ""}`;
    }).join("");
    const open = editing === source ? " editing" : "";
    return `<form method="post" action="/admin/credentials" class="panel${open}" id="credentials-${escapeHtml(source)}">
      <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
      <input type="hidden" name="source" value="${escapeHtml(source)}">
      <fieldset><legend>${escapeHtml(label)}</legend>${inputs}</fieldset>
      <div class="actions">
        <button type="submit" name="intent" value="save">Save ${escapeHtml(label)}</button>
        <button type="submit" name="intent" value="edit">Edit ${escapeHtml(label)}</button>
      </div>
    </form>`;
  }).join("");
  return layout({
    title: "Credentials",
    user,
    error,
    notice,
    body: `<h1>Source credentials</h1>
      <p class="lede">Secrets stay in <code>config/credentials.json</code> on this computer and are not written into the database or the dashboard HTML. Save or edit writes that same file, which sync reads. A blank optional URL keeps that vendor's default. Required fields must be filled or the save names what is missing. Halo credentials are stored in a separate file.</p>
      ${blocks}`,
  });
}

export function mappingsPage({ user, tenants, mappings, unmapped, error, notice }) {
  const cards = tenants.map((tenant) => {
    const fields = MAPPING_SOURCES.map((source) => {
      const mapping = mappings.find((item) => item.tenant_id === tenant.id && item.source === source);
      const linked = mapping && (String(mapping.external_id || "").trim() || String(mapping.external_name || "").trim());
      const halo = source === "halo"
        ? `<label>Halo agreement id<input name="halo__halo_contract_id" value="${escapeHtml(mapping?.halo_contract_id || "")}"></label>
           <label>Halo configuration id<input name="halo__halo_asset_id" value="${escapeHtml(mapping?.halo_asset_id || "")}"></label>`
        : "";
      const clear = linked
        ? `<label class="check"><input type="checkbox" name="${source}__clear" value="1"> Clear saved mapping</label>`
        : "";
      return `<fieldset><legend>${escapeHtml(SOURCE_LABELS[source])}</legend>
        <label>External id<input name="${source}__external_id" value="${escapeHtml(mapping?.external_id || "")}"></label>
        <label>External name<input name="${source}__external_name" value="${escapeHtml(mapping?.external_name || "")}"></label>
        ${halo}
        ${clear}
      </fieldset>`;
    }).join("");
    return `<section class="panel">
      <h2>${escapeHtml(tenant.display_name)}</h2>
      <form method="post" action="/admin/mappings">
        <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
        <input type="hidden" name="tenant_id" value="${tenant.id}">
        <div class="grid">${fields}</div>
        <div class="actions"><button type="submit">Save mappings</button></div>
      </form>
      <form method="post" action="/admin/tenants/${tenant.id}/delete">
        <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
        <button class="secondary" type="submit">Delete customer</button>
      </form>
    </section>`;
  }).join("");
  const tenantOptions = tenants.map((tenant) => `<option value="${tenant.id}">${escapeHtml(tenant.display_name)}</option>`).join("");
  const leftovers = unmapped.length
    ? `<div class="panel"><h2>Pulled from sources</h2>
        <p>These organizations or sites came back from a sync and are not linked to a customer. Mapping one stores its external id and name. It does not create a Halo client.</p>
        <ul class="pulled">${unmapped.map((item) => `<li>
          <strong>${escapeHtml(SOURCE_LABELS[item.source] || item.source)}</strong>:
          ${escapeHtml(item.external_name || item.external_id)} (${escapeHtml(item.external_id)})
          <form method="post" action="/admin/unmapped/map">
            <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
            <input type="hidden" name="source" value="${escapeHtml(item.source)}">
            <input type="hidden" name="external_id" value="${escapeHtml(item.external_id)}">
            <label>Existing customer<select name="tenant_id" ${tenantOptions ? "" : "disabled"}>${tenantOptions || `<option value="">No customers yet</option>`}</select></label>
            <button type="submit">Map to customer</button>
          </form>
          <form method="post" action="/admin/unmapped/create">
            <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
            <input type="hidden" name="source" value="${escapeHtml(item.source)}">
            <input type="hidden" name="external_id" value="${escapeHtml(item.external_id)}">
            <button type="submit">Create customer</button>
          </form>
        </li>`).join("")}</ul></div>`
    : "";
  const empty = tenants.length ? "" : `<div class="panel empty-state"><h2>No customers yet</h2><p>Add the first customer, then map each source name or id.</p></div>`;
  return layout({
    title: "Tenants",
    user,
    error,
    notice,
    body: `<h1>Tenant mapping</h1>
      <p class="lede">One customer is one tenant. Link the name or id used by each system. Microsoft 365 needs the Entra tenant id in External id. A blank field does not erase a saved id or name, and a failed sync does not either.</p>
      <form method="post" action="/admin/tenants" class="panel">
        <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
        <label for="display_name">Customer name</label>
        <input id="display_name" name="display_name" required>
        <div class="actions"><button type="submit">Add customer</button></div>
      </form>
      ${empty}
      ${cards}
      ${leftovers}`,
  });
}

export function haloPage({ user, config, presence, enabled, payload, error, notice }) {
  const fields = HALO_FIELDS.map((field) => {
    const saved = presence?.[field.name];
    const shown = field.secret ? "" : (config?.[field.name] ?? "");
    return `<label for="halo-${field.name}">${escapeHtml(field.label)}${saved && field.secret ? " (saved)" : ""}</label>
      <input id="halo-${field.name}" name="${field.name}" type="${field.secret ? "password" : "text"}" value="${escapeHtml(shown)}" autocomplete="off" ${field.secret ? 'placeholder="Leave blank to keep the saved value"' : ""}>
      ${field.secret && saved ? `<label class="check"><input type="checkbox" name="clear_${field.name}" value="1"> Clear saved secret</label>` : ""}`;
  }).join("");
  const preview = payload
    ? `<h2>Dry run</h2><p>Nothing was sent.</p><pre class="payload">${escapeHtml(JSON.stringify(payload, null, 2))}</pre>`
    : "";
  return layout({
    title: "Halo importer",
    user,
    error,
    notice,
    body: `<h1>Halo importer</h1>
      <p class="lede">This is the only write path. It stays off until an admin enables it. A dry run shows the payload and does not call Halo.</p>
      <p><strong>${enabled ? "Importer is on" : "Importer is off"}</strong></p>
      <form method="post" action="/admin/halo" class="panel">
        <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
        <input type="hidden" name="enabled" value="0">
        <label class="check"><input type="checkbox" name="enabled" value="1" ${enabled ? "checked" : ""}> Enable Halo importer</label>
        ${fields}
        <div class="actions"><button type="submit">Save Halo settings</button></div>
      </form>
      <div class="actions">
        <form method="post" action="/api/halo/dry-run"><input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}"><button class="secondary" type="submit">Dry run</button></form>
        <form method="post" action="/api/halo/push"><input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}"><button type="submit">Push to Halo</button></form>
      </div>
      ${preview}`,
  });
}

export function syncPage({ user, dashboard, hour, minute, timeZone, error, notice }) {
  const rows = dashboard.sources.map((source) => `<tr>
    <th scope="row">${escapeHtml(source.label)}</th>
    <td><time datetime="${escapeHtml(source.lastSuccessAt)}">${escapeHtml(formatTime(source.lastSuccessAt, timeZone))}</time></td>
    <td><time datetime="${escapeHtml(source.lastErrorAt)}">${escapeHtml(formatTime(source.lastErrorAt, timeZone))}</time></td>
    <td>${escapeHtml(source.lastError || "")}</td>
    <td>${escapeHtml(source.lastTrigger || "")}</td>
  </tr>`).join("");
  return layout({
    title: "Sync",
    user,
    error,
    notice,
    body: `<h1>Sync</h1>
      <p class="lede">The app checks once a minute and runs one sync each local day after the time below. Sync now runs immediately and does not cancel the next scheduled run.</p>
      ${user.role === "admin"
        ? `<form method="post" action="/admin/sync" class="panel">
        <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
        <div class="grid">
          <div><label for="daily_hour">Hour (0-23)</label><input id="daily_hour" name="daily_hour" inputmode="numeric" value="${escapeHtml(hour)}"></div>
          <div><label for="daily_minute">Minute (0-59)</label><input id="daily_minute" name="daily_minute" inputmode="numeric" value="${escapeHtml(minute)}"></div>
        </div>
        <div class="actions"><button type="submit">Save schedule</button></div>
      </form>`
        : `<p>Daily sync runs at ${escapeHtml(String(hour).padStart(2, "0"))}:${escapeHtml(String(minute).padStart(2, "0"))}. An admin sets that time.</p>`}
      <form method="post" action="/api/sync"><input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}"><button type="submit">Sync now</button></form>
      <div class="panel scroll"><table>
        <thead><tr><th>Source</th><th>Last success</th><th>Last error</th><th>Error</th><th>Last trigger</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`,
  });
}

export function accountPage({ user, error, notice }) {
  return layout({
    title: "Account",
    user,
    error,
    notice,
    body: `<h1>Account</h1>
      <p class="lede">${escapeHtml(user.username)} · ${roleLabel(user.role)}. Set a new password of at least 12 characters. The saved password is never shown.</p>
      <form method="post" action="/account/password" class="panel">
        <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
        <label for="password">New password</label>
        <input id="password" name="password" type="password" minlength="12" required autocomplete="new-password">
        <div class="actions"><button type="submit">Change password</button></div>
      </form>`,
  });
}

export function apiKeysPage({ user, keys, revealed, error, notice }) {
  const admin = user.role === "admin";
  const rows = keys.length
    ? keys.map((key) => `<tr>
        <td>${escapeHtml(key.name)}</td>
        <td>${key.role === "admin" ? "Admin" : "Read-only"}</td>
        <td><code>${escapeHtml(key.prefix)}…</code></td>
        <td>${escapeHtml(key.created_at)}</td>
        <td><form method="post" action="/admin/api-keys/${key.id}/revoke">
          <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
          <button class="secondary" type="submit">Revoke</button>
        </form></td>
      </tr>`).join("")
    : `<tr><td colspan="5">No agent keys yet.</td></tr>`;
  const secret = revealed
    ? `<div class="panel"><h2>Copy this key now</h2><p>It will not be shown again. Sightline stores only a hash.</p><p><code>${escapeHtml(revealed)}</code></p><p class="muted">Send it as <code>Authorization: Bearer</code> followed by the key.</p></div>`
    : "";
  const roleField = admin
    ? `<div><label for="role">Role</label><select id="role" name="role"><option value="read-only">Read-only</option><option value="admin">Admin</option></select></div>`
    : `<input type="hidden" name="role" value="read-only"><p>This key is read-only. Operators cannot create admin keys.</p>`;
  const lede = admin
    ? "An admin creates a key for an AI agent. Read-only keys can read the dashboard, tenants, and infrastructure. Admin keys can make the same Sightline changes an admin can, including the Halo importer. The secret is shown once."
    : "An operator can create and revoke read-only keys. Admin keys are not listed and cannot be revoked here. The secret is shown once. Read-only keys can read the dashboard, tenants, and infrastructure, and cannot change Sightline.";
  return layout({
    title: "Agent keys",
    user,
    error,
    notice,
    body: `<h1>Agent keys</h1>
      <p class="lede">${lede}</p>
      ${secret}
      <form method="post" action="/admin/api-keys" class="panel">
        <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
        <div class="grid">
          <div><label for="name">Name</label><input id="name" name="name" required maxlength="80"></div>
          ${roleField}
        </div>
        <div class="actions"><button type="submit">Create key</button></div>
      </form>
      <div class="panel scroll"><table>
        <thead><tr><th>Name</th><th>Role</th><th>Prefix</th><th>Created</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`,
  });
}

export function httpsPage({ user, tls, error, notice }) {
  const status = tls.active
    ? "This process is serving HTTPS on port 3847."
    : tls.saved
      ? "A certificate is saved. Restart Sightline to serve HTTPS on port 3847. Until you restart, this process stays on HTTP."
      : "This process is serving HTTP on port 3847. After a certificate is saved, restart Sightline and that same port serves HTTPS.";
  const saved = tls.saved
    ? `<p>Subject: ${escapeHtml(tls.subject)}. Expires ${escapeHtml(tls.validTo)}. The private key stays in the config directory and is not shown.</p>`
    : "";
  const storedError = tls.error && !error ? `<p class="banner" role="alert">${escapeHtml(tls.error)}</p>` : "";
  const remove = tls.saved
    ? `<form method="post" action="/admin/https">
        <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
        <input type="hidden" name="intent" value="clear">
        <button class="secondary" type="submit">Remove certificate</button>
      </form>`
    : "";
  return layout({
    title: "HTTPS",
    user,
    error,
    notice,
    body: `<h1>HTTPS</h1>
      <p class="lede">${status} There is no second port, and port 8080 is not used. With Docker, run <code>docker compose restart</code> after saving. Without Docker, restart the Node process.</p>
      ${storedError}
      ${saved}
      ${remove}
      <form method="post" action="/admin/https" class="panel">
        <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
        <input type="hidden" name="intent" value="import">
        <h2>Import a certificate</h2>
        <p>Paste the PEM certificate and its unencrypted PEM private key. A pair that does not match is rejected. The private key is not shown again.</p>
        <label for="certificate">Certificate PEM</label>
        <textarea id="certificate" name="certificate" rows="8" required spellcheck="false"></textarea>
        <label for="key">Private key PEM</label>
        <textarea id="key" name="key" rows="8" required spellcheck="false" autocomplete="off"></textarea>
        <div class="actions"><button type="submit">Save certificate</button></div>
      </form>
      <form method="post" action="/admin/https" class="panel">
        <input type="hidden" name="_csrf" value="${escapeHtml(user.csrf_token)}">
        <input type="hidden" name="intent" value="generate">
        <h2>Self-signed certificate</h2>
        <p>Use this for a LAN hostname when you do not have a certificate from a CA. This certificate is self-signed. The browser warns until the certificate is trusted.</p>
        <label for="hostname">Hostname</label>
        <input id="hostname" name="hostname" required maxlength="253" placeholder="server.local or 192.168.1.20" autocomplete="off">
        <div class="actions"><button type="submit">Generate self-signed certificate</button></div>
      </form>`,
  });
}

export function messagePage({ title, user, message, statusText }) {
  return layout({
    title,
    user,
    error: statusText === "error" ? message : "",
    notice: statusText === "ok" ? message : "",
    body: `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`,
  });
}
