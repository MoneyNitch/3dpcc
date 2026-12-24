import { createHash } from "node:crypto";
import type { AccessoryStockMovement, AppSettings, Customer, InvoiceElement, InvoiceElementType, InvoiceTemplate, MaterialBooking, ParsedPrint, PrintCostInputs, PrintOrder } from "../types";
import { randomUUID } from "../clientId";
import { isCurrencyCode } from "../currency";
import type { Purchasing } from "../purchasing";

/** Storage backend contract implemented by each supported database driver. */
export interface DataStore {
  updateSettings(update: (current: AppSettings) => AppSettings): Promise<AppSettings>;
  listCustomers(): Promise<Customer[]>;
  saveCustomer(customer: Customer, expectedUpdatedAt?: string): Promise<boolean>;
  getSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings, preserveManaged?: boolean): Promise<void>;
  insertPrint(print: ParsedPrint): Promise<void>;
  savePrint(print: ParsedPrint): Promise<void>;
  listPrints(): Promise<ParsedPrint[]>;
  getPrint(id: string): Promise<ParsedPrint | null>;
  setPrintArchived(id: string, archived: boolean): Promise<boolean>;
  savePrintModel(id: string, model: Buffer, plateIndex?: number): Promise<void>;
  getPrintModel(id: string, plateIndex?: number): Promise<Buffer | null>;
  listPrintModels(id: string): Promise<{ plateIndex: number | null; model: Buffer }[]>;
  updatePrintName(id: string, displayName: string): Promise<void>;
  deletePrint(id: string): Promise<void>;
  getPrintCostInputs(id: string): Promise<PrintCostInputs | null>;
  savePrintCostInputs(id: string, inputs: PrintCostInputs): Promise<void>;
  listOrders(): Promise<PrintOrder[]>;
  saveOrder(order: PrintOrder, expectedUpdatedAt?: string): Promise<boolean>;
  saveOrderQueue(orders: PrintOrder[]): Promise<void>;
  deleteOrder(id: string): Promise<void>;
  listMaterialBookings(printId?: string): Promise<MaterialBooking[]>;
  createMaterialBooking(booking: MaterialBooking, activeKey: string | null): Promise<boolean>;
  saveMaterialBooking(booking: MaterialBooking, activeKey: string | null): Promise<void>;
  listAccessoryStockMovements(): Promise<AccessoryStockMovement[]>;
  getPurchasing(): Promise<Purchasing>;
  applyAccessoryStockMovements(movements: AccessoryStockMovement[], purchase?: Purchasing): Promise<"applied" | "duplicate" | "insufficient" | "limit" | "not_found">;
  importAccessoryStockMovements(movements: AccessoryStockMovement[]): Promise<void>;
  replaceApplicationData(data: ApplicationDataSnapshot): Promise<void>;
}

const printLinkedToOrderErrorBrand = Symbol.for("3dpcc.print-linked-to-order-error");

export class PrintLinkedToOrderError extends Error {
  readonly [printLinkedToOrderErrorBrand] = true;
}

export function isPrintLinkedToOrderError(error: unknown): error is PrintLinkedToOrderError {
  return typeof error === "object" && error !== null &&
    (error as Record<symbol, unknown>)[printLinkedToOrderErrorBrand] === true;
}

export interface ApplicationDataSnapshot {
  purchasing: Purchasing;
  customers?: Customer[];
  settings: AppSettings;
  prints: {
    print: ParsedPrint;
    costInputs: PrintCostInputs | null;
    models: { plateIndex: number | null; model: Buffer }[];
  }[];
  orders: PrintOrder[];
  materialBookings: MaterialBooking[];
  accessoryStockMovements: AccessoryStockMovement[];
}

export function preserveAccessoryStock(settings: AppSettings, current: AppSettings): AppSettings {
  const stockById = new Map(current.accessoryMaterials.map((item) => [item.id, item.stockQuantity]));
  const numberById = new Map(current.accessoryMaterials.map((item) => [item.id, item.numericId]));
  return assignAccessoryNumbers({
    ...settings,
    productTypes: current.productTypes,
    maintenance: current.maintenance,
    nextAccessoryNumber: Math.max(settings.nextAccessoryNumber ?? 1, current.nextAccessoryNumber),
    accessoryMaterials: settings.accessoryMaterials.map((item) => ({
      ...item,
      numericId: numberById.get(item.id) ?? item.numericId,
      stockQuantity: stockById.get(item.id) ?? 0,
    })),
  });
}

