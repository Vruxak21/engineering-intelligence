import type { Metadata } from "next";
import { AppShell } from "@/components/shell/app-shell";
import { ThemeProvider } from "@/components/theme/theme-provider";
import { PRODUCT_IDENTITY } from "@/lib/brand";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: `${PRODUCT_IDENTITY.name} — ${PRODUCT_IDENTITY.category}`,
    template: `%s · ${PRODUCT_IDENTITY.name}`,
  },
  description: PRODUCT_IDENTITY.positioning,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <ThemeProvider>
          <AppShell>{children}</AppShell>
        </ThemeProvider>
      </body>
    </html>
  );
}
