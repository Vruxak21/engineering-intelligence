"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu } from "lucide-react";
import { useSystemStatus } from "@/components/system/status-provider";
import { ThemeMenuButton } from "@/components/theme/theme-selector";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { PRODUCT_IDENTITY } from "@/lib/brand";
import { getPageTitle } from "@/lib/navigation";

export interface HeaderProps {
  mobileMenuTriggerRef: React.RefObject<HTMLButtonElement | null>;
  onOpenMobileMenu: () => void;
  mobileMenuOpen: boolean;
}

export function Header({
  mobileMenuTriggerRef,
  onOpenMobileMenu,
  mobileMenuOpen,
}: HeaderProps) {
  const pathname = usePathname();
  const pageTitle = getPageTitle(pathname);
  const { headerStatus, headerLabel } = useSystemStatus();

  const breadcrumbItems = [
    { label: PRODUCT_IDENTITY.name, href: "/" },
    { label: pageTitle },
  ];

  return (
    <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-background/95 px-4 backdrop-blur-xs lg:px-6">
      <div className="flex min-w-0 items-center gap-2.5">
        <Button
          ref={mobileMenuTriggerRef}
          variant="ghost"
          size="icon-sm"
          className="lg:hidden"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          aria-expanded={mobileMenuOpen}
          aria-controls="mobile-navigation-drawer"
        >
          <Menu className="h-4 w-4" aria-hidden="true" />
        </Button>

        <Breadcrumb items={breadcrumbItems} className="truncate" />
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <Link
          href="/status"
          aria-label={`System readiness: ${headerLabel}. View detailed diagnostics.`}
          className="inline-flex h-8 items-center rounded-md border border-border bg-card px-2.5 text-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <StatusIndicator status={headerStatus} label={headerLabel} compact />
        </Link>

        <ThemeMenuButton />
      </div>
    </header>
  );
}
