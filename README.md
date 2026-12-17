# Sightline

Sightline is a local multi-tenant dashboard for a managed service provider. It reads device and license counts for each customer and shows which services are on. It runs on your computer. It does not use a hosted database and it does not use port 8080.

The UI binds to **port 3847** on `127.0.0.1`:

```text
http://127.0.0.1:3847
```

## Requirements

- [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/) to run the container below. The image uses Node.js 22. Do not use Bun.
- [Node.js](https://nodejs.org/) 22 or newer, only if you start Sightline without Docker. Do not use Bun.
- A git checkout if you want the updater below.

There are no npm dependencies. The database is Node's built-in SQLite, stored at `data/sightline.sqlite`.

## Run with Docker

Use this on Windows when the command window should not have to stay open. Docker Desktop keeps the container running after you close the terminal. The container sets `SIGHTLINE_HOST=0.0.0.0` and publishes port **3847**. It does not use port 8080.

Install Docker Desktop, start it, and leave it running. Turn on **Start Docker Desktop when you sign in** if Sightline should come back after a reboot. Quitting Docker Desktop stops the container until Docker Desktop is running again.

From the clone, in PowerShell or Command Prompt:

```bat
git clone https://github.com/systecrick501/Sightline.git
cd Sightline
docker compose up -d
```

You can close that window. On this PC open:

```text
http://127.0.0.1:3847
```

From another computer on the same network, open `http://<host-ip>:3847`. If that connection fails, allow inbound TCP port 3847 in Windows Firewall.

`restart: unless-stopped` starts the container again if it exits, including after a reboot while Docker Desktop is running. `docker compose stop` leaves it stopped.

### Logs, stop, and update

Follow the logs:

```bat
docker compose logs -f
```

Stop Sightline:

```bat
docker compose stop
```

Start it again after a stop:

```bat
docker compose start
```

With Docker, the update path is a pull and a rebuild. Do not restart a `node` process in a CMD window. The git updater scripts further down stay available for a checkout that runs Node directly. They are not the Docker update path.

```bat
git pull
docker compose up -d --build
```

`docker compose up -d --build` replaces the container. Customers, users, and API keys stay on the host, because these paths are bind-mounted and are not copied into the image:

- `data/sightline.sqlite` (SQLite also writes `data/sightline.sqlite-wal` and `data/sightline.sqlite-shm` beside it)
- `config/credentials.json`
- `config/halo.json`
- `config/tls.crt` and `config/tls.key`, when an admin has saved HTTPS material

Do not delete `data` or the config files above when you update. Deleting them removes customers, users, API keys, or the HTTPS certificate. Recreating the container keeps those files on the host.

Docker Compose sets `SIGHTLINE_CONFIG_DIR=/app/config` and `SIGHTLINE_DATA=/app/data/sightline.sqlite`. Those paths are the `./config` and `./data` mounts. A credential saved in the UI is written to `config/credentials.json` on that mount, and sync reads the same file.

## Setup without Docker

```bash
git clone https://github.com/systecrick501/Sightline.git
cd Sightline
node src/server.js
```

Or, with the experimental SQLite warning hidden:

```bash
npm start
```

Open `http://127.0.0.1:3847`. A direct Node start binds `127.0.0.1` unless you set `SIGHTLINE_HOST`.

### First-run admin

Sightline does not ship with a password. The database starts with no users. The first visit opens a setup form where you choose the admin username and password (at least 12 characters). After that account exists, setup is closed. Create other users from **Users** after you sign in. Each person changes their own password from **Account** in the user menu.

Optional environment variables:

| Variable | Default |
| --- | --- |
| `SIGHTLINE_PORT` | `3847` (port 8080 is refused) |
| `SIGHTLINE_HOST` | `127.0.0.1` (Docker Compose sets `0.0.0.0`) |
| `SIGHTLINE_DATA` | `data/sightline.sqlite` under the application directory (`/app/data/sightline.sqlite` in Docker) |
| `SIGHTLINE_CONFIG_DIR` | `config` under the application directory (`/app/config` in Docker) |

## Roles

- **Admin** manages users, API credentials, tenant mappings, the daily sync schedule, and the Halo importer. An admin can change another user's role, including Operator, and can set another user's password. Stored passwords are never shown.
- **Operator** can change tenant mappings and run Sync now. An operator can open the user list and see every account, and cannot create, delete, or change a role or password from that page. An operator can create and revoke read-only agent keys, and cannot create, see, or revoke admin keys. An operator cannot change credentials, HTTPS, Halo settings, or the sync schedule. Their own password is changed on the account page.
- **View only** can open the dashboard and their own account page. The dashboard includes critical infrastructure. Settings, sync, and Halo actions return "View-only users cannot change settings."

## Agent API keys

Admins and operators create keys on **Agent keys**. The secret is shown once, as `Authorization: Bearer sl_...`. Sightline stores only its SHA-256 hash. Revoking a key stops it immediately. An admin can create admin keys and read-only keys, and can see both. An operator can create and revoke read-only keys only, and the page does not list admin keys. A view-only user cannot open the page.

An agent sends the secret on every request:

```
Authorization: Bearer sl_...
```

A read-only key can `GET /api/dashboard`, `GET /api/tenants`, and `GET /api/infrastructure`. It cannot change Sightline. An admin key can make the same changes an admin user can, including Sync now and the existing Halo importer. Add `?tenant=<id>` to read one tenant. Without it, infrastructure matches the All tenants view and includes only devices that are expired or expire within six months.

## HTTPS

Sightline serves HTTP on port **3847** until a certificate is configured. When `config/tls.crt` and `config/tls.key` are present and match, the same port serves HTTPS. There is no second port, and port 8080 is not used. An install with no certificate keeps working over HTTP, including an existing Docker install. Restart Sightline after saving or removing a certificate. With Docker that is `docker compose restart`. The files are mode `0600` on the `./config` volume and are not in git.

Import a certificate you already have:

1. Sign in as an admin and open **HTTPS**.
2. Paste the PEM certificate and the matching unencrypted PEM private key, then save.
3. Restart Sightline and open `https://<host>:3847`.

Or generate a self-signed certificate for a LAN hostname:

1. On **HTTPS**, enter the hostname or IPv4 address clients will use.
2. Generate the self-signed certificate. Browsers warn until that certificate is trusted.
3. Restart Sightline and open `https://<that-hostname>:3847`.

A certificate and key that do not match are rejected, and the private key is never shown again. This is for the local network. Sightline does not request a public certificate and does not publish itself to the internet.

## Credential field names

Copy `config/credentials.example.json` to `config/credentials.json`, and `config/halo.example.json` to `config/halo.json`. Fill them in on the admin pages or in those files. Sightline writes them with mode `0600`. They are gitignored. Do not commit them. The examples contain empty strings and no sample secrets.

The admin pages never print a saved secret back into the browser.

### Microsoft 365 (Microsoft Graph license counts)

| Field | Required | Meaning |
| --- | --- | --- |
| `clientId` | yes | Application (client) ID of a multi-tenant app registration |
| `clientSecret` | yes | Client secret for that app |
| `loginHost` | no | Defaults to `login.microsoftonline.com` |
| `graphHost` | no | Defaults to `graph.microsoft.com` |

Grant only the application permission **Organization.Read.All**, with admin consent in each customer tenant. Do not grant `Organization.ReadWrite.All`, `Directory.ReadWrite.All`, or any other write permission. The token request uses scope `https://graph.microsoft.com/.default`, so the app receives only the permissions you granted. Map each customer's Entra tenant id in **External id**.

Reads: `GET /v1.0/subscribedSkus`. The only POST is the OAuth client-credentials token request.

### NinjaOne (device counts)

| Field | Required | Meaning |
| --- | --- | --- |
| `baseUrl` | yes | Regional API origin, such as `https://app.ninjarmm.com`, `https://us2.ninjarmm.com`, `https://eu.ninjarmm.com`, `https://ca.ninjarmm.com`, or `https://oc.ninjarmm.com` |
| `clientId` | yes | API Services client id |
| `clientSecret` | yes | API Services client secret |

Create the API Services app with the client-credentials grant and the **monitoring** scope only. Do not enable the Management or Control scopes. Sightline always sends `scope=monitoring`.

Reads: `GET /v2/organizations` and `GET /v2/devices`. The only POST is `POST /ws/oauth/token`.

### Huntress

| Field | Required | Meaning |
| --- | --- | --- |
| `baseUrl` | no | Defaults to `https://api.huntress.io` |
| `apiKey` | yes | Public API key |
| `apiSecret` | yes | API secret |

Huntress keys are HTTP Basic credentials and do not have a separate read-only scope. Use a key you do not use for changes. Sightline only calls `GET /v1/organizations` and `GET /v1/agents`.

### Avanan (Check Point Harmony Email, MSP Smart API)

| Field | Required | Meaning |
| --- | --- | --- |
| `baseUrl` | yes | Regional host, such as `https://smart-api-production-1-us.avanan.net`, `https://smart-api-production-1-eu.avanan.net`, `https://smart-api-production-1-ca.avanan.net`, or `https://smart-api-production-5-ap.avanan.net` |
| `clientId` | yes | MSP client id sent as `x-av-app-id` |
| `clientSecret` | yes | MSP client secret used only to sign requests |

Reads: `GET /v1.0/auth`, `GET /v1.0/msp/tenants`, and `GET /v1.0/msp/licenses`. License names and `maxLicensedUsers` come from those list responses. Sightline does not call license-change endpoints.

### SonicWall

| Field | Required | Meaning |
| --- | --- | --- |
| `baseUrl` | no | Defaults to `https://mysonicwall.com` |
| `nsmBaseUrl` | no | Defaults to `https://nsm-uswest.sonicwall.com` (EU: `https://nsm-eucentral.sonicwall.com`) |
| `apiKey` | yes | MySonicWall API key |

Generate the key for a user whose Tenants, Devices and Licences permission is **Read Only**, and whose NSM role is ReadOnly. A MySonicWall key inherits the user's rights, so a Read Only user is what keeps the key from being write-scoped.

Reads: `GET /api/hgms/get-cloud-tenants` and `GET /api/manager/devices/tenant`. Two POSTs exist only to exchange that key for an NSM session: `POST https://api.mysonicwall.com/api/generate-cscaccesscode` and `POST {nsmBaseUrl}/api/manager/auth/sso`. Sightline does not call firewall configuration routes.

### HaloPSA (optional writer)

Stored separately in `config/halo.json`. These values are never attached to Microsoft 365, NinjaOne, Huntress, Avanan, or SonicWall requests. Source clients also refuse hosts that are not that vendor's, and the Halo client refuses the five source vendors' hosts.

| Field | Required | Meaning |
| --- | --- | --- |
| `authUrl` | yes | Full token URL, such as `https://yourcompany.halopsa.com/auth/token` |
| `resourceUrl` | yes | API root, such as `https://yourcompany.halopsa.com/api` |
| `clientId` | yes | Halo API application client id |
| `clientSecret` | yes | Halo API application client secret |
| `tenant` | no | Hosted Halo tenant query value, when your token URL requires it |
| `scope` | no | Defaults to `all` when the importer actually sends |
| `deviceCountField` | no | Existing Halo custom field name. Defaults to `SightlineDeviceCount` |
| `licenseCountField` | no | Existing Halo custom field name. Defaults to `SightlineLicenseCount` |

Use a Halo API application dedicated to this importer. Create the two custom fields in Halo before you enable sending. They should be text fields on the agreement, the configuration (asset), or both.

## Read-only guarantee

The five source clients expose a single method, `collect`. They have no create, update, or delete methods. Data calls are HTTP GET. Token calls are the vendor's documented authentication step and are not used to change devices, licenses, users, or connections.

Requested source credentials are read-scoped:

- Microsoft Graph: application permission Organization.Read.All only.
- NinjaOne: monitoring scope only.
- Huntress: list endpoints only; use a key you do not use for writes.
- Avanan: list endpoints only.
- SonicWall: API key from a Read Only user.

HaloPSA is the only system Sightline can write to, and only through `src/halo/`, which is separate from `src/sources/`.

## Dashboard

Each customer is one row: service on, off, not mapped, no data, error, or stale, plus device counts (NinjaOne, Huntress, SonicWall), license counts (Microsoft 365 consumed seats and Avanan licensed users), license names, and the last sync time. Source cards always show last success and last error. If a source fails, its previous snapshot stays on the row and the error is shown. With no customers, the page says "No customers yet".

## Sync

The process checks once a minute. After the configured local time (default 02:00 in the computer's time zone) it runs one sync per local day. Starting the app after that time still runs the day's sync if it has not run yet. A failed daily sync is recorded and is not retried until the next day; use **Sync now** to retry. A manual sync does not cancel the next scheduled run.

Last success and last error are stored per source, with the time and the trigger (`manual` or `schedule`).

## Tenant mapping

One customer is one tenant. Admins link a different id or name per system:

| Source | External id | External name |
| --- | --- | --- |
| Microsoft 365 | Entra tenant id (required for the Graph call) | Label |
| NinjaOne | Organization id | Organization name |
| Huntress | Organization id | Organization name |
| Avanan | Tenant id | Portal domain |
| SonicWall | MySonicWall product group id | Tenant name |
| HaloPSA | Halo client id | Halo client name |

Halo mappings also have an agreement id and a configuration (asset) id. Those must already exist. Sightline never creates Halo clients, agreements, or assets. A record is included in a push only when its id is a positive integer. Organizations returned by a source and not linked to a tenant are listed as not mapped.

## Halo dry run

The importer stays **off** until an admin enables it. The enabled flag is stored in SQLite, not in `halo.json`, so a credentials file cannot turn sending on.

- **Dry run** builds the JSON payload and does not call Halo. Each mapped customer with an agreement id and/or a configuration id produces a POST body of `[{ "id", "customfields" }]` for `{resourceUrl}/ClientContract` and/or `{resourceUrl}/Asset`. Customers without those ids are listed as skipped.
- **Push to Halo** sends that payload only when the importer is enabled. If it is off, the push is refused and nothing is sent.

Omitted Halo fields are left unchanged because each body includes the existing id and only the two count fields.

## Updater

The updater is a scheduled job on the Sightline computer. It is separate from the daily vendor sync. It git-pulls this repo and restarts the Node process. If `git status --porcelain` is non-empty, the scripts print `Working tree is dirty; not pulling.` and exit without pulling or restarting.

Run Sightline from a git clone. The app writes `run/sightline.pid` so the shell updater can restart that process.

If you run Sightline in Docker, do not schedule these scripts. They restart `node` in a CMD or shell window. Update the container with `git pull`, then `docker compose up -d --build`.

### Linux and macOS cron

```cron
15 3 * * * PATH=/usr/local/bin:/usr/bin:$PATH /opt/Sightline/scripts/update.sh >> /opt/Sightline/run/update.log 2>&1
```

On macOS, the same script can be a launchd agent. Save it as `~/Library/LaunchAgents/com.sightline.update.plist`, then `launchctl load` that file:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.sightline.update</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>/opt/Sightline/scripts/update.sh</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>3</integer>
    <key>Minute</key>
    <integer>15</integer>
  </dict>
</dict>
</plist>
```

### Windows Task Scheduler

```bat
schtasks /Create /F /TN "Sightline Update" /SC DAILY /ST 03:15 /RL LIMITED /TR "powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Sightline\scripts\update.ps1"
```

## Tests

```bash
npm test
```

The tests use Node's built-in test runner. They do not call live vendor APIs. They check that the server listens on port 3847, view-only users cannot change settings, source clients expose no write methods, and both the daily schedule and the manual sync path run.
