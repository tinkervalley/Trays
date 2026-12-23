# Trays

Run CUPS, Avahi, AirPrint discovery and an IPP deployment console in one Linux Docker container. The console manages assignments and inventory. Computers print directly to CUPS. Macs use IPP Everywhere and Windows clients use the built-in Microsoft IPP Class Driver. No Windows vendor driver packages or SMB deployment share are needed.

**Pilot release.** Start in Inventory on a test OU and verify the actual printer models, directory assignments, GPO execution and AirPrint visibility before turning on cleanup. No Microsoft tenant or real fleet is bundled.

## Start the server

Use a Linux host with Docker Engine and Compose v2, a stable hostname or IP address. Use host networking for multicast. Avoid conflicts with host CUPS or Avahi. Restrict TCP 632 (Trays), TCP 631 (CUPS) and UDP 5353 (mDNS) to the appropriate trusted networks. Do not expose CUPS to the internet.

```sh
git clone https://github.com/tinkervalley/Trays.git
cd Trays
cp .env.example .env
chmod 600 .env
mkdir -p data config
# Set TRAYS_URL=http://your-host:632 and two different strong passwords in .env.
docker compose up -d --build
docker compose logs -f
```

- Open the exact TRAYS_URL, for example **http://trays.example.org:632**. Sign in as **admin** with TRAYS_PASSWORD. Change passwords in .env and recreate the container to rotate them. Use single quotes in Compose environment files for literal dollar signs.
- Trays keeps browsers signed in across container restarts without a server timeout. Sign out on shared devices. The browser cookie renews on use and clearing it requires a new login. Changing TRAYS_PASSWORD and recreating the container revokes all sessions.
- Trays serves HTTP only. Use a trusted network. Admin credentials, the client token and deployment instructions travel unencrypted and could be read or modified in transit. For optional HTTPS, terminate TLS at your own reverse proxy, set LISTEN=127.0.0.1 for a same-host proxy, forward to http://127.0.0.1:632 and set TRAYS_URL to the external HTTPS origin. Regenerate your GPO script after any URL change.
- Open CUPS administration at http://your-host:631/admin/ as **admin** with CUPSPASSWORD. CUPS permits authenticated configuration over HTTP by default. HTTP exposes the CUPS password to anyone who can observe the connection. Use a trusted network or HTTPS. If you explicitly set DefaultEncryption in config/cupsd.conf, Trays preserves your choice. Add printers, give each a unique description and enable sharing. Use IPP Everywhere queues and test printing. CUPS accepts all source addresses. Anyone who can reach port 631 can browse the web interface and submit print jobs. Keep the port off the public internet. Configuration files and privileged changes require the CUPS account. Upgrades back up matching stock rules to config/cupsd.conf.before-open-access and preserve customized access blocks. Group targeting controls deployment only.
- In **Settings**, discovery defaults to http://127.0.0.1:631. The client-facing URI must use a reachable hostname, for example ipp://trays.example.org:631. For another CUPS server set both fields and allow CUPS-Get-Printers from Trays. External discovery uses HTTP(S) without credentials. The bundled Avahi advertises local shared queues only. Changing servers clears assignments and returns to Inventory.
- **Sync now** discovers queues and their descriptions. Assigned CUPS queues become ipp://host:631/printers/QUEUE. New queues start disabled. A missing queue remains visible. Disable or restore missing assignments before resuming deployment.
- Persist and protect both config/ and data/. The SQLite database contains inventory, assignments and a shared client token. The Microsoft secret is encrypted with a local key stored beside the database. Protect backups of both. The existing files under UPSTREAM.md describe the original project, not Trays setup.

## Tabloid on the HP Color LaserJet CP5225dn

The hpcups PCL3 model can limit this printer to Legal. The included HP PostScript definition supports Tabloid (11 × 17), A3 and duplex. Clients still use IPP. Updating the container adds the driver without changing any existing queues.

In CUPS choose **Printers → your queue → Administration → Modify Printer**. Keep its connection, queue name, description and sharing settings. Choose **HP Color LaserJet CP5220 Series with Duplexer Postscript (recommended)**. Review tray options and keep Letter as the default if desired. Alternatively, on the Docker host, substitute the actual queue name for QUEUE in the following commands. Record custom defaults first because switching models can reset them.

