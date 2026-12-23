const test = require("node:test"),
  assert = require("node:assert/strict");
const { plan, key } = require("./policy");
const { directory, parseIPP } = require("./integrations");
const printer = { name: "Legacy", driver: "Old", port: "WSD-1" };
function fixture() {
  const c = {
    scope: "Computer",
    host: "DEMO",
    device: "abcd",
    printers: [printer],
    pending: [],
    errors: [],
  };
  const s = {
    interval: 30,
    mode: "Inventory",
    revision: 2,
    primary: {},
    reports: [],
    rules: [],
    queues: [{ name: "Office", id: "queue", target: ["*"] }],
    cupsOK: true,
    lastCups: Date.now(),
    endpoint: "ipp://cups:631",
    selected: ["g"],
    groups: [{ id: "g", users: ["u@example.com"], devices: ["abcd"] }],
    graphOK: true,
    lastGraph: Date.now(),
  };
  return { c, s };
}
test("inventory makes no changes and deploy never removes", () => {
  const { s, c } = fixture();
  assert.deepEqual(plan(s, c).desired, []);
  s.mode = "Deploy";
  assert.equal(plan(s, c).desired[0].url, "ipp://cups:631/printers/queue");
  assert.deepEqual(plan(s, c).remove, []);
});
test("enforcement blocks on missing, stale, offline and empty assignments", () => {
  for (const change of [
    { queues: [] },
    { lastCups: 0 },
    { cupsOK: false },
    { queues: [{ target: ["*"], name: "Q", missing: true }] },
  ]) {
    const { s, c } = fixture();
    s.mode = "Enforce";
    assert.equal(plan(s, c).remove.length, 1);
    Object.assign(s, change);
    assert.equal(plan(s, c).remove.length, 0);
  }
});
test("manual request is exact and rules override it", () => {
  const { s, c } = fixture();
  s.mode = "Manual";
  c.pending = [key(printer)];
  assert.equal(plan(s, c).remove.length, 1);
  s.rules = [{ field: "name", value: "Leg*" }];
  assert.equal(plan(s, c).remove.length, 0);
  s.rules = [];
  c.printers = [{ ...printer, port: "Other" }];
  assert.equal(plan(s, c).remove.length, 0);
});
test("group targeting matches device or primary user and pauses without Graph", () => {
  const { s, c } = fixture();
  s.mode = "Enforce";
  s.queues[0].target = ["g"];
  assert.equal(plan(s, c).desired.length, 1);
  c.device = "other";
  assert.equal(plan(s, c).desired.length, 0);
  s.primary.DEMO = "u@example.com";
  assert.equal(plan(s, c).desired.length, 1);
  s.graphOK = false;
  assert.equal(plan(s, c).remove.length, 0);
});
test("user cleanup requires fresh computer verification", () => {
  const { s, c } = fixture();
  s.mode = "Enforce";
  const user = { ...c, scope: "S-1-5-1" };
  assert.equal(plan(s, user).remove.length, 0);
  s.reports = [
    {
      ...c,
      revision: s.revision,
      at: Date.now(),
      verified: plan(s, c).desired.map((q) => q.url),
    },
  ];
  assert.equal(plan(s, user).remove.length, 1);
  s.revision++;
  assert.equal(plan(s, user).remove.length, 0);
});
test("Graph follows pagination and reads only selected memberships", async (t) => {
  t.mock.method(global, "fetch", async (url) => {
    if (url.includes("/token")) return Response.json({ access_token: "fake" });
    if (url.includes("/groups?"))
      return Response.json({
        value: [{ id: "g" }],
        "@odata.nextLink": "https://graph.microsoft.com/v1.0/page2",
      });
    if (url.endsWith("page2"))
      return Response.json({ value: [{ id: "other" }] });
    assert.match(url, /groups\/g\//);
    return Response.json({
      value: [
        url.includes(".user?")
          ? { userPrincipalName: "A@Example.com" }
          : { deviceId: "ABC" },
      ],
    });
  });
  const result = await directory({ selected: ["g"] });
  assert.deepEqual(result, [
    { id: "g", users: ["a@example.com"], devices: ["abc"] },
    { id: "other" },
  ]);
});
test("truncated IPP is rejected", () =>
  assert.throws(() => parseIPP(Buffer.alloc(4))));
test("Mac uses the queue URI and recognizes an existing IPPS queue and description whitelist", () => {
  const { s, c } = fixture();
  c.platform = "macOS";
  c.printers = [
    {
      name: "Local_Name",
      port: "ipps://cups/printers/queue",
      driver: "AirPrint",
    },
    { ...printer, description: "Protected USB" },
  ];
  s.mode = "Enforce";
  s.rules = [{ field: "name", value: "Protected*" }];
  const result = plan(s, c);
  assert.equal(result.desired.length, 1);
  assert.equal(result.allowed.length, 1);
  assert.equal(result.extras.length, 0);
  assert.equal(result.remove.length, 0);
});

test("Windows repair requires an eligible, unchanged assignment and dispatches once", () => {
  const { repairBatch, takeRepairs } = require("./policy");
  const { s, c } = fixture();
  c.printers = [
    { name: "Office", port: "WSD-1", driver: "Microsoft IPP Class Driver" },
  ];
  Object.assign(c, { revision: 1, verified: [] });
  s.reports = [c];
  assert.deepEqual(repairBatch(s), []);
  s.mode = "Deploy";
  const batch = repairBatch(s);
  assert.equal(batch.length, 1);
  for (const patch of [
    { scope: "S-1-123" },
    { platform: "macOS" },
    { verified: [batch[0].url] },
    { printers: [] },
    { revision: undefined },
  ]) {
    assert.deepEqual(repairBatch({ ...s, reports: [{ ...c, ...patch }] }), []);
  }
  s.rules = [{ field: "name", value: "Off*" }];
  assert.deepEqual(repairBatch(s), []);
  s.rules = [];
  c.repairs = batch;
  assert.deepEqual(repairBatch(s), []);
  s.cupsOK = false;
  assert.deepEqual(takeRepairs(s, c, plan(s, c)), []);
  assert.equal(c.repairs.length, 1);
  s.cupsOK = true;
  c.printers[0].port = "WSD-2";
  assert.deepEqual(takeRepairs(s, c, plan(s, c)), []);
  c.repairs = repairBatch(s);
  assert.equal(takeRepairs(s, c, plan(s, c)).length, 1);
  assert.deepEqual(takeRepairs(s, c, plan(s, c)), []);
});
