import { createPrivateKey, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SHA256_RSA = "1.2.840.113549.1.1.11";
const SERVER_AUTH = "1.3.6.1.5.5.7.3.1";
const DNS_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

export function tlsCertPath(configDir) {
  return path.join(configDir, "tls.crt");
}

export function tlsKeyPath(configDir) {
  return path.join(configDir, "tls.key");
}

export function validateHostname(value) {
  const hostname = String(value ?? "").trim();
  if (!hostname || hostname.length > 253) throw new Error("Enter the hostname clients will use.");
  if (IPV4.test(hostname)) return { hostname, kind: "ip" };
  if (DNS_NAME.test(hostname)) return { hostname, kind: "dns" };
  throw new Error("Enter a hostname or IPv4 address, without a port.");
}

export function validateTlsPair(certPem, keyPem) {
  const certificate = extractCertificates(certPem);
  if (!certificate) throw new Error("Certificate PEM is not valid.");
  const key = extractPrivateKey(keyPem);
  let parsed;
  let privateKey;
  try {
    parsed = new X509Certificate(certificate);
  } catch {
    throw new Error("Certificate PEM is not valid.");
  }
  try {
    privateKey = createPrivateKey(key);
  } catch {
    throw new Error("Private key PEM is not valid.");
  }
  let matches = false;
  try {
    matches = parsed.checkPrivateKey(privateKey);
  } catch {
    matches = false;
  }
  if (!matches) throw new Error("The certificate and private key do not match.");
  const notBefore = new Date(parsed.validFrom);
  const notAfter = new Date(parsed.validTo);
  if (Number.isNaN(notBefore.getTime()) || Number.isNaN(notAfter.getTime())) {
    throw new Error("Certificate PEM is not valid.");
  }
  const now = Date.now();
  if (notAfter.getTime() <= now) throw new Error("The certificate is expired.");
  if (notBefore.getTime() > now) throw new Error("The certificate is not valid yet.");
  return {
    certificate,
    key,
    subject: parsed.subject,
    validFrom: notBefore.toISOString(),
    validTo: notAfter.toISOString(),
  };
}

export function createSelfSigned(hostname, now = new Date()) {
  const host = validateHostname(hostname);
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const notBefore = new Date(now.getTime() - 5 * 60 * 1000);
  const notAfter = new Date(now.getTime() + 825 * 24 * 60 * 60 * 1000);
  const serial = randomBytes(16);
  serial[0] &= 0x7f;
  if (serial.every((byte) => byte === 0)) serial[serial.length - 1] = 1;
  const san = host.kind === "ip" ? ipName(host.hostname) : dnsName(host.hostname);
  const extensions = seq(
    extension("2.5.29.15", true, bitString(Buffer.from([0xa0]))),
    extension("2.5.29.37", false, seq(oid(SERVER_AUTH))),
    extension("2.5.29.19", false, seq()),
    extension("2.5.29.17", false, seq(san)),
  );
  const spki = publicKey.export({ type: "spki", format: "der" });
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))),
    integer(serial),
    algorithm(SHA256_RSA),
    distinguishedName(host.hostname),
    seq(utcTime(notBefore), utcTime(notAfter)),
    distinguishedName(host.hostname),
    spki,
    explicit(3, extensions),
  );
  const signature = sign("sha256", tbs, privateKey);
  const certificate = pem("CERTIFICATE", seq(tbs, algorithm(SHA256_RSA), bitString(signature)));
  const key = privateKey.export({ type: "pkcs8", format: "pem" });
  return { certificate, key: String(key) };
}

export function loadTls(configDir) {
  const certFile = tlsCertPath(configDir);
  const keyFile = tlsKeyPath(configDir);
  const hasCert = fs.existsSync(certFile);
  const hasKey = fs.existsSync(keyFile);
  if (!hasCert && !hasKey) return { enabled: false, saved: false };
  if (!hasCert || !hasKey) {
    return { enabled: false, saved: false, error: "Save both a certificate and a private key." };
  }
  try {
    const parsed = validateTlsPair(fs.readFileSync(certFile, "utf8"), fs.readFileSync(keyFile, "utf8"));
    return { enabled: true, saved: true, ...parsed };
  } catch (error) {
    return { enabled: false, saved: false, error: error.message || "Certificate PEM is not valid." };
  }
}