export function assignAccessoryNumbers(settings: AppSettings): AppSettings {
  const used = new Set<number>();
  let next = Math.max(1, settings.nextAccessoryNumber ?? 1);
  const items = settings.accessoryMaterials.map((item) => {
    const number = item.numericId;
    if (number === undefined) return item;
    if (!Number.isSafeInteger(number) || number < 1 || number >= Number.MAX_SAFE_INTEGER || used.has(number)) {
      throw new Error("Invalid or duplicate accessory number.");
    }
    used.add(number);
    next = Math.max(next, number + 1);
    return item;
  }).map((item) => {
    if (item.numericId !== undefined) return item;
    if (next >= Number.MAX_SAFE_INTEGER) throw new Error("Accessory number range exhausted.");
    return { ...item, numericId: next++ };
  });
  if (!Number.isSafeInteger(next)) throw new Error("Invalid accessory number counter.");
  return { ...settings, accessoryMaterials: items, nextAccessoryNumber: next };
}

export function materialBookingActiveKey(booking: MaterialBooking): string | null {
  if (booking.kind === "reversal") {
    return booking.relatedBookingId
      ? createHash("sha256").update(`reversal:${booking.relatedBookingId}`).digest("hex")
      : null;
  }
  if (!["pending", "confirmed", "uncertain"].includes(booking.status)) return null;
  return createHash("sha256")
    .update(JSON.stringify([booking.printId, booking.provider, booking.sourceUrl, booking.spoolId]))
    .digest("hex");
}

export function printModelKey(id: string, plateIndex?: number): string {
  return plateIndex === undefined ? id : `${id}:${plateIndex}`;
}

export function recordOrderDeliveryDate(order: PrintOrder, existing?: PrintOrder): PrintOrder {
  const deliveredAt = existing
    ? existing.deliveredAt ?? (existing.shippingStatus !== "delivered" && order.shippingStatus === "delivered"
      ? order.updatedAt
      : null)
    : order.shippingStatus === "delivered" ? order.createdAt : null;
  return { ...order, deliveredAt };
}

