import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const KEY_LEN = 32;

export function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(String(password), salt, KEY_LEN).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored) {
  if (typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hash] = parts;
  const actual = scryptSync(String(password), salt, KEY_LEN);
  const expected = Buffer.from(hash, "hex");
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(actual, expected);
}

export function validatePassword(password) {
  const value = String(password ?? "");
  if (value.length < 12) return "Password must be at least 12 characters.";
  if (value.length > 200) return "Password must be at most 200 characters.";
  return null;
}

export function validateUsername(username) {
  const value = String(username ?? "");
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(value)) {
    return "Username must be 1-64 characters and use letters, numbers, dots, underscores, or hyphens.";
  }
  return null;
}
