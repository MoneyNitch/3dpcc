// Shared domain types for parsed 3MF prints and cost calculation.

import type { Currency } from "./currency";
import type { ExternalSpool } from "./externalFilaments";
import type { OrderActuals, OrderCalculationSnapshot } from "./orderCalculation";

export type PartCategory = "model" | "support" | "tower" | "other";

export interface FilamentUsage {
  /** Slicer filament slot id (as string, e.g. "1", "2") */
  filamentId: string;
  type: string;
  color: string; // hex, e.g. #FF0000
  usedGramsTotal: number;
  usedMetersTotal: number;
  usedForObject: boolean;
  usedForSupport: boolean;
}

export interface CategoryBreakdown {
  category: PartCategory;
  grams: number;
}

export interface MaterialCategoryBreakdown {
  filamentId: string;
  categories: CategoryBreakdown[];
  totalGrams: number;
}

export interface ObjectBreakdown {
  objectId: string;
  name: string;
  maxHeightMm: number | null;
  /** grams per category (model/support/tower) for this object */
  categories: CategoryBreakdown[];
  /** grams per filament color for this object */
  perFilament: { filamentId: string; grams: number }[];
  totalGrams: number;
}

export interface ParsedPlate {
  plateIndex?: number;
  plateName?: string;
  totalWeightGrams: number;
  printTimeSeconds: number;
  totalPrintTimeSeconds: number;
  layerCount: number;
  nozzleDiameterMm: number | null;
  printerModelId: string | null;
  bedType: string | null;
  /** False when the source 3MF contains slicer metadata but no G-code. */
  hasGcode?: boolean;
  filaments: FilamentUsage[];
  objects: ObjectBreakdown[];
  /** Aggregated grams per category across all objects + wipe tower */
  categoryTotals: CategoryBreakdown[];
  /** Grams per category, split out per filament/material */
  categoryByFilament: MaterialCategoryBreakdown[];
  thumbnailBase64: string | null; // data URL
}

export interface ModelGeometry {
  /** Missing on older saved triangle meshes. */
  kind?: "mesh" | "toolpath";
  /** Three XYZ points per mesh triangle, or two per toolpath segment, in millimeters. */
  positions: number[];
  /** One material color per triangle or segment. */
  colors: string[];
  /** Slicer-provided extrusion dimensions per toolpath segment, in millimeters. */
  widths?: number[];
  heights?: number[];
}

export interface ParsedPrint {
  id: string;
  fileName: string;
  displayName?: string;
  manual?: boolean;
  archived?: boolean;
  createdAt: string;
  plate: ParsedPlate;
  /** Additional plates from a multi-plate 3MF archive; `plate` remains the first plate for older clients. */
  plates?: ParsedPlate[];
  /** Reuses the source archive preview for prints created from an individual plate. */
  previewSource?: { printId: string; plateIndex: number };
}

export type OrderStatus = "open" | "in_progress" | "ready" | "completed" | "cancelled";
export type OrderPriority = "low" | "normal" | "high";
export interface Customer {
  id: string;
  name: string;
  company: string;
  email: string;
  phone: string;
  billingAddress: string;
  shippingAddress: string;
  notes: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}
export type PaymentStatus = "unpaid" | "partial" | "paid" | "refunded";
export type ShippingStatus = "not_shipped" | "shipped" | "delivered" | "pickup";
export type OrderHistoryEventType = "created" | "updated" | "completed" | "payment_updated" | "shipping_updated";

export interface OrderHistoryEntry {
  type: OrderHistoryEventType;
  at: string;
  shippingStatus?: ShippingStatus;
}