export const defaultSettings: AppSettings = {
  maintenance: [],
  nextAccessoryNumber: 1,
  features: {
    customers: true,
    products: true,
    orders: true,
    invoices: true,
    quotes: true,
  },
  labelTemplates: [],
  productTypes: [],
  materials: [
    { id: "default-pla", name: "Standard PLA", type: "PLA", color: "#CCCCCC", pricePerKg: 20 },
    { id: "default-petg", name: "Standard PETG", type: "PETG", color: "#CCCCCC", pricePerKg: 24 },
    { id: "default-abs", name: "Standard ABS", type: "ABS", color: "#CCCCCC", pricePerKg: 22 },
  ],
  accessoryMaterials: [],
  invoiceTemplates: [
    {
      id: "default-invoice-template",
      name: "Standardrechnung",
      paperFormat: "A4",
      orientation: "portrait",
      elements: [
        { id: "header", type: "text", x: 20, y: 15, width: 100, height: 25, content: "{{companyName}}\n{{companyAddress}}", fontSize: 11, align: "left" },
        { id: "customer", type: "variables", x: 20, y: 50, width: 90, height: 25, content: "{{customerName}}\n{{customerAddress}}", fontSize: 11, align: "left" },
        { id: "meta", type: "variables", x: 130, y: 50, width: 60, height: 25, content: "Rechnung {{invoiceNumber}}\n{{invoiceDate}}", fontSize: 11, align: "left" },
        { id: "items", type: "lineItems", x: 20, y: 90, width: 170, height: 100 },
        { id: "totals", type: "totals", x: 110, y: 195, width: 80, height: 45 },
        { id: "footer", type: "text", x: 20, y: 270, width: 170, height: 15, content: "Vielen Dank für Ihren Auftrag.", fontSize: 9, align: "left" },
      ],
    },
  ],
  quoteTemplates: [
    {
      id: "default-quote-template",
      name: "Standardangebot",
      paperFormat: "A4",
      orientation: "portrait",
      elements: [
        { id: "header", type: "text", x: 20, y: 15, width: 100, height: 25, content: "{{companyName}}\n{{companyAddress}}", fontSize: 11, align: "left" },
        { id: "customer", type: "variables", x: 20, y: 50, width: 90, height: 25, content: "{{customerName}}\n{{customerAddress}}", fontSize: 11, align: "left" },
        { id: "meta", type: "variables", x: 130, y: 50, width: 60, height: 25, content: "Angebot {{invoiceNumber}}\n{{invoiceDate}}", fontSize: 11, align: "left" },
        { id: "items", type: "lineItems", x: 20, y: 90, width: 170, height: 100 },
        { id: "totals", type: "totals", x: 110, y: 195, width: 80, height: 45 },
        { id: "footer", type: "text", x: 20, y: 270, width: 170, height: 15, content: "Dieses Angebot ist bis {{dueDate}} gültig.", fontSize: 9, align: "left" },
      ],
    },
  ],
  printers: [
    {
      id: "default-printer",
      name: "Mein 3D-Drucker",
      powerConsumptionW: 150,
      purchasePrice: 800,
      lifetimeHours: 8000,
      maintenanceCostPerHour: 0.15,
    },
  ],
  defaultPrinterId: "default-printer",
  costs: {
    electricityPricePerKwh: 0.35,
    laborRatePerHour: 15,
    marginPercent: 25,
    vatPercent: 19,
    packagingCost: 1.5,
    defaultLaborMinutes: 10,
    wearAndTearPerHour: 0.1,
  },
  general: {
    language: "de",
    currency: "EUR",
    enable3dPreview: true,
    retainOriginalArchives: false,
    previewComputePercent: 25,
    fetchGithubChangelog: true,
    checkGithubUpdates: true,
    companyName: "",
    companyAddress: "",
    companyEmail: "",
    companyPhone: "",
    companyTaxId: "",
    companyIban: "",
  },
  customLanguagePacks: [],
  numbering: {
    invoice: { prefix: "R", nextNumber: 1, digits: 4 },
    quote: { prefix: "A", nextNumber: 1, digits: 4 },
  },
  setupCompleted: false,
};

