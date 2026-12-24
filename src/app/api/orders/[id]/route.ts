import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { ApiError } from "@/lib/api/http";
import { deleteOrder, getSettings, listCustomers, listPrints, listOrders, saveOrder } from "@/lib/db";
import { orderCustomer } from "@/lib/customers";
import { authorize } from "@/lib/auth/server";
import { orderInputSchema, orderQuickUpdateSchema, readOrderBody } from "@/lib/orders";
import { orderGcodeFiles } from "@/lib/orderGcode";
import { orderActualsSchema, orderCalculationMatchesItems } from "@/lib/orderCalculation";
import type { PrintOrder } from "@/lib/types";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = await authorize(request, "documents.write");
  if (denied) return denied;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Auftrag nicht gefunden." }, { status: 404 });

  let body: unknown;
  try {
    body = await readOrderBody(request);
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
  const parsed = z.union([orderQuickUpdateSchema, z.strictObject({
    expectedUpdatedAt: z.iso.datetime(), actuals: orderActualsSchema,
  }), z.strictObject({
    expectedUpdatedAt: z.iso.datetime(), plannedStart: z.iso.datetime().nullable(),
    printerId: orderInputSchema.shape.printerId.removeDefault(),
  })]).safeParse(body);
  if (!parsed.success) {
    if (body && typeof body === "object" && "actuals" in body) {
      return NextResponse.json({ error: "actuals.invalid" }, { status: 400 });
    }
    return NextResponse.json({ error: "Bitte wähle einen gültigen Status oder eine gültige Priorität." }, { status: 400 });
  }
  const order = (await listOrders()).find((item) => item.id === id);
  if (!order) return NextResponse.json({ error: "Auftrag nicht gefunden." }, { status: 404 });
  const { expectedUpdatedAt, ...patch } = parsed.data;
  if ("plannedStart" in patch) {
    const settings = await getSettings();
    if (!settings.features.orders || (order.status !== "open" && order.status !== "in_progress")) {
      return NextResponse.json({ error: "orders.workflow.conflict" }, { status: 409 });
    }
    if (patch.printerId && !settings.printers.some((printer) => printer.id === patch.printerId)) {
      return NextResponse.json({ error: "orders.queue.unknownPrinter" }, { status: 400 });
    }
  }
  if ("actuals" in patch && (!order.calculation || !orderCalculationMatchesItems(order, order.calculation))) {
    return NextResponse.json({ error: "actuals.needsPlan" }, { status: 409 });
  }
  if (expectedUpdatedAt && expectedUpdatedAt !== order.updatedAt) {
    return NextResponse.json({ error: "orders.workflow.conflict" }, { status: 409 });
  }
  const updated: PrintOrder = {
    ...order,
    ...patch,
    ...("printerId" in patch && patch.printerId !== (order.printerId ?? null) ? { queuePosition: undefined } : {}),
    updatedAt: new Date().toISOString(),
  };
  const saved = expectedUpdatedAt ? await saveOrder(updated, expectedUpdatedAt) : await saveOrder(updated);
  if (!saved) return NextResponse.json({ error: "orders.workflow.conflict" }, { status: 409 });
  return NextResponse.json({ order: saved }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = await authorize(request, "documents.write");
  if (denied) return denied;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Auftrag nicht gefunden." }, { status: 404 });

  let body: unknown;
  try {
    body = await readOrderBody(request);
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
  const parsed = orderInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Bitte prüfe Kunde, Status und Druckpositionen." }, { status: 400 });
  }
  const [existing, prints, settings] = await Promise.all([listOrders(), listPrints(), getSettings()]);
  const order = existing.find((item) => item.id === id);
  if (!order) return NextResponse.json({ error: "Auftrag nicht gefunden." }, { status: 404 });
  const printIds = new Set(prints.map((print) => print.id));
  if (parsed.data.items.some((item) => !printIds.has(item.printId))) {
    return NextResponse.json({ error: "Mindestens ein zugeordneter Druck wurde nicht gefunden." }, { status: 400 });
  }
  if (parsed.data.printerId && !settings.printers.some((printer) => printer.id === parsed.data.printerId)) {
    return NextResponse.json({ error: "Der ausgewählte Drucker wurde nicht gefunden." }, { status: 400 });
  }
  const customerId = parsed.data.customerId === undefined ? order.customerId : parsed.data.customerId;
  const customer = customerId ? (await listCustomers()).find((entry) =>
    entry.id === customerId && (!entry.archived || order.customerId === customerId)) : undefined;
  if (customerId && !customer) {
    return NextResponse.json({ error: "customers.error.notFound" }, { status: 400 });
  }
  const updated: PrintOrder = {
    ...order,
    ...parsed.data,
    ...orderCustomer(customer, order),
    customerName: customer ? orderCustomer(customer, order).customerName : parsed.data.customerName,
    queuePosition: parsed.data.printerId === (order.printerId ?? null) ? order.queuePosition : undefined,
    updatedAt: new Date().toISOString(),
  };
  const assignedProductSerials = settings.productTypes.filter((product) =>
    product.serialNumbers.some((serial) => serial.orderId === id));
  for (const product of assignedProductSerials) {
    const assignedCount = product.serialNumbers.filter((serial) => serial.orderId === id).length;
    const item = parsed.data.items.find((candidate) => candidate.printId === product.linkedPrintId);
    if (!item || item.quantity < assignedCount) {
      return NextResponse.json({ error: "products.error.orderSerialConflict" }, { status: 409 });
    }
  }
  const saved = await saveOrder(updated);
  return NextResponse.json({ order: saved }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = await authorize(request, "documents.write");
  if (denied) return denied;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Auftrag nicht gefunden." }, { status: 404 });
  const [orders, settings] = await Promise.all([listOrders(), getSettings()]);
  if (!orders.some((order) => order.id === id)) return NextResponse.json({ error: "Auftrag nicht gefunden." }, { status: 404 });
  if (settings.productTypes.some((product) =>
    product.serialNumbers.some((serial) => serial.orderId === id))) {
    return NextResponse.json({ error: "products.error.orderDeleteConflict" }, { status: 409 });
  }
  await orderGcodeFiles.remove(id);
  await deleteOrder(id);
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
}
