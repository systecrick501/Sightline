import { DEVICE_SOURCES, LICENSE_SOURCES, MAPPING_SOURCES, SOURCE_LABELS } from "../constants.js";
import { DEFAULT_DEVICE_FIELD, DEFAULT_LICENSE_FIELD } from "./fields.js";
import { HaloClient } from "./client.js";

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function positiveId(value) {
  const text = String(value ?? "").trim();
  if (!/^[1-9]\d*$/.test(text)) return null;
  return Number(text);
}

export function buildHaloPayload({ tenants, mappings, snapshots, fieldNames, now }) {
  const deviceField = fieldNames?.deviceCountField || DEFAULT_DEVICE_FIELD;
  const licenseField = fieldNames?.licenseCountField || DEFAULT_LICENSE_FIELD;
  const generatedAt = now.toISOString();
  const items = tenants.map((tenant) => {
    const tenantMappings = mappings.filter((mapping) => mapping.tenant_id === tenant.id);
    const halo = tenantMappings.find((mapping) => mapping.source === "halo");
    const bySource = {};
    let deviceCount = 0;
    let licenseCount = 0;
    for (const source of MAPPING_SOURCES) {
      if (source === "halo") continue;
      const snapshot = snapshots.find((row) => row.tenant_id === tenant.id && row.source === source);
      const enabled = snapshot ? snapshot.enabled === 1 : null;
      bySource[source] = {
        label: SOURCE_LABELS[source],
        enabled,
        deviceCount: snapshot?.device_count ?? null,
        licenseCount: snapshot?.license_count ?? null,
      };
      if (DEVICE_SOURCES.has(source)) deviceCount += numberOrZero(snapshot?.device_count);
      if (LICENSE_SOURCES.has(source)) licenseCount += numberOrZero(snapshot?.license_count);
    }
    const customfields = [
      { name: deviceField, value: String(deviceCount) },
      { name: licenseField, value: String(licenseCount) },
    ];
    const requests = [];
    const warnings = [];
    const contractId = positiveId(halo?.halo_contract_id);
    const assetId = positiveId(halo?.halo_asset_id);
    if (String(halo?.halo_contract_id ?? "").trim() && !contractId) {
      warnings.push("Halo agreement id must be an existing numeric id");
    }
    if (String(halo?.halo_asset_id ?? "").trim() && !assetId) {
      warnings.push("Halo configuration id must be an existing numeric id");
    }
    if (contractId) {
      requests.push({
        method: "POST",
        path: "/ClientContract",
        body: [{ id: contractId, customfields }],
      });
    }
    if (assetId) {
      requests.push({
        method: "POST",
        path: "/Asset",
        body: [{ id: assetId, customfields }],
      });
    }
    const skipped = requests.length === 0;
    return {
      tenantId: tenant.id,
      tenantName: tenant.display_name,
      haloClientId: halo?.external_id || "",
      haloClientName: halo?.external_name || "",
      deviceCount,
      licenseCount,
      services: bySource,
      skipped,
      skipReason: skipped
        ? warnings.join("; ") || "No Halo agreement or configuration id is mapped"
        : warnings.join("; "),
      requests,
    };
  });
  return {
    generatedAt,
    dryRun: true,
    deviceCountField: deviceField,
    licenseCountField: licenseField,
    tenants: items,
    requests: items.flatMap((item) => item.requests.map((request) => ({
      tenantId: item.tenantId,
      tenantName: item.tenantName,
      ...request,
    }))),
  };
}

export async function runHaloImport({
  db,
  haloConfig,
  enabled,
  dryRun,
  fetchImpl,
  now = new Date(),
}) {
  const payload = buildHaloPayload({
    tenants: db.listTenants(),
    mappings: db.listMappings(),
    snapshots: db.listSnapshots(),
    fieldNames: haloConfig,
    now,
  });
  if (dryRun) {
    return { sent: false, dryRun: true, enabled: Boolean(enabled), payload };
  }
  if (!enabled) {
    return {
      sent: false,
      dryRun: false,
      enabled: false,
      error: "Halo importer is disabled",
      payload,
    };
  }
  const client = new HaloClient({ config: haloConfig, fetchImpl });
  const response = await client.push(payload.requests);
  return { sent: true, dryRun: false, enabled: true, payload, response };
}
