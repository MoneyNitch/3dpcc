import { z } from "zod";
import { authorize } from "@/lib/auth/server";
import { ApiError, readJson } from "@/lib/api/http";
import { listOrders, listPrints, updateSettings } from "@/lib/db";
import { applyMaintenance, emptyMaintenance, maintenanceAction, operatingHours } from "@/lib/maintenance";
import { localDateKey } from "@/lib/orderFilters";

const requestSchema = z.strictObject({
  printerId: z.string().min(1).max(100),
  revision: z.number().int().nonnegative(),
  action: maintenanceAction,
});

export async function POST(request: Request) {
  const denied = await authorize(request, "settings.write");
  if (denied) return denied;
  try {
    const parsed = requestSchema.safeParse(await readJson(request));
    if (!parsed.success) return Response.json({ error: "maintenance.invalid" }, { status: 400 });
    const { printerId, revision, action } = parsed.data;
    const [orders, prints] = await Promise.all([listOrders(), listPrints()]);
    const meter = operatingHours(orders, prints).get(printerId) ?? { seconds: 0, missing: 0 };
    const today = localDateKey(new Date());
    const settings = await updateSettings((current) => {
      const previous = current.maintenance.find((item) => item.printerId === printerId) ?? emptyMaintenance(printerId);
      if (previous.revision !== revision || !current.printers.some((item) => item.id === printerId)) {
        throw new ApiError(409, "conflict", "maintenance.conflict");
      }
      const updated = applyMaintenance(previous, action, meter.seconds / 3600, today);
      if (!updated) throw new ApiError(409, "conflict", "maintenance.conflict");
      return { ...current, maintenance: [...current.maintenance.filter((item) => item.printerId !== printerId), updated] };
    });
    return Response.json({ state: settings.maintenance.find((item) => item.printerId === printerId), meter, today });
  } catch (error) {
    if (error instanceof ApiError) {
      return Response.json({ error: error.status === 409 ? "maintenance.conflict" : "maintenance.invalid" }, { status: error.status });
    }
    throw error;
  }
}
