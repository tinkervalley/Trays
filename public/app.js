const $ = (q) => document.querySelector(q),
  root = $("#app"),
  dialog = $("dialog");
const pages = {
  dashboard: ["Dashboard", "layout-dashboard"],
  printers: ["Printers", "printer"],
  computers: ["Computers", "monitor"],
  extras: ["Extra printers", "layers"],
  whitelist: ["Whitelist", "shield-check"],
  deployment: ["Deployment", "rocket"],
  activity: ["Activity", "history"],
  settings: ["Settings", "settings"],
};
const e = (x) =>
  String(x ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const icon = (x) => '<i data-lucide="' + x + '"></i>',
  icons = () => lucide.createIcons();
const pill = (text, type = "") =>
  '<span class="pill ' + type + '">' + e(text) + "</span>";
const btn = (id, text, cls = "", symbol = "") =>
  '<button type="button" class="' +
  cls +
  '" data-do="' +
  id +
  '">' +
  (symbol ? icon(symbol) : "") +
  e(text) +
  "</button>";
const link = (page, text) => '<a href="#' + page + '">' + text + " →</a>";
const input = (name, label, value = "", type = "text", extra = "") =>
  "<label>" +
  label +
  '<input name="' +
  name +
  '" type="' +
  type +
  '" value="' +
  e(value) +
  '" ' +
  extra +
  "></label>";
const form = (id, html, action = "Save changes") =>
  '<form id="' +
  id +
  '">' +
  html +
  '<button class="primary">' +
  e(action) +
  "</button></form>";
const card = (title, body) =>
  '<section class="panel pad"><h2>' + title + "</h2>" + body + "</section>";
const empty = (text, symbol = "inbox") =>
  '<div class="empty">' + icon(symbol) + text + "</div>";
const time = (x) => (x ? new Date(x).toLocaleString() : "Never");
const notice = (text, bad = false) =>
  '<div class="notice ' + (bad ? "bad" : "") + '">' + e(text) + "</div>";
const table = (heads, rows, msg) =>
  rows.length
    ? '<div class="scroll"><table><thead><tr>' +
      heads.map((x) => "<th>" + x + "</th>").join("") +
      "</tr></thead><tbody>" +
      rows
        .map(
          (r) => "<tr>" + r.map((x) => "<td>" + x + "</td>").join("") + "</tr>",
        )
        .join("") +
      "</tbody></table></div>"
    : empty(msg);
const listing = (title, ...args) =>
  '<section class="panel"><div class="heading spread"><h2>' +
  title +
  '</h2><input type="search" placeholder="Filter rows…" aria-label="Filter rows"></div>' +
  table(...args) +
  "</section>";
let s,
  page,
  tab = "GPO",
  hosts,
  extras,
  queues,
  current,
  timer;
async function api(path, data) {
  let r = await fetch(
    "/" + path,
    data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Trays": "1" },
          body: JSON.stringify(data),
        }
      : {},
  );
  if (r.status === 401 && path !== "login") {
    login();
    throw Error("Sign in to continue.");
  }
  if (!r.ok) throw Error(await r.text());
  return r.json();
}
function toast(t) {
  const o = $("output");
  o.textContent = t;
  o.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (o.hidden = true), 5000);
}
function error(err) {
  if (dialog.open) {
    dialog.querySelector(".bad")?.remove();
    dialog.insertAdjacentHTML("afterbegin", notice(err.message, true));
    dialog.scrollTop = 0;
  } else toast(err.message);
}
function login() {
  dialog.close();
  s = null;
  root.innerHTML =
    '<div class="login">' +
    brand +
    card(
      "Administrator sign in",
      "<p>Use your local Trays account.</p>" +
        form(
          "login",
          input("username", "Username", "admin") +
            input("password", "Password", "", "password", "required"),
          "Sign in",
        ),
    ) +
    "</div>";
  icons();
}
const brand =
  '<div class="brand"><img src="/trays.svg" width="36" height="36" alt="">Trays</div>';
