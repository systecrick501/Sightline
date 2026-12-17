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
  const rows = visible.map((tenant) => {
    const services = {};
    let deviceCount = 0;
    let licenseCount = 0;
    let lastSyncAt = "";
    const licenseLines = [];
    for (const source of COLLECT_SOURCES) {
      const mapping = mappings.find((item) => item.tenant_id === tenant.id && item.source === source);
      const snapshot = snapshots.find((item) => item.tenant_id === tenant.id && item.source === source);
      const failing = sourceIsFailing(statusBySource[source]);
      const cell = cellState({ mapping, snapshot, failing });
      services[source] = {
        ...cell,
        deviceCount: snapshot?.device_count ?? null,
        licenseCount: snapshot?.license_count ?? null,
      };
      if (snapshot?.collected_at && snapshot.collected_at > lastSyncAt) lastSyncAt = snapshot.collected_at;
      if (snapshot && !snapshot.detail?.error) {
        if (DEVICE_SOURCES.has(source) && snapshot.device_count != null) deviceCount += snapshot.device_count;
        if (LICENSE_SOURCES.has(source) && snapshot.license_count != null) {
          licenseCount += snapshot.license_count;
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
    }
    return {
      id: tenant.id,
      name: tenant.display_name,
      services,
      deviceCount,
      licenseCount,
      lastSyncAt,
      licenseLines,
    };
  });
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
      expiration: expirationOf(asset.renewal_date, asset.end_of_life_date),
      kind: asset.kind,
      source: asset.source,
    }))
    .filter((asset) => selected || expiresWithinSixMonths(asset.expiration, now));
  const totals = {
    deviceCount: rows.reduce((sum, row) => sum + row.deviceCount, 0),
    licenseCount: rows.reduce((sum, row) => sum + row.licenseCount, 0),
  };
  return {
    rows,
    sources,
    unmapped: selected ? [] : unmapped,
    empty: rows.length === 0,
    failingSources: sources.filter((source) => source.failing),
    assets,
    totals,
    tenantId: selected ? selected.id : null,
    tenantName: selected ? selected.display_name : "All tenants",
    tenants: tenants.map((tenant) => ({ id: tenant.id, name: tenant.display_name })),
  };
}
