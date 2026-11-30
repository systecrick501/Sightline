export function collectSecrets(credentials) {
  const secrets = [];
  const walk = (value) => {
    if (!value || typeof value !== "object") return;
    for (const [key, inner] of Object.entries(value)) {
      if (inner && typeof inner === "object") walk(inner);
      else if (typeof inner === "string" && inner.length >= 4 && /secret|apiKey|apiSecret|password|token/i.test(key)) {
        secrets.push(inner);
      }
    }
  };
  walk(credentials);
  return secrets;
}

export function redact(message, secrets = []) {
  let text = String(message ?? "Unknown error");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 4) {
      text = text.split(secret).join("[redacted]");
    }
  }
  return text.slice(0, 500);
}