async function load() {
  s = await api("state");
  hosts = [...new Set(s.reports.map((c) => c.host))];
  queues = s.queues.filter((q) => q.target.length);
  extras = s.reports.flatMap((c) =>
    c.extras.map((p) => ({
      c,
      p,
      key: JSON.stringify(
        [p.name, p.driver, p.port].map((v) => v.toLowerCase()),
      ),
    })),
  );
  render();
}
async function change(action, data = {}) {
  const r = await api("change", { action, ...data });
  if (r.url) {
    location.assign(r.url);
    return;
  }
  dialog.close();
  await load();
  toast(
    action === "sync"
      ? s.cupsError || s.graphError || "Sync completed"
      : "Changes saved",
  );
}
function show(title, body) {
  dialog.innerHTML =
    '<div class="spread"><h2>' +
    e(title) +
    "</h2>" +
    btn("close", "Close", "", "x") +
    "</div>" +
    body;
  if (!dialog.open) dialog.showModal();
  icons();
}
const scope = (c) => (c.scope === "Computer" ? "Computer" : c.user);
const overdue = (c) => Date.now() - c.at >= 7 * 24 * 60 * 60 * 1000;
const status = (c) =>
  c.errors.length
    ? pill("Needs attention", "bad")
    : overdue(c)
      ? pill("Overdue", "warn")
      : c.remove.length
        ? pill("Cleanup pending", "warn")
        : s.mode === "Inventory"
          ? pill("Inventory only")
          : c.scope === "Computer" &&
              c.assigned.some((q) => !c.verified.includes(q.url))
            ? pill("Verification pending", "warn")
            : pill("Reported", "good");