export interface PrintOrder {
  id: string;
  customerName: string;
  customerId?: string | null;
  customerSnapshot?: Customer;
  paymentStatus?: PaymentStatus;
  paymentMethod?: string;
  paidAmount?: number;
  paymentCurrency?: Currency;
  shippingStatus?: ShippingStatus;
  deliveredAt?: string | null;
  shippingMethod?: string;
  trackingNumber?: string;
  status: OrderStatus;
  priority?: OrderPriority;
  printerId?: string | null;
  queuePosition?: number;
  plannedStart?: string | null;
  gcodeAttachment?: { fileName: string; size: number };
  calculation?: OrderCalculationSnapshot;
  actuals?: OrderActuals;
  dueDate: string | null;
  notes: string;
  items: { printId: string; quantity: number }[];
  createdAt: string;
  updatedAt: string;
  history?: OrderHistoryEntry[];
}

export type MaterialBookingStatus = "pending" | "confirmed" | "uncertain" | "rejected";
export type MaterialBookingKind = "consumption" | "reversal";

export interface MaterialBooking {
  id: string;
  printId: string;
  provider: "spoolman" | "filaman";
  sourceUrl: string;
  spoolId: number;
  spoolName: string;
  grams: number;
  kind: MaterialBookingKind;
  status: MaterialBookingStatus;
  relatedBookingId?: string;
  note?: string;
  createdAt: string;
}

export interface Material {
  id: string;
  name: string;
  type: string; // e.g. PLA, PETG, ABS
  color: string; // hex
  pricePerKg: number;
}

/** Purchased accessory such as screws, nuts, magnets, or glue. */
export interface AccessoryMaterial {
  id: string;
  numericId?: number;
  name: string;
  pricePerPack: number;
  unitsPerPack: number;
  stockQuantity: number;
  minimumStock?: number;
}

export interface AccessoryStockMovement {
  id: string;
  accessoryId: string;
  accessoryName: string;
  quantity: number;
  kind: "receipt" | "adjustment" | "consumption";
  reference: string;
  referenceKey: string | null;
  createdAt: string;
}

export interface PrinterProfile {
  id: string;
  name: string;
  powerConsumptionW: number;
  purchasePrice: number;
  lifetimeHours: number;
  maintenanceCostPerHour: number;
}

export interface CostSettings {
  electricityPricePerKwh: number;
  laborRatePerHour: number;
  marginPercent: number;
  vatPercent: number;
  packagingCost: number;
  defaultLaborMinutes: number;
  wearAndTearPerHour: number;
}

export type PaperFormat = "A4" | "A5" | "Letter" | "Legal";
export type PaperOrientation = "portrait" | "landscape";

export type InvoiceElementType = "text" | "variables" | "image" | "qrcode" | "lineItems" | "totals";

export type InvoiceCostLine =
  | "material"
  | "extraMaterials"
  | "energy"
  | "machine"
  | "labor"
  | "packaging"
  | "margin"
  | "tax";

/** A single freely placed field on the invoice sheet, positioned/sized in millimeters. */
export interface InvoiceElement {
  id: string;
  type: InvoiceElementType;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Text/variables content, image data URL, or QR code value (all support {{variables}}). */
  content?: string;
  fontSize?: number;
  align?: "left" | "center" | "right";
  lineLabels?: Partial<Record<InvoiceCostLine, string>>;
  hiddenLines?: InvoiceCostLine[];
  distributeMargin?: boolean;
  marginTargets?: InvoiceCostLine[];
  /** Source line to target lines for amounts that should be shown as allocated costs. */
  distributionTargets?: Partial<Record<InvoiceCostLine, InvoiceCostLine[]>>;
}

export interface InvoiceTemplate {
  id: string;
  name: string;
  paperFormat: PaperFormat;
  orientation: PaperOrientation;
  elements: InvoiceElement[];
  /** User defined variables, e.g. companyName -> "Muster GmbH". */
  customValues?: Record<string, string>;
}

/** Controls how {{invoiceNumber}} is auto-generated for a document kind. */
export interface DocumentNumberingSettings {
  prefix: string;
  nextNumber: number;
  /** Zero-padded length of the running number, e.g. 4 -> 0007. */
  digits: number;
}

