// Disposable server with synthetic CUPS data. Never touches real print queues.
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { execFileSync: run, spawn } = require("node:child_process");
const { once } = require("node:events");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trays-mac-"));
const origin = "http://127.0.0.1:17632";
async function smoke() {
  const mock = path.join(dir, "mock.cjs");
  fs.writeFileSync(
    mock,
    `require(process.cwd()+"/integrations").discover=async()=>[{name:"Studio",id:"studio",shared:true,status:"Idle"}]`,
  );
  const reference = path.join(dir, "reference");
  run("pkgutil", ["--expand-full", "macos/Trays.pkg", reference]);
  const child = spawn(process.execPath, ["-r", mock, "server.js"], {
    env: {
      ...process.env,
      PORT: "17632",
      LISTEN: "127.0.0.1",
      TRAYS_URL: origin,
      DB: path.join(dir, "db.sqlite"),
      TRAYS_PASSWORD: "test-only",
      TRAYS_MAC_BINARY: path.join(reference, "Scripts/trays-agent"),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    await Promise.race([
      once(child.stdout, "data"),
      once(child, "exit").then(() => {
        throw Error("Temporary server failed");
      }),
    ]);
    const headers = {
      Connection: "close",
      "Content-Type": "application/json",
      "X-Trays": "1",
    };
    async function request(url, body) {
      const r = await fetch(origin + url, {
        method: body ? "POST" : "GET",
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(r.status, 200, url);
      return r;
    }
    for (const file of ["Trays.zip", "Trays.pkg", "Trays.json", "agent"])
      assert.equal((await fetch(origin + "/mac/" + file)).status, 401);
    headers.Cookie = (
      await request("/login", { username: "admin", password: "test-only" })
    ).headers
      .get("set-cookie")
      .split(";")[0];
    await request("/change", { action: "assign", id: "studio", target: ["*"] });
    await request("/change", {
      action: "settings",
      mode: "Deploy",
      interval: 30,
      cups: "http://127.0.0.1:631",
      endpoint: "ipp://127.0.0.1:631",
    });
    const zip = path.join(dir, "Trays.zip");
    fs.writeFileSync(
      zip,
      Buffer.from(await (await request("/mac/Trays.zip")).arrayBuffer()),
    );
    run("unzip", ["-q", zip, "-d", dir]);
    for (const file of ["Trays.pkg", "Trays.json"]) {
      const downloaded = Buffer.from(
        await (await request("/mac/" + file)).arrayBuffer(),
      );
      assert(downloaded.equals(fs.readFileSync(path.join(dir, file))));
    }
    const config = path.join(dir, "Trays.json");
    const expanded = path.join(dir, "expanded");
    run("pkgutil", ["--expand-full", path.join(dir, "Trays.pkg"), expanded]);
    const bin = path.join(expanded, "Scripts/trays-agent");
    assert.deepEqual(
      run("lipo", ["-archs", bin]).toString().trim().split(/ +/).sort(),
      ["arm64", "x86_64"],
    );
    run(bin, ["--check-config", config]);
    run("go", ["test", "-count=1", "./..."], {
      cwd: "macos",
      env: { ...process.env, TRAYS_TEST_CONFIG: config },
      stdio: "inherit",
    });
    const state = await (await request("/state")).json();
    const c = state.reports[0];
    assert.equal(c.platform, "macOS");
    assert.equal(c.agentVersion, state.agentVersions.macOS);
    assert.equal(c.verified.length, 1);
    assert.equal(c.extras.length, 1);
    assert(
      !JSON.stringify(state).includes(
        JSON.parse(fs.readFileSync(config)).token,
      ),
    );
    if (
      process.env.GITHUB_ACTIONS === "true" &&
      process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
      process.env.TRAYS_INSTALL_TEST === "1"
    ) {
      await request("/change", {
        action: "settings",
        mode: "Inventory",
        interval: 30,
        cups: "http://127.0.0.1:631",
        endpoint: "ipp://127.0.0.1:631",
      });
      try {
        run(
          "sudo",
          [
            "/usr/sbin/installer",
            "-pkg",
            path.join(dir, "Trays.pkg"),
            "-target",
            "/",
          ],
          { stdio: "inherit" },
        );
        const host = run("/usr/sbin/scutil", ["--get", "LocalHostName"])
          .toString()
          .trim();
        for (let n = 0; n < 30; n++) {
          const current = await (await request("/state")).json();
          if (
            current.reports.some(
              (r) =>
                r.host === host &&
                r.platform === "macOS" &&
                r.agentVersion === current.agentVersions.macOS &&
                r.revision === current.revision,
            )
          ) {
            console.log("Installed LaunchDaemon reported inventory");
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 1000));
          if (n === 29) throw Error("Missing Mac check-in");
        }
      } catch (e) {
        run("sudo", ["tail", "-30", "/var/log/install.log"], {
          stdio: "inherit",
        });
        run("sudo", ["tail", "-20", "/var/log/trays-agent.log"], {
          stdio: "inherit",
        });
        throw e;
      } finally {
        require("node:child_process").spawnSync("sudo", [
          "launchctl",
          "bootout",
          "system/com.tinkervalley.trays",
        ]);
      }
    }
    console.log(
      "Authenticated package download, extraction and agent sync passed",
    );
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
smoke().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