```sh
docker compose exec trays lpadmin -p QUEUE -m postscript-hp:0/ppd/hplip/HP/hp-color_laserjet_cp5225dn-ps.ppd -o PageSize=Letter
docker compose exec trays ipptool -tv ipp://localhost:631/printers/QUEUE /usr/share/cups/ipptool/get-printer-attributes.test | grep -E 'media-(supported|ready|default) '
```

Look for `na_ledger_11x17in` under media-supported. If the server advertises it but macOS still lists only the old sizes, re-add that IPP queue on the Mac to refresh capabilities. Select the correct printer before checking Paper Size. Avoid forcing a server-wide paper size for printers that cannot feed it.

## Microsoft 365 (optional)

1. Register a single-tenant app in Microsoft Entra. For direct HTTP, no redirect URI is needed. With an HTTPS reverse proxy, add the Web redirect URI shown in Settings.
2. Configure Microsoft Graph **application** permissions GroupMember.Read.All, User.Read.All, Device.Read.All. Use a dedicated app. Do not select hidden-membership groups. Groups are enumerated tenant-wide. Membership is read only for the groups selected in Trays.
3. For HTTP, grant admin consent in Entra under API permissions first. Enter tenant GUID, client ID and secret value in Settings and save. With an HTTPS proxy, you can grant consent through Connect with Microsoft. Local console login remains separate. The service refreshes membership using client credentials. Track the secret expiry. Reconnecting resets selections and pauses deployment.
4. Select groups to sync. In Printers choose Everyone, Groups or Disabled. Multiple groups are a union. Devices match the Entra DeviceId from dsregcmd. For user groups, set a primary user UPN under Computers. The assignment matches that designated user, independent of who is currently logged in. All queues install machine-wide. Avoid primary-user assignments on shared PCs unless this is intended.
5. Check the next deployment for the pilot PC before enabling changes. Graph changes can take time to propagate.

