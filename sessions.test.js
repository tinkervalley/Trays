const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

test("admin sessions survive restarts but not logout or password changes", async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "trays-sessions-"));
  let child, base;
  async function stop() {
    if (child && child.exitCode === null && !child.signalCode) {
      const done = once(child, "exit");
      child.kill();
      await done;
    }
  }
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  async function start(password) {
    await stop();
    child = spawn(process.execPath, ["server.js"], {
      env: {
        ...process.env,
        LISTEN: "127.0.0.1",
        PORT: "0",
        TRAYS_URL: "http://localhost",
        TRAYS_PASSWORD: password,
        DB: join(dir, "test.sqlite"),
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const [out] = await once(child.stdout, "data");
    base = "http://127.0.0.1:" + out.toString().match(/port (\d+)/)[1];
  }
  function request(path, cookie = "", body) {
    return fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { cookie, "x-trays": "1", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }
  async function login() {
    const r = await request("/login", "", {
      username: "admin",
      password: "example",
    });
    assert.equal(r.status, 200);
    return r.headers.get("set-cookie").split(";")[0];
  }
  await start("example");
  const first = await login(),
    second = await login();
  await start("example");
  const state = await request("/state", first);
  assert.equal(state.status, 200);
  assert.match(state.headers.get("set-cookie"), /Max-Age=34560000/);
  assert.equal((await request("/logout", first, {})).status, 200);
  assert.equal((await request("/state", first)).status, 401);
  assert.equal((await request("/state", second)).status, 200);
  await start("changed");
  assert.equal((await request("/state", second)).status, 401);
  await start("example");
  assert.equal((await request("/state", second)).status, 401);
});