// Migrates settings saved before multi-printer support (single "printer" field).
export function migrateSettings(raw: unknown): AppSettings {
  const data = raw as AppSettings & { printer?: AppSettings["printers"][number] };
  let result = data;
  result = {
    ...result,
    features: {
      customers: typeof result.features?.customers === "boolean" ? result.features.customers : defaultSettings.features.customers,
      products: typeof result.features?.products === "boolean" ? result.features.products : defaultSettings.features.products,
      orders: typeof result.features?.orders === "boolean" ? result.features.orders : defaultSettings.features.orders,
      invoices: typeof result.features?.invoices === "boolean" ? result.features.invoices : defaultSettings.features.invoices,
      quotes: typeof result.features?.quotes === "boolean" ? result.features.quotes : defaultSettings.features.quotes,
    },
  };
  if (!result.labelTemplates) result = { ...result, labelTemplates: [] };
  if (!result.maintenance) result = { ...result, maintenance: [] };
  if (!result.productTypes) result = { ...result, productTypes: [] };
  else {
    result = {
      ...result,
      productTypes: result.productTypes.map((product) => ({
        ...product,
        linkedPrintId: product.linkedPrintId ?? null,
        imageMode: product.imageMode ?? "print",
        imageBase64: product.imageBase64 ?? null,
        serialNumbers: product.serialNumbers ?? [],
      })),
    };
  }
  if (!result.printers || result.printers.length === 0) {
    const legacyPrinter = data.printer ?? defaultSettings.printers[0];
    result = {
      ...result,
      printers: [legacyPrinter],
      defaultPrinterId: legacyPrinter.id,
    };
  }
  if (!result.general) {
    result = { ...result, general: defaultSettings.general };
  }
  if (result.general.enable3dPreview === undefined) {
    result = { ...result, general: { ...result.general, enable3dPreview: defaultSettings.general.enable3dPreview } };
  }
  if (result.general.retainOriginalArchives === undefined) {
    result = { ...result, general: { ...result.general, retainOriginalArchives: defaultSettings.general.retainOriginalArchives } };
  }
  if (result.general.language === undefined) {
    result = { ...result, general: { ...result.general, language: defaultSettings.general.language } };
  }
  if (result.general.previewComputePercent === undefined) {
    result = { ...result, general: { ...result.general, previewComputePercent: defaultSettings.general.previewComputePercent } };
  }
  for (const field of ["fetchGithubChangelog", "checkGithubUpdates"] as const) {
    if (result.general[field] === undefined) {
      result = { ...result, general: { ...result.general, [field]: defaultSettings.general[field] } };
    }
  }
  for (const field of [
    "companyName",
    "companyAddress",
    "companyEmail",
    "companyPhone",
    "companyTaxId",
    "companyIban",
  ] as const) {
    if (typeof result.general[field] !== "string") {
      result = { ...result, general: { ...result.general, [field]: "" } };
    }
  }
  if (!isCurrencyCode(result.general.currency)) {
    result = { ...result, general: { ...result.general, currency: defaultSettings.general.currency } };
  }
  if (!result.accessoryMaterials) {
    result = { ...result, accessoryMaterials: [] };
  }
  result = {
    ...result,
    accessoryMaterials: result.accessoryMaterials.map((item) => ({
      ...item,
      stockQuantity: Number.isInteger(item.stockQuantity) && item.stockQuantity >= 0 ? item.stockQuantity : 0,
      minimumStock: item.minimumStock ?? 0,
    })),
  };
  result = assignAccessoryNumbers(result);
  if (!result.customLanguagePacks) {
    result = { ...result, customLanguagePacks: [] };
  }
  if (!result.invoiceTemplates) {
    result = { ...result, invoiceTemplates: defaultSettings.invoiceTemplates };
  }
  result = { ...result, invoiceTemplates: result.invoiceTemplates.map(migrateInvoiceTemplate) };
  if (!result.quoteTemplates) {
    result = { ...result, quoteTemplates: defaultSettings.quoteTemplates };
  }
  result = { ...result, quoteTemplates: result.quoteTemplates.map(migrateInvoiceTemplate) };
  if (!result.numbering) {
    result = { ...result, numbering: defaultSettings.numbering };
  }
  if (result.setupCompleted === undefined) {
    // Settings saved before this field existed were already configured by someone,
    // so treat them as set up rather than forcing an unexpected redirect.
    result = { ...result, setupCompleted: true };
  }
  return result;
}

// Migrates invoice templates saved before the free-form element designer (linear
// header/footer/blocks layout) into absolutely positioned elements.
function migrateInvoiceTemplate(raw: unknown): InvoiceTemplate {
  const template = raw as InvoiceTemplate & {
    logoUrl?: string;
    header?: string;
    footer?: string;
    blocks?: { id: string; type: string; content?: string }[];
  };
  if (template.elements && template.paperFormat) return template as InvoiceTemplate;

  const elements: InvoiceElement[] = [];
  let y = 15;
  if (template.logoUrl) {
    elements.push({ id: randomUUID(), type: "image", x: 150, y: 15, width: 40, height: 25, content: template.logoUrl });
  }
  if (template.header) {
    elements.push({ id: randomUUID(), type: "text", x: 20, y, width: 110, height: 25, content: template.header, fontSize: 11, align: "left" });
    y += 30;
  }
  for (const block of template.blocks ?? []) {
    if (block.type === "spacer") {
      y += 10;
      continue;
    }
    const height = block.type === "lineItems" ? 100 : block.type === "totals" ? 45 : 20;
    elements.push({ id: block.id, type: block.type as InvoiceElementType, content: block.content, x: 20, y, width: 170, height, fontSize: 11, align: "left" });
    y += height + 8;
  }
  if (template.footer) {
    elements.push({ id: randomUUID(), type: "text", x: 20, y: 270, width: 170, height: 15, content: template.footer, fontSize: 9, align: "left" });
  }

  return {
    id: template.id,
    name: template.name,
    paperFormat: template.paperFormat ?? "A4",
    orientation: template.orientation ?? "portrait",
    elements,
    customValues: template.customValues,
  };
}
