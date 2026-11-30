export const DEFAULT_PORT = 3847;
export const DEFAULT_HOST = "127.0.0.1";
export const SCHEDULE_INTERVAL_MS = 60_000;

export const COLLECT_SOURCES = [
  "microsoft365",
  "ninjaone",
  "huntress",
  "avanan",
  "sonicwall",
];

export const MAPPING_SOURCES = [...COLLECT_SOURCES, "halo"];

export const SOURCE_LABELS = {
  microsoft365: "Microsoft 365",
  ninjaone: "NinjaOne",
  huntress: "Huntress",
  avanan: "Avanan",
  sonicwall: "SonicWall",
  halo: "HaloPSA",
};

export const DEVICE_SOURCES = new Set(["ninjaone", "huntress", "sonicwall"]);
export const LICENSE_SOURCES = new Set(["microsoft365", "avanan"]);

export function resolvePort(value = process.env.SIGHTLINE_PORT) {
  if (value === 0 || value === "0") return 0;
  const port = value == null || value === "" ? DEFAULT_PORT : Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${value}`);
  }
  if (port === 8080) {
    throw new Error("Port 8080 is not used. Sightline binds to port 3847.");
  }
  return port;
}

export function resolveHost(value = process.env.SIGHTLINE_HOST) {
  const host = value == null || value === "" ? DEFAULT_HOST : String(value);
  return host;
}
