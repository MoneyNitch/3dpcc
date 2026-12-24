import { NextRequest, NextResponse } from "next/server";
import {
  deletePrint,
  getPrint,
  getPrintCostInputs,
  savePrintCostInputs,
  savePrint,
  updatePrintName,
  listOrders,
  getSettings,
} from "@/lib/db";
import { isPrintLinkedToOrderError } from "@/lib/db/shared";
import { readPrintImage } from "@/lib/printImage";
import { manualBreakdown, parseManualCategories, parseManualFilaments } from "@/lib/manualPrint";
import { getPreviewQueue } from "@/lib/previewQueue";
import { z } from "zod";
import { externalSpoolSchema } from "@/lib/externalFilaments";
import { profitInputsSchema } from "@/lib/api/schemas";
import { authorize } from "@/lib/auth/server";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const denied = await authorize(_req, "prints.read");
  if (denied) return denied;
  const { id } = await params;
  const print = await getPrint(id);
  if (!print) {
    return NextResponse.json({ error: "Druck nicht gefunden." }, { status: 404 });
  }
  const costInputs = await getPrintCostInputs(id);
  return NextResponse.json({ print, costInputs });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const denied = await authorize(_req, "prints.write");
  if (denied) return denied;
  const { id } = await params;
  if ((await listOrders()).some((order) => order.items.some((item) => item.printId === id))) {
    return NextResponse.json({ error: "Drucke, die einem Auftrag zugeordnet sind, können nicht gelöscht werden.", code: "print_linked_to_order" }, { status: 409 });
  }
  if ((await getSettings()).productTypes.some((product) => product.linkedPrintId === id)) {
    return NextResponse.json({ error: "products.error.printDeleteConflict" }, { status: 409 });
  }
  await (await getPreviewQueue()).cancel(id);
  try {
    await deletePrint(id);
  } catch (error) {
    if (isPrintLinkedToOrderError(error)) {
      return NextResponse.json({ error: error.message, code: "print_linked_to_order" }, { status: 409 });
    }
    throw error;
  }
  return NextResponse.json({ ok: true });
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const denied = await authorize(req, "prints.write");
  if (denied) return denied;
  const { id } = await params;
  const isForm = req.headers.get("content-type")?.includes("multipart/form-data");
  const form = isForm ? await req.formData() : null;
  let body;
  try {
    body = form ? { plate: JSON.parse(String(form.get("plate") ?? "{}")) } : await req.json();
  } catch {
    return NextResponse.json({ error: "Ungültige Druckdaten." }, { status: 400 });
  }
  if (body.plate && typeof body.plate === "object") {
    const print = await getPrint(id);
    if (!print) return NextResponse.json({ error: "Druck nicht gefunden." }, { status: 404 });
    const rawPlateIndex = form ? form.get("plateIndex") : body.plateIndex;
    const plateIndex = rawPlateIndex === null || rawPlateIndex === undefined
      ? undefined
      : Number(rawPlateIndex);
    if (rawPlateIndex !== null && rawPlateIndex !== undefined &&
      (!Number.isSafeInteger(plateIndex) || (plateIndex ?? 0) < 1)) {
      return NextResponse.json({ error: "Ungültige Druckplattennummer." }, { status: 400 });
    }
    const currentPlate = plateIndex === undefined
      ? print.plate
      : print.plates
        ? print.plates.find((item) => item.plateIndex === plateIndex)
        : print.plate;
    if (!currentPlate) return NextResponse.json({ error: "Druckplatte nicht gefunden." }, { status: 404 });
    const plate = body.plate;
    if (
      typeof plate.totalWeightGrams !== "number" ||
      typeof plate.totalPrintTimeSeconds !== "number" ||
      !Array.isArray(plate.filaments) ||
      !Number.isFinite(plate.totalWeightGrams) || !Number.isFinite(plate.totalPrintTimeSeconds) ||
      plate.totalWeightGrams < 0 || plate.totalPrintTimeSeconds < 0 ||
      (!print.manual && plate.filaments.length !== currentPlate.filaments.length) ||
      plate.filaments.some((f: { usedGramsTotal?: unknown }) => typeof f.usedGramsTotal !== "number" || !Number.isFinite(f.usedGramsTotal) || f.usedGramsTotal < 0)
    ) {
      return NextResponse.json({ error: "Ungültige Druckwerte." }, { status: 400 });
    }
    let manualFilaments = null;
    let manualCategories = null;
    if (print.manual) {
      manualFilaments = parseManualFilaments(JSON.stringify(plate.filaments));
      manualCategories = manualFilaments && parseManualCategories(plate.categoryByFilament == null ? null : JSON.stringify(plate.categoryByFilament), manualFilaments);
      if (!manualFilaments || !manualCategories || plate.totalWeightGrams !== manualFilaments.reduce((sum, item) => sum + item.usedGramsTotal, 0)) {
        return NextResponse.json({ error: "Ungültige Materialdaten." }, { status: 400 });
      }
    }
    let thumbnailBase64 = currentPlate.thumbnailBase64;
    if (form?.get("removeImage") === "true") thumbnailBase64 = null;
    else if (form?.get("image") instanceof File) {
      try {
        thumbnailBase64 = await readPrintImage(form.get("image"));
      } catch (error) {
        return NextResponse.json({ error: (error as Error).message }, { status: 400 });
      }
    }
    const breakdown = manualFilaments && manualCategories ? manualBreakdown(print.displayName ?? print.fileName, manualFilaments, manualCategories) : {};
    const updatedPlate = { ...currentPlate, ...plate,
      ...(manualFilaments ? { filaments: manualFilaments } : {}), ...breakdown, thumbnailBase64 };
    const updatedPlates = print.plates?.map((item) =>
      item.plateIndex === currentPlate.plateIndex ? updatedPlate : item
    );
    await savePrint({
      ...print,
      plate: updatedPlates?.[0] ?? updatedPlate,
      ...(updatedPlates ? { plates: updatedPlates } : {}),
    });
    return NextResponse.json({ ok: true });
  }
  if (body.externalSpools !== undefined &&
    !z.record(z.string(), externalSpoolSchema).safeParse(body.externalSpools).success) {
    return NextResponse.json({ error: "Ungültige externe Spulenauswahl." }, { status: 400 });
  }
  if (body.profitMode !== undefined && !profitInputsSchema.safeParse({
    profitMode: body.profitMode, marginPercent: body.marginPercent,
  }).success) {
    return NextResponse.json({ error: "Ungültige Kalkulation." }, { status: 400 });
  }
  await savePrintCostInputs(id, body);
  return NextResponse.json({ ok: true });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const denied = await authorize(req, "prints.write");
  if (denied) return denied;
  const { id } = await params;
  const body = await req.json();
  const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
  if (!displayName || displayName.length > 200) {
    return NextResponse.json({ error: "Bitte einen gültigen Namen eingeben." }, { status: 400 });
  }
  const print = await getPrint(id);
  if (!print) return NextResponse.json({ error: "Druck nicht gefunden." }, { status: 404 });
  if (print.manual) {
    await savePrint({ ...print, displayName, plate: { ...print.plate,
      objects: print.plate.objects.map((object) => ({ ...object, name: displayName })) } });
  } else {
    await updatePrintName(id, displayName);
  }
  return NextResponse.json({ ok: true });
}
