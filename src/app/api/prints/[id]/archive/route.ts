import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth/server";
import { setPrintArchived } from "@/lib/db";
import { z } from "zod";

const archiveSchema = z.strictObject({ archived: z.boolean() });

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await authorize(req, "prints.write");
  if (denied) return denied;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "dashboard.archiveError" }, { status: 400 });
  }
  const parsed = archiveSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "dashboard.archiveError" }, { status: 400 });
  const { id } = await params;
  if (!(await setPrintArchived(id, parsed.data.archived))) {
    return NextResponse.json({ error: "dashboard.printNotFound" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