export function saveTls(configDir, certPem, keyPem) {
  const parsed = validateTlsPair(certPem, keyPem);
  writePrivateFile(tlsCertPath(configDir), parsed.certificate);
  writePrivateFile(tlsKeyPath(configDir), parsed.key);
  return parsed;
}

export function clearTls(configDir) {
  for (const file of [tlsCertPath(configDir), tlsKeyPath(configDir)]) {
    if (fs.existsSync(file)) fs.rmSync(file, { force: true });
  }
}

function extractCertificates(text) {
  const blocks = String(text ?? "").match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  if (!blocks?.length) return "";
  return `${blocks.join("\n")}\n`;
}

function extractPrivateKey(text) {
  const source = String(text ?? "");
  if (/-----BEGIN ENCRYPTED PRIVATE KEY-----/.test(source)) {
    throw new Error("The private key is encrypted. Paste an unencrypted PEM key.");
  }
  const match = source.match(/-----BEGIN (?:RSA |EC )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |EC )?PRIVATE KEY-----/);
  if (!match) throw new Error("Private key PEM is not valid.");
  return `${match[0]}\n`;
}

function writePrivateFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const body = text.endsWith("\n") ? text : `${text}\n`;
  const handle = fs.openSync(file, "w", 0o600);
  try {
    fs.writeFileSync(handle, body);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  try {
    fs.chmodSync(file, 0o600);
  } catch (error) {
    if (error?.code !== "EPERM" && error?.code !== "ENOTSUP" && error?.code !== "EACCES") throw error;
  }
}

function pem(label, der) {
  const body = Buffer.from(der).toString("base64").replace(/(.{64})/g, "$1\n");
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
}

function derLength(length) {
  if (length < 128) return Buffer.from([length]);
  const bytes = [];
  let value = length;
  while (value > 0) {
    bytes.unshift(value & 0xff);
    value >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag, value) {
  const body = Buffer.from(value);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

function seq(...parts) {
  return tlv(0x30, Buffer.concat(parts));
}

function oidBytes(value) {
  const parts = value.split(".").map(Number);
  const bytes = [40 * parts[0] + parts[1]];
  for (const part of parts.slice(2)) {
    const chunk = [part & 0x7f];
    let rest = part >> 7;
    while (rest > 0) {
      chunk.unshift((rest & 0x7f) | 0x80);
      rest >>= 7;
    }
    bytes.push(...chunk);
  }
  return Buffer.from(bytes);
}

function oid(value) {
  return tlv(0x06, oidBytes(value));
}

function integer(buf) {
  let body = Buffer.from(buf);
  if (body.length === 0) body = Buffer.from([0]);
  if (body[0] & 0x80) body = Buffer.concat([Buffer.from([0x00]), body]);
  return tlv(0x02, body);
}

function bitString(buf) {
  return tlv(0x03, Buffer.concat([Buffer.from([0x00]), Buffer.from(buf)]));
}

function printable(value) {
  return tlv(0x13, Buffer.from(value, "ascii"));
}

function utcTime(date) {
  const pad = (value) => String(value).padStart(2, "0");
  const text = `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(text, "ascii"));
}

function algorithm(value) {
  return seq(oid(value), Buffer.from([0x05, 0x00]));
}

function distinguishedName(commonName) {
  return seq(tlv(0x31, seq(oid("2.5.4.3"), printable(commonName))));
}

function explicit(tag, content) {
  return tlv(0xa0 | tag, content);
}

function extension(extensionOid, critical, value) {
  const parts = [oid(extensionOid)];
  if (critical) parts.push(tlv(0x01, Buffer.from([0xff])));
  parts.push(tlv(0x04, value));
  return seq(...parts);
}

function dnsName(hostname) {
  return tlv(0x82, Buffer.from(hostname, "ascii"));
}

function ipName(address) {
  return tlv(0x87, Buffer.from(address.split(".").map((part) => Number(part))));
}
