export const HALO_FIELDS = [
  { name: "authUrl", label: "Token URL", secret: false, required: true },
  { name: "resourceUrl", label: "API resource URL", secret: false, required: true },
  { name: "clientId", label: "Client ID", secret: false, required: true },
  { name: "clientSecret", label: "Client secret", secret: true, required: true },
  { name: "tenant", label: "Hosted tenant id (optional)", secret: false, required: false },
  { name: "scope", label: "OAuth scope (optional)", secret: false, required: false },
  { name: "deviceCountField", label: "Agreement/asset field for device count", secret: false, required: false },
  { name: "licenseCountField", label: "Agreement/asset field for license count", secret: false, required: false },
];

export const DEFAULT_DEVICE_FIELD = "SightlineDeviceCount";
export const DEFAULT_LICENSE_FIELD = "SightlineLicenseCount";
