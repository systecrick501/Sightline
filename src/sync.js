import { COLLECT_SOURCES } from "./constants.js";
import { isConfigured } from "./config-store.js";
import { matchCustomers } from "./match.js";
import { collectSecrets, redact } from "./redact.js";
import { SOURCE_CLIENTS } from "./sources/index.js";

export async function runSync({
  db,
  credentials,
  trigger,
  fetchImpl = globalThis.fetch,
  collectors,
  now = new Date(),
  lock = globalLock,
}) {
  if (lock.current) {
    return { trigger, skipped: true, reason: "A sync is already running", results: [] };
  }
  lock.current = true;
  const secrets = collectSecrets(credentials);
  try {
    const results = [];
    for (const source of COLLECT_SOURCES) {
      const at = now.toISOString();
      try {
        const sourceCredentials = credentials?.[source] ?? {};
        if (!isConfigured(source, sourceCredentials)) {
          throw new Error("Credentials are not configured");
        }
        if (credentials?.halo) {
          throw new Error("Halo credentials must not be passed to a source sync");
        }
        const mappings = db.listMappings(source);
        let collection;
        if (collectors?.[source]) {
          collection = await collectors[source]({ credentials: sourceCredentials, mappings });
        } else {
          const Client = SOURCE_CLIENTS[source];
          const client = new Client({
            credentials: sourceCredentials,
            mappings,
            fetchImpl,
          });
          collection = await client.collect();
        }
        const customers = collection?.customers ?? [];
        const failed = customers.filter((customer) => customer.error);
        const ok = customers.filter((customer) => !customer.error);
        if (customers.length > 0 && ok.length === 0) {
          throw new Error(failed.map((customer) => customer.error).join("; "));
        }
        const { matched, unmatchedMappings, unmapped } = matchCustomers(customers, mappings);
        db.applyCollection(source, {
          matched,
          unmatchedMappings,
          unmapped,
          collectedAt: at,
        });
        db.recordSourceSuccess(source, { trigger, at });
        results.push({ source, ok: true, customers: customers.length });
      } catch (error) {
        const message = redact(error.message || error, secrets);
        db.recordSourceError(source, { trigger, at, message });
        results.push({ source, ok: false, error: message });
      }
    }
    if (trigger === "schedule") db.setSetting("last_scheduled_at", now.toISOString());
    return { trigger, skipped: false, results };
  } finally {
    lock.current = false;
  }
}

const globalLock = { current: false };
