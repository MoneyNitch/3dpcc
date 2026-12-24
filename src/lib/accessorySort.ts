import type { AccessoryMaterial } from "./types";

export type AccessorySortField = "name" | "stockQuantity" | "pricePerPack" | "unitsPerPack" | "costPerUnit";
export type AccessorySort = { field: AccessorySortField; direction: "asc" | "desc" } | null;

export function nextAccessorySort(current: AccessorySort, field: AccessorySortField): AccessorySort {
  if (current?.field !== field) return { field, direction: "asc" };
  return current.direction === "asc" ? { field, direction: "desc" } : null;
}

export function sortAccessories(items: AccessoryMaterial[], sort: AccessorySort, language: string): AccessoryMaterial[] {
  if (!sort) return items;
  const collator = sort.field === "name" ? new Intl.Collator(language, { sensitivity: "base", numeric: true }) : null;
  const numericValue = (item: AccessoryMaterial): number => {
    switch (sort.field) {
      case "stockQuantity": return item.stockQuantity;
      case "pricePerPack": return item.pricePerPack;
      case "unitsPerPack": return item.unitsPerPack;
      case "costPerUnit": return item.pricePerPack / item.unitsPerPack;
      case "name": return 0;
    }
  };
  return [...items].sort((a, b) => {
    const comparison = collator ? collator.compare(a.name, b.name) : numericValue(a) - numericValue(b);
    return sort.direction === "asc" ? comparison : -comparison;
  });
}
