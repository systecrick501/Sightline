function norm(value) {
  return String(value ?? "").trim().toLowerCase();
}

export function matchCustomers(customers, mappings) {
  const used = new Set();
  const matched = [];
  const unmatchedMappings = [];
  for (const mapping of mappings) {
    const id = norm(mapping.external_id);
    const name = norm(mapping.external_name);
    const found = customers.find((customer) => {
      if (used.has(customer)) return false;
      if (id && norm(customer.externalId) === id) return true;
      if (name && norm(customer.externalName) === name) return true;
      return false;
    });
    if (found) {
      used.add(found);
      matched.push({ mapping, customer: found });
    } else if (id || name) {
      unmatchedMappings.push(mapping);
    }
  }
  const unmapped = customers.filter((customer) => !used.has(customer));
  return { matched, unmatchedMappings, unmapped };
}
