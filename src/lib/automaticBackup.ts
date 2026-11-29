import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { createBackup, maximumBackupBytes, restoreBackup } from "./backup";
import { decryptSecret, encryptSecret } from "./dbConfig";

const directory = path.join(process.cwd(), "data", "automatic-backups");
const databasePath = path.join(directory, "state.db");
const backupName = /^3dpcc-(\d{4}-\d{2}-\d{2})\.3dpcc$/;
const retention = 7;

export class BackupBusyError extends Error {}

function initialize(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS status (id INTEGER PRIMARY KEY CHECK(id = 1), last_attempt TEXT, last_error TEXT);
    CREATE TABLE IF NOT EXISTS backup_config (id INTEGER PRIMARY KEY CHECK(id = 1), passphrase_encrypted TEXT NOT NULL);
  `);
}

function isBusy(error: unknown): boolean {
  return error instanceof Error && "code" in error &&
    (error.code === "SQLITE_BUSY" || error.code === "SQLITE_LOCKED");
}

export async function withBackupLock<T>(work: (db: Database.Database) => Promise<T>): Promise<T> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let db: Database.Database | undefined;
  let transaction = false;
  try {
    db = new Database(databasePath);
    db.pragma("busy_timeout = 0");
    initialize(db);
    db.exec("BEGIN IMMEDIATE");
    transaction = true;
    const result = await work(db);
    db.exec("COMMIT");
    transaction = false;
    return result;
  } catch (error) {
    if (transaction && db) db.exec("ROLLBACK");
    if (isBusy(error)) throw new BackupBusyError("Backup operation already in progress.");
    throw error;
  } finally {
    db?.close();
  }
}

function passphrase(db: Database.Database): string | null {
  const stored = db.prepare("SELECT passphrase_encrypted FROM backup_config WHERE id = 1")
    .get() as { passphrase_encrypted: string } | undefined;
  const value = stored ? decryptSecret(stored.passphrase_encrypted) : process.env.AUTO_BACKUP_PASSPHRASE;
  if (!value) return null;
  if (value.length < 12 || value.length > 256) throw new Error("Backup passphrase must contain 12 to 256 characters.");
  return value;
}

export async function configureAutomaticBackup(password: string): Promise<void> {
  if (password.length < 12 || password.length > 256) throw new Error("Invalid backup passphrase.");
  await withBackupLock(async (db) => {
    const encrypted = encryptSecret(password);
    db.prepare("INSERT OR REPLACE INTO backup_config (id, passphrase_encrypted) VALUES (1, ?)").run(encrypted);
  });
}

function localDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function dueBackupDate(now: Date): string {
  const due = new Date(now);
  if (due.getHours() < 3) due.setDate(due.getDate() - 1);
  return localDate(due);
}

export interface AutomaticBackupEntry {
  name: string;
  date: string;
  size: number;
  createdAt: string;
}

async function listFiles(): Promise<AutomaticBackupEntry[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const backups: AutomaticBackupEntry[] = [];
  for (const entry of entries) {
    const match = backupName.exec(entry.name);
    if (!match) continue;
    const info = await lstat(path.join(directory, entry.name));
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Invalid automatic backup file: ${entry.name}`);
    backups.push({ name: entry.name, date: match[1], size: info.size, createdAt: info.mtime.toISOString() });
  }
  return backups.sort((a, b) => b.name.localeCompare(a.name));
}

export async function automaticBackupStatus() {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const db = new Database(databasePath);
  try {
    initialize(db);
    let configuration: "ready" | "missing" | "invalid" = "ready";
    try { if (!passphrase(db)) configuration = "missing"; }
    catch { configuration = "invalid"; }
    const status = db.prepare("SELECT last_attempt AS lastAttempt, last_error AS lastError FROM status WHERE id = 1")
      .get() as { lastAttempt: string | null; lastError: string | null } | undefined;
    return { configuration, backups: await listFiles(), lastAttempt: status?.lastAttempt ?? null, lastError: status?.lastError ?? null };
  } finally { db.close(); }
}

export async function runAutomaticBackup(now = new Date()): Promise<void> {
  await withBackupLock(async (db) => {
    const password = passphrase(db);
    if (!password) return;
    const date = dueBackupDate(now);
    const name = `3dpcc-${date}.3dpcc`;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isFile() && /^\.[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.tmp$/i.test(entry.name)) {
        await rm(path.join(directory, entry.name));
      }
    }
    const files = await listFiles();
    if (files.some((file) => file.name === name) && files.length <= retention) {
      db.prepare("UPDATE status SET last_error = NULL WHERE id = 1 AND last_error IS NOT NULL").run();
      return;
    }
    if (!files.some((file) => file.name === name)) {
      const temporary = path.join(directory, `.${randomUUID()}.tmp`);
      try {
        const bytes = await createBackup(password);
        const file = await open(temporary, "wx", 0o600);
        try { await file.writeFile(bytes); await file.sync(); }
        finally { await file.close(); }
        await rename(temporary, path.join(directory, name));
      } finally { await rm(temporary, { force: true }); }
    }
    const current = await listFiles();
    for (const old of current.slice(retention)) await rm(path.join(directory, old.name));
    db.prepare("INSERT OR REPLACE INTO status (id, last_attempt, last_error) VALUES (1, ?, NULL)").run(now.toISOString());
  });
}

export async function recordAutomaticBackupFailure(now: Date): Promise<void> {
  await withBackupLock(async (db) => {
    db.prepare("INSERT OR REPLACE INTO status (id, last_attempt, last_error) VALUES (1, ?, ?)").run(now.toISOString(), "failed");
  });
}

export async function readAutomaticBackup(name: string): Promise<Buffer> {
  if (!backupName.test(name)) throw new Error("Invalid backup name.");
  const file = path.join(directory, name);
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > maximumBackupBytes) throw new Error("Invalid backup file.");
  return readFile(file);
}

export async function restoreAutomaticBackup(name: string, password: string): Promise<void> {
  await restoreBackup(await readAutomaticBackup(name), password);
}