function reportsFor(host) {
  const all = s.reports.filter((c) => c.host === host);
  return {
    machine: all.find((c) => c.scope === "Computer"),
    users: all.filter((c) => c.scope !== "Computer"),
    all,
  };
}
function computerUsers(host, users) {
  // Reports are newest first. Keep the domain to distinguish local accounts.
  const names = new Map();
  for (const report of users) {
    const name = report.user?.trim();
    if (name && !names.has(name.toLowerCase()))
      names.set(name.toLowerCase(), name);
  }
  if (!names.size && !s.primary[host]) return "—";
  return (
    '<div class="computer-users">' +
    [...names.values()].map(e).join("<br>") +
    (!names.size ? "Primary · " + e(s.primary[host]) : "") +
    "</div>"
  );
}
function agentLabel(c) {
  if (!c || c.agentVersion === undefined) return "Not reported";
  const expected = s.agentVersions[c.platform || "Windows"];
  const version = c.agentVersion;
  const label = !version
    ? "Legacy"
    : version === expected
      ? "Current"
      : "Update available";
  return (
    (version ? e(version) + "<br>" : "") +
    '<span title="Server version · ' +
    e(expected) +
    '">' +
    pill(label, label === "Current" ? "good" : "warn") +
    "</span>"
  );
}
function computers(limit) {
  return table(
    [
      "Computer",
      "Users",
      "Agent version",
      "Verified",
      "Extras",
      "Computer report",
      "Status",
    ],
    hosts.slice(0, limit).map((host, i) => {
      const { machine, users, all } = reportsFor(host);
      return [
        btn("host:" + i, host) +
          "<small>" +
          e(machine?.platform || "Windows") +
          "</small>",
        computerUsers(host, users),
        agentLabel(machine),
        machine
          ? machine.assigned.filter((q) => machine.verified.includes(q.url))
              .length +
            " / " +
            machine.assigned.length
          : "—",
        all.reduce((sum, c) => sum + c.extras.length, 0),
        machine ? time(machine.at) : "Waiting",
        (machine ? status(machine) : pill("User only", "warn")) +
          (users.some((c) => c.errors.length)
            ? "<small>User issue</small>"
            : users.some((c) => c.remove.length)
              ? "<small>User cleanup pending</small>"
              : ""),
      ];
    }),
    "No client reports yet. " + link("deployment", "Set up clients"),
  );
}
function activity(n) {
  return (
    s.events
      .slice(0, n)
      .map(
        (x) =>
          '<div class="line">' +
          e(x.message) +
          "<small>" +
          time(x.at) +
          "</small></div>",
      )
      .join("") ||
    empty("Deployment changes and client reports will appear here.", "history")
  );
}
function dashboard() {
  const counts = [hosts.length, queues.length, extras.length, s.rules.length];
  const steps = [
    ["settings", "Connect to CUPS", s.cupsOK],
    ["printers", "Choose shared print queues", queues.length],
    ["deployment", "Install a deployment client", hosts.length],
    ["settings", "Switch from inventory to deployment", s.mode !== "Inventory"],
  ];
  const computersOnly = s.reports.filter((c) => c.scope === "Computer"),
    ok = computersOnly.filter((c) => !c.errors.length && !overdue(c));
  return (
    '<div class="metrics">' +
    ["computers", "printers", "extras", "whitelist"]
      .map(
        (k, i) =>
          '<a href="#' +
          k +
          '"><span class="metric">' +
          icon(pages[k][1]) +
          ["Computers", "Assigned queues", "Extra printers", "Whitelist rules"][
            i
          ] +
          "</span><strong>" +
          counts[i] +
          "</strong></a>",
      )
      .join("") +
    '</div><div class="grid">' +
    card(
      hosts.length ? "Computer check-ins" : "Set up Trays",
      hosts.length
        ? "<p>Reports without errors in the last 7 days</p><h1>" +
            ok.length +
            " / " +
            computersOnly.length +
            '</h1><div class="progress">' +
            computersOnly
              .map(
                (c) =>
                  '<i class="' + (ok.includes(c) ? "" : "issue") + '"></i>',
              )
              .join("") +
            "</div>" +
            link("computers", "Review computers")
        : steps
            .map(
              ([k, t, done]) =>
                '<div class="line spread"><span class="row">' +
                icon(done ? "circle-check" : "circle") +
                t +
                "</span>" +
                link(k, done ? "Review" : "Open") +
                "</div>",
            )
            .join(""),
    ) +
    card("Recent activity", activity(3) + link("activity", "View activity")) +
    '</div><section class="panel"><div class="heading spread"><h2>Latest reports</h2>' +
    link("computers", "View all") +
    "</div>" +
    computers(6) +
    "</section>"
  );
}
function printers() {
  return (
    '<p>Shared queues use the CUPS description as their Windows name.</p><a class="button" target="_blank" rel="noopener" href="' +
    e(s.endpoint.replace(/^ipp/, "http")) +
    '/admin/">Open CUPS administration ↗</a>' +
    listing(
      "Print queues",
      ["Printer", "State", "Assignment", ""],
      s.queues.map((q, i) => [
        e(q.name) + "<small>" + e(q.id) + "</small>",
        pill(
          q.missing
            ? "Missing"
            : q.shared === false
              ? "Private"
              : q.status || "Unknown",
          q.missing || !q.shared ? "warn" : "good",
        ),
        q.target
          .map((id) =>
            id === "*"
              ? "Everyone"
              : e(
                  s.groups.find((g) => g.id === id)?.name ||
                    "Group unavailable",
                ),
          )
          .join(", ") || "Disabled",
        btn("queue:" + i, "Assign"),
      ]),
      "No queues discovered. Add a shared printer in CUPS and sync again.",
    )
  );
}
function extraPage() {
  const grouped = [...new Set(extras.map((x) => x.key))];
  return (
    "<p>Review unassigned queues across computers and signed-in users. Exact rules match name, driver and port.</p>" +
    listing(
      "Unassigned printers",
      ["Printer", "Driver", "Port", "Reports", ""],
      grouped.map((k) => {
        const i = extras.findIndex((x) => x.key === k),
          { p } = extras[i];
        return [
          e(p.name),
          e(p.driver),
          e(p.port),
          extras.filter((x) => x.key === k).length,
          btn("review:" + i, "Review") + " " + btn("allow:" + i, "Whitelist"),
        ];
      }),
      "No extra printers reported.",
    )
  );
}
function whitelist() {
  return (
    btn("rule", "New rule", "primary", "plus") +
    listing(
      "Preserved printers",
      ["Match", "Value", "Computer", ""],
      s.rules.map((w, i) => [
        e(w.field),
        e(w.value),
        e(w.host || "All"),
        btn("revoke:" + i, "Revoke", "danger"),
      ]),
      "No rules yet. Add a rule or whitelist an extra printer.",
    )
  );
}
function deployment() {
  const tabs = ["GPO", "Windows", "macOS"];
  const bar =
    '<div class="tabs">' +
    tabs.map((t) => btn("tab:" + t, t, t === tab ? "active" : "")).join("") +
    "</div>";
  if (tab === "GPO")
    return (
      bar +
      card(
        "Windows Group Policy",
        "<p>Install the startup script once. The startup script checks for signed agent updates at boot. The SYSTEM task also checks every 30 minutes. Both tasks use the same local copy and check printer assignments every " +
          s.interval +
          " minutes.</p>" +
          '<a class="button primary" href="/install">' +
          icon("download") +
          "Download Install-Trays.ps1</a>" +
          "<p>Replacing an older embedded script? Replace it once in the GPO. If your GPO already downloads the agent, run it once more to enable automatic updates without future restarts.</p>" +
          "<ol><li>Confirm that clients can reach <code>" +
          e(s.origin) +
          "</code> and <code>" +
          e(s.endpoint) +
          "</code>.</li><li>In Group Policy Management, create a GPO named Trays and link it to the pilot computer OU.</li><li>Edit <b>Computer Configuration → Policies → Windows Settings → Scripts → Startup → PowerShell Scripts</b>.</li><li>Choose Show Files, copy Install-Trays.ps1 there and add it with no parameters. Restrict write access to administrators. Sign it if your execution policy requires it.</li><li>Restart a pilot PC and sign in. Check Task Scheduler for Trays - Computer and Trays - User, then check " +
          link("computers", "Reports") +
          ".</li></ol>" +
          notice(
            "The script contains a shared reporting token. Limit read access to intended clients. Group assignments install machine-wide.",
          ),
      )
    );
  const mac = tab === "macOS";
  return (
    bar +
    (mac
      ? card(
          "Automatic Mac deployment",
          "<p>Install once on an Apple silicon or Intel Mac running macOS 13 or later. Trays checks for assigned printers at startup and every " +
            s.interval +
            " minutes. Each successful sync also checks this server for agent updates. Macs running a version earlier than 1.1.0 need this installer once to enable updates.</p>" +
            '<div class="actions"><a class="button primary" href="/mac/Trays.zip">' +
            icon("download") +
            'Download Mac setup (.zip)</a><a class="button" href="/mac/Trays.pkg">Package only</a><a class="button" href="/mac/Trays.json">Configuration only</a></div>' +
            "<ol><li>Unzip the download. Keep <code>Trays.pkg</code> and <code>Trays.json</code> together. The configuration points to <code>" +
            e(s.origin) +
            "</code>.</li><li>From that folder in Terminal, install the unsigned package as an administrator.</li></ol><pre>sudo /usr/sbin/installer -pkg ./Trays.pkg -target /</pre>" +
            "<p>Check " +
            link("computers", "Computers") +
            " for the first report. Everyone and primary user group assignments apply to the entire Mac.</p>" +
            notice(
              "Current policy: " +
                s.mode +
                ". Review cleanup rules before enrollment. Treat the ZIP and JSON as private. Only install from a trusted source.",
            ) +
            "<details><summary>Managed deployment</summary><p>Stage Trays.json as /Library/Managed Preferences/com.tinkervalley.trays.json before deploying Trays.pkg. Sign the package if required by your management system.</p></details>",
        )
      : "") +
    card(
      "Manual installation on " + tab,
      "<p>Choose the appropriate queue. Run the command in " +
        (mac ? "Terminal" : "an elevated Windows PowerShell window") +
        ". Manual installations do not send inventory.</p>" +
        s.queues
          .filter((q) => !q.missing && q.shared !== false)
          .map((q) => {
            const url = s.endpoint + "/printers/" + q.id;
            const cmd = mac
              ? "sudo lpadmin -p " +
                q.id +
                " -D '" +
                q.name.replaceAll("'", "'\\''") +
                "' -E -v '" +
                url +
                "' -m everywhere"
              : "Add-Printer -Name '" +
                q.name.replaceAll("'", "''") +
                "' -IppURL '" +
                url +
                "'";
            return "<h3>" + e(q.name) + "</h3><pre>" + e(cmd) + "</pre>";
          })
          .join("") +
        (mac
          ? "<p>Alternatively, open System Settings → Printers & Scanners → Add Printer and select the advertised AirPrint queue.</p>"
          : "") +
        (!s.queues.length ? empty("Sync shared queues first.") : ""),
    )
  );
}
const checks = (groups, selected) =>
  groups
    .map(
      (g) =>
        '<label class="check"><input type="checkbox" name="ids" value="' +
        e(g.id) +
        '" ' +
        (selected.includes(g.id) ? "checked" : "") +
        ">" +
        e(g.name) +
        (selected.includes(g.id) ? " · " + g.count : "") +
        "</label>",
    )
    .join("");
