# Trays

Run CUPS, Avahi, AirPrint discovery and an IPP deployment console in one Linux Docker container. The console manages assignments and inventory. Computers print directly to CUPS. Windows clients use the built-in Microsoft IPP Class Driver. No Windows vendor driver packages or SMB deployment share are needed.

**Pilot release.** Start in Inventory on a test OU and verify the actual printer models, directory assignments, GPO execution and AirPrint visibility before turning on cleanup. No Microsoft tenant or real fleet is bundled.

## Start the server

Use a Linux host with Docker Engine and Compose v2, a stable DNS record and a certificate trusted by clients. Use host networking for multicast. Avoid conflicts with host CUPS or Avahi. Restrict TCP 3000 (Trays), TCP 631 (CUPS) and UDP 5353 (mDNS) to the appropriate trusted networks. Do not expose CUPS to the internet.

```sh
git clone https://github.com/tinkervalley/Trays.git
cd Trays
cp .env.example .env
chmod 600 .env
mkdir -p data config
# Edit .env and set the public HTTPS origin and two different strong passwords.
# Install the certificate chain and unencrypted private key readable by container UID 1000.
sudo install -o 1000 -m 600 /path/to/fullchain.pem data/fullchain.pem
sudo install -o 1000 -m 600 /path/to/privkey.pem data/privkey.pem
docker compose up -d --build
docker compose logs -f
```

- Open the exact TRAYS_URL, for example **https://trays.example.org:3000**. Sign in as **admin** with TRAYS_PASSWORD (at least 12 characters). Change passwords in .env and recreate the container to rotate them. Use single quotes in Compose environment files for literal dollar signs.
- For an existing TLS reverse proxy on the host, set DIRECT_TLS=false, LISTEN=127.0.0.1 and TRAYS_URL to the external HTTPS origin. Proxy to http://127.0.0.1:3000. Keep HTTPS for Microsoft consent and GPO generation.
- Open CUPS administration at https://your-host:631/admin/ as **traysprint** with CUPSPASSWORD. CUPS uses its own certificate. Verify its identity separately. Add printers, give each a unique description and enable sharing. Use IPP Everywhere queues and test printing. Local CUPS permits unauthenticated printing on the LAN. Group targeting controls deployment only.
- In **Settings**, discovery defaults to http://127.0.0.1:631. The client-facing URI must use a reachable hostname, for example ipp://trays.example.org:631. For another CUPS server set both fields and allow CUPS-Get-Printers from Trays. External discovery uses HTTP(S) without credentials. The bundled Avahi advertises local shared queues only. Changing servers clears assignments and returns to Inventory.
- **Sync now** discovers queues and their descriptions. Assigned CUPS queues become ipp://host:631/printers/QUEUE. New queues start disabled. A missing queue remains visible. Disable or restore missing assignments before resuming deployment.
- Persist and protect both config/ and data/. The SQLite database contains inventory, assignments and a shared client token. The Microsoft secret is encrypted with a local key stored beside the database. Protect backups of both. Restart after certificate renewal. The existing files under UPSTREAM.md describe the original project, not Trays setup.

## Microsoft 365 (optional)

1. Register a single-tenant Web app in Microsoft Entra. Copy the redirect URI shown in Settings, including the port and /consent.
2. Configure Microsoft Graph **application** permissions GroupMember.Read.All, User.Read.All, Device.Read.All. Use a dedicated app. Do not select hidden-membership groups. Groups are enumerated tenant-wide. Membership is read only for the groups selected in Trays.
3. Enter tenant GUID, client ID and secret value in Settings. Connect with Microsoft and grant admin consent. Local console login remains separate. The service refreshes membership using client credentials. Track the secret expiry. Reconnecting resets selections and pauses deployment.
4. Select groups to sync. In Printers choose Everyone, Groups or Disabled. Multiple groups are a union. Devices match the Entra DeviceId from dsregcmd. For user groups, set a primary user UPN under Computers. The assignment matches that designated user, independent of who is currently logged in. All queues install machine-wide. Avoid primary-user assignments on shared PCs unless this is intended.
5. Check the next deployment for the pilot PC before enabling changes. Graph changes can take time to propagate.

[Microsoft admin consent](https://learn.microsoft.com/en-us/entra/identity-platform/v2-admin-consent) · [Transitive membership](https://learn.microsoft.com/en-us/graph/api/group-list-transitivemembers?view=graph-rest-1.0)

## Deployment

The Deployment page generates a standalone **Install-Trays.ps1** including the server origin and client. Add it to the PowerShell startup scripts of a computer GPO. It creates Trays - Computer (SYSTEM at boot) and Trays - User (interactive Users group at logon). Scheduled timers wake every five minutes and check the configured interval, default 30 minutes. Refresh happens on the first eligible timer tick. Offline runs retry. Sign the installer and client as required by your domain execution policy. Replace the GPO file after client updates or origin changes.

The computer task handles local queues. The user task handles Get-Printer Connection entries in the active session, including old shared queues. Logged-out profiles are not scanned. Test multi-session hosts separately. Before rollout disable conflicting printer GPOs. The Deployment Windows and macOS tabs also generate individual manual commands. Manual installs do not enroll a computer.

**Trust model.** The generated installer and installed script contain a shared bearer token readable by participating users. This identifies an enrolled deployment, not individual computers. A holder can submit false reports and request assignments under another name. Treat reports as untrusted. Restrict access to the GPO and management network. Use inventory or deploy-only mode on networks where clients cannot be trusted. Do not treat group targeting as print authorization.

## Cleanup

- Inventory reports only. Deploy installs assigned queues. Manual also processes approved exact removals. Enforce automatically removes unprotected extras, including future extras, USB and virtual printers. There are no implicit whitelist rules.
- Review Extra printers and add rules before enabling enforcement. Exact protection uses name, driver and port. Wildcards match names, drivers or ports and may be scoped to a computer. Check PDF, OneNote and label printers. Removing a rule may expose matching printers to the next cleanup.
- Cleanup requires active assignments and recent source data. Local removal follows successful replacement verification. User removal also requires a recent matching computer report. No removal is planned for machines with zero assigned queues. A same-name queue with unknown port ownership is retained for investigation. The client checks name, driver, scope and port again before removal.
- To stop changes set Inventory. To uninstall, unlink the GPO, unregister both Trays tasks and remove the Trays folder from Program Files on managed machines. Already installed queues remain.

## Development

Node 24, Express and SQLite. Run npm ci and npm test. For UI development without TLS use a disposable database and loopback only.

```sh
read -rs -p "Temporary password (12+ characters) " TRAYS_PASSWORD
export TRAYS_PASSWORD
DB=/tmp/trays-dev.sqlite TRAYS_URL=http://127.0.0.1:3000 npm start
```

CI builds the Compose project, adds a synthetic queue, checks Avahi, tests the console and installer, and runs a mocked Windows PowerShell deployment.

Based on [chuckcharlie/cups-avahi-airprint](https://github.com/chuckcharlie/cups-avahi-airprint) at 07e2d3c. Original history, license and startup helpers retained. Trays adapts the image to Debian, uses packaged Linux drivers and adds the console, policy engine and Windows client. GPLv3, see LICENSE.
