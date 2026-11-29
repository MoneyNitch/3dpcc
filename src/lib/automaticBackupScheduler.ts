import { BackupBusyError, recordAutomaticBackupFailure, runAutomaticBackup } from "./automaticBackup";

export async function runScheduledAutomaticBackup(now = new Date()): Promise<void> {
  try { await runAutomaticBackup(now); }
  catch (error) {
    if (error instanceof BackupBusyError) return;
    console.error("Automatic backup failed:", error);
    try { await recordAutomaticBackupFailure(now); }
    catch (recordError) { console.error("Could not record automatic backup failure:", recordError); }
  }
}

export function startAutomaticBackupScheduler(): void {
  void runScheduledAutomaticBackup();
  const timer = setInterval(() => void runScheduledAutomaticBackup(), 60_000);
  timer.unref();
}
