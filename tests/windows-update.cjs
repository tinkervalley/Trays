// Run the real generated GPO script against a disposable server on a Windows runner.
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "trays-win-"));
const origin = "http://127.0.0.1:18765";
async function test() {
  const child = spawn(process.execPath, ["server.js"], {
    env: {
      ...process.env,
      PORT: "18765",
      TRAYS_URL: origin,
      LISTEN: "127.0.0.1",
      DB: path.join(temp, "test.sqlite"),
      TRAYS_PASSWORD: "test-only",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    await Promise.race([
      once(child, "exit").then(() => {
        throw Error("Test server failed");
      }),
      once(child.stdout, "data"),
    ]);
    const login = await fetch(origin + "/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Trays": "1" },
      body: JSON.stringify({ username: "admin", password: "test-only" }),
    });
    const installer = await fetch(origin + "/install", {
      headers: { cookie: login.headers.get("set-cookie").split(";")[0] },
    });
    assert.equal(installer.status, 200);
    const file = path.join(temp, "Install-Trays.ps1");
    fs.writeFileSync(file, await installer.text());
    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-File", "tests/verify-update.ps1", file],
      { stdio: "inherit" },
    );
  } finally {
    if (child.exitCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  }
}
test().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
