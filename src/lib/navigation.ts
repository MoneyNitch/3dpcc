import { hasPermission, type Identity, type Permission } from "./auth/permissions";
import type { AppSettings } from "./types";

export type NavigationItem = {
  href: string;
  label: string;
  icon: "printer" | "box" | "invoice" | "quote" | "orders" | "calendar" | "users" | "accessories" | "chart" | "settings" | "code" | "clock" | "basket";
  secondary?: boolean;
  external?: boolean;
};

export function getNavigation(
  features: AppSettings["features"],
  enabled: boolean,
  user: Identity | null,
  hasApiKeys: boolean,
): NavigationItem[] {
  const ready = !enabled || Boolean(user && !user.mustChangePassword && !user.mustChangeUsername);
  const can = (permission: Permission) => ready && hasPermission(user, permission, enabled);
  const links: NavigationItem[] = [];
  if (can("prints.read")) links.push({ href: "/", label: "nav.prints", icon: "printer" });
  if (features.products && can("prints.read")) links.push({ href: "/products", label: "nav.products", icon: "box" });
  if (features.invoices && can("documents.read")) links.push({ href: "/invoices", label: "nav.invoices", icon: "invoice" });
  if (features.quotes && can("documents.read")) links.push({ href: "/quotes", label: "nav.quotes", icon: "quote" });
  if (features.orders && can("documents.read")) links.push({ href: "/orders", label: "nav.orders", icon: "orders" });
  if (features.orders && can("documents.read")) links.push({ href: "/calendar", label: "nav.calendar", icon: "calendar" });
  if (features.orders && can("documents.read") && can("prints.read") && can("settings.read")) {
    links.push({ href: "/shopping", label: "shopping.title", icon: "basket" });
  }
  if (features.customers && can("documents.read")) links.push({ href: "/customers", label: "customers.title", icon: "users" });
  if (can("settings.read")) links.push({ href: "/accessories", label: "settings.accessoryMaterials", icon: "accessories" });
  if (can("settings.read")) links.push({ href: "/maintenance", label: "nav.maintenance", icon: "clock" });
  if (can("documents.read")) links.push({ href: "/statistics", label: "nav.statistics", icon: "chart", secondary: true });
  if (can("settings.read")) links.push({ href: "/settings", label: "nav.settings", icon: "settings", secondary: true });
  if (enabled ? can("api.use") : hasApiKeys) links.push({ href: "/api/v1/docs", label: "nav.api", icon: "code", secondary: true, external: true });
  return links;
}

export function isNavigationActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" || pathname.startsWith("/prints/") : pathname === href || pathname.startsWith(`${href}/`);
}