export interface AppSettings {
  nextAccessoryNumber: number;
  features: AppFeatures;
  labelTemplates: import("./labelTemplates").LabelTemplate[];
  productTypes: ProductType[];
  materials: Material[];
  accessoryMaterials: AccessoryMaterial[];
  invoiceTemplates: InvoiceTemplate[];
  quoteTemplates: InvoiceTemplate[];
  printers: PrinterProfile[];
  maintenance: import("./maintenance").Maintenance[];
  defaultPrinterId: string;
  costs: CostSettings;
  general: GeneralSettings;
  customLanguagePacks: LanguagePack[];
  numbering: {
    invoice: DocumentNumberingSettings;
    quote: DocumentNumberingSettings;
  };
  /** True once the user has gone through Settings at least once after a fresh install. */
  setupCompleted: boolean;
}

export interface AppFeatures {
  customers: boolean;
  products: boolean;
  orders: boolean;
  invoices: boolean;
  quotes: boolean;
}

export interface ProductType {
  id: string;
  name: string;
  prefix: string;
  digits: number;
  nextNumber: number;
  fileName: string;
  linkedPrintId: string | null;
  imageMode: "print" | "custom" | "none";
  imageBase64: string | null;
  serialNumbers: ProductSerial[];
}

export interface ProductSerial {
  serialNumber: string;
  orderId: string | null;
}

export type Language = string;
export type { Currency };
export type Theme = "light" | "dark";

export interface LanguagePack {
  code: string;
  name: string;
  translations: Record<string, string>;
}

export interface PreviewQueueEntry {
  id: string;
  status: "queued" | "running" | "error" | "unavailable";
  createdAt: string;
  plateIndices?: number[];
}

export interface GeneralSettings {
  language: Language;
  currency: Currency;
  enable3dPreview: boolean;
  retainOriginalArchives: boolean;
  previewComputePercent: number;
  fetchGithubChangelog: boolean;
  checkGithubUpdates: boolean;
  companyName: string;
  companyAddress: string;
  companyEmail: string;
  companyPhone: string;
  companyTaxId: string;
  companyIban: string;
}

export interface CostBreakdownLine {
  label: string;
  amount: number;
}

export interface ExtraCostItem {
  id: string;
  name: string;
  cost: number;
  quantity: number;
  accessoryId?: string;
}

export interface CostResult {
  materialLines: CostBreakdownLine[];
  materialTotal: number;
  extraCostsTotal: number;
  energyCost: number;
  machineCost: number;
  laborCost: number;
  packagingCost: number;
  subtotal: number;
  marginAmount: number;
  priceBeforeVat: number;
  quantityDiscountAmount: number;
  quantityDiscountPercent: number;
  vatAmount: number;
  totalPrice: number;
  pricePerGram: number;
}

export interface PrintCostInputs {
  profitMode?: "markup" | "margin";
  laborMinutes: number;
  packagingCost: number;
  marginPercent: number;
  vatPercent: number;
  quantityDiscountThreshold: number;
  quantityDiscountPercent: number;
  targetPricePerUnit: number | null;
  /** Legacy saved input; accepted for compatibility but no longer used. */
  roundPriceTo99?: boolean;
  /** Override price per kg per filamentId, falls back to matched material or a default */
  materialPriceOverrides: Record<string, number>;
  /** Read-only external spool snapshots; existing calculations do not require a live connection. */
  externalSpools: Record<string, ExternalSpool>;
  quantity: number;
  /** Measured total energy consumption (e.g. from a smart plug), in kWh. Overrides
   *  the power/print-time based estimate when set. */
  energyKwhOverride: number | null;
  /** Extra materials not tracked by the slicer, e.g. screws, nuts, glue. */
  extraCosts: ExtraCostItem[];
  /** Printer profile id used for this print; null falls back to the default printer. */
  printerId: string | null;
}
