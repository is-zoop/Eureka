import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { fontVariableClasses } from "@/lib/app-fonts";
import { PwaRegistration } from "@/features/workspace/ui/PwaRegistration";
import { DesktopNativeBridge } from "@/features/workspace/ui/DesktopNativeBridge";
import { DesktopMenus } from "@/features/workspace/ui/DesktopMenus";
import { ThemeAwareFavicon } from "@/features/workspace/ui/ThemeAwareFavicon";
import "katex/dist/katex.min.css";
import "./globals.css";
import { I18nProvider } from "@/hooks/useI18n";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NotificationProvider } from "@/features/workspace/ui/Notifications";
import { FontSizePreference } from "@/features/workspace/ui/FontSizePreference";
import { FONT_SIZE_BOOTSTRAP_SCRIPT } from "@/features/settings/shared/font-size-preference";
import { THEME_BOOTSTRAP_SCRIPT } from "@/features/settings/shared/theme-preference";
import { DesktopPetVisibilityProvider } from "@/features/pets/client/desktop-pet-visibility";
import { BROWSER_PREFERENCE_COOKIE } from "@/features/settings/shared/browser-preference-keys";
import { browserPreferenceId, browserPreferencesBootstrap, canReadBrowserPreferences, localPreferenceOrigin, readBrowserPreferences } from "@/features/settings/server/browser-preferences";

export const metadata: Metadata = {
  title: "Eureka",
  description: "Eureka interface for the pi coding agent",
  applicationName: "Eureka",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      {
        url: "/icons/logo-black-transparent.png",
        type: "image/png",
      },
    ],
    apple: [
      {
        url: "/icons/apple-touch-icon.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Eureka",
  },
  formatDetection: {
    telephone: false,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f3f5f8" },
    { media: "(prefers-color-scheme: dark)", color: "#0e0e10" },
  ],
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [requestHeaders, requestCookies] = await Promise.all([headers(), cookies()]);
  const preferenceId = browserPreferenceId(requestCookies.get(BROWSER_PREFERENCE_COOKIE)?.value);
  const loadPreferences = localPreferenceOrigin(requestHeaders) && canReadBrowserPreferences(requestCookies);
  const preferences = loadPreferences
    ? preferenceId ? await readBrowserPreferences(preferenceId).catch(() => null) : {}
    : null;
  return (
    <html lang="en" translate="no" className={`${fontVariableClasses} notranslate`} suppressHydrationWarning>
      <head>
        <meta name="google" content="notranslate" />
        {preferences && <script dangerouslySetInnerHTML={{ __html: browserPreferencesBootstrap(preferences) }} />}
        <script dangerouslySetInnerHTML={{ __html: FONT_SIZE_BOOTSTRAP_SCRIPT }} />
        <script
          dangerouslySetInnerHTML={{
            __html: "if(window.__EUREKA_NATIVE_TITLEBAR__){document.documentElement.classList.add('eureka-desktop','eureka-native-titlebar');}",
          }}
        />
        <script
          dangerouslySetInnerHTML={{
            __html: THEME_BOOTSTRAP_SCRIPT,
          }}
        />
      </head>
      <body translate="no" className="notranslate" suppressHydrationWarning>
        <FontSizePreference />
        <ThemeAwareFavicon />
        <DesktopNativeBridge />
        <I18nProvider>
          <TooltipProvider>
            <NotificationProvider>
              <DesktopPetVisibilityProvider>
                <DesktopMenus />
                <div className="eureka-desktop-content">{children}</div>
              </DesktopPetVisibilityProvider>
            </NotificationProvider>
          </TooltipProvider>
        </I18nProvider>
        <PwaRegistration />
      </body>
    </html>
  );
}
