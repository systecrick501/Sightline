import { expirationOf, expiresWithinSixMonths } from "./assets.js";
import { COLLECT_SOURCES, DEVICE_SOURCES, LICENSE_SOURCES, SOURCE_LABELS } from "./constants.js";

export function sourceIsFailing(status) {
  if (!status?.last_error_at) return false;
  if (!status.last_success_at) return true;
  return status.last_error_at > status.last_success_at;
}

export function cellState({ mapping, snapshot, failing }) {
  const linked = mapping && (String(mapping.external_id || "").trim() || String(mapping.external_name || "").trim());
  if (!linked) return { state: "unmapped", label: "Not mapped" };
  if (!snapshot) {
    return failing ? { state: "error", label: "Mapped" } : { state: "mapped", label: "Mapped" };
  }
  if (snapshot.detail?.error) {
    return { state: "error", label: "Error", detail: snapshot.detail.error };
  }
  const on = snapshot.enabled === 1;
  if (failing) return { state: "stale", label: "Stale", on };
  return on ? { state: "on", label: "On" } : { state: "off", label: "Off" };
}

export function buildDashboard(db, tenantId = null, now = new Date()) {
  const tenants = db.listTenants();
  const selected = tenantId == null ? null : tenants.find((tenant) => tenant.id === Number(tenantId)) || null;
  const visible = selected ? [selected] : tenants;
  const mappings = db.listMappings();
  const snapshots = db.listSnapshots();
  const statusRows = db.listSyncStatus();
  const unmapped = db.listUnmapped();
  const statusBySource = Object.fromEntries(statusRows.map((row) => [row.source, row]));
  const tenantRows = visible.map((tenant) => {
    const services = {};
    let lastSyncAt = "";
    const licenseLines = [];
    for (const source of COLLECT_SOURCES) {
      const mapping = mappings.find((item) => item.tenant_id === tenant.id && item.source === source);
      const snapshot = snapshots.find((item) => item.tenant_id === tenant.id && item.source === source);
      const failing = sourceIsFailing(statusBySource[source]);
      const cell = cellState({ mapping, snapshot, failing });
      services[source] = { ...cell, ...storedCount(source, snapshot) };
      if (snapshot?.collected_at && snapshot.collected_at > lastSyncAt) lastSyncAt = snapshot.collected_at;
      if (snapshot && !snapshot.detail?.error && LICENSE_SOURCES.has(source)) {
        for (const license of snapshot.detail?.licenses || []) {
          licenseLines.push({
            source,
            label: SOURCE_LABELS[source],
            name: license.name,
            count: license.count,
            enabled: license.enabled,
          });
        }
      }
    }
    return {
      id: tenant.id,
      name: tenant.display_name,
      services,
      lastSyncAt,
      licenseLines,
    };
  });
  const rows = selected || tenantRows.length === 0 ? tenantRows : [combineTenantRows(tenantRows)];
  const sources = COLLECT_SOURCES.map((source) => {
    const status = statusBySource[source] || {};
    return {
      source,
      label: SOURCE_LABELS[source],
      failing: sourceIsFailing(status),
      lastSuccessAt: status.last_success_at || "",
      lastErrorAt: status.last_error_at || "",
      lastError: status.last_error || "",
      lastRunAt: status.last_run_at || "",
      lastTrigger: status.last_trigger || "",
    };
  });
  const assets = db.listAssets()
    .filter((asset) => !selected || asset.tenant_id === selected.id)
    .map((asset) => ({
      tenantId: asset.tenant_id,
      tenantName: asset.tenant_name || asset.customer_name || "Unmapped",
      deviceName: asset.name,
      osFirmware: asset.os_firmware || null,
      manufacturer: asset.manufacturer || null,
      model: asset.model || null,
      expiration: expirationOf(asset.renewal_date, asset.end_of_life_date),
      kind: asset.kind,
      source: asset.source,
    }))
    .filter((asset) => selected || expiresWithinSixMonths(asset.expiration, now));
  return {
    rows,
    sources,
    unmapped: selected ? [] : unmapped,
    empty: rows.length === 0,
    failingSources: sources.filter((source) => source.failing),
    assets,
    tenantId: selected ? selected.id : null,
    tenantName: selected ? selected.display_name : "All tenants",
    tenants: tenants.map((tenant) => ({ id: tenant.id, name: tenant.display_name })),
  };
}

const SERVICE_RANK = { error: 0, stale: 1, off: 2, mapped: 3, on: 4 };

function combineTenantRows(tenantRows) {
  const services = {};
  let lastSyncAt = "";
  for (const source of COLLECT_SOURCES) {
    const cells = tenantRows.map((row) => row.services[source]);
    services[source] = { ...rollupService(cells), ...summedCount(source, cells) };
  }
  for (const row of tenantRows) {
    if (row.lastSyncAt > lastSyncAt) lastSyncAt = row.lastSyncAt;
  }
  return {
    id: null,
    name: "All Tenants",
    services,
    lastSyncAt,
    licenseLines: [],
  };
}

function storedCount(source, snapshot) {
  if (!snapshot || snapshot.detail?.error) return {};
  if (DEVICE_SOURCES.has(source) && snapshot.device_count != null) return { deviceCount: snapshot.device_count };
  if (LICENSE_SOURCES.has(source) && snapshot.license_count != null) return { licenseCount: snapshot.license_count };
  return {};
}

function summedCount(source, cells) {
  const key = DEVICE_SOURCES.has(source) ? "deviceCount" : LICENSE_SOURCES.has(source) ? "licenseCount" : "";
  if (!key) return {};
  const counts = cells.map((cell) => cell?.[key]).filter((count) => count != null);
  if (!counts.length) return {};
  return { [key]: counts.reduce((sum, count) => sum + count, 0) };
}

function rollupService(cells) {
  const linked = cells.filter((cell) => cell && cell.state !== "unmapped");
  if (!linked.length) return { state: "unmapped", label: "Not mapped" };
  const worst = linked.reduce((current, cell) => (
    (SERVICE_RANK[cell.state] ?? 3) < (SERVICE_RANK[current.state] ?? 3) ? cell : current
  ));
  const state = { state: worst.state, label: worst.label };
  if (worst.detail) state.detail = worst.detail;
  if (worst.on != null) state.on = worst.on;
  return state;
}
