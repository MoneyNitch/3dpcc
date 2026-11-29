import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { getSettings } from "@/lib/db";
import { getTheme } from "@/lib/theme";
import { LocaleProvider } from "@/lib/locale";
import { Header } from "@/components/Header";
import { AuthProvider } from "@/lib/auth/context";
import { authEnabled, currentIdentity } from "@/lib/auth/server";
import { softwareUpdates } from "@/lib/softwareUpdates";
import { SoftwareUpdateProvider } from "@/lib/softwareUpdateContext";
import { cookies } from "next/headers";
import { getNavigation } from "@/lib/navigation";
import { parseLayoutMode } from "@/lib/layoutMode";
import { AppShell } from "@/components/AppShell";
import { Sidebar } from "@/components/Sidebar";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "3D-PCC – 3D-Druck Kostenrechner",
  description: "Lokaler Kostenrechner für 3D-Drucke auf Basis von .gcode.3mf Dateien",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const settings = await getSettings();
  const theme = await getTheme();
  const enabled = authEnabled();
  const user = await currentIdentity();
  const initialLayout = parseLayoutMode((await cookies()).get("pcc-layout")?.value);
  const links = getNavigation(settings.features, enabled, user, Boolean(process.env.API_KEYS?.trim()));
  return (
    <html
      lang={settings.general.language}
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased ${theme === "dark" ? "dark" : ""}`}
      suppressHydrationWarning
    >
      <body className="min-h-full flex flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
        <LocaleProvider
          initialLanguage={settings.general.language}
          initialCurrency={settings.general.currency}
          initialLanguagePacks={settings.customLanguagePacks}
        >
          <AuthProvider enabled={enabled} user={user}>
          <SoftwareUpdateProvider initialUpdate={softwareUpdates.getCachedUpdate(settings.general)}>
          <AppShell initialLayout={initialLayout}
            classicHeader={<Header links={links} lang={settings.general.language} languagePacks={settings.customLanguagePacks} theme={theme} enabled={enabled} user={user} />}
            sidebar={<Sidebar links={links} theme={theme} username={enabled && user ? user.username : null} />}>
            {children}
          </AppShell>
          </SoftwareUpdateProvider>
          </AuthProvider>
        </LocaleProvider>
      </body>
    </html>
  );
}