[Microsoft admin consent](https://learn.microsoft.com/en-us/entra/identity-platform/v2-admin-consent) · [Transitive membership](https://learn.microsoft.com/en-us/graph/api/group-list-transitivemembers?view=graph-rest-1.0)

## Computer reports

The **Agent version** column compares the latest computer report with the agent served by this container. Windows shows a build ID derived from the PowerShell source. Macs show the package version. **Current** means the versions match. **Update available** means they differ, including after a server rollback. **Legacy** means an agent checked in without version support. **Not reported** means no computer version information has arrived since this feature was enabled. Open a computer to compare its reported version with the server version. Search the table by build ID or label to check rollout progress.

**Overdue** begins after seven days without a check-in. The dashboard uses the same seven-day window. Printer verification, errors and cleanup still have separate status indicators. The shorter safety checks for cleanup and directory freshness are unchanged.

## Deployment

### macOS

1. Rebuild Trays with `docker compose up -d --build`. Start with Inventory to review existing printers before enabling cleanup.
2. In **Deployment → macOS**, download **Mac setup** and unzip it. Keep **Trays.pkg** and **Trays.json** together. The package is universal for Apple silicon and Intel (target macOS 13+). The JSON contains the public server origin, a shared enrollment token and the deployment verification key. Keep the ZIP and JSON private. Use a trusted channel for both files. A modified configuration could redirect the agent to another server.
3. From the extracted directory, run `sudo /usr/sbin/installer -pkg ./Trays.pkg -target /`. The supplied installer is unsigned and not notarized. Use your own signing identities for environments requiring signed software. No Go, Homebrew or Python installation is needed on client Macs.
4. Open **Computers** to check the Mac’s LocalHostName, inventory and results. Use distinct hostnames. For user groups enter the primary user's Microsoft 365 UPN. Everyone and matching primary-user groups install system-wide. The Mac agent does not discover Entra device IDs or install per-login queues.
5. Choose Deploy in Settings when ready. Assign newly discovered shared CUPS queues in Printers. The daemon starts at boot and checks in immediately, then follows the server interval (default 30 minutes). Failed check-ins retry after five minutes. A Mac must be awake and able to reach both services.

The agent uses CUPS queue IDs as local identifiers and descriptions as display names. Equivalent existing IPP connections are reused, including IPPS when IPP is assigned. An IPP connection cannot satisfy an IPPS assignment. Name conflicts are reported and preserved. Removal requires current verified replacements, a matching queue fingerprint and a valid server plan. Manual and Enforce modes affect Mac queues too. Review USB and personal queues before enabling Enforce. The agent checks a server signature bound to each inventory request. HTTP still exposes inventory and credentials. Keep the database and its key together when moving the server.

For managed deployment, stage the same JSON as a root-owned file at `/Library/Managed Preferences/com.tinkervalley.trays.json` before installing the reusable package. The adjacent file takes precedence. The installer validates and copies the configuration to a root-only directory. Reinstall the pair if the origin, enrollment token, signing key or LaunchDaemon changes.

**Automatic updates from 1.1.0.** Install this package once on Macs with older agents. Rebuild the container to publish the packaged executable. After each successful sync the Mac compares its executable with the SHA-256 digest in the signed response. A different build (including a server rollback) must match that digest, pass code signature verification and accept the current configuration before replacement. The pinned server key authenticates updates. Keep its private key secure. Failed checks leave the running agent in place. On success launchd restarts the agent and the previous binary remains at `/Library/Application Support/Trays/trays-agent.previous`. Rollback after a launch failure is manual.

Check `sudo launchctl print system/com.tinkervalley.trays` and `sudo tail /var/log/trays-agent.log`. To check in immediately use `sudo launchctl kickstart -k system/com.tinkervalley.trays`. To uninstall, boot out that service, remove `/Library/LaunchDaemons/com.tinkervalley.trays.plist`, the agent and JSON under `/Library/Application Support/Trays/` and any staged managed JSON, then run `sudo pkgutil --forget com.tinkervalley.trays`. Installed printers remain.

Update `macos/VERSION` when releasing a new Mac agent. To rebuild the reusable package on macOS with Xcode command line tools and Go, run `bash macos/build.sh`. Set APP_IDENTITY and INSTALLER_IDENTITY for Developer ID signing. Run `node tests/mac-smoke.cjs` after npm ci for a temporary server and simulated printers. Actual install testing runs only on an ephemeral GitHub-hosted Mac.

### Windows

The Deployment page generates **Install-Trays.ps1** with the server origin, enrollment token and pinned public key. Replace any older embedded startup script once. Add it to the PowerShell startup scripts of a computer GPO. It creates Trays - Computer (SYSTEM at boot) and Trays - User (interactive Users group at logon). Scheduled timers wake every five minutes and check the configured interval, default 30 minutes. Refresh happens on the first eligible timer tick. Offline runs retry. Sign the installer and client as required by your domain execution policy. At each computer startup the script checks the Windows agent shipped in the running Trays container. Rebuild the container to publish updates. If the local file matches, only a signed confirmation is returned. A new download must pass a signature check tied to the current request, a SHA-256 content check and a PowerShell syntax check before atomic replacement. On failure the installed agent stays in use. First enrollment needs server connectivity. The SYSTEM task also checks for signed agent updates every 30 minutes independently of printer sync settings. The check runs at the first eligible five-minute wake. After an update, the computer task continues with the new script and the user task picks it up at its next run. Failed checks keep the local copy and retry on the next wake. Existing download-based GPOs need to run once more to install this capability. No GPO edit is required. Both generated scripts embed the verifier from `windows-update.ps1`.

**Windowless user task.** Existing download-based startup GPOs need no edits. Rebuild the container and restart the PC with network access. After the startup script registers both tasks, the updated SYSTEM agent sets the standard Trays - User action to `%ProgramFiles%\Trays\TraysUser-v1.exe`. It checks the action again on each wake, including after later GPO runs. This locally compiled Windows GUI launcher starts the adjacent PowerShell agent with user permissions and no console. It waits for completion and passes the exit code back to Task Scheduler. The triggers and sync interval stay unchanged. Custom actions are left alone. If application control restricts local compilation or unsigned executables, check the computer activity and task result before rolling out.

Keep the deployment database and vault key across upgrades. Download a new GPO script if the origin, enrollment token, signing key or bootstrap itself changes. Retrieve the initial script over a trusted channel and protect the GPO from writes. Agent update signatures do not encrypt HTTP traffic or authenticate printer policy responses.

The computer task handles local queues. The user task handles Get-Printer Connection entries in the active session, including old shared queues. Logged-out profiles are not scanned. Test multi-session hosts separately. Before rollout disable conflicting printer GPOs. The Deployment Windows and macOS tabs also generate individual manual commands. Manual installs do not enroll a computer.

**Windows driver health.** The SYSTEM task checks the Print Spooler and Microsoft IPP Class Driver registration on each computer sync. Outside Inventory mode, if deployment has printers to install or verify and the driver is missing, it runs `Add-PrinterDriver -Name "Microsoft IPP Class Driver"` and checks registration again before changing queues. Failed checks pause changes. Inventory mode only reports health.

In **Computers**, select one Windows PC and choose **Repair IPP driver on next sync** to request a one-time check and registration even without assignments. Cancel before dispatch if needed. The request waits for the updated startup agent and a non-Inventory sync. Check the computer report for spooler status, registration and the last repair result. This action does not remove queues, restart the spooler, download a driver or replace damaged Windows files. A registered driver can still have printing problems. If registration fails, inspect the reported Windows error before requesting another queue reinstall.

**Windows shows only a WSD port.** A port ID alone cannot confirm the CUPS queue. Older clients could install a printer before failing to save its address. Check a test job in the intended CUPS queue. This confirms routing for you but cannot create a Trays installation record. To restore verification across PCs, use the one-time repair below.

**Computers → Windows printer repair → Reinstall unverified printers** previews the entire fleet, including PCs hidden by the search filter. Review destinations and cleanup rules before confirming. Only assigned, unverified local Microsoft IPP Class Driver queues in completed reports qualify. Inventory mode, blocked plans and whitelist rules prevent repair. Missing printers use normal deployment. Shared queues, user connections, extra printers and Macs are excluded from replacement.

The updated startup GPO downloads this client on boot. Requests wait for a compatible computer sync. Cancel pending reinstalls on Computers before dispatch. The server rechecks the assignment and signs a single-use batch bound to the inventory request. The client rechecks the queue, skips pending jobs, and recreates each eligible printer with the assigned IPP URL. Preferences may reset. A failed installation can leave a queue unavailable until normal deployment succeeds. Check Computers and Activity for results. Skipped, failed or lost requests require another review before a new removal attempt. Normal cleanup can resume after verification.

**Trust model.** The generated installer and installed script contain a shared bearer token readable by participating users. This identifies an enrolled deployment, not individual computers. A holder can submit false reports and request assignments under another name. Treat reports as untrusted. Restrict access to the GPO and management network. Use inventory or deploy-only mode on networks where clients cannot be trusted. Do not treat group targeting as print authorization.

## Cleanup

- Inventory reports only. Deploy installs assigned queues. Manual also processes approved exact removals. Enforce automatically removes unprotected extras, including future extras, USB and virtual printers. There are no implicit whitelist rules.
- Review Extra printers and add rules before enabling enforcement. Exact protection uses name, driver and port. Wildcards match names, drivers or ports and may be scoped to a computer. Check PDF, OneNote and label printers. Removing a rule may expose matching printers to the next cleanup.
- Cleanup requires active assignments and recent source data. Local removal follows successful replacement verification. User removal also requires a recent matching computer report. No removal is planned for machines with zero assigned queues. A same-name queue with unknown port ownership is retained for investigation. The client checks name, driver, scope and port again before removal.
- To stop changes set Inventory. To uninstall, unlink the GPO, unregister both Trays tasks and remove the Trays folder from Program Files on managed machines. Already installed queues remain.

## Development

Node 24, Express and SQLite. Run npm ci and npm test. For UI development without TLS use a disposable database and loopback only.

```sh
read -rs -p "Temporary password " TRAYS_PASSWORD
export TRAYS_PASSWORD
DB=/tmp/trays-dev.sqlite PORT=1632 TRAYS_URL=http://127.0.0.1:1632 npm start
```

CI builds the Compose project, adds a synthetic queue, checks Avahi, tests the console and installer, and runs a mocked Windows PowerShell deployment.

Based on [chuckcharlie/cups-avahi-airprint](https://github.com/chuckcharlie/cups-avahi-airprint) at 07e2d3c. Original history, license and startup helpers retained. Trays adapts the image to Debian, uses packaged Linux drivers and adds the console, policy engine and Windows client. GPLv3, see LICENSE.
