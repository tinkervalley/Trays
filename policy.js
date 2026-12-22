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
  for (const p of c.printers) {
    if (
      enabled.some(
        (q) =>
          q.name.toLowerCase() === p.name.toLowerCase() &&
          (!computer || assigned.includes(q)),
      )
    )
      continue;
    if (s.rules.some((w) => matches(p, w, c.host))) allowed.push(p);
    else {
      extras.push(p);
      if (
        s.mode === "Enforce" ||
        (s.mode === "Manual" && c.pending?.includes(key(p)))
      )
        remove.push(p);
    }
  }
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
module.exports = { plan, key };
