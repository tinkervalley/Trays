const express = require("express"),
  fs = require("node:fs"),
  crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { plan, key, repairBatch, takeRepairs } = require("./policy"),
  { discover, directory } = require("./integrations");
const app = express(),
  env = process.env,
  origin = new URL(env.TRAYS_URL).origin,
  secure = origin.startsWith("https:");
const token = () => crypto.randomBytes(32).toString("hex");
const hash = (x) => crypto.createHash("sha256").update(x).digest();
const check = (x, y) =>
  typeof x === "string" && crypto.timingSafeEqual(hash(x), hash(y));
function need(b, msg = "Invalid input") {
  if (!b) throw Error(msg);
}
need(env.TRAYS_PASSWORD, "TRAYS_PASSWORD is required");
const password = hash(env.TRAYS_PASSWORD);
delete env.TRAYS_PASSWORD;
process.umask(0o077);
const vaultFile = (env.DB || "/data/trays.sqlite") + ".key";
if (!fs.existsSync(vaultFile))
  fs.writeFileSync(vaultFile, crypto.randomBytes(32), { flag: "wx" });
const vault = fs.readFileSync(vaultFile);
function seal(value) {
  const iv = crypto.randomBytes(12),
    cipher = crypto.createCipheriv("aes-256-gcm", vault, iv);
  return Buffer.concat([
    iv,
    cipher.update(value, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
}
function unseal(value) {
  const b = Buffer.from(value, "base64"),
    cipher = crypto.createDecipheriv("aes-256-gcm", vault, b.subarray(0, 12));
  cipher.setAuthTag(b.subarray(-16));
  return Buffer.concat([
    cipher.update(b.subarray(12, -16)),
    cipher.final(),
  ]).toString();
}
const db = new DatabaseSync(env.DB || "/data/trays.sqlite");
db.exec("create table if not exists config(id integer primary key,data text)");
// Keep the deployment signing key separate from state returned to administrators.
db.exec(
  "CREATE TABLE IF NOT EXISTS mac_signer (id INTEGER PRIMARY KEY, private_key TEXT)",
);
if (!db.prepare("SELECT 1 FROM mac_signer WHERE id=1").get()) {
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  db.prepare("INSERT INTO mac_signer VALUES(1,?)").run(
    seal(privateKey.export({ type: "pkcs8", format: "pem" })),
  );
}
const signingKey = crypto.createPrivateKey(
  unseal(
    db.prepare("SELECT private_key FROM mac_signer WHERE id=1").get()
      .private_key,
  ),
);
const macKey = Buffer.from(
  crypto.createPublicKey(signingKey).export({ format: "jwk" }).x,
  "base64url",
).toString("base64");
const s = JSON.parse(
  db.prepare("select data from config where id=1").get()?.data || "null",
) || {
  interval: 30,
  mode: "Inventory",
  cups: "http://127.0.0.1:631",
  endpoint: "ipp://" + new URL(origin).hostname + ":631",
  queues: [],
  reports: [],
  rules: [],
  events: [],
  groups: [],
  selected: [],
  primary: {},
  agent: token(),
  revision: 1,
};
function save(message, change = false) {
  if (change) s.revision++;
  if (message) s.events.unshift({ at: Date.now(), message });
  s.events.length = Math.min(s.events.length, 500);
  db.prepare("insert or replace into config values(1,?)").run(
    JSON.stringify(s),
  );
}
save();
const attempts = new Map();
// Keep only digests on disk. A new admin password revokes every browser.
db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (id BLOB PRIMARY KEY, state TEXT, state_until INTEGER);
  CREATE TABLE IF NOT EXISTS session_owner (id INTEGER PRIMARY KEY, tag BLOB);
`);
const owner = crypto
  .createHmac("sha256", vault)
  .update("trays-session-owner")
  .update(password)
  .digest();
if (
  !owner.equals(
    db.prepare("SELECT tag FROM session_owner WHERE id=1").get()?.tag ||
      Buffer.alloc(0),
  )
) {
  db.exec("DELETE FROM sessions");
  db.prepare("INSERT OR REPLACE INTO session_owner VALUES(1,?)").run(owner);
}
const forget = db.prepare("DELETE FROM sessions WHERE id=?");
function remember(res, sid) {
  // Renew browser storage on use. No idle or absolute server timeout.
  res.cookie("trays", sid, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    maxAge: 400 * 86400000,
  });
}
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy":
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
  });
  req.sid = req.headers.cookie?.match(
    /(?:^|; )trays=([a-f0-9]{64})(?:;|$)/,
  )?.[1];
  next();
});
app.use(
  express.json({
    limit: "2mb",
    verify(req, _res, buf) {
      if (req.path === "/agent") req.inventoryDigest = hash(buf);
    },
  }),
);
app.use(express.static("public"));
app.get("/icons.js", (_, res) =>
  res.sendFile(__dirname + "/node_modules/lucide/dist/umd/lucide.min.js"),
);
// Windows PowerShell 5.1 supports RSA verification without an extra runtime.
// Keep this key outside the settings object returned by /state.
db.exec(
  "CREATE TABLE IF NOT EXISTS windows_signer (id INTEGER PRIMARY KEY, private_key TEXT)",
);
if (!db.prepare("SELECT 1 FROM windows_signer WHERE id=1").get()) {
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 3072,
  });
  db.prepare("INSERT INTO windows_signer VALUES(1,?)").run(
    seal(privateKey.export({ type: "pkcs8", format: "pem" })),
  );
}
const windowsKey = crypto.createPrivateKey(
  unseal(
    db.prepare("SELECT private_key FROM windows_signer WHERE id=1").get()
      .private_key,
  ),
);
const pub = crypto.createPublicKey(windowsKey).export({ format: "jwk" });
const b64 = (x) => Buffer.from(x, "base64url").toString("base64");
const publicXml =
  "<RSAKeyValue><Modulus>" +
  b64(pub.n) +
  "</Modulus><Exponent>" +
  b64(pub.e) +
  "</Exponent></RSAKeyValue>";
// Both PowerShell entry points ship with the same verifier, including offline installs.
const updateFunctions = fs.readFileSync("windows-update.ps1", "utf8");
function windowsSourceFor(path) {
  return fs
    .readFileSync(path, "utf8")
    .replace("# TRAYS_UPDATE_FUNCTIONS", () => updateFunctions);
}
function windowsScript(source) {
  return source
    .replaceAll("TRAYS_ORIGIN", () => origin)
    .replaceAll("TRAYS_TOKEN", () => s.agent)
    .replaceAll("TRAYS_PUBLIC_KEY", () => publicXml);
}
// Derive the build ID from source before enrollment secrets are substituted.
const windowsSource = windowsSourceFor("sync.ps1");
const agentVersions = {
  Windows: hash(windowsSource).toString("hex").slice(0, 10),
  macOS: fs.readFileSync("macos/VERSION", "utf8").trim(),
};
const windowsClient = Buffer.from(
  windowsScript(windowsSource).replace(
    "TRAYS_AGENT_VERSION",
    agentVersions.Windows,
  ),
);
const digest = hash(windowsClient).toString("base64");
app.post("/windows/agent", (req, res) => {
  if (!check(req.headers.authorization, "Bearer " + s.agent))
    return res.sendStatus(401);
  const { nonce, current } = req.body;
  need(typeof nonce === "string" && /^[a-f0-9]{32}$/.test(nonce));
  const signature = crypto
    .sign(
      "sha256",
      Buffer.from("Trays-Windows-v1:" + nonce + ":" + digest),
      windowsKey,
    )
    .toString("base64");
  res.json({
    digest,
    signature,
    ...(current === digest ? {} : { script: windowsClient.toString("base64") }),
  });
});
// Docker extracts the exact universal executable from the package at build time.
const macBinary = env.TRAYS_MAC_BINARY || __dirname + "/macos/trays-agent";
const agentDigest = fs.existsSync(macBinary)
  ? hash(fs.readFileSync(macBinary)).toString("hex")
  : undefined;
app.get("/mac/agent", (req, res) => {
  if (!check(req.headers.authorization, "Bearer " + s.agent))
    return res.sendStatus(401);
  if (!agentDigest) return res.sendStatus(404);
  res.sendFile(macBinary);
});
app.post("/agent", (req, res) => {
  if (!check(req.headers.authorization, "Bearer " + s.agent))
    return res.sendStatus(401);
  const {
    host,
    scope,
    device,
    printers,
    errors,
    verified,
    revision,
    actions,
    phase,
  } = req.body;
  need(
    /^[a-z0-9_-]{1,63}$/i.test(host) &&
      typeof host === "string" &&
      host !== "__proto__",
  );
  need(scope === "Computer" || /^S-1-[0-9-]+$/.test(scope));
  need(
    Array.isArray(printers) &&
      printers.length <= 1000 &&
      printers.every(
        (p) =>
          ["name", "port", "driver"].every(
            (k) => typeof p[k] === "string" && p[k].length < 2048,
          ) && p.name,
      ),
  );
  need(
    typeof scope === "string" &&
      (phase !== "after" || Number.isInteger(revision)),
  );
  const list = (a) =>
    Array.isArray(a)
      ? a.filter((x) => typeof x === "string").slice(0, 500)
      : [];
  need(phase === "after" || phase === "before");
  const mac = req.body.platform === "macOS";
  if (mac)
    need(
      scope === "Computer" &&
        typeof req.body.nonce === "string" &&
        /^[0-9a-f]{64}$/.test(req.body.nonce),
    );
  const old = s.reports.find((x) => x.host === host && x.scope === scope);
  const platform = mac ? "macOS" : "Windows";
  need(
    !old || (old.platform || "Windows") === platform,
    "Computer name already used on another platform",
  );
  const safeIPP = (value) =>
    typeof value === "string" &&
    value.length < 2048 &&
    /^ipps?:\/\/[^/@?#\s]+\/[^?#\s]*$/i.test(value)
      ? value
      : undefined;
  const c = {
    platform,
    agentVersion:
      typeof req.body.agentVersion === "string" &&
      /^[a-zA-Z0-9.+_-]{1,64}$/.test(req.body.agentVersion)
        ? req.body.agentVersion
        : null,
    host,
    scope,
    device: String(device || "").toLowerCase(),
    user: String(req.body.user || ""),
    printers: printers.map(
      ({ name, driver, port, description, observedUrl, installedUrl }) => ({
        ...(!mac
          ? {
              observedUrl: safeIPP(observedUrl),
              installedUrl: safeIPP(installedUrl),
            }
          : {}),
        ...(mac && typeof description === "string"
          ? { description: description.slice(0, 512) }
          : {}),
        name,
        driver,
        port,
      }),
    ),
    at: Date.now(),
    pending: (old?.pending || []).filter((k) =>
      printers.some((p) => key(p) === k),
    ),
    repairs: old?.repairs || [],
    errors: list(errors),
    actions: list(actions),
    verified: list(verified),
    revision,
  };
  const windowsMachine = !mac && scope === "Computer";
  if (windowsMachine) {
    c.driverPending = old?.driverPending || false;
    c.lastDriverRepair = old?.lastDriverRepair;
    c.driverHealth = old?.driverHealth;
    if (req.body.driverCheck === 1 && phase === "after") {
      const { ippDriver, spooler, driverResult } = req.body;
      c.driverHealth = {
        at: c.at,
        driver: ["Registered", "Missing"].includes(ippDriver)
          ? ippDriver
          : "Unknown",
        spooler: typeof spooler === "string" ? spooler.slice(0, 40) : "Unknown",
      };
      if (["Failed", "Registered", "Already registered"].includes(driverResult))
        c.lastDriverRepair = { at: c.at, result: driverResult };
    }
    if (req.body.inventoryFailed === true) {
      c.printers = old?.printers || [];
      c.pending = old?.pending || [];
      c.verified = [];
    }
  }
  if (phase === "before") c.before = c.printers;
  else c.before = old?.before || [];
  if (old) s.reports.splice(s.reports.indexOf(old), 1);
  s.reports.unshift(c);
  const result = plan(s, c);
  let dispatch = null;
  if (
    !mac &&
    scope === "Computer" &&
    phase === "before" &&
    typeof req.body.repairNonce === "string" &&
    /^[a-f0-9]{32}$/.test(req.body.repairNonce) &&
    (c.repairs.length || c.driverPending)
  ) {
    const previous = c.repairs.length;
    const driverOnly =
      c.driverPending && req.body.driverCheck === 1 && s.mode !== "Inventory";
    const batch = driverOnly
      ? [{ driverOnly: true }]
      : c.driverPending || req.body.inventoryFailed === true
        ? []
        : takeRepairs(s, c, result);
    if (driverOnly) {
      c.driverPending = false;
      dispatch = host + " · IPP driver check and repair sent";
    } else if (previous && !c.repairs.length)
      dispatch =
        host +
        " · Reinstalls sent: " +
        batch.length +
        ", skipped after inventory or assignment changes: " +
        (previous - batch.length);
    if (batch.length) {
      const payload = Buffer.from(JSON.stringify(batch)).toString("base64");
      const message =
        "Trays-Repair-v1:" +
        req.inventoryDigest.toString("base64") +
        ":" +
        payload;
      result.repair = {
        payload,
        signature: crypto
          .sign("sha256", Buffer.from(message), windowsKey)
          .toString("base64"),
      };
      // Keep cleanup separate from this repair pass.
      result.remove = [];
    }
  }
  save(
    phase === "after"
      ? host +
          " · " +
          (c.errors.concat(c.actions).join(" · ").slice(0, 1500) ||
            "Inventory updated")
      : dispatch,
  );
  if (mac) {
    const payload = Buffer.from(
      JSON.stringify({
        ...(phase === "after"
          ? { ok: true, interval: s.interval, revision: s.revision }
          : result),
        nonce: req.body.nonce,
        agentDigest,
      }),
    );
    const sig = crypto.sign(
      null,
      Buffer.concat([req.inventoryDigest, payload]),
      signingKey,
    );
    return res
      .set("X-Trays-Signature", sig.toString("base64"))
      .type("json")
      .send(payload);
  }
  res.json(phase === "after" ? { ok: true } : result);
});
app.use((req, res, next) => {
  if (
    req.method === "POST" &&
    (!req.is("application/json") ||
      req.headers["x-trays"] !== "1" ||
      (req.headers.origin && req.headers.origin !== origin))
  )
    return res.sendStatus(403);
  next();
});
app.post("/login", (req, res) => {
  const recent = (attempts.get(req.ip) || []).filter(
    (t) => Date.now() - t < 60000,
  );
  if (recent.length >= 10)
    return res.status(429).send("Try again in a minute.");
  if (
    req.body.username !== "admin" ||
    typeof req.body.password !== "string" ||
    !crypto.timingSafeEqual(hash(req.body.password), password)
  ) {
    attempts.set(req.ip, [...recent, Date.now()]);
    return res.status(401).send("Check the local admin credentials.");
  }
  const sid = token();
  if (req.sid) forget.run(hash(req.sid));
  db.prepare("INSERT INTO sessions(id) VALUES(?)").run(hash(sid));
  remember(res, sid);
  res.json({});
});
app.use((req, res, next) => {
  if (!req.sid) return res.sendStatus(401);
  req.sessionId = hash(req.sid);
  if (!db.prepare("SELECT 1 FROM sessions WHERE id=?").get(req.sessionId))
    return res.sendStatus(401);
  if (req.path !== "/logout") remember(res, req.sid);
  next();
});
app.post("/logout", (req, res) => {
  forget.run(req.sessionId);
  res
    .clearCookie("trays", { httpOnly: true, sameSite: "lax", secure })
    .json({});
});
app.get("/state", (_, res) => {
  const { agent, secret, groups, reports, ...view } = s;
  res.json({
    ...view,
    origin,
    agentVersions,
    repairBatch: repairBatch(s),
    configured: !!secret,
    groups: groups.map((g) => ({
      id: g.id,
      name: g.displayName,
      count: (g.devices?.length || 0) + (g.users?.length || 0),
    })),
    reports: reports.map((c) => ({ ...c, ...plan(s, c) })),
  });
});
const macPkg = __dirname + "/macos/Trays.pkg";
function macConfig() {
  return Buffer.from(
    JSON.stringify(
      { server: origin, token: s.agent, publicKey: macKey },
      null,
      2,
    ) + "\n",
  );
}
app.get("/mac/Trays.json", (_, res) =>
  res.attachment("Trays.json").send(macConfig()),
);
app.get("/mac/Trays.pkg", (_, res) => res.download(macPkg));
app.get("/mac/Trays.zip", (_, res) => {
  const zip = new (require("yazl").ZipFile)();
  zip.addFile(macPkg, "Trays.pkg", { compress: false });
  zip.addBuffer(macConfig(), "Trays.json", { mode: 0o100600 });
  zip.on("error", () => res.destroy());
  zip.outputStream.pipe(res.attachment("Trays.zip"));
  zip.end();
});
app.get("/install", (req, res) => {
  res
    .attachment("Install-Trays.ps1")
    .send(windowsScript(windowsSourceFor("bootstrap.ps1")));
});
let syncing;
async function sync() {
  if (syncing) return syncing;
  syncing = (async () => {
    const { cups, tenant, client, secret, selected } = s;
    try {
      const rows = await discover(cups);
      if (cups !== s.cups) return;
      const next = rows.map((q) => ({
        ...q,
        target: s.queues.find((x) => x.id === q.id)?.target || [],
      }));
      for (const old of s.queues)
        if (!rows.some((q) => q.id === old.id))
          next.push({ ...old, missing: true });
      const names = next
        .filter((q) => q.target.length)
        .map((q) => q.name.toLowerCase());
      need(
        new Set(names).size === names.length,
        "Duplicate deployed descriptions in CUPS",
      );
      if (JSON.stringify(s.queues) !== JSON.stringify(next)) s.revision++;
      s.queues = next;
      s.lastCups = Date.now();
      s.cupsOK = true;
      s.cupsError = "";
    } catch (e) {
      s.cupsOK = false;
      s.cupsError = e.message;
    }
    save();
    if (secret) {
      try {
        const groups = await directory({
          tenant,
          client,
          secret: unseal(secret),
          selected,
        });
        if (
          client !== s.client ||
          secret !== s.secret ||
          selected !== s.selected
        )
          return;
        if (JSON.stringify(groups) !== JSON.stringify(s.groups)) s.revision++;
        s.groups = groups;
        s.graphOK = true;
        s.lastGraph = Date.now();
        s.graphError = "";
      } catch (e) {
        s.graphOK = false;
        s.graphError = e.message;
      }
      save();
    }
  })().finally(() => (syncing = null));
  return syncing;
}
const redirect = origin + "/consent";
app.get("/consent", async (req, res) => {
  need(
    typeof req.query.state === "string" &&
      db
        .prepare(
          "UPDATE sessions SET state=NULL, state_until=NULL WHERE id=? AND state=? AND state_until>?",
        )
        .run(req.sessionId, req.query.state, Date.now()).changes === 1,
  );
  if (req.query.admin_consent === "True" && req.query.tenant === s.tenant)
    await sync();
  else {
    s.graphError = "Admin consent was not completed.";
    save();
  }
  res.redirect("/#settings");
});
function endpoint(str, schemes) {
  const u = new URL(str);
  need(
    schemes.includes(u.protocol) &&
      u.hostname &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      ["", "/"].includes(u.pathname),
    "Enter a server URL without credentials or a path.",
  );
  return u.protocol + "//" + u.hostname + ":" + (u.port || 631);
}
app.post("/change", async (req, res) => {
  const b = req.body;
  let message;
  switch (b.action) {
    case "sync":
      await sync();
      return res.json({});
    case "settings": {
      const cups = endpoint(b.cups, ["http:", "https:"]),
        out = endpoint(b.endpoint, ["ipp:", "ipps:"]);
      need(
        Number.isInteger(b.interval) && b.interval >= 5 && b.interval <= 1440,
      );
      need(["Inventory", "Deploy", "Manual", "Enforce"].includes(b.mode));
      if (b.mode === "Enforce" && s.mode !== "Enforce")
        need(b.confirm === "ENFORCE");
      if (s.cups !== cups || out !== s.endpoint) {
        s.queues = [];
        s.cupsOK = false;
        s.mode = "Inventory";
      } else s.mode = b.mode;
      Object.assign(s, { cups, endpoint: out, interval: b.interval });
      message = "Deployment settings saved · " + s.mode;
      break;
    }
    case "azure": {
      const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
      need(
        guid.test(b.client) &&
          guid.test(b.tenant) &&
          typeof b.secret === "string" &&
          b.secret.length > 0,
        "Enter both GUIDs and a secret.",
      );
      Object.assign(s, {
        tenant: b.tenant.toLowerCase(),
        client: b.client,
        secret: seal(b.secret),
        graphOK: false,
        groups: [],
        selected: [],
        mode: "Inventory",
      });
      save("Microsoft credentials changed. Review assignments.", true);
      if (!secure) {
        // LAN HTTP origins cannot receive Entra web redirects. Use prior tenant consent.
        await syncing;
        await sync();
        return res.json({});
      }
      const state = token();
      db.prepare("UPDATE sessions SET state=?, state_until=? WHERE id=?").run(
        state,
        Date.now() + 15 * 60000,
        req.sessionId,
      );
      return res.json({
        url:
          "https://login.microsoftonline.com/" +
          s.tenant +
          "/v2.0/adminconsent?" +
          new URLSearchParams({
            client_id: s.client,
            scope: "https://graph.microsoft.com/.default",
            redirect_uri: redirect,
            state,
          }),
      });
    }
    case "groups":
      need(
        Array.isArray(b.ids) &&
          b.ids.every((id) => s.groups.some((g) => g.id === id)),
      );
      need(
        !s.queues.some((q) =>
          q.target.some((id) => id !== "*" && !b.ids.includes(id)),
        ),
        "Unassign affected printers first.",
      );
      s.selected = b.ids;
      s.graphOK = false;
      message = "Group selection changed";
      break;
    case "assign": {
      const q = s.queues.find((x) => x.id === b.id);
      need(
        q &&
          Array.isArray(b.target) &&
          b.target.every((id) => id === "*" || s.selected.includes(id)),
      );
      if (b.target.length)
        need(
          !q.missing &&
            q.shared !== false &&
            !s.queues.some(
              (x) =>
                x !== q &&
                x.target.length &&
                x.name.toLowerCase() === q.name.toLowerCase(),
            ),
          "Check sharing, availability and duplicate descriptions.",
        );
      q.target = b.target;
      message = q.name + " · Assignment updated";
      break;
    }
    case "primary":
      need(
        s.reports.some((c) => c.host === b.host) && typeof b.upn === "string",
      );
      s.primary[b.host] = b.upn.trim().toLowerCase();
      message = b.host + " · Primary user updated";
      break;
    case "allow":
      need(
        ["name", "driver", "port", "exact"].includes(b.field) &&
          typeof b.value === "string" &&
          b.value.trim() &&
          b.value.length < 8192,
      );
      if (b.field === "exact") need(Array.isArray(JSON.parse(b.value)));
      if (b.field !== "exact")
        need(b.value.length <= 250 && b.value.split("*").length <= 3);
      s.rules.push({
        id: token(),
        field: b.field,
        value: b.value,
        host: b.host || "",
      });
      message = "Whitelist rule added";
      break;
    case "revoke":
      s.rules = s.rules.filter((x) => x.id !== b.id);
      message = "Whitelist rule removed";
      break;
    case "driverRepair": {
      const c = s.reports.find(
        (r) =>
          r.host === b.host && r.scope === "Computer" && r.platform !== "macOS",
      );
      need(c, "Select a Windows computer.");
      need(
        b.cancel === true || s.mode !== "Inventory",
        "Inventory mode is read-only.",
      );
      c.driverPending = b.cancel !== true;
      save(
        c.host +
          (c.driverPending
            ? " · IPP driver repair queued"
            : " · IPP driver repair canceled"),
      );
      return res.json({});
    }
    case "reinstall": {
      const rows = repairBatch(s);
      need(
        rows.length && JSON.stringify(rows) === JSON.stringify(b.rows),
        "Inventory changed. Refresh and review the list again.",
      );
      for (const { host, ...target } of rows) {
        const c = s.reports.find(
          (r) => r.host === host && r.scope === "Computer",
        );
        (c.repairs ??= []).push(target);
      }
      save("Windows printer reinstalls queued: " + rows.length);
      return res.json({});
    }
    case "cancelReinstalls": {
      for (const c of s.reports) c.repairs = [];
      save("Canceled all pending Windows printer reinstalls");
      return res.json({});
    }
    case "remove": {
      const c = s.reports.find((x) => x.host === b.host && x.scope === b.scope);
      need(
        c && plan(s, c).extras.some((p) => key(p) === b.key),
        "Refresh inventory first.",
      );
      c.pending = c.pending.filter((k) => k !== b.key);
      if (!b.cancel) c.pending.push(b.key);
      message =
        c.host + (b.cancel ? " · Removal canceled" : " · Removal requested");
      break;
    }
    default:
      throw Error("Unknown action");
  }
  save(message, true);
  if (["settings", "groups"].includes(b.action)) {
    await syncing;
    await sync();
  }
  res.json({});
});
app.use((err, req, res, next) =>
  res.status(400).type("text").send(err.message),
);
const server = require("node:http").createServer(app);
server.listen(Number(env.PORT || 632), env.LISTEN || "127.0.0.1", () =>
  console.log(
    "Trays · " + origin + " · listening on port " + server.address().port,
  ),
);
sync();
setInterval(() => {
  if (Date.now() - (s.lastCups || 0) >= s.interval * 60000) sync();
}, 60000);
