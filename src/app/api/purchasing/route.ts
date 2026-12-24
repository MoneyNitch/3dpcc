import { z } from "zod";
import { ApiError, readJson } from "@/lib/api/http";
import { authorize } from "@/lib/auth/server";
import { applyAccessoryStockMovements, getPurchasing, getSettings } from "@/lib/db";
import { preparePurchase, purchaseActionSchema } from "@/lib/purchasing";

const requestSchema = z.strictObject({ revision: z.number().int().nonnegative(), action: purchaseActionSchema });

export async function POST(request: Request) {
  for (const permission of ["settings.write", "settings.read", "documents.read", "prints.read"] as const) {
    const denied = await authorize(request, permission);
    if (denied) return denied;
  }
  try {
    const parsed = requestSchema.safeParse(await readJson(request));
    if (!parsed.success) return Response.json({ error: "buy.invalid" }, { status: 400 });
    const [settings, current] = await Promise.all([getSettings(), getPurchasing()]);
    if (!settings.features.orders) return Response.json({ error: "buy.disabled" }, { status: 403 });
    const conflict = () => Response.json({ error: "buy.conflict" }, { status: 409 });
    if (parsed.data.revision !== current.revision) return conflict();
    const change = preparePurchase(current, parsed.data.action, settings.accessoryMaterials, settings.general.currency);
    if (!change) return conflict();
    const result = await applyAccessoryStockMovements(change.movements, change.next);
    if (result === "duplicate") return conflict();
    if (result !== "applied") return Response.json({ error: "buy.stockError" }, { status: 409 });
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof ApiError) return Response.json({ error: "buy.invalid" }, { status: error.status });
    throw error;
  }
}
