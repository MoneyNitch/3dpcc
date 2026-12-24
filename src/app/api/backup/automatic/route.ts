import { z } from "zod";
import { authorize } from "@/lib/auth/server";
import { ApiError, parse, privateResponse, readJson } from "@/lib/api/http";
import { BackupError } from "@/lib/backup";
import {
  automaticBackupStatus, BackupBusyError, readAutomaticBackup, restoreAutomaticBackup, withBackupLock,
} from "@/lib/automaticBackup";

export const runtime = "nodejs";
export const maxDuration = 300;

const nameSchema = z.string().regex(/^3dpcc-\d{4}-\d{2}-\d{2}\.3dpcc$/);
const restoreSchema = z.strictObject({ name: nameSchema, passphrase: z.string().min(12).max(256) });

function failure(error: unknown): Response {
  if (error instanceof BackupBusyError) return privateResponse(Response.json({ error: "busy" }, { status: 409 }));
  if (error instanceof ApiError) return privateResponse(Response.json({ error: "invalid" }, { status: error.status }));
  if (error instanceof BackupError) return privateResponse(Response.json({ error: "password" }, { status: 400 }));
  if (error instanceof Error && "code" in error && error.code === "ENOENT") {
    return privateResponse(Response.json({ error: "notFound" }, { status: 404 }));
  }
  console.error("Automatic backup request failed:", error);
  return privateResponse(Response.json({ error: "failed" }, { status: 500 }));
}

export async function GET(request: Request) {
  const denied = await authorize(request, "database.manage");
  if (denied) return denied;
  try {
    const name = new URL(request.url).searchParams.get("name");
    if (name === null) return privateResponse(Response.json(await automaticBackupStatus()));
    const safeName = parse(nameSchema, name);
    const bytes = await withBackupLock(() => readAutomaticBackup(safeName));
    return privateResponse(new Response(new Uint8Array(bytes), { headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${safeName}"`,
    } }));
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  const denied = await authorize(request, "database.manage");
  if (denied) return denied;
  try {
    const { name, passphrase } = parse(restoreSchema, await readJson(request));
    await withBackupLock(() => restoreAutomaticBackup(name, passphrase));
    return privateResponse(Response.json({ ok: true }));
  } catch (error) { return failure(error); }
}
