import { z } from "zod";
import { authorize } from "@/lib/auth/server";
import { ApiError, parse, privateResponse, readJson } from "@/lib/api/http";
import { BackupBusyError, configureAutomaticBackup } from "@/lib/automaticBackup";
import { runScheduledAutomaticBackup } from "@/lib/automaticBackupScheduler";

export const runtime = "nodejs";
export const maxDuration = 300;

const configSchema = z.strictObject({
  passphrase: z.string().min(12).max(256),
  confirmation: z.string().min(12).max(256),
}).refine((value) => value.passphrase === value.confirmation);

export async function POST(request: Request) {
  const denied = await authorize(request, "database.manage");
  if (denied) return denied;
  try {
    const { passphrase } = parse(configSchema, await readJson(request));
    await configureAutomaticBackup(passphrase);
    await runScheduledAutomaticBackup();
    return privateResponse(Response.json({ ok: true }));
  } catch (error) {
    if (error instanceof BackupBusyError) return privateResponse(Response.json({ error: "busy" }, { status: 409 }));
    if (error instanceof ApiError) return privateResponse(Response.json({ error: "invalid" }, { status: error.status }));
    console.error("Could not configure automatic backups:", error);
    return privateResponse(Response.json({ error: "failed" }, { status: 500 }));
  }
}
