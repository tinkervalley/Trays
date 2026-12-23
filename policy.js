const key = (p) =>
  JSON.stringify([p.name, p.driver, p.port].map((x) => x.toLowerCase()));
function matches(p, w, host) {
  if (w.host && host !== w.host) return false;
  const pattern = w.value
    .split("*")
    .map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return w.field === "exact"
    ? key(p) === w.value
    : new RegExp("^" + pattern + "$", "i").test(p[w.field]);
}
// macOS often creates a local queue name from the human-readable description.
// Match an existing connection even if the Mac prefers IPPS or omits port 631.
function cupsAddress(raw) {
  try {
    const u = new URL(raw);
    if (
      !["ipp:", "ipps:"].includes(u.protocol) ||
      !/^\/printers\/[a-z0-9_.-]+$/i.test(u.pathname)
    )
      return null;
    return (
      u.hostname.toLowerCase() +
      ":" +
      (u.port || 631) +
      u.pathname.toLowerCase()
    );
  } catch {
    return null;
  }
}
function plan(s, c) {
  const computer = c.scope === "Computer",
    assigned = [],
    blocks = [];
  const enabled = s.queues.filter((q) => q.target.length);
  if (!s.cupsOK || Date.now() - s.lastCups > s.interval * 120000)
    blocks.push("CUPS sync required");
  if (!enabled.length) blocks.push("No active assignments");
  for (const q of enabled) {
    if (q.missing || q.shared === false || q.status === "Stopped")
      blocks.push(q.id + " unavailable");
    if (q.target.includes("*")) assigned.push(q);
    else {
      if (
        !s.graphOK ||
        Date.now() - s.lastGraph > s.interval * 120000 ||
        q.target.some((id) => !s.selected.includes(id))
      )
        blocks.push("Directory refresh required");
      if (!c.device && !s.primary[c.host])
        blocks.push("No device ID or primary user");
      if (
        q.target.some((id) => {
          let g = s.groups.find((x) => x.id === id);
          return (
            g?.devices?.includes(c.device) ||
            g?.users?.includes(s.primary[c.host])
          );
        })
      )
        assigned.push(q);
    }
  }
  const desired = assigned.map((q) => ({
    name: q.name,
    url: s.endpoint + "/printers/" + encodeURIComponent(q.id),
  }));
  const extras = [],
    allowed = [],
    remove = [];
  const mac = c.platform === "macOS";
  for (const p of c.printers) {
    if (
      mac &&
      desired.some(
        (q) =>
          cupsAddress(p.port) && cupsAddress(p.port) === cupsAddress(q.url),
      )
    )
      continue;
    if (
      !mac &&
      enabled.some(
        (q) =>
          q.name.toLowerCase() === p.name.toLowerCase() &&
          (!computer || assigned.includes(q)),
      )
    )
      continue;
    if (
      s.rules.some(
        (w) =>
          matches(p, w, c.host) ||
          (mac &&
            p.description &&
            w.field === "name" &&
            matches({ ...p, name: p.description }, w, c.host)),
      )
    )
      allowed.push(p);
    else {
      extras.push(p);
      if (
        s.mode === "Enforce" ||
        (s.mode === "Manual" && c.pending?.includes(key(p)))
      )
        remove.push(p);
    }
  }
  if (
    mac &&
    desired.some(
      (q) =>
        !/^\/printers\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,126}$/.test(
          new URL(q.url).pathname,
        ),
    )
  )
    blocks.push("Unsupported Mac queue identifier");
  if (!desired.length) blocks.push("No verified replacement assigned");
  if (!computer) {
    const machine = s.reports.find(
      (r) => r.scope === "Computer" && r.host === c.host,
    );
    if (
      !machine ||
      machine.errors.length ||
      machine.device !== c.device ||
      Date.now() - machine.at > s.interval * 120000 ||
      machine.revision !== s.revision ||
      !desired.every((q) => machine.verified?.includes(q.url))
    )
      blocks.push("Waiting for computer verification");
  }
  return {
    desired:
      computer &&
      s.mode !== "Inventory" &&
      s.cupsOK &&
      !blocks.some((x) => x.includes("required") || x.includes("unavailable"))
        ? desired
        : [],
    assigned: desired,
    allowed,
    extras,
    remove: blocks.length ? [] : remove,
    blocks: [...new Set(blocks)],
    interval: s.interval,
    revision: s.revision,
  };
}
// Only local, assigned IPP queues are eligible. Never infer a target from an extra.
function candidates(s, c, policy) {
  if (c.platform === "macOS" || c.scope !== "Computer" || policy.blocks.length)
    return [];
  return policy.desired.flatMap((q) => {
    if (c.verified.includes(q.url)) return [];
    const found = c.printers.filter(
      (p) => p.name.toLowerCase() === q.name.toLowerCase(),
    );
    if (found.length !== 1) return [];
    const p = found[0];
    if (
      !p.port ||
      p.driver !== "Microsoft IPP Class Driver" ||
      s.rules.some((w) => matches(p, w, c.host))
    )
      return [];
    return [
      {
        name: p.name,
        driver: p.driver,
        port: p.port,
        url: q.url,
        device: c.device,
      },
    ];
  });
}
function repairBatch(s) {
  const rows = [];
  for (const c of s.reports) {
    if (
      c.scope !== "Computer" ||
      c.platform === "macOS" ||
      !Number.isInteger(c.revision)
    )
      continue;
    for (const target of candidates(s, c, plan(s, c))) {
      if (!c.repairs?.some((r) => sameRepair(r, target)))
        rows.push({ host: c.host, ...target });
    }
  }
  return rows.sort(
    (a, b) => a.host.localeCompare(b.host) || a.name.localeCompare(b.name),
  );
}
function sameRepair(a, b) {
  return key(a) === key(b) && a.url === b.url && a.device === b.device;
}
// Consume on dispatch. A lost response must never cause a second destructive attempt.
function takeRepairs(s, c, policy) {
  if (!c.repairs?.length || policy.blocks.length || s.mode === "Inventory")
    return [];
  const eligible = candidates(s, c, policy);
  const batch = c.repairs.filter((r) => eligible.some((p) => sameRepair(p, r)));
  c.repairs = [];
  return batch;
}
module.exports = { plan, key, repairBatch, takeRepairs };