function settings() {
  return (
    '<div class="grid">' +
    card(
      "Print server",
      form(
        "settings",
        input("cups", "CUPS discovery URL", s.cups, "url") +
          "<small>Built in · http://127.0.0.1:631</small>" +
          input("endpoint", "Client-facing IPP server", s.endpoint) +
          "<small>Use a DNS name reachable from every PC. Changing either server resets queue assignments and pauses deployment.</small>" +
          input(
            "interval",
            "Sync interval in minutes",
            s.interval,
            "number",
            "min=5 max=1440 required",
          ) +
          '<label>Cleanup mode<select name="mode">' +
          ["Inventory", "Deploy", "Manual", "Enforce"]
            .map(
              (x, i) =>
                '<option value="' +
                x +
                '" ' +
                (s.mode === x ? "selected" : "") +
                ">" +
                [
                  "Inventory only",
                  "Deploy only",
                  "Deploy and remove approved extras",
                  "Enforce whitelist",
                ][i] +
                "</option>",
            )
            .join("") +
          "</select></label>" +
          notice(
            extras.length +
              " extra installations detected. Enforce removes all unprotected extras after replacement checks.",
          ),
      ),
    ) +
    card(
      "Connections",
      "<p>Trays · " +
        e(s.origin) +
        '</p><div class="line">CUPS ' +
        pill(
          s.cupsOK ? "Connected" : "Check settings",
          s.cupsOK ? "good" : "warn",
        ) +
        "<small>Last sync · " +
        time(s.lastCups) +
        '</small></div><div class="line">Microsoft 365 ' +
        pill(
          s.graphOK ? "Connected" : s.configured ? "Check consent" : "Optional",
        ) +
        "<small>Last sync · " +
        time(s.lastGraph) +
        "</small></div>" +
        btn("sync", "Sync now", "", "refresh-cw"),
    ) +
    "</div>" +
    card(
      "Microsoft 365",
      "<p>Register a single-tenant application in Microsoft Entra. Add Graph application permissions GroupMember.Read.All, User.Read.All and Device.Read.All.</p>" +
        (s.origin.startsWith("https:")
          ? "<p>Set the web redirect URI to</p><pre>" +
            e(s.origin) +
            "/consent</pre><p>Sign in with a tenant administrator to grant consent.</p>"
          : "<p>In Entra, open App registrations → your application → API permissions → Grant admin consent. No redirect URI is needed. HTTP sends the secret in clear text. Use a trusted network or a reverse proxy.</p>") +
        "<p>Connecting new credentials resets group selection and returns to inventory mode.</p>" +
        form(
          "azure",
          input("tenant", "Tenant ID", s.tenant) +
            input("client", "Client ID", s.client) +
            input(
              "secret",
              "Client secret",
              "",
              "password",
              'required autocomplete="new-password"',
            ),
          s.origin.startsWith("https:")
            ? "Connect with Microsoft"
            : "Save and sync groups",
        ),
    ) +
    (s.configured
      ? card(
          "Sync groups",
          form(
            "groups",
            checks(s.groups, s.selected) ||
              "No groups loaded. Check consent and sync again.",
            "Sync selected groups",
          ),
        )
      : "")
  );
}
function repairPanel() {
  const pending = s.reports.reduce((n, c) => n + (c.repairs?.length || 0), 0);
  return card(
    "Windows printer repair",
    "<p>Reinstall assigned, unverified Microsoft IPP printers once at the next computer sync. Verified, whitelisted and extra printers are excluded.</p>" +
      '<div class="actions">' +
      (s.repairBatch.length
        ? btn(
            "reviewReinstalls",
            "Reinstall unverified printers (" + s.repairBatch.length + ")",
            "",
            "refresh-cw",
          )
        : "<small>" +
          (s.mode === "Inventory"
            ? "Inventory mode prevents repair."
            : "No eligible printers in completed reports.") +
          "</small>") +
      (pending
        ? btn("cancelReinstalls", "Cancel pending reinstalls (" + pending + ")")
        : "") +
      "</div>" +
      (pending
        ? "<small>Waiting for the updated Windows agent and an eligible sync. Offline PCs stay queued.</small>"
        : ""),
  );
}
function render() {
  page = location.hash.slice(1);
  if (!Object.hasOwn(pages, page)) page = "dashboard";
  const body = {
    dashboard,
    printers,
    computers: () =>
      repairPanel() +
      '<section class="panel"><div class="heading spread"><h2>Computer inventory</h2><input type="search" aria-label="Filter reports" placeholder="Find a computer or user…"></div>' +
      computers() +
      "</section>",
    extras: extraPage,
    whitelist,
    deployment,
    activity: () => card("Recent events", activity(500)),
    settings,
  }[page]();
  root.innerHTML =
    "<aside>" +
    brand +
    "<nav>" +
    Object.entries(pages)
      .map(
        ([k, [name, i]]) =>
          '<a href="#' +
          k +
          '" class="' +
          (page === k ? "active" : "") +
          '">' +
          icon(i) +
          name +
          "</a>",
      )
      .join("") +
    "</nav><footer>" +
    btn("logout", "Sign out", "", "log-out") +
    '</footer></aside><main><header><span class="row">' +
    icon("server") +
    " " +
    e(new URL(s.endpoint).hostname) +
    " " +
    pill(
      s.cupsOK ? "CUPS online" : "CUPS offline",
      s.cupsOK ? "good" : "warn",
    ) +
    '</span><span class="row">' +
    icon("circle-user") +
    ' Local admin</span></header><article><div class="spread"><div><h1>' +
    pages[page][0] +
    '</h1><span class="muted">' +
    e(s.mode) +
    " mode · Every " +
    s.interval +
    " minutes</span></div>" +
    btn("sync", "Sync now", "primary", "refresh-cw") +
    "</div>" +
    (s.cupsError
      ? notice(
          "CUPS · " + s.cupsError + ". Check the discovery URL in Settings.",
          true,
        )
      : "") +
    (s.graphError ? notice(s.graphError, true) : "") +
    body +
    "</article></main>";
  icons();
}
function cleanupText(c) {
  if (s.mode === "Inventory")
    return "Inventory only. No printers will be installed or removed.";
  if (s.mode === "Deploy")
    return "Deploy only. Removal is off. Choose Manual or Enforce in Settings for cleanup.";
  if (c.blocks.length) return "Cleanup paused · " + c.blocks.join(" · ");
  if (c.errors.length)
    return "Last run reported errors. Cleanup requires successful verification on the next run.";
  if (c.remove.length)
    return (
      "Pending removal after verification · " +
      c.remove.map((p) => p.name).join(", ")
    );
  return c.extras.length && s.mode === "Manual"
    ? "No removals requested. Review Extra printers to select old copies."
    : "No removals pending.";
}
function driverPanel(c) {
  const h = c.driverHealth,
    last = c.lastDriverRepair;
  return (
    '<div class="line"><div class="spread"><b>Microsoft IPP Class Driver</b>' +
    pill(
      h?.driver || "Not reported",
      h?.driver === "Registered" ? "good" : "warn",
    ) +
    "</div><small>Print Spooler · " +
    e(h?.spooler || "Not reported") +
    (h ? " · Checked " + time(h.at) : "") +
    "</small><small>Last repair · " +
    (last ? e(last.result) + " · " + time(last.at) : "No result yet") +
    "</small>" +
    (c.driverPending
      ? notice(
          "Queued for the next updated SYSTEM sync outside Inventory mode.",
        ) + btn("cancelDriver", "Cancel driver repair")
      : s.mode === "Inventory"
        ? "<small>Inventory mode is read-only.</small>"
        : '<div class="actions">' +
          btn("driverRepair", "Repair IPP driver on next sync", "", "wrench") +
          "</div>") +
    "</div>"
  );
}
function scopeDetails(c) {
  const computer = c.scope === "Computer",
    windows = computer && c.platform !== "macOS";
  const legacy = c.errors.filter((x) =>
    /Property Managed does not exist/i.test(x),
  );
  const errors = legacy.length
    ? notice(
        "The older Windows client could not save or read the printer's installation address. The queue may already exist. Update Install-Trays.ps1 in the startup GPO and let this PC check in again.",
        true,
      ) +
      "<details><summary>Technical details (" +
      legacy.length +
      ")</summary>" +
      legacy.map((x) => "<p>" + e(x) + "</p>").join("") +
      "</details>"
    : "";
  return (
    '<section class="report"><div class="spread"><h3>' +
    e(computer ? "Computer printers" : c.user || c.scope) +
    "</h3>" +
    status(c) +
    "</div><small>Last report · " +
    time(c.at) +
    "</small>" +
    (computer
      ? "<small>Agent · " +
        e(
          c.agentVersion ||
            (c.agentVersion === null ? "Legacy" : "Not reported"),
        ) +
        " · Server version · " +
        e(s.agentVersions[c.platform || "Windows"]) +
        "</small>"
      : "") +
    (windows ? driverPanel(c) : "") +
    errors +
    (c.repairs?.length
      ? notice("Reinstall pending: " + c.repairs.map((r) => r.name).join(", "))
      : "") +
    (windows &&
    c.errors.some((x) => /Trays has no installation record/i.test(x))
      ? notice(
          "The printer exists, but its port alone cannot confirm the destination. An older agent may have installed it without saving the address. Check a test job in CUPS. Use Windows printer repair on the Computers page to review and queue a reinstall.",
          true,
        )
      : "") +
    c.errors
      .filter((x) => !legacy.includes(x))
      .map((x) => notice(x, true))
      .join("") +
    notice(cleanupText(c)) +
    (computer && c.assigned.length
      ? "<h3>Assigned IPP printers</h3>" +
        c.assigned
          .map((q) => {
            const verified = c.verified.includes(q.url);
            const p =
              windows &&
              c.printers.find(
                (x) => x.name.toLowerCase() === q.name.toLowerCase(),
              );
            const label = verified
              ? pill("Verified", "good")
              : windows && !p
                ? pill("Missing", "warn")
                : pill("Not verified", "warn");
            return (
              '<div class="line"><div class="spread"><b>' +
              e(q.name) +
              "</b>" +
              label +
              "</div><small>Configured IPP address</small><code>" +
              e(q.url) +
              "</code>" +
              (p
                ? addressDetails(p) ||
                  "<small>Windows IPP address unavailable. The queue name alone cannot confirm its destination.</small>"
                : "") +
              "</div>"
            );
          })
          .join("")
      : "") +
    "<h3>Installed printers · " +
    c.printers.length +
    "</h3>" +
    table(
      ["Printer", "Driver and port", "Status"],
      c.printers.map((p) => [
        e(p.name) +
          (p.description ? "<small>" + e(p.description) + "</small>" : ""),
        e(p.driver) +
          "<small>" +
          e(p.port) +
          "</small>" +
          (windows &&
          !c.assigned.some((q) => q.name.toLowerCase() === p.name.toLowerCase())
            ? addressDetails(p)
            : ""),
        c.allowed.some((x) => x.name === p.name)
          ? pill("Whitelisted")
          : c.extras.some((x) => x.name === p.name)
            ? pill("Extra", "warn")
            : pill(windows ? "Assigned name" : "Assigned queue"),
      ]),
      "No printers reported.",
    ) +
    "<details><summary>Before last run</summary>" +
    table(
      ["Printer", "Port"],
      (c.before || []).map((p) => [e(p.name), e(p.port)]),
      "No previous inventory.",
    ) +
    "</details></section>"
  );
}
function addressDetails(p) {
  const url = p.observedUrl || (/^ipps?:\/\//i.test(p.port) ? p.port : "");
  return (
    (url
      ? "<small>Reported by Windows</small><code>" + e(url) + "</code>"
      : "") +
    (p.installedUrl
      ? "<small>Recorded by Trays at installation</small><code>" +
        e(p.installedUrl) +
        "</code>"
      : "")
  );
}
function inspect(host) {
  const { machine, users } = reportsFor(host);
  current = machine || users[0];
  show(
    host,
    (machine
      ? scopeDetails(machine)
      : notice("No computer inventory yet. Waiting for the SYSTEM task.")) +
      (users.length
        ? "<h2>User connections</h2>" + users.map(scopeDetails).join("")
        : machine?.platform === "macOS"
          ? ""
          : notice(
              "No user report yet. The Windows user task runs at sign-in.",
            )) +
      form(
        "primary",
        input(
          "upn",
          "Primary Microsoft 365 user (UPN)",
          s.primary[host] || "",
        ) +
          "<small>Queues assigned to this user install for everyone on this computer.</small>",
        "Save primary user",
      ),
  );
}
function review(i) {
  const item = extras[i];
  show(
    item.p.name,
    notice(
      "Manual removals run in Manual or Enforce mode. In Enforce mode every eligible extra is removed.",
    ) +
      table(
        ["Computer", "Scope", "Next action"],
        extras.flatMap(({ c, key }, j) =>
          key === item.key
            ? [
                [
                  e(c.host),
                  e(scope(c)),
                  c.remove.length && s.mode === "Enforce"
                    ? "Enforced"
                    : btn(
                        "remove:" + j,
                        c.pending.includes(key)
                          ? "Cancel request"
                          : "Request removal",
                        "danger",
                      ),
                ],
              ]
            : [],
        ),
        "",
      ),
  );
}
document.addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-do]");
  if (!b) return;
  const [a, i] = b.dataset.do.split(":");
  b.disabled = true;
  try {
    switch (a) {
      case "logout":
        await api("logout", {});
        login();
        break;
      case "sync":
        b.textContent = "Syncing…";
        await change("sync");
        break;
      case "tab":
        tab = i;
        render();
        break;
      case "close":
        dialog.close();
        break;
      case "host":
        inspect(hosts[i]);
        break;
      case "queue": {
        current = s.queues[i];
        show(
          current.name,
          "<p>" +
            e(s.endpoint + "/printers/" + current.id) +
            "</p>" +
            notice(
              "Group assignments match Entra device IDs or the configured primary user. Queues are available to all users of a matching PC.",
            ) +
            form(
              "assign",
              '<label>Deploy to<select name="audience">' +
                ["Disabled", "Everyone", "Groups"]
                  .map(
                    (x, j) =>
                      "<option " +
                      (j ===
                      (!current.target.length
                        ? 0
                        : current.target.includes("*")
                          ? 1
                          : 2)
                        ? "selected"
                        : "") +
                      ">" +
                      x +
                      "</option>",
                  )
                  .join("") +
                "</select></label>" +
                (checks(
                  s.groups.filter((g) => s.selected.includes(g.id)),
                  current.target,
                ) ||
                  "Select Microsoft groups in Settings to enable group targeting."),
            ),
        );
        break;
      }
      case "driverRepair":
      case "cancelDriver":
        if (
          a === "cancelDriver" ||
          confirm(
            "Check the Microsoft IPP Class Driver on " +
              current.host +
              " and register it if missing? This will not replace an existing driver or restart the spooler.",
          )
        )
          await change("driverRepair", {
            host: current.host,
            cancel: a === "cancelDriver",
          });
        break;
      case "reviewReinstalls":
        show(
          "Reinstall unverified printers?",
          notice(
            "This removes and recreates each listed queue once. Preferences may reset. If installation fails, the printer may be unavailable until a later sync. Shared queues and queues with pending jobs are skipped.",
            true,
          ) +
            "<p>All computers are included, regardless of the search filter. Review cleanup rules before continuing. Normal cleanup can resume after verification.</p>" +
            table(
              ["Computer", "Printer", "Current port", "New destination"],
              s.repairBatch.map((r) => [
                e(r.host),
                e(r.name),
                e(r.port),
                e(r.url),
              ]),
              "",
            ) +
            '<div class="actions">' +
            btn(
              "reinstall",
              "Queue " + s.repairBatch.length + " reinstalls",
              "primary",
            ) +
            btn("close", "Cancel") +
            "</div>",
        );
        break;
      case "reinstall":
        await change("reinstall", { rows: s.repairBatch });
        break;
      case "cancelReinstalls":
        if (confirm("Cancel all reinstalls that have not yet been sent?"))
          await change("cancelReinstalls");
        break;
      case "review":
        review(i);
        break;
      case "remove": {
        const { c, key } = extras[i];
        await change("remove", {
          host: c.host,
          scope: c.scope,
          key,
          cancel: c.pending.includes(key),
        });
        break;
      }
      case "rule":
        show(
          "Add whitelist rule",
          form(
            "allow",
            '<label>Match<select name="field"><option value="name">Printer name</option><option value="port">Port</option><option value="driver">Driver</option></select></label>' +
              input(
                "value",
                "Value · use * as a wildcard",
                "",
                "text",
                "required",
              ) +
              input("host", "Computer name · leave empty for all"),
          ),
        );
        break;
      case "allow":
        await change("allow", { field: "exact", value: extras[i].key });
        break;
      case "revoke":
        if (
          confirm(
            "Remove this protection? Enforcement may delete matching printers.",
          )
        )
          await change("revoke", { id: s.rules[i].id });
        break;
    }
  } catch (err) {
    error(err);
  } finally {
    b.disabled = false;
  }
});
document.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target,
    d = new FormData(f),
    b = Object.fromEntries(d),
    ids = d.getAll("ids");
  const button = f.querySelector("button");
  button.disabled = true;
  try {
    if (f.id === "login") {
      await api("login", b);
      await load();
      return;
    }
    if (f.id === "settings") {
      b.interval = Number(b.interval);
      if (
        (b.cups !== s.cups || b.endpoint !== s.endpoint) &&
        !confirm("Reset assignments and return to inventory mode?")
      )
        return;
      if (b.mode === "Enforce" && s.mode !== "Enforce") {
        b.confirm = prompt(
          "Review Extra printers first. " +
            extras.length +
            " current extras and future extras may be deleted. Type ENFORCE to continue.",
        );
        if (b.confirm !== "ENFORCE") return;
      }
    }
    if (f.id === "assign") {
      if (b.audience === "Groups" && !ids.length)
        throw Error("Select at least one group.");
      b.target =
        b.audience === "Everyone" ? ["*"] : b.audience === "Groups" ? ids : [];
      b.id = current.id;
    }
    if (f.id === "primary") b.host = current.host;
    if (f.id === "groups") b.ids = ids;
    if (f.id === "allow") b.host = b.host.trim().toUpperCase();
    await change(f.id, b);
  } catch (err) {
    error(err);
  } finally {
    button.disabled = false;
  }
});
document.addEventListener("input", (ev) => {
  if (ev.target.type === "search")
    for (const tr of ev.target.closest("section").querySelectorAll("tbody tr"))
      tr.hidden = !tr.textContent
        .toLowerCase()
        .includes(ev.target.value.toLowerCase());
});
window.onhashchange = () => {
  dialog.close();
  if (s) load().catch(error);
};
load().catch((err) => {
  if (!$("#login")) error(err);
});
