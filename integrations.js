const header = Buffer.from([1, 1, 0x40, 2, 0, 0, 0, 1, 1]);
function field(tag, key, value) {
  const k = Buffer.from(key),
    v = Buffer.from(value);
  return Buffer.concat([
    Buffer.from([tag, 0, k.length]),
    k,
    Buffer.from([0, v.length]),
    v,
  ]);
}
function parseIPP(b) {
  if (b.length < 9 || b.readUInt32BE(4) !== 1)
    throw Error("Incomplete IPP response");
  const code = b.readUInt16BE(2);
  if (code === 0x406) return [];
  if (code > 255) throw Error("CUPS returned IPP status " + code.toString(16));
  let i = 8,
    row,
    rows = [];
  function read() {
    let n = b.readUInt16BE(i);
    i += 2;
    let value = b.toString("utf8", i, i + n);
    i += n;
    return value;
  }
  while (i < b.length) {
    const tag = b[i++];
    if (tag === 3)
      return rows.map((r) => {
        if (
          !r.id ||
          !/^[a-z0-9_.-]+$/i.test(r.id) ||
          [".", ".."].includes(r.id)
        )
          throw Error("Unsupported CUPS queue name");
        return { ...r, name: r.name?.trim() || r.id };
      });
    if (tag < 16) {
      row = null;
      if (tag === 4) {
        row = {};
        rows.push(row);
      }
      continue;
    }
    const key = read(),
      start = i,
      value = read();
    if (!row) continue;
    if (key === "printer-name") row.id = value;
    if (key === "printer-info") row.name = value;
    if (key === "printer-state")
      row.status = { 3: "Idle", 4: "Printing", 5: "Stopped" }[
        b.readUInt32BE(start + 2)
      ];
    if (key === "printer-is-shared") row.shared = !!b[start + 2];
  }
  throw Error("Truncated IPP response");
}
async function discover(url) {
  const body = Buffer.concat([
    header,
    field(71, "attributes-charset", "utf-8"),
    field(72, "attributes-natural-language", "en"),
    ...[
      "printer-name",
      "printer-info",
      "printer-state",
      "printer-is-shared",
    ].map((x, i) => field(68, i ? "" : "requested-attributes", x)),
    Buffer.from([3]),
  ]);
  const r = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/ipp" },
    body,
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw Error("CUPS HTTP " + r.status);
  return parseIPP(Buffer.from(await r.arrayBuffer()));
}
async function directory({ tenant, client, secret, selected }) {
  const r = await fetch(
    "https://login.microsoftonline.com/" + tenant + "/oauth2/v2.0/token",
    {
      method: "POST",
      body: new URLSearchParams({
        client_id: client,
        client_secret: secret,
        grant_type: "client_credentials",
        scope: "https://graph.microsoft.com/.default",
      }),
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!r.ok)
    throw Error("Check tenant ID, application secret and admin consent.");
  const { access_token } = await r.json();
  async function pages(path) {
    let url = "https://graph.microsoft.com/v1.0/" + path,
      items = [];
    while (url) {
      if (new URL(url).origin !== "https://graph.microsoft.com")
        throw Error("Invalid Graph link");
      const response = await fetch(url, {
        headers: {
          ConsistencyLevel: "eventual",
          Authorization: "Bearer " + access_token,
        },
        redirect: "error",
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok)
        throw Error(
          "Graph HTTP " + response.status + ". Check consent and group access.",
        );
      const data = await response.json();
      items.push(...data.value);
      url = data["@odata.nextLink"];
    }
    return items;
  }
  const groups = await pages("groups?$select=id,displayName");
  for (const id of selected) {
    const group = groups.find((g) => g.id === id);
    if (!group) throw Error("Selected group unavailable. Review selection.");
    const base = "groups/" + id + "/transitiveMembers/microsoft.graph.";
    const users = await pages(
      base + "user?$select=userPrincipalName&$count=true",
    );
    const devices = await pages(base + "device?$select=deviceId&$count=true");
    if (
      users.some((x) => !x.userPrincipalName) ||
      devices.some((x) => !x.deviceId)
    )
      throw Error("Incomplete directory permissions");
    group.users = users.map((x) => x.userPrincipalName.toLowerCase());
    group.devices = devices.map((x) => x.deviceId.toLowerCase());
  }
  return groups;
}
module.exports = { parseIPP, discover, directory };
