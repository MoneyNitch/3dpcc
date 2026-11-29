import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

test("daily encrypted backups, retention, locking and web restoration", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "pcc-auto-backup-test-"));
  const requireModule = createRequire(import.meta.url);
  const url = (relative: string) => JSON.stringify(new URL(relative, import.meta.url).href);
  const script = `
    import assert from "node:assert/strict";
    import { existsSync, readFileSync, renameSync } from "node:fs";
    import * as auto from ${url("./automaticBackup.ts")};
    import { runScheduledAutomaticBackup } from ${url("./automaticBackupScheduler.ts")};
    import * as db from ${url("./db/index.ts")};
    import { GET, POST } from ${url("../app/api/backup/automatic/route.ts")};
    import { POST as configure } from ${url("../app/api/backup/automatic/config/route.ts")};
    import { POST as manualBackup } from ${url("../app/api/backup/route.ts")};

    assert.equal(auto.dueBackupDate(new Date(2026, 0, 2, 2, 59)), "2026-01-01");
    assert.equal(auto.dueBackupDate(new Date(2026, 0, 2, 3, 0)), "2026-01-02");
    assert.equal((await auto.automaticBackupStatus()).configuration, "ready");
    const settings = await db.getSettings();
    await db.saveSettings({ ...settings, general: { ...settings.general, companyName: "Original" } });
    for (let day = 1; day <= 8; day++) await auto.runAutomaticBackup(new Date(2026, 0, day, 3));
    const list = await auto.automaticBackupStatus();
    assert.equal(list.backups.length, 7);
    assert.deepEqual(list.backups.map((item) => item.date), [
      "2026-01-08", "2026-01-07", "2026-01-06", "2026-01-05", "2026-01-04", "2026-01-03", "2026-01-02",
    ]);
    const latest = list.backups[0];
    await auto.runAutomaticBackup(new Date(2026, 0, 8, 23, 59));
    assert.equal((await auto.automaticBackupStatus()).backups[0].createdAt, latest.createdAt);
    assert.equal((await GET(new Request("http://localhost/api/backup/automatic"))).status, 200);
    const download = await GET(new Request("http://localhost/api/backup/automatic?name=" + latest.name));
    assert.equal(download.status, 200);
    assert.ok((await download.arrayBuffer()).byteLength > 0);
    assert.equal((await GET(new Request("http://localhost/api/backup/automatic?name=..%2Fstate.db"))).status, 400);

    const current = await db.getSettings();
    await db.saveSettings({ ...current, general: { ...current.general, companyName: "Changed" } });
    const request = (name, passphrase) => new Request("http://localhost/api/backup/automatic", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, passphrase }),
    });
    assert.equal((await POST(request(latest.name))).status, 400);
    const wrongPassword = await POST(request(latest.name, "a different long passphrase"));
    assert.equal(wrongPassword.status, 400);
    assert.equal((await wrongPassword.json()).error, "password");
    assert.equal((await db.getSettings()).general.companyName, "Changed");
    process.env.AUTO_BACKUP_PASSPHRASE = "";
    assert.equal((await auto.automaticBackupStatus()).configuration, "missing");
    assert.equal((await POST(request(latest.name, "a sufficiently long backup passphrase"))).status, 200);
    assert.equal((await db.getSettings()).general.companyName, "Original");
    process.env.AUTO_BACKUP_PASSPHRASE = "a sufficiently long backup passphrase";

    let unlock;
    let started;
    const ready = new Promise((resolve) => { started = resolve; });
    const lock = auto.withBackupLock(async () => {
      started();
      await new Promise((resolve) => { unlock = resolve; });
    });
    await ready;
    assert.equal((await GET(new Request("http://localhost/api/backup/automatic"))).status, 200);
    const concurrent = await manualBackup(new Request("http://localhost/api/backup", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase: "another sufficiently long passphrase" }),
    }));
    assert.equal(concurrent.status, 409);
    assert.equal((await POST(request(latest.name, "a sufficiently long backup passphrase"))).status, 409);
    unlock();
    await lock;
    process.env.AUTH_ENABLED = "true";
    assert.equal((await GET(new Request("http://localhost/api/backup/automatic"))).status, 401);
    assert.equal((await POST(new Request("http://localhost/api/backup/automatic", {
      method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" },
      body: JSON.stringify({ name: latest.name, passphrase: "a sufficiently long backup passphrase" }),
    }))).status, 401);
    assert.equal((await configure(new Request("http://localhost/api/backup/automatic/config", {
      method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" },
      body: JSON.stringify({ passphrase: "web backup password", confirmation: "web backup password" }),
    }))).status, 401);
    process.env.AUTH_ENABLED = "false";
    process.env.AUTO_BACKUP_PASSPHRASE = "";
    assert.equal((await auto.automaticBackupStatus()).configuration, "missing");
    await auto.runAutomaticBackup(new Date(2026, 0, 9, 3));
    assert.equal((await auto.automaticBackupStatus()).backups.length, 7);
    process.env.AUTO_BACKUP_PASSPHRASE = "short";
    assert.equal((await auto.automaticBackupStatus()).configuration, "invalid");
    await runScheduledAutomaticBackup(new Date(2026, 0, 9, 3));
    assert.equal((await auto.automaticBackupStatus()).lastError, "failed");
    process.env.AUTO_BACKUP_PASSPHRASE = "a sufficiently long backup passphrase";
    await runScheduledAutomaticBackup(new Date(2026, 0, 8, 3));
    assert.equal((await auto.automaticBackupStatus()).lastError, null);
    await runScheduledAutomaticBackup(new Date(2026, 0, 9, 3));
    assert.equal((await auto.automaticBackupStatus()).lastError, null);
    process.env.AUTO_BACKUP_PASSPHRASE = "";
    const configRequest = (passphrase, confirmation) => new Request("http://localhost/api/backup/automatic/config", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase, confirmation }),
    });
    assert.equal((await configure(configRequest("web backup password", "different password"))).status, 400);
    assert.equal((await auto.automaticBackupStatus()).configuration, "missing");
    const configured = await configure(configRequest("web backup password", "web backup password"));
    assert.equal(configured.status, 200);
    assert.deepEqual(await configured.json(), { ok: true });
    const webStatus = await auto.automaticBackupStatus();
    assert.equal(webStatus.configuration, "ready");
    assert.ok(webStatus.backups.some((backup) => backup.date === auto.dueBackupDate(new Date())));
    assert.equal(readFileSync("data/automatic-backups/state.db").includes(Buffer.from("web backup password")), false);
    process.env.AUTO_BACKUP_PASSPHRASE = "a different long passphrase";
    const latestWeb = webStatus.backups[0].name;
    assert.equal((await POST(request(latestWeb, "web backup password"))).status, 200);
    assert.equal((await POST(request(latest.name, "web backup password"))).status, 400);
    assert.equal((await POST(request(latest.name, "a sufficiently long backup passphrase"))).status, 200);
    renameSync("data/.dbkey", "data/.dbkey-test-saved");
    assert.equal((await auto.automaticBackupStatus()).configuration, "invalid");
    await assert.rejects(auto.runAutomaticBackup(new Date(2026, 0, 10, 3)));
    assert.equal(existsSync("data/.dbkey"), false);
    renameSync("data/.dbkey-test-saved", "data/.dbkey");
    assert.equal((await auto.automaticBackupStatus()).configuration, "ready");
    console.log("Automatic backup flow verified");
  `;
  try {
    const result = spawnSync(process.execPath, [
      "--import", pathToFileURL(requireModule.resolve("tsx")).href, "--input-type=module", "--eval", script,
    ], {
      cwd: directory,
      env: {
        ...process.env, AUTH_ENABLED: "false", DB_DRIVER: "sqlite",
        AUTO_BACKUP_PASSPHRASE: "a sufficiently long backup passphrase",
        TSX_TSCONFIG_PATH: path.resolve("tsconfig.json"),
      },
      encoding: "utf8", timeout: 60_000,
    });
    assert.equal(result.status, 0, `${result.error?.message ?? ""}\n${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /Automatic backup flow verified/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
