export const CREDENTIAL_FIELDS = {
  microsoft365: [
    { name: "clientId", label: "Application (client) ID", secret: false, required: true },
    { name: "clientSecret", label: "Client secret", secret: true, required: true },
    { name: "loginHost", label: "Login host (optional)", secret: false, required: false },
    { name: "graphHost", label: "Graph host (optional)", secret: false, required: false },
  ],
  ninjaone: [
    { name: "baseUrl", label: "Region base URL", secret: false, required: true },
    { name: "clientId", label: "Client ID", secret: false, required: true },
    { name: "clientSecret", label: "Client secret", secret: true, required: true },
  ],
  huntress: [
    { name: "baseUrl", label: "API base URL (optional)", secret: false, required: false },
    { name: "apiKey", label: "API key", secret: true, required: true },
    { name: "apiSecret", label: "API secret", secret: true, required: true },
  ],
  avanan: [
    { name: "baseUrl", label: "Regional API base URL", secret: false, required: true },
    { name: "clientId", label: "Client ID (x-av-app-id)", secret: false, required: true },
    { name: "clientSecret", label: "Client secret", secret: true, required: true },
  ],
  sonicwall: [
    { name: "baseUrl", label: "MySonicWall base URL (optional)", secret: false, required: false },
    { name: "nsmBaseUrl", label: "NSM base URL (optional)", secret: false, required: false },
    { name: "apiKey", label: "MySonicWall API key", secret: true, required: true },
  ],
};
