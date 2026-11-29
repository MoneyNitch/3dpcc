export type LayoutMode = "sidebar" | "classic";

export function parseLayoutMode(value: string | undefined): LayoutMode {
  return value === "classic" ? "classic" : "sidebar";
}
