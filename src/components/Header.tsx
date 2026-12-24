import Link from "next/link";
import { ThemeToggle } from "./ThemeToggle";
import { LayoutSwitcher } from "./AppShell";
import { translate } from "@/lib/i18n";
import type { Identity } from "@/lib/auth/permissions";
import type { NavigationItem } from "@/lib/navigation";
import type { Language, LanguagePack, Theme } from "@/lib/types";
import { UserMenu } from "./UserMenu";
import { NotificationBell } from "./NotificationBell";

export function Header({ links, lang, languagePacks, theme, enabled, user }: {
  links: NavigationItem[];
  lang: Language;
  languagePacks: LanguagePack[];
  theme: Theme;
  enabled: boolean;
  user: Identity | null;
}) {
  const navLinkClass = "shrink-0 rounded-lg px-3 py-2 text-sm text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100";
  const t = (key: string) => translate(lang, key, undefined, languagePacks);
  const has = (href: string) => links.some((link) => link.href === href);
  const visibleLinks = enabled && user ? links.filter((link) => !link.secondary) : links;
  return (
    <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="mx-auto flex w-full max-w-[1536px] flex-col gap-2 px-4 py-3 sm:px-6 lg:flex-row lg:items-center lg:gap-6 lg:px-8">
        <Link href="/" className="flex shrink-0 items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
          <span aria-hidden="true" className="h-4 w-[3px] rounded-sm bg-orange-500" />
          3D-PCC
        </Link>
        <nav className="flex w-full min-w-0 flex-wrap items-center gap-1 whitespace-nowrap pb-1 text-sm lg:flex-1 lg:justify-end lg:pb-0" aria-label={t("layout.navigation")}>
          {visibleLinks.map((link) => <Link key={link.href} className={navLinkClass} href={link.href}
            {...(link.external ? { prefetch: false, target: "_blank", rel: "noopener noreferrer" } : {})}>{t(link.label)}</Link>)}
          <NotificationBell links={links} />
          {enabled && user && <UserMenu username={user.username} showSettings={has("/settings")} showStatistics={has("/statistics")} showApi={has("/api/v1/docs")} />}
          <span className="mx-1 h-5 w-px shrink-0 bg-slate-200 dark:bg-slate-700" aria-hidden="true" />
          <ThemeToggle initialTheme={theme} />
          {!(enabled && user) && <LayoutSwitcher />}
        </nav>
      </div>
    </header>
  );
}
