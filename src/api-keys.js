import { createHash, randomBytes } from "node:crypto";

export const API_KEY_ROLES = new Set(["admin", "read-only"]);

export function hashApiKey(secret) {
  return createHash("sha256").update(String(secret)).digest("hex");
}

export function generateApiKey() {
  const secret = `sl_${randomBytes(32).toString("base64url")}`;
  return {
    secret,
    prefix: secret.slice(0, 12),
    keyHash: hashApiKey(secret),
  };
}
